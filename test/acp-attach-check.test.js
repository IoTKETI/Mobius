'use strict';
// AE 에 acpi 를 붙이기 전의 자동 점검 — 이 ACP 들을 붙이면 그 AE 를 쓰던 원본 중 누가 막히는가 (2026-12-19)
//
//   ACP 가 걸리면 생성자도 acor 에 있어야 통과한다(2026-12-18). AE 에 붙인 ACP 는 그 아래 트리 전체에 걸리므로
//   막히는 쪽은 AE 자신(aei)만이 아니다 — 배포 실측(2026-12-19): 자식이 있는 AE 443개 중 218개는 aei 가 아닌
//   원본이 컨테이너·구독을 만들었다. 그래서 AE 아래 생성자(cr)를 모두 판정한다.
//
// 실제 SQLite 로 돈다. 판정은 security 의 것이다(acp_simulate 를 지난다).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const DBFILE = path.join(os.tmpdir(), 'mobius-attach-check-' + process.pid + '.db');
try { fs.unlinkSync(DBFILE); } catch (e) { /* 없으면 그만 */ }
process.env.MOBIUS_SQLITE_PATH = DBFILE;

global.NOPRINT = 'true';
global.usecsebase = 'M'; global.usecseid = '/Mcse'; global.usespid = '//sp.test'; global.uservi = '3';
global.usedb = 'sqlite'; global.usesuperuser = 'Sponde'; global.useaccesscontrolpolicy = 'disable';

const db = require(M('db'));
const db_sql = require(M('sql_action.js'));
const acp_simulate = require(M('acp_simulate.js'));
const child_types = require(M('child_types.js'));

let conn = null;
let seq = 0;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(new Error(JSON.stringify((r && r.message) || r || e))) : res(r))));
const run = (qb) => p((cb) => db.run(qb, conn, cb));
const check = (ri, acpi, extra) => p((cb) => acp_simulate.attach_check(conn, Object.assign({ ri: ri, acpi: acpi }, extra || {}), cb));

