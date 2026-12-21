'use strict';
// 카운터 트리거를 두 백엔드에서 같게 한다 (마이그레이션 029, 2026-12-21).
//
//   cin_counter_ins  AFTER INSERT ON cin — 부모 lookup 의 st 와 부모 cnt 의 cni · cbs 를 올린다.
//                    MySQL 은 **lookup 행을 먼저 잠근다**(STRAIGHT_JOIN). 028 의 문장은 cnt 를 먼저 잠가, lookup 을 먼저 잠그는
//                    컨테이너 삭제와 교착했다(로컬 실측: 컨테이너 40개 × 생성 8연결에서 280건 → 0건).
//   cin_counter_del  BEFORE DELETE ON lookup — 지우는 cin 행이 **있을 때만** 뺀다. cin 없이 lookup 만 들어간 행은 넣을 때
//                    세지 않았으므로 지울 때도 빼지 않는다. 그래서 트랜잭션이 없는 SQLite 도 cin 삽입 트리거를 쓸 수 있다.
//
// 실제 MySQL 동작(잠금 순서 · 교착 · 옛 028 에서 올리기)은 test/mysql/counter-triggers-unify.test.js 가 본다.
// 여기서는 모양, 가짜 ctx 로 MySQL up 의 순서와 되돌리기, 실물 SQLite 로 새 DB · 옛 DB · 셈을 본다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');

const ROOT = path.join(__dirname, '..');
const DB = path.join(ROOT, 'mobius', 'db');
const MIG = (f) => path.join(ROOT, 'migrations', f);
const MIG29 = MIG('029-counter-triggers-unify.js');
const MIG28 = MIG('028-cin-counter-trigger.js');
const MIG26 = MIG('026-cnt-counter-triggers.js');

