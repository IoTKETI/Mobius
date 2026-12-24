'use strict';
/*
 * The two periodic jobs: the retention sweep (purge_sweep) and the counter reconcile (reconcile_counters).
 *
 * They run in one process only, the child process the primary starts (mobius/jobs_process.js, started by mobius/jobs_child.js). Neither the workers nor the primary require this module; in the workers, every worker would purge the same container at once. A stalled job is recovered by ending the process, which the primary starts again.
 */
var db = require('./db');
var db_sql = require('./sql_action');
var once = require('./once');
var latch = require('./latch');

// Reconciles the stored cnt.cni/cbs with the actual cin aggregates (at boot and once a day). Without the counter triggers (026) some paths do not decrement (background subtree delete, expiry sweep), which makes this necessary. With the triggers it covers drift from before they existed and rows changed by hand, adding only the difference.
//
// The cursor lives in the process: each call works within a time budget and the next one continues where it stopped, then wraps around.
var reconcile_cursor = '';
var reconcile_running = false;
// Containers that could not be aggregated during a pass are collected and reported once at the end of the pass.
var reconcile_deferred = [];
var reconcile_failed = [];

// Slices continue after this gap instead of waiting for the daily tick, so a full pass finishes within minutes rather than weeks.
var RECONCILE_GAP_MS = 60 * 1000;

// Retention sweep: deletes the hidden cin of containers (outside mni/mbs, or at or below a hiding boundary). Runs in this process only.
//
// A create does not delete; cin outside the limits are hidden when read (mobius/cin_window.js), and only this sweep deletes hidden cin. An update whose body has a limit and the delete of a cin delete nothing and store a hiding boundary (cnt_hide, cin_window.freeze); the sweep first deletes what is at or below that boundary (stage 1) and, without a boundary, what is outside the limits (stage 2). Only hidden rows are deleted, so overlapping with requests never removes a visible cin.
//
// The query that finds the containers reads only those over their limit, through a functional index (migrations/027), and adds the containers with a boundary (cnt_hide).
var purge_running = false;

// Latch watch.
//
// Both periodic jobs set a flag and clear it inside a DB callback. If the callback never comes or throws, the flag stays set and every later tick returns silently. The ledger and the verdict live in mobius/latch.js; jobs_process.js ends the process when a latch is stalled and the primary starts a new one. Two clocks: started_at catches a callback that never comes, progress_at catches a flow that completes slices without moving the cursor.

// A release that throws must not prevent the settlement; the current adapters do not throw, but that depends on the driver.
function release_quietly(connection, who) {
    try { db.release(connection); }
    catch (e) { console.error('[' + who + '] 커넥션 반납 실패: ' + e.message); }
}

function purge_sweep_tick() {
    if (purge_running) { return; }   // a pass is still running
    purge_running = true;
    // Enter the latch before the acquisition, so an acquisition that never calls back is visible too (lease records only successful acquisitions).
    latch.enter('purge_sweep');

    db.getConnection(once(function (code, connection) {
        if (code !== '200') {
            purge_running = false;
            latch.leave('purge_sweep');
            console.error('[purge_sweep] 커넥션을 못 빌렸다 — 다음 주기에 다시 한다');
            return;
        }

        // Settlement happens here only, as in settle.js on the response path.
        var settled = false;
        function settle_purge() {
            if (settled) { return; }
            settled = true;
            purge_running = false;
            latch.leave('purge_sweep');
            release_quietly(connection, 'purge_sweep');
        }

        try {
            db_sql.purge_sweep(connection, {
                limit: 100,
                // Each finished container counts as progress. Containers have a time budget, but the length of a pass depends on how many there are, so a whole pass is not the unit.
                onProgress: function () { latch.progress('purge_sweep'); }
            }, once(function (err, report) {
                try {
                    if (err) {
                        console.error('[purge_sweep] 실패: ' + ((report && report.message) || report));
                        return;
                    }
                    // Silent when there is nothing to do.
                    if (report.scanned > 0) {
                        console.log('[purge_sweep] 넘었거나 경계가 있는 ' + report.scanned + '개 중 ' +
                                    report.purged + '개 정리, ' + report.deleted + '건 삭제' +
                                    (report.failed ? ', 실패 ' + report.failed : ''));
                    }
                }
                finally { settle_purge(); }
            }, 'purge_sweep'));
        }
        catch (e) {
            // The call threw synchronously; no callback will come. Settle here.
            settle_purge();
            throw e;   // not swallowed; backstop logs it
        }
    }, 'purge_sweep getConnection'));
}

// How many times a failed slice is retried before the pass is abandoned. Without retries one transient failure would abandon the pass until the daily tick; the cap prevents permanent retrying.
var RECONCILE_MAX_RETRY = 5;
var reconcile_retry = 0;

/**
 * Re-arms the continuation after a failure mid-pass.
 *
 * Outside a pass (empty cursor) nothing happens; the daily tick will start the next pass. Beyond the retry cap it returns false and the caller releases the latch; the cursor is kept so the next pass continues from it.
 *
 * @returns {boolean} true when re-armed (the caller keeps the latch)
 */
