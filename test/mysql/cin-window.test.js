'use strict';
// 한도(mni · mbs) 밖 cin 의 숨김과 정리(mobius/cin_window.js)를 실제 MySQL 에서 돌린다 (2026-12-18).
//
// 스텁과 SQLite 가 못 보는 것:
//   - 경계를 찾는 질의가 자식 수와 상관없이 (pi, ty, ct) 인덱스로 n 건만 읽는가 — 양쪽 끝 모두, 열쇠(ct, ri)로 쪽을
//     넘길 때도. filesort 로 떨어지면 넘은 컨테이너의 조회마다 자식 전부를 읽는다(배포에 593만 건짜리 컨테이너가 있다)
//   - 경계 이하를 지우는 한 문장이 INDEX 힌트로 정렬 없이 앞의 몇 행만 읽는가
//   - 정리가 지운 뒤 cin 본문이 FK 로 따라 지워지고 카운터는 트리거만 내리는가(앱이 따로 내리지 않는다)
//   - MySQL 이 숫자 컬럼을 수로 돌려줄 때(SQLite 는 TEXT) 경계 계산이 같은가
//
// mobiusdb.sql 을 넣으면 카운터 트리거(026)와 그 이력이 함께 선다 — 배포와 같게 스위치를 켜고 돈다.
// 스위치가 꺼진 갈래(앱이 세는 것)는 test/cin-window 가 SQLite 로 본다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
let f = null, sql = null, win = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    const ct = (extra && extra.ct) || '20261218T120000';
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct, lt: ct, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };

