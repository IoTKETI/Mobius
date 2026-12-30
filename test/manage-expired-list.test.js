'use strict';
/**
 * 만료 목록과 집계는 타입을 고르지 않으면 cin 을 뺀다 (2026-12-30).
 *
 * 배포(keti-server)의 lookup 은 cin 이 99.9% 이고 et 인덱스가 없다. 타입 없이 부르면 전부 정렬하느라 10초 상한에 걸려
 * 목록이 나오지 않았다. cin 을 빼면 idx_lookup_ty 로 44,411행만 읽는다(153ms). cin 은 컨테이너와 함께 지워진다.
 */
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./manage_app_helper');

const PAST = '20200101T000000', FUTURE = '20991231T000000';
let h, cookie, seq = 0;

const run = (sql, args) => new Promise((resolve, reject) =>
    h.db.run(h.db.raw(sql, args || []), h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r))));
const put = (ty, ri, et) => run("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values (?, ?, ?, ?, 0, ?, ?, ?, '[]', '[]', '[]', '[]', ?, '')",
    [ri.slice(0, ri.lastIndexOf('/')) || '/', ri, ty, PAST, ri.slice(ri.lastIndexOf('/') + 1), PAST, et, 'sri-' + (++seq)]);
const get = async (p) => (await h.request('GET', p, undefined, { Cookie: cookie })).body;

test.before(async () => {
    h = await boot({ cse: null });
    await h.seed('root', 'pw-for-test-1', 'admin');
    cookie = await h.login('root', 'pw-for-test-1');
    await put(5, '/Mobius', FUTURE);
    await put(2, '/Mobius/a', PAST);
    await put(3, '/Mobius/a/c', PAST);
    await put(3, '/Mobius/a/d', FUTURE);
    await put(23, '/Mobius/a/c/s', PAST);
    for (let i = 0; i < 5; i++) { await put(4, '/Mobius/a/c/i' + i, PAST); }
});
test.after(async () => { await h.close(); });

test('타입을 고르지 않은 목록에는 cin 이 없다', async () => {
    const r = await get('/api/expired');
    assert.deepStrictEqual(r.rows.map((x) => x.ri), ['/Mobius/a', '/Mobius/a/c', '/Mobius/a/c/s']);
    assert.strictEqual(r.more, false);
});

test('쪽을 넘겨도 cin 은 끼지 않는다', async () => {
    const one = await get('/api/expired?limit=2');
    assert.strictEqual(one.more, true);
    const two = await get('/api/expired?limit=2&afterEt=' + one.nextEt + '&afterRi=' + encodeURIComponent(one.nextRi));
    assert.deepStrictEqual(two.rows.map((x) => x.ri), ['/Mobius/a/c/s']);
});

test('타입을 고르면 고른 것만 나온다', async () => {
    assert.deepStrictEqual((await get('/api/expired?types=3')).rows.map((x) => x.ri), ['/Mobius/a/c']);
});

test('집계는 cin 을 빼고 끝까지 센다', async () => {
    const r = await get('/api/expired/summary');
    assert.deepStrictEqual(r.byType, { 2: 1, 3: 1, 23: 1 });
    assert.strictEqual(r.counted, 3);
    assert.ok(!('capped' in r) && !('cap' in r), '상한 없이 센다');
});