const FILE = path.join(os.tmpdir(), 'mobius-trig029-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.usedb = 'sqlite';

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const strip = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
// 주석 줄을 빼고 세미콜론으로 나눈 CREATE TRIGGER 문장들 — mysql 클라이언트가 나누는 방식이다
const mysqlSchemaTriggers = () => strip(path.join(DB, 'mobiusdb.sql')).split(';').map((s) => s.trim())
    .filter((s) => /^CREATE TRIGGER/i.test(s)).map(norm);
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

// ── 모양 ────────────────────────────────────────────────────────────────────────

test('029 는 두 백엔드에 걸고 기동이 적용한다', () => {
    const mig = require(MIG29);
    assert.strictEqual(mig.id, '029-counter-triggers-unify');
    assert.deepStrictEqual(mig.backends, ['mysql', 'sqlite']);
    assert.strictEqual(mig.autoApply, true, '기동이 적용해야 한다 — 트리거를 바꾸는 순간에 쓰는 주체가 없어야 한다');
});

test('MySQL 삽입 트리거는 한 문장으로 lookup 행을 먼저 잠근다 — STRAIGHT_JOIN, WHERE lookup.ri', () => {
    const t = norm(require(MIG29).statements('mysql')[0]);
    assert.match(t, /^CREATE TRIGGER `cin_counter_ins` AFTER INSERT ON `cin` FOR EACH ROW UPDATE `lookup` STRAIGHT_JOIN `cnt` ON `cnt`\.`ri` = `lookup`\.`ri` SET /);
    assert.doesNotMatch(t, /\bBEGIN\b/, 'BEGIN ... END 면 mysql 클라이언트로 넣을 때 DELIMITER 가 필요하다');
    assert.match(t, /`lookup`\.`st` = `lookup`\.`st` \+ 1/);
    assert.match(t, /`cnt`\.`cni` = `cnt`\.`cni` \+ 1/);
    assert.match(t, /`cnt`\.`cbs` = `cnt`\.`cbs` \+ NEW\.`cs`/);
    assert.match(t, /WHERE `lookup`\.`ri` = NEW\.`pi`$/);
});

test('MySQL 삭제 트리거는 BEFORE 이고 지우는 cin 행이 있을 때만 뺀다 — 한 문장, 0 밑으로 안 간다', () => {
    const t = norm(require(MIG29).statements('mysql')[1]);
    assert.match(t, /^CREATE TRIGGER `cin_counter_del` BEFORE DELETE ON `lookup` FOR EACH ROW UPDATE `cnt` SET /);
    assert.doesNotMatch(t, /\bBEGIN\b/);
    assert.match(t, /CASE WHEN `cni` > 0 THEN `cni` - 1 ELSE 0 END/);
    assert.match(t, /WHERE `ri` = OLD\.`pi` AND OLD\.`ty` = 4 AND EXISTS \(SELECT 1 FROM `cin` WHERE `cin`\.`ri` = OLD\.`ri`\)$/);
});

test('SQLite 도 삽입은 cin 에, 삭제는 BEFORE 로 cin 행이 있을 때만 — 수로 셈하려고 CAST 한다', () => {
    const [ins, del] = require(MIG29).statements('sqlite').map(norm);
    assert.match(ins, /^CREATE TRIGGER IF NOT EXISTS cin_counter_ins AFTER INSERT ON cin FOR EACH ROW BEGIN /);
    assert.match(ins, /UPDATE lookup SET st = st \+ 1 WHERE ri = NEW\.pi AND EXISTS \(SELECT 1 FROM cnt WHERE cnt\.ri = NEW\.pi\);/);
    assert.match(ins, /cbs = CAST\(cbs AS INTEGER\) \+ CAST\(NEW\.cs AS INTEGER\)/);
    assert.match(del, /^CREATE TRIGGER IF NOT EXISTS cin_counter_del BEFORE DELETE ON lookup FOR EACH ROW WHEN OLD\.ty = 4 BEGIN /);
    assert.match(del, /WHERE ri = OLD\.pi AND EXISTS \(SELECT 1 FROM cin WHERE cin\.ri = OLD\.ri\);/);
});

test('mobiusdb.sql 의 트리거는 029 의 둘이고 이력에 029 가 있다', () => {
    assert.deepStrictEqual(mysqlSchemaTriggers(), require(MIG29).statements('mysql').map(norm));
    assert.match(fs.readFileSync(path.join(DB, 'mobiusdb.sql'), 'utf8'), /\('029-counter-triggers-unify',/);
});

test('mobiusdb_sqlite.sql 은 029 의 둘을 만든 **뒤에** 026 의 둘을 지운다 — 026 의 트리거는 만들지 않는다', () => {
    const body = norm(strip(path.join(DB, 'mobiusdb_sqlite.sql')));
    const [ins, del] = require(MIG29).statements('sqlite').map(norm);
    const at = (s) => body.indexOf(s);
    assert.ok(at(ins) >= 0, '삽입 트리거가 없다');
    assert.ok(at(del) >= 0, '삭제 트리거가 없다');
    assert.ok(at('DROP TRIGGER IF EXISTS lookup_cin_counter_ins;') > at(ins), '옛 삽입 트리거를 새 것보다 먼저 지운다 — 그 사이 넣은 cin 을 세지 않는다');
    assert.ok(at('DROP TRIGGER IF EXISTS lookup_cin_counter_del;') > at(del));
    require(MIG26).statements('sqlite').forEach((s) => assert.ok(at(norm(s)) < 0, '026 의 트리거를 아직 만든다: ' + s.split('\n')[0]));
    assert.match(body, /'029-counter-triggers-unify'/);
});

// ── 029 up — MySQL (가짜 ctx) ───────────────────────────────────────────────────

const OLD_INS_BODY = (() => { const s = require(MIG28).statements('mysql')[0]; return s.slice(s.indexOf('FOR EACH ROW') + 12).trim(); })();
const OLD_DEL_BODY = (() => { const s = require(MIG26).statements('mysql')[1]; return s.slice(s.indexOf('FOR EACH ROW') + 12).trim(); })();

// have: 처음에 있는 트리거 { 이름: 본문 }. failOn: 이 글자가 든 문장을 실패시킨다.
function fakeCtx(have, failOn) {
    const sqls = [];
    const now = new Map(Object.entries(have));
    return {
        sqls, now,
        ctx: {
            backend: 'mysql', conn: {},
            db: {
                raw: (s) => s,
                run: (s, conn, cb) => {
                    s = String(s);
                    sqls.push(s);
                    if (failOn && s.indexOf(failOn) >= 0) { return cb(true, { message: 'fail: ' + failOn }); }
                    if (/information_schema\.triggers/i.test(s)) {
                        return cb(null, Array.from(now.entries()).map(([name, stmt]) => ({ name, stmt })));
                    }
                    let m = /^CREATE TRIGGER `?(\w+)`?[\s\S]*?FOR EACH ROW([\s\S]*)$/i.exec(s);
                    if (m) { now.set(m[1], m[2].trim()); }
                    m = /^DROP TRIGGER (?:IF EXISTS )?`?(\w+)`?/i.exec(s);
                    if (m) { now.delete(m[1]); }
                    cb(null, { affectedRows: 0 });
                }
            }
        }
    };
}
const up = (mod, ctx) => new Promise((res) => require(mod).up(ctx, (e, r) => res({ err: e, res: r })));
const inspect = (mod, ctx) => new Promise((res) => require(mod).inspect(ctx, (e, m) => res(m)));
const ddl = (sqls) => sqls.filter((s) => /^(CREATE|DROP) TRIGGER/i.test(s)).map((s) => s.split('\n')[0].replace(/ (AFTER|BEFORE).*$/, ''));
const names = (f) => Array.from(f.now.keys()).sort();
const AFTER_028 = () => ({ cin_counter_ins: OLD_INS_BODY, lookup_cin_counter_del: OLD_DEL_BODY });

test('029 up(MySQL): 028 뒤의 DB — 삭제 트리거를 새로 만들고 옛 것을 지운 뒤, 삽입 트리거를 다시 만든다. 잠금 대기는 10초', async () => {
    const f = fakeCtx(AFTER_028());
    assert.match(await inspect(MIG29, f.ctx), /cin_counter_del 를 만든다/);
    const r = await quietly(() => up(MIG29, f.ctx));
    assert.strictEqual(r.err, null);
    assert.ok(f.sqls.some((s) => /SET SESSION lock_wait_timeout = 10/.test(s)));
    assert.deepStrictEqual(ddl(f.sqls), [
        'CREATE TRIGGER `cin_counter_del`', 'DROP TRIGGER IF EXISTS lookup_cin_counter_del',
        'DROP TRIGGER IF EXISTS cin_counter_ins', 'CREATE TRIGGER `cin_counter_ins`']);
    assert.deepStrictEqual(names(f), ['cin_counter_del', 'cin_counter_ins']);
    assert.match(f.now.get('cin_counter_ins'), /STRAIGHT_JOIN/);
});

test('029 up(MySQL): 이미 바뀐 DB 는 건드리지 않는다', async () => {
    const s = require(MIG29).statements('mysql').map((x) => x.slice(x.indexOf('FOR EACH ROW') + 12).trim());
    const f = fakeCtx({ cin_counter_ins: s[0], cin_counter_del: s[1] });
    assert.match(await inspect(MIG29, f.ctx), /이미/);
    const r = await quietly(() => up(MIG29, f.ctx));
    assert.strictEqual(r.err, null);
    assert.deepStrictEqual(ddl(f.sqls), []);
});

test('029 up(MySQL): 삭제 트리거만 바뀐 DB(지난번 삽입 트리거에서 멈춤)는 삽입 트리거만 다시 만든다', async () => {
    const del = require(MIG29).statements('mysql')[1];
    const f = fakeCtx({ cin_counter_ins: OLD_INS_BODY, cin_counter_del: del.slice(del.indexOf('FOR EACH ROW') + 12).trim() });
    const r = await quietly(() => up(MIG29, f.ctx));
    assert.strictEqual(r.err, null);
    assert.deepStrictEqual(ddl(f.sqls), ['DROP TRIGGER IF EXISTS cin_counter_ins', 'CREATE TRIGGER `cin_counter_ins`']);
});

test('029 up(MySQL): 028 의 삽입 트리거나 026 의 삭제 트리거가 없으면 거절한다', async () => {
    for (const have of [{ lookup_cin_counter_del: OLD_DEL_BODY }, { cin_counter_ins: OLD_INS_BODY }]) {
        const f = fakeCtx(have);
        assert.match(await inspect(MIG29, f.ctx), /먼저 적용해야 한다/);
        const r = await quietly(() => up(MIG29, f.ctx));
        assert.ok(r.err, JSON.stringify(have));
        assert.deepStrictEqual(ddl(f.sqls), []);
    }
});

test('029 up(MySQL): 옛 삭제 트리거를 못 지우면 만든 새 것을 지우고 실패한다 — 둘이 함께 두 번 뺀다', async () => {
    const f = fakeCtx(AFTER_028(), 'DROP TRIGGER IF EXISTS lookup_cin_counter_del');
    const r = await quietly(() => up(MIG29, f.ctx));
    assert.ok(r.err);
    assert.deepStrictEqual(names(f), ['cin_counter_ins', 'lookup_cin_counter_del']);
    assert.ok(f.sqls.some((s) => /^DROP TRIGGER IF EXISTS cin_counter_del/.test(s)));
    assert.doesNotMatch(f.now.get('cin_counter_ins'), /STRAIGHT_JOIN/, '삽입 트리거까지 갔다');
});

test('029 up(MySQL): 새 삽입 트리거를 못 만들면 028 의 문장으로 되돌리고 실패한다 — 아무도 세지 않는 채로 두지 않는다', async () => {
    const f = fakeCtx(AFTER_028(), 'STRAIGHT_JOIN');
    const r = await quietly(() => up(MIG29, f.ctx));
    assert.ok(r.err);
    assert.deepStrictEqual(names(f), ['cin_counter_del', 'cin_counter_ins']);
    assert.strictEqual(norm(f.now.get('cin_counter_ins')), norm(OLD_INS_BODY));
});

test('026 · 028 은 029 가 바꾼 DB 에 옛 트리거를 다시 만들지 않는다 — 함께 있으면 두 번 센다', async () => {
    const s = require(MIG29).statements('mysql').map((x) => x.slice(x.indexOf('FOR EACH ROW') + 12).trim());
    for (const mod of [MIG26, MIG28]) {
        const f = fakeCtx({ cin_counter_ins: s[0], cin_counter_del: s[1] });
        assert.match(await inspect(mod, f.ctx), /이미/, mod);
        const r = await quietly(() => up(mod, f.ctx));
        assert.strictEqual(r.err, null, mod);
        assert.deepStrictEqual(ddl(f.sqls), [], mod);
    }
});

// ── 실물 SQLite ────────────────────────────────────────────────────────────────

const migrate = require('../tools/migrate.js');

// 어댑터로 연다(= 기동. 스키마 파일이 실행된다). fn(ctx) 을 돌리고 닫는다.
function boot(fn) {
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    const db = require(DB);
    const adapter = require(path.join(DB, 'sqlite.js'));
    const quiet = [console.log, console.error]; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((rsc) => {
            if (rsc !== '1') { [console.log, console.error] = quiet; return reject(new Error('connect ' + rsc)); }
            db.getConnection(async (code, conn) => {
                if (code !== '200') { [console.log, console.error] = quiet; return reject(new Error('getConnection ' + code)); }
                const ctx = { db, conn, backend: 'sqlite' };
                ctx.q = (s, a) => new Promise((res, rej) => db.run(db.raw(s, a || []), conn, (e, r) => (e ? rej(new Error(JSON.stringify(r))) : res(r))));
                let out, err;
                try { out = await fn(ctx); } catch (e) { err = e; }
                try { db.release(conn); } catch (x) { /* */ }
                adapter.end(() => { [console.log, console.error] = quiet; return err ? reject(err) : resolve(out); });
            });
        });
    });
}
const triggers = (ctx) => ctx.q("select name from sqlite_master where type = 'trigger' and name like '%counter%' order by name").then((r) => r.map((x) => x.name));
const applied = (ctx) => new Promise((res, rej) => migrate.appliedIds(ctx, (e, ids) => (e ? rej(e) : res(ids))));

