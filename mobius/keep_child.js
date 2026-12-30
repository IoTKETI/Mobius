'use strict';
/*
 * 마스터의 자식 프로세스를 띄우고 **언제나 다시 띄우는** 공용 감독기 — 주기 작업 프로세스(jobs_child.js)와
 * 관리 프로세스(manage_child.js)가 같은 정책을 쓴다.
 *
 * 안 돌면 문제가 쌓이는데 요청은 정상이라 아무도 모른다(주기 작업은 한도를 넘은 cin 이, 관리 프로세스는 관리 화면이).
 * 그래서 기동 직후 죽어도 포기하지 않는다. 대신 간격을 1초에서 두 배씩 늘려 1분에서 멈춘다(DB 가 죽어 있는 동안
 * 초당 하나씩 띄우지 않게). 1분 넘게 살았으면 새 일로 보고 1초로 되돌린다.
 *
 * **한 번에 하나만 돈다.** 앞의 것이 끝난('exit') 뒤에만 새로 띄운다. 마스터가 사라지면 IPC 채널이 닫혀 자식이 스스로
 * 끝나고(각 자식의 disconnect 핸들러), 마스터가 process.exit 로 나갈 때는 여기의 'exit' 핸들러가 끝낸다.
 *
 * opts { script, tag, what, on_message?, fork?, log?, minDelayMs?, maxDelayMs?, healthyMs? }
 *   tag 는 로그 앞머리('[jobs]'), what 은 로그의 말('주기 작업 프로세스'), on_message(msg) 는 자식이 보낸 IPC 를 받는다.
 * fork 는 주입할 수 있다 — test/jobs-process.test.js · test/manage-process.test.js.
 */
var cp = require('child_process');

var MIN_DELAY_MS = 1000;
var MAX_DELAY_MS = 60 * 1000;
var HEALTHY_MS = 60 * 1000;

// 다음 재기동까지 쉴 시간. prev 는 앞에서 쉰 시간(처음이면 0)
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
        // 실행 인자는 없다 — 자식이 같은 conf.json 을 읽는다.
        var child = fork(opts.script, [], { stdio: 'inherit', windowsHide: true });
        state.child = child;
        if (opts.on_message) { child.on('message', opts.on_message); }
        log.log(tag + ' ' + what + '를 띄운다 (pid=' + child.pid + ')');

        // 'error'(fork 실패)와 'exit' 는 둘 다 올 수도, 하나만 올 수도 있다. 먼저 온 것 하나로 센다.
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

    function kill() { if (state.child) { try { state.child.kill(); } catch (e) { /* 이미 끝났다 */ } } }
    process.on('exit', kill);

    spawn();

    return {
        stop: function () {
            state.stopped = true;
            process.removeListener('exit', kill);
            if (state.timer) { clearTimeout(state.timer); state.timer = null; }
            kill();
        },
        // 살아 있는 자식(ChildProcess) 또는 null
        current: function () { return state.child; }
    };
};

exports._next_delay = next_delay;
