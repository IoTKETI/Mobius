'use strict';
/**
 * 관리 프로세스가 마스터에서 받은 hit 몫을 DB 에 쓴다 (콘솔 포털 §6.7).
 * 워커가 세어 마스터로, 마스터가 이리로 보낸다 — mobius/hit_counter.js 머리말.
 * 받자마자 flush 한다(주기는 보내는 쪽 60초가 정한다). 쓰기에 실패한 행은 hit_counter 가
 * 메모리에 되돌려 다음 메시지 때 다시 쓴다.
 *
 * server.js 는 이것을 DB 연결 뒤에 건다. 그 앞에 마스터가 보낸 메시지는 Node 가 'message' 리스너가 생길 때까지
 * 쌓아 두었다가 첫 리스너에 주므로 잃지 않는다 — 다른 'message' 리스너가 먼저 붙으면 그리로 간다(test/hit-relay.test.js).
 *
 * @param proc  process 와 같은 on('message') 를 가진 것(시험은 EventEmitter)
 * @param deps  { getConnection, release, write } — hit_counter.flush 와 같다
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
