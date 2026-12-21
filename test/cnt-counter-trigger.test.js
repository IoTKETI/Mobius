'use strict';
// 컨테이너 카운터(cni · cbs)를 lookup 트리거가 행과 같은 문장 안에서 바꾼다 (마이그레이션 026, B안, 2026-12-17).
//
// 앱이 문장을 따로 쳐서 올리고 내리면 그 사이가 틈이다 — 프로세스가 죽거나, 감산하지 않는 삭제 경로(만료 삭제 ·
// 배경 subtree 삭제 · 손으로 친 SQL)가 있거나, 실측과 절대값 대입 사이에 다른 요청이 끼면 어긋난다. 트리거는
// lookup 행이 들어오고 나가는 그 문장 안에서 돈다. 그래서 여기서는 **어느 경로로 지워도** 카운터가 맞는지,
// 그리고 이력(026)이 켠 스위치에서 앱이 같은 일을 두 번 하지 않는지를 진짜 SQLite DB 로 본다.
//
// 정합(reconcile)과 스윕의 드리프트 보정은 절대값을 쓰지 않는다 — 저장값과 실측을 **한 문장**(같은 스냅숏)으로 읽고
// 그 차이만 상대로 더한다. 그 사이 다른 요청이 카운터를 바꿔도 덮지 않는다.
//
// 트리거의 이름과 모양은 029 가 바꿨다(test/counter-triggers-unify) — 넣을 때는 cin 삽입 트리거가 부모 st 까지 올리고,
// 뺄 때는 lookup 의 BEFORE 삭제 트리거가 cin 행이 있을 때만 내린다. 그래서 cin 없이 lookup 만 들어간 행은 세지 않는다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const MIG = path.join(ROOT, 'migrations', '026-cnt-counter-triggers.js');

const FILE = path.join(os.tmpdir(), 'mobius-cnttrigger-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, resource = null, db_sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));
const quietly = async (fn) => { const q = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = q; } };

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    await quietly(async () => {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
        global.cnt_counter_trigger = undefined;
        await new Promise((r) => require(M('db_bootstrap.js')).readDataSwitches(r));
    });
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

let seq = 0;
async function make_cnt(rn, mni, mbs) {
    const ri = '/Mobius/' + rn;
    await p((cb) => db_sql.insert_cnt(conn, {
        pi: '/Mobius', ri: ri, ty: 3, ct: '20261217T000000', st: 0, rn: rn,
        lt: '20261217T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: 'cnt-' + rn, spi: 'cb', cr: 'Ctest', mni: String(mni || 3153600000), mbs: String(mbs || 3153600000), mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    }, cb));
    return ri;
}

// cin 한 건 — lookup 과 cin 두 행(insert_cin 이 실제로 치는 두 문장). 카운터는 건드리지 않는다.
async function put_cin(pri, rn, cs, et) {
    seq++;
    await p((cb) => db_sql.insert_cin(conn, {
        pi: pri, ri: pri + '/' + rn, ty: 4, ct: '20261217T' + String(100000 + seq).slice(-6), st: 0, rn: rn,
        lt: '20261217T000001', et: et || '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: '4-t' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: cs, or: '', con: 'x'.repeat(cs)
    }, cb));
    return pri + '/' + rn;
}

async function counters(pri) {
    const r = (await raw('select cni, cbs from cnt where ri = ?', [pri]))[0];
    return { cni: parseInt(r.cni, 10), cbs: parseInt(r.cbs, 10) };
}
async function st_of(ri) { return parseInt((await raw('select st from lookup where ri = ?', [ri]))[0].st, 10); }
async function children(pri) {
    return (await raw('select rn from lookup where pi = ? and ty = 4 order by rn', [pri])).map((r) => r.rn);
}
async function triggers() {
    return (await raw("select name from sqlite_master where type = 'trigger' order by name")).map((r) => r.name);
}

// ── 스키마 · 이력 · 스위치 ─────────────────────────────────────────────────────

test('새 DB 에는 029 의 트리거 둘과 이력 026 · 029 가 있고, 기동이 스위치를 켠다', async () => {
    assert.deepStrictEqual(await triggers(), ['cin_counter_del', 'cin_counter_ins']);
    const ids = (await raw('select id from schema_migrations')).map((r) => r.id);
    assert.ok(ids.indexOf('026-cnt-counter-triggers') >= 0, '이력에 026 이 없다');
    assert.ok(ids.indexOf('029-counter-triggers-unify') >= 0, '이력에 029 가 없다');
    assert.strictEqual(global.cnt_counter_trigger, true, 'readDataSwitches 가 스위치를 켜지 않았다');
    assert.strictEqual(global.cin_insert_trigger, true);
});

test('스키마 파일에는 026 의 트리거 문장이 없다 — 029 가 대신한다(두 백엔드)', () => {
    const mig = require(MIG);
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    const sqlite = norm(fs.readFileSync(M('db/mobiusdb_sqlite.sql'), 'utf8'));
    const mysql = norm(fs.readFileSync(M('db/mobiusdb.sql'), 'utf8'));
    mig.statements('sqlite').forEach((s) => assert.ok(sqlite.indexOf(norm(s)) < 0, 'mobiusdb_sqlite.sql 이 026 의 트리거를 만든다: ' + s));
    mig.statements('mysql').forEach((s) => assert.ok(mysql.indexOf(norm(s)) < 0, 'mobiusdb.sql 이 026 의 트리거를 만든다: ' + s));
});

// ── 트리거가 하는 일 ──────────────────────────────────────────────────────────

test('cin 이 들어오면 부모 cni·cbs 가 오르고, 다른 타입의 자식은 세지 않는다', async () => {
    const c = await make_cnt('ins');
    await put_cin(c, 'a', 5);
    await put_cin(c, 'b', 7);
    // cin 이 아닌 자식(구독)
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values (?, ?, 23, '20261217T000000', 0, 's', '20261217T000000', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-ins-s', 'cnt')", [c, c + '/s']);
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 12 });
});

test('cin 삽입이 실패해 lookup 을 되돌리면 카운터도 되돌아간다', async () => {
    const c = await make_cnt('undo');
    await put_cin(c, 'a', 5);
    await raw('drop trigger if exists cin_fail_once');
    await raw("create trigger cin_fail_once before insert on cin when new.ri like '%/boom' begin select raise(abort, 'boom'); end");
    try {
        await assert.rejects(put_cin(c, 'boom', 9));
    } finally { await raw('drop trigger if exists cin_fail_once'); }
    assert.deepStrictEqual(await children(c), ['a']);
    assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 5 });
});

