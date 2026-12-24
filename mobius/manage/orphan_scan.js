'use strict';
/**
 * Unconnected resource detection job (the screen says unconnected, the code says orphan).
 *
 * There is no live scan when the screen opens. When the administrator starts detection, one jobs.js job advances in chunks of rows, scans up to scanCap and writes a sample (sampleCap) to a file. The screen reads only the last file.
 *
 * Two stages: (1) rows whose parent is not in lookup (select_orphan_page); (2) rows left in lookup with ty=4 that are not in cin (select_lookup_only_cin_page). Neither is counted, only sampled.
 *
 * Stage transition rules. `page.more:false` does not mean the end of the table: a page cut by the chunk's scanCap also has more:false, with page.scanCapped:true. So three conditions are checked in this order:
 *   1) The sample is full (accumulated count >= sampleCap): the job only collects samples, so there is no reason to keep scanning. Set sampleTruncated and move to the next stage.
 *   2) This stage has used its budget (scanCap): set scanCapped and move to the next stage. The next stage runs on its own budget; stage 1 using up its budget does not starve stage 2 (the job does not end as exhausted).
 *   3) Otherwise follow the core's signal: while nextRi exists and (more or scanCapped), advance the cursor and continue the same stage. Otherwise (!more && !scanCapped) it really is the end of the table; move to the next stage.
 */
var crypto = require('crypto');
var data_dir = require('./data_dir');

/** The last detection result (broken files skipped). Resuming takes its cursor from here. */
function last_result(ctx) {
    var list = data_dir.listJson(ctx.dataDir, 'orphans').filter(function (x) { return !x.broken; });
    if (!list.length) { return null; }
    var r = data_dir.readJson(list[0].path);
    return (r && r.resume) ? r : null;
}
exports.lastResult = last_result;

