// acp — 요청 경로의 ACP 조회와 관리 콘솔의 ACP 조회 · 변경 이력(acp_audit).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var responder = require('../responder');
var moment = require('moment');
var facade = require('../db');

var common = require('./common');
var g = common.g;
var not_trashed = common.not_trashed;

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
        .whereRaw(not_trashed('ri'))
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
            .whereRaw(not_trashed('ri'))        // 휴지통에 든 것은 참조로 세지 않는다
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

    facade.run(facade.k('grp').select('ri', 'macp').whereRaw(not_trashed('ri')), connection, function (err, rows) {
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
