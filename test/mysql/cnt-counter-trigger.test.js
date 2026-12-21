'use strict';
// 컨테이너 카운터 트리거(마이그레이션 026)를 실제 MySQL 에서 돌린다 (B안, 2026-12-17).
//
// 스텁과 SQLite 가 못 보는 것:
//   - mobiusdb.sql 을 넣으면 트리거가 서고 이력이 스위치를 켜는가 — mysql 클라이언트처럼 문장을 나눠 넣어도
//   - cnt.cni · cbs 가 bigint unsigned 라 0 밑으로 가는 순간 **트리거의 오류가 곧 그 DELETE 의 오류**가 된다
//   - 경계 이하를 지우는 DELETE ... ORDER BY ct, ri LIMIT k 가 (pi, ty, ct) 인덱스를 정렬 없이 타는가(배포에 593만 건짜리
//     컨테이너) — 한도 밖 cin 을 지우는 문장이다(mobius/cin_window.js 의 purge)
//   - 두 커넥션이 같은 경계 이하를 지우려 하면 뒤 커넥션이 기다렸다가 **다음 행**을 지우는가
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

test('지우는 경로마다 내려간다 — 단건 · 만료 · 배경 subtree(pi 일괄) · 한 문장 삭제', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/paths', 3, CNT), cb));
    for (let i = 0; i < 6; i++) { await put_cin('/Mobius/paths', 'p' + i, i + 1, { ct: '20261217T12000' + i }); }
    await put_cin('/Mobius/paths', 'old', 10, { et: '20200101T000000', ct: '20261217T120009' });
    assert.deepStrictEqual(await counters('/Mobius/paths'), [7, 31]);
    await p((cb) => sql.delete_ri_lookup(f.conn, '/Mobius/paths/p0', cb));
    assert.deepStrictEqual(await counters('/Mobius/paths'), [6, 30]);
    await quietly(() => p((cb) => sql.delete_lookup_et(f.conn, '20210101T000000', 100, cb)));
    assert.deepStrictEqual(await counters('/Mobius/paths'), [5, 20]);
    // 경계 p2 이하만 — 열 건을 달라고 해도 둘(p1 · p2)에서 멈춘다
    assert.strictEqual(await p((cb) => sql.delete_cin_upto(f.conn, '/Mobius/paths', { ct: '20261217T120002', ri: '/Mobius/paths/p2' }, 10, cb)), 2);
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

// 큰 컨테이너의 경계 — i0009 이하(열 건)
const BIG_W = { ct: '20170101T000009', ri: '/Mobius/big/i0009' };

test('한 문장 삭제는 (pi, ty, ct) 인덱스를 정렬 없이 타고, 3,000 건을 훑지 않는다', async () => {
    const stmt = f.db.deleteCinUpTo('/Mobius/big', BIG_W.ct, BIG_W.ri, 1).toSQL();
    const native = stmt.toNative ? stmt.toNative() : stmt;
    const plan = await raw('explain ' + native.sql, native.bindings);
    const l = plan.find((r) => r.table === 'lookup');
    assert.ok(l, JSON.stringify(plan));
    assert.match(String(l.key), /idx_lookup_pi_ty_ct/, JSON.stringify(plan));
    assert.doesNotMatch(String(l.Extra), /filesort/i, '정렬이 filesort 다 — 자식 전부를 읽는다: ' + JSON.stringify(plan));

    await raw('flush status');
    assert.strictEqual(await p((cb) => sql.delete_cin_upto(f.conn, '/Mobius/big', BIG_W, 1, cb)), 1);
    const st = await raw("show session status where variable_name like 'Handler_read%' or variable_name = 'Sort_rows'");
    const total = st.reduce((s, r) => s + Number(r.Value), 0);
    assert.ok(total < 50, '핸들러 읽기 · 정렬 ' + total + '건 — ' + JSON.stringify(st));
    assert.deepStrictEqual(await counters('/Mobius/big'), [2999, 5998]);
});

test('작은 컨테이너(자식 30건)에서도 한 문장 삭제는 레코드 둘만 잠근다 — 힌트 없으면 PRIMARY + 정렬로 전부 잠근다', async () => {
    // 2026-12-17 로컬 8.0.45 실측: 힌트 없는 DELETE 는 30 · 150 · 3,000 건 모두 PRIMARY + filesort 로 자식 전부(+2)를 잠갔다.
    // 같은 컨테이너에 동시에 쓰는 요청이 모두 그 잠금을 기다린다. 큰 컨테이너만 보면 크기에 따라 갈리는 계획을 놓친다.
    const pri = '/Mobius/small30';
    await p((cb) => sql.insert_cnt(f.conn, base(pri, 3, CNT), cb));
    for (let i = 0; i < 30; i++) { await put_cin(pri, 's' + String(i).padStart(2, '0'), 1, { ct: '20261217T1200' + String(i).padStart(2, '0') }); }
    await raw('analyze table lookup');
    const w = { ct: '20261217T120001', ri: pri + '/s01' };
    const stmt = f.db.deleteCinUpTo(pri, w.ct, w.ri, 1).toSQL();
    const native = stmt.toNative ? stmt.toNative() : stmt;
    const l = (await raw('explain ' + native.sql, native.bindings)).find((r) => r.table === 'lookup');
    assert.match(String(l.key), /idx_lookup_pi_ty_ct/, JSON.stringify(l));
    assert.doesNotMatch(String(l.Extra), /filesort/i, JSON.stringify(l));
    await raw('start transaction');
    try {
        assert.strictEqual(await p((cb) => sql.delete_cin_upto(f.conn, pri, w, 1, cb)), 1);
        const locks = (await raw("select count(*) n from performance_schema.data_locks where object_schema = database() and object_name = 'lookup' and lock_type = 'RECORD'"))[0].n;
        assert.ok(Number(locks) <= 4, 'lookup 레코드 잠금 ' + locks + '개 — 자식을 훑으며 잠갔다');
    } finally { await raw('rollback'); }
    assert.deepStrictEqual(await counters(pri), [30, 30], '되돌린 삭제가 카운터에 남았다');
});

test('두 커넥션이 같은 경계 이하를 지우려 하면 뒤 커넥션은 기다렸다가 다음 행을 지운다', async () => {
    const other = await new Promise((res, rej) => f.db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error(code)))));
    try {
        const before = (await raw("select rn from lookup where pi = '/Mobius/big' and ty = 4 order by ct, ri limit 2")).map((r) => r.rn);
        await raw('start transaction', [], other);
        assert.strictEqual(await p((cb) => sql.delete_cin_upto(other, '/Mobius/big', BIG_W, 1, cb)), 1);
        // 앞 커넥션이 잠금을 쥔 채로 — 뒤 커넥션의 같은 문장은 기다린다
        const second = p((cb) => sql.delete_cin_upto(f.conn, '/Mobius/big', BIG_W, 1, cb));
        await new Promise((r) => setTimeout(r, 200));
        await raw('commit', [], other);
        assert.strictEqual(await second, 1, '뒤 커넥션이 0건 — 다시 읽어야 하는 꼴이다');
        for (const rn of before) {
            assert.strictEqual((await raw("select count(*) n from lookup where pi = '/Mobius/big' and rn = ?", [rn]))[0].n, 0, rn + ' 가 남았다');
        }
        assert.deepStrictEqual(await counters('/Mobius/big'), [2997, 5994]);
    } finally { f.db.release(other); }
});

