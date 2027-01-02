'use strict';
// cin 을 넣을 때 부모 cnt 의 cni · cbs 와 부모 st 를 cin 삽입 트리거가 올린다 (마이그레이션 028, MySQL, 2026-12-21).
//
// 026 의 삽입 트리거는 lookup 에 걸려 있어 생성의 **첫 문장**에서 부모 컨테이너 행을 잠갔다. 생성을 트랜잭션으로
// 묶으면 그 잠금을 cin insert · st 갱신 · 커밋까지 쥐어서, 같은 컨테이너에 동시에 들어온 생성이 줄을 섰다(로컬 실측
// 동시 24 에서 p50 +5ms). 028 은 증가를 cin 삽입 트리거 **한 문장**으로 옮긴다 — 부모 행 잠금은 생성의 마지막 문장에서
// 잡히고 커밋에서 풀린다. 앱은 lookup · cin 두 insert 만 한 트랜잭션으로 보내고 st 문장을 보내지 않는다.
// 삭제 트리거는 lookup 에 그대로 둔다 — MySQL 은 FK CASCADE 로 지운 cin 행에서 트리거를 부르지 않는다(026 머리말).
//
// 028 은 MySQL 만이었다 — SQLite 는 트랜잭션 없이 cin 삽입이 실패해 lookup 을 되돌리면 026 의 삭제 트리거가 세지 않은 행을
// 뺐다. **029 가 두 트리거를 다시 만든다**(test/counter-triggers-unify) — 삽입 트리거는 lookup 행을 먼저 잠그고(028 의 문장은
// 컨테이너 삭제와 교착했다), 삭제 트리거는 cin 행이 있을 때만 빼서 SQLite 도 같은 모양이 되었다. 그래서 스키마 파일에는
// 028 의 문장이 없고, 스위치는 028 이나 029 중 하나로 켜진다. 028 의 up 은 029 가 고장 났을 때 되돌리는 문장으로 남아 본다.
// 실제 MySQL 동작은 test/mysql/cin-insert-trigger.test.js 가 본다. 여기서는 모양과 앱이 보내는 문장을 본다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const MIG28 = path.join(ROOT, 'migrations', '028-cin-counter-trigger.js');
const MIG26 = path.join(ROOT, 'migrations', '026-cnt-counter-triggers.js');

const FILE = path.join(os.tmpdir(), 'mobius-cininstrig-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();
// 주석 줄을 빼고 세미콜론으로 나눈 CREATE TRIGGER 문장들 — mysql 클라이언트가 나누는 방식이다
function schemaTriggers(file) {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n')
        .split(';').map((s) => s.trim()).filter((s) => /^CREATE TRIGGER/i.test(s)).map(norm);
}

// ── 마이그레이션 028 의 모양 ─────────────────────────────────────────────────────

test('028 은 MySQL 전용이고 기동이 적용한다', () => {
    const mig = require(MIG28);
    assert.strictEqual(mig.id, '028-cin-counter-trigger');
    assert.deepStrictEqual(mig.backends, ['mysql']);
    assert.strictEqual(mig.autoApply, true, '기동이 적용해야 한다 — 손으로 치면 재기동까지 앱과 트리거가 st 를 함께 올린다');
});

test('028 의 트리거는 한 문장이다 — cin 삽입 하나로 cni · cbs · 부모 st 를 올린다', () => {
    const s = require(MIG28).statements('mysql');
    assert.strictEqual(s.length, 1);
    const t = norm(s[0]);
    assert.match(t, /^CREATE TRIGGER `cin_counter_ins` AFTER INSERT ON `cin` FOR EACH ROW UPDATE /);
    assert.doesNotMatch(t, /\bBEGIN\b/, 'BEGIN ... END 면 mysql 클라이언트로 넣을 때 DELIMITER 가 필요하다');
    assert.match(t, /`cnt`\.`cni` = `cnt`\.`cni` \+ 1/);
    assert.match(t, /`cnt`\.`cbs` = `cnt`\.`cbs` \+ NEW\.`cs`/);
    assert.match(t, /`lookup`\.`st` = `lookup`\.`st` \+ 1/);
    assert.match(t, /WHERE `cnt`\.`ri` = NEW\.`pi`$/);
});

test('mobiusdb.sql 에는 028 의 문장이 없고(029 가 대신한다) 이력에는 028 이 있다 — 새 설치는 import 만으로 스위치가 켜진다', () => {
    const t = schemaTriggers(M('db/mobiusdb.sql'));
    assert.strictEqual(t.indexOf(norm(require(MIG28).statements('mysql')[0])), -1, 'cnt 를 먼저 잠그는 028 의 문장이 남았다');
    assert.match(fs.readFileSync(M('db/mobiusdb.sql'), 'utf8'), /\('028-cin-counter-trigger',/);
});

test('mobiusdb_sqlite.sql 에는 028 이력이 없다 — 028 은 MySQL 만이다', () => {
    assert.doesNotMatch(fs.readFileSync(M('db/mobiusdb_sqlite.sql'), 'utf8'), /028-cin-counter-trigger/);
});

// ── 028 의 up() — 순서와 되돌리기 (가짜 ctx) ────────────────────────────────────

// have: 처음에 있는 트리거 이름. failOn: 이 글자가 든 문장을 실패시킨다.
function fakeCtx(have, failOn) {
    const sqls = [];
    const now = new Set(have);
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
                    if (/information_schema\.triggers/i.test(s)) { return cb(null, Array.from(now).map((n) => ({ name: n }))); }
                    let m = /^CREATE TRIGGER `?(\w+)`?/i.exec(s);
                    if (m) { now.add(m[1]); }
                    m = /^DROP TRIGGER (?:IF EXISTS )?`?(\w+)`?/i.exec(s);
                    if (m) { now.delete(m[1]); }
                    cb(null, { affectedRows: 0 });
                }
            }
        }
    };
}
const up = (ctx) => new Promise((res) => require(MIG28).up(ctx, (e, r) => res({ err: e, res: r })));
const ddl = (sqls) => sqls.filter((s) => /^(CREATE|DROP) TRIGGER/i.test(s)).map((s) => s.split('\n')[0].replace(/ AFTER.*$/, ''));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