// 요청 경로와 같은 순서 — cin 을 넣고(트리거가 cni · cbs 를 올린다) 부모를 갱신한다(스위치가 켜져 있어 st 만)
async function put_cin(pri, rn, con, ct) {
    const ri = pri + '/' + rn;
    await p((cb) => sql.insert_cin(f.conn, base(ri, 4, Object.assign({ cnf: '', con: con, cs: Buffer.byteLength(con) }, ct ? { ct: ct } : {})), cb));
    await p((cb) => sql.update_parent_counters(f.conn, pri, Buffer.byteLength(con), cb));
    return ri;
}
async function counters(ri) {
    const c = (await raw('select cni, cbs from cnt where ri = ?', [ri]))[0];
    return [Number(c.cni), Number(c.cbs)];
}
async function lookup_row(ri) {
    return (await raw('select * from lookup where ri = ?', [ri]))[0];
}
// 요청 대상 행처럼 — lookup 행에 컨테이너의 카운터와 한도를 붙인다(app.js 의 targetObject 와 같은 키)
async function cnt_row(ri) {
    return (await raw('select l.*, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [ri]))[0];
}
// 마지막으로 기록된 lookup 질의의 계획 — (pi, ty, ct) 인덱스를 정렬 없이 타야 한다
async function plan_of(re) {
    const hit = tap.seen.filter((s) => re.test(s.sql)).pop();
    assert.ok(hit, '질의가 기록되지 않았다: ' + re);
    return raw('explain ' + hit.sql, hit.bindings);
}
function on_index(plan, table) {
    const l = plan.find((r) => r.table === (table || 'lookup'));
    assert.ok(l, JSON.stringify(plan));
    assert.notStrictEqual(l.type, 'ALL', JSON.stringify(plan));
    assert.match(String(l.key), /idx_lookup_pi_ty_ct/, JSON.stringify(plan));
    assert.doesNotMatch(String(l.Extra), /filesort/i, '정렬이 filesort 다 — 자식 전부를 읽는다: ' + JSON.stringify(plan));
}
async function handler_reads(fn) {
    await raw('flush status');
    await fn();
    const st = await raw("show session status where variable_name like 'Handler_read%' or variable_name = 'Sort_rows'");
    return st.reduce((s, r) => s + Number(r.Value), 0);
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    win = require(path.join(lane.ROOT, 'mobius', 'cin_window'));
    global.cnt_counter_trigger = undefined;
    const q = console.log; console.log = () => {};
    try { await new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)); } finally { console.log = q; }
    assert.strictEqual(global.cnt_counter_trigger, true, '스키마를 넣었는데 카운터 트리거 스위치가 꺼져 있다');
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));

    // 큰 컨테이너 — 자식 3,000 건(한도 3,000), 그 옆에 다른 컨테이너(같은 인덱스 범위를 나눠 쓴다)
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/big', 3, Object.assign({}, CNT, { mni: 3000 })), cb));
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/big2', 3, CNT), cb));
    const rows = [];
    for (let i = 0; i < 3000; i++) {
        const sec = String(i % 60).padStart(2, '0'), min = String(Math.floor(i / 60) % 60).padStart(2, '0');
        rows.push(['/Mobius/big', '/Mobius/big/i' + String(i).padStart(4, '0'), '20170101T00' + min + sec, 'i' + i]);
    }
    for (let b = 0; b < rows.length; b += 500) {
        const chunk = rows.slice(b, b + 500);
        await raw('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values ' +
            chunk.map(() => "(?, ?, 4, ?, 0, ?, ?, '99991231T235959', '[]', '[]', '[]', '[]', ?, '', 1)").join(', '),
            [].concat(...chunk.map((r) => [r[0], r[1], r[2], r[3], r[2], 'sri-' + r[3]])));
        await raw('insert into cin (ri, pi, cr, cnf, cs, `or`, con) values ' + chunk.map(() => "(?, ?, 'Cowner', '', 1, '', 'v')").join(', '),
            [].concat(...chunk.map((r) => [r[1], r[0]])));
    }
    assert.deepStrictEqual(await counters('/Mobius/big'), [3000, 3000], '트리거가 3,000 건을 세지 않았다');
    for (let i = 0; i < 50; i++) { await put_cin('/Mobius/big2', 'j' + i, 'v'); }
    await raw('analyze table lookup, cin, cnt');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('3,000 건 컨테이너가 한도를 하나 넘으면 생성은 지우지 않고 가장 오래된 것이 숨는다', async () => {
    const ri = await put_cin('/Mobius/big', 'new1', 'v', '20261218T120000');
    assert.deepStrictEqual(await counters('/Mobius/big'), [3001, 3001]);
    assert.strictEqual(await p((cb) => win.target_hidden(f.conn, null, cb)), false);
    assert.strictEqual(await p(async (cb) => win.target_hidden(f.conn, await lookup_row('/Mobius/big/i0000'), cb)), true);
    assert.strictEqual(await p(async (cb) => win.target_hidden(f.conn, await lookup_row('/Mobius/big/i0001'), cb)), false);
    assert.strictEqual(await p(async (cb) => win.target_hidden(f.conn, await lookup_row(ri), cb)), false);
});

test('오래된 쪽 경계는 (pi, ty, ct) 인덱스를 정렬 없이 타고 3,000 건을 훑지 않는다', async () => {
    tap.seen.length = 0;
    const w = await p((cb) => win.window(f.conn, '/Mobius/big', cb));
    assert.strictEqual(w.ri, '/Mobius/big/i0000');
    assert.deepStrictEqual([w.cni, w.cbs], [3000, 3000]);
    on_index(await plan_of(/from `lookup` where/));
    const reads = await handler_reads(() => p((cb) => win.window(f.conn, '/Mobius/big', cb)));
    assert.ok(reads < 50, '핸들러 읽기 · 정렬 ' + reads + '건');
});

