'use strict';
// 보관 기간이 지난 휴지통을 비우는 배치(trash.purge_tick)와, 휴지통이 쥐고 있는 cin 을 스윕과 정합이 건드리지 않는 것.
// 배치는 주기 작업 프로세스에서 돈다(mobius/periodic_jobs.js). 여기서는 한 번 도는 것을 직접 부른다.
const test = require('node:test');
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const http_cse = require('./lib/http_cse');
const p = lib.p;

let cse = null, env = null, T = null, trash = null, sql = null;
const log = [console.log, console.error, console.time, console.timeEnd];
test.before(async () => {
    console.log = console.error = console.time = console.timeEnd = () => {};
    cse = await http_cse.boot({ name: 'trash-purge' });
    env = cse.env; T = cse.T; sql = env.sql; trash = require(lib.M('trash.js'));
    await T.cse();
});
test.after(async () => { [console.log, console.error, console.time, console.timeEnd] = log; await cse.close(); });

const LATER = '20990101T000000';
const tick = (o) => p((cb) => trash.purge_tick(env.conn, Object.assign({ now: LATER }, o || {}), cb));
const sweep = () => p((cb) => sql.purge_sweep(env.conn, {}, cb));
const reconcile = () => p((cb) => sql.reconcile_cnt_counters(env.conn, { limit: 1000 }, cb));
const n_of = async (s, a) => Number((await T.one(s, a)).n);
async function counts() {
    return { trash: await n_of('select count(*) n from trash'), trash_cnt: await n_of('select count(*) n from trash_cnt'),
        lookup_trash: await n_of("select count(*) n from lookup where ri like '~%'") };
}
const NONE = { trash: 0, trash_cnt: 0, lookup_trash: 0 };
const num = async (s, a) => { const r = await T.one(s, a); return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^\d+$/.test(String(v)) ? Number(v) : v])); };
async function move(ri, days) {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(env.conn, row, { fr: 'CAE1', days: days }, cb));
}
// AE 하나와 그 아래 컨테이너 c, cin k 건
let seq = 0;
async function plant(k, extra) {
    const rn = 'a' + (++seq), ae = '/Mobius/' + rn;
    await T.ae('/Mobius', rn, 'CP' + seq);
    await T.cnt(ae, 'c', extra);
    for (let i = 0; i < k; i++) { await T.cin(ae + '/c', 'i' + String(i).padStart(3, '0')); }
    await T.sub(ae + '/c', 's');
    return ae;
}
const cins = (ae) => n_of('select count(*) n from cin where pi = ?', [ae + '/c']);
const clear = async () => { while ((await tick()).more) { /* 끝까지 */ } };

test('비울 때가 지난 항목만 지운다', async () => {
    const a = await plant(2), b = await plant(2);
    await move(a, 1); await move(b, 30);
    const due = new Date(Date.now() + 2 * 86400e3).toISOString().replace(/[-:]/g, '').slice(0, 15);
    const r = await tick({ now: due });
    assert.deepStrictEqual(r, { entries: 1, cins: 2, rows: 3, more: false });
    assert.deepStrictEqual([await cins(a), await cins(b)], [0, 2]);
    assert.deepStrictEqual((await T.raw('select path, state from trash')).map((x) => [x.path, x.state]), [[b, 'kept']]);
    await clear();
});

test('cin · 휴지통 행 · 표의 줄이 모두 없어진다', async () => {
    const a = await plant(25);
    await move(a);
    assert.deepStrictEqual(await tick(), { entries: 1, cins: 25, rows: 3, more: false });
    assert.strictEqual(await cins(a), 0);
    assert.deepStrictEqual(await counts(), NONE);
    for (const t of ['ae', 'cnt', 'sub', 'cin']) { assert.strictEqual(await n_of('select count(*) n from ' + t + " where ri like '~%' or ri like ?", [a + '%']), 0, t); }
});

test('예산이 다하면 멈추고 다음 번에 이어서 끝낸다', async () => {
    const a = await plant(25);
    await move(a);
    assert.strictEqual((await tick({ budgetMs: 0 })).more, true);
    assert.strictEqual((await T.one('select state from trash')).state, 'purging');
    assert.strictEqual(await cins(a), 15);
    let k = 0;
    // 비우기 시작한 항목은 비울 때가 안 지났어도 이어서 지운다
    while ((await tick({ budgetMs: 0, now: '20200101T000000' })).more) { assert.ok(++k < 20, '끝나지 않는다'); }
    assert.strictEqual(await cins(a), 0);
    assert.deepStrictEqual(await counts(), NONE);
});

