'use strict';
// 지운 것과 같은 이름으로 다시 만든다 — 지운 컨테이너의 cin 은 그 자리에 남아 있으므로(mobius/trash.js) 새 컨테이너에서 보이면 안 되고,
// 그 이름을 다시 쓸 수 있어야 한다.
//   trash.hide_old_cins  컨테이너를 만들 때 옛 cin 을 숨김 경계(cnt_hide) 아래에 둔다
//   trash.drop_hidden    새로 만드는 리소스의 경로를 안 보이는 cin 이 갖고 있으면 그 cin 한 건을 지우고 다시 만든다
// 같은 장면을 두 모드로 돈다 — trigger(카운터를 트리거가 센다) · app(트리거가 없는 DB, 앱이 센다).
const test = require('node:test');
const { describe, before } = test;
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const http_cse = require('./lib/http_cse');
const p = lib.p;

let cse = null, env = null, T = null, trash = null;
const log = console.log;
test.before(async () => {
    console.log = () => {};
    cse = await http_cse.boot({ name: 'trash-recreate' });
    env = cse.env; T = cse.T; trash = require(lib.M('trash.js'));
});
test.after(async () => { console.log = log; await cse.close(); });

const move = async (ri) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(env.conn, row, { fr: 'CAE1' }, cb));
};
const shown = async (ri) => { const b = (await cse.get(ri)).body['m2m:cnt']; return { cni: b.cni, cbs: b.cbs }; };
const status = async (u) => (await cse.get(u)).status;
const made = async (pi, ty, body) => { const r = await cse.post(pi, ty, body); return [r.status, r.rsc]; };
const num = async (s, a) => { const r = await T.one(s, a); return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^\d+$/.test(String(v)) ? Number(v) : v])); };
const physical = (ri) => num('select cni, cbs from cnt where ri = ?', [ri]);
const hide = (ri) => num('select cri, hn, hb from cnt_hide where ri = ?', [ri]);
// 저장된 개수는 언제나 그 자리의 cin 행 수다
async function counted(ri) {
    const c = await num('select count(*) n, coalesce(sum(cs), 0) b from cin where pi = ?', [ri]);
    assert.deepStrictEqual(await physical(ri), { cni: c.n, cbs: c.b }, ri);
}
const ran = async (fn) => {
    const list = [], was = env.db.run;
    env.db.run = function (qb) { list.push(String(qb)); return was.apply(this, arguments); };
    try { await fn(); } finally { env.db.run = was; }
    return list;
};