test('어느 경로로 지워도 내려간다 — 단건 삭제 · 만료 삭제 · 배경 subtree 삭제 · 손으로 친 SQL', async () => {
    const c = await make_cnt('paths');
    for (const [rn, cs] of [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5], ['f', 6]]) { await put_cin(c, rn, cs); }
    await put_cin(c, 'old', 10, '20200101T000000');    // 만료된 cin
    assert.deepStrictEqual(await counters(c), { cni: 7, cbs: 31 });

    await p((cb) => db_sql.delete_ri_lookup(conn, c + '/a', cb));                       // 사용자 DELETE 가 치는 문장
    assert.deepStrictEqual(await counters(c), { cni: 6, cbs: 30 });

    await quietly(() => p((cb) => db_sql.delete_lookup_et(conn, '20210101T000000', 100, cb)));   // 만료 삭제 — 앱이 감산하지 않던 경로
    assert.deepStrictEqual(await counters(c), { cni: 5, cbs: 20 });

    await raw('delete from lookup where ri = ?', [c + '/b']);                              // 손으로 친 SQL
    assert.deepStrictEqual(await counters(c), { cni: 4, cbs: 18 });

    await quietly(() => new Promise((resolve) => db_sql.delete_lookup(conn, [c], 0, {}, 0, resolve)));   // 배경 subtree 삭제의 문장
    assert.deepStrictEqual(await children(c), []);
    assert.deepStrictEqual(await counters(c), { cni: 0, cbs: 0 });
});

test('0 밑으로 내려가지 않는다 — 저장값이 실제보다 작아도', async () => {
    const c = await make_cnt('floor');
    await put_cin(c, 'a', 5);
    await raw("update cnt set cni = '0', cbs = '2' where ri = ?", [c]);
    await raw('delete from lookup where ri = ?', [c + '/a']);
    assert.deepStrictEqual(await counters(c), { cni: 0, cbs: 0 });
});

test('수로 비교한다 — 저장값이 TEXT 여도 cbs 100 에서 20 을 빼면 80 이다', async () => {
    const c = await make_cnt('numeric');
    await put_cin(c, 'a', 20);
    await raw("update cnt set cni = '10', cbs = '100' where ri = ?", [c]);
    await raw('delete from lookup where ri = ?', [c + '/a']);
    assert.deepStrictEqual(await counters(c), { cni: 9, cbs: 80 });
});

