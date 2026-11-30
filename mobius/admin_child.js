'use strict';
/*
 * Runs the admin console as a child process of the Mobius master (conf.adminAutoStart = 'on').
 *
 * A child process rather than the same process: the master is the accept loop (on Linux, cluster uses SCHED_RR and the master accepts and hands the fd to a worker), so a slow console request on the master's event loop would stop new connections from being accepted. The console also holds the master key (adminOrigin defaults to superUser), so the process boundary is the privilege boundary.
 *
 * Lifetime:
 *   - When the console dies it is started again after a short delay, like a worker.
 *   - When it dies right after starting it is not restarted: a missing adminPassword, a port in use or a failed DB connection would kill it again for the same reason. Mobius keeps running.
 *   - When the master goes away the IPC channel closes and the console exits through its own 'disconnect' handler (admin/server.js). pm2 stop's SIGINT does not pass through the master's 'exit' handler, so the channel is the only reliable signal. The 'exit' handler here covers the process.exit() path (the master exiting on its own after a port conflict or a missing conf).
 *
 * fork can be injected, so the exit policy can be tested without a real process.
 */
var cp = require('child_process');

var STARTUP_GRACE_MS = 5000;   // dying within this window is treated as a configuration problem and not restarted
var RESTART_DELAY_MS = 1000;   // same order as the worker respawn delay (RESPAWN_DELAY_MS in app.js)

exports.start = function (opts) {
    var fork = opts.fork || cp.fork;
    var log = opts.log || console;
    var grace = (opts.startupGraceMs > 0) ? opts.startupGraceMs : STARTUP_GRACE_MS;
    var delay = (opts.restartDelayMs >= 0) ? opts.restartDelayMs : RESTART_DELAY_MS;
    var state = { child: null, stopped: false, starts: 0 };

    function spawn() {
        if (state.stopped) { return; }
        var startedAt = Date.now();
        state.starts += 1;
        // No arguments: the console picks the backend from the same db in conf.json.
        var child = fork(opts.script, [], { stdio: 'inherit', windowsHide: true });
        state.child = child;
        log.log('[admin] 관리 콘솔을 자식 프로세스로 띄운다 (pid=' + child.pid + ')');

        child.on('error', function (err) {
            // fork itself failed (ENOENT ...). 'exit' may never come, so finish here.
            state.child = null;
            log.error('[admin] 콘솔을 띄우지 못했다: ' + (err && err.message ? err.message : err) + ' — 다시 띄우지 않는다. Mobius 는 계속 돈다.');
        });
        child.on('exit', function (exitCode, signal) {
            state.child = null;
            if (state.stopped) { return; }
            var lived = Date.now() - startedAt;
            if (lived < grace) {
                log.error('[admin] 콘솔이 기동 직후 죽었다 (code=' + exitCode + ', signal=' + signal + ', ' + lived + 'ms) — ' +
                          '설정 문제다(adminPassword 없음 · 포트 사용 중 · DB 연결 실패). 다시 띄우지 않는다. Mobius 는 계속 돈다.');
                return;
            }
            log.error('[admin] 콘솔이 죽었다 (code=' + exitCode + ', signal=' + signal + ') — ' + delay + 'ms 뒤 다시 띄운다');
            var t = setTimeout(spawn, delay);
            if (t && typeof t.unref === 'function') { t.unref(); }
        });
    }

    function onExit() { if (state.child) { try { state.child.kill(); } catch (e) { /* already dead */ } } }
    process.on('exit', onExit);

    spawn();

    return {
        stop: function () {
            state.stopped = true;
            process.removeListener('exit', onExit);
            onExit();
        },
        current: function () { return state.child; },
        starts: function () { return state.starts; }
    };
};
