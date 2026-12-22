'use strict';
/*
 * 관리 프로세스(mobius/manage/server.js)를 마스터의 **자식 프로세스**로 늘 띄운다.
 * 주기 작업 프로세스와 같은 정책이다(mobius/keep_child.js) — 죽으면 언제나 다시 띄우고, 뜨지 못해도
 * Mobius 는 계속 돈다.
 *
 * send 는 마스터가 관리 프로세스에 보내는 IPC 한 통이다. 자식이 없거나 채널이 끊겼으면 콜백으로 오류를 낸다.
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
