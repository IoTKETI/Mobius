'use strict';
// 콘솔 계정 저장 — 실제 MySQL (test/manage-accounts.test.js 의 짝).
// 중복 아이디가 'DUPLICATE_KEY' 로 올라와 LOGIN_TAKEN 이 되는지, 목록의 ae_count 가 숫자로 오는지(utf8_bin 아이디 포함).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

let f = null, sql = null, accounts = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e) : res(r))));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    accounts = require(path.join(lane.ROOT, 'mobius', 'manage', 'accounts'));
});
test.after(async () => { if (f) { await f.close(); } });

test('같은 아이디는 LOGIN_TAKEN, 대문자가 든 아이디는 BAD_LOGIN', async () => {
    const aid = await p((cb) => accounts.create_account(f.conn, { login: 'alice', password: 'password-1', role: 'user' }, cb));
    assert.ok(aid > 0);
    const dup = await p((cb) => accounts.create_account(f.conn, { login: 'alice', password: 'password-2', role: 'user' }, (e) => cb(null, e)));
    assert.strictEqual(dup.code, 'LOGIN_TAKEN');
    const up = await p((cb) => accounts.create_account(f.conn, { login: 'Alice', password: 'password-2', role: 'user' }, (e) => cb(null, e)));
    assert.strictEqual(up.code, 'BAD_LOGIN');
});

test('기본 관리자 · 마지막 관리자 · 가입 열림 · 목록', async () => {
    assert.strictEqual(await p((cb) => accounts.ensure_default_admin(f.conn, cb)), true);
    assert.strictEqual(await p((cb) => accounts.signup_open(f.conn, cb)), false);
    const admin = await p((cb) => sql.select_console_account_by_login(f.conn, 'admin', cb));
    assert.strictEqual(admin.must_change, 1);
    const err = await p((cb) => accounts.guard_last_admin(f.conn, admin.aid, 'delete', (e) => cb(null, e)));
    assert.strictEqual(err.code, 'LAST_ADMIN');
    await p((cb) => sql.update_console_account(f.conn, admin.aid, { must_change: 0, last_login: '20261222T000000' }, cb));
    assert.strictEqual(await p((cb) => accounts.signup_open(f.conn, cb)), true);
    const rows = await p((cb) => sql.select_console_accounts(f.conn, cb));
    assert.strictEqual(rows.length, 2);
    rows.forEach((r) => assert.strictEqual(typeof Number(r.ae_count), 'number'));
});
