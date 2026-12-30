// update — 리소스 갱신(lookup 과 본문 표).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');

var common = require('./common');
var put_r3 = common.put_r3;
var rl_text = common.rl_text;
var ACP_R3 = common.ACP_R3;
var AE_R3 = common.AE_R3;
var AE_R3_JSON = common.AE_R3_JSON;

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

// hd_* 여덟 갈래의 수정 — lookup 을 고치고 fcnt 의 그 갈래 컬럼만 고친다.
// BODY_UPDATES 와 달리 undefined 를 빈 문자열로 바꾸지 않고 obj 의 값을 그대로 넘긴다
// (빌더가 undefined 키를 빼므로 안 보낸 속성은 SET 에 오르지 않는다).
// 내보내는 이름은 resource.js 가 이름으로 부른다.
var HD_UPDATES = {
    update_hd_dooLk: ['lock'],
    update_hd_bat: ['lvl'],
    update_hd_tempe: ['curT0'],
    update_hd_binSh: ['powerSe'],
    update_hd_fauDn: ['sus'],
    update_hd_colSn: ['colSn'],
    update_hd_brigs: ['brigs'],
    update_hd_color: ['red', 'green', 'blue']
};

function make_hd_update(cols) {
    return function (connection, obj, callback) {
        _this.update_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }
            var row = {};
            cols.forEach(function (c) { row[c] = obj[c]; });
            facade.run(facade.k('fcnt').update(row).where({ ri: obj.ri }), connection, function (err2, results2) {
                callback(err2, results2);
            });
        });
    };
}

Object.keys(HD_UPDATES).forEach(function (name) {
    exports[name] = make_hd_update(HD_UPDATES[name]);
});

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
                rl: rl_text(obj.rl),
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
