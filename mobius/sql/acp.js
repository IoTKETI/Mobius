// acp: ACP reads on the request path, and the admin console's ACP reads and change history (acp_audit).
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Other functions of the module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var responder = require('../responder');
var moment = require('moment');
var facade = require('../db');

var common = require('./common');
var g = common.g;


exports.select_acp = function (connection, ri, callback) {
    facade.run(facade.k('acp').select('*').where({ ri: ri }), connection, callback);
};

// Structured path of the ancestor loop levels up; uri_arr is the request path split at '/'. loop 0 is the parent, 1 the grandparent. Empty segments are skipped; '' when there is nothing further up.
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
 * The acpi of the ancestor that decides for a cnt, cin or sub with an empty acpi; callback(err, acpi, found_ri).
 *
 * Walks up from the parent: no row gives an empty list, a container (ty 3) with an empty acpi goes one level up, anything else gives the acpi and ri of that row. An empty list when nothing is found up to the root.
 *
 * One query: the ancestor paths all follow from the request path, so they are read at once with where ri in (...) and the rule is applied in memory from the nearest ancestor. A NULL acpi (the SQLite schema allows it) counts as an empty list.
 *
 * The third argument tells which ancestor it was found on, so an inherited decision can be explained.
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

                // A broken acpi must not fail the whole request.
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

// acpi comes from the client, so the IN list is bound per element. The order is fixed by ORDER BY: security.js stops evaluating at an ACP whose pv has no acr, so the evaluation order changes the result.
exports.select_acp_in = function (connection, acpiList, callback) {
    facade.run(facade.k('acp').select('*').whereIn('ri', acpiList || []).orderBy('ri', 'asc'),
        connection, callback);
};

// ── ACP queries (admin console) ──
//
// All read-only: nothing is deleted or modified, only listed; irreversible actions are the administrator's decision on the screen.
//
// **lookup.acpi has no index** and holds a JSON string, so it cannot be queried in SQL (acpi like '%...%' is a leading wildcard and must never be used on lookup).
// Reverse references are found by scanning the non-CIN rows (not_cin predicate) by keyset and matching in the application.

var ACP_LIST_MAX = 500;
var ACP_SCAN_BATCH = 2000;
var ACP_SCAN_CAP = 200000;
var ACP_REFS_MAX = 1000;

// Resource types other than CIN. responder.typeRsrc is the single source of the types this CSE handles, so the list is not maintained by hand.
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
 * ACP resource list. ty equality uses idx_lookup_ty.
 *
 * @param opts { limit=100(max 500), afterRi='' }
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
        .limit(limit + 1);          // one extra row to decide more

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        callback(null, {
            rows: rows,
            more: more,
            // ri of the last row returned; using the trimmed limit+1th row would skip one row.
            nextRi: rows.length ? rows[rows.length - 1].ri : null
        });
    });
};

/**
 * Details of one ACP: the lookup row together with the acp body.
 *
 * @returns callback(null, {ri,rn,pi,ct,lt,et,pv,pvs,pv_parsed,pvs_parsed}) or null
 */
exports.select_acp_detail = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('ri', 'pi', 'rn', 'ty', 'ct', 'lt', 'et', 'acpi').where({ ri: ri }),
        connection, function (err, lrows) {
            if (err) { return callback(err, lrows); }
            if (!lrows || lrows.length === 0) { return callback(null, null); }

            // A non-ACP row is reported as such (is_acp:false) instead of as an ACP without a body.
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
                    // No acp row means a half resource left in lookup only; evaluation treats it as 'referenced ACP not found' and the lock silently opens.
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

// Folds an acpi element by the same rules as make_internal_ri. No DB access during the scan (one query per row would be N+1).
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
 * Returns, among the given ri, only those whose acpi is filled.
 *
 * Used by the discovery filter to check ancestors' locks. ri is the primary key (equality IN); the list is the number of distinct ancestors, not rows, so it stays small even for large pages.
 */
exports.select_lookup_acpi_in = function (connection, ri_list, callback) {
    if (!ri_list || ri_list.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'acpi')
        .whereIn('ri', ri_list)
        .whereNot('acpi', '')
        .whereNot('acpi', '[]'),
        connection, callback);
};

// Folds an acpi list into internal ri notation, by the same rules as make_internal_ri but without depending on globals (the admin console does not require app.js).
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

// Continuation cursor combining type and ri in one value, so a caller cannot pass only the ri and restart the type from 0 (which would rescan the same range forever).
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
 * Which resources use this ACP, without a full scan.
 *
 * Deleting an ACP silently opens the resources that referenced it (creator only); this is the impact analysis before deletion.
 *
 * @param opts { acpRi=null(all), tys=null, batch, scanCap, maxRefs, after }
 *        after is the previous result.next, passed as is. Never split it.
 * @returns callback(null, { refs, refsTruncated, byAcp, scanned, capped,
 *                           broken, unresolved, next })
 *          next is set only when capped; otherwise the scan is complete.
 */
exports.scan_acpi_refs = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};

    // A split cursor is rejected explicitly instead of silently rescanning from the start.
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

    // Scanned per type with equality. A bare not_cin predicate uses no index (idx_lookup_pi_notcin leads with pi, and PRIMARY is (pi, ri, ty)), which amounts to a full traversal; ty equality uses idx_lookup_ty, and the non-CIN rows are few, so the type list is walked with a keyset per type.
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
                // This type is finished; the next type starts from the beginning.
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
            // Type and ri are handed back as one value; a splittable cursor would eventually be split and rescan the same range forever.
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
        // The cursor's type is not in the list (tys changed, or the type disappeared). Rescanning silently from the start would keep the caller's continuation loop from ending.
        return callback(true, { code: 'BAD_CURSOR',
            message: '커서의 타입 ' + cursor.ty + ' 가 이번 스캔 대상에 없다' });
    }
    ty_at = at;
    scan(cursor.ri);
};

/** Resolves acpi elements written in sri notation to internal ri; for scan_acpi_refs's unresolved list. */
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

/** Group macp references. fanOutPoint is authorised by grp.macp, not acpi, so the reference check before deleting an ACP must include groups. macp is mediumtext, so the acpi element limit does not apply. */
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

// ── ACP change history ──
//
// The acp table has no cr column and a changed acpi loses its old value, so the history is recorded here.
//
// Writes are best-effort: a failed history insert does not fail the request.

var AUDIT_LIST_MAX = 200;

/**
 * @param entry { op, ri, ty, origin, cr, before, after }
 *        op is 'acpi_set' | 'acp_create' | 'acp_update' | 'acp_delete'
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
            // The table is absent before migration 007; the request is still processed normally.
            console.error('[acp_audit] 이력을 남기지 못했다 (' + row.op + ' ' + row.ri + '): ' +
                ((res && res.message) || ''));
        }
        cb(null);
    });
};

/**
 * @param opts { ri=null, op=null, limit=50(max 200), afterId=null }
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
    // Newest first, so the cursor is 'id smaller than this'.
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
 * Deletes old history. Not run automatically; the administrator calls it.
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