test('028 up: 새 트리거를 먼저 만들고 옛 삽입 트리거를 지운다 — 잠금 대기는 10초', async () => {
    const f = fakeCtx(['lookup_cin_counter_ins', 'lookup_cin_counter_del']);
    const r = await quietly(() => up(f.ctx));
    assert.strictEqual(r.err, null);
    assert.ok(f.sqls.some((s) => /SET SESSION lock_wait_timeout = 10/.test(s)));
    assert.deepStrictEqual(ddl(f.sqls), ['CREATE TRIGGER `cin_counter_ins`', 'DROP TRIGGER IF EXISTS lookup_cin_counter_ins']);
    assert.deepStrictEqual(Array.from(f.now).sort(), ['cin_counter_ins', 'lookup_cin_counter_del']);
});

test('028 up: 이미 바뀐 DB 는 건드리지 않는다', async () => {
    const f = fakeCtx(['cin_counter_ins', 'lookup_cin_counter_del']);
    const r = await quietly(() => up(f.ctx));
    assert.strictEqual(r.err, null);
    assert.deepStrictEqual(ddl(f.sqls), []);
});

test('028 up: 둘 다 있으면(지난번 지우기 실패) 옛 것만 지운다', async () => {
    const f = fakeCtx(['cin_counter_ins', 'lookup_cin_counter_ins', 'lookup_cin_counter_del']);
    const r = await quietly(() => up(f.ctx));
    assert.strictEqual(r.err, null);
    assert.deepStrictEqual(ddl(f.sqls), ['DROP TRIGGER IF EXISTS lookup_cin_counter_ins']);
});

test('028 up: 026 의 삭제 트리거가 없으면 거절한다 — 그 위에 얹는 마이그레이션이다', async () => {
    const f = fakeCtx([]);
    const r = await quietly(() => up(f.ctx));
    assert.ok(r.err);
    assert.deepStrictEqual(ddl(f.sqls), []);
});

test('028 up: 새 트리거를 못 만들면 옛 것을 지우지 않는다', async () => {
    const f = fakeCtx(['lookup_cin_counter_ins', 'lookup_cin_counter_del'], 'CREATE TRIGGER `cin_counter_ins`');
    const r = await quietly(() => up(f.ctx));
    assert.ok(r.err);
    assert.deepStrictEqual(Array.from(f.now).sort(), ['lookup_cin_counter_del', 'lookup_cin_counter_ins']);
});

