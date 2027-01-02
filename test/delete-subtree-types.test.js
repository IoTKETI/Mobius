'use strict';
// 리소스를 지우면 그 아래 자손도 함께 없어진다 — ACP 와 그룹 아래 구독처럼 놓치기 쉬운 것까지.
//
// 2026-12-18 까지는 "자식 없는 타입" 을 손으로 적은 목록(leaf_ty_list = 1·4·9·23)이 있어 그룹 · ACP 를 지우면 그 아래 구독의 lookup
// 행이 남아 경로로 그대로 읽혔다(구독 본문 행은 FK CASCADE 가 지우지 않는다 — lookup 의 pi 에는 FK 가 없다). 지금은 타입을 보지
// 않고 pi 로 내려가며 모두 휴지통으로 옮긴다(mobius/trash.js).
//
// 무엇이 이 시험을 깨뜨리나:
//   - 자손을 찾을 때 타입을 가림                      → 그룹 · ACP 아래 구독이 남는다
//   - may_contain 이 한 단계만 봄                     → AE 아래 컨테이너 아래 구독을 놓친다
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const child_types = require(M('child_types.js'));

// ── 표에서 꺼낸 판정 ──────────────────────────────────────────────────────

test('may_contain — 자손 어디에든 그 타입이 올 수 있는가(여러 단계)', function () {
    assert.strictEqual(child_types.may_contain(23, 9), true, '그룹 아래 구독');
    assert.strictEqual(child_types.may_contain(23, 1), true, 'ACP 아래 구독');
    assert.strictEqual(child_types.may_contain(23, 2), true, 'AE 아래');
    assert.strictEqual(child_types.may_contain(23, 4), true, 'cin 아래 smd 아래 구독');
    assert.strictEqual(child_types.may_contain(23, 24), true, 'smd 아래 구독');
    assert.strictEqual(child_types.may_contain(23, 23), false);
    assert.strictEqual(child_types.may_contain(23, 10), false);
    assert.strictEqual(child_types.may_contain(23, 14), false, 'node 아래에는 mgmtObj 뿐');
    assert.strictEqual(child_types.may_contain(13, 5), true, 'CSEBase 아래 node 아래 mgmtObj');
    assert.strictEqual(child_types.may_contain(4, 2), true, 'AE 아래 컨테이너 아래 cin');
    assert.strictEqual(child_types.may_contain(4, 14), false);
    assert.strictEqual(child_types.may_contain(23, undefined), true, '모르는 값은 있다고 본다');
});

test('resource.js 가 손으로 적은 목록을 들고 있지 않다', function () {
    const src = fs.readFileSync(M('resource.js'), 'utf8');
    assert.ok(!/leaf_ty_list/.test(src), 'leaf_ty_list 가 되살아났다');
    assert.ok(/child_types\.may_contain\(23,/.test(src), 'net 2 구독 조회가 child_types.may_contain 으로 묻지 않는다');
});

// ── 실제 DB — 그룹 · ACP 를 지우면 그 아래 구독도 사라진다 ─────────────────────

const FILE = path.join(os.tmpdir(), 'mobius-delete-subtree-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite'; global.trash_days = 7;

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, resource = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    } finally { console.log = quiet; }
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

async function lookup_row(ri, pi, ty) {
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, sri) values (?, ?, ?, '20261218T000000', 0, ?, '20261218T000000', '20991231T235959', '[]', '[]', ?)",
        [pi, ri, ty, ri.split('/').pop(), ty + '-' + ri.replace(/\//g, '_')]);
}

async function exists(ri) {
    const rows = await raw('select ri from lookup where ri = ?', [ri]);
    return rows.length > 0;
}

async function delete_parent(ri, ty, rootnm) {
    const request = { db_connection: conn, headers: {}, resourceObj: {} };
    request.resourceObj[rootnm] = { ri: ri, pi: '/Mobius', ty: ty };
    const quiet = console.log; console.log = () => {};
    try { return await new Promise((resolve) => resource._delete_action(request, resolve)); }
    finally { console.log = quiet; }
}

test('그룹을 지우면 그 아래 구독의 lookup 행도 지운다', async () => {
    await lookup_row('/Mobius/g1', '/Mobius', 9);
    await lookup_row('/Mobius/g1/s1', '/Mobius/g1', 23);
    assert.strictEqual(await delete_parent('/Mobius/g1', 9, 'grp'), '200');
    assert.strictEqual(await exists('/Mobius/g1'), false);
    assert.strictEqual(await exists('/Mobius/g1/s1'), false, '그룹 아래 구독이 남았다');
});

test('ACP 를 지우면 그 아래 구독의 lookup 행도 지운다', async () => {
    await lookup_row('/Mobius/a1', '/Mobius', 1);
    await lookup_row('/Mobius/a1/s1', '/Mobius/a1', 23);
    assert.strictEqual(await delete_parent('/Mobius/a1', 1, 'acp'), '200');
    assert.strictEqual(await exists('/Mobius/a1/s1'), false, 'ACP 아래 구독이 남았다');
});
