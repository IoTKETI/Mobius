'use strict';
// 콘솔 주소를 기동 로그의 끝에 한 번 더 찍는 것(mobius/console_notice.js)과 관리 프로세스가 마스터에 주소를 알리는 길.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const console_notice = require('../mobius/console_notice');
const keep_child = require('../mobius/keep_child');
const server = require('../mobius/manage/server');
const schema = require('../mobius/conf_schema');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const URLS = ['http://192.168.0.10:7580', 'http://10.0.0.3:7580'];
const msg = (urls) => ({ type: console_notice.MSG, urls: urls });

function make(workers) {
    const lines = [];
    return { lines, n: console_notice.create({ workers: workers, delayMs: 5, log: (s) => lines.push(s) }) };
}

test('워커가 모두 뜨고 콘솔도 떴을 때 한 번만 찍는다 — 어느 쪽이 먼저든', async function () {
    const a = make(2);
    a.n.on_message(msg(URLS));
    a.n.worker_up();
    await wait(30);
    assert.deepStrictEqual(a.lines, [], '워커가 다 뜨기 전에 찍었다');
    a.n.worker_up();
    await wait(30);
    assert.deepStrictEqual(a.lines, URLS.map((u) => '콘솔: ' + u));
    a.n.worker_up();                      // 되살아난 워커
    a.n.on_message(msg(URLS));            // 되살아난 콘솔
    await wait(30);
    assert.strictEqual(a.lines.length, 2, '두 번 찍었다');

    const b = make(1);
    b.n.worker_up();
    await wait(30);
    assert.deepStrictEqual(b.lines, [], '콘솔이 뜨기 전에 찍었다');
    b.n.on_message(msg([URLS[0]]));
    await wait(30);
    assert.deepStrictEqual(b.lines, ['콘솔: ' + URLS[0]]);
});

test('콘솔 주소가 아닌 메시지는 버린다', async function () {
    const a = make(1);
    a.n.worker_up();
    [null, 'x', { type: 'hit', rows: [] }, { type: console_notice.MSG }, { type: console_notice.MSG, urls: 'http://x' }].forEach((m) => a.n.on_message(m));
    await wait(30);
    assert.deepStrictEqual(a.lines, []);
});

test('keep_child — 자식이 보낸 메시지를 on_message 로 넘긴다. 되살아난 자식의 것도', async function () {
    const kids = [], got = [];
    const fork = () => { const c = new EventEmitter(); c.pid = 1 + kids.length; c.kill = () => {}; kids.push(c); return c; };
    const h = keep_child.start({ script: 's', tag: '[t]', what: 'x', fork: fork, log: { log() {}, error() {} }, minDelayMs: 1, on_message: (m) => got.push(m) });
    try {
        kids[0].emit('message', 'a');
        kids[0].emit('exit', 1, null);
        await wait(40);
        assert.strictEqual(kids.length, 2);
        kids[1].emit('message', 'b');
        assert.deepStrictEqual(got, ['a', 'b']);
    } finally { h.stop(); }
});

test('server.console_conf — 콘솔 키마다 실제로 쓰는 값. 없거나 틀린 값은 기본값이다', function () {
    const c = server.console_conf({ adminPort: 7581, adminLan: true, csebaseport: '7579' }, schema);
    assert.deepStrictEqual(Object.keys(c).sort(), schema.console_keys().sort());
    assert.strictEqual(c.adminPort, 7581);
    assert.strictEqual(c.adminLan, 'off', "손으로 적은 true 는 off 로 돈다");
    assert.strictEqual(c.adminHost, '127.0.0.1');
    assert.ok(!('csebaseport' in c));
});

test('배선 — 관리 프로세스는 듣기 시작한 뒤 기록하고 알리며, 마스터는 워커의 listening 과 그 메시지를 센다', function () {
    const strip = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const s = strip('mobius/manage/server.js');
    const listen = s.indexOf('app.listen(PORT, HOST');
    assert.ok(listen > 0 && s.indexOf('write_console(') > listen && s.indexOf('console_notice.MSG') > listen);
    const a = strip('app.js');
    assert.match(a, /cluster\.on\('listening', [^\n]*worker_up\(\)/);
    assert.match(a, /on_message: notice\.on_message/);
});
