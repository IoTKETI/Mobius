'use strict';
// 컨테이너 카운터 트리거(마이그레이션 026)를 실제 MySQL 에서 돌린다 (B안, 2026-12-17).
//
// 스텁과 SQLite 가 못 보는 것:
//   - mobiusdb.sql 을 넣으면 트리거가 서고 이력이 스위치를 켜는가 — mysql 클라이언트처럼 문장을 나눠 넣어도
//   - cnt.cni · cbs 가 bigint unsigned 라 0 밑으로 가는 순간 **트리거의 오류가 곧 그 DELETE 의 오류**가 된다
//   - 숨은 cin 의 정리(mobius/cin_window.js 의 purge)가 ri 로 한 건씩 지울 때 트리거가 내리고, 따로 내리지 않는가
//   - 트리거는 만들 때의 sql_mode 로 돈다 — 파일이 만든 것과 마이그레이션이 만든 것이 같은 모드인가

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
let f = null, sql = null, win = null, tap = null, mig = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a, conn) => p((cb) => f.db.run(f.db.raw(s, a || []), conn || f.conn, cb));
const quietly = async (fn) => { const q = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = q; } };

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    const ct = (extra && extra.ct) || '20261217T120000';
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct, lt: ct, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };

async function put_cin(pri, rn, cs, extra) {
    const ri = pri + '/' + rn;
    await p((cb) => sql.insert_cin(f.conn, base(ri, 4, Object.assign({ cnf: '', con: 'x'.repeat(cs), cs: cs }, extra || {})), cb));
    return ri;
}
async function counters(ri) {
    const c = (await raw('select cni, cbs from cnt where ri = ?', [ri]))[0];
    return [Number(c.cni), Number(c.cbs)];
}
async function children(pri) {
    return (await raw('select rn from lookup where pi = ? and ty = 4 order by rn', [pri])).map((r) => r.rn);
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    win = require(path.join(lane.ROOT, 'mobius', 'cin_window'));
    mig = require(path.join(lane.ROOT, 'migrations', '026-cnt-counter-triggers.js'));
    global.cnt_counter_trigger = undefined;
    await quietly(() => new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));

    // 큰 컨테이너 — 자식 3,000 건(트리거가 센다)
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/big', 3, CNT), cb));
    const rows = [];
    for (let i = 0; i < 3000; i++) {
        const sec = String(i % 60).padStart(2, '0'), min = String(Math.floor(i / 60) % 60).padStart(2, '0');
        rows.push(['/Mobius/big', '/Mobius/big/i' + String(i).padStart(4, '0'), '20170101T00' + min + sec, 'i' + i]);
    }
    for (let b = 0; b < rows.length; b += 500) {
        const chunk = rows.slice(b, b + 500);
        await raw('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values ' +
            chunk.map(() => "(?, ?, 4, ?, 0, ?, ?, '99991231T235959', '[]', '[]', '[]', '[]', ?, '', 2)").join(', '),
            [].concat(...chunk.map((r) => [r[0], r[1], r[2], r[3], r[2], 'sri-' + r[3]])));
        await raw('insert into cin (ri, pi, cr, cnf, cs, `or`, con) values ' + chunk.map(() => "(?, ?, 'Cowner', '', 2, '', 'vv')").join(', '),
            [].concat(...chunk.map((r) => [r[1], r[0]])));
    }
    await raw('analyze table lookup, cin, cnt');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

// MySQL 의 트리거 문장 — 029 의 둘(cin 삽입 · lookup 삭제 전). 026 · 028 의 문장은 스키마 파일에 없다
const mysqlTriggers = () => require(path.join(lane.ROOT, 'migrations', '029-counter-triggers-unify.js')).statements('mysql');

test('mobiusdb.sql 을 넣으면 트리거 둘이 서고, 이력이 스위치를 켠다', async () => {
    const t = await raw("select trigger_name n from information_schema.triggers where trigger_schema = database() order by 1");
    assert.deepStrictEqual(t.map((r) => r.n || r.N), ['cin_counter_del', 'cin_counter_ins']);
    assert.strictEqual(global.cnt_counter_trigger, true);
    assert.strictEqual(global.cin_insert_trigger, true);
});