// 어댑터를 거치지 않고 파일을 직접 만진다 — 옛 DB 를 흉내 낸다
function direct(fn) {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(FILE);
        d.serialize(() => { fn(d); d.close((e) => (e ? reject(e) : resolve())); });
    });
}
function to026(d) {
    d.run('DROP TRIGGER IF EXISTS cin_counter_ins');
    d.run('DROP TRIGGER IF EXISTS cin_counter_del');
    require(MIG26).statements('sqlite').forEach((s) => d.run(s));
    d.run("DELETE FROM schema_migrations WHERE id = '029-counter-triggers-unify'");
}

test.before(wipe);
test.after(wipe);

test('SQLite 새 DB: 트리거는 029 의 둘이고, 이력에 026 · 029 가 있으며 남은 것이 없다', async () => {
    wipe();
    await boot(async (ctx) => {
        assert.deepStrictEqual(await triggers(ctx), ['cin_counter_del', 'cin_counter_ins']);
        const ids = await applied(ctx);
        assert.ok(ids.indexOf('026-cnt-counter-triggers') >= 0, '이력에 026 이 없다 — 카운터 스위치가 꺼진다');
        assert.ok(ids.indexOf('029-counter-triggers-unify') >= 0, '이력에 029 가 없다');
        assert.deepStrictEqual(migrate.pending(migrate.loadMigrations(), ids, 'sqlite').map((m) => m.id), []);
    });
});

