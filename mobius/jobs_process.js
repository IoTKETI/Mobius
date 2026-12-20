'use strict';
/*
 * 주기 작업 프로세스의 진입점 — 마스터가 mobius/jobs_child.js 로 띄운다. 사람이 직접 띄우지 않는다.
 *
 *   설정(conf.json) → DB 연결 → 데이터 스위치 → mobius/periodic_jobs.js 의 start
 *
 * **여기서는 멈추느니 끝낸다.** 어느 단계든 실패하거나 주기 작업이 굳으면 1 로 끝내고, 마스터가 새로 띄운다.
 * 프로세스가 끝나면 앞의 흐름과 그 커넥션도 함께 사라지므로, 래치를 푸는 것과 달리 두 흐름이 겹치지 않는다.
 *
 * 마스터가 사라지면(pm2 stop 의 SIGINT 는 마스터의 exit 핸들러를 거치지 않는다) IPC 채널이 닫히고 여기도 끝난다 —
 * 안 그러면 재기동한 Mobius 의 주기 작업과 둘이 된다.
 */
var backstop = require('./backstop');
var latch = require('./latch');

var WATCH_MS = 60 * 1000;

/**
 * @param opts { file, watchMs, minStaleMs } — 시험용. 진입점은 빈 객체로 부른다.
 */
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

        // 정상 진전 간격(약 100초)보다 짧은 임계는 멀쩡한 프로세스를 끝낸다 — 손으로 고친 conf.json 도 여기서 막는다.
        var floor = (opts.minStaleMs >= 0) ? opts.minStaleMs : latch.MIN_STALE_MS;
        if (global.latchStaleMs > 0 && global.latchStaleMs < floor) { global.latchStaleMs = floor; }

        // 감시를 DB 보다 **먼저** 건다. 아래 사슬의 콜백 하나가 영영 안 와도 'jobs_start' 가 굳은 것으로 잡힌다.
        latch.enter('jobs_start');
        setInterval(function () {
            var stuck = latch.sweep();
            if (stuck.length > 0) { fail('주기 작업이 굳었다(' + stuck.join(', ') + ')'); }
        }, opts.watchMs || WATCH_MS);

        require('./db').connect(function (rsc) {
            if (rsc !== '1') { return fail('DB 연결 실패 (' + rsc + ')'); }
            // 스위치를 못 읽은 채 돌면 카운터 트리거(026)가 있는 DB 에서 정리한 cin 을 두 번 뺀다.
            require('./db_bootstrap').readDataSwitches(function (e, ok) {
                if (!ok) { return fail('데이터 스위치를 읽지 못했다'); }
                latch.leave('jobs_start');
                require('./periodic_jobs').start();
            });
        });
    });
};

if (require.main === module) { exports.run({}); }
