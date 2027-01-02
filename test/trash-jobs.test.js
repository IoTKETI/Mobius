'use strict';
// 휴지통 비우기가 주기 작업으로 도는 모양(mobius/periodic_jobs.js 의 trash_purge_tick) — 얼마 뒤에 다시 도는가, 커넥션과 래치를
// 언제나 놓는가. 무엇을 지우는지는 test/trash-purge.test.js 가 본다. DB 는 쓰지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
Object.assign(global, { NOPRINT: 'true', usecsebase: 'Mobius', usecseid: '/Mobius', usespid: '//sp.test', usedb: 'sqlite', purge_sweep_ms: 10000, trash_days: 7 });
process.env.MOBIUS_SQLITE_PATH = path.join(require('node:os').tmpdir(), 'mobius-trash-jobs-' + process.pid + '.db');

const db = require(M('db')), trash = require(M('trash.js')), latch = require(M('latch.js')), jobs = require(M('periodic_jobs.js'));

let timers = [], got = [], opts = null, answer = null, code = '200';
const real = { setTimeout, setInterval, get: db.getConnection, release: db.release, tick: trash.purge_tick, log: console.log, error: console.error, enter: latch.enter, leave: latch.leave };
const held = [];

test.before(() => {
    db.getConnection = (cb) => { if (code === '200') { got.push('빌림'); cb('200', { id: 1 }); } else { cb(code); } };
    db.release = () => { got.push('놓음'); };
    trash.purge_tick = (conn, o, cb) => { opts = o; answer(cb); };
    latch.enter = (n) => { held.push(n); }; latch.leave = (n) => { held.splice(held.indexOf(n), 1); };
    console.log = console.error = () => {};
    global.setInterval = () => {}; global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); };
    // 정합은 기동하자마자 한 번 돈다 — 여기서는 커넥션을 안 줘서 넘긴다
    code = '503'; jobs.start(); code = '200';
});
test.after(() => {
    global.setTimeout = real.setTimeout; global.setInterval = real.setInterval;
    db.getConnection = real.get; db.release = real.release; trash.purge_tick = real.tick; console.log = real.log; console.error = real.error;
    latch.enter = real.enter; latch.leave = real.leave;
});

let run = null;
test('기동 1초 뒤에 처음 돈다', () => {
    const first = timers.filter((t) => t.ms === 1000);
    assert.strictEqual(first.length, 1, JSON.stringify(timers.map((t) => t.ms)));
    run = first[0].fn;
});

// 한 번 돌리고 [다음까지의 시간, 커넥션, 남은 래치] 를 본다
function once(how) {
    timers = []; got = []; answer = how;
    let thrown = null;
    try { run(); } catch (e) { thrown = e.message; }
    return { next: timers.map((t) => t.ms), got: got.slice(), held: held.filter((n) => n === 'trash_purge'), thrown };
}
const OK = { got: ['빌림', '놓음'], held: [], thrown: null };

test('남았으면 1초 뒤에, 다 했거나 실패했으면 60초 뒤에 다시 돈다 — 한 번에 20초까지', () => {
    assert.deepStrictEqual(once((cb) => cb(null, { entries: 0, cins: 10, rows: 0, more: true })), Object.assign({ next: [1000] }, OK));
    assert.deepStrictEqual(once((cb) => cb(null, { entries: 1, cins: 0, rows: 3, more: false })), Object.assign({ next: [60000] }, OK));
    assert.deepStrictEqual(once((cb) => cb(true, { code: 'X' })), Object.assign({ next: [60000] }, OK));
    assert.strictEqual(opts.budgetMs, 20000);
});

test('콜백이 두 번 와도 다음 것은 하나만 건다', () => {
    assert.deepStrictEqual(once((cb) => { cb(null, { entries: 0, cins: 0, rows: 0, more: false }); cb(null, { more: true }); }), Object.assign({ next: [60000] }, OK));
});

test('커넥션을 못 빌리거나 동기로 던져도 래치를 놓고 다음 것을 건다', () => {
    code = '503';
    assert.deepStrictEqual(once(() => {}), { next: [60000], got: [], held: [], thrown: null });
    code = '200';
    assert.deepStrictEqual(once(() => { throw new Error('터졌다'); }), { next: [60000], got: ['빌림', '놓음'], held: [], thrown: '터졌다' });
});

test('콜백이 안 오면 래치가 남는다 — 감시가 프로세스를 끝낸다', () => {
    assert.deepStrictEqual(once(() => {}), { next: [], got: ['빌림'], held: ['trash_purge'], thrown: null });
});
