'use strict';
// Hides the cin outside a container's limits (mni, mbs). A create never deletes: it inserts and raises the counters. What is outside the limits is not visible when read, and the periodic retention sweep removes it (purge_sweep in sql_action, purge here). The counters (cni, cbs) are physical counts that include hidden rows; the sweep selects containers by them.
//
// ── What is hidden ──
//
// Visible are the newest mni cin, as long as their cs added up from the newest does not exceed mbs. Anything older is hidden. The order is (ct, ri), the same as la and ol and as the index idx_lookup_pi_ty_ct (pi, ty, ct + PK ri). ct has a resolution of one second, so cin of the same second are ordered by ri.
//
// The boundary w = { ct, ri, cni, cbs }: rows whose (ct, ri) is at or below w are hidden. cni and cbs are the visible count and bytes. null means nothing is hidden (within the limits, limits unknown, or the counter is too high and the rows are within the limits).
//
// A hidden row stays hidden. A create only raises the boundary, and the two operations that lower it (an update that raises a limit, the delete of a visible cin) delete the hidden rows first (update_action and delete_action in resource.js). So deleting what is at or below the boundary never removes a visible row, whoever does it and whenever.
//
// ── Cost ──
//
// Within the limits no rows are read. Where the counters are already at hand (container retrieve, discovery) there is no query; elsewhere (retrieve of a cin) it is one cnt row by primary key. Over the limits, the smaller of the number to hide (k) and the number visible (win) is read:
//   k <= win  k rows from the oldest side: usually a container just over its limit
//   k > win   win rows from the newest side: a large container whose mni was lowered, or mni 0
// The oldest side trusts the counter. When there are fewer rows than expected it counts again from the newest side, which looks at rows only and is exact. la is decided without a boundary: the newest row is hidden only when mni < 1 or its cs alone exceeds mbs.
//
// ── Deleting (purge) ──
//
// The boundary is computed once and everything at or below it is deleted PURGE_CHUNK rows at a time. Two things guarantee that no visible row is deleted:
//   - With the counter triggers (026) a boundary from the oldest side is checked again in one statement (select_cin_upto_stats: counters, limits, and count and bytes up to the boundary in one snapshot), because a boundary counted over several statements can shift by what another purger deleted meanwhile. If the check fails, it counts again from the newest side.
//   - Without the triggers (the application counts) the counters change in a different statement than the rows, so only the newest side is used.
// Deleting hidden rows does not change what is visible, so the st of the parent is not raised. With the triggers the counters go down in the deleting statement itself; without them they are lowered by the number and cs of the rows actually deleted.

var db_sql = require('./sql_action');

var PAGE = 500;          // most rows one query reads while looking for the boundary
var PURGE_CHUNK = 10;    // rows deleted per statement, small so that locks are not held long

function num(v) {
    var x = parseInt(v, 10);
    return isFinite(x) ? x : NaN;
}

