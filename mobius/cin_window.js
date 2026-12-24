'use strict';
// Hides the cin outside a container's limits (mni, mbs). A create never deletes: it inserts and raises the counters. What is outside the limits is not visible when read, and the periodic retention sweep deletes it (purge_sweep in sql_action, purge here). The counters (cni, cbs) are physical counts of cin rows that include hidden rows; the sweep picks the containers whose counters exceed the limits and those with a hiding boundary (cnt_hide).
//
// ── What is hidden ──
//
// Visible are the newest mni cin, as long as their cs added up from the newest does not exceed mbs. Anything older is hidden. The order is (ct, ri), the same as la and ol and as the index idx_lookup_pi_ty_ct (pi, ty, ct + PK ri). ct has a resolution of one second, so cin of the same second are ordered by ri.
//
// ── Hiding boundary b (table cnt_hide, migrations/031) ──
//
// A container can have one hiding boundary b = (ct, ri) with the count hn and the bytes hb of the cin left at or below it (one row per container). What is at or below b is hidden whatever the limits; the rules above (mni, mbs) apply only to the cin newer than b. Their count and bytes are cni - hn and cbs - hb, never below 0 (a wrong hn does not make them negative). This gives the same visible range as deleting everything at or below b first and then applying the limits, because the visible range is one run from the newest. An unknown limit (not a number) hides nothing by itself, but what is at or below b is still hidden.
//
// The boundary w = { ct, ri, cni, cbs }: rows whose (ct, ri) is at or below w are hidden. cni and cbs are the visible count and bytes. The boundary in effect, E, is the one computed above b when there is one, otherwise b (edge_of). null means nothing is hidden (no b and within the limits, limits unknown, or the counter is too high and the rows are within the limits).
//
// A hidden row stays hidden. A create only raises the boundary, and the two operations that lower it (an update that raises a limit, the delete of a visible cin) do not delete the hidden rows: they store the boundary in effect at that moment as b (freeze). So deleting what is at or below the boundary never removes a visible row, whoever does it and whenever.
//
// b is read from the DB by this file and is not carried on the resource row. The row reaches this file through makeObject and JSON copies: a field lost in one of them would give a wrong count without an error, and a field that is carried would leak into responses and notifications.
//
// ── Cost ──
//
// Within the limits no cin rows are read. The counters, the limits and b are one primary-key row of cnt and cnt_hide: a cin retrieve, the container representation and ol read select_cni_parent (cnt_hide by LEFT JOIN) once, la reads cnt_hide once, and discovery reads cnt_hide once for the containers in the result (select_cnt_counters_in brings b along for parents that are not in the result). The container representation reads again even when the row has its counters, because b is not on the row. Over the limits, the smaller of the number to hide (k) and the number visible (win) among the cin newer than b is read:
//   k <= win  k rows from the oldest side, starting after b: usually a container just over its limit
//   k > win   win rows from the newest side: a large container whose mni was lowered, or mni 0. Stops at b (nothing above b is to be hidden; E is b)
// The oldest side trusts the counter. When there are fewer rows than expected it counts again from the newest side, which looks at rows only and is exact. When E is b the visible count is the counter (cni - hn); a wrong hn makes it wrong by as much until the sweep has deleted everything at or below b and the boundary is gone. la is decided without a boundary: the newest row is hidden only when it is at or below b, when mni < 1, or when its cs alone exceeds mbs.
//
// ── Deleting (purge) ──
//
// Hidden cin are deleted only by the periodic sweep (purge_sweep in sql_action → delete_oldest → here); the request path never calls it. It runs in two stages, one transaction per chunk of PURGE_CHUNK rows. Each chunk first locks the lookup row of the container: freeze, which stores the boundary, and a cin create (the trigger of 029) lock the same row, so the boundary does not change while a chunk deletes. The lock order is lookup → cnt → cnt_hide (the rule of 029, the same as freeze and the container delete).
//
//   Stage 1, when there is a b: deletes what is at or below b, oldest first. Each chunk reads the cnt_hide row again under the lock, reads PURGE_CHUNK rows (ri, cs) at or below b, deletes them by ri and lowers hn and hb by the count and bytes of the deleted rows that had a cin row (without the triggers cni and cbs as well, first, in the same transaction). Orphan lookup rows without a cin row are deleted but not counted: the counters and hn count cin rows (remove). Only this stage deletes at or below b; if stage 2 did, it would delete without lowering hn and the visible count would be wrong by as much. When fewer than PURGE_CHUNK rows are read, nothing is left at or below b: the same transaction deletes the cnt_hide row and stage 2 follows. The row is deleted even when hn is off, so that error goes away with the boundary.
//   Stage 2, when there is no b: computes the boundary in effect w once and deletes what is at or below it, PURGE_CHUNK rows at a time. Each chunk checks under the lock that there is still no cnt_hide row; if one of the two operations (a limit update, a cin delete) stored a boundary meanwhile, it writes nothing and stops (done: false; the next round starts with stage 1).
//     Rows are deleted as in stage 1: PURGE_CHUNK rows at or below w are picked with a non-locking read and deleted one by one by ri, and only the cin rows actually deleted are counted (the same code in both modes). A range DELETE waited on uncommitted cin of the same second beyond w and deadlocked with the create (see take).
//     Two things guarantee that what is deleted is not a visible row:
//   - With the counter triggers (026) a boundary from the oldest side is checked again in one statement (select_cin_upto_stats: counters, limits, and count and bytes up to the boundary in one snapshot), because a boundary counted over several statements can shift by what another purger deleted meanwhile, and a shifted w points at visible rows. If the check fails, it counts again from the newest side.
//   - Without the triggers (the application counts) the counters change in a different statement than the rows and can disagree even within one statement, so only the newest side is used.
// Deleting hidden rows does not change what is visible, so the st of the parent is not raised (the create that hid them already raised it). With the triggers the counters go down in the deleting statement itself (only for a lookup row with a cin row); without them they are lowered by the number and cs of the cin rows actually deleted.
// A failure inside a chunk rolls the chunk back and is passed up: on a deadlock MySQL has already rolled back the whole transaction, so swallowing the error and committing would leave the deleted rows and the lowered counters apart.

