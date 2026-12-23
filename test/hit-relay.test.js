'use strict';
// hit 쓰기를 관리 프로세스로 — 워커는 세어 마스터에 보내고, 마스터가 관리 프로세스에 넘기며,
// 관리 프로세스가 set_hit_n 으로 쓴다 (mobius/hit_counter.js · mobius/manage/hit_sink.js).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const ROOT = path.join(__dirname, '..');
const hit = require(path.join(ROOT, 'mobius', 'hit_counter.js'));
const manage_child = require(path.join(ROOT, 'mobius', 'manage_child.js'));

const D1 = new Date(Date.UTC(2026, 11, 18, 12, 0, 0));

function drain() {   // 앞 시험이 남긴 몫을 비운다
    return new Promise((r) => hit.flush({
        getConnection: (cb) => cb('200', {}), release: () => {}, write: (c, a, b, d, e, f, cb) => cb(null)
    }, r));
}
const relay = (send) => new Promise((r) => hit.relay(send, (sent, back) => r({ sent, back })));

function fakeDb() {
    const log = { writes: [], released: 0 };
    return {
        log,
        getConnection: (cb) => setImmediate(() => cb('200', {})),
        release: () => { log.released++; },
        write: (conn, ct, http, mqtt, coap, ws, cb) => setImmediate(() => { log.writes.push({ ct, http, mqtt, coap, ws }); cb(null); })
    };
}

test('relay — 보낸 몫은 메모리에서 빠지고, 보내기가 실패하면 되돌린다', async () => {
    await drain();
    hit.add('H', D1); hit.add('H', D1); hit.add('M', D1);
    let got = null;
    let r = await relay((rows, cb) => { got = rows; cb(new Error('끊김')); });
    assert.deepStrictEqual(got, [{ ct: '20261218', http: 2, mqtt: 1, coap: 0, ws: 0 }]);
    assert.deepStrictEqual(r, { sent: 0, back: 1 });
    assert.deepStrictEqual(hit.pending(), { '20261218': { http: 2, mqtt: 1, coap: 0, ws: 0 } }, '되돌리지 않았다');

    hit.add('H', D1);
    r = await relay((rows, cb) => { got = rows; cb(null); });
    assert.deepStrictEqual(got, [{ ct: '20261218', http: 3, mqtt: 1, coap: 0, ws: 0 }]);
    assert.deepStrictEqual(r, { sent: 1, back: 0 });
    assert.deepStrictEqual(hit.pending(), {}, '보낸 몫이 메모리에 남았다');
});

test('relay — 셀 것이 없으면 send 를 부르지 않는다', async () => {
    await drain();
    let called = 0;
    const r = await relay((rows, cb) => { called++; cb(null); });
    assert.strictEqual(called, 0);
    assert.deepStrictEqual(r, { sent: 0, back: 0 });
});

test('add_rows — 같은 날짜는 합치고 모양이 틀린 행은 버린다', async () => {
    await drain();
    hit.add_rows([
        { ct: '20261218', http: 1, mqtt: 0, coap: 0, ws: 0 },
        { ct: '20261218', http: 2, mqtt: 1, coap: 0, ws: 0 },
        { ct: '2026-12-18', http: 5, mqtt: 0, coap: 0, ws: 0 },
        { ct: '20261219', http: -1, mqtt: 0, coap: 0, ws: 0 },
        { ct: '20261219', http: 1.5, mqtt: 0, coap: 0, ws: 0 },
        { ct: '20261219', http: '3', mqtt: 0, coap: 0, ws: 0 },
        null, 7
    ]);
    assert.deepStrictEqual(hit.pending(), { '20261218': { http: 3, mqtt: 1, coap: 0, ws: 0 } });
    hit.add_rows('x'); hit.add_rows(undefined);   // 목록이 아니면 아무 일도 없다
    await drain();
});

test('마스터 — 관리 프로세스가 없는 동안 모은 몫을 다시 뜬 뒤에 넘긴다', async () => {
    await drain();
    const calls = [];
    const fk = function (script, args, opts) {
        const child = new EventEmitter();
        child.pid = 3000; child.connected = false; child.kill = function () {};
        child.sent = [];
        child.send = function (msg, cb) { child.sent.push(msg); if (cb) { cb(null); } return true; };
        calls.push(child);
        return child;
    };
    const h = manage_child.start({
        script: 's', fork: fk, log: { log: () => {}, error: () => {} }, minDelayMs: 1000, maxDelayMs: 1000
    });
    // 마스터가 거는 것과 같은 모양
    const send = (rows, cb) => h.send({ type: hit.HIT_MSG, rows: rows }, cb);
    try {
        hit.add_rows([{ ct: '20261218', http: 2, mqtt: 0, coap: 0, ws: 0 }]);
        await relay(send);
        hit.add_rows([{ ct: '20261218', http: 1, mqtt: 1, coap: 0, ws: 0 }]);
        await relay(send);
        assert.deepStrictEqual(calls[0].sent, [], '끊긴 동안 보냈다');

        calls[0].connected = true;
        const r = await relay(send);
        assert.deepStrictEqual(r, { sent: 1, back: 0 });
        assert.deepStrictEqual(calls[0].sent, [
            { type: 'mobius:hit', rows: [{ ct: '20261218', http: 3, mqtt: 1, coap: 0, ws: 0 }] }
        ]);
    } finally { h.stop(); }
});

