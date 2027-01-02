'use strict';
// SQLite 의 새 설치 = 첫 기동. 스키마 파일(mobiusdb_sqlite.sql)이 기동마다 다시 실행되므로(IF NOT
// EXISTS) 이력 행은 "그 마이그레이션이 이미 된 상태" 일 때만 들어가야 한다 — 옛 DB 에서 거짓 이력을
// 적으면 015 가 안 됐는데 됐다고 믿고(`select *` 에 subl 이 샌다) 017 의 중복이 영영 남는다.
//
// 여기서는 진짜 파일로 본다. 새 DB → 남은 것 0. subl 이 남은 옛 DB → 015 는 남음. 중복 sri → 017 은 남음.
// 스텁이 아니라 어댑터가 정말 여는 것으로 — 스키마 파일의 문장이 실제로 돌아야 증명이 된다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const migrate = require('../tools/migrate.js');

const DB = path.join(__dirname, '..', 'mobius', 'db');
const FILE = path.join(os.tmpdir(), 'mobius-fresh-ledger-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.usedb = 'sqlite';

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

// 어댑터로 연다(= 기동. 스키마 파일이 실행된다). 이력을 읽고 닫는다.
function boot() {
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((rsc) => {
            if (rsc !== '1') { console.log = quiet; return reject(new Error('connect ' + rsc)); }
            db.getConnection((code, conn) => {
                if (code !== '200') { console.log = quiet; return reject(new Error('getConnection ' + code)); }
                const ctx = { db, conn, backend: 'sqlite' };
                migrate.ensureTable(ctx, (e1) => {
                    if (e1) { console.log = quiet; return reject(e1); }
                    migrate.appliedIds(ctx, (e2, ids) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => {
                            console.log = quiet;
                            if (e2) { return reject(e2); }
                            resolve({ applied: ids, pending: migrate.pending(migrate.loadMigrations(), ids, 'sqlite').map((m) => m.id) });
                        });
                    });
                });
            });
        });
    });
}

// 어댑터를 거치지 않고 파일을 직접 만진다 — 옛 DB 를 흉내 낸다
function direct(fn) {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        d.serialize(() => { fn(d); d.close((e) => (e ? reject(e) : resolve())); });
    });
}

const sqliteIds = () => migrate.loadMigrations().filter((m) => m.backends && m.backends.indexOf('sqlite') !== -1).map((m) => m.id).sort();

test.before(wipe);
test.after(wipe);

test('새 SQLite DB 는 첫 기동만으로 남은 마이그레이션이 0 이다', async () => {
    wipe();
    const r = await boot();
    assert.deepStrictEqual(r.pending, [], '첫 기동 뒤에도 남은 것이 있다 — mobiusdb_sqlite.sql 이 이력을 안 적는다');
    assert.deepStrictEqual(r.applied.slice().sort(), sqliteIds());
    // 012 는 discovery 의 크기 필터(sza · szb)가 lookup.cs 를 보는 스위치다(global.lookup_has_cin_attrs). 두 백엔드가
    // 같은 질의를 내야 한다 — 없으면 SQLite 만 cin 을 조인하는 옛 경로로 간다.
    assert.ok(r.applied.indexOf('012-lookup-cin-attrs-filled') !== -1, '새 SQLite DB 에 012 이력이 없다 — 크기 필터가 MySQL 과 다른 질의로 간다');
});

test('두 번째 기동도 같다 — 이력이 중복되거나 지워지지 않는다', async () => {
    const r = await boot();
    assert.deepStrictEqual(r.pending, []);
    assert.deepStrictEqual(r.applied.slice().sort(), sqliteIds());
});