exports.start = function (ctx, opts) {
    var o = opts || {};
    var scanCap = Math.min(parseInt(o.scanCap, 10) || 200000, 2000000);
    var chunk = Math.min(parseInt(o.chunk, 10) || 5000, 50000);
    var sampleCap = Math.min(parseInt(o.sampleCap, 10) || 1000, 5000);
    var chunks = Math.ceil(scanCap / chunk);

    /*
     * Resuming a scan.
     *
     * Without it, every run would read the table from the start again and, on a large lookup table, stop at the same leading fraction each time, never reaching the rest.
     *
     * So the stopping point (a cursor per stage) is kept in the result file and the next run continues from it, inheriting and accumulating the sample and the scanned row count. The cap is how much this run reads, not a cumulative total.
     */
    // Continue only when the previous result itself says it can be continued. Continuing a result that already reached the end would add its counters and samples twice, as if the table had been counted twice.
    var prevRaw = o.resume ? last_result(ctx) : null;
    var prev = (prevRaw && prevRaw.resumable) ? prevRaw : null;
    var seed = prev || {
        scanned: 0, orphans: [], sampleTruncated: false,
        lookupOnlyCin: { rows: [], scanned: 0, sampleTruncated: false },
        resume: { s1: { cursor: null, done: false }, s2: { cursor: null, done: false } },
        runs: 0
    };

    var runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 15) + '-' + crypto.randomBytes(2).toString('hex');
    var result = {
        runId: runId, startedAt: new Date().toISOString(), endedAt: null, cancelled: false,
        scanCap: scanCap, sampleCap: sampleCap,
        // Whether this run continued the previous result; runs is the length of that chain.
        continued: !!prev, runs: (seed.runs || 0) + 1,
        // scanned and orphans are cumulative. scanCapped is whether this run stopped at the cap.
        scanned: seed.scanned, scanCapped: false,
        orphans: seed.orphans.slice(), sampleTruncated: seed.sampleTruncated,
        lookupOnlyCin: {
            rows: seed.lookupOnlyCin.rows.slice(), scanned: seed.lookupOnlyCin.scanned,
            scanCapped: false, sampleTruncated: seed.lookupOnlyCin.sampleTruncated
        },
        resume: {
            s1: { cursor: seed.resume.s1.cursor, done: seed.resume.s1.done },
            s2: { cursor: seed.resume.s2.cursor, done: seed.resume.s2.done }
        },
        resumable: false, complete: false
    };

    var st = result.resume;
    // Start from the first stage that has not reached the end of its table (without resuming both are fresh, so stage 1).
    var stage = st.s1.done ? 2 : 1;
    var cursor = (stage === 1) ? st.s1.cursor : st.s2.cursor;
    // Rows read by this run; the cap applies here (on the cumulative count, resuming would stop immediately). Counted per stage, so stage 1 using up its budget does not starve stage 2.
    var runScanned = { s1: 0, s2: 0 };
    var exhausted = false;

    function borrow(fn) {
        ctx.db.getConnection(function (code, conn) {
            if (code !== '200') { return fn('database unavailable (' + code + ')', null, function () {}); }
            var released = false;
            fn(null, conn, function () { if (released) { return; } released = true; ctx.db.release(conn); });
        });
    }

    /** Progress is reported in scanned rows, not chunks: the chunk count is only the maximum (the cap divided by the chunk size) and does not say what it counts. The cap is already in the title and applies per stage, so only the total is reported here. */
    function bump() {
        if (job) { job.setProgress('훑은 행', result.scanned + result.lookupOnlyCin.scanned); }
    }

    /** This stage is done. Move on to the next stage that has not reached the end of its table, or finish. */
    function advance() {
        if (stage === 1 && !st.s2.done) { stage = 2; cursor = st.s2.cursor; return; }
        exhausted = true;
    }

    function worker(chunkNo, cb) {
        // Not reached on the normal path, where doneEarly ends the job first (one item runs at a time). A safeguard.
        if (exhausted) { return cb('skipped', '훑기가 이미 끝난 뒤였다', 'settled'); }
        borrow(function (err, conn, done) {
            if (err) { done(); return cb('failed', err); }
            if (stage === 1) {
                ctx.db_sql.select_orphan_page(conn, { limit: sampleCap, afterRi: cursor, scanCap: chunk }, function (e, page) {
                    done();
                    if (e) { return cb('failed', String((page && page.message) || e)); }
                    result.scanned += page.scanned;
                    runScanned.s1 += page.scanned;
                    page.rows.forEach(function (r) {
                        if (result.orphans.length < sampleCap) { result.orphans.push({ ri: r.ri, pi: r.pi, ty: r.ty, rn: r.rn, ct: r.ct }); }
                        else { result.sampleTruncated = true; }
                    });
                    // Every branch keeps the cursor, so the next run can continue from here.
                    if (page.nextRi) { st.s1.cursor = page.nextRi; }
                    if (result.orphans.length >= sampleCap) {
                        result.sampleTruncated = true;
                        advance();
                    } else if (runScanned.s1 >= scanCap) {
                        result.scanCapped = true;
                        advance();
                    } else if (page.nextRi && (page.more || page.scanCapped)) {
                        cursor = page.nextRi;
                    } else {
                        // !page.more && !page.scanCapped: really the end of the table.
                        st.s1.done = true; st.s1.cursor = null;
                        advance();
                    }
                    bump();
                    cb('ok');
                });
                return;
            }
            ctx.db_sql.select_lookup_only_cin_page(conn, { limit: sampleCap, afterRi: cursor, scanCap: chunk }, function (e, page) {
                done();
                if (e) { return cb('failed', String((page && page.message) || e)); }
                var s = result.lookupOnlyCin;
                s.scanned += page.scanned;
                runScanned.s2 += page.scanned;
                page.rows.forEach(function (r) {
                    if (s.rows.length < sampleCap) { s.rows.push({ ri: r.ri, pi: r.pi, rn: r.rn, ct: r.ct }); }
                    else { s.sampleTruncated = true; }
                });
                if (page.nextRi) { st.s2.cursor = page.nextRi; }
                if (s.rows.length >= sampleCap) {
                    s.sampleTruncated = true;
                    exhausted = true;
                } else if (runScanned.s2 >= scanCap) {
                    s.scanCapped = true;
                    exhausted = true;
                } else if (page.nextRi && (page.more || page.scanCapped)) {
                    cursor = page.nextRi;
                } else {
                    // !page.more && !page.scanCapped: really the end of the table.
                    st.s2.done = true; st.s2.cursor = null;
                    exhausted = true;
                }
                bump();
                cb('ok');
            });
        });
    }

    var targets = [];
    for (var i = 0; i < chunks * 2; i++) { targets.push(i); }   // two stages x number of chunks

    // worker and onFinish read this variable. Both are called after start returns (worker through setImmediate, onFinish at the end), so it may still be empty at this point.
    var job = ctx.jobs.start({
        kind: 'orphan-scan',
        by: o.by,
        title: (prev ? '미연결 이어서 훑기' : '미연결 탐지') +
               ' (상한 ' + scanCap.toLocaleString() + '행 · 표본 ' + sampleCap + ')',
        note: '전체 건수는 세지 않고 표본만 모읍니다(최대 ' + sampleCap.toLocaleString() + '건). ' +
              '이 작업은 아무것도 지우지 않습니다 — 결과에서 지울 것을 골라 삭제를 따로 시작하세요.',
        targets: targets,
        keyOf: function (t) { return 'chunk-' + t; },
        concurrency: 1,
        // The chunk count is the maximum (the cap divided by the chunk size). A small table or a sample that fills early finishes in a few chunks. Counting the rest as skipped would make the cleanup look unfinished, so the job ends here instead.
        doneEarly: function () { return exhausted; },
        worker: worker,
        onFinish: function (j) {
            result.endedAt = new Date().toISOString();
            result.cancelled = j.state === 'cancelled';

            // Whether the scan can be continued. If the sample is already full, more scanning has nowhere to put what it finds; the next step is to clean up what was found, not to scan further.
            var sampleFull = result.sampleTruncated || result.lookupOnlyCin.sampleTruncated;
            result.complete = st.s1.done && st.s2.done;
            result.resumable = !result.complete && !sampleFull && !!(st.s1.cursor || st.s2.cursor);

            // Only this job knows what it found; the screen uses this line as is.
            var runRows = runScanned.s1 + runScanned.s2;
            var allRows = result.scanned + result.lookupOnlyCin.scanned;
            var found = '미연결 ' + result.orphans.length.toLocaleString() + '건, 내용이 없는 데이터 ' +
                        result.lookupOnlyCin.rows.length.toLocaleString() + '건';
            var s = result.continued
                ? '이번에 ' + runRows.toLocaleString() + '행을 더 훑었습니다(누적 ' +
                  allRows.toLocaleString() + '행). ' + found + '을 찾았습니다.'
                : allRows.toLocaleString() + '행을 훑어 ' + found + '을 찾았습니다.';
            if (sampleFull) {
                s += ' 표본 상한에 걸렸습니다 — 찾은 것을 정리한 뒤 다시 훑으세요.';
            } else if (result.resumable) {
                s += ' 아직 남았습니다 — "이어서 훑기" 로 계속하세요.';
            } else if (result.complete) {
                s += ' 표를 끝까지 다 봤습니다.';
            }
            j.setSummary(s);

            var file = data_dir.file(ctx.dataDir, 'orphans', runId + '.json');
            data_dir.writeJson(file, result);
            data_dir.keepLatest(ctx.dataDir, 'orphans', 20);
        }
    });
    return job;
};