test('hit_sink — 받자마자 set_hit_n 으로 쓴다', async () => {
    await drain();
    const sink = require(path.join(ROOT, 'mobius', 'manage', 'hit_sink.js'));
    const proc = new EventEmitter();
    const db = fakeDb();
    sink.install(proc, db);
    proc.emit('message', { type: 'other', rows: [{ ct: '20261218', http: 9, mqtt: 0, coap: 0, ws: 0 }] });
    proc.emit('message', { type: hit.HIT_MSG, rows: [{ ct: '20261218', http: 4, mqtt: 0, coap: 0, ws: 0 }] });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(db.log.writes, [{ ct: '20261218', http: 4, mqtt: 0, coap: 0, ws: 0 }]);
    assert.strictEqual(db.log.released, 1);
});

// ── 소스 위치 ────────────────────────────────────────────────────────
function strip(file) {
    return fs.readFileSync(path.join(ROOT, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .split(/\r?\n/).map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
}

test('관리 프로세스 — DB 연결 뒤 hit_sink 를 건다', () => {
    const src = strip('mobius/manage/server.js');
    assert.ok(/hit_sink\.install\(process/.test(src), 'hit_sink.install 이 없다');
    assert.ok(/write:\s*db_sql\.set_hit_n/.test(src), 'write 가 set_hit_n 이 아니다');
    assert.ok(src.indexOf('db.connect(') < src.indexOf('hit_sink.install('), 'DB 연결 앞에서 건다');
});

// 관리 프로세스는 conf_load · db.connect 가 끝난 **뒤에** hit_sink 의 'message' 리스너를 건다. 그 사이 마스터가 보낸 몫을
// 잃지 않는 것은 Node 가 'message' 리스너가 생길 때까지 받은 메시지를 쌓아 두었다가 첫 리스너가 붙으면 내보내기
// 때문이다(internal/child_process 의 kPendingMessages — Node 22.23 · 24.22 에서 확인, 2026-12-23). 아래 둘이 그 전제를 지킨다.
test("IPC — 'message' 리스너가 붙기 전에 온 메시지도 붙은 뒤에 받는다(동기로 막힌 동안 · 비동기 틈 모두)", async () => {
    const os = require('node:os');
    const { fork } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-ipc-'));
    const child_js = path.join(dir, 'child.js');
    fs.writeFileSync(child_js, [
        "var t0 = Date.now(); while (Date.now() - t0 < 200) {}",
        "setTimeout(function () {",
        "  var got = [];",
        "  process.on('message', function (m) { got.push(m.n); if (got.length === 2) { process.send(got); } });",
        "}, 300);"
    ].join('\n'));
    try {
        const got = await new Promise((resolve, reject) => {
            const c = fork(child_js);
            const timer = setTimeout(() => { c.kill(); reject(new Error('자식이 메시지를 받지 못했다')); }, 5000);
            c.on('message', (m) => { clearTimeout(timer); c.kill(); resolve(m); });
            c.send({ n: 1 });                                  // 자식이 동기로 막힌 동안
            setTimeout(() => c.send({ n: 2 }), 350);          // 자식의 비동기 틈(리스너 전)
        });
        assert.deepStrictEqual(got, [1, 2]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("관리 프로세스 — 'message' 리스너는 hit_sink 하나다(다른 것이 먼저 붙으면 쌓인 몫이 그리로 간다)", () => {
    const src = strip('mobius/manage/server.js');
    assert.ok(!/process\.(on|once|addListener|prependListener)\(\s*['"]message['"]/.test(src), 'server.js 가 직접 message 리스너를 건다');
    const sink = strip('mobius/manage/hit_sink.js');
    assert.strictEqual((sink.match(/\.on\(\s*['"]message['"]/g) || []).length, 1);
});

test('관리 프로세스 — 마스터가 사라지면(IPC disconnect) 끝낸다', () => {
    // 이것이 없으면 마스터가 죽은 뒤에도 7580 을 쥐어 다음 기동의 관리 프로세스가 못 뜬다
    const src = strip('mobius/manage/server.js');
    const at = src.indexOf("process.on('disconnect'");
    assert.ok(at > 0, "process.on('disconnect') 가 없다");
    assert.ok(/process\.exit\(/.test(src.slice(at, at + 400)), 'disconnect 핸들러가 프로세스를 끝내지 않는다');
});