// 012 — "채울 수 있는 cin 이 다 채워졌다"(migrations/012 의 firstUnfilled 와 같은 조건)일 때만 이력이다.
// lookup.cs 를 쓰는 코드(insert_lookup)와 컬럼이 같은 커밋에 들어와 지금 코드로 만든 DB 는 늘 참이지만,
// 다른 길로 넣은 행이 비어 있으면 스위치를 켜지 않는다 — 켜면 그 cin 이 크기 필터 결과에서 조용히 빠진다.
test('lookup.cs 가 빈 cin 이 있는 옛 DB 에서는 012 를 적지 않는다 — cin 없는 lookup 행(고아)은 막지 않는다', async () => {
    wipe();
    await boot();
    await direct((d) => {
        d.run("DELETE FROM schema_migrations WHERE id = '012-lookup-cin-attrs-filled'");
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES ('/M', '/M/c', 3, '1', 0, 'c', '1', '1', 'c1')");
        // 고아 — cin 행이 없어 채울 원본이 없다. 막으면 스위치가 영영 안 켜진다
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri, cs) VALUES ('/M/c', '/M/c/o', 4, '1', 0, 'o', '1', '1', 'o1', NULL)");
    });
    let r = await boot();
    assert.deepStrictEqual(r.pending, [], '고아가 012 를 막았다 — firstUnfilled 와 조건이 다르다');

    await direct((d) => {
        d.run("DELETE FROM schema_migrations WHERE id = '012-lookup-cin-attrs-filled'");
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri, cs) VALUES ('/M/c', '/M/c/i', 4, '1', 0, 'i', '1', '1', 'i1', NULL)");
        d.run("INSERT INTO cin (ri, pi, cr, cnf, cs, \"or\", con) VALUES ('/M/c/i', '/M/c', 'C', '', '3', '', 'abc')");
    });
    r = await boot();
    assert.deepStrictEqual(r.pending, ['012-lookup-cin-attrs-filled'], 'cs 가 빈 cin 이 있는데 이력이 섰다 — 그 cin 이 sza·szb 결과에서 빠진다');

    // 012 의 up 을 SQLite 에서 돌린다 — 빈 것이 있으면 거절하고, 채우면 통과한다. 러너(migrate.apply)를 쓰지 않는 것은
    // 어댑터가 연결할 때 스키마 파일이 먼저 돌아, 채운 뒤에는 이력이 이미 서 있기 때문이다(러너는 남은 것만 돌린다).
    const upOnce = () => {
        delete require.cache[require.resolve(DB)];
        delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
        const db = require(DB);
        const adapter = require(path.join(DB, 'sqlite.js'));
        return new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    const m = migrate.loadMigrations().filter((x) => x.id === '012-lookup-cin-attrs-filled')[0];
                    m.up({ db, conn, backend: 'sqlite' }, (e) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => resolve(e || null));
                    });
                });
            });
        });
    };
    const quiet = [console.log, console.error];
    console.log = () => {}; console.error = () => {};
    let refused, ok;
    try {
        refused = await upOnce();
        await direct((d) => d.run("UPDATE lookup SET cs = 3, cnf = '' WHERE ri = '/M/c/i'"));
        ok = await upOnce();
    } finally { console.log = quiet[0]; console.error = quiet[1]; }
    assert.ok(refused, '빈 cin 이 있는데 012 가 통과했다');
    assert.strictEqual(ok, null, '다 채운 뒤에도 012 가 거절한다');
    r = await boot();
    assert.deepStrictEqual(r.pending, []);
});

test('subl 컬럼이 남은 옛 DB 에서는 015 를 적지 않는다 — 컬럼이 진짜로 없을 때만 이력이다', async () => {
    wipe();
    // 옛 모양의 lookup 을 먼저 만든다 — 스키마 파일의 CREATE TABLE IF NOT EXISTS 가 건너뛴다
    await direct((d) => d.run('CREATE TABLE lookup (pi TEXT NOT NULL, ri TEXT PRIMARY KEY, ty INTEGER NOT NULL, ct TEXT NOT NULL, ' +
        'st INTEGER NOT NULL, rn TEXT NOT NULL, lt TEXT NOT NULL, et TEXT NOT NULL, acpi TEXT, lbl TEXT, at TEXT, aa TEXT, ' +
        'sri TEXT, spi TEXT, subl TEXT, cs INTEGER, cnf TEXT)'));
    const r = await boot();
    // 옛 lookup 에는 daci(024)도 없다 — 024 도 적지 않는다(autoApply 라 실제 기동은 db_bootstrap 이 더한다)
    assert.deepStrictEqual(r.pending, ['015-drop-lookup-subl', '024-release3-attrs']);
});

