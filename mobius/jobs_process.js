'use strict';
/*
 * Entry point of the periodic job process. The primary starts it through mobius/jobs_child.js; it is not started by hand.
 *
 *   configuration (conf.json) -> DB connection -> data switches -> start of mobius/periodic_jobs.js
 *
 * This process ends rather than stalls. When any step fails or a periodic job stalls, it exits with 1 and the primary starts a new one. The previous flow and its connection end with the process, so two flows never overlap, unlike when a latch is released.
 *
 * When the primary goes away the IPC channel closes and this process ends too (the SIGINT of pm2 stop does not pass through the primary's exit handler); otherwise it would run next to the periodic jobs of the restarted Mobius.
 */
var backstop = require('./backstop');
var latch = require('./latch');

var WATCH_MS = 60 * 1000;

/** @param opts { file, watchMs, minStaleMs }: for tests. The entry point passes an empty object. */
exports.run = function (opts) {
    if (typeof process.send !== 'function') {
        console.error('[jobs] 이 파일은 Mobius 의 마스터가 띄운다 — 직접 띄우면 주기 작업이 둘이 된다. 끝낸다.');
        process.exit(1);
        return;
    }
    process.on('disconnect', function () { process.exit(0); });

    backstop.install('jobs');

    function fail(why) {
        console.error('[jobs] ' + why + ' — 끝낸다. 마스터가 다시 띄운다.');
        process.exit(1);
    }

    var conf_opts = { wizard: false, strict: true };
    if (opts.file) { conf_opts.file = opts.file; }

    require('./conf_load')(conf_opts, function (err) {
        if (err) { return fail(err.message); }

        // A threshold below the normal progress interval (about 100 seconds) would end a healthy process; a hand-edited conf.json is held back here too.
        var floor = (opts.minStaleMs >= 0) ? opts.minStaleMs : latch.MIN_STALE_MS;
        if (global.latchStaleMs > 0 && global.latchStaleMs < floor) { global.latchStaleMs = floor; }

        // The watch is armed before the DB. If any callback in the chain below never comes, 'jobs_start' is reported as stalled.
        latch.enter('jobs_start');
        setInterval(function () {
            var stuck = latch.sweep();
            if (stuck.length > 0) { fail('주기 작업이 굳었다(' + stuck.join(', ') + ')'); }
        }, opts.watchMs || WATCH_MS);

        require('./db').connect(function (rsc) {
            if (rsc !== '1') { return fail('DB 연결 실패 (' + rsc + ')'); }
            // Running without the switches on a DB that has the counter triggers (026) would subtract purged cin twice.
            require('./db_bootstrap').readDataSwitches(function (e, ok) {
                if (!ok) { return fail('데이터 스위치를 읽지 못했다'); }
                latch.leave('jobs_start');
                require('./periodic_jobs').start();
            });
        });
    });
};

if (require.main === module) { exports.run({}); }