test('도중에 실패해도 다시 돌면 끝까지 지운다 — 그리고 한 항목의 실패가 다른 항목을 막지 않는다', async () => {
    const a = await plant(25), b = await plant(3);
    await move(a); await move(b);
    const real = sql.delete_cin_one;
    let k = 0;
    sql.delete_cin_one = function (conn, ri, cb) { if (ri.indexOf(a + '/') === 0 && ++k > 20) { return cb(true, { code: 'PROTOCOL_CONNECTION_LOST' }); } real(conn, ri, cb); };
    try {
        const out = await new Promise((res) => trash.purge_tick(env.conn, { now: LATER }, (e, d) => res([e, d])));
        assert.deepStrictEqual(out, [true, { code: 'PROTOCOL_CONNECTION_LOST' }]);
    } finally { sql.delete_cin_one = real; }
    assert.deepStrictEqual([await cins(a), await cins(b)], [5, 0]);
    assert.deepStrictEqual((await T.raw('select path, state from trash')).map((x) => [x.path, x.state]), [[a, 'purging']]);
    assert.strictEqual((await num('select cni from trash_cnt where ri = ?', [a + '/c'])).cni, 5);
    await tick();
    assert.strictEqual(await cins(a), 0);
    assert.deepStrictEqual(await counts(), NONE);
});

test('보관 중이면 스윕이 다시 만든 컨테이너를 건너뛰고, 비울 때가 되면 기록만 지우고 스윕이 경계 아래를 지운다', async () => {
    const a = await plant(5), c = a + '/c';
    await move(c);
    assert.strictEqual((await cse.post(a, 3, { 'm2m:cnt': { rn: 'c', mni: 2 } })).status, 201);
    for (const x of ['n1', 'n2', 'n3']) { assert.strictEqual((await cse.post(c, 4, { 'm2m:cin': { rn: x, con: '0123456789' } })).status, 201); }
    // 저장된 개수 8 은 한도 2 를 넘었고 경계도 있다 — 그래도 휴지통이 쥐고 있는 동안은 지우지 않는다
    assert.strictEqual((await sweep()).deleted, 0);
    assert.strictEqual(await cins(a), 8);
    const r = await tick();
    assert.deepStrictEqual(r, { entries: 1, cins: 0, rows: 2, more: false });
    assert.strictEqual(await cins(a), 8);
    assert.deepStrictEqual(await counts(), NONE);
    assert.strictEqual((await sweep()).deleted, 6);          // 옛 것 5 와 한도 밖 1
    assert.deepStrictEqual(await T.ris("pi = ? and ty = '4'", [c]), [c + '/n2', c + '/n3']);
    assert.deepStrictEqual(await num('select cni, cbs from cnt where ri = ?', [c]), { cni: 2, cbs: 20 });
});

test('휴지통의 컨테이너와 휴지통이 쥔 경로는 스윕과 정합이 고치지 않는다', async () => {
    const a = await plant(3, { mni: 1 }), c = a + '/c';
    const t1 = await move(a);
    await sweep(); await reconcile();
    assert.strictEqual((await num('select cni from cnt where ri = ?', ['~' + t1.tid + '/c'])).cni, 3);
    assert.strictEqual(await cins(a), 3);
    // 다시 만든 컨테이너도 — 옮기는 사이에 끼어든 cin 은 기록에 안 세어져 있어, 정합이 세면 보이는 개수가 하나 많아진다
    await T.ae('/Mobius', a.slice(8), 'CPR' + seq);
    assert.strictEqual((await cse.post(a, 3, { 'm2m:cnt': { rn: 'c' } })).status, 201);
    await p((cb) => sql.adjust_cnt_counters(env.conn, c, -1, 0, cb));
    await reconcile();
    assert.strictEqual((await num('select cni from cnt where ri = ?', [c])).cni, 2);
    await clear();
    await reconcile();
    assert.strictEqual((await num('select cni from cnt where ri = ?', [c])).cni, 3);
});

test('스윕이 고른 뒤에 컨테이너가 지워지면 멈춘다 — 보관할 cin 을 지우지 않는다', async () => {
    const cin_window = require(lib.M('cin_window.js'));
    const real = sql.select_cni_parent;
    // purge 가 처음 읽은 바로 뒤에 일이 생긴다
    const purge_after = async (c, act) => {
        let k = 0;
        sql.select_cni_parent = function (conn, ri, cb) { real(conn, ri, function (e, rows) { if (k++) { return cb(e, rows); } act().then(() => cb(e, rows), (x) => cb(true, x)); }); };
        try { return await p((cb) => cin_window.purge(env.conn, c, {}, cb)); } finally { sql.select_cni_parent = real; }
    };
    // ① 한도를 넘은 컨테이너가 지워졌다
    const a = await plant(5, { mni: 2 });
    assert.deepStrictEqual(await purge_after(a + '/c', () => move(a + '/c')), { deleted: 0, done: false });
    assert.strictEqual(await cins(a), 5);
    // ② 지워지고 같은 이름으로 다시 만들어졌다 — 그 경계 아래가 모두 보관할 것이다
    const b = await plant(5, { mni: 2 });
    const again = async () => { await move(b + '/c'); assert.strictEqual((await cse.post(b, 3, { 'm2m:cnt': { rn: 'c', mni: 2 } })).status, 201); };
    assert.deepStrictEqual(await purge_after(b + '/c', again), { deleted: 0, done: false });
    assert.strictEqual(await cins(b), 5);
    // ③ 경계가 있던 컨테이너였다(1단계)
    const c = await plant(5, { mni: 2 });
    assert.strictEqual((await cse.put(c + '/c', { 'm2m:cnt': { mni: 4 } })).status, 200);
    const gone = async () => { await move(c + '/c'); assert.strictEqual((await cse.post(c, 3, { 'm2m:cnt': { rn: 'c', mni: 2 } })).status, 201); };
    assert.deepStrictEqual(await purge_after(c + '/c', gone), { deleted: 0, done: false });
    assert.strictEqual(await cins(c), 5);
    await clear();
});