test('cin_window.purge 는 스위치가 켜지면 숨은 것만 한 문장으로 지우고 카운터를 따로 내리지 않는다', async () => {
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
});

// 실측 문장의 계획. 맞는 컨테이너는 cin 커버링 인덱스를 한 번만 훑고, 어긋난 것만 lookup 까지 같은 스냅숏으로 다시 잰다.
// lookup 은 (pi, ty, ct) 를 강제한다 — 두면 옵티마이저가 PRIMARY 를 골라 행 전체가 든 페이지를 읽는다(배포 실측).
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
    assert.deepStrictEqual([r.m.nc, r.m.sc, r.m.cni, r.m.cbs, r.m.d_cni, r.m.d_cbs, r.m.busy], [2997, 5994, 2997, 5994, 0, 0, false]);
    assert.strictEqual(r.stmts.length, 1, r.stmts.map((s) => s.sql).join(' | '));
    assert.deepStrictEqual(keys(r.plans[0], 'cin'), ['cin_ri_idx']);
    assert.deepStrictEqual(keys(r.plans[0], 'lookup'), []);
});

test('실측: 어긋난 컨테이너는 lookup 을 (pi, ty, ct) 인덱스로만 세고 cin 은 한 번만 훑는다', async () => {
    await raw("update cnt set cni = 10, cbs = 1 where ri = '/Mobius/big'");
    const r = await measure('/Mobius/big', 5000);
    assert.deepStrictEqual([r.m.nl, r.m.nc, r.m.d_cni, r.m.d_cbs, r.m.busy], [2997, 2997, 2987, 5993, false]);
    assert.strictEqual(r.stmts.length, 2, r.stmts.map((s) => s.sql).join(' | '));
    assert.deepStrictEqual(keys(r.plans[1], 'cin'), ['cin_ri_idx']);
    assert.deepStrictEqual(keys(r.plans[1], 'lookup'), ['idx_lookup_pi_ty_ct']);
    // 이 규모(3,000건)에서는 옵티마이저가 스스로 이 인덱스를 고른다. PRIMARY 로 뒤집히는 것은 배포 규모라 문장을 본다.
    assert.match(r.stmts[1].sql, /lookup force index \(idx_lookup_pi_ty_ct\)/);
});

test('실측: 상한은 두 문장을 합친 것이다 — 뒤 문장은 남은 시간만, 다 썼어도 상한 없이 나가지 않는다', async () => {
    // 앞 테스트가 /Mobius/big 을 어긋난 채로 두었다
    const orig = f.db.run;
    const caps = async (cap, wait) => {
        const seen = [];
        f.db.run = function (qb, c, cb, opts) {
            const m = /MAX_EXECUTION_TIME\((\d+)\)/.exec(qb.toString());
            seen.push(m ? Number(m[1]) : null);
            return orig.call(f.db, qb, c, (e, r) => setTimeout(() => cb(e, r), wait), opts);
        };
        try { await new Promise((res) => sql.measure_cnt_counters(f.conn, '/Mobius/big', cap, () => res())); }
        finally { f.db.run = orig; }
        return seen;
    };
    const some = await caps(5000, 60);
    assert.strictEqual(some.length, 2);
    assert.strictEqual(some[0], 5000);
    assert.ok(some[1] > 0 && some[1] <= 4945, '뒤 문장의 상한이 ' + some[1] + 'ms 다');
    const none = await caps(400, 450);
    assert.deepStrictEqual(none, [400, 1], 'MAX_EXECUTION_TIME(0) 은 상한이 없다는 뜻이다');
});

test('정합은 어긋난 만큼만 상대로 고친다 — 실제 MySQL', async () => {
    await raw("update cnt set cni = 10, cbs = 1 where ri = '/Mobius/big'");
    await quietly(() => p((cb) => sql.reconcile_cnt_counters(f.conn, { limit: 100, budgetMs: 20000, aggTimeoutMs: 10000, maxCni: 1e9, cursor: null }, cb)));
    assert.deepStrictEqual(await counters('/Mobius/big'), [2997, 5994]);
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
