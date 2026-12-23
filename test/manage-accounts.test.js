'use strict';
// 콘솔 계정 규칙과 저장 (mobius/manage/accounts.js · mobius/sql/console.js) — 실제 SQLite.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const helper = require('./manage_app_helper');
const accounts = require('../mobius/manage/accounts');

let h = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e) : res(r))));

test.before(async () => { h = await helper.boot({ cse: null }); });
test.after(async () => { await h.close(); });

// 시험마다 표를 비운다
test.beforeEach(async () => {
    await p((cb) => h.db.run(h.db.k('console_ae_link').del(), h.conn, (e, r) => cb(e ? r : null)));
    await p((cb) => h.db.run(h.db.k('console_account').del(), h.conn, (e, r) => cb(e ? r : null)));
});

test('check_login — 소문자·숫자·_.- 3~32자만', () => {
    assert.strictEqual(accounts.check_login('ab'), 'BAD_LOGIN');
    assert.strictEqual(accounts.check_login('A1b'), 'BAD_LOGIN');
    assert.strictEqual(accounts.check_login('a b'), 'BAD_LOGIN');
    assert.strictEqual(accounts.check_login('a'.repeat(33)), 'BAD_LOGIN');
    assert.strictEqual(accounts.check_login(undefined), 'BAD_LOGIN');
    assert.strictEqual(accounts.check_login('a'.repeat(32)), null);
    assert.strictEqual(accounts.check_login('a.b-c_1'), null);
});

test('check_password — 8자 미만은 BAD_PASSWORD', () => {
    assert.strictEqual(accounts.check_password('1234567'), 'BAD_PASSWORD');
    assert.strictEqual(accounts.check_password(undefined), 'BAD_PASSWORD');
    assert.strictEqual(accounts.check_password(12345678), 'BAD_PASSWORD');
    assert.strictEqual(accounts.check_password('12345678'), null);
});