test('한 번 더 지운 경로는 나중 항목의 것이다 — 앞 항목을 비워도 그 cin 은 남는다', async () => {
    const a = await plant(3), c = a + '/c';
    const first = await move(c, 1);
    assert.strictEqual((await cse.post(a, 3, { 'm2m:cnt': { rn: 'c' } })).status, 201);
    assert.strictEqual((await cse.post(c, 4, { 'm2m:cin': { rn: 'n1', con: '0123456789' } })).status, 201);
    const second = await move(c, 30);
    assert.ok(second.tid > first.tid);
    const due = new Date(Date.now() + 2 * 86400e3).toISOString().replace(/[-:]/g, '').slice(0, 15);
    assert.deepStrictEqual(await tick({ now: due }), { entries: 1, cins: 0, rows: 2, more: false });
    assert.strictEqual(await cins(a), 4);
    assert.deepStrictEqual(await num('select tid, cni from trash_cnt where ri = ?', [c]), { tid: second.tid, cni: 4 });
    await clear();
    assert.strictEqual(await cins(a), 0);
});

test('도는 사이에 주인이 바뀐 경로도 지우지 않는다', async () => {
    const a = await plant(12), c = a + '/c';
    await move(c);
    const real = sql.select_trash_cnts;
    // 목록을 읽은 뒤 첫 조각을 지우기 전에 다시 만들고 다시 지웠다
    sql.select_trash_cnts = function (conn, tid, k, cb) {
        real(conn, tid, k, function (e, rows) {
            if (e || !rows.length) { return cb(e, rows); }
            sql.replace_trash_cnt(conn, 9999, [{ ri: c, cni: 12, cbs: 120 }], () => cb(null, rows));
        });
    };
    try { await tick(); } finally { sql.select_trash_cnts = real; }
    assert.strictEqual(await cins(a), 12);
    assert.strictEqual((await num('select tid from trash_cnt where ri = ?', [c])).tid, 9999);
    await T.raw('delete from trash_cnt'); await T.raw('delete from lookup where pi = ?', [c]);
});

test('번호가 앞부분만 같은 항목은 건드리지 않는다', async () => {
    const a = await plant(0), b = await plant(0);
    const one = await move(a, 1), other = await move(b, 30);
    // ~N 과 ~N0 이 함께 있게 번호를 바꾼다
    const far = one.tid * 10;
    for (const s of ["update trash set tid = " + far + " where tid = " + other.tid, "update trash_cnt set tid = " + far + " where tid = " + other.tid]) { await T.raw(s); }
    await T.raw('pragma foreign_keys = off');
    for (const t of ['lookup', 'ae', 'cnt', 'sub']) { await T.raw('update ' + t + " set ri = replace(ri, '~" + other.tid + "', '~" + far + "') where ri like '~" + other.tid + "%'"); }
    await T.raw('pragma foreign_keys = on');
    const due = new Date(Date.now() + 2 * 86400e3).toISOString().replace(/[-:]/g, '').slice(0, 15);
    await tick({ now: due });
    assert.deepStrictEqual(await T.ris("ri like '~%'"), ['~' + far, '~' + far + '/c', '~' + far + '/c/s']);
    await T.raw("delete from lookup where ri like '~%'"); await T.raw('delete from trash'); await T.raw('delete from trash_cnt');
});

test('알림을 보내지 않는다', async () => {
    const a = await plant(3);
    await T.sub(a, 'watch', { enc: { net: [1, 2, 3, 4] } });
    await move(a + '/c');
    cse.sent.length = 0;
    await tick();
    assert.deepStrictEqual(cse.sent, []);
    assert.strictEqual(await cins(a), 0);
});

test('trashDays 0 이면 바로 다음 번에 지운다', async () => {
    const a = await plant(1);
    await move(a, 0);
    const now = new Date(Date.now() + 1000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    assert.strictEqual((await tick({ now: now })).entries, 1);
    assert.deepStrictEqual(await counts(), NONE);
});
