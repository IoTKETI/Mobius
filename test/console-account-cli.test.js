'use strict';
// 콘솔 계정 재설정 (accounts.reset_password · tools/console-account.js) — 실제 SQLite, CLI 는 자식 프로세스.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const helper = require('./manage_app_helper');
const accounts = require('../mobius/manage/accounts');

let h = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e) : res(r))));

test.before(async () => { h = await helper.boot({ cse: null }); });
test.after(async () => { await h.close(); });
test.beforeEach(async () => {
    await p((cb) => h.db.run(h.db.k('console_ae_link').del(), h.conn, (e, r) => cb(e ? r : null)));
    await p((cb) => h.db.run(h.db.k('console_account').del(), h.conn, (e, r) => cb(e ? r : null)));
});

test('reset_password — must_change 가 켜지고 정지가 풀리며 새 비밀번호로만 verify 된다', async () => {
    const aid = await p((cb) => accounts.create_account(h.conn, { login: 'alice', password: 'old-password-1', role: 'admin' }, cb));
    await p((cb) => h.db_sql.update_console_account(h.conn, aid, { status: 'suspended', must_change: 0 }, cb));
    await p((cb) => accounts.reset_password(h.conn, 'alice', 'brand-new-pw', cb));
    const row = await p((cb) => h.db_sql.select_console_account_by_login(h.conn, 'alice', cb));
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(Number(row.must_change), 1);
    assert.strictEqual(row.role, 'admin');
    assert.strictEqual(await p((cb) => accounts.verify_password('brand-new-pw', row.pw_hash, cb)), true);
    assert.strictEqual(await p((cb) => accounts.verify_password('old-password-1', row.pw_hash, cb)), false);
});

test('reset_password — 없는 아이디는 NO_ACCOUNT, 8자 미만은 BAD_PASSWORD', async () => {
    await p((cb) => accounts.create_account(h.conn, { login: 'bob', password: 'old-password-1' }, cb));
    await assert.rejects(p((cb) => accounts.reset_password(h.conn, 'nobody', 'long-enough-pw', cb)), { code: 'NO_ACCOUNT' });
    await assert.rejects(p((cb) => accounts.reset_password(h.conn, 'bob', 'short', cb)), { code: 'BAD_PASSWORD' });
    const row = await p((cb) => h.db_sql.select_console_account_by_login(h.conn, 'bob', cb));
    assert.strictEqual(await p((cb) => accounts.verify_password('old-password-1', row.pw_hash, cb)), true);
});

test('CLI — 인자가 없으면 2, 비-TTY 면 1 이고 비밀번호를 묻지 않는다', () => {
    const script = path.join(__dirname, '..', 'tools', 'console-account.js');
    const run = (args) => spawnSync(process.execPath, [script].concat(args), {
        input: 'whatever-pw\nwhatever-pw\n', encoding: 'utf8', timeout: 20000,
        env: Object.assign({}, process.env, { MOBIUS_SQLITE_PATH: path.join(require('node:os').tmpdir(), 'cli-never-used.db') })
    });
    const none = run([]);
    assert.strictEqual(none.status, 2);
    const bad = run(['reset']);
    assert.strictEqual(bad.status, 2);
    const piped = run(['reset', 'admin']);
    assert.strictEqual(piped.status, 1);
    assert.match(piped.stderr, /터미널/);
    assert.ok(!/비밀번호/.test(piped.stdout), '프롬프트를 찍지 않는다');
    assert.ok(!/whatever-pw/.test(piped.stdout + piped.stderr));
});
