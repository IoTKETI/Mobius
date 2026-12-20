'use strict';
/*
 * Runs the periodic job process (mobius/jobs_process.js) as a child of the primary.
 *
 * The policy is the opposite of the admin console's (mobius/admin_child.js). A console that dies right after starting is taken for a configuration problem and not started again; the periodic jobs are always started again, because without them cin over the limits pile up while requests look normal. The delay starts at one second, doubles each time and stops at one minute, so a dead database does not cause a start every second. A process that lived longer than a minute resets the delay to one second.
 *
 * Only one runs at a time: a new one starts after the previous one has ended ('exit'). When the primary goes away the IPC channel closes and the child ends itself (disconnect in jobs_process.js); when the primary leaves through process.exit, the 'exit' handler here ends the child.
 *
 * fork can be injected for tests.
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
        log.log('[jobs] 주기 작업 프로세스를 띄운다 (pid=' + child.pid + ')');

        // Both 'error' (fork failed) and 'exit' may come, or only one of them. The first one counts.
        var ended = false;
        function end(why) {
            if (ended) { return; }
            ended = true;
            state.child = null;
            if (state.stopped) { return; }
            state.delay = next_delay({ prev: state.delay, livedMs: Date.now() - startedAt,
                                       minDelayMs: min, maxDelayMs: max, healthyMs: healthy });
            log.error('[jobs] 주기 작업 프로세스가 끝났다 (' + why + ') — ' + state.delay + 'ms 뒤 다시 띄운다. 요청 처리에는 영향이 없다.');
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
        }
    };
};

exports._next_delay = next_delay;