test('028 up: 옛 트리거를 못 지우면 만든 새 트리거를 지우고 실패한다 — 둘이 함께 세면 두 번 센다', async () => {
    const f = fakeCtx(['lookup_cin_counter_ins', 'lookup_cin_counter_del'], 'DROP TRIGGER IF EXISTS lookup_cin_counter_ins');
    const r = await quietly(() => up(f.ctx));
    assert.ok(r.err);
    assert.deepStrictEqual(Array.from(f.now).sort(), ['lookup_cin_counter_del', 'lookup_cin_counter_ins']);
    assert.ok(f.sqls.some((s) => /^DROP TRIGGER IF EXISTS cin_counter_ins/.test(s)), f.sqls.join(' | '));
});

test('026 은 028 이 바꾼 DB 에 옛 삽입 트리거를 다시 만들지 않는다 — 두 삽입 트리거가 함께 있으면 두 번 센다', async () => {
    const mig26 = require(MIG26);
    const f = fakeCtx(['cin_counter_ins', 'lookup_cin_counter_del']);
    const msg = await new Promise((res) => mig26.inspect(f.ctx, (e, m) => res(m)));
    assert.match(msg, /이미/, msg);
    const r = await quietly(() => new Promise((res) => mig26.up(f.ctx, (e, x) => res({ err: e, res: x }))));
    assert.strictEqual(r.err, null);
    assert.deepStrictEqual(ddl(f.sqls), []);
    // 삭제 트리거만 없으면 그것만 만든다
    const g = fakeCtx(['cin_counter_ins']);
    await quietly(() => new Promise((res) => mig26.up(g.ctx, () => res())));
    assert.deepStrictEqual(ddl(g.sqls), ['CREATE TRIGGER `lookup_cin_counter_del`']);
});

// ── 스위치와 앱이 보내는 문장 (SQLite 로 — 트리거는 026 그대로, 앱의 갈래만 본다) ───────────────

let db = null, conn = null, resource = null, db_sql = null, boot = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    boot = require(M('db_bootstrap.js'));
    await quietly(async () => {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    });
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

const readSwitches = () => quietly(() => new Promise((r) => boot.readDataSwitches(r)));

test('스위치 cin_insert_trigger 는 이력에 026 이 있고 028 · 029 중 하나가 있을 때만 켜진다', async () => {
    global.cin_insert_trigger = undefined;
    await readSwitches();
    assert.strictEqual(global.cin_insert_trigger, true, 'SQLite 새 DB 에는 029 가 있다');
    await raw("delete from schema_migrations where id = '029-counter-triggers-unify'");
    try {
        await readSwitches();
        assert.strictEqual(global.cin_insert_trigger, false, '028 · 029 없이 켜졌다');
        await raw("insert into schema_migrations (id, applied_at, duration_ms) values ('028-cin-counter-trigger', '20261221T000000', null)");
        await readSwitches();
        assert.strictEqual(global.cin_insert_trigger, true, '028 로 켜지지 않았다(MySQL)');
        await raw("delete from schema_migrations where id = '026-cnt-counter-triggers'");
        await readSwitches();
        assert.strictEqual(global.cin_insert_trigger, false, '026 없이 028 만으로 켜졌다');
    } finally {
        await raw("delete from schema_migrations where id = '028-cin-counter-trigger'");
        await raw("insert or ignore into schema_migrations (id, applied_at, duration_ms) values ('026-cnt-counter-triggers', '20261217T000000', null)");
        await raw("insert or ignore into schema_migrations (id, applied_at, duration_ms) values ('029-counter-triggers-unify', '20261221T000000', null)");
        await readSwitches();
    }
});