// ── 스위치가 켜졌을 때 앱이 하는 일 ───────────────────────────────────────────

test('스위치가 켜지면 생성은 카운터를 한 번만 올리고 부모 st 는 올린다', async () => {
    const c = await make_cnt('create');
    const before = await st_of(c);
    for (const rn of ['x1', 'x2']) {
        seq++;
        const par = (await raw('select l.ri, l.pi, l.ty, l.st, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [c]))[0];
        const request = {
            headers: { rootnm: 'cin' }, ty: '4', db_connection: conn, targetObject: { cnt: par },
            resourceObj: { cin: {
                pi: c, ri: c + '/' + rn, ty: 4, ct: '20261217T000001', st: 0, rn: rn, lt: '20261217T000001', et: '20991231T235959',
                acpi: [], lbl: [], at: [], aa: [], sri: '4-c' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: 3, or: '', con: 'abc'
            } }
        };
        const code = await new Promise((resolve) => resource._create_action(request, {}, resolve));
        assert.strictEqual(code, '200');
    }
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 6 }, '트리거와 앱이 두 번 셌다');
    assert.strictEqual(await st_of(c), before + 2);
});

test('스위치가 켜지면 update_parent_counters 는 st 만 올린다', async () => {
    const c = await make_cnt('upc');
    await put_cin(c, 'a', 4);
    const st = await st_of(c);           // 029 의 cin 삽입 트리거가 이미 하나 올렸다
    await p((cb) => db_sql.update_parent_counters(conn, c, 4, cb));
    assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 4 });
    assert.strictEqual(await st_of(c), st + 1);
});

test('스위치가 켜지면 사용자 삭제의 부모 갱신(update_parent_by_delete)은 st 만 올린다', async () => {
    const c = await make_cnt('upd');
    await put_cin(c, 'a', 4);
    await put_cin(c, 'b', 6);
    const st = await st_of(c);
    await p((cb) => db_sql.delete_ri_lookup(conn, c + '/a', cb));
    await p((cb) => db_sql.update_parent_by_delete(conn, { ri: c, ty: 3 }, 4, cb));
    assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 6 });
    assert.strictEqual(await st_of(c), st + 1);
});

test('컨테이너 갱신(update_cnt)은 cni·cbs 를 쓰지 않는다 — 요청 시작 때 읽은 값으로 덮지 않는다', async () => {
    const c = await make_cnt('put');
    await put_cin(c, 'a', 4);
    await put_cin(c, 'b', 6);
    // PUT 이 요청 시작 때 읽은 부모(cni 0) — 그 사이 cin 둘이 들어왔다
    await p((cb) => db_sql.update_cnt(conn, {
        ri: c, pi: '/Mobius', ty: 3, st: 1, lt: '20261217T000009', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        mni: '50', mbs: '3153600000', mia: '0', li: '', or: '', disr: 'false', cni: 0, cbs: 0
    }, cb));
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 10 });
    assert.strictEqual((await raw('select mni from cnt where ri = ?', [c]))[0].mni, '50');
});

// ── 경계 이하의 cin 을 한 문장으로 (mobius/cin_window.js 의 정리) ───────────────────

test('delete_cin_upto 는 경계 이하를 오래된 것부터 k 건 한 문장으로 지우고, 지운 건수를 준다 — 카운터는 트리거가 내린다', async () => {
    const c = await make_cnt('upto');
    const ris = [];
    for (const rn of ['o1', 'o2', 'o3', 'o4']) { ris.push(await put_cin(c, rn, 1)); }
    const row = async (ri) => (await raw('select ri, ct from lookup where ri = ?', [ri]))[0];
    const w3 = await row(ris[2]);
    const n = await p((cb) => db_sql.delete_cin_upto(conn, c, w3, 2, cb));
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(await children(c), ['o3', 'o4'], '오래된 순으로 지우지 않았다');
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 2 });
    assert.strictEqual(await p((cb) => db_sql.delete_cin_upto(conn, c, w3, 5, cb)), 1, '경계 행 자신을 지우지 않았다');
    assert.deepStrictEqual(await children(c), ['o4'], '경계보다 새 cin 을 지웠다');
});

// ── 정합(reconcile) — 스냅숏의 차이만 상대로 ──────────────────────────────────

const REC = { limit: 1000, budgetMs: null, aggTimeoutMs: 0, maxCni: 0 };

