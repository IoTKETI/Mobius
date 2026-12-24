'use strict';
// 콘솔 계정 표 넷(migrations/030) — SQLite 는 스키마 파일이 기동마다 만들고, MySQL 은 030 이 만든다.
// 두 스키마 파일의 표·컬럼 이름이 같아야 하고, 기동을 두 번 해도 오류가 없어야 한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');

const DB = path.join(__dirname, '..', 'mobius', 'db');
const SQLITE_SQL = fs.readFileSync(path.join(DB, 'mobiusdb_sqlite.sql'), 'utf8');
const MYSQL_SQL = fs.readFileSync(path.join(DB, 'mobiusdb.sql'), 'utf8');
const FILE = path.join(os.tmpdir(), 'mobius-console-tables-' + process.pid + '.db');

const EXPECT = {
    console_account: ['aid', 'login', 'pw_hash', 'role', 'status', 'must_change', 'ae_quota', 'created_at', 'last_login'],
    console_ae_link: ['aei', 'aid', 'via', 'linked_at'],
    console_link_request: ['rid', 'aid', 'aei', 'memo', 'status', 'requested_at', 'decided_at', 'decided_by'],
    console_log: ['lid', 'at', 'aid', 'login', 'role', 'action', 'target', 'result']
};

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}
function open() { return new sqlite3.Database(FILE); }
function exec(d, sql) { return new Promise((res, rej) => d.exec(sql, (e) => (e ? rej(e) : res()))); }
function all(d, sql) { return new Promise((res, rej) => d.all(sql, (e, r) => (e ? rej(e) : res(r)))); }
function close(d) { return new Promise((res) => d.close(() => res())); }

// CREATE TABLE <name> ( ... ); 의 컬럼 이름들 — 줄 첫머리의 식별자(PRIMARY·KEY·UNIQUE 는 뺀다)
function columns_in(sql, name) {
    const re = new RegExp('CREATE TABLE (?:IF NOT EXISTS )?`?' + name + '`?\\s*\\(([\\s\\S]*?)\\n\\)', 'i');
    const m = re.exec(sql);
    assert.ok(m, name + ' 정의가 없다');
    return m[1].split('\n').map((l) => /^\s*`?([a-z_]+)`?\s+(?:int|bigint|varchar|tinyint|integer|text)/i.exec(l))
        .filter(Boolean).map((x) => x[1]);
}

test.before(wipe);
test.after(wipe);

test('SQLite 스키마 파일이 표 넷을 컬럼대로 만들고, 두 번 실행해도 오류가 없다', async () => {
    wipe();
    const d = open();
    try {
        await exec(d, SQLITE_SQL);
        await exec(d, SQLITE_SQL);
        for (const t of Object.keys(EXPECT)) {
            const cols = (await all(d, 'pragma table_info(' + t + ')')).map((r) => r.name);
            assert.deepStrictEqual(cols, EXPECT[t], t);
        }
    } finally { await close(d); }
});

test('SQLite: login · aei 는 유일하고 (role, status) 등 인덱스가 있다', async () => {
    const d = open();
    try {
        await exec(d, "insert into console_account (login, pw_hash, role, status, must_change, created_at) values ('a', 'x', 'user', 'active', 0, '20261223T000000')");
        await assert.rejects(exec(d, "insert into console_account (login, pw_hash, role, status, must_change, created_at) values ('a', 'x', 'user', 'active', 0, '20261223T000000')"), /UNIQUE/);
        const q = (await all(d, 'select ae_quota from console_account'))[0].ae_quota;
        assert.strictEqual(q, 20);
        const idx = (await all(d, "select name from sqlite_master where type = 'index' and tbl_name like 'console_%'")).map((r) => r.name);
        ['idx_console_account_role_status', 'idx_console_ae_link_aid', 'idx_console_link_request_status',
            'idx_console_link_request_aei', 'idx_console_link_request_aid'].forEach((n) => assert.ok(idx.indexOf(n) >= 0, n + ' 인덱스가 없다'));
    } finally { await close(d); }
});

test('두 스키마 파일의 표 넷 컬럼 이름이 같다', () => {
    for (const t of Object.keys(EXPECT)) {
        assert.deepStrictEqual(columns_in(SQLITE_SQL, t), EXPECT[t], 'sqlite ' + t);
        assert.deepStrictEqual(columns_in(MYSQL_SQL, t), EXPECT[t], 'mysql ' + t);
    }
});

test('마이그레이션 030 은 mysql 전용 · autoApply 이고 SQLite 이력 행은 없다', () => {
    const m = require('../migrations/030-console-accounts.js');
    assert.strictEqual(m.id, '030-console-accounts');
    assert.deepStrictEqual(m.backends, ['mysql']);
    assert.strictEqual(m.autoApply, true);
    assert.ok(!/030-console-accounts/.test(SQLITE_SQL), 'SQLite 는 이력 행이 없다');
    assert.ok(/\('030-console-accounts', '20261223T000000', NULL\)[,;]/.test(MYSQL_SQL));
});
