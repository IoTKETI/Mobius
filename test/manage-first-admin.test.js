'use strict';
// 관리 프로세스가 첫 관리자를 세우는 순서(mobius/manage/first_admin.js) — 실제 SQLite 와 실제 express 앱.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e) : res(r))));
const accounts = require('../mobius/manage/accounts');
const faf = () => require('../mobius/first_admin_file');
const first_admin = () => require('../mobius/manage/first_admin');

async function with_app(run) {
    const h = await boot({ cse: null });
    const conf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-first-admin-')), 'conf.json');
    const file = path.join(path.dirname(conf), 'conf.admin.json');
    try {
        await run({
            h, conf, file,
            save: async (login, pw) => faf().save(conf, { login: login, pw_hash: await p((cb) => accounts.hash_password(pw, cb)) }),
            ensure: () => p((cb) => first_admin().ensure(h.conn, conf, cb)),
            row: (login) => p((cb) => h.db_sql.select_console_account_by_login(h.conn, login, cb)),
            sign_in: (login, pw) => h.request('POST', '/api/login', { login: login, password: pw })
        });
    } finally { await h.close(); }
}

test('빈 표 + 파일 → 그 관리자를 만든다', () => with_app(async (t) => {
    await t.save('owner', 'password1');
    const r = await t.ensure();
    assert.strictEqual(r.created, 'first');
    const li = await t.sign_in('owner', 'password1');
    assert.strictEqual(li.status, 200, JSON.stringify(li.body));
    assert.deepStrictEqual(li.body, { login: 'owner', role: 'admin', mustChange: false });
    assert.ok(!fs.existsSync(t.file), '만든 뒤에도 파일이 남았다');
    assert.deepStrictEqual((await t.h.request('GET', '/api/signup/open')).body, { open: true });
    assert.ok(!(await t.row('admin')), 'admin/admin 도 만들었다');
}));

test('같은 아이디가 이미 있으면 관리자 · 활성으로 바꾼다', () => with_app(async (t) => {
    await t.h.seed('owner', 'old-password', 'user', { status: 'suspended', must_change: 1 });
    await t.save('owner', 'password1');
    const r = await t.ensure();
    assert.strictEqual(r.created, 'first');
    const row = await t.row('owner');
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(Number(row.must_change), 0);
    assert.strictEqual((await t.sign_in('owner', 'password1')).status, 200);
}));

test('활성 관리자가 있으면 쓰지 않고 파일을 지운다', () => with_app(async (t) => {
    await t.h.seed('boss', 'password9', 'admin');
    await t.save('owner', 'password1');
    const r = await t.ensure();
    assert.strictEqual(r.created, null);
    assert.ok(!(await t.row('owner')));
    assert.ok(!fs.existsSync(t.file));
    assert.strictEqual(r.notes.length, 1);
    assert.match(r.notes[0], /owner/);
    assert.strictEqual((await t.sign_in('boss', 'password9')).status, 200, '있던 관리자를 건드렸다');
}));

test('활성 관리자가 있고 파일이 없으면 아무 말도 하지 않는다', () => with_app(async (t) => {
    await t.h.seed('boss', 'password9', 'admin');
    assert.deepStrictEqual(await t.ensure(), { created: null, notes: [] });
}));

test('파일이 없으면 admin/admin', () => with_app(async (t) => {
    const r = await t.ensure();
    assert.deepStrictEqual(r, { created: 'default', notes: [] });
    const row = await t.row('admin');
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(Number(row.must_change), 1);
    assert.strictEqual((await t.sign_in('admin', 'admin')).status, 200);
}));

test('파일이 깨졌으면 admin/admin 과 까닭', () => with_app(async (t) => {
    fs.writeFileSync(t.file, '{');
    const r = await t.ensure();
    assert.strictEqual(r.created, 'default');
    assert.strictEqual(r.notes.length, 1);
    assert.match(r.notes[0], /conf\.admin\.json/);
    assert.strictEqual(Number((await t.row('admin')).must_change), 1);
}));

test('비밀번호를 정하지 않은 관리자만 있으면 첫 설정의 관리자를 만든다 — 있던 계정은 그대로 둔다', () => with_app(async (t) => {
    await t.ensure();                       // 앞선 설치가 만든 admin/admin
    await t.save('owner', 'password1');
    const r = await t.ensure();
    assert.strictEqual(r.created, 'first');
    assert.strictEqual((await t.sign_in('owner', 'password1')).status, 200);
    assert.ok(!fs.existsSync(t.file));
    const old = await t.row('admin');
    assert.strictEqual(Number(old.must_change), 1);
    assert.strictEqual(old.status, 'active');
    assert.ok(r.notes.some((n) => /비밀번호를 바꾸지 않은 관리자/.test(n)), JSON.stringify(r.notes));
}));

test('비밀번호를 정하지 않은 admin 과 첫 설정의 아이디가 같으면 그 계정의 비밀번호가 된다', () => with_app(async (t) => {
    await t.ensure();
    await t.save('admin', 'password1');
    assert.strictEqual((await t.ensure()).created, 'first');
    const li = await t.sign_in('admin', 'password1');
    assert.deepStrictEqual([li.status, li.body.mustChange], [200, false]);
    assert.strictEqual((await t.sign_in('admin', 'admin')).status, 401);
}));

// 권한이 없는 파일(EACCES)은 Windows 와 root 에서 만들 수 없어 읽기 오류가 나는 다른 것(폴더)으로 본다
test('파일을 읽지 못하면 기본 관리자를 만들지 않고 파일도 지우지 않는다', () => with_app(async (t) => {
    fs.mkdirSync(t.file);
    await assert.rejects(t.ensure(), (e) => {
        assert.match(e.message, /conf\.admin\.json/);
        assert.match(e.message, /EISDIR|EACCES|EPERM/);
        return true;
    });
    assert.ok(!(await t.row('admin')), 'admin/admin 을 만들었다');
    assert.ok(fs.existsSync(t.file));
}));

test('비밀번호를 정한 관리자가 있으면 파일을 읽지 못해도 뜬다', () => with_app(async (t) => {
    await t.h.seed('boss', 'password9', 'admin');
    fs.mkdirSync(t.file);
    const r = await t.ensure();
    assert.strictEqual(r.created, null);
    assert.ok(r.notes.some((n) => /지우지 못했다/.test(n)), JSON.stringify(r.notes));
}));

test('DB 쓰기가 실패하면 파일을 남긴다', () => with_app(async (t) => {
    await t.save('owner', 'password1');
    const real = t.h.db_sql.insert_console_account;
    t.h.db_sql.insert_console_account = (conn, row, cb) => cb(new Error('disk full'));
    try {
        await assert.rejects(t.ensure(), /disk full/);
    } finally { t.h.db_sql.insert_console_account = real; }
    assert.ok(fs.existsSync(t.file), '계정을 못 만들었는데 파일을 지웠다');
    // 다음 기동이 같은 파일로 다시 만든다
    assert.strictEqual((await t.ensure()).created, 'first');
    assert.strictEqual((await t.sign_in('owner', 'password1')).status, 200);
}));

test('파일을 지우지 못해도 계정은 만들었으므로 성공으로 끝내고 알린다', () => with_app(async (t) => {
    await t.save('owner', 'password1');
    const real = faf().remove;
    faf().remove = () => new Error('EPERM');
    let r;
    try { r = await t.ensure(); } finally { faf().remove = real; }
    assert.strictEqual(r.created, 'first');
    assert.ok(r.notes.some((n) => /conf\.admin\.json/.test(n) && /EPERM/.test(n)), JSON.stringify(r.notes));
}));
