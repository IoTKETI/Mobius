'use strict';
// 한 경로의 cin 을 나눠 지우는 함수(mobius/cin_purge.js)의 계약. 이 함수는 카운터 · 경계 · 휴지통 표를 모른다 — 부르는 쪽이 조각마다
// before(지워도 되는가) · after(지운 만큼 고친다)를 같은 트랜잭션 안에서 한다.
const test = require('node:test');
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const p = lib.p;

let env = null, T = null, cin_purge = null, n = 0;
const C = () => '/Mobius/p' + (++n);
test.before(async () => {
    env = await lib.open_sqlite('cin-purge');
    cin_purge = require(lib.M('cin_purge.js'));
    T = lib.tree(env);
    await T.cse();
});
test.after(async () => { await env.close(); });

async function box(count) {
    const c = C();
    await T.cnt('/Mobius', c.slice(8));
    for (let i = 0; i < count; i++) { await T.cin(c, 'i' + String(i).padStart(3, '0')); }
    return c;
}
const run = (pi, opts) => p((cb) => cin_purge.run(env.conn, pi, opts || {}, cb));
const left = async (c) => T.ris("pi = ? and ty = '4'", [c]);

test('오래된 것부터 조각마다 지우고, 끝나면 done 이다', async () => {
    const c = await box(25), calls = [];
    let ticks = 0;
    const r = await run(c, { chunk: 10, onProgress: () => { ticks++; }, before: (t, next) => { calls.push('before'); next(null, true); },
        after: (t, k, bytes, next) => { calls.push([k, bytes]); next(null); } });
    assert.deepStrictEqual(r, { deleted: 25, bytes: 250, done: true, stopped: false });
    assert.deepStrictEqual(calls, ['before', [10, 100], 'before', [10, 100], 'before', [5, 50]]);
    assert.strictEqual(ticks, 3);
    assert.deepStrictEqual(await left(c), []);
});

test('before 가 막으면 그 조각을 지우지 않고 멈춘다', async () => {
    const c = await box(25);
    let k = 0;
    const r = await run(c, { chunk: 10, before: (t, next) => next(null, k++ < 1) });
    assert.deepStrictEqual(r, { deleted: 10, bytes: 100, done: false, stopped: true });
    assert.strictEqual((await left(c)).length, 15);
    assert.strictEqual((await left(c))[0], c + '/i010');       // 오래된 것부터 지웠다
});

test('예산이 다하면 그 조각을 끝으로 멈춘다 — 0 이어도 한 조각은 지운다', async () => {
    const c = await box(12);
    assert.deepStrictEqual(await run(c, { chunk: 5, budgetMs: 0 }), { deleted: 5, bytes: 50, done: false, stopped: false });
    assert.deepStrictEqual(await run(c, { chunk: 5, budgetMs: 0 }), { deleted: 5, bytes: 50, done: false, stopped: false });
    assert.deepStrictEqual(await run(c, { chunk: 5, budgetMs: 0 }), { deleted: 2, bytes: 20, done: true, stopped: false });
});

test('upto 를 주면 그 자리까지만 지운다 — ri 가 비었으면 그 시각은 들지 않는다', async () => {
    const c = await box(5);
    const at = await T.raw('select ct, ri from lookup where pi = ? order by ct', [c]);
    assert.deepStrictEqual(await run(c, { chunk: 2, upto: { ct: at[1].ct, ri: '' } }), { deleted: 1, bytes: 10, done: true, stopped: false });
    assert.deepStrictEqual(await run(c, { chunk: 2, upto: { ct: at[2].ct, ri: at[2].ri } }), { deleted: 2, bytes: 20, done: true, stopped: false });
    assert.deepStrictEqual(await left(c), [at[3].ri, at[4].ri]);
});

test('before 나 after 가 실패하면 그 조각을 되돌리고 실패를 올린다', async () => {
    const c = await box(3);
    for (const o of [{ before: (t, next) => next(true, { code: 'X' }) }, { after: (t, k, b, next) => next(true, { code: 'X' }) }]) {
        const out = await new Promise((res) => cin_purge.run(env.conn, c, o, (e, d) => res([e, d])));
        assert.deepStrictEqual(out, [true, { code: 'X' }]);
        assert.strictEqual((await left(c)).length, 3);
    }
});

test('cin 행이 없는 lookup 행은 지우지만 after 의 건수와 바이트에 넣지 않는다', async () => {
    const c = await box(2), got = [];
    await p((cb) => env.sql.insert_lookup(env.conn, T.base(c, 'orphan', 4, { cs: 99 }), cb));
    const r = await run(c, { after: (t, k, b, next) => { got.push([k, b]); next(null); } });
    assert.deepStrictEqual([r.deleted, r.bytes, got], [3, 20, [[2, 20]]]);
    assert.deepStrictEqual(await left(c), []);
});

test('자식 컨테이너 · 구독과 형제의 cin 은 그대로다', async () => {
    const c = await box(1);
    await T.cnt(c, 'k'); await T.cin(c + '/k', 'i'); await T.sub(c, 's');
    const near = c + '0'; await T.cnt('/Mobius', near.slice(8)); await T.cin(near, 'i');
    await run(c);
    assert.deepStrictEqual(await T.ris('ri like ?', [c + '%']), [c, near, near + '/i', c + '/k', c + '/k/i', c + '/s'].sort());
});
