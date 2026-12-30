'use strict';
// 구독을 만들 때도 자식 생성 알림(net 3)이 나간다 (2026-12-30, 사용자 요청).
//
// TS-0004 7.5.1.2.2 의 1.0 단계는 "childResourceType 조건이 없으면 어떤 자식이 만들어져도 사건" 이라고 한다. 구독도 자식이다.
// 2018-06-27(6588041)부터 구독 생성에는 알림을 통째로 내지 않았다 — 방금 만든 구독이 자기 생성 알림을 받는 것을 막으려던
// 것이다. 막아야 하는 것은 그 하나뿐이다. 이미 걸려 있던 구독은 다른 자식과 똑같이 받는다.
//
// 구독 생성을 resource.create 로 실제 SQLite 에 태우고, 발송 직전(sgn_man.post)에 무엇이 어느 구독으로 가는지 본다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

process.env.MOBIUS_SQLITE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-subnoti-')), 't.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

// 발송기는 require 만으로 MQTT 를 열 수 있다 — 보낸 것을 모으는 대역을 먼저 심는다
const sent = [];
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = {
    id: smPath, filename: smPath, loaded: true,
    exports: { post: (nu, ri, body, ss_ri) => { sent.push({ nu: nu, sub: ss_ri, sgn: JSON.parse(body)['m2m:sgn'] }); } }
};

let db = null, conn = null, resource = null, db_sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

// 알림은 응답 뒤에 자기 커넥션을 빌려 나간다. 정해진 시간만 기다리면 바쁜 컴퓨터에서 모자라므로, 빌린 것을 모두 돌려줄 때까지 기다린다.
let borrowed = 0;
function count_connections() {
    const get = db.getConnection, release = db.release;
    db.getConnection = (cb) => { borrowed++; get((code, c) => { if (code !== '200') { borrowed--; } cb(code, c); }); };
    db.release = (c) => { borrowed--; return release(c); };
}
async function notified() {
    const end = Date.now() + 5000;
    do { await new Promise((r) => setTimeout(r, 20)); } while (borrowed > 0 && Date.now() < end);
}

test.before(async () => {
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    await quietly(async () => {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
        await new Promise((r) => require(M('db_bootstrap.js')).readDataSwitches(r));
        count_connections();
    });
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
});

const base = (pi, rn, ty, extra) => Object.assign({
    pi: pi, ri: pi + '/' + rn, ty: ty, ct: '20261230T000000', st: 0, rn: rn, lt: '20261230T000000', et: '20991231T235959',
    acpi: [], lbl: [], at: [], aa: [], sri: 'sn-' + rn, spi: 'sp', cr: 'Ctest'
}, extra);

async function make_cnt(rn) {
    await p((cb) => db_sql.insert_cnt(conn, base('/Mobius', rn, 3, { mni: '3153600000', mbs: '3153600000', mia: '0', cni: 0, cbs: 0, li: '', or: '', disr: 'false' }), cb));
    return (await p((cb) => db.run(db.raw('select l.*, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', ['/Mobius/' + rn]), conn, cb)))[0];
}

// 자식 하나를 만든다 — 라우트가 넘기는 것과 같은 요청이다. 알림은 응답 뒤에 나가므로 다 나갈 때까지 기다린다.
async function create(parent, rootnm, ty, nm, attrs, extra) {
    sent.length = 0;
    const code = await quietly(async () => {
        const r = await new Promise((resolve) => resource.create(Object.assign({
            fr: 'Ctest', rqi: 'r1', nm: nm, to: parent.ri, ty: String(ty), rootnm: rootnm, pc: { [rootnm]: attrs },
            query: { rcn: 1, rt: 3 }, headers: {}, db_connection: conn, targetObject: { cnt: parent }
        }, extra), (c, out) => resolve(c || out.rsc)));
        await notified();
        return r;
    });
    return { code: code, sent: sent.slice() };
}
const sub = (parent, nm, attrs, extra) => create(parent, 'sub', 23, nm, attrs, extra);
const URL = (n) => 'http://127.0.0.1:9/' + n;