test('con_type 이 없는 옛 cin 에서는 020 을 적지 않고, 020 을 적용하면 컬럼과 이력이 선다', async () => {
    wipe();
    // 020 전의 cin — 스키마 파일의 CREATE TABLE IF NOT EXISTS 가 건너뛰어 컬럼이 안 생긴다
    await direct((d) => d.run('CREATE TABLE cin (ri TEXT PRIMARY KEY, pi TEXT NOT NULL, cr TEXT NOT NULL, ' +
        'cnf TEXT NOT NULL, cs TEXT NOT NULL, "or" TEXT NOT NULL, con TEXT NOT NULL)'));
    const r = await boot();
    // 020 전의 cin 에는 conr(024)도 없다 — 024 도 남는다. 여기서는 020 만 적용한다
    assert.deepStrictEqual(r.pending, ['020-cin-con-type', '024-release3-attrs'],
        '컬럼이 없는데 이력이 섰다 — 코어가 없는 컬럼에 쓰려 해 cin 쓰기가 전부 실패한다');

    // 마이그레이션 러너로 실제로 적용한다 (node tools/migrate.js --apply sqlite 와 같은 길)
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    try {
        await new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    const ctx = { db, conn, backend: 'sqlite' };
                    const m = migrate.loadMigrations().filter((x) => x.id === '020-cin-con-type');
                    migrate.apply(ctx, m, (e) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => (e ? reject(e) : resolve()));
                    });
                });
            });
        });
    }
    finally { console.log = quiet; }
    const after = await boot();
    assert.deepStrictEqual(after.pending, ['024-release3-attrs']);
    const cols = await new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        // 닫힌 뒤에 넘긴다 — Windows 는 열린 파일을 못 지워 다음 시험의 wipe() 가 조용히 실패한다
        d.all("select name from pragma_table_info('cin')", (e, rows) => { d.close(() => (e ? reject(e) : resolve(rows.map((x) => x.name)))); });
    });
    assert.ok(cols.indexOf('con_type') !== -1, 'cin.con_type 이 없다: ' + cols.join(','));
});

test('dbl 컬럼이 남은 옛 mgo 에서는 022 를 적지 않고, 022 를 적용하면 dlb 로 바뀌고 값은 그대로다', async () => {
    wipe();
    // 022 전의 mgo — 스키마 파일의 CREATE TABLE IF NOT EXISTS 가 건너뛰어 이름이 안 바뀐다
    await direct((d) => {
        d.run('CREATE TABLE mgo (ri TEXT PRIMARY KEY, mgd TEXT, objs TEXT, obps TEXT, dc TEXT, vr TEXT, fwnnam TEXT, url TEXT, ' +
              'ud TEXT, uds TEXT, btl TEXT, bts TEXT, dbl TEXT, man TEXT, mod TEXT, dty TEXT, fwv TEXT, swv TEXT, hwv TEXT, ' +
              'can TEXT, att TEXT, cas TEXT, cus TEXT, ena TEXT, dis TEXT, rbo TEXT, far TEXT, cr TEXT)');
        d.run("INSERT INTO mgo (ri, mgd, dbl) VALUES ('/M/d1', '1007', 'label-1')");
    });
    const r = await boot();
    assert.deepStrictEqual(r.pending, ['022-mgo-rename-dbl-dlb'],
        '컬럼이 dbl 인데 이력이 섰다 — 생성·갱신 SQL 이 없는 컬럼 dlb 에 쓰려 한다');

    // 기동의 자동 적용(db_bootstrap)과 같은 길 — migrate.apply
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    try {
        await new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    const ctx = { db, conn, backend: 'sqlite' };
                    const m = migrate.loadMigrations().filter((x) => x.id === '022-mgo-rename-dbl-dlb');
                    migrate.apply(ctx, m, (e) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => (e ? reject(e) : resolve()));
                    });
                });
            });
        });
    }
    finally { console.log = quiet; }
    const after = await boot();
    assert.deepStrictEqual(after.pending, []);
    const got = await new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        d.all("select name from pragma_table_info('mgo')", (e, cols) => {
            if (e) { return d.close(() => reject(e)); }
            d.all("select dlb from mgo where ri = '/M/d1'", (e2, rows) => {
                d.close(() => (e2 ? reject(e2) : resolve({ cols: cols.map((x) => x.name), rows })));
            });
        });
    });
    assert.ok(got.cols.indexOf('dlb') !== -1 && got.cols.indexOf('dbl') === -1, 'mgo 컬럼: ' + got.cols.join(','));
    assert.deepStrictEqual(got.rows.map((x) => x.dlb), ['label-1'], '이름을 바꾸면서 값을 잃었다');
});