var db_sql = require('./sql_action');
var db = require('./db');

var PAGE = 500;          // most rows one query reads while looking for the boundary
var PURGE_CHUNK = 10;    // rows deleted per chunk (one transaction), few so that locks are not held long

function num(v) {
    var x = parseInt(v, 10);
    return isFinite(x) ? x : NaN;
}

// Count: 0 when not a number or below 0. On SQLite cni, cbs, hn and hb are TEXT and arrive as strings.
function count(v) {
    var x = num(v);
    return (x > 0) ? x : 0;
}

// Hiding boundary b: { ct, ri, hn, hb } or null. ri is that of the cin at b, not of the container.
function hide_of(ct, ri, hn, hb) {
    if (ct == null || ri == null) { return null; }
    return { ct: String(ct), ri: String(ri), hn: count(hn), hb: count(hb) };
}

// A cnt_hide row as b: the row's ri is the container, and the cin at b is cri
function hide_of_row(r) {
    return r ? hide_of(r.ct, r.cri, r.hn, r.hb) : null;
}

// Counters, limits and b as numbers. c = { pcni, pcbs, cni, cbs, mni, mbs, h }
//   pcni, pcbs  stored physical counts (hidden cin included; 0 when not a number)
//   h           b, from row.hct and row.hri (the LEFT JOIN of select_cni_parent and select_cnt_counters_in), or passed as h when read separately
//   cni, cbs    count and bytes of the cin newer than b = max(0, pcni - hn), max(0, pcbs - hb); the limits and the boundary are judged by these
//   mni, mbs    Infinity when not a number: an unknown limit hides nothing (reading an unknown value as a limit of 0 would hide everything).
//               Not null, because what is at or below b must still be hidden
function counters_of(row, h) {
    if (!row) { return null; }
    if (h === undefined) { h = hide_of(row.hct, row.hri, row.hn, row.hb); }
    var pcni = count(row.cni), pcbs = count(row.cbs);
    var mni = num(row.mni), mbs = num(row.mbs);
    return {
        pcni: pcni,
        pcbs: pcbs,
        cni: Math.max(0, pcni - (h ? h.hn : 0)),
        cbs: Math.max(0, pcbs - (h ? h.hb : 0)),
        mni: isFinite(mni) ? mni : Infinity,
        mbs: isFinite(mbs) ? mbs : Infinity,
        h: h
    };
}