test('이미 걸린 net 3 구독은 새 구독이 만들어진 것을 받는다', async () => {
    const cnt = await make_cnt('c1');
    const first = await sub(cnt, 'watch', { nu: [URL('watch')], enc: { net: [3] } });
    assert.strictEqual(first.code, 'CREATED');

    const r = await sub(cnt, 'second', { nu: [URL('second')], enc: { net: [1] } });
    assert.strictEqual(r.code, 'CREATED');
    assert.deepStrictEqual(r.sent.map((s) => s.nu), [URL('watch')], '걸려 있던 구독이 구독 생성 알림을 받지 않는다');

    const sgn = r.sent[0].sgn;
    assert.strictEqual(sgn.sur, 'Mobius/c1/watch');
    assert.strictEqual(sgn.nev.net, 3);
    assert.deepStrictEqual(Object.keys(sgn.nev.rep), ['m2m:sub']);
    assert.strictEqual(sgn.nev.rep['m2m:sub'].rn, 'second');
    assert.strictEqual(sgn.nev.rep['m2m:sub'].ty, 23);
    assert.deepStrictEqual(sgn.nev.rep['m2m:sub'].enc, { net: [1] });
});

test('새 구독은 자기가 만들어진 것을 받지 않는다 — net 3 이어도', async () => {
    const cnt = await make_cnt('c2');
    const alone = await sub(cnt, 's1', { nu: [URL('s1')], enc: { net: [3] } });
    assert.strictEqual(alone.code, 'CREATED');
    assert.deepStrictEqual(alone.sent, [], '첫 구독이 자기 생성 알림을 받았다');

    const r = await sub(cnt, 's2', { nu: [URL('s2')], enc: { net: [3] } });
    assert.deepStrictEqual(r.sent.map((s) => s.nu), [URL('s1')], '받을 것은 먼저 있던 s1 하나다');
});

test('enc.chty 를 적은 구독은 거기 적은 타입만 받는다', async () => {
    const cnt = await make_cnt('c3');
    await sub(cnt, 'only-cin', { nu: [URL('only-cin')], enc: { net: [3], chty: [4] } });
    await sub(cnt, 'only-sub', { nu: [URL('only-sub')], enc: { net: [3], chty: [23] } });
    const r = await sub(cnt, 'new', { nu: [URL('new')], enc: { net: [1] } });
    assert.deepStrictEqual(r.sent.map((s) => s.nu), [URL('only-sub')]);
});

test('net 3 이 없는 구독(net 1 · 4)은 받지 않는다', async () => {
    const cnt = await make_cnt('c4');
    await sub(cnt, 'upd', { nu: [URL('upd')], enc: { net: [1] } });
    await sub(cnt, 'del', { nu: [URL('del')], enc: { net: [4] } });
    const r = await sub(cnt, 'new', { nu: [URL('new')], enc: { net: [3] } });
    assert.deepStrictEqual(r.sent, []);
});

test('nct 3 이면 새 구독의 주소만 담는다', async () => {
    const cnt = await make_cnt('c5');
    await sub(cnt, 'uri', { nu: [URL('uri')], enc: { net: [3] }, nct: 3 });
    const r = await sub(cnt, 'new', { nu: [URL('new')], enc: { net: [1] } });
    assert.deepStrictEqual(r.sent.map((s) => s.sgn.nev.rep), [{ 'm2m:uri': 'Mobius/c5/new' }]);
});

test('구독이 아닌 자식의 생성 알림은 그대로다', async () => {
    const cnt = await make_cnt('c6');
    await sub(cnt, 'watch', { nu: [URL('watch')], enc: { net: [3] } });
    const r = await create(cnt, 'cnt', 3, 'child', {});
    assert.strictEqual(r.code, 'CREATED');
    assert.deepStrictEqual(r.sent.map((s) => [s.nu, Object.keys(s.sgn.nev.rep)[0]]), [[URL('watch'), 'm2m:cnt']]);
});
