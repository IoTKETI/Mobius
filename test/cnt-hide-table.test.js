'use strict';
// 숨김 경계 표 cnt_hide(migrations/031) — SQLite 는 스키마 파일이 기동마다 만들고, MySQL 은 031 이 만든다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');

const DB = path.join(__dirname, '..', 'mobius', 'db');
const SQLITE_SQL = fs.readFileSync(path.join(DB, 'mobiusdb_sqlite.sql'), 'utf8');
const MYSQL_SQL = fs.readFileSync(path.join(DB, 'mobiusdb.sql'), 'utf8');
const FILE = path.join(os.tmpdir(), 'mobius-cnt-hide-' + process.pid + '.db');

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}
function open() { return new sqlite3.Database(FILE); }
function exec(d, sql) { return new Promise((res, rej) => d.exec(sql, (e) => (e ? rej(e) : res()))); }
function all(d, sql) { return new Promise((res, rej) => d.all(sql, (e, r) => (e ? rej(e) : res(r)))); }
function close(d) { return new Promise((res) => d.close(() => res())); }

test.before(wipe);
test.after(wipe);

test('SQLite 스키마가 cnt_hide 를 만든다 — 컬럼 다섯', async () => {
    wipe();
    const d = open();
    try {
        await exec(d, SQLITE_SQL);
        await exec(d, SQLITE_SQL);
        const cols = (await all(d, 'pragma table_info(cnt_hide)')).map((r) => r.name);
        assert.deepStrictEqual(cols, ['ri', 'ct', 'cri', 'hn', 'hb']);
    } finally { await close(d); }
});

test('cnt 를 지우면 cnt_hide 행도 지워진다 — 같은 이름으로 다시 만들어도 옛 경계가 없다', async () => {
    const d = open();
    try {
        await exec(d, 'pragma foreign_keys = ON');
        // 값이 필요한 컬럼 — NOT NULL 이거나 기본키(ri 는 SQLite 에서 NOT NULL 이 아니다)
        const lookup = (await all(d, 'pragma table_info(lookup)')).filter((c) => (c.notnull === 1 || c.pk === 1) && c.dflt_value === null).map((c) => c.name);
        const ins = (ri) => "insert into lookup (" + lookup.join(',') + ") values (" + lookup.map((c) => (c === 'ri' ? "'" + ri + "'" : "'x'")).join(',') + ")";
        await exec(d, ins('/Mobius/c1'));
        await exec(d, "insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, \"or\", disr) values ('/Mobius/c1','x','1','1','1','0','0','x','x','false')");
        await exec(d, "insert into cnt_hide (ri, ct, cri, hn, hb) values ('/Mobius/c1','20261224T000000','/Mobius/c1/i','1','1')");
        assert.strictEqual((await all(d, 'select * from cnt_hide')).length, 1);
        await exec(d, "delete from lookup where ri = '/Mobius/c1'");
        assert.strictEqual((await all(d, 'select * from cnt_hide')).length, 0);
        await exec(d, ins('/Mobius/c1'));
        await exec(d, "insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, \"or\", disr) values ('/Mobius/c1','x','1','1','1','0','0','x','x','false')");
        assert.strictEqual((await all(d, "select * from cnt_hide where ri = '/Mobius/c1'")).length, 0);
    } finally { await close(d); }
});

test('마이그레이션 031 은 mysql 전용 · autoApply 이고 SQLite 이력 행은 없다', () => {
    const m = require('../migrations/031-cnt-hide.js');
    assert.strictEqual(m.id, '031-cnt-hide');
    assert.deepStrictEqual(m.backends, ['mysql']);
    assert.strictEqual(m.autoApply, true);
    assert.ok(!/031-cnt-hide/.test(SQLITE_SQL), 'SQLite 는 이력 행이 없다');
    assert.ok(/\('031-cnt-hide', '20261224T000000', NULL\)[,;]/.test(MYSQL_SQL));
});
