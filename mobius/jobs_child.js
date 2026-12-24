'use strict';
/*
 * Starts the periodic jobs process (mobius/jobs_process.js) as a **child process** of the master.
 * The policy (always restart, growing delay, one at a time) is in mobius/keep_child.js.
 */
var keep_child = require('./keep_child');

exports.start = function (opts) {
    return keep_child.start(Object.assign({}, opts, { tag: '[jobs]', what: '주기 작업 프로세스' }));
};

exports._next_delay = keep_child._next_delay;
