'use strict';
/*
 * Always runs the management process (mobius/manage/server.js) as a **child process** of the master.
 * Same policy as the periodic job process (mobius/keep_child.js): it is always restarted when it dies, and Mobius keeps
 * running even when it cannot start.
 *
 * send is one IPC message from the master to the management process. With no child or a broken channel the callback gets an error.
 */
var keep_child = require('./keep_child');

exports.start = function (opts) {
    var h = keep_child.start(Object.assign({}, opts, { tag: '[manage]', what: '관리 프로세스' }));
    return {
        stop: h.stop,
        send: function (msg, cb) {
            var child = h.current();
            if (!child || !child.connected) { return cb(new Error('관리 프로세스가 없다')); }
            try {
                child.send(msg, function (err) { cb(err || null); });
            } catch (e) {
                cb(e);
            }
        }
    };
};