test('SQLite 스위치: 새 DB 는 cnt_counter_trigger · cin_insert_trigger 가 다 켜진다', async () => {
    const BOOT = path.join(ROOT, 'mobius', 'db_bootstrap.js');
    await boot(async () => {
        // boot() 가 연 파사드를 쓰게 — 앞서 읽어 둔 db_bootstrap 은 닫힌 파사드를 쥐고 있다
        delete require.cache[require.resolve(BOOT)];
        const boot_mod = require(BOOT);
        global.cnt_counter_trigger = undefined; global.cin_insert_trigger = undefined;
        await quietly(() => new Promise((r) => boot_mod.readDataSwitches(r)));
        assert.strictEqual(global.cnt_counter_trigger, true);
        assert.strictEqual(global.cin_insert_trigger, true, '029 로 SQLite 도 cin 삽입 트리거가 센다 — 앱은 st 문장을 보내지 않아야 한다');
    });
    global.cnt_counter_trigger = undefined; global.cin_insert_trigger = undefined;
});

test('SQLite 옛 DB(026 의 lookup 트리거): 기동하면 029 의 둘로 바뀌고 이력이 선다', async () => {
    await direct(to026);
    await boot(async (ctx) => {
        assert.deepStrictEqual(await triggers(ctx), ['cin_counter_del', 'cin_counter_ins']);
        assert.ok((await applied(ctx)).indexOf('029-counter-triggers-unify') >= 0);
    });
});

