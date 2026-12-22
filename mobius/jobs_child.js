'use strict';
/*
 * 주기 작업 프로세스(mobius/jobs_process.js)를 마스터의 **자식 프로세스**로 띄운다.
 * 정책(언제나 다시 띄운다 · 간격을 늘려 간다 · 한 번에 하나)은 mobius/keep_child.js 에 있다.
 */
var keep_child = require('./keep_child');

exports.start = function (opts) {
    return keep_child.start(Object.assign({}, opts, { tag: '[jobs]', what: '주기 작업 프로세스' }));
};

exports._next_delay = keep_child._next_delay;