test('정합: 어긋난 카운터를 실측에 맞춘다', async () => {
    const c = await make_cnt('rec-drift');
    for (const rn of ['a', 'b', 'c']) { await put_cin(c, rn, 2); }
    await raw("update cnt set cni = '9', cbs = '1' where ri = ?", [c]);
    const rep = await quietly(() => p((cb) => db_sql.reconcile_cnt_counters(conn, REC, cb)));
    assert.ok(rep.fixed >= 1);
    assert.deepStrictEqual(await counters(c), { cni: 3, cbs: 6 });
});

test('정합: 잰 뒤 고치기 전에 다른 요청이 cin 을 더해도 그 몫을 덮지 않는다', async () => {
    const c = await make_cnt('rec-race');
    for (const rn of ['a', 'b']) { await put_cin(c, rn, 2); }
    await raw("update cnt set cni = '7', cbs = '7' where ri = ?", [c]);
    const orig = db_sql.measure_cnt_counters;
    db_sql.measure_cnt_counters = function (connection, ri, ms, cb) {
        orig.call(this, connection, ri, ms, function (e, rows) {
            if (ri !== c) { return cb(e, rows); }
            put_cin(c, 'late', 5).then(() => cb(e, rows), (x) => cb(true, x));   // 잰 뒤, 고치기 전
        });
    };
    try { await quietly(() => p((cb) => db_sql.reconcile_cnt_counters(conn, REC, cb))); }
    finally { db_sql.measure_cnt_counters = orig; }
    assert.deepStrictEqual(await counters(c), { cni: 3, cbs: 9 }, '정합이 그 사이 들어온 cin 을 덮었다');
});

test('정합: lookup 과 cin 개수가 다르면(생성이 두 문장 사이에 있다) 고치지 않고 다음으로 미룬다', async () => {
    const c = await make_cnt('rec-busy');
    await put_cin(c, 'a', 2);
    // insert_cin 의 첫 문장만 끝난 순간 — lookup 은 있고 cin 은 아직 없다. 029 의 트리거는 cin 행을 세므로 아직 안 셌다.
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, 4, '20261217T000009', 0, 'half', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-rec-half', 'cnt', 3)", [c, c + '/half']);
    assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 2 });
    await raw("update cnt set cni = '5' where ri = ?", [c]);
    const rep = await quietly(() => p((cb) => db_sql.reconcile_cnt_counters(conn, REC, cb)));
    assert.deepStrictEqual(await counters(c), { cni: 5, cbs: 2 }, '진행 중인 생성이 있는데 고쳤다');
    assert.ok(rep.busy >= 1, '미룬 것을 보고하지 않았다');
    await raw('delete from lookup where ri = ?', [c + '/half']);
    assert.deepStrictEqual(await counters(c), { cni: 5, cbs: 2 }, 'cin 없는 lookup 행을 지우며 뺐다');
});

// ── 실측의 비용 — 맞는 컨테이너는 cin 을 한 번만 훑고 lookup 을 읽지 않는다 ─────────────
//
// 저장값과 실측이 맞으면 고칠 것이 없으므로 생성이 진행 중인지(lookup 의 개수)를 볼 까닭이 없다. 배포는 거의 모든
// 컨테이너가 맞는데 세 값을 늘 같이 읽어서 정합 한 바퀴가 42분 걸리고 큰 컨테이너 8개가 5초 상한에 걸렸다(2026-12-20).

// 이 컨테이너를 재는 동안 나간 문장을 모은다. onStmt(i) 가 있으면 i 번째 문장의 답이 온 뒤, 넘기기 전에 부른다.
async function measured(ri, ms, onStmt) {
    const seen = [];
    const orig = db.run;
    db.run = function (qb, c, cb, opts) {
        if (measured.off) { return orig.call(db, qb, c, cb, opts); }
        const i = seen.push(qb.toString()) - 1;
        return orig.call(db, qb, c, function (e, r) {
            if (!onStmt) { return cb(e, r); }
            measured.off = true;
            Promise.resolve(onStmt(i, e, r)).then((x) => { measured.off = false; cb(...(x || [e, r])); });
        }, opts);
    };
    try {
        const out = await new Promise((res) => db_sql.measure_cnt_counters(conn, ri, ms, (e, r) => res({ err: e, rows: r })));
        return { seen, err: out.err, rows: out.rows, drift: out.err ? null : db_sql.counter_drift(out.rows) };
    } finally { db.run = orig; measured.off = false; }
}
const reads = (sql, table) => (sql.match(new RegExp('from `?' + table + '`?[\\s)]', 'g')) || []).length;