test('hash_password — 같은 비밀번호도 솔트가 달라 저장값이 다르고 verify 는 둘 다 참', async () => {
    const a = await p((cb) => accounts.hash_password('correct horse', cb));
    const b = await p((cb) => accounts.hash_password('correct horse', cb));
    assert.notStrictEqual(a, b);
    assert.match(a, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    assert.strictEqual(Buffer.from(a.split('$')[4], 'base64').length, 16);
    assert.strictEqual(Buffer.from(a.split('$')[5], 'base64').length, 64);
    assert.strictEqual(await p((cb) => accounts.verify_password('correct horse', a, cb)), true);
    assert.strictEqual(await p((cb) => accounts.verify_password('correct horse', b, cb)), true);
});

test('verify_password — 틀린 비밀번호·깨진 저장값은 거짓', async () => {
    const a = await p((cb) => accounts.hash_password('correct horse', cb));
    assert.strictEqual(await p((cb) => accounts.verify_password('wrong horse', a, cb)), false);
    const bad = ['', null, undefined, 'plain', 'scrypt$1$2', 'bcrypt$16384$8$1$AA==$AA==', 'scrypt$x$8$1$AA==$AA==',
        'scrypt$16384$8$1$AA==$', 'scrypt$16384$8$1$AA==$AA==', 'scrypt$999999999$8$1$AA==$AA=='];
    for (const s of bad) {
        assert.strictEqual(await p((cb) => accounts.verify_password('correct horse', s, cb)), false, String(s));
    }
});

test('ensure_default_admin — 빈 표에 admin/admin 관리자를 must_change 로 만들고, 두 번째는 만들지 않는다', async () => {
    assert.strictEqual(await p((cb) => accounts.ensure_default_admin(h.conn, cb)), true);
    const row = await p((cb) => h.db_sql.select_console_account_by_login(h.conn, 'admin', cb));
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(row.must_change, 1);
    assert.strictEqual(row.ae_quota, accounts.DEFAULT_QUOTA);
    assert.strictEqual(await p((cb) => accounts.verify_password('admin', row.pw_hash, cb)), true);
    assert.strictEqual(await p((cb) => accounts.ensure_default_admin(h.conn, cb)), false);
    assert.strictEqual((await p((cb) => h.db_sql.select_console_accounts(h.conn, cb))).length, 1);
});

test('ensure_default_admin — 활성 관리자가 없고 아이디 admin 이 있으면 그 계정을 되살린다', async () => {
    const aid = await h.seed('admin', 'some-other-pw', 'user', { status: 'suspended', must_change: 0 });
    assert.strictEqual(await p((cb) => accounts.ensure_default_admin(h.conn, cb)), true);
    const row = await p((cb) => h.db_sql.select_console_account(h.conn, aid, cb));
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(row.must_change, 1);
    assert.strictEqual(await p((cb) => accounts.verify_password('admin', row.pw_hash, cb)), true);
    assert.strictEqual((await p((cb) => h.db_sql.select_console_accounts(h.conn, cb))).length, 1);
});

test('ensure_default_admin — 활성 관리자가 이미 있으면 아무것도 안 한다', async () => {
    await h.seed('boss', 'password-1', 'admin');
    assert.strictEqual(await p((cb) => accounts.ensure_default_admin(h.conn, cb)), false);
    assert.strictEqual(await p((cb) => h.db_sql.select_console_account_by_login(h.conn, 'admin', cb)), null);
});

test('guard_last_admin — 마지막 활성 관리자는 내리기·정지·삭제 모두 LAST_ADMIN, 관리자가 둘이면 된다', async () => {
    const a1 = await h.seed('boss1', 'password-1', 'admin');
    const u1 = await h.seed('user1', 'password-1', 'user');
    for (const change of ['demote', 'suspend', 'delete']) {
        const err = await p((cb) => accounts.guard_last_admin(h.conn, a1, change, (e) => cb(null, e)));
        assert.ok(err, change);
        assert.strictEqual(err.code, 'LAST_ADMIN', change);
    }
    // 일반 계정은 언제나 통과
    assert.strictEqual(await p((cb) => accounts.guard_last_admin(h.conn, u1, 'delete', (e) => cb(null, e))), null);
    const a2 = await h.seed('boss2', 'password-1', 'admin');
    for (const change of ['demote', 'suspend', 'delete']) {
        assert.strictEqual(await p((cb) => accounts.guard_last_admin(h.conn, a1, change, (e) => cb(null, e))), null, change);
    }
    // 정지된 관리자는 활성 수에 안 든다
    await p((cb) => h.db_sql.update_console_account(h.conn, a2, { status: 'suspended' }, cb));
    const err = await p((cb) => accounts.guard_last_admin(h.conn, a1, 'delete', (e) => cb(null, e)));
    assert.strictEqual(err.code, 'LAST_ADMIN');
});

test('signup_open — must_change 인 관리자만 있으면 닫힘, 바꾼 관리자가 하나라도 있으면 열림', async () => {
    assert.strictEqual(await p((cb) => accounts.signup_open(h.conn, cb)), false);
    const a = await h.seed('admin', 'admin', 'admin', { must_change: 1 });
    assert.strictEqual(await p((cb) => accounts.signup_open(h.conn, cb)), false);
    await p((cb) => h.db_sql.update_console_account(h.conn, a, { must_change: 0 }, cb));
    assert.strictEqual(await p((cb) => accounts.signup_open(h.conn, cb)), true);
});

test('create_account — 규칙 검사 후 저장, 같은 아이디는 LOGIN_TAKEN', async () => {
    const aid = await p((cb) => accounts.create_account(h.conn, { login: 'alice', password: 'password-1', role: 'user' }, cb));
    assert.ok(aid > 0);
    const row = await p((cb) => h.db_sql.select_console_account(h.conn, aid, cb));
    assert.strictEqual(row.login, 'alice');
    assert.strictEqual(row.role, 'user');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(row.must_change, 0);
    assert.strictEqual(row.ae_quota, 20);
    assert.match(row.created_at, /^\d{8}T\d{6}$/);
    assert.strictEqual(row.last_login, null);
    const dup = await p((cb) => accounts.create_account(h.conn, { login: 'alice', password: 'password-2', role: 'user' }, (e) => cb(null, e)));
    assert.strictEqual(dup.code, 'LOGIN_TAKEN');
    const badl = await p((cb) => accounts.create_account(h.conn, { login: 'A', password: 'password-2', role: 'user' }, (e) => cb(null, e)));
    assert.strictEqual(badl.code, 'BAD_LOGIN');
    const badp = await p((cb) => accounts.create_account(h.conn, { login: 'bob', password: 'short', role: 'user' }, (e) => cb(null, e)));
    assert.strictEqual(badp.code, 'BAD_PASSWORD');
});

test('select_console_accounts — 연결된 AE 수를 같이 준다 · delete 는 계정 행만 지운다', async () => {
    const a = await h.seed('alice', 'password-1', 'user');
    const b = await h.seed('bobby', 'password-1', 'user');
    await p((cb) => h.db.run(h.db.k('console_ae_link').insert([
        { aei: 'Cx1', aid: a, via: 'claim', linked_at: '20260101T000000' },
        { aei: 'Cx2', aid: a, via: 'claim', linked_at: '20260101T000000' }]), h.conn, (e, r) => cb(e ? r : null)));
    const rows = await p((cb) => h.db_sql.select_console_accounts(h.conn, cb));
    const by = {}; rows.forEach((r) => { by[r.login] = r; });
    assert.strictEqual(Number(by.alice.ae_count), 2);
    assert.strictEqual(Number(by.bobby.ae_count), 0);
    await p((cb) => h.db_sql.delete_console_account(h.conn, b, cb));
    assert.strictEqual(await p((cb) => h.db_sql.select_console_account(h.conn, b, cb)), null);
    await p((cb) => h.db_sql.delete_console_account(h.conn, a, cb));
    const left = await p((cb) => h.db.run(h.db.k('console_ae_link').select('aei'), h.conn, cb));
    assert.strictEqual(left.length, 2, '연결 행은 이 질의가 건드리지 않는다');
});

test('update_console_account — 허용 컬럼만 바꾼다', async () => {
    const a = await h.seed('alice', 'password-1', 'user');
    await p((cb) => h.db_sql.update_console_account(h.conn, a, { role: 'admin', ae_quota: 5, last_login: '20260102T000000' }, cb));
    const row = await p((cb) => h.db_sql.select_console_account(h.conn, a, cb));
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(row.ae_quota, 5);
    assert.strictEqual(row.last_login, '20260102T000000');
    const err = await p((cb) => h.db_sql.update_console_account(h.conn, a, { created_at: 'x' }, (e) => cb(null, e)));
    assert.ok(err, '허용 목록 밖 컬럼은 거절');
});
