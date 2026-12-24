// discovery: from filter normalization to the skeleton (recursive CTE), the children queries and filling attributes from the type tables.
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

// Backend-neutral error predicates; the core reads only the codes the adapter attaches.
var db_errors = require('../db/errors');

const max_search_count = 2000;

// --- Discovery parameter normalisation ---
//
// Values are not escaped here; build_search_query passes them as named bindings.
//
// Numeric parameters are validated because they are used as literals or in branching decisions:
//   sza / szb   bound, but must parse as integers for the comparison
//   la / ofst   limit / offset literals
//   lvl         recursion depth literal
//   ty          read by requested_ty_list / size_filter_excludes_all
// A non-integer value drops that filter (fail-safe).
function sanitize_discovery_query(query) {
    if (!query || typeof query !== 'object') {
        return;
    }
    var isUint = function (v) { return /^[0-9]+$/.test(String(v)); };

    // Numeric context: sza/szb/la/ofst/lvl are inserted unquoted, so only integers are accepted.
    ['sza', 'szb', 'la', 'ofst', 'lvl'].forEach(function (k) {
        if (query[k] != null && !isUint(query[k])) {
            delete query[k];
        }
    });

    // ty: a single integer or a list of integers.
    if (query.ty != null) {
        var tys = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        if (!tys.every(isUint)) {
            delete query.ty;
        }
    }

    // String filters keep their value but must be scalars. Express's extended query parser turns ?cra[x]=1 into an object; binding an object would produce a malformed or silently neutralised predicate, so a non-scalar drops that filter (fail-safe, like the numeric ones). Only lbl accepts an array (lbl=a&lbl=b), which build_search_query joins with OR.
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
 * Builds the WHERE fragment for discovery filters.
 *
 * All client values go out as named bindings (:name), not positional (?): a question mark inside a value would otherwise be counted as a placeholder. The skeleton CTE's :root_ri uses named bindings for the same reason.
 *
 * Returns { where, bindings }
 *   where     fragment starting with ' and ...' (empty string when none)
 *   bindings  { q_xxx: value }, merged by the caller with :root_ri
 */
function build_search_query(query) {
    var where = '';
    var b = {};
    var n = 0;
    // Names must be unique; labels and types may repeat, so a sequence number is appended.
    function bind(v) {
        var k = 'q' + (n++);
        b[k] = v;
        return ':' + k;
    }

    if (query.lbl != null) {
        // lbl is a string holding a JSON array, so it is matched with like; the whole pattern is passed as the value. % and _ inside the value keep their wildcard meaning. A comma-separated string is walked character by character by the else branch (kept as is); an array (lbl=a&lbl=b) is handled normally.
        var like = function (v) { return '%"%' + v + '%"%'; };
        if (query.lbl.toString().split(',')[1] == null) {
            where += ' and lbl like ' + bind(like(query.lbl));
        }
        else {
            // Several labels are joined with OR inside parentheses so later filters apply to the whole group (AND binds tighter than OR).
            var parts = [];
            for (var i = 0; i < query.lbl.length; i++) {
                parts.push('lbl like ' + bind(like(query.lbl[i])));
            }
            where += ' and (' + parts.join(' or ') + ')';
        }
    }

    if (query.ty != null) {
        // Types are compared with equality: inside a MySQL recursive CTE only ref access uses the index, so IN or range predicates would stop at pi. Values are bound as strings, matching the former literals.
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

    // sza / szb compare the contentInstance size (cs).
    //
    // The column comes from lookup (r.cs) when the copy has been backfilled (global set by mobius/db_bootstrap.js from the migration ledger), otherwise from the joined cin (c.cs). The default is the join, which is slower but complete.
    //
    // The comparison is numeric: cs is int on MySQL and TEXT on SQLite.
    var cs_col = lookup_has_cin_attrs() ? 'r.cs' : 'c.cs';
    if (query.sza != null) {
        where += ' and ' + bind(parseInt(query.sza, 10)) + ' <= ' + facade.numericExpr(cs_col);
    }
    if (query.szb != null) {
        where += ' and ' + facade.numericExpr(cs_col) + ' < ' + bind(parseInt(query.szb, 10));
    }

    if (query.rn != null) { where += ' and rn = ' + bind(query.rn); }

    // cty is not supported; presearch_action rejects it with 400-65 before discovery runs.

    return { where: where, bindings: b };
}
exports._build_search_query = build_search_query;

// Marker telling build_children_sql not to restrict parents. It is an object so it can never be confused with null or an empty array, which mean 'no parents' (no answer).
var ALL_PARENTS = { all_parents: true };
exports.ALL_PARENTS = ALL_PARENTS;

// Whether lookup.cs / lookup.cnf can be trusted. Migration 011 adds the columns, tools/backfill-lookup-cin-attrs.js fills old rows and 012 confirms that no CIN is left unfilled; mobius/db_bootstrap.js sets the global at boot from the migration ledger. The default is false: with the join, discovery is slower but complete.
function lookup_has_cin_attrs() {
    return global.lookup_has_cin_attrs === true;
}
exports._lookup_has_cin_attrs = lookup_has_cin_attrs;

// Whether cin must be joined: sza / szb read the CIN size, which lookup also holds once the backfill is complete.
function needs_cin_join(query) {
    if (lookup_has_cin_attrs()) { return false; }
    return query.sza != null || query.szb != null;
}

// Whether the request carries a size filter, independent of whether cin is joined. The skeleton uses this to drop parents without CINs, which pays off with or without the join.
function has_size_filter(query) {
    return query.sza != null || query.szb != null;
}
exports.needs_cin_join = needs_cin_join;

// The ty list the request selected; null when none (no type restriction).
function requested_ty_list(query) {
    if (query.ty == null) { return null; }
    var raw = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
    return raw.map(function (t) { return String(t).trim(); }).filter(Boolean);
}

/**
 * Whether the request uses a filter no index can narrow (lbl, matched with like '%..%') without selecting a type.
 *
 * Without a type the candidates would be every descendant, most of them CINs, so CINs are excluded via the (pi, not_cin) index. The exclusion is reported to the caller (skippedCin) rather than applied silently; CIN labels are searched by passing ty=4 explicitly.
 *
 * la requests never trigger this guard: presearch_action (mobius/resource.js) fixes ty='4' and lvl='1' for la, so the skeleton is the single root and the candidates are one container's CINs. test/discovery-truncation.test.js pins both.
 */
function like_filter_without_ty(query) {
    return query.lbl != null && query.ty == null;
}
exports._like_filter_without_ty = like_filter_without_ty;

// cs / cnf exist only on contentInstance (ty=4), so a size filter can only match ty=4. A request restricted to other types cannot have an answer and is not sent to the DB.
function size_filter_excludes_all(query) {
    // Decided by has_size_filter, not needs_cin_join: the fact holds regardless of which table the value is read from.
    if (!has_size_filter(query)) { return false; }
    var tys = requested_ty_list(query);
    if (tys === null) { return false; }   // no ty given: CINs are candidates too
    return tys.indexOf('4') < 0;
}
exports.size_filter_excludes_all = size_filter_excludes_all;

// Types the descendant walk does not traverse: leaves (4=cin, 23=sub, 17=req) and types handled by separate paths (1=acp, 9=grp).
const PRESEARCH_SKIP_TY = ['1', '9', '23', '4'];

// Collects the non-leaf descendants with one recursive CTE. max_levels bounds the depth; without it the walk is unbounded, as used by the background subtree delete (resource.js delete_descendants_background).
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

    // pi values are bound, not interpolated: they carry client-chosen rn.
    var anchor_marks = pi_list.map(function () { return '?'; }).join(',');
    var bindings = pi_list.slice();

    // The ty exclusion list is bound too; the anchor and the recursive term each need one copy.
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


// Fills the lookup rows found by discovery with the attributes of their type table (cnt / cin / ae ...). Rows without a partner in the type table are dropped from the response (orphans left in lookup). Queries are grouped by type, one IN query per chunk. The count argument is unused; the caller passes 0.
exports.select_spec_ri = function (connection, found_Obj, count, callback) {
    // Key order is the response order. Below, values are assigned only to existing keys, so the order is preserved.
    var ris = Object.keys(found_Obj);
    if (ris.length === 0) {
        callback('200');
        return;
    }

    // Group by type table.
    var by_table = {};
    var i;
    for (i = 0; i < ris.length; i++) {
        var table = responder.typeRsrc[found_Obj[ris[i]].ty];
        if (!table) {
            // An unknown type would produce a broken query; log the cause and fail with the same code.
            console.error('[select_spec_ri] unknown ty=' + found_Obj[ris[i]].ty +
                          ' ri=' + ris[i] + ' — responder.typeRsrc 에 없다');
            callback('500-1');
            return;
        }
        if (!by_table[table]) { by_table[table] = []; }
        by_table[table].push(ris[i]);
    }

    // ri is at most 200 characters, so 500 per chunk keeps the IN list around 100KB.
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
                        // makeObject modifies the row in place, so the key is captured first.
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

// Discovery on both backends: a recursive CTE builds the skeleton (the descendants that can be parents), then a second statement fetches children with the skeleton as a constant parent list (pi IN (...)). With a constant list the range optimizer includes ct in the key range (pi, ty, ct); a join would use only (pi, ty) and filter ct while scanning.
//
// The skeleton widens along 'children that are not CIN (ty=4)'. The predicate is dialect-specific and comes from the facade: facade.notCinPredicate() / notCinIndexName().

// Per-statement time limit so a pathological query (lbl like '%..%' without ty on a large tree) cannot hold a connection indefinitely. Null on backends without the hint, in which case nothing is added.
const DISCOVERY_TIMEOUT_MS = 30000;

// Maximum number of parents (IN list entries) in one children query.
//
// Batching is required: when the IN list exceeds range_optimizer_max_mem_size (8MB) MySQL silently abandons range access and falls back to a full index scan. The tipping point depends on the path string length, so the batch is kept at 4,000 with a 2x margin; test/discovery-cte.test.js pins the cap. SQLite accepts this many bindings as well.
const DISCOVERY_PARENT_BATCH = 4000;

// Minimum remaining budget worth spending on one more batch.
const MIN_BATCH_BUDGET_MS = 100;

// The budget counts range combinations, not parents. With several ty values the where becomes (ty = :q0 or ty = :q1 ...) and the optimizer builds one range per parent per ty value, so the batch is divided by the number of ty values (1 when ty is absent).
function discovery_batch_size(query) {
    var n = 1;
    if (query.ty != null) {
        var list = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        n = list.filter(function (v) { return String(v).trim() !== ''; }).length || 1;
    }
    return Math.max(1, Math.floor(DISCOVERY_PARENT_BATCH / n));
}
exports.discovery_batch_size = discovery_batch_size;

// lvl -> how many levels the skeleton walks; null means unbounded. The root has sk_lvl=0 and its children are result depth 1, so lvl=N needs parents up to sk_lvl <= N-1.
function descendant_max_lvl(query) {
    if (query.lvl == null) { return null; }
    var n = parseInt(query.lvl, 10);
    if (isNaN(n)) { return null; }
    return Math.max(0, n - 1);
}
exports.descendant_max_lvl = descendant_max_lvl;

// SQL selecting the skeleton below ri (descendants that can be parents). Returns {sql, bindings}.
//
// The result exposes sk_ri / sk_lvl; a separate statement takes this list as pi IN (...). Columns are prefixed sk_ because build_search_query names columns without an alias (lbl, ty, ct ...), and unprefixed ri / ty would make the children query's where ambiguous.
//
// budget_ms is the limit for this one statement. The caller computes the remaining request budget and passes it, so the batch path does not multiply DISCOVERY_TIMEOUT_MS by the number of statements.
function build_skeleton_sql(ri, query, budget_ms) {
    var C = facade.pathCollate();
    var max_lvl = descendant_max_lvl(query);

    // The recursive term forces the index. Without it the optimizer may choose the clustered PRIMARY (pi, ri, ty) and filter the rest, reading every CIN of each container it widens through.
    var recur_hint = facade.indexHint(facade.notCinIndexName());

    // The skeleton widens along 'children that are not CIN' with a single branch. not_cin is a virtual generated column holding (ty <> 4) with a (pi, not_cin) index (migrations/004), so the predicate is an equality the recursive CTE can use. ty <> 4 also admits SUB / ACP / GRP, which is harmless and needs no type list.
    var branches = '';
    // With max_lvl 0 only direct children are needed, so no recursion at all.
    if (max_lvl === null || max_lvl > 0) {
        var guard = (max_lvl === null) ? '' : ' and s.sk_lvl < ' + max_lvl;
        branches = '\n  union\n' +
            '  select l.ri' + C + ', s.sk_lvl + 1 from lookup l' + recur_hint +
            ' join skel s on l.pi = s.sk_ri' +
            ' where ' + facade.notCinPredicate('l') + guard;
    }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    // Forbids hash joins: in the recursive term the partner changes on every iteration, so a hash plan would rebuild the hash each time.
    var lead = 'select ' + facade.optimizerHints([timeout, facade.noHashJoinHint(['l', 's'])]);

    // The collation fragment (C) for the skeleton column is empty since migration 018: pi and ri share utf8mb3_bin, and a cast on the join side would lose the (pi, not_cin) index (see pathCollate in mobius/db/mysql.js). Paths differing only in case are distinct resources and are not folded by UNION.
    //
    // The root is a named binding (:root_ri); positional bindings would count question marks inside the value. The children query's :pN / :qN are named for the same reason.
    //
    // With a size filter, parents without CINs are dropped from the skeleton: the recursive predicate (ty <> 4) admits every container, and the cost of the children query is linear in the number of parents. The join is a left join with 'n.ri is null or n.cni > 0': a container can have CINs without a cnt row, and an inner join would silently drop it.
    //
    // riCollate() is likewise empty since 018; the call stays as the adapter contract.
    // Decided by has_size_filter, not needs_cin_join: the parent filter pays off whether or not cin is joined.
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

    // Trimming by max_lvl is done in JS by the caller (search_lookup): the recursive guard s.sk_lvl < max_lvl already bounds the depth, and only the last level has to be removed from the parent list.
    return { sql: sql, bindings: { root_ri: ri } };
}
exports.build_skeleton_sql = build_skeleton_sql;

// ── 'cin created after this time' builds no recursive skeleton ──
//
// The parent of a cin is always a container (child_types), and a container whose newest cin is older than cra has no answer. So the containers under the target are walked on an index and only the newest cin of each is looked at.
//
// A depth limit (lvl) uses the depth counted by the recursion, so it takes the recursive path. With la there is always a single parent.
function only_new_cin(query) {
    if (typeof query.cra !== 'string' || query.la != null || descendant_max_lvl(query) !== null) { return false; }
    if (has_size_filter(query)) { return true; }      // only cin have a size; a request for other types only has ended before this
    var tys = requested_ty_list(query);
    return tys !== null && tys.length === 1 && tys[0] === '4';
}

// Containers under the target that have a cin created after cra. {sql, bindings}, rows are (sk_ri, sk_pi).
//
//   outer  idx_lookup_ty (ty) + PK (pi, ri, ty) = (ty, pi, ri). From 'root/' up to but excluding 'root0' is exactly what is under root, because '0' follows '/'. The index is forced, otherwise one starting with pi could be chosen and cin scanned too
//   inner  one step backwards on idx_lookup_pi_ty_ct. The sort must name pi and ty as well: with ct alone MySQL chooses a filesort and reads every cin of the container
//
// Selection is by path, so orphans (containers whose middle row is gone) and descendants of another resource (a sibling with a slash in its name, 'ae' and 'ae/x') can be among the rows; the caller follows pi and drops them (unread_ancestors, attached).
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

// The ri of the ancestors that must still be read to tell whether a container is connected to the target: those not yet in pi_of (ri to pi). An ancestor is always a prefix of the path (ri = pi + '/' + rn), so it is among the prefixes cut at each slash. A slash in a name adds paths that do not exist, which are simply not found.
function unread_ancestors(pi_of, root) {
    var want = new Set();
    pi_of.forEach(function (pi) {
        for (var p = pi; p.length > root.length; p = p.slice(0, p.lastIndexOf('/'))) {
            if (want.has(p)) { break; }              // what comes before it is already in
            if (!pi_of.has(p)) { want.add(p); }
        }
    });
    return Array.from(want);
}

// Whether following pi from ri reaches root
function attached(pi_of, ri, root) {
    for (var cur = ri; ;) {
        var pi = pi_of.get(cur);
        if (pi === root) { return true; }
        if (pi === undefined || pi.length >= cur.length) { return false; }
        cur = pi;
    }
}

/**
 * SQL fetching the children of one skeleton batch. Returns {sql, bindings}.
 *
 * parents is the array of sk_ri strings of this batch. All values go out as named bindings (:pN); paths never enter the SQL string. The prefix differs from the filter bindings (:qN) so names cannot collide.
 *
 * lim / ofst are the limit and offset within this batch. The caller consumes the global offset against earlier batches first and passes only the remainder (see search_lookup).
 *
 * With count_cap the statement counts rows instead of returning them: select count(*) from (select 1 ... limit count_cap) t, so at most count_cap rows are scanned.
 */
function build_children_sql(parents, query, search, lim, budget_ms, ofst, count_cap) {
    // The children query forces (pi, ty, ct). It filters by the request's ty; with an out-of-index column such as lbl the optimizer would otherwise pick PRIMARY and read every CIN of each parent.
    //
    // A lbl search without ty uses (pi, not_cin) instead, so CINs are skipped per parent (see like_filter_without_ty).
    var skip_cin = like_filter_without_ty(query);
    var hint = facade.indexHint(skip_cin ? facade.notCinIndexName() : 'idx_lookup_pi_ty_ct');
    var skip_cin_where = skip_cin ? (' and ' + facade.notCinPredicate('r')) : '';

    // la does not force an index. la sorts with order by ct desc, ri desc limit N; a forced index makes MySQL pick ref access and sort with filesort. Without the hint the optimizer scans the index as a reverse range and the sort disappears. This also requires pi to be a constant, which is why la uses this batch path (pi IN) instead of a skeleton join.
    if (query.la != null) { hint = ''; }

    // No parent restriction means no forced index. Both candidate indexes start with pi; with ALL_PARENTS there is no pi predicate (where 1 = 1), so a forced index has no usable prefix and MySQL would fall back to a full table scan. Requests without ty (lbl only) also do better without the hint.
    if (parents === ALL_PARENTS) { hint = ''; }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    var lead = 'select ' + facade.optimizerHints([timeout]);

    // sza / szb / cty join cin when the values (cs / cnf) are not in lookup. The join key is (pi, ri); the optimizer joins through PRIMARY, so the cost is proportional to the number of candidates. An inner join is correct: resources without cs / cnf (containers etc.) are not subject to a size filter.
    var cin_join = needs_cin_join(query)
        ? ' join cin c on c.pi = r.pi and c.ri = r.ri' : '';

    // With a size filter the result is always ty=4 (cs / cnf exist only on cin). The predicate is explicit so the (pi, ty) index selects CINs only; without it the optimizer would consider every child of the skeleton and probe cin one by one. Decided by has_size_filter so the clause stays when the join goes away.
    var cin_ty = has_size_filter(query) ? " and r.ty = '4'" : '';

    // An empty list would produce the syntax error 'in ()'. The caller already prevents it, but the function is exported, so null is returned here as well ('nothing to run'). ALL_PARENTS is the exception: it means 'do not restrict parents', the opposite of 'no parents'.
    if (parents !== ALL_PARENTS && (!parents || parents.length === 0)) { return null; }

    var bindings = {};
    var slots = [];
    for (var i = 0; i < parents.length; i++) {
        bindings['p' + i] = parents[i];
        slots.push(':p' + i);
    }

    // Counting reads no columns; the index alone answers.
    var cols = (count_cap != null) ? '1' : 'r.*';

    // No parent restriction (ALL_PARENTS): a request for the whole tree under the CSEBase. The skeleton would return every node and pi in (...) would filter nothing; leaving the clause out lets the optimizer choose an index from the remaining conditions (ty etc.).
    var where_head = (parents === ALL_PARENTS)
        ? ' where 1 = 1'
        : ' where r.pi in (' + slots.join(', ') + ')';

    var sql = lead + cols + ' from lookup r' + hint + cin_join + '\n' +
        where_head + cin_ty + skip_cin_where + search.where;

    // limit / offset are literals; the caller computes them as integers (sanitize_discovery_query forces la / ofst / lim to integers).
    if (count_cap != null) {
        // Bounded count: without the inner limit every candidate would be scanned.
        sql = 'select count(*) as n from (' + sql +
              ' limit ' + Math.max(0, Math.floor(count_cap)) + ') t';
    }
    else {
        // la means 'the latest N'. ct has second resolution and ties are common, so ri breaks ties for a stable order. The index hint was dropped above, so the optimizer serves this sort as a reverse index scan.
        //
        // presearch_action fixes lvl=1 for la, so there is always a single parent and the order within the batch is the global order.
        if (query.la != null) { sql += ' order by r.ct desc, r.ri desc'; }
        sql += ' limit ' + Math.max(0, Math.floor(lim));
        if (ofst > 0) { sql += ' offset ' + Math.floor(ofst); }
    }

    // The filter's :qN bindings are merged in; parents use the p prefix, filters q, so names cannot collide.
    Object.keys(search.bindings).forEach(function (k) {
        bindings[k] = search.bindings[k];
    });

    return { sql: sql, bindings: bindings };
}
exports.build_children_sql = build_children_sql;

// The argument list is that of the former two-stage implementation; the caller (resource.js) and tests use this shape.
// pi_list / pi_index / skipped / cni / cur_d / loop_cnt / search_tid are no longer read.
//
// The callback is callback(code, info). On success info holds
//   { rows, limit, offset }   rows actually taken, the limit and the offset applied
// which the caller uses to decide whether the result was truncated and to compute the next offset
// (X-M2M-CTS / X-M2M-CTO).
//
// **rows is the count before select_spec_ri removes orphan rows.** The next offset must be what
// the DB actually skipped, so this value is used rather than the number of rows in the response;
// otherwise the client rereads as many rows as there were orphans on the next page.
//
// ── One path ──
// **Every request takes the batch path.** The 'Path selection' note in this file explains why there
// must be only one. The former single-statement path (build_descendant_sql) is gone, for three reasons:
//   · joining the skeleton makes pi non-constant, which means a filesort (over the 30-second limit on a large container).
//   · if the path differs per ofst page, the row order differs and rows are lost between pages.
//   · so a single query shape always takes the batch path. Bringing it back requires overturning these three first.
//
// Round trips on the batch path: one skeleton statement plus ceil(parents / batch size) children statements; a typical
// request takes two (three for ty=4 with cra when there are new cin, which adds the ancestor check). **Do not go back to one statement per parent.**
//
// ── Row order ──
// Within a batch, range access returns rows in pi ascending order. The order is
// **deterministic**, so no rows are lost.
//
// Paging stays consistent because every page takes **the same path**.
exports.search_lookup = function (connection, ri, query, cur_lim, pi_list, pi_index, found_Obj, skipped, cni, cur_d, loop_cnt, callback) {
    // Only parameters used as numbers are filtered; string values go out as bindings and are not escaped (see build_search_query).
    sanitize_discovery_query(query);

    var search = build_search_query(query);
    var max_lvl = descendant_max_lvl(query);
    var la_mode = (query.la != null);

    // Effective limit; with la, its value is the limit.
    var lim = parseInt(la_mode ? query.la : cur_lim, 10);
    if (isNaN(lim) || lim < 0) { lim = max_search_count; }

    var ofst = 0;
    if (query.ofst != null) {
        var o = parseInt(query.ofst, 10);
        if (!isNaN(o) && o > 0) { ofst = o; }
    }

    var info = {
        rows: 0, limit: lim, offset: ofst,
        // Whether CINs were excluded from this request. The caller reports it in the response and the log, so 'not found' can be told from 'not searched'.
        skippedCin: like_filter_without_ty(query)
    };

    // A combination that cannot have an answer does not touch the DB (size filter with a ty list that excludes 4; see size_filter_excludes_all).
    if (size_filter_excludes_all(query)) {
        return callback('200', info);
    }

    // The callback runs exactly once; the batch loop makes double calls easy.
    var settled = false;

    // Facade contract: failure is cb(true, errObj), the error object being the second argument (see run in mobius/db/index.js).
    function bail(res) {
        if (settled) { return; }
        settled = true;

        // A statement timeout is not a DB failure but 'this query cannot cover that range' and is logged separately. The typical shape is lbl like '%..%' without ty, where LIKE cannot use an index. Only the neutral code the adapter attaches is inspected.
        if (db_errors.isStatementTimeout(res)) {
            console.error('[search_lookup] statement timeout (' + DISCOVERY_TIMEOUT_MS +
                          'ms) ri=' + ri + ' query=' + JSON.stringify(query) +
                          ' — 대상을 좁히거나(더 깊은 경로) ty 를 함께 준다');
            // A timeout is reported as 400-67 (narrow the target or add ty), not as a 500 database error.
            return callback('400-67');
        }
        // A missing index makes every discovery fail because of force index (code upgraded without running the migration); the cause is reported directly. A fresh install gets the index from mobiusdb.sql.
        else if (db_errors.isMissingIndex(res)) {
            // The recovery command names no backend; migrate.js takes the backend as an optional argument and follows the configuration otherwise.
            console.error('[search_lookup] 인덱스가 없다: ' + db_errors.text(res) +
                          ' — node tools/migrate.js --check 로 확인하고 적용할 것');
        }
        else {
            console.error('[search_lookup] ' + db_errors.text(res));
        }
        return callback('500-1');
    }

    // ── Path selection ──
    // One query shape always takes the same path. ofst is consumed by the batch path itself (see next_batch below): both pages of a paging sequence must take the same path, or the row order differs and offset N skips different rows.
    //
    // la takes the batch path too: with a constant pi and no forced index the optimizer serves order by ct desc, ri desc as a reverse index range (build_children_sql). presearch_action fixes ty=4 / lvl=1 for la, so there is a single parent and the order within the batch is the global order.

    // Batch path from here. The offset is consumed batch by batch in next_batch below.
    var skip = ofst;
    var need = lim;
    var taken = 0;

    // The DB budget of one request is still DISCOVERY_TIMEOUT_MS. With 1 + N statements the remaining budget is passed to each, and exhausting it is treated like a statement timeout.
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

    // Result of the skeleton query; next_batch slices batches from it.
    var parents = [];

    // ── A request for everything under the CSEBase builds no skeleton ──
    //
    // The skeleton exists to restrict the search to a subtree; with the CSEBase as target there is nothing to restrict, and a parent list that filters nothing keeps `limit` from ending early when a selective filter is present. Without the parent list the same rows come from idx_lookup_ty.
    //
    // The only rows a parent list would exclude are orphans (resources whose parent was deleted), which belong to this CSE and are correctly reported at the root.
    //
    // lvl still needs the skeleton: depth is only known through sk_lvl.
    //
    // cra / crb still need it as well: dropping the parent restriction also drops idx_lookup_pi_ty_ct (pi, ty, ct), leaving idx_lookup_ty(ty) with ct filtered on rows. (ty=4 with cra takes only the containers with new cin as parents, build_new_cin_parents_sql.)
    //
    // A lbl request without ty still needs the skeleton for the same reason: the like_filter_without_ty path relies on idx_lookup_pi_notcin (pi, not_cin), whose leading column is pi.
    var root_ri = '/' + (global.usecsebase || '');
    var has_ct_bound = (query.cra != null) || (query.crb != null);
    var whole_tree = (ri === root_ri) && (max_lvl === null) &&
                     !has_ct_bound && !like_filter_without_ty(query);

    if (whole_tree) {
        // One statement without parent restriction. Batching exists to bound the IN list, and here there is no list.
        return fetch_batch(0, ALL_PARENTS);
    }

    if (only_new_cin(query)) { return find_new_cin_parents(); }

    var skel = build_skeleton_sql(ri, query, budget_left());
    facade.run(facade.raw(skel.sql, skel.bindings), connection, function (err, res) {
        if (err) { return bail(res); }

        // With lvl, nodes of the last level cannot be parents. The recursive guard s.sk_lvl < max_lvl already bounds the skeleton depth, so only one level is removed here.
        var srows = res || [];
        for (var i = 0; i < srows.length; i++) {
            if (max_lvl !== null && Number(srows[i].sk_lvl) > max_lvl) { continue; }
            parents.push(srows[i].sk_ri);
        }

        // No parents (unknown ri, or everything trimmed by lvl): nothing more to ask the DB.
        if (parents.length === 0) { return finish(); }

        next_batch(0);
    });

    // Takes as parents only the containers with a cin after cra (build_new_cin_parents_sql). The target itself is always included: it may be a container, and otherwise the children query only looks up one empty range.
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
        // The limit is filled: remaining batches are not sent (early exit).
        if (need === 0) { return finish(); }
        if (start >= parents.length) { return finish(); }

        // Almost no budget left: the server would abort a statement with such a small MAX_EXECUTION_TIME immediately, so the round trip is skipped.
        var left = budget_left();
        if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }

        var batch = parents.slice(start, start + batch_size);

        // ── Offset consumption ──
        // With a remaining offset, count this batch first (bounded by limit skip+1).
        //   count <= skip   the whole batch is skipped without fetching rows
        //   count >  skip   fetch this batch with skip rows skipped inside it
        // The bound is required; an unbounded count scans every candidate.
        if (skip > 0) {
            var cq = build_children_sql(batch, query, search, 0, left, 0, skip + 1);
            if (cq === null) { return finish(); }
            return facade.run(facade.raw(cq.sql, cq.bindings), connection,
                function (err, res) {
                    if (err) { return bail(res); }
                    var n = (res && res[0] && Number(res[0].n)) || 0;
                    if (n <= skip) {
                        // The whole batch is inside the offset; skip it without fetching rows.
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
            // The offset is used up in this batch; following batches start from the beginning.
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

    // The IN list is bound per element (whereIn), quoted per dialect. tbl comes from responder.typeRsrc (internal), and the builder quotes the identifier.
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
