/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * Created by Il Yeup, Ahn in KETI on 2016-07-13.
 */

var responder = require('./responder');
var moment = require('moment');
var util = require('util');

// var db = require('./db_action') 이 여기 있었다. 마지막 db.getResult 호출이
// 사라지면서(손으로 쓴 SQL 0개) 죽은 require 가 되어 지웠다. db_action.js 와
// db_sqlite.js 자체도 같은 커밋에서 없앴다 — 파사드 위에 아무것도 더하지
// 않는 껍데기였고, 유일하게 남아 있던 임대 장부는 파사드로 옮겼다.
var facade = require('./db');

// 에러 술어. 코어가 드라이버 코드를 직접 보지 않게 한다 — 어댑터가 붙인
// 중립 코드만 여기서 해석한다. resource.js:51 도 같은 모듈을 쓴다.
var db_errors = require('./db/errors');

// 구독 도달성 감사(audit_subscriptions)가 nu 와 poa 를 읽는다.
var url = require('url');
var poa_util = require('./poa');
var con_value = require('./con_value');   // cin con 의 저장 문자열과 타입 표시(con_type)

var _this = this;

global.max_lim = 2000;

const max_search_count = 2000;

// MAX_PURGE_PER_PASS(한 바퀴 100건) 와 purge_plan(지울 건수 추정)은 여기 있었다. 한도 밖 cin 을 숨기게 되면서
// (mobius/cin_window.js, 2026-12-18) 정리는 경계 이하를 PURGE_CHUNK 건씩, 컨테이너마다 시간 예산 안에서 지운다 —
// 몇 건을 지울지 추정하지 않는다. lookup 삭제가 행당 약 40ms(265GB cin 표, FK CASCADE)라는 실측은 그대로이고,
// 그래서 한 문장에 10건씩 지운다.

// set_tuning 은 여기 있었다. MySQL 인스턴스의 **전역** 설정 네 개를
// 기동할 때마다 SET GLOBAL 로 바꾸는 함수였다:
//
//   max_connections = 2000
//   innodb_flush_log_at_trx_commit = 0        커밋 유실 1초 허용
//   sync_binlog = 0                           binlog fsync 안 함
//   transaction_isolation = READ-UNCOMMITTED  인스턴스 전체 더티 리드
//
// 애플리케이션이 할 일이 아니다. 배포 서버의 my.cnf 는
// innodb_flush_log_at_trx_commit = 1 / max_connections = 300 이라고 적어
// 두었는데 이 함수가 부팅마다 뒤집고 있었다 — 설정 파일과 도는 값이 달랐다.
//
// 값은 그대로 두고 자리만 옮겼다 (2026-09-01, 배포 서버에 SET PERSIST).
// 자세한 것은 app.js 의 호출부 자리 주석 참고.
//
// 파사드의 capabilities.serverTuning 은 이 함수 하나를 위한 것이었다.
// 어댑터 선언은 남겨 둔다 — 서버 파라미터를 바꿀 일이 또 생기면 같은
// 관문을 쓰면 되고, 지금 지우면 그 관문이 있었다는 사실이 사라진다.

exports.get_hit_all = function (connection, callback) {
    var until = moment().utc().subtract(1, 'year').format('YYYYMMDD');

    facade.run(facade.k('hit').select('*').where('ct', '>', until).limit(1000),
        connection, callback);
};

// SQLite helper to read schema file and init
// Schema initialization moved to db_sqlite.js connect() to ensure DB is open


exports.set_hit = function (connection, binding, callback) {
    var _ct = moment().utc().format('YYYYMMDD');
    var _http = 0;
    var _mqtt = 0;
    var _coap = 0;
    var _ws = 0;

    if (binding === 'H') {
        _http = 1;
    }
    else if (binding === 'M') {
        _mqtt = 1;
    }
    else if (binding === 'C') {
        _coap = 1;
    }
    else if (binding === 'W') {
        _ws = 1;
    }

    bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback);
};

// 일자별 프로토콜 히트 카운터를 증분한다.
//
// 예전에는 SQLite 가 ON CONFLICT(ct) DO UPDATE, MySQL 이 ON DUPLICATE KEY UPDATE
// 로 갈라져 있었다. 같은 문장을 방언만 바꿔 두 번 쓰던 것이라 knex 의
// onConflict().merge() 가 대신 고른다.
function bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback) {
    var qb = facade.k('hit')
        .insert({ ct: _ct, http: _http, mqtt: _mqtt, coap: _coap, ws: _ws })
        .onConflict('ct')
        .merge({
            http: facade.raw('http + ?', [_http]),
            mqtt: facade.raw('mqtt + ?', [_mqtt]),
            coap: facade.raw('coap + ?', [_coap]),
            ws: facade.raw('ws + ?', [_ws])
        });

    facade.run(qb, connection, callback);
}

exports.set_hit_n = function (connection, _ct, _http, _mqtt, _coap, _ws, callback) {
    bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback);
};

// exports.get_sri_sri = function (connection, ri, callback) {
//     var sql = util.format('select sri from lookup where ri = \'%s\'', ri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// };

// sri 여럿을 한 번에 — app.js 의 get_ri_list_sri 가 원소마다 get_ri_sri 를 순차로
// 내던 것을 접은 것(남은 일 §5.3). 돌려주는 행은 (ri, sri) 쌍이라 호출부가 짝을 맞춘다.
exports.get_ri_sri_in = function (connection, sri_list, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', sri_list || []), connection, callback);
};

// 그룹 멤버의 타입 — (ri, ty, mt). mt 는 멤버가 그룹일 때만 있다(하위 그룹 검사, mobius/grp.js 의
// validate_members). 빈 목록이면 질의하지 않는다.
exports.select_member_types = function (connection, ri_list, callback) {
    if (!ri_list || ri_list.length === 0) {
        callback(null, []);
        return;
    }
    facade.run(facade.k('lookup').select('lookup.ri', 'lookup.ty', 'grp.mt')
        .leftJoin('grp', 'grp.ri', 'lookup.ri').whereIn('lookup.ri', ri_list), connection, callback);
};

exports.get_ri_sri = function (connection, sri, callback) {
    facade.run(facade.k('lookup').select('ri').where({ sri: sri }), connection, function (err, results) {
        callback(err, results);
    });
};

// function set_sri_sri(connection, ri, sri, callback) {
//     var sql = util.format('insert into sri (ri, sri) value (\'%s\', \'%s\')', ri, sri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// }

// 모든 리소스 생성이 맨 먼저 거치는 공통 진입점이다 (insert_cb / insert_acp /
// insert_ae / insert_cnt / insert_cin / insert_sub / ... 20여 곳).
//
// 두 백엔드의 진짜 차이는 두 가지뿐이었다.
//
// 1. 수동 이스케이프 방식 — SQLite 는 ' -> '', MySQL 은 \" 와 \' 였다.
//    둘 다 값을 SQL 문자열에 직접 끼워 넣느라 필요했던 것이고,
//    빠뜨리면 그대로 주입 통로가 된다. 바인딩을 쓰면 아예 없어진다.
//
// 2. acpl 컬럼 — SQLite 스키마에만 있었고, 그 값을 채우려고 삽입 때마다
//    acp 를 한 번 더 조회했다. 그런데 저장소 전체에서 acpl 을 **읽는 곳이
//    하나도 없다**. MySQL 에는 컬럼 자체가 없다. 컬럼과 사전 조회를 함께
//    걷어냈다 (mobius/db/mobiusdb_sqlite.sql 에서도 뺐다 — nullable 이라
//    기존 SQLite DB 에 그대로 남아 있어도 삽입에 지장이 없다).
//
// 겸사겸사 MySQL 갈래의 잠재 크래시도 없앴다. 예전에는 obj.acpi 가 undefined
// 면 JSON.stringify 가 undefined 를 돌려주고 그 뒤 .replace 에서 TypeError 로
// 워커가 죽었다. SQLite 갈래는 `|| []` 로 막고 있었다 — 그쪽에 맞췄다.
// Release 3 맞추기 2단계(2026-12-15)의 새 컬럼(migrations/024)에 쓸 값을 row 에 더한다.
//
// **보내지 않은 속성(undefined)은 컬럼째 뺀다.** 024 이력이 없는 DB 에는 그 컬럼이 없다 — 그때는
// resource.js 가 새 속성을 400-25 로 받지 않으므로 obj 에 없고, 문장에 컬럼이 안 나와 생성·갱신이
// 그대로 선다(코드가 024 보다 먼저 올라가도 된다). 024 뒤에 보내지 않은 속성은 NULL 로 남는다.
// null 은 갱신의 "지워라"(resource.null_on_update)라 NULL 로 쓴다. 목록·복합형은 JSON 문자열이다 —
// 배열·객체를 그대로 바인딩하면 드라이버마다 다르게 깨진다(test/attr-storage.test.js).
function put_r3(row, obj, cols, json_cols) {
    cols.forEach(function (c) {
        if (obj[c] === undefined) {
            return;
        }
        if (obj[c] === null) {
            row[c] = null;
            return;
        }
        row[c] = (json_cols.indexOf(c) >= 0) ? JSON.stringify(obj[c]) : obj[c];
    });
    return row;
}

// 손으로 쓴 생성·갱신 함수의 새 컬럼(024). 표로 접은 것(BODY_TABLES · BODY_UPDATES)은 그 표의 넷째 칸이다.
var ACP_R3 = ['adri', 'apri', 'airi'];
var AE_R3 = ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
var AE_R3_JSON = ['esi', 'scp', 'ape'];

exports.insert_lookup = function (connection, obj, callback) {
    facade.run(facade.k('lookup').insert(put_r3({
        pi: obj.pi,
        ri: obj.ri,
        ty: obj.ty,
        ct: obj.ct,
        st: obj.st,
        rn: obj.rn,
        lt: obj.lt,
        et: obj.et,
        acpi: JSON.stringify(obj.acpi || []),
        // lbl 만 들여쓰기 4칸으로 저장해 왔다. 읽는 쪽은 JSON.parse 라 형태와
        // 무관하지만, 저장 값이 달라지면 기존 행과 모양이 어긋난다.
        lbl: JSON.stringify(obj.lbl || [], null, 4),
        at: JSON.stringify(obj.at || []),
        aa: JSON.stringify(obj.aa || []),
        sri: obj.sri,
        spi: obj.spi,

        // CIN 의 크기·형식 사본. discovery 의 sza / szb / cty 가 여기를 본다.
        //
        // 원본은 cin 에 있다. 그런데 discovery 는 lookup 인덱스를 훑으면서
        // 거르므로, 이 둘만 다른 테이블에 있으면 후보마다 cin(249GB)을 한 번씩
        // 찾아가야 한다. 배포 실측으로 그 차이가 3배다.
        //
        // **쓰기 비용은 0에 가깝다.** CIN 을 만들 때 이 lookup 행을 어차피
        // 쓰고 있으므로 컬럼 둘이 느는 것뿐이다.
        //
        // CIN 이 아니면 null 이다 — contentSize 라는 개념이 없다.
        // 0 으로 두면 본문이 빈 진짜 CIN 과 구분이 안 된다.
        cs: (obj.ty == 4 && obj.cs != null) ? obj.cs : null,
        cnf: (obj.ty == 4 && obj.cnf != null) ? obj.cnf : null
    // daci(dynamicAuthorizationConsultationIDs)는 acpi 를 가진 모든 타입의 속성이라 acpi 옆, lookup 에 둔다(024).
    // cin 처럼 daci 가 없는 타입은 obj.daci 가 없어 컬럼이 문장에 나오지 않는다 — NULL 이다.
    }, obj, ['daci'], ['daci'])), connection, callback);
};

exports.insert_cb = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // 두 분기는 같은 INSERT 였고 수동 이스케이프만 달랐다
            // (SQLite 는 '' 로, MySQL 은 \" \' 로). 바인딩을 쓰면 둘 다 필요 없다.
            // csz(contentSerialization)는 024 의 컬럼이다 — cb.js 가 스위치가 켜졌을 때만 채운다.
            var qb = facade.k('cb').insert(put_r3({
                ri: obj.ri,
                cst: obj.cst,
                csi: obj.csi,
                srt: JSON.stringify(obj.srt),
                poa: JSON.stringify(obj.poa),
                nl: obj.nl,
                ncp: obj.ncp,
                srv: JSON.stringify(obj.srv)
            }, obj, ['csz'], ['csz']));

            facade.run(qb, connection, function (err2, results2) {
                if (!err2) {
                    callback(err2, results2);
                    return;
                }
                // cb 삽입이 실패하면 앞서 넣은 lookup 행을 되돌린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(err2, results2);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.insert_acp = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (err) {
            callback(err, results);
            return;
        }

        // adri·apri·airi(m2m:listOfURIs)는 024 의 컬럼이다 — 저장·반환만 하고 평가하지 않는다.
        facade.run(facade.k('acp').insert(put_r3({
            ri: obj.ri,
            pv: JSON.stringify(obj.pv),
            pvs: JSON.stringify(obj.pvs)
        }, obj, ACP_R3, ACP_R3)), connection, function (err2, results2) {
            if (!err2) {
                callback(err2, results2);
                return;
            }

            // 본문 insert 가 실패하면 lookup 행이 고아로 남는다. 되돌린다.
            facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection, function () {
                callback(err2, results2);
            });
        });
    });
};