let seq = 0;
async function make_cnt(rn) {
    const ri = '/Mobius/' + rn;
    await p((cb) => db_sql.insert_cnt(conn, {
        pi: '/Mobius', ri: ri, ty: 3, ct: '20261221T000000', st: 0, rn: rn,
        lt: '20261221T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: 'cnt-' + rn, spi: 'cb', cr: 'Ctest', mni: '3153600000', mbs: '3153600000', mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    }, cb));
    return ri;
}

// resource._create_action 으로 cin 하나를 만든다. 나간 문장과 트랜잭션 호출 수를 모은다.
// parent 를 주면 그것을 대상 조회가 읽은 부모로 쓴다(그 사이 지워진 부모를 흉내 낸다)
async function create(c, rn, parent) {
    seq++;
    const par = parent || (await raw('select l.ri, l.pi, l.ty, l.st, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [c]))[0];
    const request = {
        rootnm: 'cin', ty: '4', db_connection: conn, targetObject: { cnt: par },
        resourceObj: { cin: {
            pi: c, ri: c + '/' + rn, ty: 4, ct: '20261221T000001', st: 0, rn: rn, lt: '20261221T000001', et: '20991231T235959',
            acpi: [], lbl: [], at: [], aa: [], sri: '4-i' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: 3, or: '', con: 'abc'
        } }
    };
    const seen = [];
    let txns = 0;
    const run = db.run, tx = db.transaction;
    db.run = function (qb, c2, cb, opts) { seen.push(String(qb.toString ? qb.toString() : qb)); return run.call(db, qb, c2, cb, opts); };
    db.transaction = function () { txns++; return tx.apply(db, arguments); };
    try {
        const code = await new Promise((resolve) => resource._create_action(request, resolve));
        return { code, seen, txns };
    } finally { db.run = run; db.transaction = tx; }
}
const kinds = (seen) => seen.map((s) => {
    const m = /^\s*(insert into|update|delete from|select)\s+`?(\w+)`?/i.exec(s);
    return m ? m[1].toLowerCase() + ' ' + m[2] : s.slice(0, 30);
});

test('스위치가 켜지면 cin 생성은 트랜잭션 하나로 lookup · cin 두 문장만 보낸다 — st 문장이 없다', async () => {
    const c = await make_cnt('on');
    global.cin_insert_trigger = true;
    try {
        const r = await create(c, 'a');
        assert.strictEqual(r.code, '200');
        assert.strictEqual(r.txns, 1, '트랜잭션으로 묶지 않았다');
        assert.deepStrictEqual(kinds(r.seen), ['insert into lookup', 'insert into cin']);
    } finally { global.cin_insert_trigger = false; }
});

test('스위치가 켜졌을 때 같은 ri 면 409-5, cin 삽입이 실패하면 실패로 답하고 lookup 행을 남기지 않는다', async () => {
    const c = await make_cnt('onfail');
    global.cin_insert_trigger = true;
    try {
        assert.strictEqual((await create(c, 'dup')).code, '200');
        assert.strictEqual((await create(c, 'dup')).code, '409-5');
        // SQLite 의 RAISE(ABORT) 는 제약 위반 코드라 지금 분류로는 409-5 다(스위치와 무관) — 실패로 답하는지만 본다
        await raw("create trigger cin_fail_once before insert on cin when new.ri like '%/boom' begin select raise(abort, 'boom'); end");
        try {
            assert.notStrictEqual(await quietly(async () => (await create(c, 'boom')).code), '200');
        } finally { await raw('drop trigger if exists cin_fail_once'); }
        assert.strictEqual((await raw('select count(*) n from lookup where ri = ?', [c + '/boom']))[0].n * 1, 0, 'lookup 행이 남았다');
    } finally { global.cin_insert_trigger = false; }
});

test('스위치가 꺼지면(026 의 트리거만 있는 DB) 부모 st 를 앱이 올린다', async () => {
    // 028 · 029 전의 DB — 삽입은 lookup 이 세고 st 는 앱이 올린다
    const NEW = ['cin_counter_ins', 'cin_counter_del'];
    for (const t of NEW) { await raw('drop trigger if exists ' + t); }
    for (const s of require(MIG26).statements('sqlite')) { await raw(s); }
    try {
        const c = await make_cnt('off');
        global.cin_insert_trigger = false;
        const r = await create(c, 'a');
        assert.strictEqual(r.code, '200');
        // 부모 lookup 의 st 를 먼저 — 026 의 삽입 트리거가 lookup insert 에서 cnt 를 잠그므로, 그 뒤에 lookup 을 잠그면
        // 컨테이너 삭제(lookup → cnt)와 순서가 거꾸로다(test/mysql/counter-triggers-unify 의 026 교착 시험)
        assert.deepStrictEqual(kinds(r.seen), ['select ri', 'update lookup', 'insert into lookup', 'insert into cin']);
        assert.strictEqual(parseInt((await raw('select st from lookup where ri = ?', [c]))[0].st, 10), 1);
        // 컨테이너가 그 사이 지워졌으면 쓰지 않고 404-1
        await raw('delete from lookup where ri = ?', [c]);
        const late = await create(c, 'b', { ri: c, ty: 3, st: 1, mni: '10', mbs: '100' });
        assert.strictEqual(late.code, '404-1');
        assert.deepStrictEqual(kinds(late.seen), ['select ri']);
    } finally {
        for (const t of ['lookup_cin_counter_ins', 'lookup_cin_counter_del']) { await raw('drop trigger if exists ' + t); }
        for (const s of require(path.join(ROOT, 'migrations', '029-counter-triggers-unify.js')).statements('sqlite')) { await raw(s); }
    }
});
