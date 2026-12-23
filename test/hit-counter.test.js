'use strict';
// hit 집계를 워커 메모리에 모았다가 주기마다 쓴다 (성능 1단계, 2026-12-18) — mobius/hit_counter.js.
//
// 지키는 것
//   1. 센 날짜(UTC)의 행에, 바인딩별로, 상대 증분으로 쓴다
//   2. 쓰기에 실패한 몫은 다시 모아 다음 주기에 쓴다 — 커넥션을 못 얻어도, 행 하나가 실패해도
//   3. 커넥션은 한 주기에 하나 빌리고 한 번 반납한다. 셀 것이 없으면 빌리지 않는다
//   4. app.js 는 워커와 단일 프로세스에서만 타이머를 건다 — 마스터는 요청을 처리하지 않는다

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const hit = require(path.join(ROOT, 'mobius', 'hit_counter.js'));

// DB 대역 — 빌림·반납·쓰기를 기록한다. fail 에 ct 를 넣으면 그 행 쓰기가 실패한다.
function fakeDb(opts) {
    opts = opts || {};
    const log = { borrowed: 0, released: 0, writes: [] };
    return {
        log: log,
        getConnection: function (cb) {
            log.borrowed++;
            setImmediate(() => cb(opts.noConn ? '500-1' : '200', { id: log.borrowed }));
        },
        release: function () { log.released++; },
        write: function (conn, ct, http, mqtt, coap, ws, cb) {
            setImmediate(() => {
                if ((opts.fail || []).indexOf(ct) >= 0) { cb(new Error('write failed')); return; }
                log.writes.push({ ct, http, mqtt, coap, ws });
                cb(null);
            });
        }
    };
}
const flush = (deps) => new Promise((r) => hit.flush(deps, (w, again) => r({ written: w, again: again })));

const D1 = new Date(Date.UTC(2026, 11, 18, 23, 59, 59));
const D2 = new Date(Date.UTC(2026, 11, 19, 0, 0, 1));

test('바인딩별로 세고 모르는 바인딩은 세지 않는다', async () => {
    ['H', 'H', 'M', 'C', 'W', 'X', '', undefined].forEach((b) => hit.add(b, D1));
    const db = fakeDb();
    assert.deepStrictEqual(await flush(db), { written: 1, again: 0 });
    assert.deepStrictEqual(db.log.writes, [{ ct: '20261218', http: 2, mqtt: 1, coap: 1, ws: 1 }]);
    assert.deepStrictEqual(hit.pending(), {}, '쓴 뒤에도 메모리에 남았다');
});

test('센 때의 UTC 날짜 행에 쓴다 — 자정을 넘겨 써도 전날 몫은 전날에', async () => {
    hit.add('H', D1); hit.add('H', D2); hit.add('H', D2);
    const db = fakeDb();
    await flush(db);
    assert.deepStrictEqual(db.log.writes, [
        { ct: '20261218', http: 1, mqtt: 0, coap: 0, ws: 0 },
        { ct: '20261219', http: 2, mqtt: 0, coap: 0, ws: 0 }
    ]);
    assert.strictEqual(db.log.borrowed, 1, '한 주기에 커넥션을 ' + db.log.borrowed + '번 빌렸다');
    assert.strictEqual(db.log.released, 1, '한 주기에 ' + db.log.released + '번 반납했다');
});

test('셀 것이 없으면 커넥션을 빌리지 않는다', async () => {
    const db = fakeDb();
    assert.deepStrictEqual(await flush(db), { written: 0, again: 0 });
    assert.strictEqual(db.log.borrowed, 0);
});

test('커넥션을 못 얻으면 모은 것을 다음 주기로 미룬다', async () => {
    hit.add('H', D1); hit.add('H', D1);
    const down = fakeDb({ noConn: true });
    assert.deepStrictEqual(await flush(down), { written: 0, again: 1 });
    assert.strictEqual(down.log.released, 0, '얻지 못한 커넥션을 반납했다');

    hit.add('H', D1);
    const up = fakeDb();
    await flush(up);
    assert.deepStrictEqual(up.log.writes, [{ ct: '20261218', http: 3, mqtt: 0, coap: 0, ws: 0 }],
        '미룬 2 와 새로 센 1 을 합쳐 써야 한다');
});