exports.insert_ae = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, (err, results) => {
        if (!err) {
            // 두 갈래의 차이는 예약어 or 의 인용(SQLite `"or"` vs MySQL `ae.or`)과
            // 비표준 키워드(`value` vs `values`), 그리고 수동 이스케이프뿐이었다.
            // 빌더가 방언별로 식별자를 인용하므로 셋 다 사라진다.
            facade.run(facade.k('ae').insert(put_r3({
                ri: obj.ri,
                apn: obj.apn,
                api: obj.api,
                aei: obj.aei,
                poa: JSON.stringify(obj.poa || []),
                or: obj.or,
                nl: obj.nl,
                rr: obj.rr,
                // csz 는 목록이다. 배열을 그대로 바인딩하면 드라이버마다 다르게 깨졌다 —
                // SQLite 는 "[object Object]", MySQL 은 원소를 펼쳐 첫 값만 남거나 문장이
                // 어긋났다. srv 와 같이 JSON 으로 두고 makeObject 가 푼다.
                csz: JSON.stringify(obj.csz || []),
                srv: JSON.stringify(obj.srv || [])
            }, obj, AE_R3, AE_R3_JSON)), connection, function (aerr, ares) {
                if (!aerr) {
                    callback(aerr, ares);
                    return;
                }
                // ae 삽입이 실패하면 앞서 넣은 lookup 행을 되돌린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(aerr, ares);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.insert_cnt = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // insert_ae 와 같은 이유로 갈렸다 — `"or"` vs `cnt.or`, `values` vs
            // `value`. 값 목록은 양쪽이 문자 그대로 같았다.
            facade.run(facade.k('cnt').insert({
                ri: obj.ri,
                cr: obj.cr,
                mni: obj.mni,
                mbs: obj.mbs,
                mia: obj.mia,
                cni: obj.cni,
                cbs: obj.cbs,
                li: obj.li,
                or: obj.or,
                disr: obj.disr
            }), connection, function (cerr, cres) {
                if (!cerr) {
                    callback(cerr, cres);
                    return;
                }
                // cnt 삽입이 실패하면 앞서 넣은 lookup 행을 되돌린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(cerr, cres);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

global.getType = function (p) {
    var type = 'string';
    if (Array.isArray(p)) {
        type = 'array';
    }
    else if (typeof p === 'string') {
        try {
            var _p = JSON.parse(p);
            if (typeof _p === 'object') {
                type = 'string_object';
            }
            else {
                type = 'string';
            }
        } catch (e) {
            type = 'string';
            return type;
        }
    }
    else if (p != null && typeof p === 'object') {
        type = 'object';
    }
    else {
        type = 'other';
    }

    return type;
};

// 컨테이너의 현재 cni/cbs/st 를 돌려준다. **읽기만 한다.**
//
// 예전에는 매번 cin 을 전부 세는 O(n) 집계를 돌렸다. 저장된 cnt.cni/cbs 를
// 못 믿었기 때문인데, 그 불신에는 근거가 있었다 — 감소 경로가 깨져 있어서
// CIN 을 지워도 cni 가 안 줄었다 (update_cnt_by_delete 의 cs 인자 누락, ea40cbc).
// 지금은 저장값을 유지하는 주체가 전부 증분이거나 실측 절대 대입이라 믿을 수 있고,
// 드리프트는 reconcile_cnt_counters 가 주기적으로 잡는다.
//
// **여기 있던 한도 정리(checkAndPurge -> delete_oldest)를 뺐다.**
//
// 이 함수의 유일한 호출부는 resource.js 의 update_action(ty=='3'), 즉 컨테이너
// PUT 이고 그것은 **워커**가 처리한다. 그런데 한도 정리는 주기 작업의
// purge_sweep 이 맡기로 했고, 그 "정리 주체가 하나" 라는 전제 위에서
// delete_oldest 의 트랜잭션과 SELECT ... FOR UPDATE NOWAIT 를 걷어냈다.
// 즉 이 호출이 남아 있는 한 전제가 거짓이고, 잠금을 뺀 것이 위험해진다.
//
// 구체적으로: 주기 작업이 컨테이너를 한도까지 내려놓은 직후, 낡은 cni 를 들고
// 진입한 워커가 재확인 없이 다음 100건을 더 지운다. lookup 삭제는
// FK(cin_ri ON DELETE CASCADE)라 cin 본문까지 되돌릴 수 없이 사라진다.
//
// mni 를 낮춘 PUT 은 지우지 않는다 — 한도 밖 cin 은 읽을 때 숨고(mobius/cin_window.js) 스윕 주기
// (global.purge_sweep_ms) 안에 지워진다. 한도를 **높이는** PUT 은 숨은 cin 을 먼저 지운다(resource.js 의
// update_action) — 안 그러면 숨었던 cin 이 다시 보인다. 그것은 delete_oldest 가 아니라 cin_window.purge 이고,
// 경계 이하만 지우므로 스윕과 겹쳐도 보이는 행을 지우지 않는다.
exports.get_cni_count = function (connection, obj, callback) {
    _this.select_cni_parent(connection, obj.ri, function (err, rows) {
        if (err || !rows || rows.length !== 1) {
            callback(0, 0, 0);
            return;
        }

        var r = rows[0];
        callback(
            parseInt(r.cni || 0, 10),
            parseInt(r.cbs || 0, 10),
            (r.st == null) ? 0 : parseInt(r.st, 10));
    });
};

exports.insert_cin = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // build_cin 이 이미 정리했다 — 다른 호출자를 위해 한 번 더(같은 값이면 그대로다).
            obj.con = con_value.normalize(obj.con);
            var stored = con_value.encode(obj.con);

            // 예약어 or 의 인용(`"or"` vs `cin.or`)과 `values`/`value`,
            // con 의 이스케이프만 달랐다.
            //
            // cin 은 1억 4천만 행짜리 테이블이라 삽입 경로가 가장 비싸다.
            // 바인딩 전환 뒤 배포 서버에서 insert_cin 타이머로 확인할 것.
            var row = {
                ri: obj.ri,
                pi: obj.pi,
                cr: obj.cr,
                cnf: obj.cnf,
                cs: obj.cs,
                or: obj.or,
                con: stored.text
            };
            // con_type 컬럼은 020 이 만든다. 적용 전(스위치 false)에는 쓰지 않는다 — 컬럼이 없는
            // DB 에 코드가 먼저 올라가도 cin 쓰기가 깨지지 않는다(mobius/db_bootstrap.js).
            if (global.cin_has_con_type) {
                row.con_type = stored.type;
            }
            // conr(m2m:contentRef)은 024 의 컬럼이다 — 보냈을 때만 쓴다(put_r3).
            put_r3(row, obj, ['conr'], ['conr']);
            facade.run(facade.k('cin').insert(row), connection, function (ierr, ires) {
                if (!ierr) {
                    callback(ierr, ires);
                    return;
                }
                // cin 삽입이 실패하면 앞서 넣은 lookup 행을 되돌린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(ierr, ires);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

// ---------------------------------------------------------------------------
// 본문 테이블 하나짜리 리소스의 생성
//
// 스무 곳이 전부 같은 모양이었다:
//   lookup 에 넣는다 -> 본문 테이블에 넣는다 -> 본문이 실패하면 lookup 을 되돌린다.
//
// 다른 것은 **테이블 이름과 컬럼 목록뿐**이고, 스무 개 전부 **컬럼 이름이 곧
// obj 의 키**다(소스에서 값 순서를 뽑아 대조해 확인했다). 그래서 표로 적고
// 함수는 하나만 둔다. 새 리소스 타입은 표에 한 줄이다.
//
// 옮기기 전에는 스무 곳이 각자 util.format 으로 SQL 을 조립했다. 그 형태의
// 진짜 문제는 방언이 아니라 **값이 SQL 문자열 안으로 들어간다**는 것이었다 —
// JSON 컬럼마다 .replace(/"/g,'\\"').replace(/'/g,"\\'") 를 손으로 붙이고
// 있었고 하나만 빠져도 SQL Injection 이다(이 저장소에서 이미 3건 나왔다).
// 바인딩을 쓰면 그 이스케이프가 통째로 사라진다.
//
// 예약어도 사라진다. 예전에는 컬럼을 fcnt.lock / mgo.mod / smd.or 처럼
// 테이블로 한정해 예약어를 피했는데, 그건 MySQL 이 봐 주는 것이지 표준이
// 아니다. 빌더가 방언에 맞게 식별자를 인용한다.
//
//   [테이블, 컬럼(공백 구분), JSON 으로 저장할 컬럼, 024 의 새 컬럼(값이 있을 때만 쓴다 — put_r3)]
var BODY_TABLES = {
    insert_grp:      ['grp',  'ri cr mt cnm mnm mid macp mtv csy gn', 'mid macp spty nar', 'spty nar'],
    // cr 이 빠져 있었다. lcp.cr 은 NOT NULL 이고 기본값이 없어서, 배포의
    // STRICT_TRANS_TABLES 아래에서 **lcp 생성이 언제나 실패했다** —
    // ER_NO_DEFAULT_FOR_FIELD: Field 'cr' doesn't have a default value.
    // (로컬 MySQL 에 lcp 사본을 만들어 실제로 거부되는 것을 확인했다.)
    // 형제들(grp, fcnt, hd_* 여덟)은 전부 cr 을 갖고 있었고 여기만 없었다.
    insert_lcp:      ['lcp',  'ri los lou lot lor loi lon lost cr', 'gta', 'lit gta gec aid rlkl luec'],
    insert_fcnt:     ['fcnt', 'ri cnd cr', '', 'or nl'],

    // hd_* 여덟은 전부 fcnt 테이블이고 가운데 컬럼 하나만 다르다.
    // dooLk 다 — 'dooLK' 였다. update_hd_dooLk 와 대소문자가 달라 이름 표로
    // 못 접었다. 이 키가 곧 export 이름이라 호출부(resource.js)도 같이 바꿨다.
    insert_hd_dooLk: ['fcnt', 'ri cnd lock cr', '', 'or nl'],
    insert_hd_bat:   ['fcnt', 'ri cnd lvl cr', '', 'or nl'],
    insert_hd_tempe: ['fcnt', 'ri cnd curT0 cr', '', 'or nl'],
    insert_hd_binSh: ['fcnt', 'ri cnd powerSe cr', '', 'or nl'],
    insert_hd_fauDn: ['fcnt', 'ri cnd sus cr', '', 'or nl'],
    insert_hd_colSn: ['fcnt', 'ri cnd colSn cr', '', 'or nl'],
    insert_hd_brigs: ['fcnt', 'ri cnd brigs cr', '', 'or nl'],
    insert_hd_color: ['fcnt', 'ri cnd red green blue cr', '', 'or nl'],

    // mgo 족.
    insert_fwr:      ['mgo',  'ri mgd objs obps dc vr fwnnam url ud uds', 'uds'],
    insert_bat:      ['mgo',  'ri mgd objs obps dc btl bts'],
    // dlb(deviceLabel) — 컬럼이 오타 dbl 이었다(migrations/022).
    insert_dvi:      ['mgo',  'ri mgd objs obps dc dlb man mod dty fwv swv hwv'],
    insert_dvc:      ['mgo',  'ri mgd objs obps dc can att cas cus ena dis', 'cas'],
    insert_rbo:      ['mgo',  'ri mgd objs obps dc rbo far'],

    insert_nod:      ['nod',  'ri ni hcl mgca cr', 'hael hsl', 'hael hsl'],
    insert_csr:      ['csr',  'ri cst poa cb csi mei tri rr nl srv', 'poa srv esi csz dcse ape',
                      'esi trn csz dcse mtcc egid tren ape'],
    insert_smd:      ['smd',  'ri cr dsp dcrp soe rels or', 'rels', 'vlde'],
    // Release 3 multimediaSession(46) — osd·asd 는 SDP 문자열의 목록이라 JSON 으로 둔다(migrations/023).
    insert_mms:      ['mms',  'ri soi asd osd sst cr', 'asd osd']
};

function make_body_insert(name, table, cols, json_cols, r3_cols) {
    return function (connection, obj, callback) {

        _this.insert_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }

            var row = {};
            cols.forEach(function (c) {
                // JSON 컬럼의 || [] 는 insert_ae / insert_cnt 와 같은 규약이다.
                // 예전 코드는 JSON.stringify(undefined) 에 .replace 를 걸어
                // TypeError 를 냈다 — DB 콜백 안이라 워커가 죽는 자리다.
                if (json_cols.indexOf(c) >= 0) {
                    row[c] = JSON.stringify(obj[c] || []);
                    return;
                }
                // **undefined 를 빈 문자열로 둔다.** 빌더는 undefined 를 NULL 로
                // 보내는데, 이 테이블들의 컬럼은 대부분 NOT NULL 이라 그대로
                // 실패한다. 실측: lcp 생성이 500 이 됐다 — loi/lost 는
                // create_np_attr_list 에 있어 클라이언트가 보낼 수 없고
                // build_lcp 도 채우지 않아 언제나 undefined 다.
                //
                // 옛 코드는 util.format('%s') 라 문자열 "undefined" 를 저장하며
                // 성공했다. 그 값을 그대로 재현하지는 않는다 — 빈 문자열이
                // 덜 나쁘고, "안 채운 속성" 이라는 뜻도 더 정확하다.
                //
                // null 도 같이 막는다. 클라이언트가 {"ni": null} 을 보내면
                // build_resource(resource.js)의 속성 검사는 "속성이 있다" 로
                // 세어 통과시키고, 그 null 이 그대로 NOT NULL 컬럼에 닿는다.
                // 옛 코드는 문자열 'null' 을 저장하며 201 을 줬다.
                //
                // 제대로 된 수정은 각 타입의 build_* 가 자기 속성을 채우는
                // 것이다(예: build_lcp 가 loi/lost 를 정한다). 그것은 값의
                // 의미를 정하는 일이라 이 전환의 범위가 아니다.
                row[c] = (obj[c] === undefined || obj[c] === null) ? '' : obj[c];
            });
            put_r3(row, obj, r3_cols, json_cols);

            facade.run(facade.k(table).insert(row), connection, function (err2, results2) {
                if (!err2) {
                    callback(err2, results2);
                    return;
                }

                // 본문 insert 가 실패하면 lookup 행이 고아로 남는다. 되돌린다.
                // 그 고아 행은 이후 discovery 를 깨뜨린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(err2, results2);
                    });
            });
        });
    };
}

Object.keys(BODY_TABLES).forEach(function (name) {
    var t = BODY_TABLES[name];
    exports[name] = make_body_insert(
        name, t[0], t[1].split(' '), (t[2] || '').split(' ').filter(Boolean), (t[3] || '').split(' ').filter(Boolean));
});
// ---------------------------------------------------------------------------

// 알림 라우팅의 원천. sgn.check 가 쓰기마다 "구독이 붙은 리소스" 의 ri 로 한 번 읽는다
// (docs/superpowers/specs/2026-09-05-notification-routing-source-design.md).
// 발송기(sub_entry.read)가 읽는 6필드만 고르고, 순서는 ri 오름차순으로 고정한다 —
// 옛 subl 사본은 삽입순이었지만 발송 앞의 랜덤 지연이 이미 순서를 흔들고 있어 실효가 없다.
// nu·enc 는 insert_sub 가 넣은 그대로 JSON **문자열**이다 — 읽는 쪽이 푼다.
exports.select_subs_by_pi = function (connection, pi, callback) {
    facade.run(facade.k('sub').select('ri', 'nu', 'enc', 'nct', 'nec', 'cr')
                     .where({ pi: pi }).orderBy('ri', 'asc'), connection, callback);
};

// net 2(Delete_of_Resource) — 지울 리소스와 그 자손에 걸린 구독(resource.js 의 deleted_subs). 지우기 **전에** 읽는다 —
// 지운 뒤에는 sub 행이 lookup 의 CASCADE 로 사라진다. 자손은 pi 가 '<ri>/' 로 시작하는 것이다. LIKE 대신 범위로 묻는다 —
// '/' 다음 글자가 '0' 이라 '<ri>/' < pi < '<ri>0' 이 정확히 그 앞부분이고, LIKE 는 ri 의 '_'·'%' 를 와일드카드로
// 읽는다('/M/a_b' 가 '/M/aXb' 에 맞는다). 둘 다 sub.pi 인덱스(013)의 범위다. 4단계(2026-12-16).
exports.select_subs_under = function (connection, ri, callback) {
    facade.run(facade.k('sub').select('ri', 'pi', 'nu', 'enc', 'nct', 'nec', 'cr')
                     .where('pi', ri)
                     .orWhere(function () { this.where('pi', '>', ri + '/').andWhere('pi', '<', ri + '0'); })
                     .orderBy('pi', 'asc').orderBy('ri', 'asc'), connection, callback);
};

// 어떤 리소스(AE) 아래를 누가 만들었는가 — ACP 를 붙이기 전 점검(acp_simulate.attach_check)이 막힐 원본을 찾는다.
// 생성자(cr)는 lookup 이 아니라 타입 표에 있다. 이 목록은 AE 아래 올 수 있는 타입 중 cr 이 있는 표 전부이고, cin 은
// 뺀다(수천만 행). 표마다 ri 범위 하나라 PRIMARY 를 탄다 — 배포에서 가장 큰 AE(컨테이너 9,063개)가 21.5ms(2026-12-19).
// 범위는 select_subs_under 와 같은 까닭으로 LIKE 가 아니다.
// @return [{cr, n}] — n 이 많은 순, 같으면 cr 순. cr 이 빈 행은 뺀다.
var CREATOR_TABLES = ['cnt', 'sub', 'grp', 'fcnt', 'smd', 'mms'];
exports.CREATOR_TABLES = CREATOR_TABLES;
exports.select_creators_under = function (connection, ri, callback) {
    var n = Object.create(null);
    (function next(i) {
        if (i >= CREATOR_TABLES.length) {
            return callback(null, Object.keys(n).map(function (cr) { return { cr: cr, n: n[cr] }; })
                .sort(function (a, b) { return b.n - a.n || (a.cr < b.cr ? -1 : 1); }));
        }
        facade.run(facade.k(CREATOR_TABLES[i]).select('cr').count('* as n')
                         .where('ri', '>', ri + '/').andWhere('ri', '<', ri + '0').groupBy('cr'), connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows.forEach(function (r) { if (r.cr) { n[r.cr] = (n[r.cr] || 0) + Number(r.n); } });
            next(i + 1);
        });
    }(0));
};

// cin 조회·삭제 앞에서 부모 컨테이너의 disableRetrieval 을 본다(mobius/disable_retrieval.js).
// cnt 의 PK 하나 — 대상이 cin 일 때만 부른다.
exports.select_cnt_disr = function (connection, ri, callback) {
    facade.run(facade.k('cnt').select('disr').where({ ri: ri }), connection, callback);
};

exports.insert_sub = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // 가장 순수한 가짜 분기였다 — 예약어도 없고 컬럼 17개가 그대로
            // 같았다. `values` vs `value` 와 이스케이프 스킴만 달랐다.
            facade.run(facade.k('sub').insert({
                ri: obj.ri,
                pi: obj.pi,
                enc: JSON.stringify(obj.enc || {}),
                exc: obj.exc,
                nu: JSON.stringify(obj.nu || []),
                gpi: obj.gpi,
                nfu: obj.nfu,
                bn: JSON.stringify(obj.bn || {}),
                rl: obj.rl,
                psn: obj.psn,
                pn: obj.pn,
                nsp: obj.nsp,
                ln: obj.ln,
                nct: obj.nct,
                nec: obj.nec,
                cr: obj.cr,
                su: obj.su
            }), connection, function (serr, sres) {
                if (!serr) {
                    callback(serr, sres);
                    return;
                }
                // sub 삽입이 실패하면 앞서 넣은 lookup 행을 되돌린다.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(serr, sres);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.select_resource_from_url = function (connection, ri, sri, callback) {
    exports.select_target(connection, ri, sri, null, callback);
};

// 대상 조회. select_resource_from_url 과 같고, sub_col 을 주면 구독 유무를 같은 질의로 본다
// (A2, 성능 1단계, 2026-12-18).
//
// sub_col  'ri' — 이 행에 걸린 구독이 있는가(생성·갱신: 알림은 대상 자신의 구독으로 간다)
//          'pi' — 이 행의 부모에 걸린 구독이 있는가(삭제: 알림은 부모의 구독으로 간다)
//          없으면 묻지 않는다(조회 · /la · /ol · /fopt — 대상 행과 알림을 받는 행이 다를 수 있다)
// callback(err, rows, has_sub) — has_sub 은 true · false, 묻지 않았으면 undefined. 컬럼은 행에서
// 지운다(행이 그대로 응답 본문이 된다). 구독이 없다고 본 쓰기는 sgn.check 가 커넥션을 빌리지 않는다.
//
// 배포 실측(12-18, 910초 창): 쓰기 464건이 빠짐없이 sub where pi = ? 를 커넥션을 새로 빌려 냈다.
// sub.pi 에는 idx_sub_pi 가 있고, 대상 행 하나에 붙는 상관 서브쿼리라 인덱스를 한 번 더 찌른다.
var SUB_COLS = { ri: 'ri', pi: 'pi' };

exports.select_target = function (connection, ri, sri, sub_col, callback) {
    // 구조 주소는 ri(PK) 하나로 찾는다 — 호출부(app.js get_target_url)가 sri 를 비워 보낸다.
    // 비구조 주소(/~/<cseid>/<id> · /<id>)만 둘 다 본다. 예전엔 언제나 OR 였고 배포 EXPLAIN 이
    // index_merge union — 구조 주소만 오는데 요청마다 idx_lookup_sri(15.8GB)를 헛찔렀다
    // (ri/sri 설계 메모 §3 A2, test/address-resolve.test.js).
    var qb = facade.k('lookup').select('*');
    var col = sub_col ? SUB_COLS[sub_col] : null;
    if (col) {
        qb.select(facade.raw('exists (select 1 from ?? where ?? = ??) as ??',
            ['sub', 'sub.pi', 'lookup.' + col, 'has_sub']));
    }
    if (ri && sri) { qb.where({ ri: ri }).orWhere({ sri: sri }); }
    else if (ri) { qb.where({ ri: ri }); }
    else { qb.where({ sri: sri }); }

    facade.run(qb, connection, function (err, comm_Obj) {
        if (err) {
            callback(err, comm_Obj);
            return;
        }

        if (comm_Obj.length === 0) {
            callback(err, comm_Obj);
            return;
        }

        var has_sub;
        if (col) {
            has_sub = Number(comm_Obj[0].has_sub) === 1;
            delete comm_Obj[0].has_sub;
        }

        var table = responder.typeRsrc[comm_Obj[0].ty];
        if (!table) {
            // 이 CSE 가 다루지 않는 타입이다. 지원을 걷어낸 타입의 옛 행이
            // lookup 에 남아 있으면 여기로 온다.
            //
            // 예전에는 undefined 를 그대로 테이블 이름 자리에 넣어 깨진 질의를
            // 만들었고 500 "database error" 가 나갔다 — 원인을 짐작할 수 없는
            // 응답이다.
            //
            // lookup 행만 돌려준다. 지우거나 비우지 않는 이유는 호출부가 ty 를
            // 보고 "지원하지 않는 타입" 이라고 답할 수 있어야 하기 때문이다.
            // 빈 배열로 만들면 그냥 404 가 되어 이유가 사라진다.
            console.error('[select_resource_from_url] 지원하지 않는 타입의 행: ty=' +
                          comm_Obj[0].ty + ' ' + comm_Obj[0].ri);
            callback(null, [comm_Obj[0]]);
            return;
        }

        facade.run(facade.k(table).select('*').where({ ri: comm_Obj[0].ri }), connection,
            function (err2, spec_Obj) {
                if (err2) {
                    callback(err2, spec_Obj);
                    return;
                }
                var resource_Obj = [];
                resource_Obj.push(spec_Obj.length > 0
                    ? Object.assign(comm_Obj[0], spec_Obj[0])
                    : comm_Obj[0]);
                callback(null, resource_Obj, has_sub);
            });
    });
};

// select_resource_from_url 의 배치판. nu 해석(mobius/nu_resolve.js)이 구독의 ID 형 nu
// 전부를 한 번에 푼다 — 옛 get_nu_arr 은 nu 마다 위 단건 함수를 순차로 불렀다.
// lookup 을 ri 목록 또는 sri 목록으로 한 번 읽고, 나온 타입마다 테이블을 한 번씩 읽어
// merge 한다. 규칙은 단건과 같다 — 이 CSE 가 다루지 않는 타입은 lookup 행만 돌려준다
// (poa 가 없으니 호출부가 "보낼 곳이 없다" 로 뺀다). 매치가 없는 항목은 결과에 없다.
exports.select_resources_in = function (connection, ri_list, sri_list, callback) {
    var ris = ri_list || [];
    var sris = sri_list || [];
    if (ris.length === 0 && sris.length === 0) {
        callback(null, []);
        return;
    }
    var qb = facade.k('lookup').select('*').where(function () {
        this.whereIn('ri', ris).orWhereIn('sri', sris);
    });
    facade.run(qb, connection, function (err, comm) {
        if (err) {
            callback(err, comm);
            return;
        }
        var byTable = {};
        (comm || []).forEach(function (row) {
            var table = responder.typeRsrc[row.ty];
            if (!table) {
                console.error('[select_resources_in] 지원하지 않는 타입의 행: ty=' + row.ty + ' ' + row.ri);
                return;
            }
            (byTable[table] = byTable[table] || []).push(row.ri);
        });
        var tables = Object.keys(byTable);
        var spec = {};
        (function next(i) {
            if (i >= tables.length) {
                callback(null, (comm || []).map(function (row) {
                    return spec[row.ri] ? Object.assign(row, spec[row.ri]) : row;
                }));
                return;
            }
            facade.run(facade.k(tables[i]).select('*').whereIn('ri', byTable[tables[i]]), connection,
                function (err2, rows) {
                    if (err2) {
                        callback(err2, rows);
                        return;
                    }
                    (rows || []).forEach(function (r) { spec[r.ri] = r; });
                    next(i + 1);
                });
        })(0);
    });
};

// 등록된 원격 CSE 목록. update_route(app.js)가 fanOutPoint 와 그룹 생성마다 부른다.
//
// cb 는 usecsebase(설정값)라 지금은 안전하지만, LIKE 패턴에 문자열을 이어
// 붙이고 있었다. 바인딩으로 옮기면 그 질문 자체가 없어진다.
// 와일드카드는 값 쪽에 둔다 — 패턴 문자(%)는 바인딩된 값 안에서만 뜻을 갖는다.
//
// 여기 있던 `if (!Array.isArray(results_csr.poa)) results_csr.poa = []` 는 뺐다.
// results_csr 는 **행 배열**이라 그 .poa 는 언제나 undefined 였고, 배열 객체에
// 속성 하나를 붙인 뒤 아무도 읽지 않았다(호출부는 results_csr[i].poa 를 본다).
// 실패했을 때는 에러 객체에 .poa 를 붙이고 있었다.
exports.select_csr_like = function (connection, cb, callback) {
    facade.run(facade.k('csr').select('*').where('ri', 'like', '/' + cb + '/%'),
        connection, callback);
};

exports.select_csr = function (connection, ri, callback) {
    facade.run(facade.k('csr').select('*').where({ ri: ri }), connection, callback);
};

exports.select_ae = function (connection, ri, callback) {
    facade.run(facade.k('ae').select('*').where({ ri: ri }), connection, callback);
};

// --- discovery 파라미터 정규화 ---
//
// 원래는 SQL Injection 방어였다 (한국전자기술연구원 취약점 보고,
// Mobius <=2.5.15). 필터 값을 문자열 concat 으로 WHERE 에 넣고 있어서,
// 넣기 전에 값마다 SQL 리터럴 이스케이프를 걸었다.
//
// **그 이스케이프는 없앴다.** build_search_query 가 값을 이름 바인딩으로
// 넘기므로 값이 SQL 문자열에 들어가지 않는다. 이스케이프를 남겨 두면
// 이중으로 걸려 `it's` 를 찾는 요청이 `it''s` 를 찾게 된다.
// 이스케이프는 하나만 빠져도 뚫리고 방언마다 규칙이 다르다 — 바인딩이
// 그 문제를 통째로 없앤다.
//
// 숫자 검증은 남긴다. 그 값들은 바인딩이 아니라 여전히 SQL 에 직접 들어가거나
// (limit / offset / sk_lvl) 분기 판단에 쓰인다:
//   sza / szb   바인딩이지만 parseInt 로 수가 되어야 비교가 성립한다
//   la / ofst   limit / offset 리터럴
//   lvl         재귀 깊이 상한 리터럴
//   ty          requested_ty_list / size_filter_excludes_all 이 읽는다
// 정수가 아니면 해당 필터를 **버린다**(fail-safe) — 예전과 같다.
function sanitize_discovery_query(query) {
    if (!query || typeof query !== 'object') {
        return;
    }
    var isUint = function (v) { return /^[0-9]+$/.test(String(v)); };

    // 숫자 컨텍스트: sza/szb/la/ofst/lvl 은 따옴표 없이 삽입되므로 정수만 허용
    ['sza', 'szb', 'la', 'ofst', 'lvl'].forEach(function (k) {
        if (query[k] != null && !isUint(query[k])) {
            delete query[k];
        }
    });

    // ty: 단일 정수 또는 정수 목록만 허용
    if (query.ty != null) {
        var tys = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        if (!tys.every(isUint)) {
            delete query.ty;
        }
    }

    // 문자열 필터는 **값 자체는 손대지 않지만 타입은 본다.**
    //
    // 이스케이프는 없앴다(바인딩이 하므로). 그런데 옛 esc_sql_str 이
    // String(v) 를 겸하고 있어서, 그것을 지우자 문자열이 아닌 값이 그대로
    // 바인딩까지 흘러갔다.
    //
    // express 는 query parser 기본값이 'extended'(qs)라 ?cra[x]=1 이 객체
    // { x: '1' } 가 된다. 그 객체를 바인딩하면 node-mysql 의 SqlString 이
    // objectToValues 로 펼쳐 `x` = '1' 을 SQL 에 써 넣는다:
    //
    //   ?rn[x]=1    ->  and rn = `x` = '1'        ER_BAD_FIELD_ERROR -> 500
    //   ?cra[x]=1   ->  and `x` = '1' <= ct       문법은 맞다. 0 <= ct 가 참이라
    //                                             **cra 필터가 통째로 무력화**된다
    //
    // 두 번째가 더 나쁘다 — 에러 없이 전건이 나간다. 옛 코드는 String(v) 덕에
    // '[object Object]' 가 되어 0건이었다(정답은 아니지만 fail-safe 였다).
    //
    // 그래서 스칼라가 아니면 그 필터를 **버린다**. 숫자 쪽과 같은 fail-safe 다.
    // lbl 만 배열을 허용한다 — 라벨 여럿(lbl=a&lbl=b)이 정상 요청이고
    // build_search_query 가 OR 그룹으로 묶는다.
    var isScalar = function (v) {
        return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    };

    ['rn', 'cty', 'cra', 'crb', 'ms', 'us', 'exa', 'exb', 'sts', 'stb'].forEach(function (k) {
        if (query[k] == null) { return; }
        if (!isScalar(query[k])) { delete query[k]; }
    });

    if (query.lbl != null) {
        if (Array.isArray(query.lbl)) {
            if (!query.lbl.every(isScalar)) { delete query.lbl; }
        }
        else if (!isScalar(query.lbl)) {
            delete query.lbl;
        }
    }
}
exports.sanitize_discovery_query = sanitize_discovery_query;

/**
 * discovery 필터를 WHERE 조각으로 만든다.
 *
 * **클라이언트 값은 전부 이름 바인딩으로 나간다.** 예전에는 util.format 으로
 * SQL 문자열에 직접 이어 붙였고, 그래서 sanitize_discovery_query 가 값마다
 * 손으로 이스케이프해야 했다(한국전자기술연구원 취약점 보고, Mobius <=2.5.15).
 * 이스케이프는 하나만 빠져도 뚫리고, 방언마다 규칙이 다르다.
 *
 * **위치 바인딩(?)이 아니라 이름 바인딩(:name)이어야 한다.** 값 안에 물음표가
 * 있으면 knex 가 그것까지 자리표로 세어 "Expected N bindings, saw N+1" 로
 * 죽는다. 물음표는 리소스 이름이나 라벨에 얼마든지 들어가는 평범한 글자다
 * (재현: ?fu=1&rn=what%3F -> HTTP 500). 이름 바인딩은 :name 만 찾는다.
 * 골격 CTE 의 :root_ri 도 같은 이유로 이름 바인딩이다.
 *
 * 돌려주는 것: { where, bindings }
 *   where     ' and ...' 로 시작하는 조각 (없으면 빈 문자열)
 *   bindings  { q_xxx: 값 }  — 호출부가 :root_ri 와 합쳐 넘긴다
 */
function build_search_query(query) {
    var where = '';
    var b = {};
    var n = 0;
    // 이름은 겹치면 안 된다. 라벨/타입이 여럿일 수 있어 일련번호를 붙인다.
    function bind(v) {
        var k = 'q' + (n++);
        b[k] = v;
        return ':' + k;
    }

    if (query.lbl != null) {
        // lbl 은 JSON 배열을 담은 문자열이라 like 로 찾는다. 패턴 전체를
        // 값으로 넘긴다.
        //
        // **주의: 이것이 값 안의 % 를 막아 주지는 않는다.** LIKE 는 패턴
        // 피연산자가 바인딩이어도 그 안의 % / _ 를 와일드카드로 해석한다.
        // ?lbl=a%b 는 전환 전후 모두 lbl like '%"%a%b%"%' 로 나간다.
        // 막으려면 값에서 % / _ 를 이스케이프하고 ESCAPE 절을 붙여야 하는데,
        // 그건 동작 변경이라 여기서 하지 않는다.
        //
        // 분기 조건은 예전 그대로 둔다. lbl 이 'a,b' 같은 **문자열**이면
        // 아래 else 가 query.lbl.length 로 문자열 길이를 돌아 글자 하나씩을
        // 라벨로 본다 — 원래 있던 결함이고 여기서 고치지 않는다.
        // (lbl=a&lbl=b 로 오면 배열이라 정상이다.)
        var like = function (v) { return '%"%' + v + '%"%'; };
        if (query.lbl.toString().split(',')[1] == null) {
            where += ' and lbl like ' + bind(like(query.lbl));
        }
        else {
            // 라벨 여러 개는 OR 로 묶는다. 괄호가 없으면 뒤에 오는 필터가
            // 마지막 라벨에만 걸린다 — AND 가 OR 보다 세다:
            //   and lbl~a or lbl~b and ty=3  ->  (lbl~a) or ((lbl~b) and ty=3)
            // 그러면 ty 를 줘도 첫 라벨은 타입 상관없이 다 딸려 나온다.
            var parts = [];
            for (var i = 0; i < query.lbl.length; i++) {
                parts.push('lbl like ' + bind(like(query.lbl[i])));
            }
            where += ' and (' + parts.join(' or ') + ')';
        }
    }

    if (query.ty != null) {
        // 타입은 **등치**여야 한다. MySQL 재귀 CTE 안에서는 ref 접근만 되고
        // range 가 안 되어, ty in (...) 이나 ty < 4 로 쓰면 인덱스가 pi 까지만
        // 듣고 나머지는 필터가 된다 (배포 실측 6,961ms vs 434ms).
        // 값은 예전 리터럴과 같게 문자열로 넘긴다.
        var tys = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        if (tys.length === 1) {
            where += ' and ty = ' + bind(String(tys[0]));
        }
        else {
            var ors = tys.map(function (t) { return 'ty = ' + bind(String(t)); });
            where += ' and (' + ors.join(' or ') + ')';
        }
    }

    if (query.cra != null) { where += ' and ' + bind(query.cra) + ' <= ct'; }
    if (query.crb != null) { where += ' and ct < ' + bind(query.crb); }
    if (query.ms != null) { where += ' and ' + bind(query.ms) + ' <= lt'; }
    if (query.us != null) { where += ' and lt < ' + bind(query.us); }
    if (query.exa != null) { where += ' and ' + bind(query.exa) + ' <= et'; }
    if (query.exb != null) { where += ' and et < ' + bind(query.exb); }
    if (query.sts != null) { where += ' and st < ' + bind(query.sts); }
    if (query.stb != null) { where += ' and ' + bind(query.stb) + ' <= st'; }

    // sza / szb 는 contentInstance 의 크기(cs)를 본다.
    //
    // ── 어느 테이블의 cs 를 보는가 ──────────────────────────────────────
    // 원본은 cin 에 있다. 그런데 lookup 에 사본을 두었고(011 + 백필),
    // 사본을 보면 조인이 통째로 사라진다 — 배포 실측 3배 차이다.
    //
    // 사본을 믿어도 되는지는 **데이터 상태**가 정한다. 012 가 "안 채워진 CIN 이
    // 하나도 없다" 를 확인해야만 적용되고, mobius/db_bootstrap.js 가 기동 때
    // 그 기록을 보고 이 전역을 세운다.
    //
    // **없으면 예전 경로다.** 백필 전에 사본을 보면 아직 안 채워진 옛 CIN 이
    // 조용히 사라진다(cs 가 null 이라 어떤 비교도 참이 안 된다). 에러도 안 나고
    // 결과만 줄어든다. 그래서 기본값이 안전한 쪽이어야 한다.
    //
    // 예전에는 별칭 없이 cs 라고 써서 lookup 에 붙였고, 그때는 lookup 에 그
    // 컬럼이 없어 SQL 준비 단계에서 깨져 **항상 HTTP 500** 이었다.
    // 8년 전 mobiusdb.sql 에서 컬럼을 뺄 때 이쪽을 안 고친 것이었다.
    // 지금은 컬럼이 다시 생겼으므로 그 이름이 옳다 — 다만 채워졌을 때만이다.
    //
    // 크기는 수로 비교한다 — cs 는 MySQL 이 int, SQLite 가 TEXT 다.
    var cs_col = lookup_has_cin_attrs() ? 'r.cs' : 'c.cs';
    if (query.sza != null) {
        where += ' and ' + bind(parseInt(query.sza, 10)) + ' <= ' + facade.numericExpr(cs_col);
    }
    if (query.szb != null) {
        where += ' and ' + facade.numericExpr(cs_col) + ' < ' + bind(parseInt(query.szb, 10));
    }

    if (query.rn != null) { where += ' and rn = ' + bind(query.rn); }

    // cty 절이 여기 있었다(`and c.cnf = ?`). 지원하지 않기로 해서 지웠다 —
    // presearch_action 이 400-65 로 먼저 끊으므로 여기 도달하지 않는다.
    // 이유는 mobius/reason.js 의 400-65 주석에 있다.

    return { where: where, bindings: b };
}
exports._build_search_query = build_search_query;

// build_children_sql 에 "부모를 제한하지 마라" 를 말하는 표식.
//
// null 이나 빈 배열을 쓰면 안 된다 — 그 둘은 이미 "부모가 없다"(=답이 없다)를
// 뜻하고, 정반대인 이 뜻을 같은 값으로 나타내면 조용히 0건이 된다.
// 객체를 쓰는 이유도 그것이다: `!parents` 같은 검사에 절대 안 걸린다.
var ALL_PARENTS = { all_parents: true };
exports.ALL_PARENTS = ALL_PARENTS;

// lookup.cs / lookup.cnf 를 믿어도 되는가.
//
// 011 이 컬럼을 만들고, tools/backfill-lookup-cin-attrs.js 가 옛 행을 채우고,
// 012 가 "안 채워진 CIN 이 하나도 없다" 를 확인해야 이 전역이 참이 된다.
// mobius/db_bootstrap.js 가 기동 때 마이그레이션 기록을 보고 세운다.
//
// **기본값이 거짓이어야 한다.** 참이면 아직 안 채워진 행이 discovery 결과에서
// 조용히 사라진다 — 에러도 안 나고 답만 줄어든다. 거짓이면 예전처럼 cin 을
// 조인한다: 느리지만 맞다.
function lookup_has_cin_attrs() {
    return global.lookup_has_cin_attrs === true;
}
exports._lookup_has_cin_attrs = lookup_has_cin_attrs;

// cin 을 조인해야 하는가.
//
// sza / szb 는 CIN 의 크기를 본다. 그 값이 lookup 에도 있으면(백필 완료)
// **조인이 통째로 필요 없다** — 배포 실측으로 3배 차이다.
//
// cty 가 여기 있었다. 지원하지 않기로 해서 뺐다(400-65).
function needs_cin_join(query) {
    if (lookup_has_cin_attrs()) { return false; }
    return query.sza != null || query.szb != null;
}

// 크기 필터가 붙은 요청인가. **조인 여부와 별개다.**
//
// 골격에서 CIN 없는 부모를 빼는 판단은 조인을 하든 안 하든 똑같이 이득이다
// (부모 개수에 비용이 선형이라 그렇다). 그래서 needs_cin_join 과 나눈다 —
// 백필이 끝나 조인이 사라져도 부모 필터는 계속 걸려야 한다.
function has_size_filter(query) {
    return query.sza != null || query.szb != null;
}
exports._has_size_filter = has_size_filter;
exports.needs_cin_join = needs_cin_join;

// 요청이 고른 ty 목록. 없으면 null (타입을 안 가린다).
function requested_ty_list(query) {
    if (query.ty == null) { return null; }
    var raw = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
    return raw.map(function (t) { return String(t).trim(); }).filter(Boolean);
}

/**
 * 인덱스로 좁힐 수 없는 필터를 쓰면서 타입을 안 고른 요청인가.
 *
 * `lbl` 은 JSON 배열을 담은 문자열이라 `like '%..%'` 로 찾는다. 선행
 * 와일드카드라 어떤 인덱스도 못 탄다. 그래서 타입을 안 고르면 후보가
 * 골격 아래 **모든 자식**이 되고, 그 대부분이 CIN 이다(배포 1억4,560만 행).
 *
 * 배포 실측:
 *   ?fu=1&lbl=status            30초 상한 -> HTTP 500   (0건)
 *   ?fu=1&ty=3&lbl=status       774ms                  (96건)
 *
 * 레이블이 달린 행은 전체에서 극히 적다 — 배포에서 비-CIN 27,677행
 * (ty=3 이 27,333, ty=2 가 338), CIN 은 20만 표본에 9행이다.
 * 즉 후보의 99.95% 를 읽어 버리는 셈이다.
 *
 * 그래서 타입을 안 고르면 **CIN 을 뺀다.** (pi, not_cin) 인덱스가 이미 있어
 * 등치 두 개로 끝난다 — 배포 실측 1.02초 / 96건.
 *
 * CIN 의 레이블은 실제로 쓰인다(예: /Mobius/Arthall/DAQ_1/IR-UWB 의
 * ["signal","only"]). 그래서 **조용히 빼지 않는다** — 호출부가 알 수 있게
 * 표시하고, 찾으려면 ty=4 로 명시하게 한다. 그때는 대상을 좁혀야 한다.
 *
 * ── la 에서는 이 가드가 발동하지 않는다. 그게 맞다 ──────────────────────
 *
 * presearch_action(mobius/resource.js)이 la 요청에 ty='4' 를 박으므로 이
 * 함수는 la 에서 언제나 거짓이다. 클라이언트가 `?la=1&lbl=x` 라고 ty 없이
 * 썼어도 그렇다.
 *
 * **가드가 발동하면 오히려 깨진다.** 이 가드가 하는 일은 CIN 을 빼는 것인데,
 * la 는 정의상 CIN 을 찾는 요청이다. 빼면 언제나 0건이 된다.
 *
 * la 를 묶는 것은 이 가드가 아니라 같은 자리에서 함께 박히는 **lvl='1'** 이다.
 * lvl=1 이면 descendant_max_lvl 이 0 을 주고, build_skeleton_sql 의
 * `max_lvl > 0` 가드가 재귀 분기를 아예 안 만든다. 골격이 루트 한 행이 되어
 * 부모가 언제나 하나다. 그래서 후보는 "한 컨테이너의 CIN" 으로 묶인다 —
 * 전체 1억4,560만 행이 아니다.
 *
 * 남는 위험은 그 한 컨테이너가 클 때다. 배포의 590만 건 컨테이너에 `la` +
 * 맞는 것이 없는 `lbl` 을 걸면 그 5,900,000행을 다 읽는다. 상한(30초)에
 * 걸려 400 과 안내가 나가는 것이 지금의 답이고, 그 이상은 못 한다 —
 * "그 레이블을 가진 최신 CIN" 을 알려면 찾아보는 수밖에 없다.
 *
 * 요약하면 **이 가드를 la 에서 발동시키려 하지 마라.** lvl 고정이 그 자리를
 * 대신한다. test/discovery-truncation.test.js 가 둘 다 못박는다.
 */
function like_filter_without_ty(query) {
    return query.lbl != null && query.ty == null;
}
exports._like_filter_without_ty = like_filter_without_ty;

// cs / cnf 는 contentInstance(ty=4)에만 있다. 그래서 크기·형식 필터가 붙으면
// 결과는 반드시 ty=4 다. 요청이 다른 타입만 찾고 있으면 답이 있을 수 없다.
//
// 이걸 안 보면 DB 가 그 사실을 모른 채 골격 전체를 훑는다 — 배포 서버에서
// `fu=1&ty=3&sza=10` 이 컨테이너 30,281개마다 cin(249GB)을 찾아보고 0건을
// 돌려주느라 30초 상한에 걸렸다. 질의를 아예 던지지 않는 게 맞다.
function size_filter_excludes_all(query) {
    // **has_size_filter 로 판단한다.** "cs 는 CIN 에만 있으니 다른 타입만
    // 찾으면 답이 없다" 는 사실은 그 값을 어느 테이블에서 읽든 똑같다.
    // needs_cin_join 으로 물으면 백필이 끝난 뒤 이 관문이 조용히 꺼진다.
    if (!has_size_filter(query)) { return false; }
    var tys = requested_ty_list(query);
    if (tys === null) { return false; }   // ty 를 안 줬으면 CIN 도 후보다
    return tys.indexOf('4') < 0;
}
exports.size_filter_excludes_all = size_filter_excludes_all;
// search_lookup_parents 는 여기 있었다. 재귀 CTE 로 옮기면서(340b436)
// 쓰이지 않게 되어 주석 처리해 둔 것을, 76줄짜리 죽은 주석으로 남길
// 이유가 없어 지웠다. 필요하면 git 이 갖고 있다.

// 자손 수집이 훑지 않는 타입. 리프(4=cin, 23=sub, 17=req)와
// 별도 경로로 다루는 것(1=acp, 9=grp)이다.
const PRESEARCH_SKIP_TY = ['1', '9', '23', '4'];

// 하위(비-리프 타입) 자손을 재귀 CTE 한 번으로 수집.
//
// max_levels 를 주면 그 깊이까지만 내려간다. 안 주면 무상한이다 —
// background subtree 삭제(resource.js 의 delete_descendants_background)가
// 그렇게 쓴다. 응답 경로에서 무상한으로 쓰면 대형 트리에서 분 단위가 걸린다.
exports.search_parents_lookup_all = function (connection, pi_list, cur_result_ri, result_ri,
                                              callback, max_levels) {
    if (pi_list.length === 0) {
        callback('200');
        return;
    }

    var bounded = (max_levels !== undefined && max_levels !== null);
    if (bounded && max_levels <= 0) {
        callback('200');
        return;
    }

    // 예전에는 pi 를 `'${id}'` 로 SQL 에 그대로 끼워 넣었다. pi 는 DB 에서 읽은
    // ri 이고 그 ri 는 클라이언트가 정한 rn 을 담으므로 2차 주입 통로였다.
    var anchor_marks = pi_list.map(function () { return '?'; }).join(',');
    var bindings = pi_list.slice();

    // ty 제외 목록도 바인딩으로 넘긴다. 앵커와 재귀 항에 각각 한 벌씩 필요하다.
    var ty_marks = PRESEARCH_SKIP_TY.map(function () { return '?'; }).join(',');
    bindings = bindings.concat(PRESEARCH_SKIP_TY);

    var depth_sel = bounded ? ', 1 AS depth' : '';
    var depth_rec = bounded ? ', p.depth + 1' : '';
    var depth_lim = '';
    if (bounded) {
        depth_lim = ' AND p.depth < ?';
    }

    var sql =
        'WITH RECURSIVE hierarchy AS (' +
        '  SELECT ri, ty, pi' + depth_sel + ' FROM lookup' +
        '   WHERE pi IN (' + anchor_marks + ') AND ty NOT IN (' + ty_marks + ')' +
        '  UNION ALL' +
        '  SELECT l.ri, l.ty, l.pi' + depth_rec + ' FROM lookup l JOIN hierarchy p ON l.pi = p.ri' +
        '   WHERE l.ty NOT IN (' + ty_marks + ')' + depth_lim +
        ') SELECT ri, ty, pi FROM hierarchy';

    bindings = bindings.concat(PRESEARCH_SKIP_TY);
    if (bounded) { bindings.push(max_levels); }

    facade.run(facade.raw(sql, bindings), connection, function (err, rows) {
        if (err) {
            console.error('[search_parents_lookup] Error:', rows);
            callback('500-1');
            return;
        }
        rows = rows || [];
        for (var i = 0; i < rows.length; i++) {
            result_ri.push(rows[i]);
        }
        callback('200');
    });
};


// discovery 로 찾은 lookup 행에 타입 테이블(cnt / cin / ae ...)의 속성을 채운다.
// 타입 테이블에 짝이 없는 행은 응답에서 뺀다 — lookup 에만 남은 고아다
// (배포 서버에 실제로 ty=3 기준 2건 있다).
//
// 예전에는 결과 **한 건마다 질의 하나**를 순차로 던졌다. resource.js 의
// retrieve 가 fu / rcn 과 무관하게 이 함수를 부르므로, lim=2000 이면
// CTE 1회 + 단건 조회 2,000회이고 그동안 커넥션 하나를 계속 쥐고 있었다.
// 타입별로 묶으면 타입 수만큼(대개 1~3회)으로 끝난다.
//
// count 인자는 그 재귀 구현의 잔재다. 호출부(resource.js)가 0 을 넘기고,
// 이제는 읽지 않는다.
exports.select_spec_ri = function (connection, found_Obj, count, callback) {
    // 키 순서가 곧 응답 순서다. 아래에서 **이미 있는 키에만 대입**하므로
    // (새 키를 만들지 않으므로) 순서가 보존된다.
    var ris = Object.keys(found_Obj);
    if (ris.length === 0) {
        callback('200');
        return;
    }

    // 타입별로 나눈다.
    var by_table = {};
    var i;
    for (i = 0; i < ris.length; i++) {
        var table = responder.typeRsrc[found_Obj[ris[i]].ty];
        if (!table) {
            // 예전에는 facade.k(undefined) 가 만든 SQL 이 깨져 500 이 났다.
            // 결과는 같게 두되 원인을 알아볼 수 있게 남긴다.
            console.error('[select_spec_ri] unknown ty=' + found_Obj[ris[i]].ty +
                          ' ri=' + ris[i] + ' — responder.typeRsrc 에 없다');
            callback('500-1');
            return;
        }
        if (!by_table[table]) { by_table[table] = []; }
        by_table[table].push(ris[i]);
    }

    // ri 는 최대 200자라 500개씩이면 IN 목록이 100KB 남짓이다.
    var CHUNK = 500;
    var tables = Object.keys(by_table);
    var spec_by_ri = {};

    function done() {
        for (var k = 0; k < ris.length; k++) {
            var ri = ris[k];
            if (spec_by_ri[ri]) { found_Obj[ri] = Object.assign(found_Obj[ri], spec_by_ri[ri]); }
            else { delete found_Obj[ri]; }
        }
        callback('200');
    }

    function next_table(ti) {
        if (ti >= tables.length) { return done(); }
        var t = tables[ti];
        var list = by_table[t];
        var pos = 0;

        function next_chunk() {
            if (pos >= list.length) { return next_table(ti + 1); }
            var chunk = list.slice(pos, pos + CHUNK);
            pos += CHUNK;

            facade.run(facade.k(t).select('*').whereIn('ri', chunk), connection,
                function (err, rows) {
                    if (err) {
                        console.error('[select_spec_ri] ' + t + ': ' + db_errors.text(rows));
                        return callback('500-1');
                    }
                    rows = rows || [];
                    for (var r = 0; r < rows.length; r++) {
                        // makeObject 가 행을 제자리에서 고치므로 키를 먼저 잡아 둔다.
                        var key = rows[r].ri;
                        makeObject(rows[r]);
                        spec_by_ri[key] = rows[r];
                    }
                    next_chunk();
                });
        }

        next_chunk();
    }

    next_table(0);
};

// discovery 는 두 백엔드 모두 재귀 CTE 로 골격을 만든 뒤, 그 골격을 부모
// 목록으로 삼아 자식을 뽑는다. **문장은 둘이다.**
//
// 예전에는 MySQL 만 "레벨별로 부모를 모아 두고 부모마다 질의" 하는 2단계였다.
// 그 방식은 레벨당 2,000개 상한이 있어 큰 트리에서 결과가 조용히 잘렸고,
// 부모 수만큼 왕복이 생겼다. SQLite 는 이미 CTE 였으므로 CTE 로 통일했다.
//
// 그 다음 단계로 골격 CTE 와 자식 질의를 **한 문장으로 붙였다가 다시 갈랐다.**
// 붙여 두면 pi 가 조인에서 오므로 MySQL 이 ref 접근을 골라 인덱스를
// (pi, ty) 까지만 쓰고, ct 는 키 범위가 아니라 ICP 로 스캔하며 거른다:
//
//   EXPLAIN FORMAT=JSON (배포 실측 2026-09-01)
//     table: r  access_type: ref  key: idx_lookup_pi_ty_ct
//     used_key_parts: ["pi", "ty"]                 <- ct 가 없다
//     index_condition: ('2026...' <= `r`.`ct`)     <- 스캔하며 거른다
//
// 그래서 부모마다 그 컨테이너의 CIN 인덱스 항목을 끝까지 훑었다.
// /Mobius/KETI_MUV/Mission_Data 는 부모 2,806개에 CIN 2,282만 건이고
// 가장 큰 컨테이너 하나가 593만 건이다 — 30초 상한에 걸려 하루 4건 500 이 났다.
// lim 은 도움이 안 된다. cra 가 "지금" 이면 매칭이 0건이라 조기 종료가
// 일어나지 않고 전부 훑는다 — **0건일 때가 가장 느리다.**
//
// pi 가 상수 목록이면 range 옵티마이저가 ct 까지 키 범위에 넣는다:
//   join skel      ref    key_len 606 (pi, ty)       30,000ms 타임아웃
//   LATERAL        ref    key_len 606                동일 — 안 된다
//   pi IN (목록)   range  key_len 671 (pi, ty, ct)      126ms
// 매칭 개수와 무관하다(부모당 O(그 부모의 행 수) -> O(log n)):
//   cra=지금 0건 0.126초 / 오늘 343건 0.12초 / 전체(후보 2,282만) 0.42초
//
// 골격은 "CIN(ty=4) 이 아닌 자식" 을 따라 넓힌다. 조건의 표현은 백엔드마다
// 다르므로 파사드가 낸다 — facade.notCinPredicate() / notCinIndexName() 참고.
// (MySQL 은 재귀 CTE 안에서 등치만 인덱스를 타므로 가상 생성 컬럼을 쓴다)

// 큰 트리에서 pathological 한 질의(ty 없이 lbl like '%..%' 등)가 커넥션을
// 오래 붙잡지 않도록 문장 단위 상한을 건다. 지원하지 않는 백엔드에서는 null 이라
// 아무것도 붙지 않는다. 배포 서버 실측: 그런 질의는 현행 코드에서도 23초 걸린다.
const DISCOVERY_TIMEOUT_MS = 30000;

// 자식 질의 하나에 넣을 부모(IN 목록)의 최대 개수.
//
// **배치는 선택이 아니라 필수다 — 안 나누면 조용히 더 나빠진다.**
// range_optimizer_max_mem_size 가 8MB 다. IN 목록이 그 예산을 넘으면 MySQL 은
// range 를 **포기하고** 전체 인덱스 스캔으로 떨어진다. 경고도 에러도 없다.
//
//   부모 수    접근                옵티마이저 추정 행
//   2,000      range                        2,015
//   5,000      range                        5,015
//   8,000      range                        8,015
//   10,000     index (전체 스캔)       61,947,616     <- 여기서 무너진다
//
// 전환점은 8,000~10,000 사이이고 **경로 문자열 길이에 따라 움직인다.**
// 그래서 여유 2배를 두고 4,000 으로 잡는다. 이 값을 올리면 어느 날 경로가
// 길어졌다는 이유만으로 전체 스캔으로 떨어진다 — test/discovery-cte.test.js
// 가 상한을 못박고 있다.
//
// CSE 루트 /Mobius 의 골격은 34,414 노드이므로 루트 최악 9배치다.
// (골격 빌드 자체는 병목이 아니다 — 루트 34,414개가 0.32초다. 단
//  force index (idx_lookup_pi_notcin) 를 빼면 25초를 넘긴다.)
//
// SQLite: 번들 sqlite3 3.44.2 에서 바인딩 999 / 5,000 / 32,766 개 전부 통과.
// 4,000 은 양쪽 백엔드에서 안전하다.
const DISCOVERY_PARENT_BATCH = 4000;

// 배치 하나를 던질 가치가 있는 최소 남은 예산.
const MIN_BATCH_BUDGET_MS = 100;

// **예산은 부모 수가 아니라 range 조합 수다.**
//
// 위 표의 "부모 수" 는 ty 를 하나만 준 질의로 잰 값이다. ty 를 여러 개 주면
// where 가 (ty = :q0 or ty = :q1 ...) 이 되고, 옵티마이저는 부모마다 ty 값
// 수만큼 범위를 만든다 — 조합은 (부모 수 x ty 값 수)다. ty 를 넷 주면
// 부모 4,000 개가 16,000 조합이 되어 위 표의 붕괴 지점을 훌쩍 넘는다.
//
// 그래서 배치를 ty 값 수로 나눈다. ty 를 안 주면 ty 술어가 없으므로 1 이다.
function discovery_batch_size(query) {
    var n = 1;
    if (query.ty != null) {
        var list = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        n = list.filter(function (v) { return String(v).trim() !== ''; }).length || 1;
    }
    return Math.max(1, Math.floor(DISCOVERY_PARENT_BATCH / n));
}
exports.discovery_batch_size = discovery_batch_size;

// lvl -> 골격을 몇 레벨까지 훑을지. null 이면 무제한.
//
// 골격의 루트가 sk_lvl=0 이고 그 자식이 결과 depth 1 이다. lvl=N 이면
// 결과는 depth N 까지이므로 부모는 sk_lvl <= N-1 까지만 있으면 된다.
function descendant_max_lvl(query) {
    if (query.lvl == null) { return null; }
    var n = parseInt(query.lvl, 10);
    if (isNaN(n)) { return null; }
    return Math.max(0, n - 1);
}
exports.descendant_max_lvl = descendant_max_lvl;

// ri 아래 **골격**(자손 중 부모가 될 수 있는 노드)만 뽑는 SQL. {sql, bindings}.
//
// 마지막에 sk_ri / sk_lvl 을 그대로 내보낸다. 자식은 별도 문장이 이 목록을
// pi IN (...) 으로 받아 뽑는다 — 왜 나눴는지는 위 DISCOVERY_PARENT_BATCH
// 주석 위의 설명을 볼 것.
//
// 컬럼 이름을 sk_ 로 접두하는 이유는 그대로다: build_search_query 는 컬럼을
// alias 없이 부르므로(lbl, ty, ct ...) 골격이 ri / ty 같은 이름을 내보내면
// 자식 질의의 where 가 모호해진다.
// budget_ms 는 **이 문장 하나**에 걸 상한이다. 배치 경로는 문장이 여러 개라
// DISCOVERY_TIMEOUT_MS 를 문장마다 새로 걸면 요청 전체 상한이 그 배수로 늘어난다
// (루트 10문장 = 300초). 호출부가 남은 예산을 계산해 넘긴다.
function build_skeleton_sql(ri, query, budget_ms) {
    var C = facade.pathCollate();
    var max_lvl = descendant_max_lvl(query);

    // 재귀항에는 반드시 인덱스를 고정해야 한다.
    //
    // 안 걸면 옵티마이저가 클러스터드 PRIMARY(pi, ri, ty) 를 골라 pi 로만 찾고
    // 나머지를 **필터**로 처리한다. 그러면 골격을 넓히려고 컨테이너를 훑을
    // 때마다 그 컨테이너의 CIN 을 전부 읽는다. 어느 계획을 고르는지는 통계와
    // 캐시 상태로 뒤집혀서, 같은 질의가 아침에 751ms 오후에 80초였고 배포
    // 서버가 실제로 HTTP 500 을 내고 있었다.
    var recur_hint = facade.indexHint(facade.notCinIndexName());

    // 골격은 "CIN 이 아닌 자식" 을 따라 넓힌다 — 분기 하나면 된다.
    //
    // 예전에는 비-리프 타입마다 UNION 분기를 하나씩 만들었다(20개). MySQL 의
    // 재귀 CTE 안에서는 ref(등치) 접근만 되고 range 가 안 되기 때문이다.
    // 배포 서버 실측(2026-08-29, 전체 CSE 골격):
    //   ty in (2,3,5)     인덱스는 pi 까지만, 나머지는 Filter      6,961ms
    //   ty < 4 / ty > 4   인덱스를 고정해도 Filter 로 밀림       125,385ms
    //   ty between        마찬가지                              77,060ms
    //   ty = 'N' 등치 20개                                        4,856ms
    // 골격 30,794노드 × 20 = 616,000회 탐색이 전체 CSE discovery 5초의 대부분이고,
    // 그중 15개 타입은 이 배포에 행이 0개인데도 노드마다 찾아봤다.
    //
    // 이제 lookup 에 (pi, not_cin) 인덱스가 있다(migrations/004). not_cin 은
    // (ty <> 4) 를 담은 가상 생성 컬럼이라 "CIN 이 아니다" 가 등치가 되고,
    // 분기 하나로 끝난다 — 탐색 616,000 -> 34,243 회.
    //
    // ty <> 4 는 SUB / ACP / GRP 도 골격에 넣지만(30,794 -> 34,243) 배포 서버에서
    // 자식을 가진 노드의 타입은 2 / 3 / 5 / 14 뿐이라 결과는 같다. 오히려 앞으로
    // 어떤 타입이 자식을 갖게 되어도 목록을 고칠 필요가 없어 더 안전하다.
    var branches = '';
    // max_lvl 이 0 이면 직계 자식만 보면 되므로 재귀가 아예 필요 없다.
    if (max_lvl === null || max_lvl > 0) {
        var guard = (max_lvl === null) ? '' : ' and s.sk_lvl < ' + max_lvl;
        branches = '\n  union\n' +
            '  select l.ri' + C + ', s.sk_lvl + 1 from lookup l' + recur_hint +
            ' join skel s on l.pi = s.sk_ri' +
            ' where ' + facade.notCinPredicate('l') + guard;
    }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    // 해시 조인을 막는다. 옵티마이저가 재귀항에서 "작은 인덱스를 통째로 훑고
    // 골격의 새 행으로 해시를 만드는" 계획을 고를 때가 있는데, 재귀는 반복마다
    // 상대가 바뀌므로 그 해시를 매번 새로 만든다 (실측 15,584ms -> 4,856ms).
    var lead = 'select ' + facade.optimizerHints([timeout, facade.noHashJoinHint(['l', 's'])]);

    // 골격 컬럼의 콜레이션 조각(C)은 2026-09-06(마이그레이션 018) 뒤로 **빈 문자열**이다.
    // pi 와 ri 가 같은 utf8mb3_bin 이라 캐스트가 필요 없고, 남겨 두면 재귀 조인이
    // l.pi 쪽을 변환해 (pi, not_cin) 인덱스를 잃는다(배포 discovery 30초 타임아웃 —
    // mobius/db/mysql.js 의 pathCollate 주석). 대소문자만 다른 경로는 이제 서로 다른
    // 리소스라 UNION 이 접지 않는 것이 맞다. 아래는 018 전, pi 가 general_ci 였을 때의
    // 사정이다 — 그때는 골격 컬럼을 처음부터 ci 로 캐스트해야 했다.
    //
    // (옛) 조인할 때만 붙이면(s.sk_ri collate ...) 골격 안에 대소문자만 다른 경로가
    // 그대로 남는다. lookup.ri 는 utf8mb3_bin 이라 UNION 이 그것들을 서로 다른
    // 행으로 보기 때문이다. 그러면 같은 자식이 그 수만큼 중복으로 나오고,
    // 호출부가 found_Obj[ri] 로 합치면서 응답이 lim 보다 적어진다.
    //
    // 배포 서버 실측(2026-08-29): 골격 30,855행 중 61행이 대소문자만 다른
    // 중복이었고, ty=3 lim=2000 요청이 2,000행을 받아 1,960건만 돌려줬다.
    // 골격 컬럼을 ci 로 선언하면 UNION 이 원천에서 지운다 — 골격 30,794행,
    // 응답 2,000건, ty=3 전체도 정확히 30,281건(컨테이너 수와 일치).
    //
    // 루트는 **이름 바인딩**(:root_ri)이다. 위치 바인딩(?)을 쓰면 안 된다 —
    // 값 안의 물음표를 knex 가 자리표로 세어 "Expected N bindings, saw N+1" 로
    // 죽는다(재현: ?fu=1&rn=what%3F -> HTTP 500). 자식 질의의 :pN / :qN 도
    // 같은 이유로 이름 바인딩이다.
    // CIN 필터가 붙은 요청이면 **CIN 이 없는 부모를 골격에서 뺀다.**
    //
    // 골격의 재귀 조건은 `ty <> 4` 하나다 — "CIN 이 아닌 자식을 따라 넓힌다" 는
    // 뜻이지 "CIN 을 가진 부모만 고른다" 가 아니다. 그래서 sza / szb 요청에도
    // CIN 이 하나도 없는 컨테이너가 전부 부모 목록에 들어간다.
    //
    // 배포 실측 (/Mobius/KETI_MUV/Mission_Data):
    //   골격 2,900개 중 cni > 0 은 642개 — 나머지 2,258개(78%)가 헛부모다
    //   자식 질의  전체 골격 59ms  ->  cni>0 만 13ms   (lim=20)
    //             전체 골격 86~104ms -> 41~48ms        (lim=2000)
    //   골격 자체는 접는 비용이 0이다 (2,900행 38ms -> 749행 38ms)
    //
    // 비용이 스캔 행 수가 아니라 **부모(range) 개수에 선형**이라 그렇다.
    // range 옵티마이저가 부모마다 범위를 만들고 시크를 한 번씩 한다.
    //
    // ── inner join 은 절대 안 된다 ─────────────────────────────────────
    // cnt 에 행이 없는데 CIN 을 가진 컨테이너가 실재한다 — 배포에서
    // /Mobius/National_Park/Drone_Data/Park_Drone/2023_06_22_T_08_03 이
    // lookup 에 ty=3 으로 있고 cnt 조회는 0행인데 cin 은 475건이다.
    // inner join 이면 그 부모가 조용히 사라져 답이 줄어든다.
    // **모르면 남긴다** — `n.ri is null or n.cni > 0` 이다.
    //
    // ── 콜레이션 ────────────────────────────────────────────────────────
    // pathCollate / riCollate 는 2026-09-06(마이그레이션 018) 뒤로 **빈 조각**이다 —
    // pi · ri · cnt.ri 가 전부 utf8mb3_bin 이라 캐스트할 것이 없다. 캐스트를 남겨 두면
    // 재귀 조인이 l.pi 쪽을 변환해 (pi, not_cin) 인덱스를 잃는다(배포 discovery 30초
    // 타임아웃, mobius/db/mysql.js 참고). 호출 자리는 어댑터 계약으로 남긴다.
    // **needs_cin_join 이 아니라 has_size_filter 로 판단한다.**
    // 부모를 거르는 이득은 조인 여부와 무관하다 — 비용이 부모 개수에
    // 선형이라, 백필이 끝나 조인이 사라져도 이 필터는 계속 걸려야 한다.
    var tail = 'sk_ri, sk_lvl from skel';
    if (has_size_filter(query)) {
        tail = 'sk_ri, sk_lvl from skel s' +
               ' left join cnt n on n.ri = s.sk_ri' + facade.riCollate() +
               ' where n.ri is null or n.cni > 0';
    }

    var sql =
        'with recursive skel as (\n' +
        '  select ri' + C + ' as sk_ri, 0 as sk_lvl from lookup where ri = :root_ri' + branches + '\n' +
        ')\n' +
        lead + tail;

    // max_lvl 로 자르는 일은 호출부가 JS 에서 한다 (search_lookup 참고).
    // 재귀 분기의 s.sk_lvl < max_lvl 가드가 이미 깊이를 막고 있고, 남는 것은
    // 마지막 한 레벨을 부모 목록에서 빼는 일뿐이라 SQL 을 더 복잡하게 할
    // 이유가 없다.
    return { sql: sql, bindings: { root_ri: ri } };
}
exports.build_skeleton_sql = build_skeleton_sql;

// ── "이 시각 뒤에 생긴 cin" 은 골격을 재귀로 만들지 않는다 (2026-12-19) ────────
//
// 배포 discovery 시간의 88.7% 가 ty=4&cra 하나다(접근 로그 하루, 2026-12-18) — AE 26개에 1분마다
// 묻고 거의 늘 0건이다. 재귀는 대상 아래 노드를 다 모으고(KETI_MUV 2,851개) 자식 질의는 그 노드마다
// 범위를 하나씩 찾는다. cin 의 부모는 컨테이너뿐이고(child_types), 가장 새 cin 이 cra 보다 오래된
// 컨테이너에는 답이 없다. 그래서 대상 아래 컨테이너를 인덱스로 훑으며 가장 새 cin 한 건씩만 본다.
//
// 배포 DB 실측(2026-12-19, 이 함수를 실제 요청처럼 26개 동시에 · 10바퀴, 재귀 → 이쪽): 26건을 다 받을 때까지
// 83 → 21ms, 한 건 p90 57.5 → 16.3 · 최대 119.5 → 26.0ms. 답은 26곳 × 세 기간(2분 · 하루 · 30일) 624,570행이
// 모두 같았다. 처음 읽는 구간은 차이가 더 크다(/Mobius/KETI_MUV 2,171 → 82ms, CSEBase 는 재귀가 12초 안에
// 못 끝났고 이쪽은 6.8초).
//
// 깊이 제한(lvl)은 재귀가 센 깊이로 걸리므로 재귀로 간다. la 는 부모가 언제나 하나라 볼 것이 없다.
function only_new_cin(query) {
    if (typeof query.cra !== 'string' || query.la != null || descendant_max_lvl(query) !== null) { return false; }
    if (has_size_filter(query)) { return true; }      // 크기는 cin 에만 있다 — 다른 타입만 찾는 요청은 앞에서 끝났다
    var tys = requested_ty_list(query);
    return tys !== null && tys.length === 1 && tys[0] === '4';
}

// 대상 아래 컨테이너 가운데 cra 뒤의 cin 이 있는 것. {sql, bindings}, 행은 (sk_ri, sk_pi).
//
//   바깥   idx_lookup_ty (ty) + PK (pi, ri, ty) = (ty, pi, ri). 'root/' 이상 'root0' 미만이 곧 root 아래다 —
//          '0' 은 '/' 바로 다음 글자다. 강제하지 않으면 pi 로 시작하는 인덱스를 골라 cin 까지 훑을 수 있다
//   안쪽   idx_lookup_pi_ty_ct 를 거꾸로 한 칸. **정렬에 pi · ty 를 같이 적어야 한다** — 등치라 뜻은 같은데
//          ct 만 적으면 MySQL 이 filesort 를 골라 컨테이너의 cin 을 다 읽는다(배포 EXPLAIN · 10초 상한 초과)
//
// 경로로 고른 것이라 고아(중간 행이 지워진 컨테이너)와 남의 자손(이름에 빗금이 든 형제 — 'ae' 와 'ae/x')이
// 섞인다. 재귀라면 닿지 못할 행이다 — 호출부가 pi 를 따라 확인해 뺀다(unread_ancestors · attached).
function build_new_cin_parents_sql(ri, query, budget_ms) {
    var lead = 'select ' + facade.optimizerHints([facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS)]);
    return {
        sql: lead + 'l.ri as sk_ri, l.pi as sk_pi from lookup l' + facade.indexHint('idx_lookup_ty') + '\n' +
            ' where l.ty = 3 and (l.pi = :root_ri or (l.pi >= :below and l.pi < :beyond))\n' +
            ' and (select c.ct from lookup c' + facade.indexHint('idx_lookup_pi_ty_ct') +
            ' where c.pi = l.ri and c.ty = 4 order by c.pi desc, c.ty desc, c.ct desc limit 1) >= :cra',
        bindings: { root_ri: ri, below: ri + '/', beyond: ri + '0', cra: query.cra }
    };
}
exports.build_new_cin_parents_sql = build_new_cin_parents_sql;

// 대상까지 이어지는지 알려면 더 읽어야 하는 조상의 ri — pi_of(ri → pi)에 아직 없는 것.
// 조상은 언제나 경로의 앞부분이라(ri = pi + '/' + rn) 빗금마다 자른 것 안에 있다. 이름에 빗금이 들면
// 없는 경로도 섞이지만 읽어서 안 나올 뿐이다.
function unread_ancestors(pi_of, root) {
    var want = new Set();
    pi_of.forEach(function (pi) {
        for (var p = pi; p.length > root.length; p = p.slice(0, p.lastIndexOf('/'))) {
            if (want.has(p)) { break; }              // 그 앞은 이미 담았다
            if (!pi_of.has(p)) { want.add(p); }
        }
    });
    return Array.from(want);
}

// ri 에서 pi 를 따라 올라가 root 에 닿는가
function attached(pi_of, ri, root) {
    for (var cur = ri; ;) {
        var pi = pi_of.get(cur);
        if (pi === root) { return true; }
        if (pi === undefined || pi.length >= cur.length) { return false; }
        cur = pi;
    }
}

/**
 * 골격의 한 배치를 부모로 삼아 자식을 뽑는 SQL. {sql, bindings} 를 준다.
 *
 * parents 는 이 배치의 sk_ri 문자열 배열이다. **값은 전부 이름 바인딩(:pN)
 * 으로 나간다** — SQL 문자열에 경로를 넣으면 안 된다. 경로에 물음표가 들어간
 * 실제 500 사례가 있다. 필터 쪽 이름(:qN)과 겹치지 않게 접두사를 나눈다.
 *
 * lim / ofst 는 **이 배치 안에서의** 한도와 오프셋이다. 전역 오프셋을 배치마다
 * 그대로 주면 배치 수만큼 건너뛰어 틀리므로, 호출부가 앞 배치들의 행 수를
 * 먼저 소진시킨 뒤 **남은 만큼만** 여기에 넘긴다(search_lookup 참고).
 *
 * count_cap 을 주면 행 대신 **개수**를 세는 문장을 만든다. 그때 바깥 select 는
 * `select count(*) from (select 1 ... limit count_cap) t` 라 최대 count_cap 행만
 * 훑는다. 경계 없는 count 는 쓰면 안 된다 — 배포 실측으로 ty=4 한 건이
 * 25초 상한에 걸렸고, 경계를 주면 같은 질의가 0.05초다.
 */
function build_children_sql(parents, query, search, lim, budget_ms, ofst, count_cap) {
    // 자식 질의는 (pi, ty, ct) 를 고정한다. 여기는 요청의 ty 로 거르는데,
    // lbl 처럼 인덱스 밖 컬럼이 끼면 옵티마이저가 PRIMARY 를 골라 ty 를 범위에서
    // 빼 버리고 부모마다 CIN 을 전부 읽는다 — 배포 서버에서 60초를 넘겼다.
    //
    // 타입을 안 고르고 lbl 로 찾는 경우는 (pi, not_cin) 을 쓴다. 그래야
    // 부모마다 CIN 을 건너뛰고 비-CIN 자식만 읽는다 — like_filter_without_ty
    // 주석 참고.
    var skip_cin = like_filter_without_ty(query);
    var hint = facade.indexHint(skip_cin ? facade.notCinIndexName() : 'idx_lookup_pi_ty_ct');
    var skip_cin_where = skip_cin ? (' and ' + facade.notCinPredicate('r')) : '';

    // **la 는 인덱스를 강제하지 않는다.**
    //
    // la 는 `order by ct desc, ri desc limit N` 이라 정렬이 붙는다. 인덱스를
    // 강제하면 MySQL 이 ref 접근을 골라 그 정렬을 filesort 로 처리한다 —
    // 배포 실측(부모 하나, CIN 593만):
    //
    //   pi IN (...) + force index    ref     filesort    30초 상한 초과
    //   pi IN (...) 강제 없음        range   정렬 없음   즉시
    //
    // 강제를 빼면 옵티마이저가 인덱스를 역방향 range 로 훑어 정렬이 사라진다.
    // 강제가 필요했던 이유(옵티마이저가 PRIMARY 를 골라 CIN 을 전부 읽는 것)는
    // 정렬이 없는 질의의 이야기라 la 에는 해당하지 않는다.
    //
    // pi 가 **상수**여야 한다는 조건도 같이 필요하다. 골격을 조인하면 상수가
    // 아니라 강제를 빼도 filesort 다 — 그래서 la 도 이 배치 경로(pi IN)를 탄다.
    if (query.la != null) { hint = ''; }

    // **부모를 제한하지 않으면 인덱스도 강제하지 않는다.**
    //
    // 위 두 후보(idx_lookup_pi_ty_ct, idx_lookup_pi_notcin)는 **둘 다 pi 로
    // 시작한다.** 강제가 필요했던 이유는 `pi IN (...)` 이 있는데도 옵티마이저가
    // PRIMARY 를 골라 부모마다 CIN 을 전부 읽는 것을 막으려는 것이었다.
    // ALL_PARENTS 는 그 pi 술어 자체가 없다(where 1 = 1). 전제가 사라진다.
    //
    // 전제가 사라진 자리에 강제가 남으면 **쓸 수 있는 접두사가 없어서 MySQL 이
    // 강제 인덱스를 아예 포기하고 풀 테이블 스캔으로 떨어진다.** 배포 EXPLAIN:
    //
    //   force index (idx_lookup_pi_ty_ct)   type ALL   key NULL             rows 59,987,529
    //   강제 없음                           type ref   key idx_lookup_ty    rows      78,896
    //
    // 실제로 루트의 ty=3&rn=Mission_Data 가 30초 상한에 걸렸다. CSEBase 전체
    // 검색 단축(아래 whole_tree)을 넣으면서 pi IN 을 없앴는데 힌트를 같이
    // 안 뺀 것이 원인이다. 손으로 잰 73~150ms 는 힌트 없이 잰 값이었고,
    // 실제로 나가는 SQL 에는 힌트가 붙어 있었다.
    //
    // ty 가 없는 요청(lbl 만 주는 것 등)에도 강제를 빼는 것이 맞다. 그때는
    // 어느 인덱스도 안 맞아 어차피 스캔인데, pi 로 시작하는 인덱스를 강제하면
    // 인덱스를 훑고 **다시 행까지 찾아가서** 맨 스캔보다 나쁘다.
    if (parents === ALL_PARENTS) { hint = ''; }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    var lead = 'select ' + facade.optimizerHints([timeout]);

    // sza / szb / cty 를 쓰면 cin 을 조인한다. 그 값(cs / cnf)은 lookup 에 없다.
    //
    // 조인 키를 (pi, ri) 둘 다로 잡는다. 두 컬럼 모두 lookup 쪽과 콜레이션이
    // 같아 별도 지정이 필요 없다 (pi 는 양쪽 general_ci, ri 는 양쪽 bin).
    //
    // 여기 "cin_ri_idx(pi, ri, cs) 가 cs 까지 담고 있어 sza / szb 는 인덱스만으로
    // 끝난다" 고 적혀 있었다. **배포 EXPLAIN 으로 확인하니 사실이 아니다.**
    // 옵티마이저는 cin_ri_idx 가 아니라 PRIMARY(ri, pi) 로 조인하고, InnoDB 에서
    // PRIMARY 는 곧 행이므로 후보마다 클러스터드 인덱스를 한 번씩 찾아간다.
    // cs 를 보든 cnf 를 보든 비용이 같다(실측 cost 1271.55, 세 경우 동일).
    // using_index 가 뜨는 것은 cin 컬럼을 **아무것도 안 볼 때**뿐이다.
    //
    // 그래서 sza / szb 도 후보 수에 비례한다. 한 subtree 에 CIN 2,280만 건이면
    // 그만큼 찾아간다 — 상한(30초)에 걸리면 500-6 으로 범위를 좁히라고 안내한다.
    //
    // inner join 이 맞다 — cs / cnf 가 없는 리소스(컨테이너 등)는 크기·형식으로
    // 거를 대상이 아니므로 결과에서 빠져야 한다.
    var cin_join = needs_cin_join(query)
        ? ' join cin c on c.pi = r.pi and c.ri = r.ri' : '';

    // 크기·형식 필터가 붙으면 결과는 반드시 ty=4 다 (cs / cnf 가 cin 에만 있다).
    // 조인만으로도 결과는 같지만, 이 조건을 명시해야 (pi, ty) 인덱스가 CIN 만
    // 집어낸다. 없으면 옵티마이저가 골격의 모든 자식을 후보로 놓고 cin 을
    // 하나씩 찾아본다 — 249GB 테이블에 대한 임의 접근이라 매우 비싸다.
    // **has_size_filter 로 판단한다.** 조인이 사라져도 이 절은 남아야 한다.
    //
    // cs 는 CIN 에만 있다(다른 타입은 null). 조인이 있을 때는 조인만으로도
    // 결과가 같지만, 조인이 없어진 뒤에는 이 절이 **유일하게** 후보를 CIN 으로
    // 좁힌다. 없으면 (pi, ty) 인덱스가 골격의 모든 자식을 후보로 놓는다.
    var cin_ty = has_size_filter(query) ? " and r.ty = '4'" : '';

    // 빈 목록은 `in ()` 이라는 문법 오류 SQL 이 된다. 호출부가 이미 막지만
    // 이 함수는 export 돼 있으므로 여기서도 막는다 — null 을 주면 호출부가
    // "던질 것이 없다" 를 알 수 있다.
    //
    // **ALL_PARENTS 는 예외다.** "부모가 없다"(답이 없다)와 "부모를 제한하지
    // 않는다"(전부가 답이다)는 정반대인데, null 이나 빈 배열로 후자를 나타내면
    // 이 줄에 걸려 조용히 0건이 된다. 그래서 표식을 따로 둔다.
    if (parents !== ALL_PARENTS && (!parents || parents.length === 0)) { return null; }

    var bindings = {};
    var slots = [];
    for (var i = 0; i < parents.length; i++) {
        bindings['p' + i] = parents[i];
        slots.push(':p' + i);
    }

    // 개수만 셀 때는 컬럼을 읽지 않는다 — 인덱스만으로 끝난다.
    var cols = (count_cap != null) ? '1' : 'r.*';

    // **부모 제한이 없는 경우** — 호출부가 parents 로 null 을 준다.
    //
    // CSEBase 아래 전체를 찾는 요청이 그렇다. 그때는 골격이 모든 노드를
    // 돌려주므로 `pi in (...)` 이 아무것도 안 거른다. 넣으면 낭비를 넘어
    // 실제로 해롭다 — 34,415개짜리 IN 목록을 9번 나눠 던지게 되고,
    // 선택도 높은 필터가 붙으면 배치마다 후보를 전부 훑는다(실측 배치당 6초).
    //
    // 절을 빼면 옵티마이저가 남은 조건(ty 등)으로 인덱스를 고른다 —
    // 배포 실측 54초 -> 73~150ms.
    //
    var where_head = (parents === ALL_PARENTS)
        ? ' where 1 = 1'
        : ' where r.pi in (' + slots.join(', ') + ')';

    var sql = lead + cols + ' from lookup r' + hint + cin_join + '\n' +
        where_head + cin_ty + skip_cin_where + search.where;

    // limit / offset 은 리터럴이다. 값은 호출부가 정수로 계산해 준다
    // (sanitize_discovery_query 가 la / ofst / lim 을 정수로 강제한다).
    if (count_cap != null) {
        // **경계 있는 count.** 안쪽 limit 이 없으면 후보를 전부 훑는다 —
        // 배포 실측: ty=4 (후보 2,282만) 에서 경계 없음 25초 상한 초과,
        // 경계 있음(limit 2001) 0.05초.
        sql = 'select count(*) as n from (' + sql +
              ' limit ' + Math.max(0, Math.floor(count_cap)) + ') t';
    }
    else {
        // la 는 "최신 N건" 이다. ct 는 초 단위라 동점이 흔해 ri 로 가려야
        // 안정적이다 — 없앴을 때 la 가 10회 모두 진짜 최신이 아닌 건을
        // 돌려준 실측이 있다(2026-08-28). 위에서 인덱스 강제를 뺐으므로
        // 옵티마이저가 이 정렬을 인덱스 역방향 스캔으로 처리한다.
        //
        // presearch_action 이 la 요청에 lvl=1 을 박으므로 부모는 언제나
        // 하나다. 즉 이 정렬은 배치 안이 곧 전역이다.
        if (query.la != null) { sql += ' order by r.ct desc, r.ri desc'; }
        sql += ' limit ' + Math.max(0, Math.floor(lim));
        if (ofst > 0) { sql += ' offset ' + Math.floor(ofst); }
    }

    // 필터의 :qN 을 합쳐 넘긴다. 이름이 겹치지 않게 부모는 p, 필터는 q 다.
    Object.keys(search.bindings).forEach(function (k) {
        bindings[k] = search.bindings[k];
    });

    return { sql: sql, bindings: bindings };
}
exports.build_children_sql = build_children_sql;

// ── 예전의 한 문장 경로. **지금은 아무도 부르지 않는다** ─────────────────
//
// 이 주석이 "ofst 나 la 가 있으면 이쪽을 쓴다" 라고 말하고 있었다. 지금은
// 거짓이다. 아래 search_lookup 의 "경로 선택" 절이 그 반대를 규칙으로 못박는다 —
// **한 질의 모양은 언제나 같은 경로를 탄다.**
//
// 어쩌다 이렇게 됐는지:
//
//   처음   ofst 나 la 가 있으면 이 함수로 보냈다. 이 주석이 그때 것이다.
//   47340da  la 를 배치 경로로 옮겼다. 이 함수를 조인으로 쓰면 pi 가 상수가
//            아니라 filesort 가 되는데, 배포의 590만 건 컨테이너에서 그것이
//            30초 상한을 넘겼다(2026-09-01 실측).
//   그 뒤    ofst 도 배치 경로로 옮겼다. 1페이지와 2페이지가 서로 다른 경로를
//            타면 행 순서가 달라 offset 이 어긋나기 때문이다 — 배포에서
//            2,806건을 페이징으로 모으니 248건이 사라졌다.
//
// **호출부는 0개다.** 그런데도 지우지 않고 두는 이유는, 이것이 배치 경로가
// 무엇을 대체했는지 보여주는 유일한 자리이기 때문이다. 두 경로의 SQL 을
// 나란히 놓고 봐야 "왜 조인을 버리고 pi 를 상수로 만들었나" 가 읽힌다.
// 되살리려면 위 세 줄의 이유를 먼저 무너뜨려야 한다.
//
// test/discovery-cte.test.js 가 이 함수에 호출부가 없다는 것을 못박는다 —
// 실수로 다시 배선하면 그 테스트가 잡는다.
function build_descendant_sql(ri, query, search, cur_lim) {
    var query_where = search.where;
    var C = facade.pathCollate();
    var max_lvl = descendant_max_lvl(query);

    // 재귀항에는 반드시 인덱스를 고정해야 한다.
    //
    // 안 걸면 옵티마이저가 클러스터드 PRIMARY(pi, ri, ty) 를 골라 pi 로만 찾고
    // 나머지를 **필터**로 처리한다. 그러면 골격을 넓히려고 컨테이너를 훑을
    // 때마다 그 컨테이너의 CIN 을 전부 읽는다. 어느 계획을 고르는지는 통계와
    // 캐시 상태로 뒤집혀서, 같은 질의가 아침에 751ms 오후에 80초였고 배포
    // 서버가 실제로 HTTP 500 을 내고 있었다.
    var recur_hint = facade.indexHint(facade.notCinIndexName());

    // 골격은 "CIN 이 아닌 자식" 을 따라 넓힌다 — 분기 하나면 된다.
    //
    // 예전에는 비-리프 타입마다 UNION 분기를 하나씩 만들었다(20개). MySQL 의
    // 재귀 CTE 안에서는 ref(등치) 접근만 되고 range 가 안 되기 때문이다.
    // 배포 서버 실측(2026-08-29, 전체 CSE 골격):
    //   ty in (2,3,5)     인덱스는 pi 까지만, 나머지는 Filter      6,961ms
    //   ty < 4 / ty > 4   인덱스를 고정해도 Filter 로 밀림       125,385ms
    //   ty between        마찬가지                              77,060ms
    //   ty = 'N' 등치 20개                                        4,856ms
    // 골격 30,794노드 × 20 = 616,000회 탐색이 전체 CSE discovery 5초의 대부분이고,
    // 그중 15개 타입은 이 배포에 행이 0개인데도 노드마다 찾아봤다.
    //
    // 이제 lookup 에 (pi, not_cin) 인덱스가 있다(migrations/004). not_cin 은
    // (ty <> 4) 를 담은 가상 생성 컬럼이라 "CIN 이 아니다" 가 등치가 되고,
    // 분기 하나로 끝난다 — 탐색 616,000 -> 34,243 회.
    //
    // ty <> 4 는 SUB / ACP / GRP 도 골격에 넣지만(30,794 -> 34,243) 배포 서버에서
    // 자식을 가진 노드의 타입은 2 / 3 / 5 / 14 뿐이라 결과는 같다. 오히려 앞으로
    // 어떤 타입이 자식을 갖게 되어도 목록을 고칠 필요가 없어 더 안전하다.
    var branches = '';
    // max_lvl 이 0 이면 직계 자식만 보면 되므로 재귀가 아예 필요 없다.
    if (max_lvl === null || max_lvl > 0) {
        var guard = (max_lvl === null) ? '' : ' and s.sk_lvl < ' + max_lvl;
        branches = '\n  union\n' +
            '  select l.ri' + C + ', s.sk_lvl + 1 from lookup l' + recur_hint +
            ' join skel s on l.pi = s.sk_ri' +
            ' where ' + facade.notCinPredicate('l') + guard;
    }

    // 바깥 질의는 (pi, ty, ct) 를 고정한다. 여기는 요청의 ty 로 거르는데,
    // lbl 처럼 인덱스 밖 컬럼이 끼면 옵티마이저가 PRIMARY 를 골라 ty 를 범위에서
    // 빼 버리고 부모마다 CIN 을 전부 읽는다 — 배포 서버에서 60초를 넘겼다.
    //
    // 타입을 안 고르고 lbl 로 찾는 경우는 (pi, not_cin) 을 쓴다. 그래야
    // 부모마다 CIN 을 건너뛰고 비-CIN 자식만 읽는다 — 위 함수 주석 참고.
    var skip_cin = like_filter_without_ty(query);
    var hint = facade.indexHint(skip_cin ? facade.notCinIndexName() : 'idx_lookup_pi_ty_ct');
    var skip_cin_where = skip_cin ? (' and ' + facade.notCinPredicate('r')) : '';

    var timeout = facade.statementTimeoutHint(DISCOVERY_TIMEOUT_MS);
    // 해시 조인을 막는다. 옵티마이저가 재귀항에서 "작은 인덱스를 통째로 훑고
    // 골격의 새 행으로 해시를 만드는" 계획을 고를 때가 있는데, 재귀는 반복마다
    // 상대가 바뀌므로 그 해시를 매번 새로 만든다 (실측 15,584ms -> 4,856ms).
    var lead = 'select ' + facade.optimizerHints([timeout, facade.noHashJoinHint(['l', 's'])]);

    // 골격 컬럼의 콜레이션 조각(C)은 2026-09-06(마이그레이션 018) 뒤로 **빈 문자열**이다.
    // pi 와 ri 가 같은 utf8mb3_bin 이라 캐스트가 필요 없고, 남겨 두면 재귀 조인이
    // l.pi 쪽을 변환해 (pi, not_cin) 인덱스를 잃는다(배포 discovery 30초 타임아웃 —
    // mobius/db/mysql.js 의 pathCollate 주석). 대소문자만 다른 경로는 이제 서로 다른
    // 리소스라 UNION 이 접지 않는 것이 맞다. 아래는 018 전, pi 가 general_ci 였을 때의
    // 사정이다 — 그때는 골격 컬럼을 처음부터 ci 로 캐스트해야 했다.
    //
    // (옛) 조인할 때만 붙이면(s.sk_ri collate ...) 골격 안에 대소문자만 다른 경로가
    // 그대로 남는다. lookup.ri 는 utf8mb3_bin 이라 UNION 이 그것들을 서로 다른
    // 행으로 보기 때문이다. 그러면 같은 자식이 그 수만큼 중복으로 나오고,
    // 호출부가 found_Obj[ri] 로 합치면서 응답이 lim 보다 적어진다.
    //
    // 배포 서버 실측(2026-08-29): 골격 30,855행 중 61행이 대소문자만 다른
    // 중복이었고, ty=3 lim=2000 요청이 2,000행을 받아 1,960건만 돌려줬다.
    // 골격 컬럼을 ci 로 선언하면 UNION 이 원천에서 지운다 — 골격 30,794행,
    // 응답 2,000건, ty=3 전체도 정확히 30,281건(컨테이너 수와 일치).
    // 바인딩은 **이름**으로 준다. 위치 바인딩(?)을 쓰면 안 된다.
    //
    // 근거가 두 번 바뀌었으니 지금 상태로 적는다. 원래는 query_where 가
    // 클라이언트 값을 문자열 리터럴로 품고 있어서, 그 값의 물음표를 knex 가
    // 자리표로 세어 "Expected 1 bindings, saw 2" 로 죽었다
    // (재현: ?fu=1&rn=what%3F -> HTTP 500). 그 값들은 이제 :qN 바인딩이라
    // SQL 본문에 물음표가 남지 않는다.
    //
    // **지금의 근거는 이것 하나다: 골격의 :root_ri 와 필터의 :qN 을 한 문장에
    // 섞어야 한다.** 위치 바인딩으로는 두 곳에서 만든 조각의 순서를 맞출 수
    // 없다. 이름이면 knex 가 등장 순서대로 알아서 편다.
    // 두 방언(mysql / sqlite3) 모두 확인했다.
    // sza / szb / cty 를 쓰면 cin 을 조인한다. 그 값(cs / cnf)은 lookup 에 없다.
    //
    // 조인 키를 (pi, ri) 둘 다로 잡는다. 두 컬럼 모두 lookup 쪽과 콜레이션이
    // 같아 별도 지정이 필요 없다 (pi 는 양쪽 general_ci, ri 는 양쪽 bin).
    //
    // 여기 "cin_ri_idx(pi, ri, cs) 가 cs 까지 담고 있어 sza / szb 는 인덱스만으로
    // 끝난다" 고 적혀 있었다. **배포 EXPLAIN 으로 확인하니 사실이 아니다.**
    // 옵티마이저는 cin_ri_idx 가 아니라 PRIMARY(ri, pi) 로 조인하고, InnoDB 에서
    // PRIMARY 는 곧 행이므로 후보마다 클러스터드 인덱스를 한 번씩 찾아간다.
    // cs 를 보든 cnf 를 보든 비용이 같다(실측 cost 1271.55, 세 경우 동일).
    // using_index 가 뜨는 것은 cin 컬럼을 **아무것도 안 볼 때**뿐이다.
    //
    // 그래서 sza / szb 도 후보 수에 비례한다. 한 subtree 에 CIN 2,280만 건이면
    // 그만큼 찾아간다 — 상한(30초)에 걸리면 500-6 으로 범위를 좁히라고 안내한다.
    //
    // inner join 이 맞다 — cs / cnf 가 없는 리소스(컨테이너 등)는 크기·형식으로
    // 거를 대상이 아니므로 결과에서 빠져야 한다.
    var cin_join = needs_cin_join(query)
        ? ' join cin c on c.pi = r.pi and c.ri = r.ri' : '';

    // 크기·형식 필터가 붙으면 결과는 반드시 ty=4 다 (cs / cnf 가 cin 에만 있다).
    // 조인만으로도 결과는 같지만, 이 조건을 명시해야 (pi, ty) 인덱스가 CIN 만
    // 집어낸다. 없으면 옵티마이저가 골격의 모든 자식을 후보로 놓고 cin 을
    // 하나씩 찾아본다 — 249GB 테이블에 대한 임의 접근이라 매우 비싸다.
    // **has_size_filter 로 판단한다.** 조인이 사라져도 이 절은 남아야 한다.
    //
    // cs 는 CIN 에만 있다(다른 타입은 null). 조인이 있을 때는 조인만으로도
    // 결과가 같지만, 조인이 없어진 뒤에는 이 절이 **유일하게** 후보를 CIN 으로
    // 좁힌다. 없으면 (pi, ty) 인덱스가 골격의 모든 자식을 후보로 놓는다.
    var cin_ty = has_size_filter(query) ? " and r.ty = '4'" : '';

    var sql =
        'with recursive skel as (\n' +
        '  select ri' + C + ' as sk_ri, 0 as sk_lvl from lookup where ri = :root_ri' + branches + '\n' +
        ')\n' +
        lead + 'r.* from lookup r' + hint +
        ' join skel s on r.pi = s.sk_ri' + cin_join + '\n' +
        ' where 1 = 1' + cin_ty + skip_cin_where + query_where;

    if (max_lvl !== null) { sql += ' and s.sk_lvl <= ' + max_lvl; }

    // la 는 "최신 N건"이다. ct 는 초 단위라 동점이 흔해 ri 로 가려야
    // 안정적이다 (select_edge_resource 와 같은 이유).
    var lim, ofst = null;
    if (query.la != null) {
        sql += ' order by r.ct desc, r.ri desc';
        lim = parseInt(query.la, 10);
    }
    else {
        lim = parseInt(cur_lim, 10);
    }
    if (isNaN(lim) || lim < 0) { lim = max_search_count; }

    if (query.ofst != null) {
        var o = parseInt(query.ofst, 10);
        if (!isNaN(o) && o > 0) { ofst = o; }
    }

    sql += ' limit ' + lim;
    if (ofst !== null) { sql += ' offset ' + ofst; }

    // limit / offset 을 같이 돌려준다. 호출부가 "결과가 잘렸는가" 를 판정하고
    // 다음 오프셋을 계산하는 데 쓴다 (X-M2M-CTS / X-M2M-CTO).
    // 여기서 계산한 값을 그대로 넘겨야 판정이 SQL 과 어긋나지 않는다.
    // 골격의 :root_ri 와 필터의 :qN 을 합쳐 넘긴다. 이름이 겹치지 않게
    // 필터 쪽은 q 로 시작한다.
    var bindings = { root_ri: ri };
    Object.keys(search.bindings).forEach(function (k) {
        bindings[k] = search.bindings[k];
    });

    return { sql: sql, bindings: bindings, limit: lim, offset: ofst || 0,
             // 이 요청에서 CIN 을 뺐는가. 호출부가 응답에 표시하고 로그에 남긴다 —
             // 조용히 좁히면 "없다" 와 "안 찾아봤다" 를 구별할 수 없다.
             skippedCin: skip_cin };
}
exports.build_descendant_sql = build_descendant_sql;

// 인자 목록은 예전 2단계 구현의 것을 그대로 둔다 — 호출부(resource.js)와
// 테스트가 이 형태를 쓴다. pi_list / pi_index / skipped / cni / cur_d /
// loop_cnt / search_tid 는 여기서 더는 읽지 않는다.
//
// 콜백은 callback(code, info) 다. 성공하면 info 에
//   { rows, limit, offset }   실제로 취한 행 수와 건 한도/오프셋
// 이 담긴다. 호출부는 이것으로 "결과가 잘렸는가" 를 판정하고 다음 오프셋을
// 계산한다 (X-M2M-CTS / X-M2M-CTO).
//
// **rows 는 select_spec_ri 가 고아 행을 걷어내기 전 수**다. 다음 오프셋은
// DB 가 실제로 건너뛴 만큼이어야 하므로 응답 건수가 아니라 이 값을 써야 한다.
// 안 그러면 클라이언트가 다음 페이지에서 고아 수만큼 앞을 다시 읽는다.
//
// ── 경로는 하나다 ────────────────────────────────────────────────────────
// 여기 "배치 경로는 ofst 가 없고 la 도 없는 요청에만 쓴다" 라고 적혀 있었다.
// 지금은 거짓이다 — **모든 요청이 배치 경로를 탄다.** 아래 "경로 선택" 절이
// 왜 하나여야 하는지 적어 두었고, build_descendant_sql 은 호출부가 없다.
//
// 배치 경로의 왕복은 골격 1회 + ceil(부모수 / 배치크기) 회다. 보통 요청은
// 2회(ty=4 & cra 에서 새 cin 이 있으면 조상 확인이 더해져 3회). **부모마다 던지던 시절(배포 실측 4,080회)로 돌아가면 안 된다.**
//
// ── 행 순서 ──────────────────────────────────────────────────────────────
// 한 문장이던 시절의 순서는 (골격 순서 × 부모별 인덱스 순서)였다. 배치로
// 나눈 뒤에는 배치 안에서 range 접근이 pi 오름차순으로 준다. 둘 다
// **결정적**이라 결과가 빠지지는 않는다.
//
// 페이징이 어긋나지 않는 것은 두 페이지가 **같은 경로**를 타기 때문이다.
// 예전에 ofst 만 옛 경로로 보냈더니 1페이지와 2페이지의 순서가 달라
// 배포에서 2,806건 중 248건이 사라졌다.
exports.search_lookup = function (connection, ri, query, cur_lim, pi_list, pi_index, found_Obj, skipped, cni, cur_d, loop_cnt, callback) {
    // 숫자로 쓰이는 파라미터만 거른다. 문자열 값은 이제 바인딩으로 나가므로
    // 이스케이프하지 않는다 (build_search_query 주석 참고).
    sanitize_discovery_query(query);

    var search = build_search_query(query);
    var max_lvl = descendant_max_lvl(query);
    var la_mode = (query.la != null);

    // 실효 한도. la 가 있으면 그 값이 한도다.
    var lim = parseInt(la_mode ? query.la : cur_lim, 10);
    if (isNaN(lim) || lim < 0) { lim = max_search_count; }

    var ofst = 0;
    if (query.ofst != null) {
        var o = parseInt(query.ofst, 10);
        if (!isNaN(o) && o > 0) { ofst = o; }
    }

    var info = {
        rows: 0, limit: lim, offset: ofst,
        // 이 요청에서 CIN 을 뺐는가. 호출부가 응답에 표시하고 로그에 남긴다 —
        // 조용히 좁히면 "없다" 와 "안 찾아봤다" 를 구별할 수 없다.
        skippedCin: like_filter_without_ty(query)
    };

    // 답이 있을 수 없는 조합이면 DB 를 건드리지 않는다.
    // (크기·형식 필터 + ty=4 를 뺀 타입 지정 — size_filter_excludes_all 주석 참고)
    if (size_filter_excludes_all(query)) {
        return callback('200', info);
    }

    // 콜백은 정확히 한 번이다. 배치 루프에서 두 번 부르기 쉽다.
    var settled = false;

    // 파사드 규약: 실패는 cb(true, errObj) 다 — 에러 객체는 **둘째** 인자로 온다
    // (mobius/db/index.js 의 run 참고). 첫 인자를 에러로 착각하면 err 는 그냥
    // boolean true 라서 err.code / err.message 가 전부 undefined 가 되고,
    // 로그에 '[search_lookup] true' 한 줄만 남아 원인을 알 수 없게 된다.
    function bail(res) {
        if (settled) { return; }
        settled = true;

        // 문장 상한은 DB 고장이 아니라 "이 질의가 감당 못 할 범위"라는 뜻이다.
        // 구분해서 남긴다.
        //
        // 대표적인 형태가 ty 없이 lbl like '%..%' 다. 그러면 후보에
        // CIN 이 전부 들어오는데(배포 서버 6,620만 행) LIKE 는 인덱스를
        // 못 타므로 어떤 계획으로도 빠를 수 없다. 인덱스를 강제해도
        // 안 해도 30초를 넘긴다(2026-08-29 실측). 예전 구현은 lbl 패턴이
        // 아예 안 맞아 늘 빈 결과였다(커밋 83e8461).
        //
        // 여기 `res.driverCode === 'ER_MAX_EXECUTION_TIME_EXCEEDED' || res.errno === 3024`
        // 이라고 적혀 있었다. 그 이름은 이 드라이버에 없어서(실제 이름은
        // ER_QUERY_TIMEOUT) **죽은 가지**였고, 숫자는 MySQL 것이라 다른
        // 백엔드에서는 뜻이 없다. 어댑터가 붙인 중립 코드만 본다.
        if (db_errors.isStatementTimeout(res)) {
            console.error('[search_lookup] statement timeout (' + DISCOVERY_TIMEOUT_MS +
                          'ms) ri=' + ri + ' query=' + JSON.stringify(query) +
                          ' — 대상을 좁히거나(더 깊은 경로) ty 를 함께 준다');
            // 상한에 걸린 것은 DB 고장이 아니라 "이 범위를 감당 못 한다" 다.
            // 500 "database error" 로 뭉개면 호출자가 무엇을 고쳐야 할지 모른다.
            return callback('400-67');
        }
        // 인덱스가 없으면 force index 때문에 discovery 가 **전부** 실패한다.
        // 코드만 올리고 마이그레이션을 안 돌린 경우다 — 원인을 바로 알려준다.
        // (새로 설치하면 mobiusdb.sql 이 만들어 주므로 이 경우는 업그레이드뿐)
        else if (db_errors.isMissingIndex(res)) {
            // 복구 명령에 백엔드 이름을 박지 않는다. migrate.js 는 백엔드
            // 인자가 **선택**이라 안 적으면 설정을 따라간다.
            console.error('[search_lookup] 인덱스가 없다: ' + db_errors.text(res) +
                          ' — node tools/migrate.js --check 로 확인하고 적용할 것');
        }
        else {
            console.error('[search_lookup] ' + db_errors.text(res));
        }
        return callback('500-1');
    }

    // ── 경로 선택 ────────────────────────────────────────────────────────
    // **한 질의 모양은 언제나 같은 경로를 탄다.** 이게 규칙이다.
    //
    // 처음에는 ofst 가 있으면 예전 경로로 보냈는데, 그러면 같은 페이징의
    // 1페이지(ofst 없음)와 2페이지(ofst 있음)가 **서로 다른 경로**를 타게 된다.
    // 두 경로는 행 순서가 다르다 — 배치 경로는 range 접근이라 pi 오름차순이고,
    // 예전 경로는 조인 순서다. 그래서 offset N 이 1페이지가 준 것과 다른 N 건을
    // 건너뛴다. 배포 실측(2026-09-01): ty=3 자손 2,806건을 페이징으로 모으니
    // **2,558건에 중복 248건** — 248건이 조용히 빠졌다.
    //
    // 그래서 ofst 는 배치 경로가 직접 처리한다(아래 next_batch 참고).
    //
    // **la 도 배치 경로를 탄다.** 한때 예전 한 문장으로 보냈는데, 그 경로는
    // 골격을 조인하므로 pi 가 상수가 아니고, 그러면 `order by ct desc, ri desc`
    // 가 filesort 가 되어 30초 상한에 걸렸다(배포 실측, CIN 593만). pi 를 상수로
    // 주고 인덱스 강제를 빼야 옵티마이저가 인덱스 역방향 range 로 정렬을
    // 없앤다 — 그 둘을 build_children_sql 이 한다.
    //
    // presearch_action 이 la 요청에 ty=4 / lvl=1 을 박으므로 부모는 언제나
    // 하나다. 배치가 하나뿐이라 배치 안의 정렬이 곧 전역 정렬이다.

    // 여기부터 배치 경로다. 오프셋은 아래 next_batch 가 배치별로 소진한다.
    var skip = ofst;
    var need = lim;
    var taken = 0;

    // **요청 하나의 DB 예산은 여전히 DISCOVERY_TIMEOUT_MS 다.**
    // 문장이 1 + N 개가 되었으므로 문장마다 30초를 새로 걸면 요청 상한이
    // 그 배수로 늘어난다(루트 10문장 = 300초). 남은 예산을 계산해 넘기고,
    // 다 쓰면 상한에 걸린 것과 같이 취급한다.
    var started = Date.now();
    function budget_left() {
        return DISCOVERY_TIMEOUT_MS - (Date.now() - started);
    }
    function out_of_budget() {
        console.error('[search_lookup] statement timeout (' + DISCOVERY_TIMEOUT_MS +
                      'ms) ri=' + ri + ' query=' + JSON.stringify(query) +
                      ' — 대상을 좁히거나(더 깊은 경로) ty 를 함께 준다');
        if (settled) { return; }
        settled = true;
        return callback('400-67');
    }

    var batch_size = discovery_batch_size(query);

    function finish() {
        if (settled) { return; }
        settled = true;
        info.rows = taken;
        callback('200', info);
    }

    // 골격 질의의 결과. next_batch 가 여기서 배치를 잘라 간다.
    var parents = [];

    // ── CSEBase 아래 전체를 찾는 요청은 골격을 만들지 않는다 ──────────────
    //
    // 골격은 "이 subtree 로 한정한다" 를 위해 있다. 그런데 대상이 CSEBase 면
    // **한정할 것이 없다** — 모든 리소스가 그 아래다. 배포 실측으로 골격이
    // 34,415개를 만들고, 그것을 4,000개씩 9번의 `pi in (...)` 로 넣는데,
    // 그 목록이 아무것도 안 거른다.
    //
    // 그냥 낭비가 아니라 **실제로 실패한다.** 선택도 높은 필터가 붙으면
    // `limit` 이 조기 종료를 못 한다 — 맞는 것을 찾으려고 후보를 전부 훑기
    // 때문이다. 배포 실측(2026-09-02, ty=3 + rn=Mission_Data):
    //
    //   골격 34,415개                          384ms
    //   자식배치(부모 4,000, ty=3 + rn)      6,067ms  -> 24행
    //   자식배치(부모 4,000, ty=3 만)           93ms  -> 2,000행
    //   배치 9개  =>  54초  ->  30초 상한 초과 (모니터가 네 번 잡았다)
    //
    //   부모 제한을 빼면 같은 24행을 73~150ms 에 준다. 새 인덱스도 필요 없다 —
    //   기존 idx_lookup_ty 를 탄다.
    //
    // ── 결과가 같은가 ────────────────────────────────────────────────────
    // 부모 목록이 걸러 내는 유일한 것은 **고아**다(부모가 지워진 리소스).
    // 배포 실측으로 ty=2 와 ty=3 의 고아가 각각 0건이다. 고아가 생겨도
    // 이 CSE 안의 리소스이므로 CSEBase 검색에 나오는 것이 오히려 옳다.
    //
    // ── 왜 lvl 이 있으면 안 되는가 ───────────────────────────────────────
    // lvl 은 깊이를 제한하는데, 그 제한은 골격이 sk_lvl 로 건다. 골격이 없으면
    // 깊이를 알 방법이 없다. 그래서 lvl 이 있으면 예전 경로로 간다.
    //
    // ── 왜 cra / crb 가 있으면 안 되는가 ─────────────────────────────────
    // **부모 제한을 버리면 ct 를 담은 인덱스도 같이 버려진다.**
    //
    // idx_lookup_pi_ty_ct 는 (pi, ty, ct) 다. pi 가 있어야 ty 로 내려가고
    // 그 다음에야 ct 가 범위를 좁힌다. pi 를 빼면 그 인덱스를 쓸 수 없어
    // idx_lookup_ty(ty) 로 떨어지고, ct 는 인덱스가 아니라 행에서 보게 된다.
    //
    // 배포 EXPLAIN — 같은 요청(ty=4 & cra)을 두 경로로:
    //
    //   부모 제한 없음   type ref     key idx_lookup_ty         rows 29,993,764
    //   부모 제한 + 힌트 type range   key idx_lookup_pi_ty_ct   rows 1
    //
    // 3,000만 대 1이다. 루트의 ty=4&cra 가 30초 상한에 걸렸다.
    //
    // ct 를 이 인덱스에 넣은 것 자체가 la 를 빠르게 하려고 한 일이다.
    // 단축이 그 성과를 되돌리면 안 된다 — 시간 범위가 걸린 요청은 골격을
    // 만드는 값을 한다. 골격 34,415개가 384ms 이고, 그 뒤 배치는 부모마다
    // 범위 접근이라 거의 공짜다. (ty=4 & cra 는 골격 대신 새 cin 이 있는
    // 컨테이너만 부모로 삼는다 — build_new_cin_parents_sql)
    // ── 왜 ty 없는 lbl 요청이 있으면 안 되는가 ───────────────────────────
    // **이것이 같은 뿌리의 세 번째다.** cra/crb 와 이유가 글자까지 같다 —
    // 부모 제한을 버리면 그 인덱스도 같이 버려진다.
    //
    // ty 를 안 주고 lbl 로 찾는 요청은 like_filter_without_ty 경로를 탄다.
    // 그쪽이 기대는 것은 idx_lookup_pi_notcin **(pi, not_cin)** 이고, not_cin
    // 을 담은 인덱스는 저장소에 그것 하나뿐이다(mobius/db/mobiusdb.sql:372).
    // pi 가 선두라 pi 술어가 없으면 접두사가 없어 못 쓴다. select r.* 라
    // 커버링도 안 된다.
    //
    // 배포 EXPLAIN — 같은 lbl 요청을 두 경로로:
    //
    //   부모 제한 없음    type ALL   key NULL                  rows 60,105,584
    //   부모 제한 + 힌트  type ref   key idx_lookup_pi_notcin  rows         32
    //
    // 6,010만 대 32다. 게다가 lbl 은 선택도가 높아(라벨 붙은 비-CIN 27,677건 중
    // 'status' 는 96건) limit 20 이 조기 종료를 못 한다 — 끝까지 훑고 30초
    // 상한에 걸린다. like_filter_without_ty 최적화가 고쳐 둔 그 사고를
    // 루트에서만 되살릴 뻔했다.
    var root_ri = '/' + (global.usecsebase || '');
    var has_ct_bound = (query.cra != null) || (query.crb != null);
    var whole_tree = (ri === root_ri) && (max_lvl === null) &&
                     !has_ct_bound && !like_filter_without_ty(query);

    if (whole_tree) {
        // 부모 제한 없이 **한 번만** 던진다. 배치로 나눌 이유가 없다 —
        // 나누는 것은 IN 목록이 너무 길어지지 않게 하려던 것이고,
        // 여기는 목록 자체가 없다.
        return fetch_batch(0, ALL_PARENTS);
    }

    if (only_new_cin(query)) { return find_new_cin_parents(); }

    var skel = build_skeleton_sql(ri, query, budget_left());
    facade.run(facade.raw(skel.sql, skel.bindings), connection, function (err, res) {
        if (err) { return bail(res); }

        // lvl 로 결과 깊이를 제한한 요청은 마지막 레벨의 노드가 부모가 될 수
        // 없다. 재귀 분기의 s.sk_lvl < max_lvl 가드가 골격의 깊이를 이미
        // 막았으므로 여기서는 한 레벨만 걷어내면 된다.
        var srows = res || [];
        for (var i = 0; i < srows.length; i++) {
            if (max_lvl !== null && Number(srows[i].sk_lvl) > max_lvl) { continue; }
            parents.push(srows[i].sk_ri);
        }

        // 부모가 0개면 DB 를 더 칠 이유가 없다 (없는 ri, 또는 lvl 로 전부 잘림).
        if (parents.length === 0) { return finish(); }

        next_batch(0);
    });

    // cra 뒤의 cin 이 있는 컨테이너만 부모로 삼는다(build_new_cin_parents_sql). 대상 자신은 늘 넣는다 —
    // 컨테이너일 수 있고, 아니면 자식 질의가 범위 하나를 헛찾을 뿐이다.
    function find_new_cin_parents() {
        var pi_of = new Map();
        var q = build_new_cin_parents_sql(ri, query, budget_left());
        facade.run(facade.raw(q.sql, q.bindings), connection, function (err, res) {
            if (err) { return bail(res); }
            var hits = (res || []).map(function (r) { pi_of.set(r.sk_ri, r.sk_pi); return r.sk_ri; });
            read_ancestors(unread_ancestors(pi_of, ri), 0, function () {
                parents = [ri].concat(hits.filter(function (h) { return attached(pi_of, h, ri); }));
                next_batch(0);
            });
        });

        function read_ancestors(list, start, then) {
            if (start >= list.length) { return then(); }
            var left = budget_left();
            if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }
            var b = {};
            var slots = list.slice(start, start + DISCOVERY_PARENT_BATCH).map(function (p, i) { b['a' + i] = p; return ':a' + i; });
            facade.run(facade.raw('select ' + facade.optimizerHints([facade.statementTimeoutHint(left)]) +
                'ri, pi from lookup where ri in (' + slots.join(', ') + ')', b), connection, function (err, res) {
                if (err) { return bail(res); }
                (res || []).forEach(function (r) { pi_of.set(r.ri, r.pi); });
                read_ancestors(list, start + DISCOVERY_PARENT_BATCH, then);
            });
        }
    }

    function next_batch(start) {
        if (settled) { return; }
        // 한도를 채웠으면 남은 배치를 던지지 않는다 (조기 종료).
        if (need === 0) { return finish(); }
        if (start >= parents.length) { return finish(); }

        // 예산이 거의 없으면 던지지 않는다. MAX_EXECUTION_TIME(3) 같은 값은
        // 서버가 곧바로 3024 로 죽여서 결과는 같고 왕복만 버린다.
        var left = budget_left();
        if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }

        var batch = parents.slice(start, start + batch_size);

        // ── 오프셋 소진 ──────────────────────────────────────────────────
        // 남은 오프셋이 있으면 이 배치가 몇 건을 가졌는지부터 센다.
        //   센 값 <= skip   이 배치는 통째로 건너뛴다. 행을 하나도 안 받는다.
        //   센 값 >  skip   이 배치 안에서 skip 건을 건너뛰고 받는다.
        //
        // **경계를 반드시 준다(limit skip+1).** 경계가 없으면 후보를 전부
        // 훑는다 — 배포 실측으로 ty=4(후보 2,282만)가 25초 상한을 넘겼고,
        // 경계를 주면 같은 질의가 0.05초다. skip+1 만 넘으면 "더 있다" 를
        // 아는 데 충분하다.
        if (skip > 0) {
            var cq = build_children_sql(batch, query, search, 0, left, 0, skip + 1);
            if (cq === null) { return finish(); }
            return facade.run(facade.raw(cq.sql, cq.bindings), connection,
                function (err, res) {
                    if (err) { return bail(res); }
                    var n = (res && res[0] && Number(res[0].n)) || 0;
                    if (n <= skip) {
                        // 이 배치는 전부 오프셋 안쪽이다. 행을 안 받고 넘어간다.
                        skip -= n;
                        return next_batch(start + batch_size);
                    }
                    fetch_batch(start, batch);
                });
        }

        fetch_batch(start, batch);
    }

    function fetch_batch(start, batch) {
        if (settled) { return; }
        var left = budget_left();
        if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }

        var q = build_children_sql(batch, query, search, need, left, skip);
        if (q === null) { return finish(); }

        facade.run(facade.raw(q.sql, q.bindings), connection, function (err, res) {
            if (err) { return bail(res); }
            // 이 배치에서 오프셋을 다 썼다. 다음 배치부터는 앞에서부터 받는다.
            skip = 0;
            var rows = res || [];
            for (var j = 0; j < rows.length && need > 0; j++) {
                found_Obj[rows[j].ri] = rows[j];
                taken++;
                need--;
            }
            next_batch(start + batch_size);
        });
    }
};