test('mysql 클라이언트처럼 세미콜론으로 나눠 넣어도 트리거 문장이 온전하다 — DELIMITER 가 필요 없다', () => {
    const schema = fs.readFileSync(path.join(lane.ROOT, 'mobius', 'db', 'mobiusdb.sql'), 'utf8')
        .split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
    const parts = schema.split(';').map((s) => s.trim()).filter((s) => /^CREATE TRIGGER/i.test(s));
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    assert.deepStrictEqual(parts.map(norm), mysqlTriggers().map(norm));
});

test('3,000 건을 넣는 동안 트리거가 센 값이 실측과 같다', async () => {
    assert.deepStrictEqual(await counters('/Mobius/big'), [3000, 6000]);
});

test('지우는 경로마다 내려간다 — 단건 · 만료 · 배경 subtree(pi 일괄) · 정리의 ri 하나 삭제', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/paths', 3, CNT), cb));
    for (let i = 0; i < 6; i++) { await put_cin('/Mobius/paths', 'p' + i, i + 1, { ct: '20261217T12000' + i }); }
    await put_cin('/Mobius/paths', 'old', 10, { et: '20200101T000000', ct: '20261217T120009' });
    assert.deepStrictEqual(await counters('/Mobius/paths'), [7, 31]);
    await p((cb) => sql.delete_ri_lookup(f.conn, '/Mobius/paths/p0', cb));
    assert.deepStrictEqual(await counters('/Mobius/paths'), [6, 30]);
    await quietly(() => p((cb) => sql.delete_lookup_et(f.conn, '20210101T000000', 100, cb)));
    assert.deepStrictEqual(await counters('/Mobius/paths'), [5, 20]);
    // 정리(cin_window.purge)가 쓰는 ri 하나짜리 삭제 — p1 · p2
    for (const rn of ['p1', 'p2']) {
        assert.strictEqual(await p((cb) => sql.delete_cin_one(f.conn, '/Mobius/paths/' + rn, cb)), 1);
    }
    assert.deepStrictEqual(await children('/Mobius/paths'), ['p3', 'p4', 'p5']);
    assert.deepStrictEqual(await counters('/Mobius/paths'), [3, 15]);
    await quietly(() => new Promise((resolve) => sql.delete_lookup(f.conn, ['/Mobius/paths'], 0, {}, 0, resolve)));
    assert.deepStrictEqual(await counters('/Mobius/paths'), [0, 0]);
    assert.strictEqual((await raw("select count(*) n from cin where pi = '/Mobius/paths'"))[0].n, 0, 'cin 본문이 남았다');
});

test('unsigned — 저장값이 지울 몫보다 작아도 DELETE 가 실패하지 않고 0 에서 멈춘다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/floor', 3, CNT), cb));
    await put_cin('/Mobius/floor', 'a', 5);
    await raw("update cnt set cni = 0, cbs = 2 where ri = '/Mobius/floor'");
    await p((cb) => sql.delete_ri_lookup(f.conn, '/Mobius/floor/a', cb));
    assert.deepStrictEqual(await counters('/Mobius/floor'), [0, 0]);
});

// 지우는 문장은 ri 하나짜리다(2026-12-24) — 경계까지의 범위 DELETE 는 같은 초 생성과 교착해 정리가 쓰지 않는다
// (test/mysql/cin-hide 의 같은 초 시험).
test('cin_window.purge 는 스위치가 켜지면 숨은 것만 ri 로 지우고 카운터를 따로 내리지 않는다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/lim', 3, Object.assign({}, CNT, { mni: 2 })), cb));
    for (const [rn, ct] of [['a', '20261217T120001'], ['b', '20261217T120002'], ['c', '20261217T120003']]) {
        await put_cin('/Mobius/lim', rn, 4, { ct });
    }
    tap.seen.length = 0;
    const r = await p((cb) => win.purge(f.conn, '/Mobius/lim', {}, cb));
    assert.deepStrictEqual([r.deleted, r.done], [1, true]);
    assert.deepStrictEqual(await children('/Mobius/lim'), ['b', 'c']);
    assert.deepStrictEqual(await counters('/Mobius/lim'), [2, 8]);
    assert.ok(!tap.seen.some((s) => /update `cnt`/.test(s.sql)), '카운터를 따로 내렸다: ' + tap.seen.map((s) => s.sql).join(' | '));
    assert.ok(!tap.seen.some((s) => /^\s*delete\b[\s\S]*\border by\b/i.test(s.sql)), '범위 DELETE 로 지웠다: ' + tap.seen.map((s) => s.sql).join(' | '));
});