function over(c) {
    return !!c && (c.cni > c.mni || c.cbs > c.mbs);
}

// Whether the row is at or below the boundary, in (ct, ri) order. ct is YYYYMMDDTHHmmss, so string order is time order.
function hidden(w, row) {
    if (!w || !row) { return false; }
    var ct = String(row.ct);
    return ct < w.ct || (ct === w.ct && String(row.ri) <= w.ri);
}

function edge(row) {
    return { ct: String(row.ct), ri: String(row.ri) };
}

// From the newest side: the first row past mni rows or past mbs bytes, counting from the newest, is the boundary. Looks at rows only, so it is exact even when the counters are wrong.
// Reaching b means every cin newer than b was counted without passing the limits, so nothing above b is to be hidden (null; the boundary in effect is b).
function from_newest(conn, pi, c, win, tick, cb) {
    var v = 0, vb = 0, after = null, n = Math.min(win + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'desc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                if (hidden(c.h, rows[i])) { return cb(null, null); }
                var cs = num(rows[i].cs) || 0;
                if (v + 1 > c.mni || vb + cs > c.mbs) {
                    var w = edge(rows[i]);
                    w.cni = v; w.cbs = vb; w.side = 'desc';
                    return cb(null, w);
                }
                v++; vb += cs;
            }
            if (rows.length < n) { return cb(null, null); }   // counted everything without passing the limits: nothing is hidden
            after = edge(rows[rows.length - 1]);
            n = PAGE;
            page();
        });
    })();
}

// From the oldest side: the row that completes the number to hide (remaining count <= mni, remaining bytes <= mbs) is the boundary. Trusts the counters.
// With b, reading starts after b: c.cni and c.cbs count only the cin newer than b, so counting rows at or below b would set the boundary too early by as many rows.
function from_oldest(conn, pi, c, k, win, tick, cb) {
    var h = 0, hb = 0, after = c.h ? edge(c.h) : null, n = Math.min(k + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'asc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                h++; hb += num(rows[i].cs) || 0;
                if (c.cni - h <= c.mni && c.cbs - hb <= c.mbs) {
                    var w = edge(rows[i]);
                    w.cni = c.cni - h; w.cbs = c.cbs - hb; w.side = 'asc'; w.cs = num(rows[i].cs) || 0;
                    return cb(null, w);
                }
            }
            if (rows.length < n) { return from_newest(conn, pi, c, win, tick, cb); }   // fewer rows than expected: the counter is too high
            after = edge(rows[rows.length - 1]);
            n = PAGE;
            page();
        });
    })();
}

function no_tick() { }

// Computes the boundary among the cin newer than b from the counters c (null when nothing above b is to be hidden). opts.newest uses the newest side only.
// opts.onProgress is called for every page (PAGE) read, because with millions of hidden cin this takes minutes and the stall watch of the periodic jobs must not take it for stuck.
function boundary(conn, pi, c, opts, cb) {
    if (!over(c)) { return cb(null, null); }
    var tick = (opts && opts.onProgress) || no_tick;
    var k_cnt = Math.max(0, c.cni - c.mni);
    var k_b = 0;
    if (c.cbs > c.mbs) {
        var avg = (c.cni > 0) ? c.cbs / c.cni : 1;
        k_b = (avg > 0) ? Math.ceil((c.cbs - c.mbs) / avg) : c.cni;
    }
    var k = Math.max(k_cnt, k_b);
    var win = Math.max(0, c.cni - k);
    if (!(opts && opts.newest) && k <= win) { return from_oldest(conn, pi, c, k, win, tick, cb); }
    from_newest(conn, pi, c, win, tick, cb);
}