// 부모 아래에서 타입으로 거른 뒤 생성순 양 끝 하나를 고른다. la / ol 이 쓴다.
//
// 정렬 키는 (ct, ri) 다. ct 는 초 단위라 같은 초에 만들어진 형제들 사이에서
// 순서를 못 가린다 — 실측(2026-08-28)으로 CIN 22건에 서로 다른 ct 가 2개뿐이라
// la 가 10회 모두 진짜 최신이 아닌 건을 돌려줬다. ri 를 타이브레이커로 쓴다:
// 자동 생성 rn 은 폭이 고정이라 사전순이 곧 생성순이다(mobius/rid.js).
// 클라이언트가 rn 을 직접 준 경우 그 안에서는 임의이지만, ct 가 먼저
// 결정하므로 초 단위까지는 정확하다.
//
// ── MySQL 의 시간창 우회를 걷어냈다 ─────────────────────────────────────
// 예전 MySQL 갈래는 5^n 분짜리 창을 넓혀 가며 최대 10회 재귀했다.
// (pi, ty, ct) 복합 인덱스가 없어서 그냥 정렬하면 ct 인덱스를 역스캔하며
// 수백만 행을 훑었기 때문이다. 그래서 조용해진 큰 컨테이너의 la 는
// 창 안에 아무것도 없어 사실상 응답하지 못했다.
//
// 이제 그 인덱스가 양쪽 백엔드에 있다 (migrations/001, mobiusdb_sqlite.sql).
// InnoDB 가 PK 를 뒤에 붙여 실제 구성이 (pi, ty, ct, ri) 이므로
// `order by ct desc, ri desc limit 1` 이 인덱스 끝에서 한 항목만 읽는다.
// 우회가 필요 없어졌고, 질의도 최대 10회에서 1회가 된다.
// after 를 주면 (ct, ri) 가 그보다 뒤인 것만 본다 — 숨은 cin 다음의 가장 오래된 것(mobius/cin_window.js 의 ol).
function select_edge_resource(connection, parent_ri, child_ty, direction, outObj, callback, after) {
    var table = responder.typeRsrc[child_ty];
    if (!table) {
        // 알 수 없는 타입이면 조회할 테이블이 없다. 빈 결과로 다룬다.
        callback('200');
        return;
    }

    // ty 는 MySQL 에서 int, SQLite 에서 INTEGER 다. 예전 코드가 문자열로
    // 넘겼고 양쪽 다 컬럼 타입으로 변환해 왔으므로 그대로 둔다.
    var inner = keyset(facade.k('lookup')
        .select('*')
        .where({ pi: parent_ri, ty: String(child_ty) }), direction, after)
        .orderBy([{ column: 'ct', order: direction }, { column: 'ri', order: direction }])
        .limit(1);

    var qb = facade.k(inner.as('b'))
        .select('*')
        .join(table + ' as a', 'b.ri', 'a.ri');

    facade.run(qb, connection, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        if (rows && rows.length > 0) {
            outObj.push(rows[0]);
        }
        callback('200');
    });
}

