'use strict';
/*
 * 콘솔에 접속할 주소를 기동 로그의 **끝에** 한 번 더 찍는다.
 *
 * 관리 프로세스는 듣기 시작할 때 주소를 찍지만(manage/server.js) 그때는 워커들이 아직 뜨는 중이라 그 줄이 워커 로그에
 * 밀려 화면에서 지나간다. 그래서 마스터가 워커가 모두 듣기 시작하고 관리 프로세스가 주소를 알려 온 뒤에 찍는다.
 * 나중에는 `npm run status` 가 같은 주소를 낸다(boot_record 의 콘솔 기록).
 *
 *   var notice = create({ workers, delayMs?, log? });
 *   cluster.on('listening', () => notice.worker_up());     워커 하나가 듣기 시작했다
 *   manage_child.start({ on_message: notice.on_message })  { type: MSG, urls: [...] }
 */

// 관리 프로세스 → 마스터 IPC 의 type
exports.MSG = 'console_urls';

// 마지막 워커가 듣기 시작한 뒤에 찍는 줄(CSEBase 확인 결과 등)이 지나가기를 기다리는 시간. 틀려도 줄 순서만 달라진다.
var DELAY_MS = 1000;

exports.create = function (opts) {
    var left = opts.workers;
    var delay = (opts.delayMs > 0) ? opts.delayMs : DELAY_MS;
    var log = opts.log || function (s) { console.log(s); };
    var urls = null;
    var scheduled = false;

    function check() {
        if (scheduled || left > 0 || urls === null) { return; }
        scheduled = true;   // 되살아난 워커나 콘솔 때문에 또 찍지 않는다
        setTimeout(function () {
            urls.forEach(function (u) { log('콘솔: ' + u); });
        }, delay).unref();
    }

    return {
        worker_up: function () {
            left--;
            check();
        },
        on_message: function (msg) {
            if (!msg || msg.type !== exports.MSG || !Array.isArray(msg.urls)) { return; }
            urls = msg.urls;
            check();
        }
    };
};