// Counters and limits as numbers, or null when a limit is unknown: nothing is hidden then (reading an unknown value as a limit of 0 would hide everything)
function counters_of(row) {
    if (!row) { return null; }
    var c = { cni: num(row.cni), cbs: num(row.cbs), mni: num(row.mni), mbs: num(row.mbs) };
    if (!isFinite(c.mni) || !isFinite(c.mbs)) { return null; }
    if (!isFinite(c.cni)) { c.cni = 0; }
    if (!isFinite(c.cbs)) { c.cbs = 0; }
    return c;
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

// From the newest side: the first row past mni rows or past mbs bytes is the boundary. Looks at rows only, so it is exact even when the counters are wrong.
function from_newest(conn, pi, c, win, tick, cb) {
    var v = 0, vb = 0, after = null, n = Math.min(win + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'desc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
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
function from_oldest(conn, pi, c, k, win, tick, cb) {
    var h = 0, hb = 0, after = null, n = Math.min(k + 1, PAGE);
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

// Computes the boundary from the counters c; opts.newest uses the newest side only. opts.onProgress is called for every page (PAGE) read, because with millions of hidden cin this takes minutes and the stall watch of the periodic jobs must not take it for a stall.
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

// Boundary of container pi: reads the counters (one cnt row by primary key) and, when over the limits, the rows.
function window(conn, pi, cb) {
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!over(c)) { return cb(null, null); }
        boundary(conn, pi, c, {}, cb);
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

// la: the newest cin. It is hidden only when mni is below 1 or its cs exceeds mbs, so no boundary is needed. parent is the request target row (the container); for anything else nothing is hidden.
function select_latest(conn, parent, out, cb) {
    db_sql.select_latest_resource(conn, parent, 0, out, function (code) {
        if (code !== '200' || String(parent.ty) !== '3' || out.length === 0) { return cb(code); }
        var c = counters_of(parent);
        if (c && (c.mni < 1 || (num(out[0].cs) || 0) > c.mbs)) { out.length = 0; }
        cb(code);
    });
}

// ol: the row after the boundary when over the limits, otherwise the oldest row.
function select_oldest(conn, parent, out, cb) {
    var child_ty = parseInt(parent.ty, 10) + 1;
    var c = (String(parent.ty) === '3') ? counters_of(parent) : null;
    if (!over(c)) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
    boundary(conn, parent.ri, c, {}, function (err, w) {
        if (err) {
            console.error('[cin_window] ol 경계 실패 ri=' + parent.ri + ' : ' + ((w && w.message) || w));
            return cb('500-1');
        }
        if (!w) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
        db_sql.select_oldest_after(conn, parent.ri, child_ty, w, out, cb);
    });
}

// Container representation: replaces cni and cbs with the visible values. No query when the container is within its limits.
function present(conn, row, cb) {
    var c = counters_of(row);
    if (!over(c)) { return cb(null); }
    boundary(conn, row.ri, c, {}, function (err, w) {
        if (err) { return cb(err, w); }
        if (w) { row.cni = w.cni; row.cbs = w.cbs; }
        cb(null);
    });
}

// Removes hidden cin from a discovery result (ri to row; key order is response order). With with_cnt the container rows in the result are corrected as well (rcn=4, 5 and 6 return attributes, fu=1 only addresses). The counters come from the container row when it is in the result, otherwise from one query. A boundary is computed only for containers over their limits. callback(err, { removed })
function filter_found(conn, found, with_cnt, cb) {
    var keys = Object.keys(found);
    var cins = {};       // pi → [ri]
    var targets = [];    // containers whose boundary is needed
    var counters = {};
    var missing = [];
    var removed = 0;

    keys.forEach(function (key) {
        var row = found[key];
        var ty = String(row.ty);
        if (ty === '4' && row.pi) {
            if (!cins[row.pi]) { cins[row.pi] = []; targets.push(row.pi); }
            cins[row.pi].push(key);
        }
        else if (ty === '3' && with_cnt && targets.indexOf(key) < 0) {
            targets.push(key);
        }
    });
    if (targets.length === 0) { return cb(null, { removed: 0 }); }

    targets.forEach(function (ri) {
        var row = found[ri];
        if (row && String(row.ty) === '3') { counters[ri] = counters_of(row); }
        else { missing.push(ri); }
    });

    function each(i) {
        if (i >= targets.length) { return cb(null, { removed: removed }); }
        var ri = targets[i];
        if (!over(counters[ri])) { return each(i + 1); }
        boundary(conn, ri, counters[ri], {}, function (err, w) {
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

    if (missing.length === 0) { return each(0); }
    db_sql.select_cnt_counters_in(conn, missing, function (err, rows) {
        if (err) { return cb(err, rows); }
        (rows || []).forEach(function (r) { counters[r.ri] = counters_of(r); });
        each(0);
    });
}

// Deletes everything at or below the boundary. Stops after the chunk that passes opts.budgetMs (done: false, the rest is left for the next call). opts.onProgress is called for every page of the boundary read and every chunk deleted. callback(err, { deleted, done })
function purge(conn, pi, opts, cb) {
    var o = opts || {};
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var t0 = Date.now();
    var by_trigger = !!global.cnt_counter_trigger;
    var tick = o.onProgress || no_tick;
    var deleted = 0;

    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!over(c)) { return cb(null, { deleted: 0, done: true }); }

        boundary(conn, pi, c, { newest: !by_trigger, onProgress: tick }, function (e1, w) {
            if (e1) { return cb(e1, w); }
            if (!w) { return cb(null, { deleted: 0, done: true }); }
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
                    if (!w2) { return cb(null, { deleted: 0, done: true }); }
                    go(w2);
                });
            });
        });
    });

    function go(w) {
        (function chunk() {
            take(w, function (err, n, full) {
                if (err) { return cb(err, n); }
                deleted += n;
                tick();
                if (!full) { return cb(null, { deleted: deleted, done: true }); }
                if (Date.now() - t0 > budget) { return cb(null, { deleted: deleted, done: false }); }
                chunk();
            });
        })();
    }

    // One chunk; callback(err, number deleted, whether the chunk was full)
    function take(w, callback) {
        if (by_trigger) {
            db_sql.delete_cin_upto(conn, pi, w, PURGE_CHUNK, function (err, n) {
                if (err) { return callback(err, n); }
                callback(null, n, n >= PURGE_CHUNK);
            });
            return;
        }
        db_sql.select_cin_upto(conn, pi, w, PURGE_CHUNK, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            var n = 0, bytes = 0;
            (function one(i) {
                if (i >= rows.length) {
                    if (n === 0) { return callback(null, 0, rows.length >= PURGE_CHUNK); }
                    // Subtract only what was actually deleted; affectedRows is 0 for a row another purger deleted first
                    return db_sql.decrement_cnt_counters(conn, pi, n, bytes, function (e2, r2) {
                        if (e2) {
                            console.error('[cin_window] 카운터 감산 실패 pi=' + pi + ' : ' + ((r2 && r2.message) || r2));
                        }
                        callback(null, n, rows.length >= PURGE_CHUNK);
                    });
                }
                db_sql.delete_cin_one(conn, rows[i].ri, function (e1, affected) {
                    if (e1) { return callback(e1, affected); }
                    if (affected) { n++; bytes += num(rows[i].cs) || 0; }
                    one(i + 1);
                });
            })(0);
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
exports.purge = purge;