// loop_count 는 더 쓰지 않는다. 시간창 재귀가 사라져서다 —
// 호출부(app.js)가 아직 0 을 넘기므로 인자는 남겨 둔다.
exports.select_latest_resource = function (connection, parentObj, loop_count, latestObj, callback) {
    var child_ty = parseInt(parentObj.ty, 10) + 1;
    // console.time('select_latest ' + ri) 이 여기 있었다. **지웠다.**
    // 요청마다 stdout 에 한 줄을 냈는데 배포 실측으로 느려진 적이 없다 —
    // 표본 1,912건: p50 1.7ms, p99 4.0ms, 최대 5.9ms, 200ms 초과 0건.
    // 요청 전체 시간은 log/access-*.log 의 마지막 필드에 남는다(app.js 참고).
    select_edge_resource(connection, parentObj.ri, child_ty, 'desc', latestObj,
        function (code) {
            callback(code);
        });
};

// select_latest_resource 와 정렬 방향만 다른 쌍둥이다.
// 두 갈래의 SQL 은 이미 바이트 단위로 같았고 실행자만 갈라져 있었다.
// (예전에는 MySQL 쪽에 ORDER BY 가 아예 없어 limit 1 이 임의의 행을 골랐다 —
//  "가장 오래된 것"이라는 의미가 성립하지 않았다. 그건 앞서 고쳤다.)
exports.select_oldest_resource = function (connection, ty, ri, oldestObj, callback) {
    select_edge_resource(connection, ri, parseInt(ty, 10), 'asc', oldestObj,
        function (code) {
            callback(code);
        });
};

// 경계 w 다음의 가장 오래된 자식 — 컨테이너가 한도를 넘었을 때의 ol(mobius/cin_window.js).
exports.select_oldest_after = function (connection, parent_ri, child_ty, w, outObj, callback) {
    select_edge_resource(connection, parent_ri, parseInt(child_ty, 10), 'asc', outObj,
        function (code) { callback(code); }, { ct: w.ct, ri: w.ri });
};

// (ct, ri) 순서의 열쇠 조건 — after 보다 뒤(asc) 또는 앞(desc). (pi, ty, ct) 인덱스가 PK ri 까지 담고 있어 범위로 읽는다.
// 튜플 비교 (ct, ri) > (?, ?) 대신 풀어 쓴다 — 두 백엔드에서 같은 모양으로 인덱스를 탄다.
function keyset(qb, direction, after) {
    if (!after) { return qb; }
    var op = (direction === 'desc') ? '<' : '>';
    return qb.andWhere(function () {
        this.where('ct', op, after.ct).orWhere(function () {
            this.where('ct', after.ct).andWhere('ri', op, after.ri);
        });
    });
}

// 경계 w 이하 — (ct, ri) ≤ (w.ct, w.ri). 숨은 cin 이다.
function upto(qb, w) {
    return qb.andWhere(function () {
        this.where('ct', '<', w.ct).orWhere(function () {
            this.where('ct', w.ct).andWhere('ri', '<=', w.ri);
        });
    });
}

exports.select_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('*').where({ ri: ri }), connection, callback);
};

exports.select_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').where({ ri: ri }), connection,
        function (err, results) {
            callback(err, results);
        });
};

// select_grp_lookup 과 select_grp 은 여기 있었다. 저장소 어디서도 부르지
// 않아 지웠다 — 그룹 조회는 select_resource_from_url 이 lookup 을 통해 한다.
// (같은 이유로 앞서 select_count_ri 와 delete_ri_lookup_in 을 지웠다.)

exports.select_acp = function (connection, ri, callback) {
    facade.run(facade.k('acp').select('*').where({ ri: ri }), connection, callback);
};

// loop 단계 위 조상의 구조 경로 — uri_arr 는 요청 경로를 '/' 로 자른 것이다.
// loop 0 은 부모, 1 은 조부모. 빈 조각은 건너뛰고, 더 올라갈 데가 없으면 ''.
function acp_ancestor_at(loop, uri_arr) {
    var pi = '';
    for (var idx = 0; idx < uri_arr.length; idx++) {
        if (uri_arr[idx] != '' && idx < uri_arr.length - (loop + 1)) {
            pi += '/' + uri_arr[idx];
        }
    }
    return pi;
}

/**
 * acpi 가 빈 cnt·cin·sub 의 판정에 쓸 조상의 acpi — callback(err, acpi, found_ri).
 *
 * 규칙: 부모부터 올라가며 행이 없으면 빈 목록, acpi 가 비고 컨테이너(ty 3)면 한 단계 위,
 * 그 밖이면 그 행의 acpi 와 그 행의 ri. 루트를 지나도 못 찾으면 빈 목록.
 *
 * **질의는 하나다**(A1, 성능 1단계, 2026-12-18). 예전에는 단계마다
 * `select acpi, ty from lookup where ri = ?` 를 순차로 냈다 — 배포 실측(12-18, 910초 창)
 * 요청당 1.5번, 3,317번. 조상 경로는 요청 경로에서 문자열로 다 나오므로
 * where ri in (…) 한 번에 읽고 같은 규칙을 메모리에서 가까운 조상부터 적용한다.
 * 결과는 옛 재귀와 같다 — test/acp-ancestors.test.js 가 옛 재귀를 그대로 옮긴 기준과 대조한다.
 * acpi 가 NULL 인 행(SQLite 스키마는 허용한다)은 빈 목록으로 본다 — 옛 재귀는 거기서 던졌다.
 *
 * 세 번째 인자로 **어느 조상에서 찾았는지**를 준다. 상속으로 판정한 사실이 지금까지
 * 어디에도 남지 않아, AE 의 ACP 를 고쳐도 왜 안 먹는지(중간 컨테이너가 덮어썼다)를
 * 알 수 없었다. 기존 호출부는 두 인자만 받으므로 그대로 둬도 된다.
 */
exports.select_acp_cnt = function (connection, loop, uri_arr, callback) {
    var chain = [];
    for (var l = loop; ; l++) {
        var pi = acp_ancestor_at(l, uri_arr);
        if (pi === '') { break; }
        chain.push(pi);
    }
    if (chain.length === 0) {
        callback(null, []);
        return;
    }

    var wanted = chain.filter(function (p, i) { return chain.indexOf(p) === i; });
    facade.run(facade.k('lookup').select('ri', 'acpi', 'ty').whereIn('ri', wanted), connection,
        function (err, results) {
            if (err) {
                callback(err, results && results.message);
                return;
            }

            var by_ri = {};
            results.forEach(function (r) { by_ri[r.ri] = r; });

            for (var i = 0; i < chain.length; i++) {
                var row = by_ri[chain[i]];
                if (!row) {
                    callback(null, []);
                    return;
                }

                // 두 분기를 합치면서 SQLite 쪽의 try/catch 를 채택했다. MySQL 분기는
                // JSON.parse 를 그대로 불러, acpi 가 깨진 행 하나에 요청 전체가 죽었다.
                var acpi;
                try {
                    acpi = JSON.parse(row.acpi);
                } catch (e) {
                    acpi = [];
                }
                if (acpi === null) {
                    acpi = [];
                }

                if (acpi.length === 0 && row.ty == '3') {
                    continue;
                }
                callback(null, acpi, chain[i]);
                return;
            }
            callback(null, []);
        });
};