// The boundary in effect E: the one computed above b when there is one, otherwise b (the visible count is then the counter of the cin newer than b), or null when there is no b either.
function edge_of(conn, pi, c, opts, cb) {
    if (!c) { return cb(null, null); }
    boundary(conn, pi, c, opts, function (err, w) {
        if (err) { return cb(err, w); }
        if (w) { return cb(null, w); }
        if (c.h) { return cb(null, { ct: c.h.ct, ri: c.h.ri, cni: c.cni, cbs: c.cbs, side: 'stored' }); }
        cb(null, null);
    });
}

// Boundary in effect of container pi: reads the counters and b (one primary-key row of cnt and cnt_hide) and, when over the limits, the rows.
function window(conn, pi, cb) {
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        edge_of(conn, pi, counters_of(rows && rows[0]), {}, cb);
    });
}

// Whether the request target (the row from the target lookup in app.js) is a hidden cin. Not asked for other types.
function target_hidden(conn, row, cb) {
    if (!row || String(row.ty) !== '4') { return cb(null, false); }
    window(conn, row.pi, function (err, w) {
        if (err) { return cb(err, w); }
        cb(null, hidden(w, row));
    });
}

// la: the newest cin. It is hidden only when it is at or below b, when mni is below 1, or when its cs exceeds mbs, so no boundary is computed.
// Only b is read, once, from cnt_hide. parent is the request target row (the container); for anything else nothing is hidden.
function select_latest(conn, parent, out, cb) {
    db_sql.select_latest_resource(conn, parent, 0, out, function (code) {
        if (code !== '200' || String(parent.ty) !== '3' || out.length === 0) { return cb(code); }
        db_sql.select_cnt_hide_in(conn, [parent.ri], function (err, rows) {
            if (err) {
                console.error('[cin_window] la 경계 읽기 실패 ri=' + parent.ri + ' : ' + ((rows && rows.message) || rows));
                return cb('500-1');
            }
            var h = hide_of_row(rows && rows[0]);
            var c = counters_of(parent, h);
            if (hidden(h, out[0]) || c.mni < 1 || (num(out[0].cs) || 0) > c.mbs) { out.length = 0; }
            cb(code);
        });
    });
}