// 실측 문장의 계획 — 맞든 어긋났든 문장 하나이고, cin 커버링 인덱스를 한 번만 훑고 lookup 은 읽지 않는다.
// 카운터가 cin 행 수와 같아야 하므로(029) lookup 의 개수는 볼 까닭이 없다(그 값으로 교정을 미루던 판은 2026-12-22 에 걷었다).
const measure = async (ri, ms) => {
    tap.seen.length = 0;
    const m = sql.counter_drift(await p((cb) => sql.measure_cnt_counters(f.conn, ri, ms, cb)));
    const stmts = tap.seen.filter((s) => /`cnt`/.test(s.sql) && !/^\s*explain/i.test(s.sql)).map((s) => ({ sql: s.sql, bindings: s.bindings }));
    const plans = [];
    for (const s of stmts) { plans.push(await raw('explain ' + s.sql, s.bindings)); }
    return { m, stmts, plans };
};
const keys = (plan, table) => plan.filter((r) => r.table === table).map((r) => r.key + (/Using index/.test(String(r.Extra)) ? '' : ' (표를 읽는다)'));

test('실측: 맞는 컨테이너는 문장 하나 — cin 커버링 인덱스를 한 번만 훑는다', async () => {
    const r = await measure('/Mobius/big', 5000);
    assert.deepStrictEqual([r.m.nc, r.m.sc, r.m.cni, r.m.cbs, r.m.d_cni, r.m.d_cbs], [3000, 6000, 3000, 6000, 0, 0]);
    assert.strictEqual(r.stmts.length, 1, r.stmts.map((s) => s.sql).join(' | '));
    assert.deepStrictEqual(keys(r.plans[0], 'cin'), ['cin_ri_idx']);
    assert.deepStrictEqual(keys(r.plans[0], 'lookup'), []);
});

test('실측: 어긋난 컨테이너도 문장 하나 — 고아 lookup 행이 있어도 cin 만 세고 상한을 그대로 건다', async () => {
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values ('/Mobius/big', '/Mobius/big/orphan', 4, '20261217T000009', 0, 'orphan', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-big-orphan', 'cnt', 3)");
    await raw("update cnt set cni = 10, cbs = 1 where ri = '/Mobius/big'");
    try {
        const r = await measure('/Mobius/big', 5000);
        assert.deepStrictEqual([r.m.nc, r.m.d_cni, r.m.d_cbs], [3000, 2990, 5999]);
        assert.strictEqual(r.stmts.length, 1, r.stmts.map((s) => s.sql).join(' | '));
        assert.deepStrictEqual(keys(r.plans[0], 'cin'), ['cin_ri_idx']);
        assert.deepStrictEqual(keys(r.plans[0], 'lookup'), []);
        assert.match(r.stmts[0].sql, /MAX_EXECUTION_TIME\(5000\)/);
    } finally { await raw("delete from lookup where ri = '/Mobius/big/orphan'"); }
});

test('정합은 어긋난 만큼만 상대로 고친다 — 실제 MySQL', async () => {
    await raw("update cnt set cni = 10, cbs = 1 where ri = '/Mobius/big'");
    await quietly(() => p((cb) => sql.reconcile_cnt_counters(f.conn, { limit: 100, budgetMs: 20000, aggTimeoutMs: 10000, maxCni: 1e9, cursor: null }, cb)));
    assert.deepStrictEqual(await counters('/Mobius/big'), [3000, 6000]);
});

test('unsigned — 상대 보정이 빼는 몫이 저장값보다 커도 문장이 실패하지 않고 0 에서 멈춘다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/adj', 3, CNT), cb));
    await put_cin('/Mobius/adj', 'a', 2);
    await p((cb) => sql.adjust_cnt_counters(f.conn, '/Mobius/adj', -5, -9, cb));
    assert.deepStrictEqual(await counters('/Mobius/adj'), [0, 0]);
});