// 예전에는 IN 목록을 JSON.stringify 한 뒤 대괄호만 떼어 SQL 에 붙였다.
// acpi 는 클라이언트가 주는 값이라 따옴표가 섞이면 SQL 구조가 깨진다.
// whereIn 은 원소마다 바인딩을 만든다.
// 평가 순서가 결과를 바꾸므로 옵티마이저에 맡기지 않는다. pv 에 acr 이 없는
// ACP 를 만나면 security.js 가 그 자리에서 평가를 끝내고 뒤 ACP 를 안 본다.
// ORDER BY 가 없을 때 실측한 것: 요청 순서가 [dev, aaa_empty] 인데 반환은
// [aaa_empty, dev] 로 뒤집혀, ACP 이름만 바꿔도 권한이 사라졌다.
exports.select_acp_in = function (connection, acpiList, callback) {
    facade.run(facade.k('acp').select('*').whereIn('ri', acpiList || []).orderBy('ri', 'asc'),
        connection, callback);
};

// select_sub 은 여기 있었다. 호출부가 없어 지웠다. 알림 경로는 한때 부모 lookup 의
// subl 컬럼(구독 사본)을 읽었고, 2026-09-05 부터는 select_subs_by_pi 로 sub 테이블을
// 부모 ri 로 읽는다(sgn.js 의 sub_source -> sub_entry.read). subl 컬럼은 015 로 지웠다.

exports.select_cb = function (connection, ri, callback) {
    facade.run(facade.k('cb').select('*').where({ ri: ri }), connection, function (err, results_cb) {
        callback(err, results_cb);
    });
};

// 부모 컨테이너의 카운터와 한도를 한 번에 읽는다.
// cnt(cni, cbs, mni, mbs) 와 lookup(st) 둘 다 PK 1행이라 O(1) 이다.
//
// 예전 get_cni_count 는 cin 을 전부 세는 O(n) 집계를 썼다.
// 실측(CIN 100,000건): 집계 7.246ms vs 이 쿼리 0.129ms — 56배.
// 컨테이너가 커질수록 격차가 벌어지고 상한이 없었다.
//
// 예전 시그니처의 ty 인자는 쓰이지 않아 뺐다 (호출부가 없어 안전).
exports.select_cni_parent = function (connection, ri, callback) {
    var qb = facade.k('cnt')
        .join('lookup', 'lookup.ri', 'cnt.ri')
        .select('cnt.cni', 'cnt.cbs', 'cnt.mni', 'cnt.mbs', 'lookup.st')
        .where('cnt.ri', ri);

    facade.run(qb, connection, callback);
};

// select_st 는 여기 있었다. 호출부가 없어 지웠다 — st 는 select_cni_parent 가
// lookup 조인으로 함께 읽는다.

// 한 컨테이너에서 숨은 자식(한도 밖)을 지운다. **주기 작업의 purge_sweep 만 부른다.**
//
// 순서: **실측 -> 어긋남 보정 -> 정리.** 저장값(cnt.cni/cbs)으로는 지울지 말지를 정하지 않는다.
//
// 저장값은 실제보다 클 수 있다 — 카운터 트리거(026)가 없으면 delete_lookup_et 과 delete_descendants_background 가
// lookup 을 지우면서 cnt 를 감산하지 않고, 트리거가 있어도 트리거가 서기 전의 어긋남이 남아 있을 수 있다.
// 정리(mobius/cin_window.js 의 purge)는 오래된 쪽 경계를 카운터로 세므로, 부풀어 있으면 **보이는 cin 을 숨은 것으로
// 보고 지운다.** lookup 삭제는 FK(cin_ri ON DELETE CASCADE)라 cin 본문까지 되돌릴 수 없이 사라진다. 그래서 정리 전에
// 실측으로 카운터를 맞춘다.
//
// 실측은 cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다. lookup 을 조인하면
// 자식 수만큼 cin 에 랜덤 접근해서 114,627행 기준 7.178s 대 0.142s 였다.
// 12만 8천 행 컨테이너 실측 0.114s — 관문 값으로 충분히 싸다.
//
// 트랜잭션과 행 잠금은 없다. 지우는 것은 cin_window 의 경계 **이하**뿐이고, 한 번 숨은 행은 계속 숨는다(경계를 내리는
// 두 연산 — 한도를 높이는 PUT · 보이는 cin 의 DELETE — 이 숨은 행을 먼저 지운다). 그래서 워커가 같은 컨테이너를
// 같이 정리해도 보이는 행을 지우지 않는다. 카운터는 트리거가 내리거나(026) 실제로 지운 건수만 상대로 내린다.
//
// budgetMs 는 이 컨테이너에 쓸 시간이다. 넘기면 그 조각을 끝으로 멈추고 남은 것은 다음 바퀴가 지운다 — 한 컨테이너의
// 큰 백로그(mni 를 낮춘 큰 컨테이너)가 다른 컨테이너를 밀어내지 않게. 한 바퀴 몇 건이라는 상한은 없다.
function delete_oldest(connection, obj, budgetMs, onProgress, callback) {
    var del_id = 'delete_oldest ' + obj.ri + ' - ' + require('shortid').generate() + '';
    console.time(del_id);

    var mni = parseInt(obj.mni, 10);
    var mbs = parseInt(obj.mbs, 10);

    function done(err, n) {
        console.timeEnd(del_id);
        callback(err, n);
    }

    // 한도를 모르면 **아무것도 지우지 않는다.** 한도가 없으면 무엇이 초과분인지
    // 정의되지 않는다. mni 가 NULL 이거나 문자열이 아니거나 해서 NaN 이 되는 순간이 그 경로다.
    // (배포 실측: cnt 30,306행 중 mni/mbs 가 NULL 인 것은 0건. 그래도 닫는다.)
    if (!isFinite(mni) || !isFinite(mbs)) {
        console.error('[delete_oldest] 한도를 모른다 — 지우지 않는다 ri=' + obj.ri +
                      ' mni=' + obj.mni + ' mbs=' + obj.mbs);
        return done(null, 0);
    }

    // 카운터 트리거(026)가 있으면 카운터에 절대값을 쓰지 않는다 — 실측과 대입 사이에 들어오고 나간 cin 도 트리거가
    // 셌다. 대입하면 그 몫을 덮는다. 저장값과 실측을 한 문장으로 읽어 차이만 상대로 더한다(정합과 같은 방법).
    var by_trigger = !!global.cnt_counter_trigger;

    // 1) 실측한다.
    function measure(cb) {
        if (by_trigger) {
            _this.measure_cnt_counters(connection, obj.ri, 0, function (e, rows) {
                var m = e ? null : _this.counter_drift(rows);
                if (!m) { return cb(e || true, rows); }
                cb(null, m.nc, m.sc, m);
            });
            return;
        }
        facade.run(facade.k('cin')
            .count('* as n')
            .sum({ s: facade.raw('coalesce(cs, 0)') })
            .where({ pi: obj.ri }), connection, function (e, rc) {
            if (e || !rc || !rc.length) { return cb(e || true, rc); }
            cb(null, parseInt(rc[0].n || 0, 10), parseInt(rc[0].s || 0, 10), null);
        });
    }

    // 2) 저장값이 어긋나 있으면 실측으로 고친다 — 드리프트 자가 치유.
    function fix(actual_cni, actual_cbs, snap, cb) {
        if (by_trigger) {
            // 생성이 두 문장 사이에 있으면(busy) 차이가 진짜 어긋남이 아니다 — 고치지 않고 다음 바퀴(또는 정합)에 맡긴다.
            if (snap.busy || (snap.d_cni === 0 && snap.d_cbs === 0)) { return cb(); }
            _this.adjust_cnt_counters(connection, obj.ri, snap.d_cni, snap.d_cbs, function (eh, rh) {
                if (eh) {
                    console.error('[delete_oldest] 드리프트 보정 실패 ri=' + obj.ri + ' : ' + ((rh && rh.message) || rh));
                }
                else {
                    console.log('[delete_oldest] 드리프트를 보정했다 ri=' + obj.ri +
                                ' cni->' + actual_cni + ' cbs->' + actual_cbs);
                }
                cb();
            });
            return;
        }
        // 트리거가 없으면 절대값으로 맞춘다 — 주기 작업 프로세스의 단독 경로다. 실측과 대입 사이에 착지한 워커의 증감은 덮이지만
        // (몇 ms 의 창) 정합이 기동 때와 하루 한 번 실측으로 다시 맞춘다. 잠금을 들이지 않는다.
        facade.run(facade.k('cnt')
            .update({ cni: actual_cni, cbs: actual_cbs })
            .where({ ri: obj.ri })
            .andWhere(function () {
                this.whereNot('cni', actual_cni).orWhereNot('cbs', actual_cbs);
            }), connection, function (eh, rh) {
            if (eh) {
                // 보정이 실패하면 저장값이 부풀어 있는 채로 남고, select_over_limit 이 저장값으로 고르므로
                // 이 컨테이너가 다음 주기에 또 잡힌다. 로그가 없으면 원인을 짚을 단서가 없다.
                console.error('[delete_oldest] 드리프트 보정 실패 ri=' + obj.ri + ' : ' + ((rh && rh.message) || rh));
            }
            else if (rh && rh.affectedRows) {
                console.log('[delete_oldest] 드리프트를 보정했다 ri=' + obj.ri +
                            ' cni->' + actual_cni + ' cbs->' + actual_cbs);
            }
            cb();
        });
    }

    measure(function (err0, actual_cni, actual_cbs, snap) {
        if (err0) {
            console.error('[delete_oldest] 실측 실패 ri=' + obj.ri + ' — 아무것도 지우지 않는다');
            return done(err0, actual_cni);
        }

        fix(actual_cni, actual_cbs, snap, function () {
            // 3) 실측이 한도 안이면 지우지 않는다. 이 관문이 없으면 "cnt.cni 가 부풀어 있다" 가 곧 "멀쩡한 데이터를 지운다" 가 된다.
            if (actual_cni <= mni && actual_cbs <= mbs) { return done(null, 0); }

            // 4) 숨은 것만 지운다(경계 이하). 순환 require 를 피해 여기서 부른다 — cin_window 가 이 파일을 require 한다.
            require('./cin_window').purge(connection, obj.ri, { budgetMs: budgetMs, onProgress: onProgress }, function (e, r) {
                if (e) { return done(e, r); }
                done(null, r.deleted);
            });
        });
    });
}


exports.select_in_ri_list = function (connection, tbl, ri_list, ri_index, found_Obj, loop_cnt, callback) {
    var cur_ri = [];

    for (var idx = 0; idx < 8; idx++) {
        if (ri_index < ri_list.length) {
            cur_ri.push(ri_list[ri_index++]);
        }
        else {
            break;
        }
    }

    // 예전에는 IN 목록을 JSON.stringify 로 만들었다:
    //   where ri in ("a","b")
    // MySQL 은 큰따옴표를 문자열로 받아 주지만 **표준 SQL 에서 그것은
    // 식별자**다. 다른 백엔드에서는 "그런 컬럼이 없다" 가 된다.
    // 게다가 값이 SQL 안으로 들어가 이스케이프에 의존한다.
    // whereIn 은 방언에 맞게 인용하고 값은 바인딩으로 나간다.
    //
    // tbl 은 responder.typeRsrc 의 값이라 내부에서만 온다(클라이언트 입력이
    // 아니다). 그래도 식별자는 빌더가 인용하게 둔다.
    facade.run(facade.k(tbl).select('*').whereIn('ri', cur_ri), connection, function (err, search_Obj) {
        if (!err) {
            for (var i = 0; i < search_Obj.length; i++) {
                found_Obj.push(search_Obj[i]);
            }

            if (ri_index >= ri_list.length) {
                callback(err, found_Obj);
            }
            else {
                setTimeout(function () {
                    _this.select_in_ri_list(connection, tbl, ri_list, ri_index, found_Obj, loop_cnt, function (err, found_Obj) {
                        callback(err, found_Obj);
                    });
                }, 0);
            }
        }
        else {
            callback(err, search_Obj);
        }
    });
};


// select_count_ri 는 여기 있었다. cin 을 전부 세는 O(n) 집계였고,
// get_cni_count 가 저장값(select_cni_parent)을 읽게 되면서 호출부가 없어졌다.
// 실제 값이 필요한 곳은 reconcile_cnt_counters 하나뿐이고 거기서 직접 만든다.

exports.update_cb_poa_csi = function (connection, poa, csi, srt, ri, callback) {
    console.time('update_cb_poa_csi ' + ri);
    facade.run(facade.k('cb').update({ poa: poa, csi: csi, srt: srt }).where({ ri: ri }),
        connection, function (err, results) {
            console.timeEnd('update_cb_poa_csi ' + ri);
            callback(err, results);
        });
};

// CSEBase 의 srv(supportedReleaseVersions) — 기동마다 cb.js 가 다시 쓴다. 판을 더하거나 뺄 때 기존 설치의
// cb 행도 재기동만으로 바뀌게(Release 3 맞추기 3단계에서 3 을 더했다). 컬럼은 Release 2 부터 있다.
exports.update_cb_srv = function (connection, obj, callback) {
    facade.run(facade.k('cb').update({ srv: JSON.stringify(obj.srv) }).where({ ri: obj.ri }), connection, callback);
};

// CSEBase 의 csz(contentSerialization) — 024 의 컬럼이라 update_cb_poa_csi 와 따로 둔다. cb.js 가 스위치
// (global.r3_attr_columns)가 켜졌을 때만 기동마다 부른다 — 기존 설치의 cb 행도 재기동만으로 채워진다.
exports.update_cb_csz = function (connection, obj, callback) {
    facade.run(facade.k('cb').update({ csz: JSON.stringify(obj.csz) }).where({ ri: obj.ri }), connection, callback);
};

// update_st 는 여기 있었다. 호출부가 하나도 없었고, `set st = <값>` 대입식이라
// 동시에 두 워커가 부르면 하나가 다른 하나를 덮는다. stateTag 를 올리는 일은
// update_parent_st(증분식)가 맡는다.

// subl 은 여기서 쓰지 않는다 — 이제 **어디에서도** 쓰지 않는다.
//
// 예전에는 이 함수가 subl 을 **절대값으로** 같이 덮었다. 그런데 이 함수를
// 부르는 래퍼가 update_cnt / update_ae / update_acp 등 20여 개다. 즉 부모
// 컨테이너에 PUT 한 번만 해도 그 요청이 시작될 때 읽은 subl 스냅샷으로
// 되감겼다 — 그 사이 다른 워커가 만든 구독은 사라진다. 그래서 떼어 냈고
// 한동안 update_subl(트랜잭션 + 행 잠금) 셋만 썼다.
//
// 2026-09-05 에 알림 라우팅의 원천이 sub 테이블로 옮겨져(select_subs_by_pi)
// subl 사본은 읽는 이도 쓰는 이도 없다. 컬럼 자체도 015 로 지웠다(2026-09-06).
// 스펙: docs/superpowers/specs/2026-09-05-notification-routing-source-design.md
exports.update_lookup = function (connection, obj, callback) {
    facade.run(facade.k('lookup').update(put_r3({
        lt: obj.lt,
        acpi: JSON.stringify(obj.acpi),
        et: obj.et,
        st: obj.st,
        lbl: JSON.stringify(obj.lbl),
        at: JSON.stringify(obj.at),
        aa: JSON.stringify(obj.aa)
    }, obj, ['daci'], ['daci'])).where({ ri: obj.ri }), connection, function (err, results) {
        callback(err, results);
    });
};


// 이전에는 db.getResult 를 무조건 호출해 SQLite 모드에서도 MySQL 로 나갔다.
// select_acp 는 SQLite 에서 읽으므로 정책 갱신이 조용히 유실됐다(2차에서 수정).
// 여기서는 lookup 과 acp 두 문장을 한 트랜잭션으로 묶는다 — 반쪽만 반영되면
// 리소스 메타데이터와 접근 정책이 어긋난다.
exports.update_acp = function (connection, obj, callback) {
    facade.transaction(connection, function (conn, finish) {
        _this.update_lookup(conn, obj, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('acp').update(put_r3({
                pv: JSON.stringify(obj.pv),
                pvs: JSON.stringify(obj.pvs)
            }, obj, ACP_R3, ACP_R3)).where({ ri: obj.ri }), conn, function (err2, results2) {
                finish(err2, err2 ? results2 : results);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

exports.update_ae = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // 두 갈래의 차이는 예약어 or 의 인용뿐이었다 (`ae.or` vs `"or"`).
            // 빌더가 방언별로 인용하므로 사라진다.
            // nl·csz·srv 가 빠져 있었다 — PUT 이 200 과 새 값을 돌려주고 저장하지 않아,
            // 다시 읽으면 옛 값이었다. 갱신할 수 있는 속성(update_opt_attr_list.ae)은 전부
            // 쓴다(test/attr-storage.test.js). nl 은 NOT NULL 이라 없으면 ''.
            facade.run(facade.k('ae').where({ ri: obj.ri }).update(put_r3({
                apn: obj.apn,
                poa: JSON.stringify(obj.poa || []),
                or: obj.or,
                rr: obj.rr,
                nl: (obj.nl === undefined || obj.nl === null) ? '' : obj.nl,
                csz: JSON.stringify(obj.csz || []),
                srv: JSON.stringify(obj.srv || [])
            }, obj, AE_R3, AE_R3_JSON)), connection, function (uerr, ures) {
                callback(uerr, ures);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_cnt = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // update_ae 와 같은 이유로 갈렸다 — `cnt.or` vs `"or"`.
            // disr 은 Release 3 에서 갱신할 수 있다(2026-12-15) — 컬럼은 원래 있었다.
            //
            // cni · cbs 는 쓰지 않는다(2026-12-17). 클라이언트가 바꿀 수 없는 속성이고, 여기 오는 값은 요청 시작 때 읽은
            // 부모 값이라 그 사이 들어오고 나간 cin 의 몫을 덮는다. 세는 일은 생성·삭제 경로(또는 트리거, 026)가 한다.
            facade.run(facade.k('cnt').where({ ri: obj.ri }).update({
                mni: obj.mni,
                mbs: obj.mbs,
                mia: obj.mia,
                li: obj.li,
                or: obj.or,
                disr: obj.disr
            }), connection, function (uerr, ures) {
                callback(uerr, ures);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_grp = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // mt · cnm · mtv 는 클라이언트가 못 바꾸지만 CSE 가 갱신에서 바꾼다 — mid 를 바꾸면 cnm 을 다시 세고,
            // 멤버 타입 검사가 SET_MIXED 면 mt 를 0 으로, 검사 결과를 mtv 로(mobius/grp.js 의 validate_members).
            // 읽은 행은 응답 정규화를 거치며 숫자·불리언이 될 수 있어 문자열로 쓴다(true 를 그대로 묶으면 MySQL 은 '1').
            facade.run(facade.k('grp').update(put_r3({
                mt: String(obj.mt),
                cnm: String(obj.cnm),
                mtv: String(obj.mtv),
                mnm: obj.mnm,
                mid: JSON.stringify(obj.mid),
                macp: JSON.stringify(obj.macp),
                gn: obj.gn
            }, obj, ['nar'], ['nar'])).where({ ri: obj.ri }), connection, function (err2, results2) {
                if (!err2) {
                }
                callback(err2, results2);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_lcp = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            facade.run(facade.k('lcp').update(put_r3({ lou: obj.lou, lon: obj.lon }, obj,
                ['lit', 'gta', 'gec', 'rlkl', 'luec'], ['gta']))
                .where({ ri: obj.ri }), connection, function (err2, results2) {
                if (!err2) {
                }
                callback(err2, results2);
            });
        }
        else {
            callback(err, results);
        }
    });
};

// moduleclass(hd_*)의 갱신도 여기로 온다(resource.js 의 update_action). or·nl 은 024 의 컬럼이라 값이
// 있을 때만 쓴다 — 없으면 fcnt 문장 자체를 내지 않는다(빈 update 는 빌더가 던진다).
exports.update_fcnt = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (err) {
            callback(err, results);
            return;
        }
        var row = put_r3({}, obj, ['or', 'nl'], []);
        if (Object.keys(row).length === 0) {
            callback(err, results);
            return;
        }
        facade.run(facade.k('fcnt').update(row).where({ ri: obj.ri }), connection, function (err2, results2) {
            callback(err2, err2 ? results2 : results);
        });
    });
};

exports.update_hd_dooLk = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ lock: obj.lock }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_bat = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ lvl: obj.lvl }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_tempe = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ curT0: obj.curT0 }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_binSh = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ powerSe: obj.powerSe }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_fauDn = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ sus: obj.sus }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_colSn = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ colSn: obj.colSn }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_brigs = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ brigs: obj.brigs }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_hd_color = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            var qb2 = facade.k('fcnt').update({ red: obj.red, green: obj.green, blue: obj.blue }).where({ ri: obj.ri });
            facade.run(qb2, connection, function (err, results) {
                if (!err) {
                    callback(err, results);
                }
                else {
                    callback(err, results);
                }
            });
        }
        else {
            callback(err, results);
        }
    });
};

// ---------------------------------------------------------------------------
// 본문 테이블 하나짜리 리소스의 수정
//
// 생성(BODY_TABLES)과 짝이다. 아홉 곳이 전부 같은 모양이었다:
//   lookup 을 고치고 -> 본문 테이블을 고친다.
//
// 생성과 달리 되돌리기가 없다. 옛 코드도 그랬다 — 본문 UPDATE 가 실패하면
// lookup 의 lt/st 만 바뀐 채로 남는다. 여기서 고치지 않는다. 트랜잭션 없이
// 두 문장을 묶을 방법이 없고, 그것은 이 전환의 범위가 아니다.
//
// **컬럼 목록이 생성과 다르다.** 생성은 전체 컬럼, 수정은 바꿀 수 있는
// 컬럼만이다 (예: mgo 는 생성이 mgd/objs/obps 까지 넣지만 수정은 안 건드린다).
// 그래서 표를 따로 둔다.
//
//   [테이블, set 할 컬럼(공백 구분), JSON 으로 저장할 컬럼, 024 의 새 컬럼(값이 있을 때만 — put_r3)]
var BODY_UPDATES = {
    update_fwr: ['mgo', 'dc vr fwnnam url ud uds', 'uds'],
    update_bat: ['mgo', 'dc btl bts'],
    update_dvi: ['mgo', 'dc dlb man mod dty fwv swv hwv'],
    update_dvc: ['mgo', 'dc can att cas cus ena dis', 'cas'],
    update_rbo: ['mgo', 'dc rbo far'],
    // hcl 은 Release 3 에서 갱신할 수 있다(2026-12-15). hsl 은 갱신 불가라 쓰지 않는다.
    update_nod: ['nod', 'ni mgca hcl', 'hael', 'hael'],
    // srv 가 빠져 있었다(갱신 응답만 바뀌고 저장 안 됨) — test/attr-storage.test.js
    update_csr: ['csr', 'poa mei tri rr nl srv', 'poa srv esi csz dcse ape', 'esi trn csz dcse mtcc egid tren ape'],
    update_smd: ['smd', 'dsp dcrp soe rels or', 'rels', 'vlde'],
    update_mms: ['mms', 'asd osd sst', 'asd osd']
};

function make_body_update(name, table, cols, json_cols, r3_cols) {
    return function (connection, obj, callback) {

        _this.update_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }

            var row = {};
            cols.forEach(function (c) {
                // 생성 쪽과 달리 || [] 를 붙이지 않는다. 옛 코드가
                // JSON.stringify(obj.x) 를 그대로 썼고, 여기서 기본값을
                // 만들어 주면 "안 보낸 속성" 이 빈 배열로 덮인다.
                if (json_cols.indexOf(c) >= 0) {
                    row[c] = JSON.stringify(obj[c]);
                    return;
                }
                // 생성 쪽과 같은 이유로 undefined/null 을 빈 문자열로 둔다 —
                // 빌더가 NULL 로 보내면 NOT NULL 컬럼에서 그대로 실패한다.
                row[c] = (obj[c] === undefined || obj[c] === null) ? '' : obj[c];
            });
            put_r3(row, obj, r3_cols, json_cols);

            facade.run(facade.k(table).update(row).where({ ri: obj.ri }), connection,
                function (err2, results2) {
                    callback(err2, results2);
                });
        });
    };
}

Object.keys(BODY_UPDATES).forEach(function (name) {
    var t = BODY_UPDATES[name];
    exports[name] = make_body_update(
        name, t[0], t[1].split(' '), (t[2] || '').split(' ').filter(Boolean), (t[3] || '').split(' ').filter(Boolean));
});
// ---------------------------------------------------------------------------