test('새 쪽 경계(mni 를 낮춘 큰 컨테이너)도 인덱스로 보이는 만큼만 읽는다 — 열쇠로 쪽을 넘길 때도', async () => {
    await raw("update cnt set mni = 3 where ri = '/Mobius/big'");
    try {
        tap.seen.length = 0;
        const w = await p((cb) => win.window(f.conn, '/Mobius/big', cb));
        assert.strictEqual(w.ri, '/Mobius/big/i2997', '보이는 셋은 new1 · i2999 · i2998 이다');
        assert.deepStrictEqual([w.cni, w.cbs], [3, 3]);
        on_index(await plan_of(/from `lookup` where/));
        const reads = await handler_reads(() => p((cb) => win.window(f.conn, '/Mobius/big', cb)));
        assert.ok(reads < 50, '핸들러 읽기 · 정렬 ' + reads + '건');

        // 두 번째 쪽의 모양(열쇠 다음) — ct < ? or (ct = ? and ri < ?) 가 범위로 읽히는가
        tap.seen.length = 0;
        const newest = await lookup_row('/Mobius/big/i2999');
        await p((cb) => sql.select_cin_side(f.conn, '/Mobius/big', 'desc', { ct: newest.ct, ri: newest.ri }, 2, cb));
        on_index(await plan_of(/from `lookup` where/));
    } finally { await raw("update cnt set mni = 3000 where ri = '/Mobius/big'"); }
});

test('la 는 경계를 구하지 않는다 · ol 은 경계 다음을 인덱스로 읽는다', async () => {
    const parent = await cnt_row('/Mobius/big');
    let out = [];
    tap.seen.length = 0;
    await p((cb) => win.select_latest(f.conn, parent, out, (code) => cb(code === '200' ? null : true, code)));
    assert.deepStrictEqual(out.map((r) => r.rn), ['new1']);
    assert.ok(!tap.seen.some((s) => /`ct` [<>]/.test(s.sql)), 'la 가 경계를 구했다');

    out = [];
    tap.seen.length = 0;
    await p((cb) => win.select_oldest(f.conn, parent, out, (code) => cb(code === '200' ? null : true, code)));
    assert.deepStrictEqual(out.map((r) => r.rn), ['i1']);
    const plan = await plan_of(/`ct` > \?/);
    const inner = plan.find((r) => r.table === 'lookup' || /derived/.test(String(r.table)));
    assert.ok(inner && inner.type !== 'ALL', JSON.stringify(plan));
    assert.ok(!plan.some((r) => /filesort/i.test(String(r.Extra))), 'ol 이 정렬한다: ' + JSON.stringify(plan));
});

test('컨테이너 표현과 discovery 결과 — MySQL 이 주는 수로도 같은 경계다', async () => {
    const row = await cnt_row('/Mobius/big');
    await p((cb) => win.present(f.conn, row, cb));
    assert.deepStrictEqual([row.cni, row.cbs], [3000, 3000]);

    const found = {};
    for (const ri of ['/Mobius/big/i0000', '/Mobius/big/i0001', '/Mobius/big2/j0']) { found[ri] = await lookup_row(ri); }
    tap.seen.length = 0;
    await p((cb) => win.filter_found(f.conn, found, false, cb));
    assert.deepStrictEqual(Object.keys(found), ['/Mobius/big/i0001', '/Mobius/big2/j0']);
    // 부모의 카운터와 숨김 경계(cnt_hide LEFT JOIN)를 한 질의로 — cnt 는 PK 로 읽는다
    const IN = /from `cnt` left join `cnt_hide` on `cnt_hide`\.`ri` = `cnt`\.`ri` where `cnt`\.`ri` in/;
    const hit = tap.seen.filter((s) => IN.test(s.sql));
    assert.strictEqual(hit.length, 1, '부모 카운터를 한 질의로 읽지 않았다');
    const plan = await plan_of(IN);
    const c = plan.find((r) => r.table === 'cnt'), h = plan.find((r) => r.table === 'cnt_hide');
    assert.ok(c && c.type !== 'ALL', '풀스캔: ' + JSON.stringify(plan));
    // cnt_hide 는 PK(eq_ref)다. 행이 거의 없으면(추정 1행 이하) 옵티마이저가 해시 조인으로 통째로 읽는데 그것도 그 몇 행이다
    // (로컬 8.0 실측 2026-12-24: 0 · 1행은 ALL, 10 · 100 · 1,000행은 eq_ref/PRIMARY). 이 시험 DB 의 cnt_hide 는 비어 있다.
    assert.ok(h && (h.type === 'eq_ref' || Number(h.rows) <= 1), 'cnt_hide 를 PK 로 읽지 않는다: ' + JSON.stringify(plan));
});

