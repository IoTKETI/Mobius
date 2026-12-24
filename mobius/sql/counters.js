// counters: container counters (cni, cbs), reconcile, retention sweep, cins over the limit, parent st.
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Other functions of the module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

var common = require('./common');
var keyset = common.keyset;

// Returns the container's current cni / cbs / st from the stored counters. Read-only.
//
// An update that lowers mni deletes nothing: the cin outside the limits are hidden when read (mobius/cin_window.js) and removed by the sweep. An update that raises a limit deletes the hidden cin first (update_action in resource.js), otherwise they would become visible again.
//
// Drift of the stored values is corrected by reconcile_cnt_counters.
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

// At or below the boundary w: (ct, ri) <= (w.ct, w.ri). These are the hidden cin.
function upto(qb, w) {
    return qb.andWhere(function () {
        this.where('ct', '<', w.ct).orWhere(function () {
            this.where('ct', w.ct).andWhere('ri', '<=', w.ri);
        });
    });
}


// Deletes the hidden children (outside the limits) of one container. Called only by the periodic purge_sweep.
//
// Order: measure, correct the drift, purge. The stored values (cnt.cni/cbs) never decide whether to delete: they can exceed the real count (without the counter triggers, 026, delete_lookup_et and delete_descendants_background do not decrement; with them, drift from before may remain), and the purge counts the oldest side by the counter, so an inflated one would make visible cin look hidden. A lookup delete cascades to the cin body and cannot be undone.
//
// The measurement reads only the cin_ri_idx(pi, ri, cs) covering index.
//
// No transaction and no row lock: only rows at or below the boundary of cin_window are deleted, and a hidden row stays hidden, so a worker purging the same container at the same time never removes a visible row. The counters are lowered by the trigger (026) or by the number of rows actually deleted.
//
// budgetMs is the time for this container; after the chunk that passes it the rest is left for the next round, so one large backlog does not hold up the other containers.
function delete_oldest(connection, obj, budgetMs, onProgress, callback) {
    var del_id = 'delete_oldest ' + obj.ri + ' - ' + require('shortid').generate() + '';
    console.time(del_id);

    var mni = parseInt(obj.mni, 10);
    var mbs = parseInt(obj.mbs, 10);

    function done(err, n) {
        console.timeEnd(del_id);
        callback(err, n);
    }

    // Unknown limits delete nothing: without a limit 'excess' is undefined. mni / mbs that are NULL or not numbers become NaN and take this path.
    if (!isFinite(mni) || !isFinite(mbs)) {
        console.error('[delete_oldest] 한도를 모른다 — 지우지 않는다 ri=' + obj.ri +
                      ' mni=' + obj.mni + ' mbs=' + obj.mbs);
        return done(null, 0);
    }

    // With the counter triggers (026) absolute values are not written: the triggers have also counted the cin that came and went between the measurement and the assignment. The stored value and the measurement are read in one statement and only the difference is added, as in the reconcile.
    var by_trigger = !!global.cnt_counter_trigger;

    // 1) Measure.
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

    // 2) If the stored values disagree, fix them from the measurement (drift self-healing).
    function fix(actual_cni, actual_cbs, snap, cb) {
        if (by_trigger) {
            if (snap.d_cni === 0 && snap.d_cbs === 0) { return cb(); }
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
        // Without the triggers, absolute values are written; only the periodic job process runs this path. An increment of a worker landing between the measurement and the assignment is overwritten, and the reconcile (at boot and once a day) corrects it.
        facade.run(facade.k('cnt')
            .update({ cni: actual_cni, cbs: actual_cbs })
            .where({ ri: obj.ri })
            .andWhere(function () {
                this.whereNot('cni', actual_cni).orWhereNot('cbs', actual_cbs);
            }), connection, function (eh, rh) {
            if (eh) {
                // If the correction fails the stored value stays inflated and select_over_limit picks this container again on the next sweep; logged so the cause can be seen.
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
            // 3) Within the limits by measurement: delete nothing.
            if (actual_cni <= mni && actual_cbs <= mbs) { return done(null, 0); }

            // 4) Delete only what is hidden (at or below the boundary). Required here to avoid a circular require: cin_window requires this file.
            require('../cin_window').purge(connection, obj.ri, { budgetMs: budgetMs, onProgress: onProgress }, function (e, r) {
                if (e) { return done(e, r); }
                done(null, r.deleted);
            });
        });
    });
}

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

// Reconciles stored cni / cbs with the actual cin aggregates.
//
// Without the counter triggers (026), paths that do not decrement the counters (background subtree delete, expiry sweep, process interruption, direct DB edits) can cause drift. With the triggers only drift from before they existed and rows changed without them remain; then the difference is added instead of writing absolute values.
//
// Design:
// 1. Cursor-based: each call checks limit containers from cursor on and returns nextCursor.
// 2. No join: each container is aggregated with a literal pi, which uses the cin_ri_idx(pi, ri, cs) covering index.
// 3. Time budget: one call stops at budgetMs and hands the rest to the cursor.
// 4. Per-container cap: (a) each aggregate gets aggTimeoutMs, tightened by the remaining budget, (b) containers whose stored cni exceeds maxCni are skipped and deferred, (c) failures and deferrals are reported so the admin console can handle them separately.
//
//    aggTimeoutMs is a server-side hint (db.statementTimeoutHint): a driver timeout would kill the connection and fail every following container. SQLite has no such hint, so no cap applies there. maxCni works on both backends.
//
// opts: { limit, cursor, budgetMs, aggTimeoutMs, maxCni }
// callback: (err, { checked, fixed, failed, failedRis, deferred, deferredRis,
//               nextCursor, done })
//   done=false means calling again with nextCursor continues.
exports.reconcile_cnt_counters = function (connection, opts, callback) {
    // The former signature (connection, limit, callback) is accepted too.
    if (typeof opts === 'number') { opts = { limit: opts }; }
    opts = opts || {};

    var limit = opts.limit || 200;
    var cursor = opts.cursor || '';
    var budgetMs = (opts.budgetMs === undefined) ? 30000 : opts.budgetMs;
    // Time allowed for one container's aggregate. 0 disables the cap.
    var aggTimeoutMs = (opts.aggTimeoutMs === undefined) ? 5000 : opts.aggTimeoutMs;
    // Containers whose stored cni exceeds this are deferred instead of aggregated. 0 aggregates all.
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

        // A non-array from the adapter would pass the loop check and throw at rows[0].ri before the callback; the contract is made explicit here.
        rows = Array.isArray(rows) ? rows : [];
        var idx = 0;
        var fixed = 0;
        var failed = [];      // containers whose aggregate failed (timeout etc.)
        var deferred = [];    // containers skipped because they exceed maxCni
        var lastRi = cursor;

        // finish does not call the callback; it only stores the result. The callback is called outside the trampoline (see pump below), so an exception thrown by the caller is not recorded as this loop's fault.
        var result = null;

        function finish(outOfBudget) {
            // console.timeEnd is called only at the trampoline's single exit; calling it here too would consume the label twice.
            if (fixed > 0 || failed.length > 0 || deferred.length > 0) {
                console.log('[reconcile_cnt_counters] ' + idx + '건 확인, ' + fixed + '건 교정' +
                            (failed.length ? ', ' + failed.length + '건 실패' : '') +
                            (deferred.length ? ', ' + deferred.length + '건 유예(대형)' : ''));
            }
            result = {
                checked: idx,
                fixed: fixed,
                failed: failed.length,
                failedRis: failed,
                deferred: deferred.length,
                deferredRis: deferred,
                nextCursor: lastRi,
                // A full batch or an exhausted budget means more remains.
                done: !outOfBudget && rows.length < limit
            };
        }

        // Do not start when the remaining budget cannot cover one container; an aggregate started with a few ms left would be recorded as a failure although it was merely out of time.
        var MIN_SLICE_MS = 200;
        // budgetMs: 0 means 'no time left' (stop before the first container), not 'no budget'. null disables the budget.
        var hasBudget = (budgetMs !== null && budgetMs !== undefined);

        // ── Trampoline ──
        //
        // A callback that returns synchronously would turn this loop into recursion: mysql2 calls the command callback in place (without process.nextTick) once the connection is closed, so next() would run the following row on the same stack and grow it by several frames per row until RangeError, losing the callback altogether.
        //
        // The trampoline takes a synchronous return as a flag and keeps the stack constant. The asynchronous (normal) path gains no extra tick.
        //
        // The cost is that on a dead connection the remaining rows are processed within one tick, blocking the event loop of the periodic job process for that time. If the limit is raised substantially, add a yield point (setImmediate every N rows).
        var pumping = false;
        var again = false;

        function next() {
            if (pumping) { again = true; return; }   // synchronous re-entry: only raise the flag
            pumping = true;
            var thrown = null;
            do {
                again = false;
                try { step(); }
                catch (e) { thrown = e; break; }
            } while (again && result === null);
            pumping = false;

            // The callback is called outside the loop; inside, an exception thrown by the caller would be recorded as this loop's fault (LOOP_THREW).
            if (thrown) {
                console.timeEnd(rec_id);
                // Returned as an error instead of thrown, so the caller can release its latch. This net covers only exceptions thrown inside step(); an exception thrown inside an asynchronously delivered driver callback is outside it.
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

            // A container too large to aggregate within the budget is skipped and reported. The gate uses the stored cni, which is the value under suspicion; a stored value that is too small passes the gate and is then caught by aggTimeoutMs.
            if (maxCni && (parseInt(row.cni, 10) || 0) > maxCni) {
                deferred.push(row.ri);
                // This branch has no asynchronous call, so plain recursion would grow the stack (limit is 2000); setImmediate also yields the event loop to traffic.
                return setImmediate(next);
            }

            // The aggregate cap cannot exceed the remaining budget, or the last container would overrun it.
            var capMs = 0;
            if (aggTimeoutMs) {
                var left = hasBudget ? (budgetMs - (Date.now() - started)) : 0;
                capMs = (left > 0 && left < aggTimeoutMs) ? left : aggTimeoutMs;
            }

            // With the counter triggers (026) absolute values are not written. The stored value and the measurement are read in one statement (one snapshot) and only the difference is added, because cin created or deleted between the measurement and the fix have already been counted by the triggers.
            if (global.cnt_counter_trigger) {
                _this.measure_cnt_counters(connection, row.ri, capMs, function (merr, mrows) {
                    if (merr) {
                        failed.push(row.ri);
                        console.error('[reconcile_cnt_counters] 집계 실패 ri=' + row.ri + ': ' +
                                      ((mrows && (mrows.driverCode || mrows.code)) || mrows));
                        return next();
                    }
                    var m = _this.counter_drift(mrows);
                    if (!m) { return next(); }   // the container was deleted meanwhile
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

            // Aggregate with a literal pi; reads only the cin_ri_idx(pi, ri, cs) covering index.
            var agg = facade.k('cin')
                .count('* as n')
                .sum('cs as s')
                .where({ pi: row.ri });

            // The cap (capMs, tightened by the remaining budget above) is a server-side hint. A driver timeout (run's opts.timeoutMs) would kill the connection on the first hit and fail every remaining container; the server hint aborts only that statement.
            if (capMs) {
                // facade.withStatementTimeout applies the cap; whether the backend has such a hint is the adapter's knowledge, not the core's.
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

// One round of the retention sweep: finds the containers over their limits and deletes their hidden children.
//
// Runs in the periodic job process only (mobius/periodic_jobs.js). A create does not delete cin outside the limits; they are hidden when read (mobius/cin_window.js) and deleted here. Workers run the same purge before an update that raises a limit and before the delete of a visible cin, but only rows at or below the boundary are deleted, so overlapping runs never remove a visible row.
//
// The time per container is PURGE_BUDGET_MS (opts.budgetMs overrides it); the next round continues where it stopped. The query that finds the containers reads only those over their limits through a functional index (027).
var PURGE_BUDGET_MS = 2000;
exports.purge_sweep = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit || 100;
    var budgetMs = (typeof o.budgetMs === 'number') ? o.budgetMs : PURGE_BUDGET_MS;
    var report = { scanned: 0, purged: 0, deleted: 0, failed: 0 };

    // Called after each container is finished, so the watchdog measures 'time since the last progress' rather than the length of a whole round (purge has no budget, so a round has no upper bound).
    //
    // The hook is wrapped so it cannot prevent settlement: one of the two call sites (inside the delete_oldest callback) is reached by neither the trampoline's try nor app.js's try; an exception there would leave the callback uncalled. Same convention as release_quietly in app.js.
    var raw_progress = (typeof o.onProgress === 'function') ? o.onProgress : null;
    var onProgress = raw_progress && function (ri) {
        try { raw_progress(ri); }
        catch (e) { console.error('[purge_sweep] onProgress 실패: ' + e.message); }
    };

    _this.select_over_limit(connection, limit, function (err, rows) {
        if (err) { return callback(err, rows); }
        // The contract is made explicit as in reconcile: a non-array would pass the length check and throw at rows[0].
        rows = Array.isArray(rows) ? rows : [];
        report.scanned = rows.length;
        if (!rows.length) { return callback(null, report); }

        var i = 0;
        var result = null;

        // ── Trampoline ──
        //
        // Same device as in reconcile_cnt_counters and for the same reason: a dead connection returns callbacks synchronously (mysql2's _addCommandClosedState), which would turn this loop into recursion. The stack stays constant whatever limit the caller passes.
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

            // The callback is called outside the loop, so a caller's exception is not recorded as the loop's fault.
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

            // On the SQLite schema these five columns are TEXT and arrive as strings; they are converted so the comparisons are numeric.
            var cni = parseInt(r.cni || 0, 10);
            var cbs = parseInt(r.cbs || 0, 10);

            // No || 0 for the limits: a NULL mni turned into 0 would mean 'limit 0', i.e. delete every child. NaN makes delete_oldest treat the limit as unknown and delete nothing.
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

            // mni / mbs are passed along. delete_oldest measures against them and deletes nothing when the container is within its limits; the cni / cbs above are stored values that may exceed the real count.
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

// 1 when a container is over its limits, otherwise 0: the expression of idx_cnt_over_limit (migrations/027 and both schema files). The index is used only when the expression is identical; written differently the result is the same but cnt is scanned in full.
function over_limit_expr() {
    var num = function (col) { return facade.numericExpr(col); };
    return '(case when ' + num('cnt.cni') + ' > ' + num('cnt.mni') +
           ' or ' + num('cnt.cbs') + ' > ' + num('cnt.mbs') + ' then 1 else 0 end)';
}

// Containers over their limits, read through idx_cnt_over_limit. Without migration 027 the same query scans cnt.
//
// ty is not in cnt, only in lookup; delete_oldest derives the child type as ty+1, so it is fetched through the join (cnt.ri references lookup.ri, 1:1).
//
// The comparison is wrapped in numericExpr: on MySQL cni / mni are bigint, but on the SQLite schema they are TEXT and cni > mni would compare lexically.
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

// After a CIN is created: raises the parent cnt's cni / cbs and the lookup st, two statements in one transaction so a failure between them cannot leave cni raised and st unchanged. Both backends run BEGIN/COMMIT.
//
// With the counter triggers (026) cni and cbs were already raised by the statement that inserted the lookup row, so only st is raised here (one statement, no transaction). Raising them again would count twice.
// With the cin insert trigger (028, 029) this function is not called: that trigger raises st too (cin create in resource.js).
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

    // The parent lookup row is locked first: a container delete locks the lookup row and then, by FK, the cnt row, and the same order avoids deadlocks (the rule in the header of migrations/029). A cin create calls this function inside its own transaction (create_cin); this transaction then runs as body only (the facade's nesting).
    facade.transaction(connection, function (conn, finish) {
        // A child was created, so the parent's stateTag goes up, only when the cnt row exists: the same condition as the UPDATE below, so the two cannot diverge.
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

// ── Hiding and deleting cin outside the limits (mobius/cin_window.js) ──
//
// Called by workers (retrieve, an update that raises a limit, the delete of a visible cin) and by the periodic sweep, so nothing is locked and counters change by relative values only. Every read is a range on the (pi, ty, ct) index, which also holds the PK ri, so (ct, ri) order is the index order.

// n cin of one container from one end: dir 'asc' is the oldest side, 'desc' the newest. With after, starts behind it (keyset paging).
// cs is the copy in lookup (011, 012); the cin body is not read.
exports.select_cin_side = function (connection, pi, dir, after, n, callback) {
    var d = (dir === 'desc') ? 'desc' : 'asc';
    facade.run(keyset(facade.k('lookup')
        .select('ri', 'ct', 'cs')
        .where({ pi: pi, ty: '4' }), d, after)
        .orderBy([{ column: 'ct', order: d }, { column: 'ri', order: d }])
        .limit(n), connection, callback);
};

// The n oldest cin at or below the boundary w (ri, cs): the rows cin_window.purge deletes when there are no counter triggers.
exports.select_cin_upto = function (connection, pi, w, n, callback) {
    facade.run(upto(facade.k('lookup')
        .select('ri', 'cs')
        .where({ pi: pi, ty: '4' }), w)
        .orderBy([{ column: 'ct', order: 'asc' }, { column: 'ri', order: 'asc' }])
        .limit(n), connection, callback);
};

// Deletes the n oldest cin at or below the boundary w in one statement; cin_window.purge uses it with the counter triggers (026), which lower the counters within that statement. The statement differs per backend (DELETE ... ORDER BY ... LIMIT with an INDEX hint on MySQL, a subquery on SQLite, which lacks that syntax), so the adapter builds it. The second callback argument is the number of deleted rows.
exports.delete_cin_upto = function (connection, pi, w, n, callback) {
    facade.run(facade.deleteCinUpTo(pi, w.ct, w.ri, n), connection, function (err, res) {
        callback(err, err ? res : ((res && res.affectedRows) || 0));
    });
};

// Checks the boundary again in one statement: the counters, the limits, and the count (n_le) and bytes (s_le) at or below the boundary, from one snapshot. cin_window.purge uses it to tell whether a boundary counted over several statements has shifted because another purge deleted rows meanwhile.
exports.select_cin_upto_stats = function (connection, pi, w, callback) {
    var le = function () { return upto(facade.k('lookup').where({ pi: pi, ty: '4' }), w); };
    facade.run(facade.k('cnt')
        .select('cni', 'cbs', 'mni', 'mbs')
        .select(le().count('*').as('n_le'))
        .select(le().sum('cs').as('s_le'))
        .where({ ri: pi }), connection, callback);
};

// Counters and limits of several containers, for a discovery whose result has cin but not their parent containers (cin_window.filter_found). Read by the cnt primary key, 500 at a time.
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

// Deletes one cin: deleting the lookup row removes the cin body through the foreign key (ON DELETE CASCADE). The second callback argument is the number of rows actually deleted; it is 0 when another purge deleted the row first, and the caller then does not subtract it. That keeps the counters right without locking.
exports.delete_cin_one = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri, ty: '4' }).del(), connection, function (err, res) {
        callback(err, err ? res : ((res && res.affectedRows) || 0));
    });
};

// Reads the stored cni / cbs and the measurement in one statement, so from one snapshot. The reconcile and the sweep use it when the counter triggers (026, 029) exist; counter_drift reads the result.
//   nc  cin rows, sc  sum of cs over cin; one pass over the cin_ri_idx(pi, ri, cs) covering index
//
// The triggers change the counters in the same statement that adds or removes a cin row (029: on insert the cin insert trigger, on delete only lookup rows that have a cin row), and one statement sees one snapshot. So the difference (nc - cni) is real drift, not a create or delete in between. A ty 4 lookup row without a cin row (an orphan) is not counted by the triggers and is not in this value either.
//
// capMs is the server-side cap (0 for none).
exports.measure_cnt_counters = function (connection, ri, capMs, callback) {
    var qb = facade.k('cnt')
        .crossJoin(facade.k('cin').count('* as nc').sum('cs as sc').where({ pi: ri }).as('m'))
        .select('cnt.cni', 'cnt.cbs', 'm.nc', 'm.sc')
        .where('cnt.ri', ri);
    if (capMs) { qb = facade.withStatementTimeout(qb, capMs); }
    facade.run(qb, connection, callback);
};

// That row as numbers: { cni, cbs, nc, sc, d_cni, d_cbs }. null when there is no row (the container was deleted meanwhile).
exports.counter_drift = function (rows) {
    var r = Array.isArray(rows) ? rows[0] : null;
    if (!r) { return null; }
    var n = function (v) { var x = parseInt(v, 10); return isFinite(x) ? x : 0; };
    var m = { cni: n(r.cni), cbs: n(r.cbs), nc: n(r.nc), sc: n(r.sc) };
    m.d_cni = m.nc - m.cni;
    m.d_cbs = m.sc - m.cbs;
    return m;
};

// Adds only the difference to cni / cbs: relative values do not overwrite what another request (or a trigger) changed meanwhile. Never goes below 0 (both columns are bigint unsigned on MySQL, where a negative value fails the statement). They are TEXT on SQLite, so they are compared as numbers (numericExpr).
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

// Lowers cni / cbs by what was deleted. Relative values do not overwrite changes of other workers landing at the same time. Never goes below 0: cbs is bigint unsigned on MySQL, where a negative value fails the statement. Both columns are TEXT on SQLite, so they are compared as numbers (numericExpr).
exports.decrement_cnt_counters = function (connection, pi, n, cs, callback) {
    var cni = facade.numericExpr('cni');
    var cbs = facade.numericExpr('cbs');
    facade.run(facade.k('cnt').update({
        cni: facade.raw('case when ' + cni + ' > ? then ' + cni + ' - ? else 0 end', [n, n]),
        cbs: facade.raw('case when ' + cbs + ' > ? then ' + cbs + ' - ? else 0 end', [cs, cs])
    }).where({ ri: pi }), connection, callback);
};

// Raises lookup.st only when the ri exists in the type table; tableName is used in the condition (EXISTS subquery), not in SET.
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

// Lowers the parent's cni / cbs and raises its st, two statements in one transaction. Both backends run BEGIN/COMMIT.
//
// With the counter triggers (026) cni and cbs were already lowered by the statement that deleted the lookup row, so only st is raised here.
exports.update_parent_by_delete = function (connection, obj, cs, callback) {
    var tableName = responder.typeRsrc[parseInt(obj.ty, 10)];

    if (global.cnt_counter_trigger) {
        facade.run(facade.k('lookup').update({ st: facade.raw('st + 1') }).where({ ri: obj.ri }), connection, callback);
        return;
    }

    // The parent lookup row is locked first, for the same reason as update_parent_counters (the order of a container delete).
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
