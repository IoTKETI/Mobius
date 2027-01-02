'use strict';
/*
 * Shared supervisor that starts a child process of the master and **always starts it again**; the periodic jobs process (jobs_child.js) and
 * the management process (manage_child.js) use the same policy.
 *
 * When the child is not running, problems pile up while requests look normal, so nobody notices (cin past their limits for the periodic jobs, the admin screens for the management process).
 * So it does not give up even when the child dies right after start. Instead the delay starts at 1 second and doubles up to 1 minute (so it does not start
 * one per second while the DB is down). A child that lived longer than 1 minute counts as a fresh run and the delay goes back to 1 second.
 *
 * **Only one runs at a time.** A new one is started only after the previous one has exited ('exit'). When the master goes away the IPC channel closes and the child
 * ends by itself (each child's disconnect handler); when the master leaves through process.exit, the 'exit' handler here ends it.
 *
 * opts { script, tag, what, on_message?, fork?, log?, minDelayMs?, maxDelayMs?, healthyMs? }
 *   tag is the log prefix ('[jobs]'), what is the process name used in log messages, on_message(msg) receives the IPC messages of the child.
 * fork can be injected: test/jobs-process.test.js, test/manage-process.test.js.
 */
var cp = require('child_process');

var MIN_DELAY_MS = 1000;
var MAX_DELAY_MS = 60 * 1000;
var HEALTHY_MS = 60 * 1000;

// Delay before the next start. prev is the previous delay (0 for the first)
function next_delay(o) {
    if (!o.prev || o.livedMs >= o.healthyMs) { return o.minDelayMs; }
    return Math.min(o.prev * 2, o.maxDelayMs);
}

exports.start = function (opts) {
    var fork = opts.fork || cp.fork;
    var log = opts.log || console;
    var tag = opts.tag;
    var what = opts.what;
    var min = (opts.minDelayMs > 0) ? opts.minDelayMs : MIN_DELAY_MS;
    var max = (opts.maxDelayMs > 0) ? opts.maxDelayMs : MAX_DELAY_MS;
    var healthy = (opts.healthyMs > 0) ? opts.healthyMs : HEALTHY_MS;
    var state = { child: null, stopped: false, delay: 0, timer: null };

    function spawn() {
        state.timer = null;
        if (state.stopped) { return; }
        var startedAt = Date.now();
        // No arguments: the child reads the same conf.json.
        var child = fork(opts.script, [], { stdio: 'inherit', windowsHide: true });
        state.child = child;
        if (opts.on_message) { child.on('message', opts.on_message); }
        log.log(tag + ' ' + what + '를 띄운다 (pid=' + child.pid + ')');

        // Both 'error' (fork failed) and 'exit' may come, or only one of them. The first one counts.
        var ended = false;
        function end(why) {
            if (ended) { return; }
            ended = true;
            if (state.child === child) { state.child = null; }
            if (state.stopped) { return; }
            state.delay = next_delay({ prev: state.delay, livedMs: Date.now() - startedAt,
                                       minDelayMs: min, maxDelayMs: max, healthyMs: healthy });
            log.error(tag + ' ' + what + '가 끝났다 (' + why + ') — ' + state.delay + 'ms 뒤 다시 띄운다. 요청 처리에는 영향이 없다.');
            state.timer = setTimeout(spawn, state.delay);
        }
        child.on('error', function (err) { end('띄우지 못함: ' + (err && err.message ? err.message : err)); });
        child.on('exit', function (code, signal) { end('code=' + code + ', signal=' + signal); });
    }

    function kill() { if (state.child) { try { state.child.kill(); } catch (e) { /* already gone */ } } }
    process.on('exit', kill);

    spawn();

    return {
        stop: function () {
            state.stopped = true;
            process.removeListener('exit', kill);
            if (state.timer) { clearTimeout(state.timer); state.timer = null; }
            kill();
        },
        // the live child (ChildProcess) or null
        current: function () { return state.child; }
    };
};

exports._next_delay = next_delay;