function base(ri, ty, extra) {
    return Object.assign({ ri: ri, pi: ri.replace(/\/[^/]+$/, ''), ty: String(ty), rn: ri.split('/').pop(),
        ct: '20261219T100000', lt: '20261219T100000', et: '20991231T235959', st: 0, acpi: [], lbl: [], at: [], aa: [],
        sri: ty + '-' + (++seq), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const ae = (ri, aei) => p((cb) => db_sql.insert_ae(conn, base(ri, 2, { aei: aei, api: 'N', apn: '', csz: '', nl: '', poa: [], rr: false, srv: [] }), cb));
const cnt = (ri, cr) => p((cb) => db_sql.insert_cnt(conn, base(ri, 3, { cr: cr, cbs: 0, cni: 0, disr: 'false', li: '', mbs: 100, mia: 0, mni: 10 }), cb));
const acp = (ri, acr) => p((cb) => db_sql.insert_acp(conn, base(ri, 1, { pv: { acr: acr }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } }), cb));
async function sub(ri, cr) {
    await run(db.k('lookup').insert({ pi: ri.replace(/\/[^/]+$/, ''), ri: ri, ty: 23, ct: '20261219T100000', st: 0, rn: ri.split('/').pop(),
        lt: '20261219T100000', et: '20991231T235959', sri: '23-' + (++seq), spi: '' }));
    await run(db.k('sub').insert({ ri: ri, pi: ri.replace(/\/[^/]+$/, ''), nu: '["http://h/x"]', enc: '{"net":[1]}', nct: '1', cr: cr }));
}

test.before(async function () {
    await new Promise((res, rej) => db.connect((rsc) => (rsc === '1' ? res() : rej(new Error('SQLite 연결 실패 ' + rsc)))));
    conn = await new Promise((res) => db.getConnection((code, c) => res(c)));
    await ae('/M/a', 'Cae');
    await cnt('/M/a/own', 'Cae');
    await cnt('/M/a/c', 'Cdev1');
    await cnt('/M/a/c/d', 'Cdev1');
    await sub('/M/a/c/s', 'Cdev2');
    await cnt('/M/a/root', 'Sponde');            // 수퍼유저가 만든 것 — 언제나 통과한다
    for (const s of ['/M/a-b', '/M/ab', '/M/a_b']) { await ae(s, 'C' + s.slice(3)); await cnt(s + '/c', 'Csibling'); }
    await ae('/M/lone', 'Clone');
    await acp('/M/a/only_ae', [{ acor: ['Cae'], acop: 63 }]);
    await acp('/M/a/everyone', [{ acor: ['Cae', 'Cdev1', 'Cdev2'], acop: 63 }]);
    await acp('/M/a/devs', [{ acor: ['Cdev1', 'Cdev2'], acop: 63 }]);
    await acp('/M/a/upload', [{ acor: ['Cae'], acop: 63 }, { acor: ['all'], acop: 1 }]);
});

test('select_creators_under — AE 아래 생성자와 건수, 이름이 비슷한 형제 AE 는 빠진다', async function () {
    const rows = await p((cb) => db_sql.select_creators_under(conn, '/M/a', cb));
    assert.deepStrictEqual(rows, [{ cr: 'Cdev1', n: 2 }, { cr: 'Cae', n: 1 }, { cr: 'Cdev2', n: 1 }, { cr: 'Sponde', n: 1 }],
        '건수가 많은 순, 같으면 cr 순');
    assert.deepStrictEqual(await p((cb) => db_sql.select_creators_under(conn, '/M/lone', cb)), []);
});

// 새 타입이 AE 아래에 생기면 그 표도 봐야 한다 — 표 이름은 타입 표에서 나온 목록과 같아야 한다.
test('select_creators_under 가 읽는 표 — AE 아래 올 수 있는 타입 중 cr 이 있는 것 전부(cin 은 빼고)', function () {
    const TABLE = { 1: null /* acp 에는 cr 이 없다 */, 3: 'cnt', 4: null /* 수천만 행 */, 9: 'grp', 23: 'sub', 24: 'smd', 28: 'fcnt', 46: 'mms' };
    const want = new Set();
    for (let ty = 1; ty < 100; ty++) {
        if (!child_types.may_contain(ty, 2)) { continue; }
        const t = ty >= 91 && ty <= 98 ? 'fcnt' : TABLE[ty];
        assert.notStrictEqual(t, undefined, 'AE 아래 올 수 있는 타입 ' + ty + ' 의 생성자를 어디서 읽을지 정하지 않았다');
        if (t) { want.add(t); }
    }
    assert.deepStrictEqual([...db_sql.CREATOR_TABLES].sort(), [...want].sort());
});

test('AE 자신만 적은 ACP — 그 아래에 쓰던 다른 원본이 막힌다고 알린다', async function () {
    const r = await check('/M/a', ['/M/a/only_ae']);
    assert.strictEqual(r.aei, 'Cae');
    assert.deepStrictEqual(r.ops, ['CREATE', 'RETRIEVE', 'UPDATE', 'DELETE', 'DISCOVERY']);
    assert.deepStrictEqual(r.blocked, [
        { origin: 'Cdev1', self: false, n: 2, ops: r.ops },
        { origin: 'Cdev2', self: false, n: 1, ops: r.ops }
    ]);
    assert.strictEqual(r.checked, 4, 'Cae · Cdev1 · Cdev2 · 수퍼유저');
    assert.strictEqual(r.unchecked, 0);
});

test('AE 자신을 빠뜨린 ACP — aei 가 맨 앞에 나온다', async function () {
    const r = await check('/M/a', ['/M/a/devs']);
    assert.deepStrictEqual(r.blocked, [{ origin: 'Cae', self: true, n: 1, ops: r.ops }]);
});

test('모두 적은 ACP 는 막히는 원본이 없다 — 수퍼유저가 만든 리소스도 걸리지 않는다', async function () {
    assert.deepStrictEqual((await check('/M/a', ['/M/a/everyone'])).blocked, []);
});

test('일부 연산만 막히면 그 연산만 적는다(템플릿 B — 올리기는 열기)', async function () {
    const r = await check('/M/a', ['/M/a/upload']);
    assert.deepStrictEqual(r.blocked.map((b) => b.origin + ' ' + b.ops.join(',')),
        ['Cdev1 RETRIEVE,UPDATE,DELETE,DISCOVERY', 'Cdev2 RETRIEVE,UPDATE,DELETE,DISCOVERY']);
});

test('ACP 를 여러 개 붙이면 합쳐서 판정한다', async function () {
    assert.deepStrictEqual((await check('/M/a', ['/M/a/only_ae', '/M/a/devs'])).blocked, []);
});

test('자식이 없는 AE 는 aei 만 본다', async function () {
    const r = await check('/M/lone', ['/M/a/only_ae']);
    assert.deepStrictEqual(r.blocked.map((b) => [b.origin, b.self, b.n]), [['Clone', true, 0]]);
    assert.strictEqual(r.checked, 1);
});

test('전부 떼는 것은 막지 않는다 — 생성자는 기본 정책에서 언제나 통과한다', async function () {
    for (const policy of ['disable', 'enable']) {
        global.useaccesscontrolpolicy = policy;
        try { assert.deepStrictEqual((await check('/M/a', [])).blocked, [], policy); }
        finally { global.useaccesscontrolpolicy = 'disable'; }
    }
});

test('한 번에 볼 수 있는 원본 수를 넘으면 조용히 자르지 않는다 — 보지 못한 수를 준다', async function () {
    await ae('/M/big', 'Cbig');
    for (let i = 0; i < 45; i++) { await cnt('/M/big/c' + i, 'Cx' + String(i).padStart(2, '0')); }
    const all = await check('/M/big', ['/M/a/only_ae']);
    assert.deepStrictEqual([all.checked, all.unchecked, all.blocked.length], [46, 0, 46], '시뮬레이터 상한(원본 20)보다 많아도 다 본다');
    const cut = await check('/M/big', ['/M/a/only_ae'], { maxOrigins: 30 });
    assert.deepStrictEqual([cut.checked, cut.unchecked, cut.blocked.length], [30, 16, 30]);
});

test('AE 가 아니거나 없으면 오류다 — "막히는 원본 0" 으로 답하지 않는다', async function () {
    await assert.rejects(check('/M/a/c', ['/M/a/only_ae']), /AE/);
    await assert.rejects(check('/M/none', ['/M/a/only_ae']), /AE/);
});

// p.aei — 컨테이너를 대상으로 점검한다(사용자 콘솔). 대상 자신의 생성자도 판정에 든다.
test('attach_check — aei 를 주면 컨테이너 자신의 생성자(cr)도 판정한다, 안 주면 AE 만(관리자 경로 그대로)', async function () {
    await ae('/M/p', 'Cp');
    await cnt('/M/p/box', 'Cdevice');            // 소유 AE 가 아닌 원본이 만든 컨테이너
    await acp('/M/p/only', [{ acor: ['Cp'], acop: 63 }]);
    const r = await check('/M/p/box', ['/M/p/only'], { aei: 'Cp' });
    assert.ok(r.blocked.some((b) => b.origin === 'Cdevice'), JSON.stringify(r.blocked));
    assert.strictEqual(r.aei, 'Cp');
    // 안 주면 컨테이너는 AE 가 아니라 거절한다
    await assert.rejects(check('/M/p/box', ['/M/p/only']));
    // 소유 AE 가 만든 컨테이너면 같은 원본을 두 번 세지 않는다
    await cnt('/M/p/mine', 'Cp');
    const r2 = await check('/M/p/mine', ['/M/p/only'], { aei: 'Cp' });
    assert.strictEqual(r2.blocked.length, 0);
});