exports.update_sub = function (connection, obj, callback) {
    facade.transaction(connection, function (conn, finish) {
        _this.update_lookup(conn, obj, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('sub').update({
                enc: JSON.stringify(obj.enc),
                exc: obj.exc,
                nu: JSON.stringify(obj.nu),
                gpi: obj.gpi,
                nfu: obj.nfu,
                bn: JSON.stringify(obj.bn),
                rl: obj.rl,
                pn: obj.pn,
                nsp: obj.nsp,
                ln: obj.ln,
                nct: obj.nct,
                nec: obj.nec
            }).where({ ri: obj.ri }), conn, function (err2, results2) {
                finish(err2, err2 ? results2 : results);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

exports.update_cnt_cni = function (connection, obj, callback) {

    var qb = facade.k('cnt')
        .update({ cni: obj.cni, cbs: obj.cbs })
        .where({ ri: obj.ri });

    facade.run(qb, connection, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

// 저장된 cni/cbs 를 실제 cin 집계와 맞춘다.
//
// get_cni_count 가 저장값을 읽게 되면서 "매번 재집계" 라는 안전망이 사라졌다.
// 카운터 트리거(026)가 없으면 감산하지 않는 경로가 남아 있어 드리프트가 생길 수 있다:
//   - delete_descendants_background (subtree 배경 삭제)
//   - delete_lookup_et (만료 스윕)
//   - 프로세스 중단, 직접 DB 조작
// 트리거가 있으면 위 삭제도 그 문장 안에서 트리거가 내린다. 남는 원인은 트리거가 서기 전에 쌓인 어긋남과
// 트리거를 지운 채 손댄 DB 다 — 기동 때 한 바퀴가 앞의 것을 맞춘다. 그때는 절대값 대신 차이만 더한다(아래 분기).
//
// 한 번에 limit 건씩만 본다. 컨테이너가 많아도 한 패스가 길어지지 않게 하려는 것이다.
// 하위 질의는 cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다.
//
// ── 운영 규모를 견디도록 설계했다 ──────────────────────────────────────
// 배포 환경: 컨테이너 30,279개, CIN 1억 4558만 행, 그중 593만 건짜리 컨테이너 존재.
//
// 1. 커서로 진행한다. 예전 구현은 ORDER BY 없이 `limit N` 만 걸어서 늘 같은
//    N개만 봤다 — 나머지 컨테이너는 영원히 검사되지 않았다.
// 2. 조인을 쓰지 않는다. 이 판단 당시 운영 스키마는 ri 가 utf8mb3_bin, pi 가
//    utf8mb3_general_ci 라 부모↔자식 조인이 인덱스를 못 썼다
//    (실측: LEFT JOIN 형태는 컨테이너 50개에 20초 상한 초과). 2026-09-06 의
//    018 로 둘 다 bin 이 되어 조인도 인덱스를 타지만, 리터럴 비교가 더 단순하고
//    빠르므로 그대로 둔다.
//    리터럴 비교는 정상적으로 인덱스를 탄다 (type: ref, Using index).
// 3. 시간 예산을 둔다. 한 번 호출이 무한정 길어지지 않게 하고 남은 몫은
//    커서로 넘긴다.
// 4. 컨테이너 하나에도 상한을 건다. 예산 검사만으로는 부족했다 — 검사는
//    컨테이너 *사이*에서만 하므로, 집계 하나가 예산보다 오래 걸리면 그
//    컨테이너가 스윕 전체를 삼킨다. 게다가 예전 판은 집계가 실패하면
//    로그만 찍고 조용히 다음으로 넘어가서, 호출자는 무슨 일이 있었는지
//    알 수 없었다.
//
//    배포 서버 실측 (2026-08-28): 가장 큰 컨테이너
//    /Mobius/KETI_MUV/.../SBUS/disarm (cni 5,930,795) 의 집계는
//    커버링 인덱스를 쓰고도(type: ref, Using index, rows 11,372,914)
//    20초 상한에 걸려 강제 종료됐다.
//
//    그래서 (a) 집계마다 aggTimeoutMs 를 걸고 남은 예산으로 더 조이며,
//    (b) maxCni 를 넘는 컨테이너는 아예 집계하지 않고 미루고,
//    (c) 실패·유예를 보고에 담아 관리자 UI 가 따로 처리할 수 있게 한다.
//    미룬 컨테이너는 어차피 매 스윕 상한에 걸릴 뿐이라, 빼는 편이
//    나머지 3만 개를 실제로 검사하게 한다.
//
//    aggTimeoutMs 는 **서버 측** 상한이다(db.statementTimeoutHint).
//    드라이버 타임아웃으로 걸면 안 된다 — 걸리는 순간 커넥션이 죽어서
//    남은 컨테이너가 전부 PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR 로 연쇄
//    실패한다(로컬 MySQL 실측). 서버 힌트는 그 문장만 중단한다.
//    SQLite 에는 해당 힌트가 없어 상한이 안 걸린다 — 임베디드 규모라
//    문제가 안 된다. maxCni 는 양쪽 백엔드에서 똑같이 동작한다.
//
// opts: { limit, cursor, budgetMs, aggTimeoutMs, maxCni }
// 콜백: (err, { checked, fixed, failed, failedRis, deferred, deferredRis,
//               nextCursor, done })
//   done=false 면 nextCursor 로 다시 부르면 이어서 돈다.
exports.reconcile_cnt_counters = function (connection, opts, callback) {
    // 예전 시그니처 (connection, limit, callback) 도 받아 준다.
    if (typeof opts === 'number') { opts = { limit: opts }; }
    opts = opts || {};

    var limit = opts.limit || 200;
    var cursor = opts.cursor || '';
    var budgetMs = (opts.budgetMs === undefined) ? 30000 : opts.budgetMs;
    // 컨테이너 하나의 집계에 허용할 시간. 0 이면 상한을 걸지 않는다.
    var aggTimeoutMs = (opts.aggTimeoutMs === undefined) ? 5000 : opts.aggTimeoutMs;
    // 저장된 cni 가 이보다 크면 집계하지 않고 미룬다. 0 이면 전부 집계한다.
    var maxCni = (opts.maxCni === undefined) ? 1000000 : opts.maxCni;

    var rec_id = 'reconcile_cnt_counters - ' + require('shortid').generate();
    console.time(rec_id);
    var started = Date.now();

    var batch = facade.k('cnt')
        .select('ri', 'cni', 'cbs')
        .where('ri', '>', cursor)
        .orderBy('ri', 'asc')
        .limit(limit);

    facade.run(batch, connection, function (err, rows) {
        if (err) {
            console.timeEnd(rec_id);
            callback(err, rows);
            return;
        }

        // 어댑터가 배열 아닌 것을 주면 `0 >= undefined` 가 false 라 루프가
        // 그대로 통과하고 rows[0].ri 에서 던진다. 그 예외는 콜백보다 앞이라
        // 호출부의 어떤 try 로도 못 잡는다. 계약을 여기서 명시적으로 만든다.
        rows = Array.isArray(rows) ? rows : [];
        var idx = 0;
        var fixed = 0;
        var failed = [];      // 집계가 실패한 컨테이너 (타임아웃 등)
        var deferred = [];    // maxCni 를 넘어 집계를 건너뛴 컨테이너
        var busy = [];        // 트리거 모드에서 생성이 두 문장 사이에 있어 미룬 컨테이너 (다음 바퀴가 본다)
        var lastRi = cursor;

        // finish 는 **콜백을 부르지 않는다.** 결과만 여기 놓고, 부르는 것은
        // 트램펄린 밖에서 한다 (아래 pump 참고). 호출자가 던진 예외를
        // 이 루프의 잘못으로 기록하면 안 되기 때문이다.
        var result = null;

        function finish(outOfBudget) {
            // console.timeEnd 는 여기서 부르지 않는다 — 트램펄린의 단일
            // 출구에서만 부른다. 양쪽에서 부르면 thrown 갈래에서 라벨이
            // 이미 소비돼 Node 가 "No such label" 경고를 낸다.
            if (fixed > 0 || failed.length > 0 || deferred.length > 0 || busy.length > 0) {
                console.log('[reconcile_cnt_counters] ' + idx + '건 확인, ' + fixed + '건 교정' +
                            (failed.length ? ', ' + failed.length + '건 실패' : '') +
                            (deferred.length ? ', ' + deferred.length + '건 유예(대형)' : '') +
                            (busy.length ? ', ' + busy.length + '건 생성 중이라 미룸' : ''));
            }
            result = {
                checked: idx,
                fixed: fixed,
                failed: failed.length,
                failedRis: failed,
                deferred: deferred.length,
                deferredRis: deferred,
                busy: busy.length,
                busyRis: busy,
                nextCursor: lastRi,
                // 배치를 다 채웠거나 예산이 끊겼으면 아직 남았다.
                done: !outOfBudget && rows.length < limit
            };
        }

        // 예산이 한 건을 볼 만큼 남지 않았으면 시작하지 않는다. 남은 예산이
        // 몇 ms 뿐인데 집계를 걸면 그 컨테이너가 '실패' 로 기록되는데,
        // 실제로는 느린 게 아니라 그냥 시간이 없었을 뿐이다 — 관리자 UI 에
        // 가짜 후보를 올리게 된다.
        var MIN_SLICE_MS = 200;
        // budgetMs: 0 은 "예산 없음" 이 아니라 "시간이 없다" 는 뜻이다
        // (첫 컨테이너를 보기 전에 멈춘다). null 을 줘야 예산을 안 건다.
        var hasBudget = (budgetMs !== null && budgetMs !== undefined);

        // ── 트램펄린 ────────────────────────────────────────────────────
        //
        // **콜백이 동기로 돌아오면 이 루프는 재귀가 된다.**
        //
        // mysql2 는 커넥션이 죽으면 addCommand 를 _addCommandClosedState 로
        // 갈아끼우는데(base/connection.js:960-968 의 close, :219-229 의
        // _handleFatalError), 그것이 cmd.onResult(err) 를 process.nextTick 없이
        // **그 자리에서** 부른다(:207-217). 그러면 execute -> facade.run ->
        // 여기까지 전부 한 스택 위에서 돌아오고, next() 가 다음 행으로 가면서
        // 행마다 열 몇 프레임씩 쌓인다.
        //
        // 실측(2026-09-04, 죽은 커넥션을 흉내낸 동기 실패 어댑터):
        //
        //     행 1,000  콜백 도착
        //     행 1,500  RangeError: Maximum call stack size exceeded
        //     행 2,000  RangeError — **콜백이 아예 안 온다**
        //
        // periodic_jobs.js 는 limit 2000 을 준다. 즉 이 경로는 오늘 열려 있다. 그리고
        // 그 RangeError 는 드라이버 프레임에서 터져 나오므로 호출부의 어떤
        // try 로도 못 잡는다 — 주기 작업 프로세스가 죽고, 새로 떠서 같은 자리에서 또 죽는다.
        //
        // 트램펄린은 동기로 돌아온 호출을 깃발로만 받아 **스택을 상수로**
        // 유지한다. 정상(비동기) 경로에는 tick 이 하나도 늘지 않는다.
        //
        // ── 대신 무엇을 치르는가 ────────────────────────────────────────
        //
        // 스택 깊이 상한이 **이벤트 루프 블로킹 시간**으로 바뀐다. 죽은
        // 커넥션에서는 남은 행을 한 tick 안에 다 돈다. 실측(TCP 리스너로
        // accept 지연을 함께 측정):
        //
        //     행  2,000   블로킹 28.5ms   신규 접속 응답 31.1ms
        //     행 20,000   블로킹  145ms   신규 접속 응답  146ms
        //
        // 표의 신규 접속 응답은 이 코드가 마스터(accept 루프)에서 돌 때 잰 것이다. 지금은 주기 작업
        // 프로세스에서 돌아 접속 수락과 상관없다 — 막히는 것은 그 프로세스의 다음 틱뿐이다.
        //
        // 한도를 크게 올릴 일이 생기면 이 숫자를 다시 재고, N행마다
        // setImmediate 로 양보하는 항복점을 넣을 것.
        var pumping = false;
        var again = false;

        function next() {
            if (pumping) { again = true; return; }   // 동기 재진입 — 깃발만 세운다
            pumping = true;
            var thrown = null;
            do {
                again = false;
                try { step(); }
                catch (e) { thrown = e; break; }
            } while (again && result === null);
            pumping = false;

            // **콜백은 루프 밖에서 부른다.** 안에서 부르면 호출자가 던진
            // 예외를 이 루프의 잘못(LOOP_THREW)으로 기록하게 된다.
            if (thrown) {
                console.timeEnd(rec_id);
                // 던져서 콜백을 잃는 대신 에러로 돌려준다. 호출부는 래치를
                // 놓을 기회를 얻는다 — 이것이 "조용한 영구 정지" 와
                // "한 주기 실패" 를 가른다.
                //
                // **이 그물이 덮는 것은 step() 안에서 던진 것뿐이다.**
                // 드라이버 콜백이 비동기로 온 뒤 그 본문에서 던지면 여기
                // 밖이다 — 그 경우는 원래도 콜백을 잃었고 지금도 잃는다.
                // 동기로 돌아온 경로(죽은 커넥션)가 이 수정의 대상이다.
                return callback(true, { code: 'LOOP_THREW', message: thrown.message,
                                        stack: thrown.stack });
            }
            if (result !== null) {
                console.timeEnd(rec_id);
                var r = result;
                result = null;
                return callback(null, r);
            }
        }

        function step() {
            if (idx >= rows.length) { return finish(false); }
            if (hasBudget && (Date.now() - started) >= Math.max(0, budgetMs - MIN_SLICE_MS)) {
                return finish(true);
            }

            var row = rows[idx++];
            lastRi = row.ri;

            // 너무 큰 컨테이너는 집계 자체가 예산을 넘긴다. 건너뛰고 보고에 남긴다.
            // 게이트는 저장된 cni 로 하는데, 그 값이야말로 지금 의심하는 값이다.
            // 저장값이 실제보다 작게 어긋나 있으면 여기를 통과해 집계를 시도하고
            // 그때는 aggTimeoutMs 가 받아 낸다 — 두 겹으로 막힌다.
            if (maxCni && (parseInt(row.cni, 10) || 0) > maxCni) {
                deferred.push(row.ri);
                // 이 갈래는 비동기 호출이 없어 그대로 재귀하면 스택이 쌓인다
                // (limit 이 2000 이다). 이벤트 루프를 놓아 트래픽도 막지 않는다.
                return setImmediate(next);
            }

            // 집계 상한은 남은 예산보다 클 수 없다. 안 그러면 마지막 컨테이너
            // 하나가 예산을 넘겨 버린다.
            var capMs = 0;
            if (aggTimeoutMs) {
                var left = hasBudget ? (budgetMs - (Date.now() - started)) : 0;
                capMs = (left > 0 && left < aggTimeoutMs) ? left : aggTimeoutMs;
            }

            // 카운터 트리거(026)가 있으면 절대값을 쓰지 않는다. 저장값과 실측을 한 문장(같은 스냅숏)으로 읽어
            // 차이만 상대로 더한다 — 잰 뒤 고치기 전에 들어오고 나간 cin 은 트리거가 이미 셌으므로 덮으면 안 된다.
            // lookup 과 cin 의 개수가 다르면 생성이 두 문장 사이에 있는 것이라 다음 바퀴로 미룬다(busy).
            if (global.cnt_counter_trigger) {
                _this.measure_cnt_counters(connection, row.ri, capMs, function (merr, mrows) {
                    if (merr) {
                        failed.push(row.ri);
                        console.error('[reconcile_cnt_counters] 집계 실패 ri=' + row.ri + ': ' +
                                      ((mrows && (mrows.driverCode || mrows.code)) || mrows));
                        return next();
                    }
                    var m = _this.counter_drift(mrows);
                    if (!m) { return next(); }   // 그 사이 컨테이너가 지워졌다
                    if (m.busy) { busy.push(row.ri); return next(); }
                    if (m.d_cni === 0 && m.d_cbs === 0) { return next(); }

                    console.log('[reconcile_cnt_counters] drift ri=' + row.ri +
                                ' cni ' + m.cni + '->' + m.nc + ' cbs ' + m.cbs + '->' + m.sc);
                    _this.adjust_cnt_counters(connection, row.ri, m.d_cni, m.d_cbs, function (uerr, ures) {
                        if (uerr) {
                            console.error('[reconcile_cnt_counters] 교정 실패 ri=' + row.ri + ': ' +
                                          ((ures && (ures.driverCode || ures.code)) || ures));
                        }
                        else {
                            fixed++;
                        }
                        next();
                    });
                });
                return;
            }

            // 리터럴 pi 로 집계한다 — cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다.
            var agg = facade.k('cin')
                .count('* as n')
                .sum('cs as s')
                .where({ pi: row.ri });

            // 상한(capMs, 위에서 남은 예산으로 조였다)은 **서버 측** 힌트로 건다. 드라이버 타임아웃(run 의
            // opts.timeoutMs)을 쓰면 안 된다 — 한 번 걸리는 순간 커넥션이
            // 죽어서 남은 컨테이너가 전부 PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR
            // 로 연쇄 실패한다. 로컬 MySQL 실측으로 확인했다: 첫 건이
            // PROTOCOL_SEQUENCE_TIMEOUT 으로 죽자 뒤의 4건이 그대로 무너졌다.
            // 서버 힌트는 그 문장만 중단하고 커넥션을 살려 둔다.
            if (capMs) {
                // `var h = hint(capMs); if (h) { agg = agg.hintComment(h); }` 였다.
                // null 검사가 곧 "이 백엔드에 상한 힌트가 있는가" 를 코어가 아는 것이다.
                agg = facade.withStatementTimeout(agg, capMs);
            }

            facade.run(agg, connection, function (aerr, ares) {
                if (aerr) {
                    failed.push(row.ri);
                    console.error('[reconcile_cnt_counters] 집계 실패 ri=' + row.ri + ': ' +
                                  ((ares && (ares.driverCode || ares.code)) || ares));
                    return next();
                }

                var a = (ares && ares[0]) || {};
                var real_cni = parseInt(a.n || 0, 10);
                var real_cbs = parseInt(a.s || 0, 10);

                if (parseInt(row.cni, 10) === real_cni &&
                    parseInt(row.cbs, 10) === real_cbs) {
                    return next();
                }

                console.log('[reconcile_cnt_counters] drift ri=' + row.ri +
                            ' cni ' + row.cni + '->' + real_cni +
                            ' cbs ' + row.cbs + '->' + real_cbs);

                _this.update_cnt_cni(connection,
                    { ri: row.ri, cni: real_cni, cbs: real_cbs },
                    function (uerr, ures) {
                        if (uerr) {
                            console.error('[reconcile_cnt_counters] 교정 실패 ri=' + row.ri + ': ' +
                                          ((ures && (ures.driverCode || ures.code)) || ures));
                        }
                        else {
                            fixed++;
                        }
                        next();
                    });
            });
        }

        next();
    });
};

// CIN 하나가 생겼을 때 부모 컨테이너의 카운터를 올린다.
//
// ── 왜 인라인인가 (예전에는 debounce 배치였다) ──────────────────────────
//
// cnt_man 이라는 모듈이 pi 별로 델타를 메모리에 모아 1초 debounce 로 flush 했다.
// 쓰기 증폭을 줄이려는 것이었는데, 배포 실측이 그 전제를 무너뜨렸다:
//
//     전체 요청량   308,425/일 = 3.6건/초   (모든 메서드·모든 타입 합계)
//     컨테이너 수   30,284개
//
// CIN 생성은 그 부분집합이므로 카운터 행 하나가 받는 쓰기는 초당 1건에도
// 한참 못 미친다. **묶을 것이 없다.** 대신 debounce 는 대가를 치르고 있었다:
//
//   - 델타가 순수 인메모리이고 종료 훅이 없어, 재시작하면 최대 11초분이
//     사라졌다. 배포 드리프트(컨테이너 30,278개 중 1,659개 = 5.5%)의 원인 중
//     하나가 이것이다.
//   - flush 마다 풀에서 커넥션을 따로 빌렸다.
//   - debounce 창의 첫 CIN 시점 사본으로 한도를 판정해, 그 사이 클라이언트가
//     mni 를 낮춰도 옛 값을 봤다.
//
// 그래서 요청 커넥션에서 그 자리에서 올린다. 문장 두 개, 둘 다 PK 인덱스다.
//
// ── 왜 두 문장인가 ─────────────────────────────────────────────────────
//
// 예전 MySQL 코드는 `update cnt, lookup set ...` 다중 테이블 UPDATE 였다.
// 그것은 크로스 조인이라 **두 행이 다 있을 때만** 갱신된다 — cnt 행 없는
// lookup 고아에서 st 만 오르는 것을 막는 성질이다.
//
// 같은 의미를 백엔드 중립으로 쓰는 방법이 바로 아래 update_parent_st 에 있다:
// whereExists 가드. 그것을 그대로 쓴다. 다중 테이블 UPDATE 는 MySQL 전용이고,
// 그 하나 때문에 이 파일에 usesqlite 분기가 남아 있었다.
// 한도를 넘긴 컨테이너를 찾는다. 보존 정책 스윕의 첫 단계다.
//
// ── 왜 스윕인가 (예전에는 CIN 삽입마다 판정했다) ────────────────────────
//
// 예전에는 CIN 이 들어올 때마다 그 컨테이너의 한도를 그 자리에서 판정하고,
// 넘었으면 그 요청을 처리하던 워커가 삭제까지 했다. 워커가 25개이므로
// **같은 컨테이너를 여러 워커가 동시에 정리**할 수 있었고, 그래서
// delete_oldest 는 트랜잭션 + SELECT ... FOR UPDATE NOWAIT 로 서로를
// 막아야 했다. 그 잠금이 다시 락 컨보이를 만들어 ER_LOCK_WAIT_TIMEOUT 이
// 390건 났고(2026-08-25 실측), NOWAIT 으로 바꾼 것이 그 대응이었다.
//
// **그리고 잠금이 없는 백엔드는 그 알고리즘을 쓸 수 없어서 SQLite 는 아예
// 다른 갈래를 갖고 있었다.** 코어에 usesqlite 분기가 남은 마지막 이유다.
//
// 정리하는 주체를 하나로 만들면 그 사슬이 뿌리에서 끊긴다. 워커 경쟁이
// 없으니 행 잠금이 필요 없고, 잠금이 없으니 백엔드를 가를 이유가 없다.
//
// 넘은 컨테이너를 찾는 질의는 함수 인덱스(027)로 넘은 것만 읽는다 — 아래 select_over_limit.
// 보존 정책 스윕 한 바퀴. 한도를 넘긴 컨테이너를 찾아 숨은 자식(한도 밖)을 지운다.
//
// **주기 작업 프로세스에서만 돈다** (mobius/periodic_jobs.js). 한도 밖 cin 은 생성이 지우지 않고 읽을 때 숨긴다(mobius/cin_window.js) — 실제로
// 지우는 것은 여기다. 워커도 한도를 높이는 PUT · 보이는 cin 의 DELETE 앞에서 같은 정리를 부르지만, 지우는 것이 경계
// 이하뿐이라 겹쳐도 보이는 행을 지우지 않는다.
//
// 한 컨테이너에 쓰는 시간은 PURGE_BUDGET_MS 다(opts.budgetMs 로 바꾼다). 넘기면 그 컨테이너는 다음 바퀴가 이어서 한다.
// 한 바퀴 몇 건이라는 상한은 없다 — 숨은 행은 이미 보이지 않으므로 늦게 지워져도 응답이 틀리지 않는다.
var PURGE_BUDGET_MS = 2000;
exports.purge_sweep = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit || 100;
    var budgetMs = (typeof o.budgetMs === 'number') ? o.budgetMs : PURGE_BUDGET_MS;
    var report = { scanned: 0, purged: 0, deleted: 0, failed: 0 };

    // 컨테이너 하나를 끝낼 때마다 부른다. 감시가 "한 바퀴가 얼마나 걸렸나"
    // 가 아니라 **"마지막 진전이 언제였나"** 를 재게 하려는 것이다.
    // purge 는 예산이 없어 한 바퀴 길이에 상한이 없다 — 한 바퀴로 재면
    // 정상 백로그 스윕이 그대로 오탐이 된다.
    // **훅이 정산을 막지 못하게 한다.** 아래 두 호출 자리 중 하나
    // (delete_oldest 콜백 안)는 트램펄린의 try 도, app.js 의 try 도 닿지
    // 않는다 — step() 은 이미 반환했고 next() 의 try 도 빠져나온 뒤다.
    // 거기서 던지면 콜백이 0회가 되어 이 수정이 막으려던 영구 래치가
    // 그대로 재현된다. app.js 의 release_quietly 와 같은 규약이다.
    var raw_progress = (typeof o.onProgress === 'function') ? o.onProgress : null;
    var onProgress = raw_progress && function (ri) {
        try { raw_progress(ri); }
        catch (e) { console.error('[purge_sweep] onProgress 실패: ' + e.message); }
    };

    _this.select_over_limit(connection, limit, function (err, rows) {
        if (err) { return callback(err, rows); }
        // reconcile 과 같은 이유로 계약을 명시적으로 만든다. 배열이 아니면
        // rows.length 가 undefined 가 되어 루프를 통과하고 rows[0] 에서 던진다.
        rows = Array.isArray(rows) ? rows : [];
        report.scanned = rows.length;
        if (!rows.length) { return callback(null, report); }

        var i = 0;
        var result = null;

        // ── 트램펄린 ────────────────────────────────────────────────────
        //
        // reconcile_cnt_counters 와 같은 처방이고 같은 이유다. 죽은 커넥션은
        // 콜백을 동기로 돌려주므로(mysql2 의 _addCommandClosedState) 이 루프가
        // 재귀가 된다.
        //
        // **purge 가 지금까지 살아 있던 유일한 근거는 app.js 가 주는
        // limit 100 이었다.** 실측(2026-09-04, 동기 실패 어댑터):
        //
        //     행   100  콜백 도착      <- app.js 가 주는 값
        //     행   500  콜백 도착
        //     행 1,000  **콜백 없음**  (RangeError)
        //
        // 여유가 5~10배뿐인데 그 사실이 어디에도 안 적혀 있었다. 한도를
        // 올리는 커밋 하나면 reconcile 과 같은 영구 정지가 된다. 트램펄린은
        // 그 의존을 없앤다 — limit 이 얼마든 스택이 상수다.
        var pumping = false;
        var again = false;

        function next() {
            if (pumping) { again = true; return; }
            pumping = true;
            var thrown = null;
            do {
                again = false;
                try { step(); }
                catch (e) { thrown = e; break; }
            } while (again && result === null);
            pumping = false;

            // 콜백은 루프 밖에서. 호출자가 던진 것을 루프 잘못으로 적지 않는다.
            if (thrown) {
                return callback(true, { code: 'LOOP_THREW', message: thrown.message,
                                        stack: thrown.stack });
            }
            if (result !== null) {
                var rep = result;
                result = null;
                return callback(null, rep);
            }
        }

        function step() {
            if (i >= rows.length) { result = report; return; }
            var r = rows[i];
            i++;

            // SQLite 스키마는 이 다섯이 TEXT 라 문자열로 온다. 숫자로 바꿔야
            // 비교가 맞는다 ('9' > '10' 이 참이 되는 문제).
            var cni = parseInt(r.cni || 0, 10);
            var cbs = parseInt(r.cbs || 0, 10);

            // **한도에는 `|| 0` 을 쓰지 않는다.** mni 가 NULL 일 때 0 이 되면
            // 그것은 "한도 0" 즉 **자식을 전부 지우라**는 뜻이 된다. 모르는 값을
            // 가장 파괴적인 값으로 번역하는 셈이다. NaN 으로 두면 delete_oldest 가
            // "한도를 모른다" 로 보고 한 건도 지우지 않는다.
            var mni = parseInt(r.mni, 10);
            var mbs = parseInt(r.mbs, 10);
            if (!isFinite(mni) || !isFinite(mbs)) {
                report.failed++;
                console.error('[purge_sweep] 한도가 비어 있다 — 건너뛴다 ri=' + r.ri +
                              ' mni=' + r.mni + ' mbs=' + r.mbs);
                if (onProgress) { onProgress(r.ri); }
                return next();
            }

            console.log('[purge_sweep] ri=' + r.ri + ' cni=' + cni + '/' + mni +
                        ' cbs=' + cbs + '/' + mbs);

            // mni/mbs 를 함께 넘긴다. delete_oldest 는 이 둘로 **실측을 판정**해서
            // 한도 안이면 한 건도 지우지 않는다. 위 cni/cbs 는 저장값이라
            // 실제보다 클 수 있고(트리거 026 이 없으면 delete_lookup_et 등이 감산하지 않는다),
            // 그것만 믿으면 멀쩡한 컨테이너를 비운다.
            delete_oldest(connection, { ri: r.ri, ty: r.ty, mni: mni, mbs: mbs },
                budgetMs, onProgress && function () { onProgress(r.ri); }, function (e, deleted) {
                if (e) {
                    report.failed++;
                    console.error('[purge_sweep] 실패 ri=' + r.ri + ' : ' +
                                  ((deleted && deleted.message) || deleted));
                } else if (deleted) {
                    report.purged++;
                    report.deleted += deleted;
                }
                if (onProgress) { onProgress(r.ri); }
                next();
            });
        }

        next();
    });
};

// 한도를 넘겼으면 1, 아니면 0 — idx_cnt_over_limit 의 식이다(migrations/027 · 스키마 파일 두 곳).
// **식이 인덱스와 같아야 탄다.** 다르게 쓰면 결과는 같지만 cnt 를 전수로 읽는다 — 배포 실측 10초마다 40,506행 ·
// 36ms 로 전체 DB 시간의 20.4% 였다(2026-12-18). test/sweep-index · test/mysql/sweep-index 가 지킨다.
function over_limit_expr() {
    var num = function (col) { return facade.numericExpr(col); };
    return '(case when ' + num('cnt.cni') + ' > ' + num('cnt.mni') +
           ' or ' + num('cnt.cbs') + ' > ' + num('cnt.mbs') + ' then 1 else 0 end)';
}

// 한도를 넘긴 컨테이너 목록. 인덱스(idx_cnt_over_limit)로 넘은 것만 읽는다. 027 을 아직 적용하지 않은 DB 는 같은
// 질의가 cnt 를 전수로 읽는다.
//
// ty 는 cnt 에 없다 — lookup 에만 있다. delete_oldest 가 자식 타입을 ty+1 로
// 구하므로 조인해서 가져온다. (cnt.ri 는 lookup.ri 를 참조하는 PK 라 1:1 이다.)
//
// 비교는 numericExpr 로 감싼다. MySQL 은 cni/mni 가 bigint 라 그냥 되지만
// SQLite 스키마는 전부 TEXT 라서 `cni > mni` 가 사전순이 된다 —
// '9' > '10' 이 참이 되어 한도 안인 컨테이너를 정리 대상으로 잡는다.
exports.select_over_limit = function (connection, limit, callback) {
    var n = parseInt(limit, 10);
    if (!(n > 0)) { n = 100; }

    facade.run(facade.k('cnt')
        .join('lookup', 'lookup.ri', 'cnt.ri')
        .select('cnt.ri as ri', 'lookup.ty as ty',
                'cnt.cni as cni', 'cnt.cbs as cbs',
                'cnt.mni as mni', 'cnt.mbs as mbs')
        .whereRaw(over_limit_expr() + ' = 1')
        .limit(n), connection, callback);
};

// CIN 생성 뒤 부모 cnt 의 cni/cbs 를 올리고 lookup 의 st 를 올린다 — 두 문장.
//
// 삭제 쪽(update_parent_by_delete)은 같은 두 문장을 transaction 으로 감싸는데
// 이쪽만 감싸지 않았다(남은 일 §4.3). 첫 문장이 성공하고 둘째가 실패하면
// cni 는 올라갔는데 st 는 안 올라간 채 남았다. 같은 모양으로 맞춘다 — MySQL 은
// 실제 BEGIN/COMMIT, SQLite 는 능력이 없어 본문만 돈다(기존과 같다).
//
// 카운터 트리거(026)가 있으면 cni · cbs 는 lookup 에 cin 행이 들어간 그 문장이 이미 올렸다 — 여기서는 st 만 올린다
// (한 문장이라 트랜잭션이 필요 없다). 또 올리면 두 번 센다(test/cnt-counter-trigger).
// cin 삽입 트리거(028, MySQL)가 있으면 이 함수를 부르지 않는다 — st 까지 그 트리거가 올린다(resource.js 의 cin 생성).
exports.update_parent_counters = function (connection, pi, cs, callback) {
    var n = (typeof cs === 'number' && isFinite(cs)) ? cs : 0;

    if (global.cnt_counter_trigger) {
        facade.run(facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: pi })
            .whereExists(facade.k('cnt').select('*').whereRaw('cnt.ri = ?', [pi])),
            connection, function (err, results) {
            if (err) {
                console.error('[update_parent_counters] 부모 st 갱신 실패 pi=' + pi +
                              ' : ' + ((results && results.message) || results));
            }
            callback(err, results);
        });
        return;
    }

    // **부모 lookup 행을 먼저 잠근다** — 컨테이너 삭제(lookup 행 → FK 로 cnt 행)와 같은 순서여야 교착이 없다
    // (migrations/029 머리말의 규칙). cin 생성은 이 함수를 자기 트랜잭션 안에서 부른다(resource.js) — 그때 이
    // 트랜잭션은 본문만 돈다(파사드의 중첩).
    facade.transaction(connection, function (conn, finish) {
        // 자식이 생겼으니 부모 stateTag 를 올린다. cnt 행이 있을 때만 —
        // 아래 UPDATE 와 같은 조건이어야 둘이 갈라지지 않는다.
        facade.run(facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: pi })
            .whereExists(facade.k('cnt').select('*').whereRaw('cnt.ri = ?', [pi])),
            conn, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('cnt').update({
                cni: facade.raw('cni + 1'),
                cbs: facade.raw('cbs + ?', [n])
            }).where({ ri: pi }), conn, function (err2, r2) {
                finish(err2, r2);
            });
        });
    }, function (err, results) {
        if (err) {
            console.error('[update_parent_counters] 부모 갱신 실패 pi=' + pi +
                          ' : ' + ((results && results.message) || results));
        }
        callback(err, results);
    });
};

// ── 한도 밖 cin 의 숨김과 정리 (mobius/cin_window.js) ─────────────────────────
//
// 워커(조회 · 한도를 높이는 PUT · 보이는 cin 의 DELETE)와 주기 작업(스윕)이 같이 부른다. 그래서 잠그지 않고, 카운터는
// 상대값으로만 고친다(test/counter-increment). 읽는 질의는 모두 (pi, ty, ct) 인덱스의 범위다 — 인덱스가 PK ri 까지
// 담고 있어 (ct, ri) 순서가 인덱스 순서 그대로다(test/mysql/cin-window 가 EXPLAIN 으로 본다).

// 한 컨테이너의 cin 을 한쪽 끝부터 n 건 — dir 'asc' 는 오래된 쪽, 'desc' 는 새 쪽. after 를 주면 그 다음부터(열쇠 쪽수 넘기기).
// cs 는 lookup 의 사본(011 · 012)이다 — cin 본문을 읽지 않는다.
exports.select_cin_side = function (connection, pi, dir, after, n, callback) {
    var d = (dir === 'desc') ? 'desc' : 'asc';
    facade.run(keyset(facade.k('lookup')
        .select('ri', 'ct', 'cs')
        .where({ pi: pi, ty: '4' }), d, after)
        .orderBy([{ column: 'ct', order: d }, { column: 'ri', order: d }])
        .limit(n), connection, callback);
};

// 경계 w 이하의 cin 을 오래된 것부터 n 건(ri, cs) — 카운터 트리거가 없을 때 cin_window.purge 가 지울 행이다.
exports.select_cin_upto = function (connection, pi, w, n, callback) {
    facade.run(upto(facade.k('lookup')
        .select('ri', 'cs')
        .where({ pi: pi, ty: '4' }), w)
        .orderBy([{ column: 'ct', order: 'asc' }, { column: 'ri', order: 'asc' }])
        .limit(n), connection, callback);
};

// 경계 w 이하의 cin 을 오래된 것부터 n 건 **한 문장으로** 지운다 — 카운터 트리거(026)가 있을 때 cin_window.purge 가 쓴다.
// 카운터는 지운 문장 안에서 트리거가 내린다. 문장 모양이 백엔드마다 달라(MySQL 은 DELETE ... ORDER BY ... LIMIT 에
// INDEX 힌트, SQLite 는 그 문법이 없어 하위 질의) 어댑터가 정한다. 콜백의 둘째 값은 지운 건수다.
exports.delete_cin_upto = function (connection, pi, w, n, callback) {
    facade.run(facade.deleteCinUpTo(pi, w.ct, w.ri, n), connection, function (err, res) {
        callback(err, err ? res : ((res && res.affectedRows) || 0));
    });
};

// 경계를 **한 문장으로** 다시 본다 — 카운터 · 한도와 경계 이하의 개수(n_le) · 바이트(s_le)를 같은 스냅숏에서.
// 여러 문장에 걸쳐 센 경계가 그 사이 다른 정리 주체가 지운 행만큼 밀렸는지 cin_window.purge 가 이것으로 가린다.
exports.select_cin_upto_stats = function (connection, pi, w, callback) {
    var le = function () { return upto(facade.k('lookup').where({ pi: pi, ty: '4' }), w); };
    facade.run(facade.k('cnt')
        .select('cni', 'cbs', 'mni', 'mbs')
        .select(le().count('*').as('n_le'))
        .select(le().sum('cs').as('s_le'))
        .where({ ri: pi }), connection, callback);
};

// 컨테이너 여럿의 카운터와 한도 — discovery 결과에 cin 만 있고 부모 컨테이너가 없을 때(cin_window.filter_found).
// cnt PK 로 500개씩 읽는다.
exports.select_cnt_counters_in = function (connection, ris, callback) {
    var list = (ris || []).slice();
    var out = [];
    (function next() {
        if (list.length === 0) { return callback(null, out); }
        var chunk = list.splice(0, 500);
        facade.run(facade.k('cnt').select('ri', 'cni', 'cbs', 'mni', 'mbs').whereIn('ri', chunk), connection,
            function (err, rows) {
                if (err) { return callback(err, rows); }
                out = out.concat(rows || []);
                next();
            });
    })();
};

// cin 한 건을 지운다 — lookup 을 지우면 cin 본문은 FK(ON DELETE CASCADE)가 지운다.
// 콜백의 둘째 값은 **실제로 지운 건수**다. 다른 정리 주체가 같은 행을 먼저 지웠으면 0 이고,
// 그러면 호출부가 그 행을 감산하지 않는다 — 잠그지 않고도 카운터가 어긋나지 않는 근거다.
exports.delete_cin_one = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri, ty: '4' }).del(), connection, function (err, res) {
        callback(err, err ? res : ((res && res.affectedRows) || 0));
    });
};

// 저장된 cni · cbs 와 실측을 **한 문장으로** 읽는다 — 같은 스냅숏이다.
//   nc  cin 행 수 · sc  cin 의 cs 합 — cin_ri_idx(pi, ri, cs) 커버링 인덱스를 한 번만 훑는다
//   nl  lookup 의 cin 행 수 — 트리거가 세는 것과 같은 것. with_lookup 일 때만 읽는다
// lookup 은 (pi, ty, ct) 인덱스를 강제한다. 두면 배포의 옵티마이저가 PRIMARY 를 골라 행 전체가 든 페이지를 읽는다.
// 배포 실측(2026-12-20, 35만~52만 건 컨테이너 넷): lookup 없이 104~150ms, lookup 까지 209~296ms(캐시가 비었을 때
// 1.0~1.5초). cin 을 개수와 합으로 두 번 훑고 lookup 을 PRIMARY 로 읽던 문장은 326~623ms 였고, 캐시가 비면 5초 상한에 걸렸다.
exports.read_cnt_counters = function (connection, ri, with_lookup, capMs, callback) {
    var qb = facade.k('cnt')
        .crossJoin(facade.k('cin').count('* as nc').sum('cs as sc').where({ pi: ri }).as('m'))
        .select('cnt.cni', 'cnt.cbs', 'm.nc', 'm.sc')
        .where('cnt.ri', ri);
    if (with_lookup) {
        qb = qb.select(facade.k(facade.raw('lookup' + facade.indexHint('idx_lookup_pi_ty_ct')))
            .count('*').where({ pi: ri, ty: '4' }).as('nl'));
    }
    if (capMs) { qb = facade.withStatementTimeout(qb, capMs); }
    facade.run(qb, connection, callback);
};

// 저장값과 실측을 잰다 — 카운터 트리거(026)가 있을 때 정합과 스윕이 쓴다. 결과는 counter_drift 로 읽는다.
//
// 먼저 lookup 없이 잰다. 저장값과 맞으면 고칠 것이 없으니 거기서 끝이다 — 정합이 보는 컨테이너는 거의 모두 이 길이다.
// 어긋났을 때만 lookup 까지 **새 문장 하나로** 다시 재고, 판단은 그 문장의 값으로만 한다(앞 문장의 값과 섞지 않는다).
// 트리거는 cin 행이 들어오고 나가는 문장 안에서 돌므로 한 스냅숏에서 cni 는 행과 함께 움직인다. 그래서 차이(nc - cni)는
// 그 사이의 생성·삭제가 아니라 진짜 어긋남이다 — 단 nl 과 nc 가 같을 때만.
//   - 026 만 있으면 삽입 트리거가 lookup 에 있고 cin 생성은 lookup 과 cin 을 따로 커밋한다. 그 사이에 찍힌 스냅숏은 nl 이
//     nc 보다 크고 cni 는 nl 을 따른다(그때는 고치지 않는다).
//   - 028 이 있으면(MySQL) 넣을 때는 cin 삽입 트리거가, 뺄 때는 lookup 삭제 트리거가 센다. 생성은 두 insert 를 한
//     트랜잭션으로 커밋하므로 둘 사이를 보는 스냅숏이 없다. nl 과 nc 가 다르면 cin 없는 lookup 행이 있는 것이다
//     — 그것은 고치지 않는다(지금까지와 같다).
//
// capMs 는 서버 측 상한이고 두 문장을 **합친** 시간이다(0 이면 없음). 다 썼으면 뒤 문장에 1ms 를 건다 —
// 0 을 넘기면 상한이 없다는 뜻이 된다.
exports.measure_cnt_counters = function (connection, ri, capMs, callback) {
    var started = Date.now();
    _this.read_cnt_counters(connection, ri, false, capMs, function (err, rows) {
        if (err) { return callback(err, rows); }
        var m = _this.counter_drift(rows);
        if (!m || (m.d_cni === 0 && m.d_cbs === 0)) { return callback(null, rows); }
        var left = capMs ? Math.max(1, capMs - (Date.now() - started)) : 0;
        _this.read_cnt_counters(connection, ri, true, left, callback);
    });
};

// 위의 한 행을 수로 — { cni, cbs, nl, nc, sc, busy, d_cni, d_cbs }. 행이 없으면 null.
// nl 은 lookup 까지 읽은 문장에만 있다. 없으면 null 이고 busy 는 false 다 — 저장값과 실측이 맞을 때다.
exports.counter_drift = function (rows) {
    var r = Array.isArray(rows) ? rows[0] : null;
    if (!r) { return null; }
    var n = function (v) { var x = parseInt(v, 10); return isFinite(x) ? x : 0; };
    var m = { cni: n(r.cni), cbs: n(r.cbs), nl: (r.nl === undefined) ? null : n(r.nl), nc: n(r.nc), sc: n(r.sc) };
    m.busy = (m.nl !== null && m.nl !== m.nc);
    m.d_cni = m.nc - m.cni;
    m.d_cbs = m.sc - m.cbs;
    return m;
};

// cni · cbs 에 차이만 더한다 — 상대값이라 그 사이 다른 요청(또는 트리거)이 바꾼 몫을 덮지 않는다. 0 밑으로 가지 않는다
// (MySQL 의 두 컬럼은 bigint unsigned 라 음수가 되는 순간 문장이 실패한다). SQLite 는 TEXT 라 수로 비교한다(numericExpr).
exports.adjust_cnt_counters = function (connection, ri, d_cni, d_cbs, callback) {
    function rel(col, d) {
        var c = facade.numericExpr(col);
        if (d > 0) { return facade.raw(c + ' + ?', [d]); }
        return facade.raw('case when ' + c + ' > ? then ' + c + ' - ? else 0 end', [-d, -d]);
    }
    var set = {};
    if (d_cni) { set.cni = rel('cni', d_cni); }
    if (d_cbs) { set.cbs = rel('cbs', d_cbs); }
    if (!set.cni && !set.cbs) { return callback(null, { affectedRows: 0 }); }
    facade.run(facade.k('cnt').update(set).where({ ri: ri }), connection, callback);
};

// 지운 만큼 cni·cbs 를 내린다. 상대값이라 동시에 착지한 다른 워커의 증감을 덮지 않는다.
// 0 밑으로 내려가지 않게 막는다 — MySQL 의 cbs 는 bigint unsigned 라 음수가 되는 순간 문장이 실패한다.
// SQLite 는 두 컬럼이 TEXT 라 수로 비교한다(numericExpr).
exports.decrement_cnt_counters = function (connection, pi, n, cs, callback) {
    var cni = facade.numericExpr('cni');
    var cbs = facade.numericExpr('cbs');
    facade.run(facade.k('cnt').update({
        cni: facade.raw('case when ' + cni + ' > ? then ' + cni + ' - ? else 0 end', [n, n]),
        cbs: facade.raw('case when ' + cbs + ' > ? then ' + cbs + ' - ? else 0 end', [cs, cs])
    }).where({ ri: pi }), connection, callback);
};

