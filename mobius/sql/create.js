// create — 리소스 생성(lookup 과 본문 표).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');
var con_value = require('../con_value');   // cin con 의 저장 문자열과 타입 표시(con_type)

var common = require('./common');
var put_r3 = common.put_r3;
var rl_text = common.rl_text;
var ACP_R3 = common.ACP_R3;
var AE_R3 = common.AE_R3;
var AE_R3_JSON = common.AE_R3_JSON;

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
                rl: rl_text(obj.rl),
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

// cin 생성의 쓰기 — resource.js 의 create_action 이 트랜잭션 하나 안에서 부른다(connection 은 그 트랜잭션의 것).
// cin 삽입 트리거(MySQL 028 · 029, SQLite 029)가 있으면 lookup · cin 두 insert 만 보낸다 — 부모 cni · cbs · st 는 그 트리거가
// cin insert 와 같은 문장에서 올린다.
// 없으면 앱이 부모 카운터와 st 를 **두 insert 보다 먼저** 올린다(update_parent_counters — 부모 lookup → cnt 순서). 026 의 삽입
// 트리거만 있는 서버(028 · 029 를 적용하지 않은 MySQL)는 lookup insert 가 부모 cnt 를 잠그므로, insert 뒤에 부모 lookup 을
// 잠그면 컨테이너 삭제(lookup → FK 로 cnt)와 순서가 거꾸로라 교착한다(2026-12-22 로컬 40바퀴 299건 → 0건,
// test/mysql/counter-triggers-unify). 한 트랜잭션이라 insert 가 실패하면 먼저 올린 것도 되돌려진다.
exports.create_cin = function (connection, obj, pi, callback) {
    if (global.cin_insert_trigger) { return _this.insert_cin(connection, obj, callback); }
    // 부모 lookup 행부터 잠그고, 없으면(그 사이 지워졌다) 쓰지 않는다 — {parent_gone: true}, create_action 이 404-1 로 낸다.
    // 그대로 가면 update_parent_counters 의 EXISTS 가 지워진 직후의 cnt 행(삭제 표시만 된 것)에 공유 잠금을 잡고, 그런 생성 둘이
    // 겹치면 트리거의 UPDATE cnt 에서 서로 기다려 교착한다(2027-01-02, counter-triggers-unify — DB 7개 × 3번에 5번).
    _this.lock_lookup_row(connection, pi, function (lerr, lrows) {
        if (lerr) { return callback(lerr, lrows); }
        if (!lrows || !lrows.length) { return callback(true, { parent_gone: true }); }
        _this.update_parent_counters(connection, pi, parseInt(obj.cs, 10), function (err, results) {
            if (err) { return callback(err, results); }
            _this.insert_cin(connection, obj, callback);
        });
    });
};