test('SQLite 029 up: 옛 트리거를 지우고 새 둘을 만든다 — 다시 불러도 같다', async () => {
    await boot(async (ctx) => {
        await ctx.q('DROP TRIGGER IF EXISTS cin_counter_ins');
        await ctx.q('DROP TRIGGER IF EXISTS cin_counter_del');
        for (const s of require(MIG26).statements('sqlite')) { await ctx.q(s); }
        assert.match(await inspect(MIG29, ctx), /lookup_cin_counter_ins 를 지운다/);
        for (let i = 0; i < 2; i++) {
            const r = await quietly(() => up(MIG29, ctx));
            assert.strictEqual(r.err, null, JSON.stringify(r.res));
            assert.deepStrictEqual(await triggers(ctx), ['cin_counter_del', 'cin_counter_ins']);
        }
        assert.match(await inspect(MIG29, ctx), /이미/);
    });
});

// cnt 하나를 만들고 cin 을 넣고 지우며 카운터를 본다
const LK = "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, ?, '20261221T000000', 0, ?, '20261221T000000', '99991231T235959', '[]', '[]', '[]', '[]', ?, '', ?)";
const LKA = (pi, ri, ty, cs) => [pi, ri, ty, ri.split('/').pop(), 's' + ri, cs];
const CN = "insert into cin (ri, pi, cr, cnf, cs, or_, con) values (?, ?, 'C', '', ?, '', 'v')";
async function counters(ctx, ri) {
    const r = (await ctx.q('select l.st, c.cni, c.cbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [ri]))[0];
    return { st: Number(r.st), cni: Number(r.cni), cbs: Number(r.cbs) };
}
async function makeCnt(ctx, ri) {
    await ctx.q(LK, LKA('/Mobius', ri, 3, null));
    await ctx.q("insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, \"or\", disr) values (?, 'C', '100', '1000', '0', '0', '0', '', '', 'false')", [ri]);
}
const insCin = (ctx, pi, ri, cs) => ctx.q(CN.replace('or_', '"or"'), [ri, pi, String(cs)]);

test('SQLite 셈: cin 을 넣으면 st · cni · cbs 가 오르고, 지우면 cni · cbs 가 내린다', async () => {
    await boot(async (ctx) => {
        const c = '/Mobius/cnt-count';
        await makeCnt(ctx, c);
        for (const [n, cs] of [['a', 3], ['b', 5]]) { await ctx.q(LK, LKA(c, c + '/' + n, 4, cs)); await insCin(ctx, c, c + '/' + n, cs); }
        assert.deepStrictEqual(await counters(ctx, c), { st: 2, cni: 2, cbs: 8 });
        await ctx.q('delete from lookup where ri = ?', [c + '/a']);
        assert.deepStrictEqual(await counters(ctx, c), { st: 2, cni: 1, cbs: 5 });
        assert.strictEqual((await ctx.q('select count(*) n from cin where pi = ?', [c]))[0].n * 1, 1, 'FK 가 cin 행을 같이 지우지 않았다');
    });
});

test('SQLite 셈: cin 없이 lookup 만 들어간 행은 넣을 때도 지울 때도 세지 않는다', async () => {
    await boot(async (ctx) => {
        const c = '/Mobius/cnt-orphan';
        await makeCnt(ctx, c);
        await ctx.q(LK, LKA(c, c + '/real', 4, 7)); await insCin(ctx, c, c + '/real', 7);
        await ctx.q(LK, LKA(c, c + '/bare', 4, 100));
        assert.deepStrictEqual(await counters(ctx, c), { st: 1, cni: 1, cbs: 7 });
        await ctx.q('delete from lookup where ri = ?', [c + '/bare']);
        assert.deepStrictEqual(await counters(ctx, c), { st: 1, cni: 1, cbs: 7 }, '센 적 없는 행을 뺐다');
    });
});

test('SQLite: 스키마 파일이 다시 돌아도(다음 기동) 트리거와 카운터가 그대로다', async () => {
    await boot(async () => {});
    await boot(async (ctx) => {
        assert.deepStrictEqual(await triggers(ctx), ['cin_counter_del', 'cin_counter_ins']);
        assert.deepStrictEqual(await counters(ctx, '/Mobius/cnt-orphan'), { st: 1, cni: 1, cbs: 7 });
        const ids = await applied(ctx);
        assert.strictEqual(ids.filter((x) => x === '029-counter-triggers-unify').length, 1);
    });
});