function rearm_or_give_up(why) {
    if (reconcile_cursor === '') { return false; }   // outside a pass
    reconcile_retry++;
    if (reconcile_retry > RECONCILE_MAX_RETRY) {
        console.error('[reconcile_counters] ' + why + ' — ' + RECONCILE_MAX_RETRY +
                      '회 재시도했으나 이어가지 못했다. 이 바퀴를 놓고 다음 24시간 ' +
                      '틱에 맡긴다. 커서는 ' + reconcile_cursor + ' 에 남겨 둔다');
        return false;
    }
    // Back off progressively: a transient DB hiccup recovers on the first attempts; a persistent failure is not hammered.
    var wait = RECONCILE_GAP_MS * reconcile_retry;
    console.log('[reconcile_counters] ' + why + ' — ' + Math.round(wait / 1000) +
                '초 뒤 이어서 다시 시도한다 (' + reconcile_retry + '/' +
                RECONCILE_MAX_RETRY + ')');
    setTimeout(function () { reconcile_counters(true); }, wait);
    return true;
}

// is_continuation is true only when the continuation calls itself. The daily timer skips while a pass is running, otherwise two flows would advance the same cursor.
function reconcile_counters(is_continuation) {
    if (reconcile_running && !is_continuation) { return; }
    reconcile_running = true;
    // A continuation does not re-enter the latch: the whole pass is one lease.
    if (!is_continuation) {
        latch.enter('reconcile_counters');
        reconcile_retry = 0;
    }

    db.getConnection(once(function (code, connection) {
        if (code !== '200') {
            console.log('[reconcile_counters] No Connection');
            if (rearm_or_give_up('커넥션을 못 빌렸다')) { return; }
            reconcile_running = false;
            latch.leave('reconcile_counters');
            return;
        }

        // Settlement happens here only. The latch is kept only when a continuation was scheduled.
        var settled = false;
        var chained = false;
        function settle_reconcile() {
            if (settled) { return; }
            settled = true;
            if (!chained) {
                reconcile_running = false;
                latch.leave('reconcile_counters');
            }
            release_quietly(connection, 'reconcile_counters');
        }

        try {
            db_sql.reconcile_cnt_counters(connection,
                // limit is the number of containers read at once; the real bound is budgetMs.
                { limit: 2000, cursor: reconcile_cursor, budgetMs: 30000 },
                once(function (err, report) {
                    try {
                        if (err) {
                            console.log('[reconcile_counters] error', report);
                            // Mid-pass: re-arm instead of abandoning.
                            if (rearm_or_give_up('조각이 실패했다')) { chained = true; }
                            return;
                        }

                        if (report.fixed > 0) {
                            console.log('[reconcile_counters] ' + report.checked + '건 확인, ' +
                                        report.fixed + '건 교정');
                        }
                        reconcile_deferred = reconcile_deferred.concat(report.deferredRis || []);
                        reconcile_failed = reconcile_failed.concat(report.failedRis || []);

                        // Count progress only when the cursor actually advanced. A slice can end normally without moving the cursor (the batch SELECT ate the whole budget), and a continuation would loop on the same cursor forever.
                        if (report.nextCursor !== reconcile_cursor) {
                            latch.progress('reconcile_counters');
                            // Reset the retry budget on progress; the cap measures consecutive failures.
                            reconcile_retry = 0;
                        }

                        if (report.done) {
                            // Pass complete. Rewind the state first and report afterwards, so a throw in the report cannot leave the cursor at the end of the table.
                            var stuck = reconcile_deferred.concat(reconcile_failed);
                            var n_deferred = reconcile_deferred.length;
                            var n_failed = reconcile_failed.length;
                            reconcile_cursor = '';
                            reconcile_deferred = [];
                            reconcile_failed = [];
                            if (stuck.length > 0) {
                                console.log('[reconcile_counters] 한 바퀴 완료 — 유예(대형) ' +
                                            n_deferred + '건, 실패 ' + n_failed +
                                            '건. 관리자 UI 에서 개별 처리 필요: ' +
                                            stuck.slice(0, 10).join(', ') +
                                            (stuck.length > 10 ? ' 외 ' + (stuck.length - 10) + '건' : ''));
                            }
                            // The latch is released by settle_reconcile (chained is false).
                        }
                        else {
                            // Still running: keep reconcile_running set so the daily tick does not interfere.
                            reconcile_cursor = report.nextCursor;
                            setTimeout(function () { reconcile_counters(true); }, RECONCILE_GAP_MS);
                            // Set chained only after the timer is actually scheduled.
                            chained = true;
                        }
                    }
                    finally { settle_reconcile(); }
                }, 'reconcile_counters'));
        }
        catch (e) {
            // The call threw synchronously; no callback will come.
            settle_reconcile();
            throw e;   // not swallowed
        }
    }, 'reconcile_counters getConnection'));
}

/**
 * Starts both jobs. The timers are registered before the immediate call: if reconcile_counters() threw, the setInterval calls after it would never run.
 *
 * The sweep interval (conf purgeSweepMs) is how long cin over the limits may stay before they are deleted.
 */
exports.start = function () {
    setInterval(purge_sweep_tick, global.purge_sweep_ms);
    setInterval(reconcile_counters, (24) * (60) * (60) * (1000));

    reconcile_counters();
};
