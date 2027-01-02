'use strict';
// 보존 스윕이 한도를 넘긴 컨테이너만 읽는가 — idx_cnt_over_limit (2026-12-19, migrations/027).
//
// 마스터는 10초마다 "cni > mni 이거나 cbs > mbs 인 컨테이너" 를 찾는다(select_over_limit). 컬럼끼리의 비교라 보통
// 인덱스로는 못 찾고 cnt 를 전수로 읽었다 — 배포 실측(2026-12-18) 한 번에 40,506행 · 36ms, 전체 DB 시간의 20.4%.
// 그 식 자체에 인덱스를 건다. **질의의 식이 인덱스의 식과 같아야 탄다** — 한쪽만 고치면 조용히 전수 조회로 돌아간다.
// 여기서는 SQLite 를 실제로 돌리고, MySQL 은 문장의 식과 스키마·마이그레이션의 식이 같은 글자인지 본다(실행은
// test/mysql/sweep-index).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(os.tmpdir(), 'mobius-sweep-index-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;

const DB = path.join(ROOT, 'mobius', 'db');
let db, sql, conn;

function load(backend) {
    ['', '/mysql.js', '/sqlite.js'].forEach((m) => { delete require.cache[require.resolve(DB + m)]; });
    delete require.cache[require.resolve(path.join(ROOT, 'mobius', 'sql_action'))];
    global.usedb = backend;
    db = require(DB);
    sql = require(path.join(ROOT, 'mobius', 'sql_action'));
}
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(new Error(JSON.stringify(r))) : res(r))));
const raw = (s, b) => p((cb) => db.run(db.raw(s, b || []), conn, cb));

test.before(async () => {
    load('sqlite');
    await new Promise((res, rej) => db.connect((c) => (c === '1' ? res() : rej(new Error('connect ' + c)))));
    conn = await new Promise((res, rej) => db.getConnection((c, h) => (c === '200' ? res(h) : rej(new Error('conn ' + c)))));
});
test.after(() => { try { fs.unlinkSync(FILE); } catch (e) { /* 열려 있으면 남는다 */ } });

// 컨테이너 하나 — lookup 과 cnt 를 같이 넣는다. 컬럼은 TEXT 라 수가 글자로 들어간다.
async function put(i, cni, mni, cbs, mbs) {
    const ri = '/Mobius/c' + i;
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values " +
        "('/Mobius', ?, 3, '20261219T000000', 0, ?, '20261219T000000', '20991231T000000', '', '', '', '', ?, '')", [ri, 'c' + i, '3-' + i]);
    await raw('insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, "or", disr) values ' +
        "(?, '', ?, ?, '0', ?, ?, '', '', '0')", [ri, String(mni), String(mbs), String(cni), String(cbs)]);
    return ri;
}

test('한도를 넘긴 컨테이너만 나온다 — 글자로 저장된 수도 수로 견준다', async () => {
    const over = [];
    for (let i = 0; i < 300; i++) { await put(i, i % 7, 10, i % 90, 100); }
    over.push(await put(900, 11, 10, 0, 100));       // 건수만 넘음
    over.push(await put(901, 1, 10, 101, 100));      // 바이트만 넘음
    over.push(await put(902, 100, 20, 1000, 999));   // 글자로 견주면 '100' < '20' 이라 놓친다
    await put(903, 10, 10, 100, 100);                // 꼭 맞으면 넘은 것이 아니다
    await put(904, 9, 10, 0, 100);                   // 글자로 견주면 '9' > '10' 이라 잡힌다

    const rows = await p((cb) => sql.select_over_limit(conn, 100, cb));
    assert.deepStrictEqual(rows.map((r) => r.ri).sort(), over.sort());
    assert.strictEqual(String(rows[0].ty), '3');
});

test('SQLite: 스윕 질의가 idx_cnt_over_limit 로 찾는다 — cnt 를 전수로 읽지 않는다', async () => {
    const adapter = require(DB + '/sqlite.js');
    const real = adapter.execute; let seen = null;
    adapter.execute = function (c, s, b, cb, o) { seen = { s: s, b: b }; return real.call(adapter, c, s, b, cb, o); };
    try { await p((cb) => sql.select_over_limit(conn, 100, cb)); } finally { adapter.execute = real; }

    const plan = (await raw('explain query plan ' + seen.s, seen.b)).map((r) => r.detail);
    const cnt = plan.find((d) => /\bcnt\b/.test(d));
    assert.match(String(cnt), /SEARCH cnt USING (COVERING )?INDEX idx_cnt_over_limit/, plan.join(' | '));
});