test('실측: 저장값과 맞으면 문장 하나로 끝낸다 — cin 은 한 번만 훑고 lookup 은 읽지 않는다', async () => {
    const c = await make_cnt('m-same');
    for (const rn of ['a', 'b', 'c']) { await put_cin(c, rn, 2); }
    const m = await measured(c, 0);
    assert.strictEqual(m.seen.length, 1, m.seen.join(' | '));
    assert.strictEqual(reads(m.seen[0], 'cin'), 1, m.seen[0]);
    assert.strictEqual(reads(m.seen[0], 'lookup'), 0, m.seen[0]);
    assert.deepStrictEqual([m.drift.nc, m.drift.sc, m.drift.d_cni, m.drift.d_cbs, m.drift.busy], [3, 6, 0, 0, false]);
});

test('실측: cin 이 없는 컨테이너도 문장 하나로 맞다고 본다', async () => {
    const c = await make_cnt('m-empty');
    const m = await measured(c, 0);
    assert.strictEqual(m.seen.length, 1, m.seen.join(' | '));
    assert.deepStrictEqual([m.drift.nc, m.drift.sc, m.drift.d_cni, m.drift.d_cbs, m.drift.busy], [0, 0, 0, 0, false]);
});

test('실측: 개수나 바이트 하나라도 어긋나면 lookup 까지 한 문장으로 다시 잰다 — cin 은 거기서도 한 번만', async () => {
    const c = await make_cnt('m-drift');
    for (const rn of ['a', 'b']) { await put_cin(c, rn, 2); }
    for (const [cni, cbs, want] of [['9', '4', [-7, 0]], ['2', '1', [0, 3]]]) {
        await raw('update cnt set cni = ?, cbs = ? where ri = ?', [cni, cbs, c]);
        const m = await measured(c, 0);
        assert.strictEqual(m.seen.length, 2, m.seen.join(' | '));
        assert.strictEqual(reads(m.seen[1], 'lookup'), 1, m.seen[1]);
        assert.strictEqual(reads(m.seen[1], 'cin'), 1, m.seen[1]);
        assert.deepStrictEqual([m.drift.nl, m.drift.nc, m.drift.d_cni, m.drift.d_cbs, m.drift.busy], [2, 2, want[0], want[1], false]);
    }
});

test('실측: 두 문장 사이에 cin 이 들어와도 판단은 뒤 문장 하나의 값으로만 한다', async () => {
    const c = await make_cnt('m-between');
    for (const rn of ['a', 'b']) { await put_cin(c, rn, 2); }
    await raw("update cnt set cni = '7', cbs = '7' where ri = ?", [c]);
    const m = await measured(c, 0, async (i) => { if (i === 0) { await put_cin(c, 'late', 5); } });
    // 트리거가 8 · 12 로 올렸고 실제는 3 · 9 다
    assert.deepStrictEqual([m.drift.cni, m.drift.cbs, m.drift.nc, m.drift.sc, m.drift.d_cni, m.drift.d_cbs], [8, 12, 3, 9, -5, -3]);
});

test('실측: 앞 문장이 실패하면 그 에러를 올리고 뒤 문장을 보내지 않는다', async () => {
    const c = await make_cnt('m-fail');
    const m = await measured(c, 0, async (i) => (i === 0 ? [true, { code: 'ER_QUERY_TIMEOUT' }] : null));
    assert.strictEqual(m.err, true);
    assert.strictEqual(m.rows.code, 'ER_QUERY_TIMEOUT');
    assert.strictEqual(m.seen.length, 1);
});

test('실측: 지워진 컨테이너는 빈 행이고 다시 재지 않는다', async () => {
    const m = await measured('/Mobius/m-none', 0);
    assert.strictEqual(m.seen.length, 1);
    assert.strictEqual(m.drift, null);
});

// ── 스윕 — 지운 뒤 절대값을 쓰지 않는다 ──────────────────────────────────────

