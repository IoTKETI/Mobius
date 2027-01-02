'use strict';
// 지우기 · 다시 만들기를 실제 MySQL 위의 라우트로 본다 — test/trash-recreate.test.js 와 test/trash-delete.test.js(SQLite)의 짝이다.
// 스텁과 SQLite 가 못 보는 것: 트랜잭션 안의 스냅숏(REPEATABLE READ)이 방금 끝난 삭제를 보는가, 문장을 MySQL 이 받고 인덱스를 타는가.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');
const lib = require('../lib/trash_tree');
const http_cse = require('../lib/http_cse');
const p = lib.p;

lib.stub_sgn();
let f = null, cse = null, T = null, env = null, trash = null;
const M = (n) => require(path.join(lane.ROOT, 'mobius', n));
const log = console.log;
const all = async (s, a) => JSON.parse(JSON.stringify(await T.raw(s, a)));
const move = async (ri, conn) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(conn || env.conn, row, { fr: 'CAE1' }, cb));
};
const made = async (pi, ty, body) => { const r = await cse.post(pi, ty, body); return [r.status, r.rsc]; };
const shown = async (ri) => { const b = (await cse.get(ri)).body['m2m:cnt']; return { cni: b.cni, cbs: b.cbs }; };
async function counted(ri) {
    const c = await T.one('select count(*) n, coalesce(sum(cs), 0) b from cin where pi = ?', [ri]);
    const s = await T.one('select cni, cbs from cnt where ri = ?', [ri]);
    assert.deepStrictEqual([Number(s.cni), Number(s.cbs)], [Number(c.n), Number(c.b)], ri);
}

test.before(async () => {
    console.log = () => {};
    await http_cse.globals({ db: 'mysql' });
    await lane.fresh();
    f = await lane.facade();
    env = { db: f.db, conn: f.conn, sql: M('sql_action.js') };
    trash = M('trash.js');
    await new Promise((res) => M('db_bootstrap.js').readDataSwitches(res));
    cse = await http_cse.serve(env);
    T = cse.T;
    await T.seed();
});
test.after(async () => { console.log = log; if (cse) { await cse.stop(); } if (f) { await f.close(); } });

test('다시 만든 컨테이너는 비어 보이고, 옛 cin 의 이름을 다시 쓸 수 있다', async () => {
    const A = '/Mobius/ae1', C1 = A + '/c1';
    await move(C1);
    assert.strictEqual((await cse.get(C1 + '/cinA')).status, 404);
    assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c1' } }), [201, 2001]);
    assert.deepStrictEqual(await shown(C1), { cni: 0, cbs: 0 });
    for (const u of ['/la', '/ol', '/cinA', '/cinC']) { assert.strictEqual((await cse.get(C1 + u)).status, 404, u); }
    assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'new' } }), [201, 2001]);
    assert.deepStrictEqual(await made(C1, 23, { 'm2m:sub': { rn: 'cinB', nu: ['http://127.0.0.1:1/n'] } }), [201, 2001]);
    assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'z' } }), [409, 4105]);
    assert.deepStrictEqual(await shown(C1), { cni: 1, cbs: 3 });
    assert.deepStrictEqual(await T.one('select cri, hn, hb from cnt_hide where ri = ?', [C1]), { cri: C1 + '/cinC', hn: 1, hb: 10 });
    assert.deepStrictEqual(await T.one('select cni, cbs from trash_cnt where ri = ?', [C1]), { cni: 1, cbs: 10 });
    await counted(C1);
});

test('같은 초의 옛 cin 은 1초 앞으로 옮기고, 컨테이너의 cin 을 다 훑지 않는다', async () => {
    const A = '/Mobius/ae1', c = A + '/fast';
    await T.cnt(A, 'fast');
    const later = new Date(Date.now() + 5000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    for (const n of ['mm', 'zz']) { await T.cin(c, n, '0123456789', { ct: later }); }
    await move(c);
    const tap = lane.recordingTap();
    try { assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'fast' } }), [201, 2001]); } finally { tap.restore(); }
    assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { rn: 'aa', con: '12' } }), [201, 2001]);
    assert.strictEqual((await cse.get(c + '/aa')).status, 200);
    assert.deepStrictEqual(await shown(c), { cni: 1, cbs: 2 });
    await counted(c);
    const plan_of = async (re) => { const hit = tap.seen.filter((s) => re.test(s.sql)).pop(); return (await all('explain ' + hit.sql, hit.bindings))[0]; };
    const pick = await plan_of(/^select `ri` from `lookup` where .* and `ct` >= \?/);
    assert.strictEqual(pick.key, 'idx_lookup_pi_ty_ct', JSON.stringify(pick));
    const write = await plan_of(/^update `lookup` set `ct`/);
    assert.ok(write.type !== 'ALL' && write.key === 'ri_UNIQUE', JSON.stringify(write));
});

test('지우는 트랜잭션이 끝나기 전에 온 생성은 기다렸다가 그 기록을 본다', async () => {
    const A = '/Mobius/ae1', c = A + '/race';
    await T.cnt(A, 'race');
    for (const n of ['a', 'b']) { await T.cin(c, n); }
    const other = await new Promise((res, rej) => f.db.getConnection((code, cn) => (code === '200' ? res(cn) : rej(new Error(code)))));
    let create = null;
    try {
        await p((cb) => f.db.transaction(other, (t, done) => {
            T.one('select ri, pi, ty from lookup where ri = ?', [c]).then((row) => trash.move(t, row, { fr: 'CAE1' }, (e, r) => {
                if (e) { return done(e, r); }
                create = made(A, 3, { 'm2m:cnt': { rn: 'race' } });       // 아직 커밋하지 않았다 — 이름은 옛 행이 쥐고 있다
                setTimeout(() => done(null, r), 300);
            }));
        }, cb));
    } finally { f.db.release(other); }
    assert.deepStrictEqual(await create, [201, 2001]);
    assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
    assert.strictEqual((await T.one('select hn from cnt_hide where ri = ?', [c])).hn, 2);
    await counted(c);
});
