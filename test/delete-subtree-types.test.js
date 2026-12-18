'use strict';
// 리소스를 지우면 그 아래 자손도 지운다 — 어느 타입이 자손을 가질 수 있는지는 부모·자식 타입 표(mobius/child_types.js)가
// 정한다(2026-12-18).
//
// resource.js 가 "자식 없는 타입" 을 손으로 적은 목록(leaf_ty_list = 1·4·9·23)으로 들고 있었다. 표에서는 ACP(1)와
// 그룹(9) 아래 구독(23)을, cin(4) 아래 semanticDescriptor(24)를, 그 아래 구독을 만들 수 있다. 그래서 그룹·ACP 를 지우면 그 아래 구독의
// lookup 행이 남아 경로로 그대로 읽혔다(구독 본문 행은 FK CASCADE 가 지우지 않는다 — lookup 의 pi 에는 FK 가 없다).
// ATS 를 한 번 돌릴 때마다 4개씩 남았다(DMR_DEL_012 · 013 의 그룹 · ACP 아래 구독). 고아 정리는 자동으로 돌지 않는다.
//
// 무엇이 이 시험을 깨뜨리나:
//   - 삭제가 표가 아니라 손으로 적은 목록을 봄      → 그룹 · ACP 아래 구독이 남는다
//   - has_children 이 표의 부모 목록을 안 봄         → 1 · 4 · 9 가 자식 없는 타입이 된다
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

test('has_children — 표에서 어떤 타입의 부모로 적힌 타입만 자식을 가진다', function () {
    [1, 2, 3, 4, 5, 9, 14, 16, 24, 28, 46, '9', '1'].forEach(function (t) {
        assert.strictEqual(child_types.has_children(t), true, t + ' 는 자식을 가질 수 있다');
    });
    [23, 10, 13, 91, 98, '23'].forEach(function (t) {
        assert.strictEqual(child_types.has_children(t), false, t + ' 는 자식을 가질 수 없다');
    });
});

test('has_children — 모르는 값은 자식이 있다고 본다(지울 때 자손 정리를 건너뛰지 않는다)', function () {
    [undefined, null, '', 'abc', 999].forEach(function (v) {
        assert.strictEqual(child_types.has_children(v), v === 999 ? false : true, JSON.stringify(v));
    });
});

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
    assert.ok(/child_types\.has_children\(/.test(src), '삭제가 child_types.has_children 으로 묻지 않는다');
    assert.ok(/child_types\.may_contain\(23,/.test(src), 'net 2 구독 조회가 child_types.may_contain 으로 묻지 않는다');
});

// ── 실제 DB — 그룹 · ACP 를 지우면 그 아래 구독도 사라진다 ─────────────────────

const FILE = path.join(os.tmpdir(), 'mobius-delete-subtree-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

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

// 자손 정리는 응답 뒤에 따로 돈다(delete_descendants_background) — 끝날 때까지 기다린다
async function gone(ri, ms) {
    const until = Date.now() + (ms || 3000);
    while (Date.now() < until) {
        if (!(await exists(ri))) { return true; }
        await new Promise((r) => setTimeout(r, 25));
    }
    return false;
}

async function delete_parent(ri, ty, rootnm) {
    const request = { db_connection: conn, headers: {}, resourceObj: {} };
    request.resourceObj[rootnm] = { ri: ri, pi: '/Mobius', ty: ty };
    const quiet = console.log; console.log = () => {};
    try { return await new Promise((resolve) => resource._delete_action(request, {}, resolve)); }
    finally { console.log = quiet; }
}

test('그룹을 지우면 그 아래 구독의 lookup 행도 지운다', async () => {
    await lookup_row('/Mobius/g1', '/Mobius', 9);
    await lookup_row('/Mobius/g1/s1', '/Mobius/g1', 23);
    assert.strictEqual(await delete_parent('/Mobius/g1', 9, 'grp'), '200');
    assert.strictEqual(await exists('/Mobius/g1'), false);
    assert.strictEqual(await gone('/Mobius/g1/s1'), true, '그룹 아래 구독이 남았다');
});

test('ACP 를 지우면 그 아래 구독의 lookup 행도 지운다', async () => {
    await lookup_row('/Mobius/a1', '/Mobius', 1);
    await lookup_row('/Mobius/a1/s1', '/Mobius/a1', 23);
    assert.strictEqual(await delete_parent('/Mobius/a1', 1, 'acp'), '200');
    assert.strictEqual(await gone('/Mobius/a1/s1'), true, 'ACP 아래 구독이 남았다');
});