test('스윕: 넘은 만큼 지우고, 그 사이 들어온 cin 의 몫을 덮지 않는다', async () => {
    const c = await make_cnt('sweep', 3);
    for (const rn of ['s1', 's2', 's3', 's4', 's5']) { await put_cin(c, rn, 2); }
    const orig = db_sql.measure_cnt_counters;
    db_sql.measure_cnt_counters = function (connection, ri, ms, cb) {
        orig.call(this, connection, ri, ms, function (e, rows) {
            if (ri !== c) { return cb(e, rows); }
            put_cin(c, 's6', 4).then(() => cb(e, rows), (x) => cb(true, x));   // 잰 뒤, 지우기 전
        });
    };
    let rep;
    try {
        rep = await quietly(() => p((cb) => db_sql.purge_sweep(conn, { limit: 100 }, cb)));
    } finally { db_sql.measure_cnt_counters = orig; }
    assert.ok(rep.deleted >= 2);
    const left = await children(c);
    assert.deepStrictEqual(await counters(c), { cni: left.length, cbs: (await raw('select coalesce(sum(cs), 0) s from cin where pi = ?', [c]))[0].s * 1 },
        '스윕이 절대값을 써서 그 사이 들어온 cin 을 덮었다');
});

test('스윕: 한도 안인데 저장값만 넘어 보이면 차이만 고치고 지우지 않는다', async () => {
    const c = await make_cnt('sweep-drift', 5);
    for (const rn of ['d1', 'd2']) { await put_cin(c, rn, 1); }
    await raw("update cnt set cni = '40' where ri = ?", [c]);
    await quietly(() => p((cb) => db_sql.purge_sweep(conn, { limit: 100 }, cb)));
    assert.deepStrictEqual(await children(c), ['d1', 'd2']);
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 2 });
});

test('스윕: 한도 안이어도 생성이 두 문장 사이에 있으면(busy) 드리프트 보정을 미룬다', async () => {
    const c = await make_cnt('sweep-busy', 5);
    for (const rn of ['d1', 'd2']) { await put_cin(c, rn, 1); }
    await raw("update cnt set cni = '40' where ri = ?", [c]);
    // insert_cin 의 첫 문장만 끝난 순간 — cin 본문은 아직 없다(029 의 트리거는 아직 세지 않았다)
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, 4, '20261217T000009', 0, 'half', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-sweep-half', 'cnt', 3)", [c, c + '/half']);
    assert.deepStrictEqual(await counters(c), { cni: 40, cbs: 2 });
    await quietly(() => p((cb) => db_sql.purge_sweep(conn, { limit: 100 }, cb)));
    assert.deepStrictEqual(await counters(c), { cni: 40, cbs: 2 }, '진행 중인 생성이 있는데 고쳤다');
    await raw('delete from lookup where ri = ?', [c + '/half']);
});

test('상대 보정(adjust_cnt_counters)은 빼는 몫이 저장값보다 커도 0 에서 멈춘다 — 그 사이 트리거가 내렸을 때', async () => {
    const c = await make_cnt('adjust-floor');
    for (const rn of ['a', 'b']) { await put_cin(c, rn, 2); }
    assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 4 });
    await p((cb) => db_sql.adjust_cnt_counters(conn, c, -5, -9, cb));
    assert.deepStrictEqual(await counters(c), { cni: 0, cbs: 0 });
    await p((cb) => db_sql.adjust_cnt_counters(conn, c, 3, 7, cb));
    assert.deepStrictEqual(await counters(c), { cni: 3, cbs: 7 });
});

// ── 마이그레이션 026 ──────────────────────────────────────────────────────────

test('026 → 029: 트리거가 없는 DB 에 026 이 만들고 029 가 바꾼다 — 이미 있으면 그대로 둔다', async () => {
    const mig = require(MIG);
    const mig29 = require(path.join(ROOT, 'migrations', '029-counter-triggers-unify.js'));
    assert.strictEqual(mig.autoApply, true, '기동이 적용해야 한다 — 손으로 치면 그 사이 두 번 센다');
    const ctx = { db: db, conn: conn, backend: 'sqlite' };
    await raw('drop trigger cin_counter_ins');
    await raw('drop trigger cin_counter_del');
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /만든다/);
    await quietly(() => p((cb) => mig.up(ctx, cb)));
    assert.deepStrictEqual(await triggers(), ['lookup_cin_counter_del', 'lookup_cin_counter_ins']);
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /이미/);
    await quietly(() => p((cb) => mig.up(ctx, cb)));
    await quietly(() => p((cb) => mig29.up(ctx, cb)));
    assert.deepStrictEqual(await triggers(), ['cin_counter_del', 'cin_counter_ins']);
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /이미/, '029 뒤에 026 이 옛 트리거를 다시 만들려 한다');
    const c = await make_cnt('mig');
    await put_cin(c, 'a', 3);
    assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 3 }, '다시 만든 트리거가 한 번만 세지 않는다');
});