test('경계 확인 한 문장은 cnt PK 와 (pi, ty, ct) 인덱스만 읽는다', async () => {
    const w = await p((cb) => win.window(f.conn, '/Mobius/big', cb));
    tap.seen.length = 0;
    const s = (await p((cb) => sql.select_cin_upto_stats(f.conn, '/Mobius/big', w, cb)))[0];
    assert.deepStrictEqual([Number(s.cni), Number(s.n_le), Number(s.s_le)], [3001, 1, 1]);
    const plan = await plan_of(/from `cnt`/);
    plan.forEach((r) => assert.notStrictEqual(r.type, 'ALL', '풀스캔: ' + JSON.stringify(plan)));
    const lk = plan.filter((r) => r.table === 'lookup');
    assert.ok(lk.length > 0 && lk.every((r) => /idx_lookup_pi_ty_ct/.test(String(r.key))), JSON.stringify(plan));
});

test('경계 이하를 지우는 한 문장은 INDEX 힌트로 정렬 없이 앞의 몇 행만 읽는다', async () => {
    const w = await lookup_row('/Mobius/big/i0009');
    const stmt = f.db.deleteCinUpTo('/Mobius/big', w.ct, w.ri, 1).toSQL();
    const native = stmt.toNative ? stmt.toNative() : stmt;
    on_index(await raw('explain ' + native.sql, native.bindings));
});

test('purge — 숨은 것만 지우고, cin 본문도 지우고, 카운터는 트리거만 내린다', async () => {
    await raw("update cnt set mni = 2990 where ri = '/Mobius/big'");
    tap.seen.length = 0;
    const r = await p((cb) => win.purge(f.conn, '/Mobius/big', {}, cb));
    assert.deepStrictEqual([r.deleted, r.done], [11, true]);
    assert.deepStrictEqual(await counters('/Mobius/big'), [2990, 2990]);
    assert.strictEqual((await raw("select count(*) n from cin where pi = '/Mobius/big'"))[0].n, 2990, 'cin 본문이 남았다 — FK 연쇄가 없다');
    assert.strictEqual((await raw("select count(*) n from lookup where ri = '/Mobius/big/i0010'"))[0].n, 0);
    assert.strictEqual((await raw("select count(*) n from lookup where ri = '/Mobius/big/i0011'"))[0].n, 1, '보이는 cin 을 지웠다');
    assert.ok(!tap.seen.some((s) => /update `cnt`/.test(s.sql)), '카운터를 따로 내렸다: ' + tap.seen.map((s) => s.sql).join(' | '));
    assert.strictEqual(await p((cb) => win.window(f.conn, '/Mobius/big', cb)), null);
});

test('크기 한도(ATS DMR_CRE_008) — 8바이트 둘에 mbs 10 이면 첫 것이 숨고, 정리하면 카운터가 맞는다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/small', 3, Object.assign({}, CNT, { mbs: 10 })), cb));
    const a = await put_cin('/Mobius/small', 'a', 'Content1', '20261218T120001');
    await put_cin('/Mobius/small', 'b', 'Content2', '20261218T120002');
    assert.strictEqual(await p(async (cb) => win.target_hidden(f.conn, await lookup_row(a), cb)), true);
    const r = await p((cb) => win.purge(f.conn, '/Mobius/small', {}, cb));
    assert.strictEqual(r.deleted, 1);
    assert.deepStrictEqual((await raw("select rn from lookup where pi = '/Mobius/small' and ty = 4")).map((x) => x.rn), ['b']);
    assert.deepStrictEqual(await counters('/Mobius/small'), [1, 8]);
});