test('Release 3 컬럼이 없는 옛 ae 에서는 024 를 적지 않고, 024 를 적용하면 컬럼과 이력이 서고 행은 그대로다', async () => {
    wipe();
    // 024 전의 ae — 스키마 파일의 CREATE TABLE IF NOT EXISTS 가 건너뛰어 esi 등이 안 생긴다
    await direct((d) => {
        d.run('CREATE TABLE ae (ri TEXT PRIMARY KEY, apn TEXT NOT NULL, api TEXT NOT NULL, aei TEXT NOT NULL, poa TEXT NOT NULL, ' +
              '"or" TEXT NOT NULL, rr TEXT NOT NULL, nl TEXT NOT NULL, csz TEXT DEFAULT NULL, srv TEXT DEFAULT NULL)');
        d.run('INSERT INTO ae (ri, apn, api, aei, poa, "or", rr, nl) VALUES ' + "('/M/a', 'x', 'Nx', 'Sold', '[]', '', 'true', '')");
    });
    const r = await boot();
    assert.deepStrictEqual(r.pending, ['024-release3-attrs'],
        '컬럼이 없는데 이력이 섰다 — 스위치가 켜져 새 속성을 받고 없는 컬럼에 쓰려 한다');

    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    try {
        await new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    const ctx = { db, conn, backend: 'sqlite' };
                    const m = migrate.loadMigrations().filter((x) => x.id === '024-release3-attrs');
                    migrate.apply(ctx, m, (e) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => (e ? reject(e) : resolve()));
                    });
                });
            });
        });
    }
    finally { console.log = quiet; }
    const after = await boot();
    assert.deepStrictEqual(after.pending, []);
    const got = await new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        d.all("select name from pragma_table_info('ae')", (e, cols) => {
            if (e) { return d.close(() => reject(e)); }
            d.all("select aei, esi, scp from ae where ri = '/M/a'", (e2, rows) => {
                d.close(() => (e2 ? reject(e2) : resolve({ cols: cols.map((x) => x.name), rows })));
            });
        });
    });
    ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'].forEach((c) => assert.ok(got.cols.indexOf(c) !== -1, 'ae.' + c + ' 가 없다'));
    assert.deepStrictEqual(got.rows, [{ aei: 'Sold', esi: null, scp: null }], '옛 행이 바뀌었다');
});

