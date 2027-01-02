'use strict';
/*
 * Prints the addresses of the console once more, at the **end** of the start-up log.
 *
 * The admin process prints its address when it starts listening (manage/server.js), but the workers are still starting then and their logs push
 * that line off the screen. So the primary prints it after every worker is listening and the admin process has reported its addresses.
 * Later, `npm run status` prints the same addresses (the console record of boot_record).
 *
 *   var notice = create({ workers, delayMs?, log? });
 *   cluster.on('listening', () => notice.worker_up());     one worker started listening
 *   manage_child.start({ on_message: notice.on_message })  { type: MSG, urls: [...] }
 */

// type of the admin process -> primary IPC message
exports.MSG = 'console_urls';

// Time to let the lines printed after the last worker starts listening (such as the CSEBase check) go by. If it is wrong, only the order of the lines changes.
var DELAY_MS = 1000;

exports.create = function (opts) {
    var left = opts.workers;
    var delay = (opts.delayMs > 0) ? opts.delayMs : DELAY_MS;
    var log = opts.log || function (s) { console.log(s); };
    var urls = null;
    var scheduled = false;

    function check() {
        if (scheduled || left > 0 || urls === null) { return; }
        scheduled = true;   // not printed again for a respawned worker or console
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
