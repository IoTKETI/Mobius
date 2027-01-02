// read — 대상 조회 · 구독 조회 · 원격 CSE · 부모 컨테이너 카운터 읽기.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');
var trash_path = require('../trash_path');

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
// 이름에 빗금이 든 형제(AE `a` 의 범위 안에 AE `a/b` 가 있다)는 범위만으로 가를 수 없다 — 범위 안의 행이 ri 의 자손이
// 아니라 ri 의 앞쪽 경로를 부모로 둔 침입자일 수 있다. 침입자 뿌리 = pi 가 ri 의 진짜 앞 경로이면서 ri 가 범위 안인 lookup 행
// (PRIMARY (pi, ri) 범위, 보통 0행). 각 표의 집계에서 뿌리와 그 자손의 범위를 뺀다.
// **알려진 한계** — 슬래시 이름이 양쪽에 있어 ri 의 진짜 자손이 침입자 범위에도 걸리면 그 자손은 세지 않는다.
// 모자라게 셀 뿐 남의 생성자를 보이지는 않는다.
function proper_prefixes(ri) {
    var out = [];
    var i = String(ri).indexOf('/', 1);
    while (i > 0) {
        out.push(String(ri).slice(0, i));
        i = String(ri).indexOf('/', i + 1);
    }
    return out;
}

exports.select_creators_under = function (connection, ri, callback) {
    var n = Object.create(null);
    var lo = ri + '/', hi = ri + '0';
    var prefixes = proper_prefixes(ri);

    function count(roots) {
        (function next(i) {
            if (i >= CREATOR_TABLES.length) {
                return callback(null, Object.keys(n).map(function (cr) { return { cr: cr, n: n[cr] }; })
                    .sort(function (a, b) { return b.n - a.n || (a.cr < b.cr ? -1 : 1); }));
            }
            var qb = facade.k(CREATOR_TABLES[i]).select('cr').count('* as n').where('ri', '>', lo).andWhere('ri', '<', hi);
            roots.forEach(function (r) {
                qb = qb.whereNot(function () {
                    this.where('ri', r).orWhere(function () { this.where('ri', '>', r + '/').andWhere('ri', '<', r + '0'); });
                });
            });
            facade.run(qb.groupBy('cr'), connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                rows.forEach(function (r) { if (r.cr) { n[r.cr] = (n[r.cr] || 0) + Number(r.n); } });
                next(i + 1);
            });
        }(0));
    }

    if (prefixes.length === 0) { return count([]); }
    facade.run(facade.k('lookup').select('ri').whereIn('pi', prefixes).andWhere('ri', '>', lo).andWhere('ri', '<', hi),
        connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            count((rows || []).map(function (r) { return r.ri; }));
        });
};

// cin 조회·삭제 앞에서 부모 컨테이너의 disableRetrieval 을 본다(mobius/disable_retrieval.js).
// cnt 의 PK 하나 — 대상이 cin 일 때만 부른다.
// 컨테이너 자신의 생성자 — select_creators_under 는 ri 아래만 세므로 대상 자신의 cr 은 따로 읽는다.
exports.select_cnt_cr = function (connection, ri, callback) {
    facade.run(facade.k('cnt').select('cr').where({ ri: ri }), connection, callback);
};

exports.select_cnt_disr = function (connection, ri, callback) {
    facade.run(facade.k('cnt').select('disr').where({ ri: ri }), connection, callback);
};

exports.select_resource_from_url = function (connection, ri, sri, callback) {
    _this.select_target(connection, ri, sri, null, callback);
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
        comm = (comm || []).filter(function (row) { return !trash_path.is(row.ri); });   // 휴지통에 든 것은 없는 것이다
        var byTable = {};
        comm.forEach(function (row) {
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
                callback(null, comm.map(function (row) {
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

exports.select_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('*').where({ ri: ri }), connection, callback);
};

exports.select_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').where({ ri: ri }), connection,
        function (err, results) {
            callback(err, results);
        });
};

// select_sub 은 여기 있었다. 호출부가 없어 지웠다. 알림 경로는 한때 부모 lookup 의
// subl 컬럼(구독 사본)을 읽었고, 2026-09-05 부터는 select_subs_by_pi 로 sub 테이블을
// 부모 ri 로 읽는다(sgn.js 의 sub_source -> sub_entry.read). subl 컬럼은 015 로 지웠다.

// 부모 컨테이너의 카운터와 한도를 한 번에 읽는다.
// cnt(cni, cbs, mni, mbs) 와 lookup(st) 둘 다 PK 1행이라 O(1) 이다.
//
// 예전 get_cni_count 는 cin 을 전부 세는 O(n) 집계를 썼다.
// 실측(CIN 100,000건): 집계 7.246ms vs 이 쿼리 0.129ms — 56배.
// 컨테이너가 커질수록 격차가 벌어지고 상한이 없었다.
//
// 예전 시그니처의 ty 인자는 쓰이지 않아 뺐다 (호출부가 없어 안전).
//
// 숨김 경계(cnt_hide, migrations/031)를 같은 질의로 읽는다 — hct · hri(경계 cin 의 ct · ri) · hn · hb, 경계가 없으면 넷 다
// null 이다(LEFT JOIN — 안쪽 조인이면 경계 없는 컨테이너의 카운터를 못 읽는다). cnt_hide 도 PK 1행이라 질의 수가 늘지 않는다.
// 이 행은 cin_window 가 읽는 카운터 행이지 리소스 행이 아니다 — 경계의 값을 응답에 실어 보내는 길이 아니다.
exports.select_cni_parent = function (connection, ri, callback) {
    var qb = facade.k('cnt')
        .join('lookup', 'lookup.ri', 'cnt.ri')
        .leftJoin('cnt_hide', 'cnt_hide.ri', 'cnt.ri')
        .select('cnt.cni', 'cnt.cbs', 'cnt.mni', 'cnt.mbs', 'lookup.st',
                'cnt_hide.ct as hct', 'cnt_hide.cri as hri', 'cnt_hide.hn', 'cnt_hide.hb')
        .where('cnt.ri', ri);

    facade.run(qb, connection, callback);
};