// 025 — nct 2 로 저장된 구독이 있으면 이력을 적지 않는다. 기동(db_bootstrap)이 자동 적용해 2 만 1 로 바꾼다.
// 1·3·NULL 은 그대로 두고, 한 번 적용한 뒤에 새로 2 로 만든 구독은 다시 바꾸지 않는다(이력이 있다).
test('nct 2 구독이 있는 옛 DB 에서는 025 를 적지 않고, 025 를 적용하면 2 만 1 이 된다', async () => {
    wipe();
    await boot();
    await direct((d) => {
        d.run("DELETE FROM schema_migrations WHERE id = '025-sub-nct-all-attributes'");
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES ('/M', '/M/c', 3, '1', 0, 'c', '1', '1', 'c1')");
        ['s1:2', 's2:1', 's3:3', 's4:'].forEach((x) => {
            const [rn, nct] = x.split(':');
            d.run('INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES ' +
                  "('/M/c', '/M/c/" + rn + "', 23, '1', 0, '" + rn + "', '1', '1', 'x" + rn + "')");
            d.run('INSERT INTO sub (ri, pi, nu, nct, cr) VALUES ' +
                  "('/M/c/" + rn + "', '/M/c', '[]', " + (nct ? "'" + nct + "'" : 'NULL') + ", 'C')");
        });
    });
    const r = await boot();
    assert.deepStrictEqual(r.pending, ['025-sub-nct-all-attributes'], 'nct 2 행이 있는데 이력이 섰다 — 기존 구독의 갱신 알림이 줄어든다');

    const mig = require(path.join(__dirname, '..', 'migrations', '025-sub-nct-all-attributes.js'));
    assert.strictEqual(mig.autoApply, true, '코드와 같은 기동에 적용되어야 한다');
    assert.deepStrictEqual(mig.backends, ['mysql', 'sqlite']);

    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    let seen;
    try {
        seen = await new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    const ctx = { db, conn, backend: 'sqlite' };
                    mig.inspect(ctx, (e0, before) => {
                        if (e0) { return reject(e0); }
                        const m = migrate.loadMigrations().filter((x) => x.id === '025-sub-nct-all-attributes');
                        migrate.apply(ctx, m, (e) => {
                            if (e) { return reject(e); }
                            mig.up(ctx, (e2, again) => {
                                mig.inspect(ctx, (e3, after) => {
                                    try { db.release(conn); } catch (x) { /* */ }
                                    adapter.end(() => (e2 || e3 ? reject(e2 || e3) : resolve({ before, again, after })));
                                });
                            });
                        });
                    });
                });
            });
        });
    }
    finally { console.log = quiet; }
    assert.match(String(seen.before), /1행/, 'inspect 가 바꿀 행 수를 말하지 않는다: ' + seen.before);
    assert.strictEqual(seen.again.affectedRows, 0, '두 번째는 바꿀 것이 없다');
    assert.match(String(seen.after), /없다/);

    const after = await boot();
    assert.deepStrictEqual(after.pending, []);
    const rows = await new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        d.all('select ri, nct from sub order by ri', (e, rs) => { d.close(() => (e ? reject(e) : resolve(rs))); });
    });
    assert.deepStrictEqual(rows.map((x) => x.ri + '=' + x.nct),
        ['/M/c/s1=1', '/M/c/s2=1', '/M/c/s3=3', '/M/c/s4=null']);
});

test('중복 sri 가 있는 옛 DB 에서는 017 을 적지 않는다 — 017 의 groups() 와 같은 조건', async () => {
    wipe();
    await boot();   // 새 모양으로 깐다(017 이 기록된다)
    await direct((d) => {
        d.run("DELETE FROM schema_migrations WHERE id = '017-dedupe-lookup-sri'");   // 옛 DB 는 017 을 모른다
        d.run('DROP INDEX idx_lookup_sri_unique');   // 옛 DB 에는 UNIQUE 가 없다 — 있으면 중복을 못 넣는다
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES " +
              "('/M', '/M/a', 3, '1', 0, 'a', '1', '1', 'dup'), ('/M', '/M/b', 3, '1', 0, 'b', '1', '1', 'dup')");
    });
    const r = await boot();
    assert.deepStrictEqual(r.pending, ['017-dedupe-lookup-sri']);
});