test('026 → 028 → 029: 트리거가 없는 DB 에 차례로 만든다 — 파일이 만든 것과 같은 sql_mode 로', async () => {
    const before = await raw("select trigger_name n, sql_mode m from information_schema.triggers where trigger_schema = database() order by 1");
    await raw('drop trigger if exists cin_counter_ins');
    await raw('drop trigger if exists lookup_cin_counter_ins');
    await raw('drop trigger if exists lookup_cin_counter_del');
    await raw('drop trigger if exists cin_counter_del');
    const ctx = { db: f.db, conn: f.conn, backend: 'mysql' };
    const mig28 = require(path.join(lane.ROOT, 'migrations', '028-cin-counter-trigger.js'));
    const mig29 = require(path.join(lane.ROOT, 'migrations', '029-counter-triggers-unify.js'));
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /만든다/);
    await quietly(() => p((cb) => mig.up(ctx, cb)));
    await p((cb) => f.db.resetSession(f.conn, cb));
    const mid = await raw("select trigger_name n from information_schema.triggers where trigger_schema = database() order by 1");
    assert.deepStrictEqual(mid.map((r) => r.n || r.N), ['lookup_cin_counter_del', 'lookup_cin_counter_ins']);
    assert.match(await p((cb) => mig28.inspect(ctx, cb)), /만들고 lookup_cin_counter_ins 를 지운다/);
    await quietly(() => p((cb) => mig28.up(ctx, cb)));
    await p((cb) => f.db.resetSession(f.conn, cb));
    const mid2 = await raw("select trigger_name n from information_schema.triggers where trigger_schema = database() order by 1");
    assert.deepStrictEqual(mid2.map((r) => r.n || r.N), ['cin_counter_ins', 'lookup_cin_counter_del']);
    assert.doesNotMatch(await p((cb) => mig29.inspect(ctx, cb)), /이미/);
    await quietly(() => p((cb) => mig29.up(ctx, cb)));
    await p((cb) => f.db.resetSession(f.conn, cb));
    const after = await raw("select trigger_name n, sql_mode m, action_timing t, action_statement a from information_schema.triggers where trigger_schema = database() order by 1");
    assert.deepStrictEqual(after.map((r) => r.n || r.N), ['cin_counter_del', 'cin_counter_ins']);
    assert.deepStrictEqual(after.map((r) => r.t || r.T), ['BEFORE', 'AFTER']);
    assert.match(String(after[1].a || after[1].A), /STRAIGHT_JOIN/i, '삽입 트리거가 부모 lookup 을 먼저 잠그지 않는다');
    assert.deepStrictEqual(after.map((r) => r.m || r.M), before.map((r) => r.m || r.M),
        '파일이 만든 트리거와 마이그레이션이 만든 트리거의 sql_mode 가 다르다');
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/mig', 3, CNT), cb));
    await put_cin('/Mobius/mig', 'a', 3);
    assert.deepStrictEqual(await counters('/Mobius/mig'), [1, 3]);
    // 다시 돌려도 그대로다 — 026 · 028 은 029 가 바꾼 것을 할 일로 보지 않는다
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /이미/);
    assert.match(await p((cb) => mig28.inspect(ctx, cb)), /이미/);
    assert.match(await p((cb) => mig29.inspect(ctx, cb)), /이미/);
    await quietly(() => p((cb) => mig29.up(ctx, cb)));
    await p((cb) => f.db.resetSession(f.conn, cb));
    const again = await raw("select trigger_name n from information_schema.triggers where trigger_schema = database() order by 1");
    assert.deepStrictEqual(again.map((r) => r.n || r.N), ['cin_counter_del', 'cin_counter_ins']);
});