// ol: the row after the boundary in effect when there is one, otherwise the oldest row. For a container the counters and b are read again (b is not on the row).
function select_oldest(conn, parent, out, cb) {
    var child_ty = parseInt(parent.ty, 10) + 1;
    if (String(parent.ty) !== '3') { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
    function failed(r) {
        console.error('[cin_window] ol 경계 실패 ri=' + parent.ri + ' : ' + ((r && r.message) || r));
        cb('500-1');
    }
    db_sql.select_cni_parent(conn, parent.ri, function (err, rows) {
        if (err) { return failed(rows); }
        edge_of(conn, parent.ri, counters_of(rows && rows[0]), {}, function (e2, w) {
            if (e2) { return failed(w); }
            if (!w) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
            db_sql.select_oldest_after(conn, parent.ri, child_ty, w, out, cb);
        });
    });
}

// Container representation: replaces cni and cbs with the visible values. The counters on the row are not used; select_cni_parent reads them again, because b is not on the row (it is not carried there, see the header). Without a boundary in effect the row is left as it is (the stored values are the visible ones).
function present(conn, row, cb) {
    db_sql.select_cni_parent(conn, row.ri, function (err, rows) {
        if (err) { return cb(err, rows); }
        edge_of(conn, row.ri, counters_of(rows && rows[0]), {}, function (e2, w) {
            if (e2) { return cb(e2, w); }
            if (w) { row.cni = w.cni; row.cbs = w.cbs; }
            cb(null);
        });
    });
}

// Removes hidden cin from a discovery result (ri to row; key order is response order). With with_cnt the container rows in the result are corrected as well (rcn=4, 5 and 6 return attributes, fu=1 only addresses). A parent container in the result gets b, read from cnt_hide for all of them at once, added to its counters; for a parent not in the result the counters and b are read in one query (select_cnt_counters_in). Only containers over their limits or with b need a boundary. callback(err, { removed })
function filter_found(conn, found, with_cnt, cb) {
    var keys = Object.keys(found);
    var cins = {};       // pi → [ri]
    var targets = [];    // containers whose boundary is needed, each once (a container listed before its own cin would be added by both branches)
    var is_target = {};
    var counters = {};
    var in_result = [];  // containers in the result: only b is read
    var missing = [];    // parents not in the result: counters and b are read
    var removed = 0;

    function add_target(ri) {
        if (is_target[ri]) { return; }
        is_target[ri] = true;
        targets.push(ri);
    }

    keys.forEach(function (key) {
        var row = found[key];
        var ty = String(row.ty);
        if (ty === '4' && row.pi) {
            if (!cins[row.pi]) { cins[row.pi] = []; }
            cins[row.pi].push(key);
            add_target(row.pi);
        }
        else if (ty === '3' && with_cnt) {
            add_target(key);
        }
    });
    if (targets.length === 0) { return cb(null, { removed: 0 }); }

    targets.forEach(function (ri) {
        var row = found[ri];
        if (row && String(row.ty) === '3') { in_result.push(ri); }
        else { missing.push(ri); }
    });

    function each(i) {
        if (i >= targets.length) { return cb(null, { removed: removed }); }
        var ri = targets[i];
        var c = counters[ri];
        if (!c || (!over(c) && !c.h)) { return each(i + 1); }   // within the limits and no b: nothing is hidden
        edge_of(conn, ri, c, {}, function (err, w) {
            if (err) { return cb(err, w); }
            if (w) {
                (cins[ri] || []).forEach(function (key) {
                    if (hidden(w, found[key])) { delete found[key]; removed++; }
                });
                if (with_cnt && found[ri] && String(found[ri].ty) === '3') {
                    found[ri].cni = w.cni;
                    found[ri].cbs = w.cbs;
                }
            }
            each(i + 1);
        });
    }

    function read_in_result(next) {
        if (in_result.length === 0) { return next(); }
        db_sql.select_cnt_hide_in(conn, in_result, function (err, rows) {
            if (err) { return cb(err, rows); }
            var hides = {};
            (rows || []).forEach(function (r) { hides[r.ri] = hide_of_row(r); });
            in_result.forEach(function (ri) { counters[ri] = counters_of(found[ri], hides[ri] || null); });
            next();
        });
    }

    function read_missing(next) {
        if (missing.length === 0) { return next(); }
        db_sql.select_cnt_counters_in(conn, missing, function (err, rows) {
            if (err) { return cb(err, rows); }
            (rows || []).forEach(function (r) { counters[r.ri] = counters_of(r); });
            next();
        });
    }

    read_in_result(function () { read_missing(function () { each(0); }); });
}

// Marks that the target seen under the lock was a hidden cin; used as the result that rolls the transaction back. A single object of this module, so it is told apart from finish(true, error) (an object shaped like an error would read as a rolled-back failure).
var HIDDEN = {};

// The transaction of the two operations that lower the boundary (a container update whose body has mni or mbs, the delete of a cin). Hidden cin are not deleted: the boundary in effect at that moment is stored as b, and act(t, done) then does the write of the operation in the same transaction.
//   1. Locks the lookup row of container pi. A cin create locks the parent lookup row through the trigger (029), so it waits while the boundary is computed and written. Without the lock, a cin created after the boundary is computed could push one more cin past the limits, and a later delete would make it visible again.
//      lookup comes first: when the lookup, cnt and cnt_hide rows of one container are locked together, lookup is locked first (migrations/029, because a container delete goes lookup → CASCADE). The cnt and cnt_hide writes of the upsert and of act come after it.
//   2. Reads the counters, the limits and b (select_cni_parent) and computes the boundary in effect E from the limits now in the DB; for an update that is before the new limits are written.
//   3. When target (the { ct, ri } of the cin to delete) is at or below E, rolls back and calls cb(null, { hidden: true }). The target lookup ran before the lock, so a cin created meanwhile can push the target out of the limits. A hidden cin is as good as absent, so nothing is written (the caller answers 404).
//      Deleting it anyway would remove a cin counted in hn, and the visible count would be off by one until the boundary is cleared.
//   4. When E is a newly computed boundary (newer than the stored b), writes it to cnt_hide; hn and hb are everything not visible (cni and cbs are physical counts down to b). When E is b or there is none, nothing is written (an existing row stays; nothing new is hidden).
//   5. act: on failure the boundary is rolled back too. On success commits and calls cb(null, { hidden: false, res })
//      act finishes every write that changes the counters here: the boundary of step 2 counts the oldest side by the counters, so a gap between the commit and the counter update would let a freeze in that gap hide one more. A cin delete removes the row and updates the parent (update_parent_by_delete) inside act (delete_action in resource.js).
// A failure calls cb(err, detail), and nothing is left behind.
function freeze(conn, pi, target, act, cb) {
    db.transaction(conn, function (t, finish) {
        db_sql.lock_lookup_row(t, pi, function (e0, r0) {
            if (e0) { return finish(true, r0); }
            db_sql.select_cni_parent(t, pi, function (e1, rows) {
                if (e1) { return finish(true, rows); }
                var c = counters_of(rows && rows[0]);
                edge_of(t, pi, c, {}, function (e2, E) {
                    if (e2) { return finish(true, E); }
                    if (target && hidden(E, target)) { return finish(true, HIDDEN); }
                    if (!E || E.side === 'stored') { return act(t, finish); }
                    db_sql.upsert_cnt_hide(t, pi, { ct: E.ct, ri: E.ri },
                        Math.max(0, c.pcni - E.cni), Math.max(0, c.pcbs - E.cbs), function (e3, r3) {
                            if (e3) { return finish(true, r3); }
                            act(t, finish);
                        });
                });
            });
        });
    }, function (err, result) {
        if (err && result === HIDDEN) { return cb(null, { hidden: true }); }
        if (err) { return cb(err, result); }
        cb(null, { hidden: false, res: result });
    });
}

// Deletes what is at or below the boundary (header, Deleting: stage 1 at or below b, stage 2 at or below the boundary in effect when there is no b). Stops after the chunk that passes opts.budgetMs (done: false; the rest is left for the next round). A boundary that appears during stage 2 also stops it with done: false.
// opts.onProgress is called for every page of the boundary read and every chunk deleted. callback(err, { deleted, done })
function purge(conn, pi, opts, cb) {
    var o = opts || {};
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var t0 = Date.now();
    var by_trigger = !!global.cnt_counter_trigger;
    var tick = o.onProgress || no_tick;
    var deleted = 0;

    function out_of_budget() { return Date.now() - t0 > budget; }

    // Whether there is a b is read with the counters (the LEFT JOIN of select_cni_parent), so a container without b (most of those over their limits) does not open the stage 1 transaction. Stage 1 reads it again under the lock for every chunk, so the b seen here may be stale.
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!c || !c.h) { return above(c); }
        below(function () {
            // Stage 1 lowered the counters by what it deleted: read them again
            db_sql.select_cni_parent(conn, pi, function (e2, rows2) {
                if (e2) { return cb(e2, rows2); }
                above(counters_of(rows2 && rows2[0]));
            });
        });
    });

    // Stage 1: at or below b, oldest first. next() when nothing is left at or below b and the boundary row was deleted
    function below(next) {
        (function chunk() {
            db.transaction(conn, function (t, finish) {
                db_sql.lock_lookup_row(t, pi, function (e0, r0) {
                    if (e0) { return finish(true, r0); }
                    db_sql.select_cnt_hide_in(t, [pi], function (e1, hrows) {
                        if (e1) { return finish(true, hrows); }
                        var h = hide_of_row(hrows && hrows[0]);
                        if (!h) { return finish(null, { n: 0, last: true }); }   // gone meanwhile: on to stage 2
                        db_sql.select_cin_upto(t, pi, { ct: h.ct, ri: h.ri }, PURGE_CHUNK, function (e2, crows) {
                            if (e2) { return finish(true, crows); }
                            crows = crows || [];
                            remove(t, crows, function (e3, r) {
                                if (e3) { return finish(true, r); }
                                lower(t, r.n, r.bytes, true, function (e4, r4) {
                                    if (e4) { return finish(true, r4); }
                                    if (crows.length >= PURGE_CHUNK) { return finish(null, { n: r.rows, last: false }); }
                                    // Nothing is left at or below b: delete the row even when hn is off and not 0
                                    db_sql.delete_cnt_hide(t, pi, function (e5, r5) {
                                        if (e5) { return finish(true, r5); }
                                        finish(null, { n: r.rows, last: true });
                                    });
                                });
                            });
                        });
                    });
                });
            }, function (err, res) {
                if (err) { return cb(err, res); }
                deleted += res.n;
                tick();
                if (out_of_budget()) { return cb(null, { deleted: deleted, done: false }); }
                if (res.last) { return next(); }
                chunk();
            });
        })();
    }

    // Stage 2: at or below the boundary in effect, when there is no b. c is the counters, limits and b (select_cni_parent)
    function above(c) {
        // A boundary was stored after stage 1 finished: the next round starts with stage 1. The check in every chunk (take) would catch it too, but this stops before the boundary is computed
        if (c && c.h) { return cb(null, { deleted: deleted, done: false }); }
        if (!over(c)) { return cb(null, { deleted: deleted, done: true }); }

        boundary(conn, pi, c, { newest: !by_trigger, onProgress: tick }, function (e1, w) {
            if (e1) { return cb(e1, w); }
            if (!w) { return cb(null, { deleted: deleted, done: true }); }
            if (w.side !== 'asc') { return go(w); }

            // A boundary from the oldest side was counted over several statements; check it again in one
            db_sql.select_cin_upto_stats(conn, pi, w, function (e2, srows) {
                if (e2) { return cb(e2, srows); }
                var s = srows && srows[0];
                var sc = counters_of(s);
                var ok = !!sc && ((sc.cni - (num(s.n_le) || 0)) >= sc.mni ||
                                  (sc.cbs - (num(s.s_le) || 0) + w.cs) > sc.mbs);
                if (ok) { return go(w); }
                boundary(conn, pi, sc || c, { newest: true, onProgress: tick }, function (e3, w2) {
                    if (e3) { return cb(e3, w2); }
                    if (!w2) { return cb(null, { deleted: deleted, done: true }); }
                    go(w2);
                });
            });
        });
    }

    function go(w) {
        (function chunk() {
            take(w, function (err, res) {
                if (err) { return cb(err, res); }
                deleted += res.n;
                tick();
                if (res.stop) { return cb(null, { deleted: deleted, done: false }); }
                if (!res.full) { return cb(null, { deleted: deleted, done: true }); }
                if (out_of_budget()) { return cb(null, { deleted: deleted, done: false }); }
                chunk();
            });
        })();
    }

    // One chunk of stage 2, one transaction. callback(err, { n: lookup rows deleted, full: whether the chunk was full, stop: a boundary appeared and the purge stops })
    // When a boundary appeared nothing is written and the transaction commits (there is nothing to roll back).
    // As in stage 1, rows at or below w are picked with a non-locking read (select_cin_upto) and deleted one by one; both modes are the same. A range DELETE (one statement up to the boundary, order by ct, ri, limit) locks the record after w to find its end; when the lookup row of an uncommitted cin of the same second sits there, it waits for it, while the cin insert trigger of that create waits for the container lookup row this chunk holds: a deadlock. A non-locking read does not see uncommitted rows, and a delete by ri locks only that row.
    function take(w, callback) {
        db.transaction(conn, function (t, finish) {
            db_sql.lock_lookup_row(t, pi, function (e0, r0) {
                if (e0) { return finish(true, r0); }
                db_sql.select_cnt_hide_in(t, [pi], function (e1, hrows) {
                    if (e1) { return finish(true, hrows); }
                    if (hrows && hrows.length) { return finish(null, { n: 0, stop: true }); }
                    db_sql.select_cin_upto(t, pi, w, PURGE_CHUNK, function (e2, crows) {
                        if (e2) { return finish(true, crows); }
                        crows = crows || [];
                        remove(t, crows, function (e3, r) {
                            if (e3) { return finish(true, r); }
                            lower(t, r.n, r.bytes, false, function (e4, r4) {
                                if (e4) { return finish(true, r4); }
                                finish(null, { n: r.rows, full: crows.length >= PURGE_CHUNK });
                            });
                        });
                    });
                });
            });
        }, callback);
    }

    // Deletes rows (ri, cs) one by one. callback(err, { rows: lookup rows actually deleted, n, bytes: count and bytes of those that had a cin row }). A row another purger deleted first has affectedRows 0 and is not counted.
    // The picked rows can include lookup rows without a cin row (orphans left by failed creates of older versions). They are deleted too (what is at or below the boundary is hidden anyway) but not added to n and bytes, because the counters cni, cbs and hn, hb count cin rows (the trigger lowers only for a lookup row with a cin row, and freeze counts hn from cin). Counting them would leave hn below the cin left at or below b, so a freeze in between would hide visible cin above b, and on a server without the triggers the counters would fall below the real cin. Whether a row has a cin row is asked for the whole chunk in one statement before deleting (select_cin_ri_in, a non-locking read); the picked rows are committed, so no cin row appears for them meanwhile (a create inserts lookup and cin in one transaction).
    function remove(t, rows, callback) {
        var out = { rows: 0, n: 0, bytes: 0 };
        if (rows.length === 0) { return callback(null, out); }
        db_sql.select_cin_ri_in(t, rows.map(function (r) { return r.ri; }), function (e0, crows) {
            if (e0) { return callback(e0, crows); }
            var has = Object.create(null);
            (crows || []).forEach(function (r) { has[r.ri] = true; });
            (function one(i) {
                if (i >= rows.length) { return callback(null, out); }
                db_sql.delete_cin_one(t, rows[i].ri, function (e1, affected) {
                    if (e1) { return callback(e1, affected); }
                    if (affected) {
                        out.rows++;
                        if (has[rows[i].ri]) { out.n++; out.bytes += num(rows[i].cs) || 0; }
                    }
                    one(i + 1);
                });
            })(0);
        });
    }

    // Lowers by what was deleted: cni and cbs first when there are no triggers (with the triggers the deleting statement already lowered them), then hn and hb when rows at or below b were deleted. cnt before cnt_hide follows the lock order (header). Nothing is written when nothing was actually deleted.
    function lower(t, n, bytes, hide, callback) {
        if (n === 0) { return callback(null); }
        function hn_hb() {
            if (!hide) { return callback(null); }
            db_sql.reduce_cnt_hide(t, pi, n, bytes, callback);
        }
        if (by_trigger) { return hn_hb(); }
        db_sql.decrement_cnt_counters(t, pi, n, bytes, function (e, r) {
            if (e) { return callback(e, r); }
            hn_hb();
        });
    }
}

exports.PAGE = PAGE;
exports.PURGE_CHUNK = PURGE_CHUNK;
exports.over = over;
exports.hidden = hidden;
exports.window = window;
exports.target_hidden = target_hidden;
exports.select_latest = select_latest;
exports.select_oldest = select_oldest;
exports.present = present;
exports.filter_found = filter_found;
exports.freeze = freeze;
exports.purge = purge;