// 이전에는 MySQL 전용 다중 테이블 UPDATE(`update cnt, lookup set ...`)를
// db.getResult 로 보냈다. db_action.getResult 는 usesqlite 와 무관하게 항상
// MySQL 풀로 가므로, SQLite 모드에서는 MySQL 의 0개 행에 적용되고 에러 없이
// 성공 처리됐다 — st 증가가 조용히 유실됐다.
//
// tableName 은 SET 절이 아니라 조건절에만 쓰였다. "해당 ri 가 그 타입
// 테이블에 존재할 때만 올린다"는 의미이므로, EXISTS 서브쿼리로 그대로 옮긴다.
exports.update_parent_st = function (connection, obj, callback) {
    var tableName = responder.typeRsrc[parseInt(obj.ty, 10)];

    var qb = facade.k('lookup')
        .update({ st: facade.raw('st + 1') })
        .where({ ri: obj.ri })
        .whereExists(facade.k(tableName).select('*').whereRaw('??.?? = ?', [tableName, 'ri', obj.ri]));

    facade.run(qb, connection, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

// 이전에는 MySQL 전용 다중 테이블 UPDATE 를 db.getResult 로 보냈다.
// SQLite 모드에서는 MySQL 의 0개 행에 적용돼 cni/cbs 감소가 조용히 유실됐다
// (실측: cin 은 지워지는데 cnt.cni 는 그대로).
//
// 한 문장을 두 문장으로 쪼개면 원자성을 잃으므로 transaction 으로 감싼다.
// MySQL 은 실제 BEGIN/COMMIT 이 돌고, SQLite 는 능력이 없어 본문만 돈다
// (기존 SQLite 경로도 이미 비원자적이었으므로 회귀는 아니다).
//
// console.time 라벨이 'update_parent_by_insert' 였던 것은 복사 실수다.
//
// 카운터 트리거(026)가 있으면 cni · cbs 는 lookup 행을 지운 그 문장이 이미 내렸다 — 여기서는 st 만 올린다.
exports.update_parent_by_delete = function (connection, obj, cs, callback) {
    var tableName = responder.typeRsrc[parseInt(obj.ty, 10)];

    if (global.cnt_counter_trigger) {
        facade.run(facade.k('lookup').update({ st: facade.raw('st + 1') }).where({ ri: obj.ri }), connection, callback);
        return;
    }

    // 부모 lookup 행을 먼저 잠근다 — update_parent_counters 와 같은 까닭(컨테이너 삭제와 같은 순서).
    facade.transaction(connection, function (conn, finish) {
        var q1 = facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: obj.ri });

        facade.run(q1, conn, function (err1, r1) {
            if (err1) { return finish(err1, r1); }

            var q2 = facade.k(tableName)
                .update({
                    cni: facade.raw('cni - 1'),
                    cbs: facade.raw('cbs - ?', [cs])
                })
                .where({ ri: obj.ri });

            facade.run(q2, conn, function (err2, r2) {
                finish(err2, r2);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

exports.delete_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri }).del(), connection, callback);
};

// delete_ri_lookup_in 은 여기 있었다. 호출부가 하나도 없었고,
// `DELETE ... LIMIT` 은 MySQL 전용이라 SQLite 에서는 애초에 못 쓰는 문장이었다.

function delete_lookup_action(connection, pi_list, req_count, callback) {
    if (pi_list.length <= req_count) {
        callback('200');
        return;
    }

    var pi = pi_list[req_count];

    // 파사드가 결과를 {affectedRows} 로 정규화하므로 예전의
    // (changes || affectedRows) 백엔드별 분기가 필요 없다.
    facade.run(facade.k('lookup').where({ pi: pi }).del(), connection,
        function (err, deleted_Obj) {
            if (err) {
                // 예전에는 아무것도 남기지 않고 '500-1' 만 돌려줬다. 위로
                // 올라가도 호출부가 코드를 안 보기 때문에(아래 delete_lookup 과
                // resource.js 의 delete_descendants_background), subtree 삭제가
                // 중간에 멈춰도 흔적이 하나도 없었다.
                //
                // 그래서 "고아가 왜 생기나" 를 물으면 답할 근거가 없었다.
                // 데드락인지, 60초 쿼리 타임아웃인지, 커넥션이 끊긴 것인지
                // 구분할 수 없다. 드라이버 코드를 남긴다.
                console.error('[delete_lookup_action] ' + pi + ' 삭제 실패: ' +
                              ((deleted_Obj && (deleted_Obj.driverCode || deleted_Obj.code)) || '?') +
                              ' / ' + ((deleted_Obj && deleted_Obj.message) || ''));
                callback('500-1');
                return;
            }
            console.log('deleted ' + deleted_Obj.affectedRows + ' resource(s) of ' + pi);
            delete_lookup_action(connection, pi_list, ++req_count, callback);
        });
}

exports.delete_lookup = function (connection, pi_list, pi_index, found_Obj, found_Cnt, callback) {
    var cur_pi = [];
    var batch_start = pi_index;      // 실패 시 어느 구간이었는지 알려면 필요하다

    for (var idx = 0; idx < 32; idx++) {
        if (pi_index < pi_list.length) {
            cur_pi.push(pi_list[pi_index++]);
        }
        else {
            break;
        }
    }

    delete_lookup_action(connection, cur_pi, 0, function (code) {
        if (code === '200') {
            if (pi_index >= pi_list.length) {
                callback(code);
            }
            else {
                _this.delete_lookup(connection, pi_list, pi_index, found_Obj, found_Cnt, function (err, found_Obj) {
                    callback(err, found_Obj);
                });
            }
        }
        else {
            // 한 배치(32개)에서 실패하면 남은 것을 건드리지 않고 멈춘다.
            // 어디까지 가고 멈췄는지를 남긴다 — 이게 없으면 subtree 가
            // 반만 지워진 채로 끝나도 아무도 모른다.
            //
            // 배치의 *시작* 인덱스를 적는다. pi_index 는 이미 배치 끝까지
            // 전진해 있어서 그대로 쓰면 진행도를 과장한다. 실패는 이 배치
            // 안 어딘가에서 났고, 그 앞(batch_start 개)까지는 지워졌다.
            console.error('[delete_lookup] ' + batch_start + '/' + pi_list.length +
                          ' 까지 지우고 다음 배치에서 멈췄다 (code=' + code +
                          '). 나머지는 고아로 남는다.');
            callback(code);
        }
    });
};

// et 가 지난 리소스를 조회한다. 읽기만 한다 — 관리자 UI 가 목록을 보여 주고
// 무엇을 지울지, 무엇의 et 를 늘릴지 고르게 하는 용도다.
//
// AE(2)·CNT(3)·CSEBase(5) 는 제외한다. 이들을 자동으로 지우면 그 아래 데이터가
// 통째로 사라진다. (제외 정책을 바꿀지는 별도 판단 사항이다.)
exports.select_expired_resources = function (connection, et, limit, callback) {
    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et')
        .where('et', '<', et)
        .whereNotIn('ty', [2, 3, 5])
        .orderBy('et', 'asc')
        .limit(limit);

    facade.run(qb, connection, callback);
};

// 관리자 콘솔용 만료 조회. select_expired_resources 와 두 가지가 다르다.
//
//  1. **타입을 제외하지 않는다.** 삭제 경로가 AE(2)·CNT(3)·CSEBase(5)를 빼는 것은
//     자동 삭제의 안전장치이지, 관리자가 그것들을 *보면* 안 된다는 뜻이 아니다.
//     오히려 자동 정리에서 빠지기 때문에 계속 쌓이는 쪽이 이들이다 — 관리자가
//     실제 규모를 보려면 반드시 보여야 한다.
//  2. 키셋 커서를 받는다. 배포의 lookup 은 5,740만 행이고 et 가 지난 행이
//     표본의 81% 라, 화면이 오프셋 페이징을 쓰면 뒤로 갈수록 느려진다.
//
// 커서는 (et, ri) 쌍이다. et 만으로는 같은 et 를 가진 행이 잘려 유실된다.
//
// @param opts.limit   한 페이지 크기
// @param opts.types   볼 ty 목록. 비우면 전부
// @param opts.afterEt / opts.afterRi  직전 페이지의 마지막 행 (없으면 처음부터)
// **이 질의에는 쓸 인덱스가 없다. 시간 상한을 반드시 건다.**
//
// MySQL lookup 에 et 인덱스가 없다(mobius/db/mobiusdb.sql 의 KEY 목록 참고).
// 바로 아래 형제 count_expired_by_type 은 order by 가 없고 상한이 있어서
// 조건을 만족하는 행을 cap 만큼 찾으면 멈춘다 — 배포는 et 가 지난 행이
// 표본의 81% 라 거의 즉시 끝난다.
//
// **이쪽은 order by 때문에 그 이점을 못 쓴다.** LIMIT 51 을 정하려면 조건을
// 통과한 행을 전부 보고 정렬해야 한다. 배포 EXPLAIN:
//
//   select_expired_page       type ALL  rows 60,105,584  Using where; Using filesort
//   count_expired_by_type     type ALL  rows 60,105,584  Using where          <- limit 으로 조기 종료
//
// 키셋 커서(afterEt/afterRi)도 인덱스가 없으니 시크가 안 된다 — "더 보기"
// 를 누를 때마다 같은 스캔이 반복된다.
//
// 그래서 여기서 하는 것은 **폭주를 막는 것뿐이다.** 제대로 고치려면 둘 중
// 하나이고 둘 다 콘솔 작업의 결정이다:
//   (a) lookup(et) 인덱스를 마이그레이션으로 추가 — 커서 시크까지 산다
//   (b) order by 를 버리고 형제와 같은 규약(cap + capped 보고)으로 바꾼다
//
// 상한에 걸리면 파사드가 STATEMENT_TIMEOUT 으로 정규화해 돌려준다.
// 화면은 그것을 "지금은 못 센다" 로 말해야지, 빈 목록으로 보이면 안 된다.
var EXPIRED_PAGE_TIMEOUT_MS = 10000;

exports.select_expired_page = function (connection, et, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;

    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et', 'ct', 'lt')
        .where('et', '<', et)
        .orderBy('et', 'asc')
        .orderBy('ri', 'asc')
        .limit(limit + 1);          // +1 로 "다음 쪽이 있는가" 만 본다

    // 인덱스가 없어 최악이 6,000만 행 스캔 + filesort 다. 운영 DB 의 버퍼
    // 풀을 통째로 밀어내면 그 사이 CSE 의 discovery 가 30초 상한에 걸린다.
    qb = facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS);

    if (opts.types && opts.types.length) {
        qb = qb.whereIn('ty', opts.types);
    }
    if (opts.afterEt) {
        // (et, ri) 사전식 비교. knex 에 행 값 비교가 없어 풀어 쓴다.
        qb = qb.andWhere(function () {
            this.where('et', '>', opts.afterEt)
                .orWhere(function () {
                    this.where('et', opts.afterEt).andWhere('ri', '>', opts.afterRi || '');
                });
        });
    }

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        var last = rows.length ? rows[rows.length - 1] : null;
        callback(null, {
            rows: rows,
            more: more,
            nextEt: last ? last.et : null,
            nextRi: last ? last.ri : null
        });
    });
};

// 만료 리소스를 타입별로 센다. **상한을 두고 센다** — 배포의 MySQL lookup 에는
// et 인덱스가 없어(SQLite 에만 idx_lookup_et 이 있다) 끝까지 세면 5,740만 행
// 풀스캔이다. 화면은 "많다"만 알면 되므로 limit 에서 끊고 capped 로 알린다.
//
// count_orphan_lookup 의 { count, capped } 규약을 따른다.
exports.count_expired_by_type = function (connection, et, limit, callback) {
    if (typeof limit === 'function') { callback = limit; limit = 1000; }
    var cap = limit > 0 ? limit : 1000;

    var qb = facade.k('lookup')
        .select('ty')
        .where('et', '<', et)
        .limit(cap + 1);

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var capped = rows.length > cap;
        if (capped) { rows = rows.slice(0, cap); }

        var by_type = {};
        for (var i = 0; i < rows.length; i++) {
            var ty = String(rows[i].ty);
            by_type[ty] = (by_type[ty] || 0) + 1;
        }
        callback(null, { byType: by_type, count: rows.length, capped: capped });
    });
};

// 만료된 리소스를 지운다. **자동 실행하지 않는다** — app.js 에 주기 등록이 없다.
// 관리자가 select_expired_resources 로 확인한 뒤 호출하는 용도다.
//
// 예전 구현의 문제:
//   1. 만료된 ri 를 pi 자리에 넣어 "만료 리소스의 자식"을 지웠다. 정작 만료
//      리소스 자신은 남았다 (실측 확인). 선택되는 타입이 대부분 자식 없는
//      리프라 사실상 아무 것도 안 지우는 no-op 이었다.
//   2. LIMIT 이 없어 만료 행이 많으면 한 번에 전부 읽었다.
//   3. if (!err) 만 있고 else 가 없어, 조회 실패 시 콜백이 안 불렸다 —
//      호출부가 콜백 안에서 connection.release() 를 하므로 커넥션이 샜다.
//   4. 조회가 db.getResult(MySQL 고정)라 SQLite 모드에서는 MySQL 을 읽고
//      SQLite 를 지우는 스플릿브레인이었다.
//
// lookup 행을 지우면 하위 테이블(ae/cnt/cin ...)은 FK ON DELETE CASCADE 로
// 함께 지워지고, 남는 자손은 delete_orphan_lookup 이 걷는다.
exports.delete_lookup_et = function (connection, et, limit, callback) {
    var del_id = 'delete_lookup_et - ' + require('shortid').generate();
    console.time(del_id);

    _this.select_expired_resources(connection, et, limit, function (err, rows) {
        if (err) {
            console.timeEnd(del_id);
            callback(err, rows);
            return;
        }

        rows = rows || [];
        if (rows.length === 0) {
            console.timeEnd(del_id);
            callback(null, { deleted: 0, rows: [] });
            return;
        }

        var ri_list = rows.map(function (r) { return r.ri; });

        facade.run(facade.k('lookup').whereIn('ri', ri_list).del(), connection,
            function (derr, dres) {
                console.timeEnd(del_id);
                if (derr) {
                    callback(derr, dres);
                    return;
                }
                console.log('[delete_lookup_et] ' + rows.length + '건 삭제');
                callback(null, { deleted: rows.length, rows: rows });
            });
    });
};


// 부모(pi)가 lookup에 없는 고아 행 정리 (비동기 subtree 삭제 중 크래시 잔여물).
// ri 키셋으로 5000행씩 훑으며 각 배치의 부모 존재를 PK IN 조회로 확인하는
// 증분 스캔. 예전의 풀테이블 LEFT JOIN 안티조인은 수백만 행 테이블(ketigcs)
// 에서 60초 쿼리 타임아웃으로 매 부팅 실패했다 — 고아가 0건일 때(평상시)가
// 오히려 최악 케이스였다. 지금은 쿼리 하나하나가 인덱스 범위 조회라 짧고,
// 사이사이 이벤트 루프를 놓아 라이브 트래픽을 막지 않는다.
// 다단계 고아: 같은 패스에서 부모가 지워진 자식은 다음 패스가 잡는다.
// 패스는 삭제가 있었던 동안만 반복한다 (평상시 1패스로 끝).
// 실행자만 갈라져 있었다 (db_sqlite.getResult vs db.getResult). SQL 은 한 벌을
// 공유했으므로 파사드로 옮기면 분기가 사라진다.
//
// 겸사겸사 수동 이스케이프(esc)를 걷어냈다. `\` 와 `'` 만 다루는 불완전한
// 것이었고, ri/pi 는 클라이언트가 정한 rn 을 담으므로 2차 주입 통로였다.
// ── ACP 조회 (관리 콘솔용) ────────────────────────────────────────────
//
// 전부 읽기 전용이다. 무엇도 지우거나 고치지 않고 목록만 돌려준다 — 되돌릴
// 수 없는 조작은 관리자가 화면을 보고 정한다.
//
// **lookup.acpi 에는 인덱스가 없다.** JSON 문자열이라 SQL 로 역질의도 안 된다
// (`acpi like '%...%'` 는 선행 와일드카드라 인덱스를 못 탄다 — 배포 lookup 은
// 5,740만 행이므로 절대 쓰지 않는다). 그래서 역참조는 not_cin 술어로 CIN
// 3,400만 행을 빼고 남는 34,313 행만 키셋으로 훑으며 앱에서 대조한다.

var ACP_LIST_MAX = 500;
var ACP_SCAN_BATCH = 2000;
var ACP_SCAN_CAP = 200000;
var ACP_REFS_MAX = 1000;

// CIN 이 아닌 리소스 타입. responder.typeRsrc 가 이 CSE 가 다루는 타입의
// 단일 출처라 목록을 손으로 유지하지 않는다 — 새 타입이 생겨도 따라온다.
function non_cin_ty_list() {
    var out = [];
    var map = responder.typeRsrc || {};
    Object.keys(map).forEach(function (k) {
        var t = Number(k);
        if (isFinite(t) && t !== 4) { out.push(t); }
    });
    out.sort(function (a, b) { return a - b; });
    return out;
}

exports._non_cin_ty_list = non_cin_ty_list;

/**
 * ACP 리소스 목록. ty 등치라 idx_lookup_ty 를 탄다.
 *
 * @param opts { limit=100(상한 500), afterRi='' }
 * @returns callback(null, { rows:[{ri,pi,rn,ct,lt,et,acpi}], more, nextRi })
 */
exports.select_acp_list = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 100, 1), ACP_LIST_MAX);
    var after = o.afterRi || '';

    var qb = facade.k('lookup')
        .select('ri', 'pi', 'rn', 'ct', 'lt', 'et', 'acpi')
        .where('ty', 1)
        .where('ri', '>', after)
        .orderBy('ri', 'asc')
        .limit(limit + 1);          // 한 줄 더 읽어 more 를 판단한다

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        callback(null, {
            rows: rows,
            more: more,
            // **반환된 마지막 행**의 ri 다. 잘라낸 limit+1 번째를 쓰면 한 줄이 샌다.
            nextRi: rows.length ? rows[rows.length - 1].ri : null
        });
    });
};

/**
 * ACP 한 건의 상세 — lookup 행과 acp 본문을 함께 준다.
 *
 * @returns callback(null, {ri,rn,pi,ct,lt,et,pv,pvs,pv_parsed,pvs_parsed}) 또는 null
 */
exports.select_acp_detail = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('ri', 'pi', 'rn', 'ty', 'ct', 'lt', 'et', 'acpi').where({ ri: ri }),
        connection, function (err, lrows) {
            if (err) { return callback(err, lrows); }
            if (!lrows || lrows.length === 0) { return callback(null, null); }

            // ACP 가 아니면 그렇다고 말한다. 예전에는 ty 를 안 봐서, 컨테이너
            // 경로를 넣으면 acp 행이 없다는 이유로 body_missing:true 가 나갔다 —
            // 화면이 "본문이 없는 깨진 ACP" 로 그린다. 없는 문제를 만들어 낸다.
            if (String(lrows[0].ty) !== '1') {
                var notAcp = lrows[0];
                notAcp.is_acp = false;
                notAcp.pv = null;
                notAcp.pvs = null;
                notAcp.pv_parsed = null;
                notAcp.pvs_parsed = null;
                notAcp.body_missing = false;
                return callback(null, notAcp);
            }

            facade.run(facade.k('acp').select('ri', 'pv', 'pvs').where({ ri: ri }), connection,
                function (err2, arows) {
                    if (err2) { return callback(err2, arows); }
                    var a = (arows && arows[0]) ? arows[0] : { pv: null, pvs: null };
                    var out = lrows[0];
                    out.is_acp = true;
                    out.pv = a.pv;
                    out.pvs = a.pvs;
                    out.pv_parsed = safe_json(a.pv);
                    out.pvs_parsed = safe_json(a.pvs);
                    // acp 행이 없으면 lookup 에만 남은 반쪽이다. 평가에서는
                    // "참조한 ACP 를 못 찾음" 으로 취급돼 잠금이 조용히 풀린다.
                    out.body_missing = !arows || arows.length === 0;
                    callback(null, out);
                });
        });
};

function safe_json(s) {
    if (s === null || s === undefined) { return null; }
    if (typeof s === 'object') { return s; }
    try { return JSON.parse(s); }
    catch (e) { return null; }
}

// 전역을 이름으로 바로 읽으면 없을 때 ReferenceError 로 **동기 throw** 한다 —
// 콜백으로도 안 나오고 함수가 통째로 죽는다. 관리 콘솔은 app.js 를 require 하지
// 않으므로 usespid 가 실제로 없다(app.js 에서만 세운다). 값이 **틀린** 경우가
// 더 나쁘다: 절대 표기를 못 접어서 "참조 없음" 으로 잘못 보고하고, 그러면
// ACP 삭제 영향 분석이 조용히 빗나간다. 그래서 읽을 때마다 안전하게 본다.
function g(name) {
    return (typeof global[name] === 'string') ? global[name] : '';
}

// acpi 원소를 make_internal_ri 와 같은 규칙으로 접는다. 스캔 중에는 DB 를 더
// 부르지 않는다 — 3만 행에 한 건씩 질의하면 N+1 이 된다.
function fold_acpi_entry(v) {
    if (typeof v !== 'string') { return null; }
    var spid = g('usespid');
    var cseid = g('usecseid');
    var cb = g('usecsebase');

    if (cseid !== '') {
        if (spid !== '' && v.indexOf(spid + cseid + '/') === 0) {
            return v.replace(spid + cseid + '/', '/');
        }
        if (cb !== '' && v.indexOf(cseid + '/' + cb + '/') === 0) {
            return v.replace(cseid + '/', '/');
        }
    }
    if (cb !== '' && v.indexOf(cb) === 0) { return '/' + v; }
    return v;
}

/**
 * 표기를 접는 데 필요한 전역이 서 있는가.
 *
 * 없으면 절대·SP상대 표기를 못 접어 역참조가 조용히 어긋난다. 죽지는 않지만
 * 결과가 틀리므로, 부르는 쪽(관리 콘솔 등)이 확인할 수 있게 내보낸다.
 */
/**
 * 주어진 ri 들 중 **acpi 가 채워진 것만** 돌려준다.
 *
 * discovery 필터가 조상의 잠금을 확인할 때 쓴다. ri 가 PK 라 등치 IN 이고,
 * 대부분의 요청에서 빈 결과가 온다(배포에 acpi 가 채워진 리소스는 2개다).
 * 목록은 **행 수가 아니라 서로 다른 조상 수**라 페이지가 커도 잘 안 는다 —
 * CIN 2,000건이 한 컨테이너 아래면 조상은 하나다.
 */
exports.select_lookup_acpi_in = function (connection, ri_list, callback) {
    if (!ri_list || ri_list.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'acpi')
        .whereIn('ri', ri_list)
        .whereNot('acpi', '')
        .whereNot('acpi', '[]'),
        connection, callback);
};

// acpi 목록을 내부 ri 표기로 접는다. 실제 판정 경로(make_internal_ri)와 같은
// 규칙이되 전역에 의존하지 않는다 — 관리 콘솔은 app.js 를 require 하지 않는다.
exports.fold_acpi_list = function (list) {
    return (list || []).map(function (v) {
        var f = fold_acpi_entry(v);
        return f === null ? v : f;
    });
};

exports.acp_ri_context = function () {
    var missing = ['usecsebase', 'usecseid', 'usespid'].filter(function (n) { return g(n) === ''; });
    return { ok: missing.length === 0, missing: missing,
             usecsebase: g('usecsebase'), usecseid: g('usecseid'), usespid: g('usespid') };
};

// 이어보기 커서. 타입과 ri 를 **하나로 묶는다.**
//
// 예전에는 nextTy 와 nextRi 를 따로 돌려줬는데, 호출부가 ri 만 넘기면 타입이
// 0 으로 돌아가 **같은 자리를 무한히 다시 훑었다** — 결과가 틀린 것이 아니라
// 루프가 닫히지 않았다(콘솔에서 패스 201 에서 강제 중단으로 실측).
// 쪼갤 수 있는 커서를 주면 언젠가 쪼개진다. 그래서 안 쪼개지게 만든다.
function make_scan_cursor(ty, ri) {
    return String(ty) + '|' + String(ri);
}

function parse_scan_cursor(v) {
    if (typeof v !== 'string' || v === '') { return null; }
    var at = v.indexOf('|');
    if (at < 0) { return null; }
    var ty = Number(v.slice(0, at));
    if (!isFinite(ty)) { return null; }
    return { ty: ty, ri: v.slice(at + 1) };
}

exports._make_scan_cursor = make_scan_cursor;
exports._parse_scan_cursor = parse_scan_cursor;

/**
 * 어떤 리소스가 이 ACP 를 쓰는가 — 풀스캔 없이.
 *
 * ACP 를 지우면 그것을 참조하던 리소스는 "생성자만 통과" 로 조용히 풀린다.
 * 삭제 전 영향 분석을 할 수단이 지금까지 없었다.
 *
 * @param opts { acpRi=null(전부), tys=null, batch, scanCap, maxRefs, after }
 *        after 는 앞선 호출의 result.next 를 **그대로** 넘긴다. 쪼개지 말 것.
 * @returns callback(null, { refs, refsTruncated, byAcp, scanned, capped,
 *                           broken, unresolved, next })
 *          next 는 capped 일 때만 값이 있다. 없으면 다 훑은 것이다.
 */
exports.scan_acpi_refs = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};

    // 쪼갠 커서를 넘기면 조용히 처음부터 다시 훑는 대신 분명히 거부한다.
    if (o.afterRi !== undefined || o.afterTy !== undefined) {
        return callback(true, { code: 'BAD_CURSOR',
            message: 'afterRi / afterTy 는 더 쓰지 않는다. result.next 를 after 로 그대로 넘긴다' });
    }
    var cursor = null;
    if (o.after !== undefined && o.after !== null && o.after !== '') {
        cursor = parse_scan_cursor(o.after);
        if (cursor === null) {
            return callback(true, { code: 'BAD_CURSOR', message: '이어보기 커서를 읽을 수 없다: ' + o.after });
        }
    }

    var target = o.acpRi ? fold_acpi_entry(o.acpRi) : null;
    var batch = Math.min(Math.max(parseInt(o.batch, 10) || ACP_SCAN_BATCH, 1), 10000);
    var cap = parseInt(o.scanCap, 10) || ACP_SCAN_CAP;
    var maxRefs = parseInt(o.maxRefs, 10) || ACP_REFS_MAX;

    var refs = [];
    var byAcp = {};
    var unresolved = {};
    var scanned = 0;
    var broken = 0;
    var truncated = false;

    // **타입마다 등치로 훑는다.** not_cin 술어를 그냥 쓰면 인덱스를 하나도
    // 못 탄다 — idx_lookup_pi_notcin 은 선행 컬럼이 pi 라 not_cin 단독 조건에
    // 쓸 수 없고, PK 는 (pi, ri, ty) 라 ri 범위에도 못 쓴다. 배포에서 EXPLAIN 을
    // 재 봤다: `where not_cin = 1 and ri > ''` 는 ri_UNIQUE 범위 스캔으로
    // **3,097만 행** 추정이다. 사실상 전수 순회다.
    //
    // ty 등치는 idx_lookup_ty 를 탄다(ref, rows=1). CIN(ty=4)만 빼면 남는 것이
    // 34,313 행이므로, 타입 목록을 돌며 각각 키셋으로 훑는 편이 훨씬 싸다.
    // discovery 재귀 CTE 에서 배운 것과 같다 — MySQL 은 ty 등치만 인덱스를 탄다.
    var ty_list = (Array.isArray(o.tys) && o.tys.length > 0)
        ? o.tys.map(Number).filter(function (t) { return t !== 4; })
        : non_cin_ty_list();
    var ty_at = 0;

    function scan(after) {
        if (ty_at >= ty_list.length) { return done(null); }

        var qb = facade.k('lookup')
            .select('ri', 'ty', 'pi', 'rn', 'acpi')
            .where('ty', ty_list[ty_at])
            .where('ri', '>', after)
            .orderBy('ri', 'asc')
            .limit(batch);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (rows.length === 0) {
                // 이 타입은 끝났다. 다음 타입을 처음부터.
                ty_at++;
                return setImmediate(scan, '');
            }

            var next = rows[rows.length - 1].ri;
            for (var i = 0; i < rows.length; i++) {
                scanned++;
                var raw = rows[i].acpi;
                if (raw === null || raw === undefined || raw === '' || raw === '[]') { continue; }

                var list = safe_json(raw);
                if (!Array.isArray(list)) { broken++; continue; }

                var folded = [];
                var hit = (target === null);
                for (var j = 0; j < list.length; j++) {
                    var f = fold_acpi_entry(list[j]);
                    if (f === null) { broken++; continue; }
                    if (f.charAt(0) !== '/') { unresolved[f] = 1; }
                    folded.push(f);
                    if (target !== null && f === target) { hit = true; }
                }
                if (!hit || folded.length === 0) { continue; }

                for (var k = 0; k < folded.length; k++) {
                    byAcp[folded[k]] = (byAcp[folded[k]] || 0) + 1;
                }
                if (refs.length < maxRefs) {
                    refs.push({ ri: rows[i].ri, ty: rows[i].ty, rn: rows[i].rn, pi: rows[i].pi,
                                acpi: folded, raw: String(raw),
                                normalized: JSON.stringify(folded) === String(raw) });
                }
                else {
                    truncated = true;
                }
            }

            if (scanned >= cap) { return done(next, true); }
            setImmediate(scan, next);
        });
    }

    function done(next, capped) {
        callback(null, {
            refs: refs,
            refsTruncated: truncated,
            byAcp: byAcp,
            scanned: scanned,
            capped: !!capped,
            broken: broken,
            unresolved: Object.keys(unresolved),
            // 타입과 ri 를 하나로 묶어서 준다. 쪼갤 수 있게 두면 언젠가
            // 쪼개지고, 그러면 같은 자리를 무한히 다시 훑는다.
            next: (capped && ty_list[ty_at] !== undefined)
                ? make_scan_cursor(ty_list[ty_at], next) : null
        });
    }

    if (cursor === null) {
        scan('');
        return;
    }
    var at = ty_list.indexOf(cursor.ty);
    if (at < 0) {
        // 커서가 가리키는 타입이 목록에 없다(tys 를 바꿨거나 타입이 사라졌다).
        // 조용히 처음부터 다시 훑으면 호출부의 이어보기 루프가 안 닫힌다.
        return callback(true, { code: 'BAD_CURSOR',
            message: '커서의 타입 ' + cursor.ty + ' 가 이번 스캔 대상에 없다' });
    }
    ty_at = at;
    scan(cursor.ri);
};

/**
 * sri 표기로 적힌 acpi 원소를 내부 ri 로 푼다. scan_acpi_refs 의 unresolved 용.
 */
exports.resolve_acpi_entries = function (connection, entries, callback) {
    var list = (entries || []).filter(function (e) { return typeof e === 'string'; });
    if (list.length === 0) { return callback(null, { map: {} }); }

    facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', list), connection,
        function (err, rows) {
            if (err) { return callback(err, rows); }
            var bySri = {};
            (rows || []).forEach(function (r) { bySri[r.sri] = r.ri; });
            var map = {};
            list.forEach(function (e) { map[e] = bySri[e] || null; });
            callback(null, { map: map });
        });
};

/**
 * 그룹의 macp 참조. fanOutPoint 는 acpi 가 아니라 grp.macp 로 판정하므로,
 * ACP 삭제 전 참조 확인이 여기를 빠뜨리면 그룹 팬아웃이 조용히 잠긴다.
 * macp 는 mediumtext 라 acpi 의 7개 한계가 적용되지 않는다.
 */
exports.scan_macp_refs = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var target = (opts && opts.acpRi) ? fold_acpi_entry(opts.acpRi) : null;

    facade.run(facade.k('grp').select('ri', 'macp'), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        var refs = [];
        var byAcp = {};
        var broken = 0;

        (rows || []).forEach(function (r) {
            var list = safe_json(r.macp);
            if (!Array.isArray(list)) {
                if (r.macp !== null && r.macp !== undefined && r.macp !== '') { broken++; }
                return;
            }
            var folded = [];
            var hit = (target === null);
            list.forEach(function (v) {
                var f = fold_acpi_entry(v);
                if (f === null) { broken++; return; }
                folded.push(f);
                if (target !== null && f === target) { hit = true; }
            });
            if (!hit || folded.length === 0) { return; }
            folded.forEach(function (f) { byAcp[f] = (byAcp[f] || 0) + 1; });
            refs.push({ ri: r.ri, macp: folded });
        });

        callback(null, { refs: refs, byAcp: byAcp, broken: broken });
    });
};

// ── ACP 변경 이력 ─────────────────────────────────────────────────────
//
// acp 테이블에는 cr 컬럼이 없어 ACP 를 누가 만들었는지 어디에도 남지 않고,
// acpi 를 바꾸면 옛 값이 사라진다. 삭제와 달리 "목록을 다시 조회하면 드러난다"
// 가 성립하지 않아 되돌릴 근거가 없다.
//
// 쓰기는 best-effort 다. 이력 저장이 실패해도 본 요청을 실패시키지 않는다 —
// 감사 때문에 운영이 멈추면 감사부터 꺼진다.

var AUDIT_LIST_MAX = 200;

/**
 * @param entry { op, ri, ty, origin, cr, before, after }
 *        op 는 'acpi_set' | 'acp_create' | 'acp_update' | 'acp_delete'
 */
exports.insert_acp_audit = function (connection, entry, callback) {
    var cb = callback || function () {};
    if (global.acp_audit === 'off') { return cb(null); }

    var e = entry || {};
    var row;
    try {
        row = {
            ts: moment().utc().format('YYYYMMDDTHHmmss'),
            op: String(e.op || ''),
            ri: String(e.ri || ''),
            ty: parseInt(e.ty, 10) || 0,
            origin: e.origin === undefined ? null : String(e.origin),
            cr: e.cr === undefined || e.cr === null ? null : String(e.cr),
            before_val: e.before === undefined ? null : JSON.stringify(e.before),
            after_val: e.after === undefined ? null : JSON.stringify(e.after)
        };
    }
    catch (ex) {
        console.error('[acp_audit] 항목을 만들 수 없다: ' + (ex.message || ex));
        return cb(null);
    }

    facade.run(facade.k('acp_audit').insert(row), connection, function (err, res) {
        if (err) {
            // 마이그레이션 007 전이면 테이블이 없다. 그래도 요청은 정상 처리한다.
            console.error('[acp_audit] 이력을 남기지 못했다 (' + row.op + ' ' + row.ri + '): ' +
                ((res && res.message) || ''));
        }
        cb(null);
    });
};

/**
 * @param opts { ri=null, op=null, limit=50(상한 200), afterId=null }
 * @returns callback(null, { rows, more, nextId })
 */
exports.select_acp_audit = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 50, 1), AUDIT_LIST_MAX);

    var qb = facade.k('acp_audit')
        .select('id', 'ts', 'op', 'ri', 'ty', 'origin', 'cr', 'before_val', 'after_val')
        .orderBy('id', 'desc')
        .limit(limit + 1);
    if (o.ri) { qb = qb.where({ ri: o.ri }); }
    if (o.op) { qb = qb.where({ op: o.op }); }
    // 최신순이므로 커서는 "이 id 보다 작은 것" 이다.
    if (o.afterId) { qb = qb.where('id', '<', o.afterId); }

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        rows.forEach(function (r) {
            r.before = safe_json(r.before_val);
            r.after = safe_json(r.after_val);
            if (r.before === null && r.before_val !== null) { r.before = r.before_val; }
            if (r.after === null && r.after_val !== null) { r.after = r.after_val; }
        });
        callback(null, {
            rows: rows,
            more: more,
            nextId: rows.length ? rows[rows.length - 1].id : null
        });
    });
};

/**
 * 오래된 이력을 지운다. **자동으로 돌지 않는다** — 관리자가 부른다.
 * @param opts { beforeTs, limit=1000 }
 */
exports.prune_acp_audit = function (connection, opts, callback) {
    var o = opts || {};
    if (!o.beforeTs) {
        return callback(true, { message: 'beforeTs 가 필요하다 — 전체 삭제를 실수로 부르지 않게 한다' });
    }
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 1000, 1), 100000);
    facade.run(facade.k('acp_audit').where('ts', '<', o.beforeTs).limit(limit).del(),
        connection, function (err, res) {
            if (err) { return callback(err, res); }
            callback(null, { deleted: (res && res.affectedRows) || 0 });
        });
};