// 유일성 — MySQL 의 aei_UNIQUE · idx_lookup_sri_unique 와 같은 두 제약. 스키마 맨 끝에 있다.
function indexes() {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        // 닫힌 뒤에 넘긴다 — Windows 는 열린 파일을 못 지워 다음 시험의 wipe() 가 조용히 실패한다
        d.all("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL", (e, rows) => {
            d.close(() => {
                if (e) { return reject(e); }
                const m = {}; rows.forEach((r) => { m[r.name] = r; }); resolve(m);
            });
        });
    });
}

function insertError(sql) {
    return new Promise((resolve) => {
        const d = new sqlite3.Database(FILE);
        d.run(sql, (e) => { d.close(() => resolve(e || null)); });
    });
}

test('새 DB 는 ae.aei 와 lookup.sri 가 UNIQUE 이고 비유일 sri 인덱스는 없다', async () => {
    wipe();
    await boot();
    const ix = await indexes();
    assert.match(ix.idx_ae_aei_unique && ix.idx_ae_aei_unique.sql, /CREATE UNIQUE INDEX .*ae \(aei\)/);
    assert.match(ix.idx_lookup_sri_unique && ix.idx_lookup_sri_unique.sql, /CREATE UNIQUE INDEX .*lookup \(sri\)/);
    assert.strictEqual(ix.idx_lookup_sri, undefined, '비유일 idx_lookup_sri 가 남았다');
});

test('같은 aei 두 번째 삽입은 AE-ID 중복(403-7)으로 갈리는 에러가 된다 (MySQL 과 같다)', async () => {
    wipe();
    await boot();
    await direct((d) => d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES " +
        "('/M', '/M/a1', 2, '1', 0, 'a1', '1', '1', 'Sx1'), ('/M', '/M/a2', 2, '1', 0, 'a2', '1', '1', 'Sx2')"));
    await direct((d) => d.run('INSERT INTO ae (ri, apn, api, aei, poa, "or", rr, nl) VALUES ' + "('/M/a1', 'x', 'Nx', 'Sdup', '[]', '', 'true', '')"));
    const raw = await insertError('INSERT INTO ae (ri, apn, api, aei, poa, "or", rr, nl) VALUES ' + "('/M/a2', 'x', 'Nx', 'Sdup', '[]', '', 'true', '')");
    assert.ok(raw, '중복 aei 가 들어갔다');
    const err = require(path.join(DB, 'sqlite.js')).normalizeError(raw);
    const errors = require(path.join(DB, 'errors.js'));
    assert.strictEqual(errors.isDuplicateKey(err), true);
    assert.strictEqual(errors.isAeiDuplicate(err), true, 'aei 중복으로 판정되지 않는다 — 409-5 가 된다');
});