for (const mode of ['trigger', 'app']) {
    describe('모드 ' + mode, () => {
        const A = '/Mobius/' + mode, C1 = A + '/c1';
        before(async () => {
            if (mode === 'app') {
                for (const t of ['cin_counter_ins', 'cin_counter_del']) { await T.raw('drop trigger if exists ' + t); }
            }
            global.cnt_counter_trigger = (mode === 'trigger');
            global.cin_insert_trigger = (mode === 'trigger');
            await T.ae('/Mobius', mode, 'C' + mode);
            await T.cnt(A, 'c1');
            for (const n of ['cinA', 'cinB', 'cinC']) { await T.cin(C1, n); }
        });

        test('다시 만든 컨테이너는 비어 보이고 그 뒤의 cin 만 센다', async () => {
            await move(C1);
            assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c1' } }), [201, 2001]);
            assert.deepStrictEqual(await shown(C1), { cni: 0, cbs: 0 });
            for (const u of ['/la', '/ol', '/cinA', '/cinC']) { assert.strictEqual(await status(C1 + u), 404, u); }
            assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'new1', con: 'x'.repeat(10) } }), [201, 2001]);
            assert.deepStrictEqual(await shown(C1), { cni: 1, cbs: 10 });
            assert.deepStrictEqual(await hide(C1), { cri: C1 + '/cinC', hn: 3, hb: 30 });
            assert.strictEqual((await cse.get(C1 + '/la')).body['m2m:cin'].rn, 'new1');
            assert.strictEqual((await cse.get(C1 + '/ol')).body['m2m:cin'].rn, 'new1');
            const list = (await cse.get('/Mobius?fu=1&ty=4')).body['m2m:uril'].filter((u) => u.indexOf(mode + '/c1/') > 0);
            assert.deepStrictEqual(list, ['Mobius/' + mode + '/c1/new1']);
            await counted(C1);
        });

        test('옛 cin 과 같은 이름의 cin 을 만들 수 있다', async () => {
            assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'new' } }), [201, 2001]);
            assert.strictEqual((await cse.get(C1 + '/cinA')).body['m2m:cin'].con, 'new');
            assert.deepStrictEqual(await shown(C1), { cni: 2, cbs: 13 });
            assert.deepStrictEqual(await hide(C1), { cri: C1 + '/cinC', hn: 2, hb: 20 });
            assert.deepStrictEqual(await num('select cni, cbs from trash_cnt where ri = ?', [C1]), { cni: 2, cbs: 20 });
            await counted(C1);
        });

        test('옛 cin 과 같은 이름의 구독도 만들 수 있다', async () => {
            assert.deepStrictEqual(await made(C1, 23, { 'm2m:sub': { rn: 'cinB', nu: ['http://127.0.0.1:1/n'] } }), [201, 2001]);
            assert.strictEqual((await cse.get(C1 + '/cinB')).body['m2m:sub'].rn, 'cinB');
            assert.deepStrictEqual(await hide(C1), { cri: C1 + '/cinC', hn: 1, hb: 10 });
            assert.deepStrictEqual(await shown(C1), { cni: 2, cbs: 13 });
            await counted(C1);
        });

        test('보이는 리소스와 이름이 겹치면 지금처럼 409-5 이고 아무것도 지우지 않는다', async () => {
            for (const [ty, body] of [[4, { 'm2m:cin': { rn: 'new1', con: 'z' } }], [4, { 'm2m:cin': { rn: 'cinB', con: 'z' } }],
                [23, { 'm2m:sub': { rn: 'cinB', nu: ['http://127.0.0.1:1/n'] } }], [3, { 'm2m:cnt': { rn: 'new1' } }]]) {
                assert.deepStrictEqual(await made(C1, ty, body), [409, 4105], JSON.stringify(body));
            }
            assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c1' } }), [409, 4105]);
            assert.strictEqual((await cse.get(C1 + '/new1')).body['m2m:cin'].con, 'x'.repeat(10));
            await counted(C1);
        });

        test('같은 초에 지우고 다시 만들어도 새 cin 이 보인다', async () => {
            // 경계는 (ct, ri) 순서라, 옛 cin 과 같은 초에 만든 새 cin 은 이름이 더 앞이거나 같으면 경계 아래로 들어간다
            const c = A + '/fast';
            await T.cnt(A, 'fast');
            const later = new Date(Date.now() + 5000).toISOString().replace(/[-:]/g, '').slice(0, 15);
            await T.cin(c, 'mm', '0123456789', { ct: later });
            await T.cin(c, 'zz', '0123456789', { ct: later });
            await move(c);
            assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'fast' } }), [201, 2001]);
            assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
            for (const n of ['aa', 'mm']) {
                assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { rn: n, con: '12' } }), [201, 2001]);
                assert.strictEqual(await status(c + '/' + n), 200, n);
            }
            assert.deepStrictEqual(await shown(c), { cni: 2, cbs: 4 });
            assert.strictEqual(await status(c + '/zz'), 404);
            await counted(c);
        });

        test('한도 밖으로 숨은 cin 과 이름이 겹쳐도 만든다', async () => {
            const c = A + '/lim';
            await T.cnt(A, 'lim', { mni: 1 });
            await T.cin(c, 'one', '1');
            await T.cin(c, 'two', '22');
            assert.strictEqual(await status(c + '/one'), 404);
            assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { rn: 'one', con: '333' } }), [201, 2001]);
            assert.strictEqual((await cse.get(c + '/la')).body['m2m:cin'].con, '333');
            assert.deepStrictEqual(await shown(c), { cni: 1, cbs: 3 });
            assert.deepStrictEqual(await physical(c), { cni: 2, cbs: 5 });
        });

        test('다시 만든 컨테이너를 또 지우고 또 만들어도 센 것이 맞다', async () => {
            await move(C1);
            assert.deepStrictEqual(await num('select cni, cbs from trash_cnt where ri = ?', [C1]), { cni: 3, cbs: 23 });
            assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c1' } }), [201, 2001]);
            assert.deepStrictEqual(await shown(C1), { cni: 0, cbs: 0 });
            assert.strictEqual((await hide(C1)).hn, 3);
            await counted(C1);
        });

        test('휴지통 기록 없이 남은 옛 cin 도 안 보인다 — 건수를 세어 넣는다', async () => {
            const c = A + '/left';
            await T.cnt(A, 'left');
            for (const n of ['a', 'b']) { await T.cin(c, n); }
            await T.raw('delete from lookup where ri = ?', [c]);
            assert.strictEqual(await status(c + '/a'), 404);
            assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'left' } }), [201, 2001]);
            assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
            assert.deepStrictEqual(await hide(c), { cri: c + '/b', hn: 2, hb: 20 });
            await counted(c);
        });

        test('컨테이너가 없는 동안에도 옛 cin 의 경로를 쓸 수 있다', async () => {
            const c = A + '/box';
            await T.cnt(A, 'box');
            for (const n of ['a', 'b']) { await T.cin(c, n); }
            await move(c);
            assert.deepStrictEqual(await made(A, 9, { 'm2m:grp': { rn: 'box', mnm: 5, mid: [] } }), [201, 2001]);
            assert.deepStrictEqual(await made(c, 23, { 'm2m:sub': { rn: 'a', nu: ['http://127.0.0.1:1/n'] } }), [201, 2001]);
            assert.deepStrictEqual(await num('select cni, cbs from trash_cnt where ri = ?', [c]), { cni: 1, cbs: 10 });
        });

        test('옛 cin 이 없으면 hide_old_cins 는 읽기 2개만 보낸다', async () => {
            await T.cnt(A, 'empty');
            const list = await ran(() => p((cb) => trash.hide_old_cins(env.conn, { ri: A + '/empty', ct: '20270101T000000' }, cb)));
            assert.ok(list.length === 2 && list.every((s) => /^select /i.test(s)), list.join('\n'));
            assert.strictEqual(await hide(A + '/empty'), undefined);
        });

        test('reduce_trash_cnt 는 0 밑으로 가지 않는다', async () => {
            await T.raw("insert into trash_cnt (ri, tid, cni, cbs) values (?, 99, 2, 5)", [A + '/r']);
            await p((cb) => env.sql.reduce_trash_cnt(env.conn, A + '/r', 1, 9, cb));
            assert.deepStrictEqual(await num('select cni, cbs from trash_cnt where ri = ?', [A + '/r']), { cni: 1, cbs: 0 });
            await p((cb) => env.sql.reduce_trash_cnt(env.conn, A + '/r', 7, 9, cb));
            assert.deepStrictEqual(await num('select cni, cbs from trash_cnt where ri = ?', [A + '/r']), { cni: 0, cbs: 0 });
        });
    });
}