test('카운터가 바뀌면 인덱스도 따라간다 — 트리거가 올린 뒤에 잡히고, 한도를 높이면 빠진다', async () => {
    const ri = await put(950, 10, 10, 10, 100);
    const has = async () => (await p((cb) => sql.select_over_limit(conn, 1000, cb))).some((r) => r.ri === ri);
    assert.strictEqual(await has(), false);
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values " +
        "(?, ?, 4, '20261219T000001', 0, 'x', '20261219T000001', '20991231T000000', '', '', '', '', '4-950', '', 1)", [ri, ri + '/x']);
    // cin 행이 들어갈 때 센다(029 의 cin_counter_ins) — lookup 행만으로는 세지 않는다
    await raw("insert into cin (ri, pi, cr, cnf, cs, \"or\", con) values (?, ?, '', '', '1', '', 'v')", [ri + '/x', ri]);
    assert.strictEqual(await has(), true, 'cin 트리거(029)가 cni 를 11 로 올렸는데 스윕이 못 찾는다');
    await raw('update cnt set mni = ? where ri = ?', ['11', ri]);
    assert.strictEqual(await has(), false);
});

// ── MySQL — 식이 한 글자라도 다르면 서버가 그 인덱스를 쓰지 않는다 ───────────────────────────
test('MySQL: 질의의 식 · 마이그레이션의 식 · mobiusdb.sql 의 식이 같다', async () => {
    const mig = require(path.join(ROOT, 'migrations', '027-cnt-over-limit-index.js'));
    const norm = (s) => s.replace(/[`()\s]/g, '').replace(/cnt\./g, '').toLowerCase();

    const schema = fs.readFileSync(path.join(DB, 'mobiusdb.sql'), 'utf8');
    const line = schema.split('\n').find((l) => l.indexOf('KEY `idx_cnt_over_limit`') >= 0);
    assert.ok(line, 'mobiusdb.sql 에 idx_cnt_over_limit 이 없다');
    const inSchema = norm(line.replace(/^\s*KEY `idx_cnt_over_limit`/, '').replace(/,\s*$/, ''));

    const sent = [];
    const ctx = { backend: 'mysql', conn: {}, db: { raw: (s) => s, run: (s, c, cb) => { sent.push(String(s)); cb(null, /information_schema/.test(s) ? [{ n: 0 }] : {}); } } };
    await new Promise((res, rej) => mig.up(ctx, (e, r) => (e ? rej(new Error(String(r))) : res())));
    const ddl = sent.find((s) => /idx_cnt_over_limit/.test(s) && /alter table/i.test(s));
    assert.ok(ddl, 'up() 이 인덱스를 만들지 않는다: ' + sent.join(' | '));
    assert.match(ddl, /ALGORITHM=INPLACE, LOCK=SHARED/, '표를 다시 쓰거나 읽기까지 막는 방식으로 만든다');
    const inMig = norm(/idx_cnt_over_limit\s*([\s\S]*?),\s*ALGORITHM/.exec(ddl)[1]);

    load('mysql');
    const adapter = require(DB + '/mysql.js');
    let q = null;
    adapter.execute = function (c, s, b, cb) { q = s; cb(null, []); };
    adapter.connect = function (cb) { cb('1'); };
    db.connect(function () {});
    await p((cb) => sql.select_over_limit({}, 100, cb));
    const inQuery = norm(/where([\s\S]*?)=\s*1\s+(?:and|limit)/i.exec(q)[1]);

    assert.strictEqual(inMig, inSchema);
    assert.strictEqual(inQuery, inSchema);
});

test('027 은 손으로 적용한다 — 인덱스를 만드는 것은 기동 경로에 두지 않는다', () => {
    const mig = require(path.join(ROOT, 'migrations', '027-cnt-over-limit-index.js'));
    assert.strictEqual(mig.id, '027-cnt-over-limit-index');
    assert.notStrictEqual(mig.autoApply, true);
    assert.deepStrictEqual(mig.backends, ['mysql']);   // SQLite 는 스키마 파일의 CREATE INDEX IF NOT EXISTS 가 기동 때 만든다
});