test('같은 sri 두 번째 삽입은 중복 키다', async () => {
    wipe();
    await boot();
    await direct((d) => d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES ('/M', '/M/a', 3, '1', 0, 'a', '1', '1', 'same')"));
    const raw = await insertError("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES ('/M', '/M/b', 3, '1', 0, 'b', '1', '1', 'same')");
    assert.ok(raw, '중복 sri 가 들어갔다');
    const errors = require(path.join(DB, 'errors.js'));
    assert.strictEqual(errors.isDuplicateKey(require(path.join(DB, 'sqlite.js')).normalizeError(raw)), true);
});

test('중복이 있는 옛 DB 도 기동한다 — 유일성 절만 실패하고 표·이력은 다 선다', async () => {
    wipe();
    await boot();
    await direct((d) => {
        d.run('DROP INDEX idx_lookup_sri_unique');
        d.run('DROP INDEX idx_ae_aei_unique');
        d.run('CREATE INDEX idx_lookup_sri ON lookup (sri)');   // 옛 비유일 인덱스
        d.run('DELETE FROM schema_migrations');   // 이력이 없는 옛 DB — 기동이 이력 절까지 가야 채워진다
        d.run("INSERT INTO lookup (pi, ri, ty, ct, st, rn, lt, et, sri) VALUES " +
              "('/M', '/M/a', 2, '1', 0, 'a', '1', '1', 's1'), ('/M', '/M/b', 2, '1', 0, 'b', '1', '1', 's2')");
        d.run('INSERT INTO ae (ri, apn, api, aei, poa, "or", rr, nl) VALUES ' + "('/M/a', 'x', 'Nx', 'Sdup', '[]', '', 'true', ''), ('/M/b', 'x', 'Nx', 'Sdup', '[]', '', 'true', '')");
    });
    const errs = [];
    const orig = console.error; console.error = (m) => errs.push(String(m));
    let r;
    try { r = await boot(); } finally { console.error = orig; }
    assert.deepStrictEqual(r.pending, [], '이력이 빠졌다 — 유일성 절이 파일 끝에 있지 않다');
    assert.ok(errs.some((m) => /UNIQUE constraint failed: ae\.aei/.test(m)), '실패 원인이 안 찍혔다');
    assert.ok(errs.some((m) => /중복 행이 있어 UNIQUE 인덱스를 못 만들었다/.test(m)), '할 일 안내가 안 찍혔다');
    const ix = await indexes();
    assert.ok(ix.idx_lookup_sri, '유일성을 못 건 DB 에서 비유일 sri 인덱스가 지워졌다 — 조회가 풀스캔이 된다');
});

// LIKE 대소문자 — MySQL 은 lbl 등이 utf8_bin 이라 LIKE 가 대소문자를 구분한다. 어댑터가 커넥션마다
// PRAGMA case_sensitive_like 를 건다. 문장만 보지 않고 어댑터가 연 커넥션으로 실제로 묻는다.
test('어댑터가 연 커넥션의 LIKE 는 대소문자를 구분한다 (MySQL utf8_bin 과 같다)', async () => {
    wipe();
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = console.log; console.log = () => {};
    try {
        const row = await new Promise((resolve, reject) => {
            db.connect((rsc) => {
                if (rsc !== '1') { return reject(new Error('connect ' + rsc)); }
                db.getConnection((code, conn) => {
                    if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                    db.run(db.raw("select 'TAG1' like 'tag1' as ci, 'tag1' like 'tag1' as same"), conn, (err, rows) => {
                        try { db.release(conn); } catch (x) { /* */ }
                        adapter.end(() => (err ? reject(rows || err) : resolve(rows[0])));
                    });
                });
            });
        });
        assert.strictEqual(row.same, 1);
        assert.strictEqual(row.ci, 0, 'TAG1 이 tag1 에 걸렸다 — ?lbl= 결과가 MySQL 과 갈린다');
    } finally { console.log = quiet; }
});

// 032 — 옛 DB 의 cin 표에는 외래키 cin_pi 가 남아 있다. 떼는 것은 마이그레이션이라 그 전에는 이력을 적지 않는다.
test('cin 표에 cin_pi 가 남은 옛 DB 에서는 032 를 적지 않는다 — 기동의 자동 적용이 맡는다', async () => {
    wipe();
    await boot();
    await direct((d) => {
        d.run("DELETE FROM schema_migrations WHERE id = '032-trash'");
        d.run('DROP TABLE cin');
        d.run('CREATE TABLE cin (ri TEXT PRIMARY KEY, pi TEXT NOT NULL, cr TEXT NOT NULL, cnf TEXT NOT NULL, cs TEXT NOT NULL, "or" TEXT NOT NULL, con TEXT NOT NULL, con_type TEXT, conr TEXT, ' +
            'CONSTRAINT cin_ri FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE, CONSTRAINT cin_pi FOREIGN KEY (pi) REFERENCES cnt(ri) ON DELETE CASCADE)');
    });
    const r = await boot();
    assert.deepStrictEqual(r.pending, ['032-trash']);
});