test('한 행 쓰기가 실패하면 그 행만 미루고 나머지는 쓴다', async () => {
    hit.add('H', D1); hit.add('M', D2);
    const db = fakeDb({ fail: ['20261218'] });
    assert.deepStrictEqual(await flush(db), { written: 1, again: 1 });
    assert.deepStrictEqual(db.log.writes, [{ ct: '20261219', http: 0, mqtt: 1, coap: 0, ws: 0 }]);
    assert.strictEqual(db.log.released, 1);
    assert.deepStrictEqual(hit.pending(), { '20261218': { http: 1, mqtt: 0, coap: 0, ws: 0 } });

    const again = fakeDb();
    await flush(again);
    assert.deepStrictEqual(again.log.writes, [{ ct: '20261218', http: 1, mqtt: 0, coap: 0, ws: 0 }]);
});

test('쓰는 중에 센 것은 잃지 않는다', async () => {
    hit.add('H', D1);
    const db = fakeDb();
    const p = flush(db);
    hit.add('H', D1);              // flush 가 떼어 간 뒤에 들어온 요청
    await p;
    assert.deepStrictEqual(db.log.writes, [{ ct: '20261218', http: 1, mqtt: 0, coap: 0, ws: 0 }]);
    assert.deepStrictEqual(hit.pending(), { '20261218': { http: 1, mqtt: 0, coap: 0, ws: 0 } });
    await flush(fakeDb());
});

test('주기는 60초이고 타이머가 프로세스 종료를 붙잡지 않는다', () => {
    assert.strictEqual(hit.FLUSH_MS, 60 * 1000);
    const t = hit.start(fakeDb());
    try {
        assert.strictEqual(t.hasRef(), false, '타이머가 ref 되어 있다 — 워커 종료를 막는다');
    } finally {
        clearInterval(t);
    }
});

// ── app.js: 워커와 단일 프로세스만 타이머를 건다 ─────────────────────

const APP = app_source.read()
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split(/\r?\n/).map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');

test('app.js — 워커는 세어 보내기만(start_relay), DB 에 쓰는 start 는 클러스터를 끈 갈래 한 곳', () => {
    const master = APP.indexOf('if (cluster.isMaster) {');
    const worker = APP.indexOf("backstop.install('worker');");
    assert.ok(master > 0 && worker > master, '마스터·워커 갈래를 찾지 못했다');
    const find = (needle) => {
        const out = [];
        for (let at = APP.indexOf(needle); at >= 0; at = APP.indexOf(needle, at + 1)) { out.push(at); }
        return out;
    };
    const starts = find('hit_counter.start(');
    assert.strictEqual(starts.length, 1, 'hit_counter.start 호출이 ' + starts.length + '곳이다 — 클러스터를 끈 갈래 하나');
    assert.ok(starts[0] > worker, '마스터 블록에서 hit_counter.start 를 부른다');
    const relays = find('hit_counter.start_relay(');
    assert.strictEqual(relays.length, 2, 'start_relay 가 ' + relays.length + '곳이다 — 마스터 하나, 워커 하나');
    assert.ok(relays[0] > master && relays[0] < worker, '마스터 블록에 start_relay 가 없다');
    assert.ok(relays[1] > worker && relays[1] < starts[0], "워커 블록(backstop.install('worker') 뒤)에 start_relay 가 없다");
    // 워커 블록은 hit_deps 를 부르지 않는다 — DB 에 쓰지 않는다
    const worker_block = APP.slice(worker, starts[0]);
    assert.ok(worker_block.indexOf('hit_deps(') < 0, '워커가 hit_deps 를 부른다');
    // 마스터는 워커의 메시지를 받아 모은다
    const master_block = APP.slice(master, worker);
    assert.ok(master_block.indexOf("cluster.on('message'") > 0, "마스터에 cluster.on('message' 가 없다");
    assert.ok(master_block.indexOf('HIT_MSG') > 0, '마스터에 HIT_MSG 가 없다');
    // 클러스터 갈래가 모듈을 읽는 도중에 부르므로 접점은 호이스팅되는 함수 선언이어야 한다
    assert.ok(/^function hit_deps\(\)/m.test(APP), 'hit_deps 가 함수 선언이 아니다 — 부르는 시점에 undefined 일 수 있다');
    assert.ok(/write:\s*db_sql\.set_hit_n/.test(APP), 'hit_deps 의 write 가 set_hit_n(상대 증분)이 아니다');
});
