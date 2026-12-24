'use strict';
/**
 * The management process writes the hit counts it receives from the master to the DB.
 * Workers count and send to the master, and the master sends them here (header of mobius/hit_counter.js).
 * Each message is flushed as soon as it arrives (the interval is the 60 seconds of the sender). Rows that fail to write are put
 * back into memory by hit_counter and written again with the next message.
 *
 * server.js installs this after the DB connection. Messages the master sent before that are not lost: Node holds them until a
 * 'message' listener exists and hands them to the first one, so another 'message' listener attached first would get them (test/hit-relay.test.js).
 *
 * @param proc  something with on('message') like process (an EventEmitter in tests)
 * @param deps  { getConnection, release, write }, as for hit_counter.flush
 */
var hit_counter = require('../hit_counter');

exports.install = function (proc, deps) {
    proc.on('message', function (msg) {
        if (!msg || msg.type !== hit_counter.HIT_MSG) {
            return;
        }
        hit_counter.add_rows(msg.rows);
        hit_counter.flush(deps);
    });
};