/**
 * 고아 행이 몇 개인지 센다. 아무것도 바꾸지 않는다.
 *
 * delete_orphan_lookup 은 lookup 전체를 훑고 여러 패스를 돌아 비싸다. 지우기
 * 전에 "정말 지울 것이 있는가" 를 먼저 볼 수 있어야 관리자가 판단할 수 있다.
 * 만료 스윕의 select_expired_resources 와 같은 역할이다.
 *
 * 세는 것도 전수 스캔이라 공짜는 아니다. 다만 삭제와 달리 한 패스로 끝나고
 * 아무것도 바꾸지 않는다.
 *
 * @param {number} limit  이 수를 넘으면 세기를 멈추고 그 값을 돌려준다.
 *                        "많다" 는 것만 알면 되는데 끝까지 세느라 오래 걸릴
 *                        이유가 없다. 0 이나 미지정이면 끝까지 센다.
 * @returns callback(err, { count, capped }) — capped 면 실제로는 더 많다
 */
exports.count_orphan_lookup = function (connection, limit, callback) {
    if (typeof limit === 'function') { callback = limit; limit = 0; }
    var BATCH = 5000;
    var total = 0;

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // CSEBase 는 pi 가 빈 문자열이라 제외
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) { return callback(null, { count: total, capped: false }); }

            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }

            facade.run(facade.k('lookup').select('ri').whereIn('ri', Object.keys(pi_set)), connection,
                function (err2, prows) {
                    if (err2) { return callback(err2, prows); }
                    var exists = {};
                    prows = prows || [];
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }
                    for (var k = 0; k < rows.length; k++) {
                        if (!exists[rows[k].pi]) { total++; }
                    }
                    if (limit > 0 && total >= limit) {
                        return callback(null, { count: total, capped: true });
                    }
                    setImmediate(scan, next_ri);
                });
        });
    }

    scan('');
};

/**
 * 고아 행을 **목록으로** 돌려준다. 아무것도 바꾸지 않는다.
 *
 * count_orphan_lookup 은 "몇 개인가" 만 답한다. 관리자가 지울지 말지 판단하려면
 * 무엇이 고아인지 봐야 한다 — 어제 삭제하다 만 서브트리의 잔해인지, 오래전부터
 * 쌓인 것인지, 특정 AE 아래에 몰려 있는지는 목록을 봐야 알 수 있다.
 *
 * 조인을 쓰지 않는다. 이 판단 당시 배포 스키마는 lookup.pi 가 utf8mb3_general_ci,
 * lookup.ri 가 utf8mb3_bin 이라 부모↔자식 조인이 인덱스를 못 탔다(실측: LEFT JOIN
 * 형태는 5,740만 행 풀스캔). 018(2026-09-06) 뒤 둘 다 bin 이지만 키셋 전진이 더
 * 단순하므로 그대로 둔다. count_orphan_lookup 과 같이 ri 키셋으로 전진하며 배치마다
 * 부모 존재를 리터럴 whereIn 으로 확인한다.
 *
 * @param opts.limit    돌려줄 최대 행 수
 * @param opts.afterRi  직전 페이지의 마지막 ri (없으면 처음부터)
 * @param opts.scanCap  훑을 최대 행 수. 고아가 드물면 목록 한 쪽을 채우려고
 *                      테이블 끝까지 갈 수 있어 상한을 둔다. 도달하면
 *                      scanCapped=true 로 알린다.
 * @returns callback(err, { rows, more, nextRi, scanned, scanCapped })
 */
exports.select_orphan_page = function (connection, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;
    var scan_cap = opts.scanCap > 0 ? opts.scanCap : 200000;
    var BATCH = 5000;

    var found = [];
    var scanned = 0;
    var last_seen = opts.afterRi || '';

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'ty', 'rn', 'ct', 'lt', 'et')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // CSEBase 는 pi 가 빈 문자열이라 제외
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) {
                return callback(null, {
                    rows: found, more: false, nextRi: null,
                    scanned: scanned, scanCapped: false
                });
            }

            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }

            facade.run(facade.k('lookup').select('ri').whereIn('ri', Object.keys(pi_set)), connection,
                function (err2, prows) {
                    if (err2) { return callback(err2, prows); }
                    var exists = {};
                    prows = prows || [];
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }

                    for (var k = 0; k < rows.length; k++) {
                        scanned++;
                        last_seen = rows[k].ri;
                        if (exists[rows[k].pi]) { continue; }
                        found.push(rows[k]);
                        if (found.length > limit) {
                            // limit+1 번째를 찾았다 = 다음 쪽이 있다. 이 행은
                            // 돌려주지 않고 버린다.
                            found.pop();
                            // **커서는 버린 행이 아니라 마지막으로 돌려주는 행이다.**
                            // last_seen 은 방금 버린 행의 ri 라, 그걸 커서로 주면
                            // 다음 쪽이 ri > 버린행 에서 시작해 그 행을 영영 건너뛴다.
                            // 실측: 고아 7건을 limit=2 로 이어보면 5건만 나오고
                            // 페이지 경계의 2건이 사라졌다.
                            return callback(null, {
                                rows: found, more: true,
                                nextRi: found[found.length - 1].ri,
                                scanned: scanned, scanCapped: false
                            });
                        }
                    }

                    if (scanned >= scan_cap) {
                        return callback(null, {
                            rows: found, more: found.length >= limit, nextRi: last_seen,
                            scanned: scanned, scanCapped: true
                        });
                    }
                    setImmediate(scan, next_ri);
                });
        });
    }

    scan(last_seen);
};

// **자동 실행하지 않는다** — app.js 에 주기 등록이 없다.
// 관리자가 count_orphan_lookup 으로 확인한 뒤 호출하는 용도다.
// 비용은 app.js 의 "고아 행 정리는 자동으로 돌리지 않는다" 주석 참고.
exports.delete_orphan_lookup = function (connection, callback) {
    var BATCH = 5000;
    var grand_total = 0;

    function run_pass(pass_deleted, last_ri, pass_done) {
        // CSEBase 는 pi 가 빈 문자열이다 — 고아가 아니므로 뺀다.
        var scan = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(scan, connection, function (err, rows) {
            if (err) {
                console.error('[delete_orphan_lookup] scan error:', rows);
                callback(rows);
                return;
            }
            rows = rows || [];
            if (!rows.length) {
                pass_done(pass_deleted);
                return;
            }
            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }
            var pi_list = Object.keys(pi_set);

            facade.run(facade.k('lookup').select('ri').whereIn('ri', pi_list), connection,
                function (err2, prows) {
                    if (err2) {
                        console.error('[delete_orphan_lookup] parent check error:', prows);
                        callback(prows);
                        return;
                    }
                    prows = prows || [];
                    var exists = {};
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }
                    var orphans = rows.filter(function (r) { return !exists[r.pi]; })
                        .map(function (r) { return r.ri; });
                    if (!orphans.length) {
                        setImmediate(run_pass, pass_deleted, next_ri, pass_done);
                        return;
                    }
                    facade.run(facade.k('lookup').whereIn('ri', orphans).del(), connection,
                        function (err3, dres) {
                            if (err3) {
                                console.error('[delete_orphan_lookup] delete error:', dres);
                                callback(dres);
                                return;
                            }
                            // 파사드가 두 백엔드 모두 affectedRows 로 맞춰 준다
                            // (예전에는 SQLite 의 changes 를 따로 봐야 했다).
                            var n = (dres && dres.affectedRows) || 0;
                            grand_total += n;
                            console.log('[delete_orphan_lookup] deleted ' + n + ' orphan row(s)');
                            setImmediate(run_pass, pass_deleted + n, next_ri, pass_done);
                        });
                });
        });
    }

    (function next_pass() {
        run_pass(0, '', function (deleted_in_pass) {
            if (deleted_in_pass > 0) {
                next_pass();
            }
            else {
                if (grand_total > 0) console.log('[delete_orphan_lookup] done, total ' + grand_total + ' row(s)');
                callback(null);
            }
        });
    })();
};


// req(ty=17) 관련 질의는 전부 걷어냈다 — insert_req / update_req / delete_req.
//
// req 는 논블로킹 요청의 임시 기록이었는데, 논블로킹을 지원하지 않게 되면서
// 만드는 경로가 사라졌다. 기존 배포에 남은 행과 테이블은
// migrations/003-drop-req-table.js 가 한 번에 정리한다.

exports.select_sum_cbs = function (connection, callback) {
    // 집계 컬럼 이름(sum(cbs))이 응답에 그대로 나가므로 빌더 대신 raw 로 SQL 을 유지한다.
    facade.run(facade.raw('select sum(cbs) from cnt'), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

exports.select_sum_ae = function (connection, callback) {
    // 집계 컬럼 이름(count(*))이 응답에 그대로 나가므로 빌더 대신 raw 로 SQL 을 유지한다.
    facade.run(facade.raw('select count(*) from ae'), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

/* ─── 구독 엔드포인트 롤업 (관리 콘솔) ───────────────────────────────
 *
 * 구독을 nu 의 scheme://host[:port] 로 묶어 센다. 읽기만 한다.
 * 배포(2026-08-30 실측): 구독 3,463건, 고유 nu 202개, 상위 3개가 57%.
 * 목록을 그대로 보여 주면 못 읽으므로 묶음이 첫 화면이다.
 *
 * 전역 스캔이 아니다 — ri 키셋 배치로 전진하고 scanCap 에서 멈춘다.
 * 판정(broken/suspect)은 여기서 하지 않는다. audit_subscriptions 가 그 기준의
 * 단일 진실원이고, 호출자가 그 결과를 severityOf(ri) 로 넘긴다.
 */
var SUB_ROLLUP_BATCH = 500;

/** nu 하나 → 엔드포인트 문자열. URL 이 아니면(ID 형) '(ID 형)'. */
function sub_endpoint_of(nu) {
    try {
        var u = new URL(String(nu));
        return u.protocol + '//' + u.host;
    }
    catch (e) { return '(ID 형)'; }
}

exports.select_sub_endpoint_rollup = function (connection, opts, callback) {
    var o = opts || {};
    var cap = parseInt(o.scanCap, 10) || 20000;
    var limit = parseInt(o.limit, 10) || 100;
    var severityOf = (typeof o.severityOf === 'function') ? o.severityOf : function () { return null; };
    var groups = {};
    var scanned = 0;

    function finish(next, capped) {
        var list = Object.keys(groups).map(function (k) { return groups[k]; })
            .sort(function (a, b) { return b.total - a.total || (a.endpoint < b.endpoint ? -1 : 1); });
        callback(null, {
            endpoints: list.slice(0, limit),
            endpointsTruncated: list.length > limit,
            scanned: scanned,
            capped: !!capped,
            next: capped ? next : null
        });
    }

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'nu').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                rows.forEach(function (r) {
                    scanned++;
                    var sev = severityOf(r.ri);
                    (parse_json_array(r.nu) || []).forEach(function (nu) {
                        var ep = sub_endpoint_of(nu);
                        var g = groups[ep] || (groups[ep] = { endpoint: ep, total: 0, broken: 0, suspect: 0, sample: [] });
                        g.total++;
                        if (sev === 'broken') { g.broken++; }
                        else if (sev === 'suspect') { g.suspect++; }
                        if (g.sample.length < 5 && g.sample.indexOf(r.ri) < 0) { g.sample.push(r.ri); }
                    });
                });
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return finish(null, false); }
                if (scanned >= cap) { return finish(last, true); }
                step(last);
            });
    }
    step((o.after === undefined || o.after === null) ? '' : String(o.after));
};

/** 한 엔드포인트의 구독 표본. 같은 배치 스캔이고 상한 안에서 limit 까지 모은다. */
exports.select_subs_by_endpoint = function (connection, opts, callback) {
    var o = opts || {};
    var endpoint = String(o.endpoint || '');
    var limit = parseInt(o.limit, 10) || 200;
    var cap = parseInt(o.scanCap, 10) || 20000;
    var out = [];
    var scanned = 0;

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'pi', 'nu', 'enc', 'cr').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                var more = false;
                for (var i = 0; i < rows.length; i++) {
                    scanned++;
                    var nus = parse_json_array(rows[i].nu) || [];
                    var hit = nus.some(function (nu) { return sub_endpoint_of(nu) === endpoint; });
                    if (!hit) { continue; }
                    if (out.length >= limit) { more = true; break; }
                    out.push({ ri: rows[i].ri, pi: rows[i].pi, nu: nus, enc: rows[i].enc, cr: rows[i].cr });
                }
                if (more) { return callback(null, { rows: out, more: true, scanned: scanned, capped: false }); }
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return callback(null, { rows: out, more: false, scanned: scanned, capped: false }); }
                if (scanned >= cap) { return callback(null, { rows: out, more: true, scanned: scanned, capped: true }); }
                step(last);
            });
    }
    step('');
};

/* ─── lookup 에만 남은 CIN (인수인계 §6) ──────────────────────────────
 *
 * cin 테이블에는 없는데 lookup 에 ty=4 로 남은 행. 규모를 모른다(전수 카운트가
 * 배포에서 532초) — 그래서 세지 않고 표본만 뽑는다. 원인이 밝혀지지 않아 삭제는
 * 사람이 결정한다.
 *
 * select_orphan_page 와 같은 꼴이다: ri 키셋으로 전진하고 배치마다 cin 존재를
 * 리터럴 whereIn 으로 확인한다(조인은 콜레이션이 달라 인덱스를 못 탄다).
 */
exports.select_lookup_only_cin_page = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit > 0 ? o.limit : 50;
    var cap = o.scanCap > 0 ? o.scanCap : 200000;
    var BATCH = 1000;
    var out = [];
    var scanned = 0;

    // ty 필터는 **SQL 에 넣지 않는다.** `where ty = '4' and ri > ? order by ri` 는 인덱스가
    // 둘(ri 의 PRIMARY · idx_lookup_ty)이고, 옵티마이저가 ty 쪽을 고르면 — 로컬 1,944행에서
    // 실제로 골랐다(tools/explain-check.js, 2026-09-07) — 배포에서는 ty=4 가 표의 99% 라
    // 조각마다 수천만 행을 읽고 정렬한다. ri 범위만 남기면 계획이 PRIMARY 범위 하나로 고정된다.
    // 걸러 내는 비-CIN 행은 1% 라 조각 예산 낭비가 아니다.
    function step(cursor) {
        facade.run(facade.k('lookup').select('ri', 'pi', 'rn', 'ct', 'ty').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                if (rows.length === 0) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                scanned += rows.length;
                var cins = rows.filter(function (r) { return String(r.ty) === '4'; });
                var ris = cins.map(function (r) { return r.ri; });
                var after = function (present) {
                    var have = {};
                    (present || []).forEach(function (p) { have[p.ri] = true; });
                    var more = false;
                    for (var i = 0; i < cins.length; i++) {
                        if (have[cins[i].ri]) { continue; }
                        if (out.length >= limit) { more = true; break; }
                        out.push({ ri: cins[i].ri, pi: cins[i].pi, rn: cins[i].rn, ct: cins[i].ct });
                    }
                    var last = rows[rows.length - 1].ri;
                    if (more) { return callback(null, { rows: out, more: true, nextRi: out[out.length - 1].ri, scanned: scanned, scanCapped: false }); }
                    if (rows.length < BATCH) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                    if (scanned >= cap) { return callback(null, { rows: out, more: true, nextRi: last, scanned: scanned, scanCapped: true }); }
                    step(last);
                };
                if (ris.length === 0) { return after([]); }   // 이 조각에 CIN 이 없다 — cin 표를 묻지 않는다
                facade.run(facade.k('cin').select('ri').whereIn('ri', ris), connection, function (err2, present) {
                    if (err2) { return callback(err2, present); }
                    after(present);
                });
            });
    }
    step((o.afterRi === undefined || o.afterRi === null) ? '' : String(o.afterRi));
};

/**
 * 이 ri 의 `cin` 행이 있는가. 관리 콘솔이 "내용이 없는 데이터" 를 지우기 직전에 쓴다 —
 * 목록은 몇 분 전 것일 수 있고, 그사이 내용이 되살아났다면 그것은 정상 데이터라 지우면 안 된다.
 * PRIMARY(ri,pi) 와 ri_UNIQUE 가 있어 단건 조회다.
 */
exports.select_cin_by_ri = function (connection, ri, callback) {
    facade.run(facade.k('cin').select('ri').where({ ri: ri }).limit(1), connection, callback);
};

/* ─── 구독 도달성 감사 ────────────────────────────────────────────────
 *
 * "구독은 잔뜩 있는데 받을 놈이 사라진" 상태를 찾는다. 읽기만 한다.
 *
 * 알림 경로(sgn.js)는 이 판정을 이미 매번 하고 있다 — 다만 로그로만 남기고
 * 버린다. 그리고 알림이 실제로 발생해야(= 부모에 CIN 이 들어와야) 드러난다.
 * 여기서는 같은 판정을 **전송 시도 없이, 오프라인으로** 재현한다.
 * 그래서 관리 UI 가 알림을 기다리지 않고 목록을 만들 수 있다.
 *
 * ── 하지 않는 것
 *
 * et 가 과거인 구독을 "보낼 수 없는 구독" 으로 분류하지 않는다.
 * et 는 이 코드의 런타임 어디에서도 강제되지 않는다 — 만료 스윕은 주기 실행이
 * 없고, 알림 경로에도 리소스 조회 경로에도 et 비교가 없다.
 * 즉 et 가 지난 구독의 대다수는 **지금 이 순간 정상적으로 알림을 보내고 있다.**
 * 배포 표본에서 et 의 약 81% 가 이미 과거이므로, 이것을 삭제 후보로 올리면
 * 목록이 통째로 오염된다. 만료는 select_expired_resources 가 따로 다룬다.
 *
 * ── subl 은 보지 않는다
 *
 * 한때 부모의 subl 사본이 발송 목록이었고 신뢰할 수 없었다(구독을 동시에 만들면
 * 조용히 사라졌다 — 실측 12개 중 11개). 2026-09-05 부터 발송도 이 감사와 같은
 * 원천 lookup(ty=23) + sub 를 읽는다(select_subs_by_pi). 사본은 더 없다.
 */

// 판정 사유. 관리 UI 가 그룹으로 묶어 보여 줄 수 있게 코드로 준다.
var SUB_AUDIT_REASON = {
    NO_SUB_ROW:    'no_sub_row',      // lookup 에는 ty=23 인데 sub 행이 없다
    NU_EMPTY:      'nu_empty',        // nu 가 비었거나 읽을 수 없다
    NU_UNRESOLVED: 'nu_unresolved',   // ID 형식인데 그 리소스가 없다 <- 받을 놈이 사라짐
    NU_NO_POA:     'nu_no_poa',       // 리소스는 있는데 보낼 주소가 없다
    NU_BAD_SCHEME: 'nu_bad_scheme',   // http/https/coap/ws/mqtt 가 아니다
    MQTT_TOPIC_UNREGISTERED: 'mqtt_topic_unregistered'  // 토픽의 AE-ID 가 등록돼 있지 않다
};
exports.SUB_AUDIT_REASON = SUB_AUDIT_REASON;

/**
 * 사유의 확신 등급.
 *
 *   broken   그 자체로 보낼 수 없다. 근거가 DB 안에서 닫힌다.
 *   suspect  못 보낼 가능성이 높지만 DB 만으로는 단정할 수 없다.
 *            **삭제 후보로 바로 올리면 안 된다.**
 *
 * 관리 UI 가 이 둘을 섞으면 멀쩡한 구독을 지우게 된다.
 */
var SUB_AUDIT_SEVERITY = {
    no_sub_row:               'broken',
    nu_empty:                 'broken',
    nu_unresolved:            'broken',
    nu_no_poa:                'broken',
    nu_bad_scheme:            'broken',
    // MQTT 토픽을 AE 로 등록하지 않고 듣기만 하는 클라이언트가 있을 수 있다.
    // 배포 표본에서 mobmon_* 같은 이름이 그렇게 보인다. 등록이 없다는 것은
    // 강한 신호지만 증거는 아니다 — MQTT 3.1.1 에는 구독자 존재를 발신자가
    // 알 방법이 없다.
    mqtt_topic_unregistered:  'suspect'
};
exports.SUB_AUDIT_SEVERITY = SUB_AUDIT_SEVERITY;

var SUB_AUDIT_BATCH = 500;
var SUB_AUDIT_CAP = 20000;
var SUB_AUDIT_MAX_FINDINGS = 2000;
var SUB_NU_SCHEMES = ['http:', 'https:', 'coap:', 'ws:', 'mqtt:'];

function parse_json_array(raw) {
    if (Array.isArray(raw)) { return raw; }
    if (raw === null || raw === undefined || raw === '') { return []; }
    try {
        var v = JSON.parse(raw);
        return Array.isArray(v) ? v : null;
    }
    catch (e) { return null; }
}

/**
 * 알림을 보낼 수 없는 구독을 찾는다. DB 쓰기 0.
 *
 * @param opts { batch, scanCap, maxFindings, after, targets }
 *        after 는 앞선 호출의 result.next 를 **그대로** 넘긴다.
 * @returns callback(null, {
 *            findings: [{ ri, pi, nu, reason, severity, detail }],
 *            findingsTruncated, scanned, capped, byReason, bySeverity, next })
 *          next 가 null 이면 다 훑은 것이다.
 *
 * severity 는 SUB_AUDIT_SEVERITY 가 정한다 — broken / suspect 두 값이다.
 * **삭제 후보에는 broken 만 올린다.** 위 표의 주석을 읽을 것.
 * 이 계약을 읽는 쪽(관리 콘솔)이 자체 기준을 만들면 코어와 콘솔이 서로 다른
 * 기준으로 "지워도 되는 구독" 을 말하게 된다.
 */
exports.audit_subscriptions = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};

    var batch = Math.min(Math.max(parseInt(o.batch, 10) || SUB_AUDIT_BATCH, 1), 5000);
    var cap = parseInt(o.scanCap, 10) || SUB_AUDIT_CAP;
    var maxFindings = parseInt(o.maxFindings, 10) || SUB_AUDIT_MAX_FINDINGS;
    var after = (o.after === undefined || o.after === null) ? '' : String(o.after);

    // targets: 이 리소스들을 가리키는 구독만 보고한다.
    //
    // 관리 UI 가 AE 를 지우기 전에 "이걸 지우면 누구의 알림이 끊기는가" 를
    // 물을 때 쓴다. 지금 삭제 다이얼로그는 자손만 경고하고, 그 AE 를 nu 로
    // 가리키는 남의 구독은 말하지 않는다.
    //
    // 배포의 nu 는 100% URL 형식이라 ID 매칭만으로는 아무것도 안 잡힌다.
    // mqtt 토픽의 AE-ID(mqtt://host/<AE-ID>)까지 봐야 한다.
    var targets = null;
    if (Array.isArray(o.targets) && o.targets.length > 0) {
        targets = {};
        o.targets.forEach(function (t) {
            var s = String(t);
            targets[s] = true;
            // 구조화 경로로 줘도, ID 로 줘도 걸리게 한다.
            var tail = s.split('/').filter(Boolean).pop();
            if (tail) { targets[tail] = true; }
        });
    }

    // 이 발견이 targets 에 걸리는가. targets 가 없으면 전부 통과.
    function inTargets(hit) {
        if (targets === null) { return true; }
        for (var i = 0; i < hit.length; i++) {
            if (hit[i] && targets[hit[i]]) { return true; }
        }
        return false;
    }

    var findings = [];
    var byReason = {};
    var bySeverity = {};
    var scanned = 0;
    var truncated = false;

    // hit: 이 발견이 가리키는 대상 후보들(구조화 경로 / AE-ID 등).
    //      targets 필터가 이것으로 판정한다.
    function note(ri, pi, nu, reason, detail, hit) {
        if (!inTargets(hit || [])) { return; }
        var sev = SUB_AUDIT_SEVERITY[reason] || 'broken';
        byReason[reason] = (byReason[reason] || 0) + 1;
        bySeverity[sev] = (bySeverity[sev] || 0) + 1;
        if (findings.length >= maxFindings) { truncated = true; return; }
        findings.push({ ri: ri, pi: pi, nu: nu, reason: reason,
                        severity: sev, detail: detail || '' });
    }

    function done(next, capped) {
        callback(null, {
            findings: findings,
            findingsTruncated: truncated,
            scanned: scanned,
            capped: !!capped,
            byReason: byReason,
            // broken 과 suspect 를 갈라서 준다. 관리 UI 가 섞으면
            // 멀쩡한 구독을 지우게 된다.
            bySeverity: bySeverity,
            // 상한에 걸렸을 때만 이어보기 커서를 준다. 조용히 자르지 않는다.
            next: capped ? next : null
        });
    }

    // ID 형식 nu 를 절대 경로와 첫 조각으로 나눈다.
    //
    // sgn.js 의 get_nu_arr 과 **정확히 같은 방식**이라야 판정이 갈리지 않는다.
    // 해석은 두 단계다 — 첫 조각(sri)으로 그 리소스의 ri 를 찾고, 그것으로
    // 경로 앞부분을 치환한 뒤 전체 경로로 대상을 찾는다.
    // 한 단계만 하면 첫 조각(대개 CSEBase 이름)을 대상으로 착각한다.
    function split_id_nu(nu) {
        var s = String(nu);
        s = s.replace(usespid + usecseid + '/', '/');
        s = s.replace(usecseid + '/', '/');
        if (s.charAt(0) !== '/') { s = '/' + s; }
        var parts = s.split('/');
        return { abs: s, head: (parts[1] || '').split('?')[0] };
    }

    function classify(found, pending, next) {
        pending.forEach(function (p) {
            var target = found[p.target_path];
            if (!target) {
                // **여기가 "받을 놈이 사라진" 구독이다.**
                // AE 가 등록을 해제하면 그 AE 를 nu 로 가진 구독이 전부 여기 걸린다.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_UNRESOLVED, '대상: ' + p.target_path,
                     [p.target_path, p.head]);
                return;
            }
            if (!POA_TABLE[String(target.ty)]) {
                // AE/CSEBase/remoteCSE 가 아니면 poa 자체가 없는 타입이다.
                // 컨테이너를 nu 로 적어 둔 것 같은 설정 실수가 여기 걸린다.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA,
                     '대상 ty=' + target.ty + ' 는 poa 를 갖지 않는다');
                return;
            }
            var poa = poa_util.parse(target.poa, '[audit] ' + target.ri);
            if (poa === null || poa.length === 0) {
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA, '대상: ' + target.ri,
                     [target.ri, target.sri]);
            }
        });
        next();
    }

    // mqtt nu 에서 sgn_man 이 토픽에 쓰는 AE-ID 를 뽑는다.
    //
    // sgn_man.request_noti_mqtt 와 **같은 방식**이라야 판정이 갈리지 않는다:
    //   var aeid = url.parse(nu).pathname.replace('/', '').split('?')[0];
    // 첫 슬래시 하나만 뗀다. 그래서 'UMACAIR/KETI_3D_LTE' 처럼 슬래시가 남는
    // 값도 그대로 AE-ID 자리에 들어간다 — 실제로 배포에 그런 값이 있다.
    function mqtt_topic_id(parsed) {
        if (!parsed.pathname) { return ''; }
        return parsed.pathname.replace('/', '').split('?')[0];
    }

    // 토픽의 AE-ID 들이 실제 등록된 AE 인지 한 번에 확인한다.
    function resolve_aeids(wantAei, pendingMqtt, next) {
        var keys = Object.keys(wantAei);
        if (keys.length === 0) { return next(); }

        // ae.aei 는 UNIQUE 인덱스가 있다(mobiusdb.sql 의 aei_UNIQUE).
        facade.run(facade.k('ae').select('aei').whereIn('aei', keys),
            connection, function (err, rows) {
                if (err) { return callback(true, rows); }

                var known = {};
                (rows || []).forEach(function (r) { known[r.aei] = true; });

                pendingMqtt.forEach(function (p) {
                    if (known[p.topic]) { return; }
                    note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.MQTT_TOPIC_UNREGISTERED,
                         '토픽 ' + p.topic + ' 로 등록된 AE 가 없다', [p.topic]);
                });
                next();
            });
    }

    // 대상을 두 단계로, 페이지 단위 배치로 확인한다.
    // 구독마다 따로 조회하면 구독 수만큼 왕복이 된다.
    //
    // poa 는 lookup 에 없다. 타입별 테이블(ae/cb/csr)에 있으므로
    // select_resource_from_url 과 같이 한 단계 더 읽는다.
    function resolve_targets(want, pending, next) {
        var heads = Object.keys(want);
        if (heads.length === 0) { return next(); }

        // 1단계: 첫 조각(sri)으로 그 리소스의 ri 를 찾는다.
        facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', heads),
            connection, function (err, head_rows) {
                if (err) { return callback(true, head_rows); }

                var head_ri = {};
                (head_rows || []).forEach(function (r) { head_ri[r.sri] = r.ri; });

                // 2단계: 치환한 전체 경로로 대상을 찾는다.
                // 첫 조각을 못 찾으면 경로를 그대로 쓴다 — sgn.js 와 같다.
                var paths = {};
                pending.forEach(function (p) {
                    var hr = head_ri[p.head];
                    p.target_path = hr ? p.abs.replace('/' + p.head, hr) : p.abs;
                    p.target_path = p.target_path.split('?')[0];
                    paths[p.target_path] = true;
                });

                var keys = Object.keys(paths);
                if (keys.length === 0) { return next(); }

                facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('ri', keys),
                    connection, function (err2, rows) {
                        if (err2) { return callback(true, rows); }

                        var found = {};
                        (rows || []).forEach(function (r) { found[r.ri] = r; });

                        // ri 로 못 찾으면 sri 로도 본다 —
                        // select_resource_from_url 이 둘 다 보기 때문이다.
                        var miss = keys.filter(function (k) { return !found[k]; });
                        if (miss.length === 0) { return fetch_poa(found, pending, next); }

                        facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('sri', miss),
                            connection, function (err3, rows2) {
                                if (err3) { return callback(true, rows2); }
                                (rows2 || []).forEach(function (r) { found[r.sri] = r; });
                                fetch_poa(found, pending, next);
                            });
                    });
            });
    }

    // poa 를 가진 타입은 ae(2) / cb(5) / csr(16) 뿐이다.
    // 그 밖의 타입이 nu 대상이면 보낼 주소가 없는 것이다.
    var POA_TABLE = { '2': 'ae', '5': 'cb', '16': 'csr' };

    function fetch_poa(found, pending, next) {
        var byTable = {};
        Object.keys(found).forEach(function (k) {
            var t = POA_TABLE[String(found[k].ty)];
            if (!t) { return; }              // poa 가 없는 타입 — classify 가 처리한다
            if (!byTable[t]) { byTable[t] = []; }
            byTable[t].push(found[k].ri);
        });

        var tables = Object.keys(byTable);
        if (tables.length === 0) { return classify(found, pending, next); }

        var poa_by_ri = {};
        var at = 0;
        (function step() {
            if (at >= tables.length) {
                Object.keys(found).forEach(function (k) {
                    found[k].poa = poa_by_ri[found[k].ri];
                });
                return classify(found, pending, next);
            }
            var t = tables[at++];
            facade.run(facade.k(t).select('ri', 'poa').whereIn('ri', byTable[t]),
                connection, function (err, rows) {
                    if (err) { return callback(true, rows); }
                    (rows || []).forEach(function (r) { poa_by_ri[r.ri] = r.poa; });
                    step();
                });
        })();
    }

    function scan(cursor) {
        // ty 등치라 idx_lookup_ty 를 탄다. 선행 와일드카드 LIKE 나
        // 전역 COUNT(*) 는 5,740만 행에서 풀스캔이라 쓰지 않는다.
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'rn', 'ct', 'lt', 'et')
            .where({ ty: 23 })
            .andWhere('ri', '>', cursor)
            .orderBy('ri', 'asc')
            .limit(batch);

        function advance(last_ri) {
            if (scanned >= cap) { return done(last_ri, true); }
            setImmediate(scan, last_ri);
        }

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(true, rows); }
            if (!rows || rows.length === 0) { return done(null, false); }

            scanned += rows.length;
            // 커서는 **반환된 마지막 행**이다. 계산해서 만들면 한 칸씩 어긋난다.
            var last = rows[rows.length - 1].ri;
            var ri_list = rows.map(function (r) { return r.ri; });
            var by_ri = {};
            rows.forEach(function (r) { by_ri[r.ri] = r; });

            // sub 는 PK 가 ri 라 whereIn 이 인덱스를 탄다.
            facade.run(facade.k('sub').select('ri', 'nu').whereIn('ri', ri_list),
                connection, function (err2, subs) {
                    if (err2) { return callback(true, subs); }

                    var have = {};
                    (subs || []).forEach(function (s) { have[s.ri] = s; });

                    // 이 페이지에서 확인해야 할 것을 모은다.
                    // 구독마다 따로 조회하면 구독 수만큼 왕복이 된다.
                    var want = {};          // ID 형식 nu 의 첫 조각
                    var pending = [];
                    var wantAei = {};       // mqtt 토픽의 AE-ID
                    var pendingMqtt = [];

                    ri_list.forEach(function (ri) {
                        var row = by_ri[ri];
                        var s = have[ri];
                        if (!s) {
                            // FK ON DELETE CASCADE 라 정상적으로는 생기지 않는다.
                            // 생겼다면 그 자체가 보고할 일이다.
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NO_SUB_ROW, 'sub 행이 없다');
                            return;
                        }
                        var nu_arr = parse_json_array(s.nu);
                        if (nu_arr === null) {
                            note(ri, row.pi, String(s.nu), SUB_AUDIT_REASON.NU_EMPTY, 'nu 를 읽을 수 없다');
                            return;
                        }
                        if (nu_arr.length === 0) {
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NU_EMPTY, 'nu 가 비어 있다');
                            return;
                        }
                        nu_arr.forEach(function (nu) {
                            var parsed = url.parse(String(nu));
                            if (parsed.protocol === null) {
                                // ID 형식이다. 대상 리소스를 확인해야 한다.
                                var split = split_id_nu(nu);
                                if (split.head === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY, 'nu 형식을 읽을 수 없다');
                                    return;
                                }
                                want[split.head] = true;
                                pending.push({ ri: ri, pi: row.pi, nu: nu,
                                               head: split.head, abs: split.abs });
                                return;
                            }
                            if (parsed.protocol === 'mqtt:') {
                                // MQTT 는 발송 결과로 판정할 수 없다 — QoS0 라
                                // 브로커 도달조차 모르고, MQTT 3.1.1 에 구독자
                                // 존재를 발신자에게 알릴 수단이 없다.
                                //
                                // 대신 DB 로 한 가지는 볼 수 있다. sgn_man 은
                                // nu 의 경로 첫 조각을 AE-ID 로 삼아
                                // /oneM2M/req/<cseid>/<AE-ID>/<bodytype> 로 publish 한다.
                                // 그 AE-ID 가 등록돼 있지 않으면 아무도 안 들을
                                // 가능성이 높다.
                                //
                                // **단정은 아니다.** AE 로 등록하지 않고 토픽만
                                // 듣는 클라이언트가 있을 수 있어 suspect 로 둔다.
                                // 배포 실측: 3,452건 중 1,028건(29.8%)이 여기 걸리고,
                                // mobmon_* 같은 이름은 모니터링 도구로 보인다.
                                var topic = mqtt_topic_id(parsed);
                                if (topic === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY,
                                         'mqtt nu 에 토픽이 없다');
                                    return;
                                }
                                wantAei[topic] = true;
                                pendingMqtt.push({ ri: ri, pi: row.pi, nu: nu, topic: topic });
                                return;
                            }
                            if (SUB_NU_SCHEMES.indexOf(parsed.protocol) < 0) {
                                note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_BAD_SCHEME, parsed.protocol);
                            }
                            // URL 형식은 여기서 도달성을 알 수 없다.
                            // 그건 알림 결과 신호([noti] 로그)가 답한다.
                        });
                    });

                    // ID 형식 확인 -> mqtt 토픽 확인 -> 다음 페이지
                    function afterIds() {
                        if (pendingMqtt.length === 0) { return advance(last); }
                        resolve_aeids(wantAei, pendingMqtt, function () { advance(last); });
                    }
                    if (pending.length === 0) { return afterIds(); }
                    resolve_targets(want, pending, afterIds);
                });
        });
    }

    scan(after);
};
