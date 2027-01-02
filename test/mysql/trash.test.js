'use strict';
// 휴지통을 실제 MySQL 에서 돌린다 — test/trash-*.test.js(SQLite)의 짝이다. 스텁과 SQLite 가 못 보는 것: 타입 표가 외래키를 따라
// 바뀌는가, 문장을 MySQL 이 받는가, 인덱스를 타는가, 동시에 도는 다른 요청과 교착하지 않는가.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');
const lib = require('../lib/trash_tree');
const p = lib.p;

Object.assign(global, { NOPRINT: 'true', usecsebase: 'Mobius', usecseid: '/Mobius2', usespid: '//lane.test', uservi: '3', usesuperuser: 'Sroot', trash_days: 7 });
lib.stub_sgn();

let f = null, env = null, T = null, trash = null, sql = null;
const all = async (s, a) => JSON.parse(JSON.stringify(await T.raw(s, a)));
const move = async (ri, meta, conn) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(conn || env.conn, row, Object.assign({ fr: 'CAE1' }, meta || {}), cb));
};

// 나가는 문장을 잡아 EXPLAIN 한다
const seen = [];
function tap() {
    const a = require(path.join(lane.ROOT, 'mobius', 'db', 'mysql.js'));
    const real = a.execute;
    a.execute = function (conn, s, b) { seen.push({ sql: s, bindings: b }); return real.apply(a, arguments); };
    return () => { a.execute = real; };
}
async function plan_of(re) {
    const hit = seen.filter((s) => re.test(s.sql)).pop();
    assert.ok(hit, '기록되지 않았다: ' + re);
    return (await all('explain ' + hit.sql, hit.bindings))[0];
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action.js'));
    trash = require(path.join(lane.ROOT, 'mobius', 'trash.js'));
    env = { db: f.db, conn: f.conn, sql };
    await new Promise((res) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(res));
    T = lib.tree(env);
    await T.seed();
});
test.after(async () => { if (f) { await f.close(); } });

test('옮기면 타입 표가 외래키를 따라 바뀌고 cin 은 그 자리에 남는다', async () => {
    const r = await move('/Mobius/ae1');
    assert.deepStrictEqual(r, { tid: 1, n: 6 });
    assert.deepStrictEqual(await T.ris("ri = '~1' or ri like '~1/%'"), ['~1', '~1/c1', '~1/c1/cinA/d', '~1/c1/cinA/d/s', '~1/c1/deep', '~1/c1/s1']);
    assert.deepStrictEqual(await T.one("select pi, sri from lookup where ri = '~1'"), { pi: '~', sri: '~1~CAE1' });
    assert.strictEqual((await T.one("select aei from ae where ri = '~1'")).aei, '~1~CAE1');
    assert.strictEqual((await T.one("select pi from sub where ri = '~1/c1/s1'")).pi, '~1/c1');
    for (const t of ['ae', 'cnt', 'sub', 'smd', 'cin']) {
        assert.deepStrictEqual(await all('select ri from ' + t + ' where ri not in (select ri from lookup)'), [], t);
    }
    assert.strictEqual(Number((await T.one("select count(*) n from cin where pi = '/Mobius/ae1/c1'")).n), 3);
    assert.deepStrictEqual(await T.one("select tid, cni, cbs from trash_cnt where ri = '/Mobius/ae1/c1'"), { tid: 1, cni: 3, cbs: 30 });
    assert.strictEqual(await T.has('/Mobius/ae1/x'), true);
});

test('자손 찾기는 cin 을 읽지 않는 인덱스를 탄다 — (pi, not_cin) 과 ty', async () => {
    await T.ae('/Mobius', 'big', 'CBIG');
    await T.raw('begin');
    for (let c = 0; c < 40; c++) {
        await T.cnt('/Mobius/big', 'k' + c);
        for (let i = 0; i < 25; i++) { await T.cin('/Mobius/big/k' + c, 'i' + i); }
    }
    await T.smd('/Mobius/big/k1/i1', 'd');
    await T.raw('commit');
    await T.raw('analyze table lookup');
    const off = tap();
    try { await p((cb) => sql.select_subtree(env.conn, '/Mobius/big', cb)); } finally { off(); }
    const down = await plan_of(/not_cin/);
    assert.strictEqual(down.key, 'idx_lookup_pi_notcin', JSON.stringify(down));
    assert.notStrictEqual(down.type, 'ALL');
    const smd = await plan_of(/`l`\.`ty` in/);
    assert.strictEqual(smd.key, 'idx_lookup_ty', JSON.stringify(smd));
    assert.strictEqual(smd.type, 'range', JSON.stringify(smd));
});

test('경로를 바꾸는 문장은 lookup 을 ri 로 찾는다', async () => {
    const off = tap();
    try { await move('/Mobius/big'); } finally { off(); }
    const hit = seen.filter((s) => /^update lookup force index \(ri_UNIQUE\) set `ri`/.test(s.sql)).pop();
    const plan = (await all('explain ' + hit.sql, hit.bindings))[0];
    assert.notStrictEqual(plan.type, 'ALL', JSON.stringify(plan));
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/big/%' and ty <> 4"), []);
});
