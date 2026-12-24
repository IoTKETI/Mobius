'use strict';
// 숨김 경계 b(표 cnt_hide, migrations/031)를 실제 MySQL 에서 돌린다 (2026-12-24). test/cin-hide · test/cin-hide-model(SQLite)의 짝이다.
//
// 스텁과 SQLite 가 못 보는 것:
//   - 새 문장을 MySQL 이 실제로 받는가 — upsert(ON DUPLICATE KEY UPDATE) · hn · hb 감산의 0 바닥(bigint unsigned 라 음수가 되는
//     순간 문장이 실패한다) · 지우기 · lookup 행 잠금(FOR UPDATE) · 스윕의 경계 목록 · 여럿 읽기
//   - 계획 — 경계를 같이 읽는 질의가 cnt · cnt_hide 를 PK 로 읽고, b 로 자르는 경계 질의가 (pi, ty, ct) 인덱스를 정렬 없이 타는가.
//     cnt_hide 는 행이 거의 없으면 옵티마이저가 해시 조인으로 통째로 읽는다(로컬 8.0 실측 0 · 1행은 ALL, 10행부터 eq_ref) — 그래서
//     계획을 보기 전에 경계 행을 30개 심는다. 운영에서는 이 표가 보통 비어 있다
//   - 잠금 — freeze 가 컨테이너 lookup 행을 배타로 잠가, 경계를 구하고 쓰는 동안 같은 컨테이너의 cin 생성(029 의 트리거가 그 행을
//     잠근다)이 기다리는가
//   - 동시 — 생성 · 보이는 cin 삭제 · 한도 PUT · 스윕 조각 · 컨테이너 삭제를 연결 여럿으로 겹쳐도 교착이 없고, 끝난 뒤 카운터가 실제
//     행과 같고 hn · hb 가 b 이하에 남은 실제 행과 같은가. 같은 초(같은 ct)에 이름 순서가 섞인 생성을 한도 1 컨테이너에 넣으면서 2단계
//     조각을 돌리는 갈래를 함께 둔다 — 조각이 범위 DELETE 로 지우던 때 여기서 교착이 났다(그 시험의 머리말)
//   - 스윕 1단계 — 조각마다 hn · hb 를 지운 만큼 줄이고 b 이하를 다 지우면 경계 행을 지우는가(조각 여럿). 고아 lookup 행(cin 행 없음)은
//     지우되 hn · hb 와 카운터에서 세지 않는가(029 의 삭제 트리거는 cin 행이 있는 행만 뺀다)
//   - DELETE …/ol 과 생성이 겹칠 때 — 잠금 안에서 다시 본 대상이 숨었으면 404-1 이고 아무것도 지우지 않으며, 숨었던 cin 이 다시
//     보이지 않는가
// 교착은 재시도로 덮지 않는다 — 문장마다 드라이버 오류를 기록하고, 하나라도 있으면 그 문장과 InnoDB 의 마지막 교착 기록을 낸다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(path.join(lane.ROOT, 'mobius', 'sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const BIG = 3153600000;
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: BIG, mia: 0, mni: BIG };
let f = null, sql = null, win = null, resource = null, adapter = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a, conn) => p((cb) => f.db.run(f.db.raw(s, a || []), conn || f.conn, cb));
const borrow = () => new Promise((res, rej) => f.db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error(code)))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const copy = (o) => JSON.parse(JSON.stringify(o));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    const ct = (extra && extra.ct) || '20261224T000000';
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct, lt: ct, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
async function make_cnt(ri, mni) {
    await p((cb) => sql.insert_cnt(f.conn, base(ri, 3, Object.assign({}, CNT, { mni: mni })), cb));
    return ri;
}

// ct — n 초 뒤(2026-12-24 00:00:00 부터)
const T0 = Date.UTC(2026, 11, 24, 0, 0, 0);
const stamp = (n) => new Date(T0 + n * 1000).toISOString().replace(/[-:]/g, '').slice(0, 15);
let seq = 0;

// ── 요청 경로 그대로 — 생성 · 갱신 · 삭제는 resource 의 연산, 대상 행은 대상 조회(select_resource_from_url + makeObject) ──
function create(conn, pri, rn, ct, cs) {
    const request = {
        rootnm: 'cin', ty: '4', db_connection: conn, targetObject: { cnt: { ri: pri, ty: 3, st: 0 } },
        resourceObj: { cin: {
            pi: pri, ri: pri + '/' + rn, ty: 4, ct: ct, st: 0, rn: rn, lt: ct, et: '20991231T235959',
            acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate('4-'), spi: '', cr: 'Cowner', cnf: '', cs: cs, or: '', con: 'x'.repeat(cs)
        } }
    };
    return new Promise((resolve) => resource._create_action(request, resolve));
}
async function target(ri, conn) {
    const rows = await p((cb) => sql.select_resource_from_url(conn || f.conn, ri, null, cb));
    if (!rows || !rows.length) { return null; }
    const row = copy(rows[0]);
    global.makeObject(row);
    return row;
}
async function put_mni(conn, ri, mni) {
    const row = await target(ri, conn);
    if (!row) { return 'gone'; }
    const request = { ty: '3', rootnm: 'cnt', db_connection: conn, targetObject: { cnt: copy(row) },
        resourceObj: { cnt: Object.assign(row, { mni: String(mni) }) }, pc: { cnt: { mni: mni } } };
    return new Promise((resolve) => resource._update_action(request, resolve));
}
// cin DELETE — 지웠으면 예약된 자손 정리(resource.js 의 delete_descendants_background)가 "deleted N resource(s) of <ri>" 한 줄을
// 남긴다. 그 줄은 아래 콘솔 걸이가 삼키고 센다.
function del(conn, row) {
    return new Promise((resolve) => resource._delete_action({ db_connection: conn, resourceObj: { cin: row } }, (code) => {
        if (code === '200') { cleanup.expected++; }
        resolve(code);
    }));
}

// ── 콘솔 — 자손 정리의 한 줄은 삼키고 세며, 그 밖은 지나가거나(평소) 모은다(동시 시험) ──
const cleanup = { expected: 0, seen: 0 };
let collected = null;
const log0 = console.log, err0 = console.error;
console.log = function (msg) {
    if (typeof msg === 'string' && /^deleted \d+ resource\(s\) of /.test(msg)) { cleanup.seen++; return; }
    if (collected) { return collected.push('log: ' + Array.prototype.join.call(arguments, ' ')); }
    return log0.apply(console, arguments);
};
console.error = function () {
    if (collected) { return collected.push('error: ' + Array.prototype.join.call(arguments, ' ')); }
    return err0.apply(console, arguments);
};
async function cleanups_done() {
    for (let i = 0; i < 500 && cleanup.seen < cleanup.expected; i++) { await sleep(20); }
    assert.ok(cleanup.seen >= cleanup.expected, '자손 정리가 끝나지 않았다 ' + cleanup.seen + '/' + cleanup.expected);
}

// ── 문장마다 드라이버 오류를 기록한다 — 교착을 재시도로 덮지 않고 그 문장을 낸다 ──
const seen = [];
let recording = false;
const failures = [];
function tap_adapter() {
    adapter = require(path.join(lane.ROOT, 'mobius', 'db', 'mysql.js'));
    const real = adapter.execute;
    adapter.execute = function (conn, s, bindings, cb, opts) {
        if (recording) { seen.push({ sql: s, bindings: bindings }); }
        return real.call(adapter, conn, s, bindings, function (err, rows) {
            if (err) { failures.push({ code: err.code, errno: err.errno, sql: s, bindings: bindings }); }
            cb(err, rows);
        }, opts);
    };
    return () => { adapter.execute = real; };
}
let untap = null;

async function plan_of(re) {
    const hit = seen.filter((s) => re.test(s.sql)).pop();
    assert.ok(hit, '질의가 기록되지 않았다: ' + re);
    return raw('explain ' + hit.sql, hit.bindings);
}
async function recorded(fn) {
    seen.length = 0; recording = true;
    try { return await fn(); } finally { recording = false; }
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

// ── 상태 ──
async function hide_row(ri, conn) {
    return (await raw('select ri, ct, cri, hn, hb from cnt_hide where ri = ?', [ri], conn))[0] || null;
}
// b 이하에 남은 cin 의 건수 · 바이트 — (ct, ri) 순서, cin_window.hidden 과 같은 비교
async function below_b(ri, h, conn) {
    const r = (await raw("select count(*) n, coalesce(sum(cs), 0) s from lookup where pi = ? and ty = 4 and (ct < ? or (ct = ? and ri <= ?))",
        [ri, h.ct, h.ct, h.cri], conn))[0];
    return { n: Number(r.n), s: Number(r.s) };
}
// 카운터와 실제 행 — measure_cnt_counters 한 문장(같은 스냅숏)
async function drift(ri, conn) {
    return sql.counter_drift(await p((cb) => sql.measure_cnt_counters(conn || f.conn, ri, 0, cb)));
}
// 컨테이너가 지금 맞는가 — 카운터 = 실제 행, 경계가 있으면 hn · hb = b 이하의 실제 행
async function consistent(ri, what) {
    const m = await drift(ri);
    assert.ok(m, what + ' 컨테이너가 없다');
    assert.deepStrictEqual([m.d_cni, m.d_cbs], [0, 0], what + ' 카운터가 실제 행과 다르다: ' + JSON.stringify(m));
    const h = await hide_row(ri);
    if (h) {
        const b = await below_b(ri, h);
        assert.deepStrictEqual([Number(h.hn), Number(h.hb)], [b.n, b.s], what + ' hn · hb 가 b 이하의 실제 행과 다르다: ' +
            JSON.stringify({ hide: h, below: b, counters: m }));
    }
    return { m, h };
}
const wnd = (pi, conn) => p((cb) => win.window(conn || f.conn, pi, cb));
// 스윕 한 조각 — 예산을 다 쓴 것으로 두어 조각 하나에서 멈춘다(purge_sweep 이 컨테이너마다 부르는 것과 같은 함수)
const sweep_one = (conn, pi) => new Promise((resolve) => win.purge(conn, pi, { budgetMs: -1 }, (e) => resolve(e ? 'err' : 'ok')));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    untap = tap_adapter();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    win = require(path.join(lane.ROOT, 'mobius', 'cin_window'));
    resource = require(path.join(lane.ROOT, 'mobius', 'resource'));
    global.cnt_counter_trigger = undefined; global.cin_insert_trigger = undefined;
    const q = console.log; console.log = () => {};
    try { await new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)); } finally { console.log = q; }
    assert.strictEqual(global.cnt_counter_trigger, true, '스키마를 넣었는데 카운터 트리거 스위치가 꺼져 있다');
    assert.strictEqual(global.cin_insert_trigger, true, '스키마를 넣었는데 cin 삽입 트리거 스위치가 꺼져 있다');
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));

    // 경계 행 30개 — cnt_hide 가 거의 비면 옵티마이저가 해시 조인으로 통째로 읽어 계획을 볼 수 없다(머리말)
    for (let i = 0; i < 30; i++) {
        const ri = await make_cnt('/Mobius/seed' + String(i).padStart(2, '0'), BIG);
        await p((cb) => sql.upsert_cnt_hide(f.conn, ri, { ct: '20261224T000000', ri: ri + '/x' }, 1, 1, cb));
    }

    // 큰 컨테이너 — 자식 3,000 건(한도 넉넉), b 를 가운데(i1499)에 둔다
    await make_cnt('/Mobius/big', BIG);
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
    const mid = (await raw("select ct, ri from lookup where ri = '/Mobius/big/i1499'"))[0];
    await p((cb) => sql.upsert_cnt_hide(f.conn, '/Mobius/big', { ct: mid.ct, ri: mid.ri }, 1500, 1500, cb));
    await raw('analyze table lookup, cin, cnt, cnt_hide');
});
test.after(async () => {
    await cleanups_done();
    if (untap) { untap(); }
    console.log = log0; console.error = err0;
    if (f) { await f.close(); }
});

test('새 SQL 함수를 MySQL 이 실제로 받는다 — upsert 두 번 · 감산의 0 바닥 · 지우기 · 잠금 · 경계 목록 · 여럿 읽기', async () => {
    const ri = await make_cnt('/Mobius/w1', 5);

    // upsert — 없으면 넣고, 있으면 네 값을 바꾼다(ON DUPLICATE KEY UPDATE)
    await recorded(() => p((cb) => sql.upsert_cnt_hide(f.conn, ri, { ct: '20261224T000001', ri: ri + '/a' }, 7, 70, cb)));
    assert.match(seen[0].sql, /on duplicate key update/i, seen[0].sql);
    await p((cb) => sql.upsert_cnt_hide(f.conn, ri, { ct: '20261224T000002', ri: ri + '/b' }, 9, 90, cb));
    assert.deepStrictEqual(await hide_row(ri), { ri: ri, ct: '20261224T000002', cri: ri + '/b', hn: 9, hb: 90 });

    // 감산 — 상대값이고, 지운 것이 hn · hb 보다 많아도 0 에서 멈춘다(bigint unsigned — 음수가 되면 문장이 실패한다)
    await p((cb) => sql.reduce_cnt_hide(f.conn, ri, 2, 25, cb));
    assert.deepStrictEqual([Number((await hide_row(ri)).hn), Number((await hide_row(ri)).hb)], [7, 65]);
    await p((cb) => sql.reduce_cnt_hide(f.conn, ri, 8, 66, cb));
    assert.deepStrictEqual([Number((await hide_row(ri)).hn), Number((await hide_row(ri)).hb)], [0, 0], '0 아래로 갔거나 문장이 실패했다');
    await p((cb) => sql.reduce_cnt_hide(f.conn, ri, 1, 1, cb));
    assert.deepStrictEqual([Number((await hide_row(ri)).hn), Number((await hide_row(ri)).hb)], [0, 0]);

    // 여럿 읽기 — 500개씩 나눠 읽는다(600개 중 있는 것만)
    const many = [ri];
    for (let i = 0; i < 599; i++) { many.push('/Mobius/none' + i); }
    many.push('/Mobius/seed00');
    const got = await p((cb) => sql.select_cnt_hide_in(f.conn, many, cb));
    assert.deepStrictEqual(got.map((r) => r.ri).sort(), ['/Mobius/seed00', ri]);

    // 스윕의 경계 목록 — 컨테이너의 ty 와 카운터 · 한도를 같이 싣는다
    const list = await p((cb) => sql.select_hide_containers(f.conn, cb));
    const w1 = list.find((r) => r.ri === ri);
    assert.ok(w1, JSON.stringify(list.map((r) => r.ri)));
    assert.deepStrictEqual([Number(w1.ty), Number(w1.cni), Number(w1.mni)], [3, 0, 5]);
    assert.strictEqual(list.length, 32, '경계 행은 seed 30 · big · w1 이다');

    // 지우기
    const d = await p((cb) => sql.delete_cnt_hide(f.conn, ri, cb));
    assert.strictEqual(d.affectedRows, 1);
    assert.strictEqual(await hide_row(ri), null);

    // 잠금 — 트랜잭션 안에서 lookup 행을 FOR UPDATE 로 읽고, 다른 연결이 본 data_locks 에 그 행의 X 잠금이 있다
    const obs = await borrow();
    try {
        await recorded(() => new Promise((resolve, reject) => f.db.transaction(f.conn, (t, done) => {
            sql.lock_lookup_row(t, ri, (e, rows) => {
                if (e) { return done(e, rows); }
                assert.deepStrictEqual(rows.map((r) => r.ri), [ri]);
                parent_locks(ri, obs).then((locks) => {
                    assert.ok(locks.some((l) => /^X/.test(l.mode)), '잠금이 없다: ' + JSON.stringify(locks));
                    done(null);
                }, (x) => done(true, x));
            });
        }, (e, r) => (e ? reject(r instanceof Error ? r : new Error(JSON.stringify(r))) : resolve()))));
        assert.ok(seen.some((s) => /^select `ri` from `lookup` where `ri` = \? for update$/.test(s.sql)), seen.map((s) => s.sql).join(' | '));
        assert.deepStrictEqual(await parent_locks(ri, obs), [], '커밋 뒤에도 잠금이 남았다');
    } finally { f.db.release(obs); }
});

// 컨테이너 ri 의 lookup 행에 걸린 레코드 잠금 — 자식 행(ri/...)은 뺀다
async function parent_locks(ri, conn, thread) {
    const rows = await raw("select l.index_name i, l.lock_mode m, l.lock_data d, t.processlist_id pid from performance_schema.data_locks l" +
        " join performance_schema.threads t on t.thread_id = l.thread_id" +
        " where l.object_schema = database() and l.object_name = 'lookup' and l.lock_type = 'RECORD'", [], conn);
    const q = "'" + ri + "'";
    return rows.filter((r) => String(r.d).includes(q) && !String(r.d).includes("'" + ri + '/') && (thread === undefined || Number(r.pid) === thread))
        .map((r) => ({ index: r.i, mode: String(r.m), data: String(r.d) }));
}


// 계획에서 그 표의 행 — 없으면 실패
function row_of(plan, table) {
    const r = plan.find((x) => x.table === table);
    assert.ok(r, table + ' 가 계획에 없다: ' + JSON.stringify(plan));
    return r;
}
const PK_POINT = ['const', 'eq_ref'];

test('select_cni_parent 의 cnt_hide 조인이 PK 로 탄다 — 경계가 있을 때도 없을 때도, 여럿 읽기(select_cnt_counters_in)도', async () => {
    for (const ri of ['/Mobius/seed03', '/Mobius/w1']) {   // 앞은 경계가 있고 뒤는 없다
        const rows = await recorded(() => p((cb) => sql.select_cni_parent(f.conn, ri, cb)));
        assert.strictEqual(rows.length, 1);
        const plan = await plan_of(/from `cnt` inner join `lookup` .* left join `cnt_hide`/);
        for (const t of ['cnt', 'cnt_hide']) {
            const r = row_of(plan, t);
            assert.ok(PK_POINT.indexOf(r.type) >= 0 && r.key === 'PRIMARY', ri + ' 의 ' + t + ' 를 PK 로 읽지 않는다: ' + JSON.stringify(plan));
        }
        const lk = row_of(plan, 'lookup');
        assert.ok(PK_POINT.indexOf(lk.type) >= 0, 'lookup 을 한 행으로 읽지 않는다: ' + JSON.stringify(plan));
    }
    await recorded(() => p((cb) => sql.select_cnt_counters_in(f.conn, ['/Mobius/seed03', '/Mobius/seed04', '/Mobius/w1', '/Mobius/big'], cb)));
    const plan = await plan_of(/from `cnt` left join `cnt_hide`/);
    const c = row_of(plan, 'cnt'), h = row_of(plan, 'cnt_hide');
    assert.ok(c.type !== 'ALL' && c.key === 'PRIMARY', JSON.stringify(plan));
    assert.ok(h.type === 'eq_ref' && h.key === 'PRIMARY', 'cnt_hide 를 PK 로 읽지 않는다: ' + JSON.stringify(plan));
});

test('경계 질의의 계획 — select_cnt_hide_in · lock_lookup_row · 경계 b 로 읽는 select_cin_upto · select_cin_side(after b) · 스윕의 경계 목록', async () => {
    await recorded(() => p((cb) => sql.select_cnt_hide_in(f.conn, ['/Mobius/seed03', '/Mobius/seed04', '/Mobius/w1'], cb)));
    let plan = await plan_of(/from `cnt_hide` where `ri` in/);
    let h = row_of(plan, 'cnt_hide');
    assert.ok(['range', 'const', 'eq_ref'].indexOf(h.type) >= 0 && h.key === 'PRIMARY', JSON.stringify(plan));

    // 잠금 — 같은 문장을 EXPLAIN 한다(시험 DB 라 FOR UPDATE 를 EXPLAIN 해도 된다. 운영 점검 tools/explain-check 는 잠그지 않는 모양으로 본다)
    await recorded(() => new Promise((res, rej) => f.db.transaction(f.conn, (t, done) => sql.lock_lookup_row(t, '/Mobius/big', done),
        (e, r) => (e ? rej(new Error(JSON.stringify(r))) : res()))));
    plan = await plan_of(/for update$/);
    const lk = row_of(plan, 'lookup');
    assert.ok(lk.type === 'const' && ['ri_UNIQUE', 'PRIMARY'].indexOf(lk.key) >= 0, 'lookup 행 잠금이 한 행을 찍지 않는다: ' + JSON.stringify(plan));

    // b(i1499)로 자르는 두 질의 — 3,000 건 컨테이너에서 (pi, ty, ct) 인덱스를 정렬 없이 타고 앞의 몇 행만 읽는다
    const hb = await hide_row('/Mobius/big');
    const b = { ct: hb.ct, ri: hb.cri };
    const upto = await recorded(() => p((cb) => sql.select_cin_upto(f.conn, '/Mobius/big', b, 10, cb)));
    assert.deepStrictEqual(upto.map((r) => r.ri), Array.from({ length: 10 }, (_, i) => '/Mobius/big/i000' + i));
    on_index(await plan_of(/from `lookup` where/));
    let reads = await handler_reads(() => p((cb) => sql.select_cin_upto(f.conn, '/Mobius/big', b, 10, cb)));
    assert.ok(reads < 50, 'select_cin_upto 핸들러 읽기 · 정렬 ' + reads + '건');

    // 고른 조각 가운데 cin 행이 있는 것 — cin 의 ri 유일 인덱스로 한 건씩 찾는다(정리가 조각마다 묻는다)
    const has = await recorded(() => p((cb) => sql.select_cin_ri_in(f.conn, upto.map((r) => r.ri), cb)));
    assert.deepStrictEqual(has.map((r) => r.ri).sort(), upto.map((r) => r.ri));
    plan = await plan_of(/from `cin` where `ri` in/);
    const ci = row_of(plan, 'cin');
    assert.ok(['range', 'const', 'eq_ref'].indexOf(ci.type) >= 0 && ['ri_UNIQUE', 'PRIMARY'].indexOf(ci.key) >= 0,
        'cin 을 ri 유일 인덱스로 찾지 않는다: ' + JSON.stringify(plan));
    reads = await handler_reads(() => p((cb) => sql.select_cin_ri_in(f.conn, upto.map((r) => r.ri), cb)));
    assert.ok(reads < 50, 'select_cin_ri_in 핸들러 읽기 · 정렬 ' + reads + '건');

    const after = await recorded(() => p((cb) => sql.select_cin_side(f.conn, '/Mobius/big', 'asc', b, 10, cb)));
    assert.deepStrictEqual(after.map((r) => r.ri), Array.from({ length: 10 }, (_, i) => '/Mobius/big/i' + (1500 + i)));
    on_index(await plan_of(/from `lookup` where/));
    reads = await handler_reads(() => p((cb) => sql.select_cin_side(f.conn, '/Mobius/big', 'asc', b, 10, cb)));
    assert.ok(reads < 50, 'select_cin_side(after b) 핸들러 읽기 · 정렬 ' + reads + '건');

    // 스윕의 경계 목록 — cnt_hide 는 통째로 읽는 것이 정상이다(경계가 있는 동안만 행이 있는 작은 표). cnt · lookup 은 한 행씩
    await recorded(() => p((cb) => sql.select_hide_containers(f.conn, cb)));
    plan = await plan_of(/from `cnt_hide` inner join `cnt`/);
    const c = row_of(plan, 'cnt'), l = row_of(plan, 'lookup');
    assert.ok(c.type === 'eq_ref' && c.key === 'PRIMARY', JSON.stringify(plan));
    assert.ok(l.type === 'eq_ref' && ['ri_UNIQUE', 'PRIMARY'].indexOf(l.key) >= 0, JSON.stringify(plan));
});

// 연결의 서버 쪽 id — performance_schema 의 processlist_id 와 맞춘다
const conn_id = async (c) => Number((await raw('select connection_id() id', [], c))[0].id);

test('freeze 는 부모 lookup 행을 배타로 잠근다 — 그동안 같은 컨테이너의 cin 생성은 기다린다', async () => {
    const c = await make_cnt('/Mobius/fz', 1);
    for (let i = 1; i <= 3; i++) { assert.strictEqual(await create(f.conn, c, 'f' + i, stamp(++seq), 1), '200'); }
    const a = await borrow(), b = await borrow(), obs = await borrow();
    const [ida, idb] = [await conn_id(a), await conn_id(b)];
    let release = null;
    const held = new Promise((r) => { release = r; });
    let entered = null;
    const in_act = new Promise((r) => { entered = r; });
    try {
        // A — mni 1 에 셋이라 f1 · f2 가 숨는다. act 안에서 멈춘다(경계를 쓴 뒤, 커밋 전)
        const frozen = new Promise((resolve) => win.freeze(a, c, null, (t, done) => { entered(); held.then(() => done(null, 'act')); },
            (e, r) => resolve({ e, r })));
        await in_act;
        const locks = await parent_locks(c, obs, ida);
        assert.ok(locks.some((l) => /^X/.test(l.mode)), '부모 lookup 행의 배타 잠금이 없다: ' + JSON.stringify(locks));

        // B — 같은 컨테이너에 cin 생성. 트리거가 부모 lookup 행을 잠그려다 A 를 기다린다
        let created_at = 0;
        const created = create(b, c, 'f4', stamp(++seq), 1).then((code) => { created_at = Date.now(); return code; });
        let waits = [];
        for (let i = 0; i < 100 && !waits.length; i++) {
            await sleep(20);
            waits = await raw('select w.blocking_engine_transaction_id bt, bl.object_name o, bl.lock_data d, rt.processlist_id rp, bt2.processlist_id bp' +
                ' from performance_schema.data_lock_waits w' +
                ' join performance_schema.data_locks bl on bl.engine_lock_id = w.blocking_engine_lock_id' +
                ' join performance_schema.threads rt on rt.thread_id = w.requesting_thread_id' +
                ' join performance_schema.threads bt2 on bt2.thread_id = w.blocking_thread_id', [], obs);
        }
        assert.strictEqual(created_at, 0, '생성이 freeze 를 기다리지 않고 끝났다');
        assert.ok(waits.some((w) => Number(w.rp) === idb && Number(w.bp) === ida && w.o === 'lookup' && String(w.d).includes("'" + c + "'")),
            '생성이 A 가 잡은 부모 lookup 행을 기다리지 않는다: ' + JSON.stringify(waits));
        const released_at = Date.now();
        release();
        const fr = await frozen;
        assert.deepStrictEqual(fr, { e: null, r: { hidden: false, res: 'act' } });
        assert.strictEqual(await created, '200');
        assert.ok(created_at >= released_at, '생성이 A 가 끝나기 전에 끝났다');
    } finally { release(); [a, b, obs].forEach((x) => f.db.release(x)); }
    // A 가 세운 경계는 f2 이고 그 아래 둘이다. 뒤에 생긴 f4 는 b 위라 카운터만 올랐다
    assert.deepStrictEqual(await hide_row(c), { ri: c, ct: stamp(seq - 2), cri: c + '/f2', hn: 2, hb: 2 });
    await consistent(c, 'fz');
});

test('스윕 1단계 — 조각마다 b 이하를 오래된 것부터 지우며 hn · hb 를 같은 만큼 줄이고, 다 지우면 경계 행을 지운다', async () => {
    // 25건을 넣고 한도를 3 으로 낮춘 뒤(한도로 22건이 숨는다) 4 로 올리면 경계가 22번째에 서고(hn 22) 1단계 조각(10건)이 세 번 돈다
    const c = await make_cnt('/Mobius/p1', BIG);
    const made = [];
    for (let i = 0; i < 25; i++) {
        const cs = 1 + (i % 4);
        assert.strictEqual(await create(f.conn, c, 'p' + String(i).padStart(2, '0'), stamp(++seq), cs), '200');
        made.push(cs);
    }
    assert.strictEqual(await put_mni(f.conn, c, 3), '200');
    assert.strictEqual(await hide_row(c), null, '한도를 낮추는 것은 경계를 세우지 않는다');
    assert.strictEqual(await put_mni(f.conn, c, 4), '200');
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    assert.deepStrictEqual(await hide_row(c), { ri: c, ct: stamp(seq - 3), cri: c + '/p21', hn: 22, hb: sum(made.slice(0, 22)) });
    const vis = async () => (await raw('select ri from lookup where pi = ? and ty = 4 order by ct, ri', [c])).map((x) => x.ri);
    for (const [left, gone] of [[12, 10], [2, 20]]) {
        assert.strictEqual(await sweep_one(f.conn, c), 'ok');
        const h = await hide_row(c);
        assert.deepStrictEqual([Number(h.hn), Number(h.hb)], [left, sum(made.slice(gone, 22))], '조각 뒤 hn · hb');
        const rows = await vis();
        assert.strictEqual(rows[0], c + '/p' + String(gone).padStart(2, '0'), '오래된 것부터 지우지 않았다');
        await consistent(c, 'p1');
    }
    assert.strictEqual(await sweep_one(f.conn, c), 'ok');
    assert.strictEqual(await hide_row(c), null, 'b 이하를 다 지웠는데 경계 행이 남았다');
    assert.deepStrictEqual(await vis(), ['p22', 'p23', 'p24'].map((x) => c + '/' + x));
    await consistent(c, 'p1');
});

// 고아 lookup 행(cin 행이 없는 ty 4)은 정리가 지우되 카운터 · hn · hb 에서 세지 않는다 — 둘 다 cin 행 단위다(029 의 삭제 트리거는
// cin 행이 있는 lookup 행만 뺀다). 세면 hn 이 b 이하에 남은 cin 보다 작아져 b 보다 새 cin 의 개수가 부풀고, 그 사이의 freeze 가
// 보이는 cin 을 숨겨 굳힌다(test/cin-hide 의 같은 시험 — 여기서는 MySQL 의 트리거와 cin_counter_del 의 EXISTS 로 돈다).
test('스윕 1단계 — b 이하의 고아 lookup 행은 지우되 hn · 카운터에서 세지 않는다 (보이는 것 · 표현 그대로)', async () => {
    const c = await make_cnt('/Mobius/p1o', 3);
    for (let i = 1; i <= 25; i++) { assert.strictEqual(await create(f.conn, c, 's' + String(i).padStart(2, '0'), stamp(++seq), 1), '200'); }
    // 고아 — 옛 생성 실패가 남긴 것과 같은 상태(cin 행이 없고 트리거가 센 적 없다). s05 는 첫 조각에, s22 는 b 자신이다
    for (const rn of ['s05', 's22']) {
        await raw('delete from cin where ri = ?', [c + '/' + rn]);
        await raw('update cnt set cni = cni - 1, cbs = cbs - 1 where ri = ?', [c]);
    }
    assert.strictEqual(await put_mni(f.conn, c, 3), '200');
    assert.deepStrictEqual(await hide_row(c), { ri: c, ct: stamp(seq - 3), cri: c + '/s22', hn: 20, hb: 20 });

    // b 이하에 남은 cin(고아 빼고) · 보이는 것 · 컨테이너 표현
    const cin_below = async (h) => {
        const r = (await raw('select count(*) n, coalesce(sum(l.cs), 0) s from lookup l join cin on cin.ri = l.ri' +
            ' where l.pi = ? and l.ty = 4 and (l.ct < ? or (l.ct = ? and l.ri <= ?))', [c, h.ct, h.ct, h.cri]))[0];
        return [Number(r.n), Number(r.s)];
    };
    const shown = async () => {
        const w = await wnd(c);
        const rows = await raw('select ri, ct, rn from lookup where pi = ? and ty = 4 order by ct, ri', [c]);
        const row = await target(c);
        await p((cb) => win.present(f.conn, row, cb));
        return { visible: rows.filter((r) => !win.hidden(w, r)).map((r) => r.rn), present: [Number(row.cni), Number(row.cbs)] };
    };
    const check = async (what, hn, want) => {
        const m = await drift(c);
        assert.deepStrictEqual([m.d_cni, m.d_cbs], [0, 0], what + ' 카운터가 실제 cin 행과 다르다: ' + JSON.stringify(m));
        const h = await hide_row(c);
        if (hn === null) { assert.strictEqual(h, null, what + ' 경계 행이 남았다'); } else {
            assert.deepStrictEqual([Number(h.hn), Number(h.hb)], [hn, hn], what + ' hn · hb');
            assert.deepStrictEqual(await cin_below(h), [hn, hn], what + ' hn · hb 가 b 이하에 남은 cin 과 다르다');
        }
        assert.deepStrictEqual(await shown(), want, what + ' 보이는 것 · 표현이 바뀌었다');
    };
    let want = { visible: ['s23', 's24', 's25'], present: [3, 3] };
    await check('처음', 20, want);

    // 첫 조각 — s01 ~ s10(s05 가 고아). 지운 lookup 행은 10, 센 cin 은 9
    assert.strictEqual(await sweep_one(f.conn, c), 'ok');
    assert.strictEqual(Number((await raw('select count(*) n from lookup where pi = ? and ty = 4', [c]))[0].n), 15);
    await check('첫 조각 뒤', 11, want);

    // 그 사이의 freeze — 보이는 가장 새 cin 을 지운다. 새로 숨는 것이 없어 경계가 그대로다
    assert.strictEqual(await del(f.conn, await target(c + '/s25')), '200');
    want = { visible: ['s23', 's24'], present: [2, 2] };
    await check('freeze 뒤', 11, want);

    assert.strictEqual(await sweep_one(f.conn, c), 'ok');
    await check('둘째 조각 뒤', 1, want);
    assert.strictEqual(await sweep_one(f.conn, c), 'ok');   // s21 과 b 자신(고아 s22) — 경계 행까지 지운다
    await check('1단계를 마친 뒤', null, want);
    assert.deepStrictEqual((await raw('select rn from lookup where pi = ? and ty = 4 order by ct, ri', [c])).map((r) => r.rn), ['s23', 's24']);
    assert.deepStrictEqual(await p((cb) => win.purge(f.conn, c, {}, cb)), { deleted: 0, done: true });
});

// ── 고정 씨앗의 난수(mulberry32) — 연산 고르기만. 겹치는 순서는 실행마다 다르다 ──
function mulberry32(a) {
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const pick = (rnd, n) => Math.floor(rnd() * n);

// 연결 n 개 — 잠금 대기 5초(교착이 아닌 대기가 매달리지 않게), 끝나면 되돌리고 반납
async function with_conns(n, fn) {
    const conns = [];
    for (let i = 0; i < n; i++) {
        const c = await borrow();
        conns.push(c);
        await raw('set session innodb_lock_wait_timeout = 5', [], c);
    }
    try { return await fn(conns); } finally {
        for (const c of conns) { await raw('set session innodb_lock_wait_timeout = default', [], c).catch(() => {}); f.db.release(c); }
    }
}
// f0 뒤의 드라이버 오류를 (코드 · 문장 머리 · 컨테이너 이름 앞부분)으로 묶는다
function driver_errors(f0) {
    const groups = {};
    for (const x of failures.slice(f0)) {
        const pi = /^insert into `cin`/.test(x.sql) ? x.bindings[6] : x.bindings && x.bindings[0];
        const k = x.code + ' | ' + x.sql.slice(0, 48) + ' | ' + String(pi).replace(/\d+$/, '');
        groups[k] = (groups[k] || 0) + 1;
    }
    return groups;
}
// InnoDB 의 마지막 교착 기록 — 실패 메시지에 붙인다
async function deadlock_report() {
    const st = (await raw('show engine innodb status'))[0];
    const text = String(st.Status || '');
    const at = text.indexOf('LATEST DETECTED DEADLOCK');
    if (at < 0) { return '(InnoDB 에 교착 기록이 없다)'; }
    const end = text.indexOf('\nTRANSACTIONS\n', at);
    // 두 트랜잭션의 문장과 쥔 · 기다린 잠금만 — 레코드 덤프는 뺀다
    const keep = /^(\*\*\* |RECORD LOCKS |UPDATE |INSERT |DELETE |insert |delete |update |select |\s+(SET|WHERE) )/;
    return text.slice(at, end < 0 ? at + 4000 : end).split('\n').filter((l) => keep.test(l)).map((l) => l.slice(0, 220)).join('\n');
}

test('동시 — 생성 · 보이는 cin 삭제 · 한도 PUT · 스윕 조각 · 다른 컨테이너 삭제, 교착 0', async () => {
    // 연결 8개: K 에 여섯(무작위 연산), D 에 생성 하나 · 지우기 하나. 바퀴마다 새 K · D.
    // 갈래(REQUIRED)는 겹치는 순서에 달려 20바퀴에 한 번도 안 나올 수 있다 — 다 나올 때까지 바퀴를 더 돌되 기본의 세 배에서 멈춘다.
    const ROUNDS = 20, MAX_ROUNDS = 60, K_WORKERS = 6;
    // 경계를 세운 삭제 · PUT, 잠금 안에서 다시 본 대상이 숨은 404-1, 스윕, 지운 컨테이너
    const REQUIRED = ['K 생성 200', 'K 삭제 200', 'K 삭제 404-1', 'K PUT 200', 'K 스윕 ok', 'D 생성 200', 'D PUT 200', 'D 삭제 ok'];
    const stats = {};
    const tally = (op, code) => { const k = op + ' ' + code; stats[k] = (stats[k] || 0) + 1; };
    const missing = () => REQUIRED.filter((k) => !(stats[k] > 0));
    const f0 = failures.length;
    let n = 0, rounds = 0;
    collected = [];
    try {
        await with_conns(8, async (conns) => {
            for (let k = 0; k < MAX_ROUNDS && (k < ROUNDS || missing().length); k++) {
                rounds = k + 1;
                const K = await make_cnt('/Mobius/ck' + k, BIG);
                const D = await make_cnt('/Mobius/cd' + k, BIG);
                // K 는 경계(b 이하 12건)를 세우고 시작한다 — 스윕의 1단계가 조각을 여럿 돌며 다른 연산과 겹친다
                for (let i = 0; i < 15; i++) { assert.strictEqual(await create(conns[0], K, 'k' + (++n), stamp(++seq), 1 + (i % 8)), '200'); }
                assert.strictEqual(await put_mni(conns[0], K, 3), '200');
                assert.strictEqual(await put_mni(conns[0], K, 8), '200');
                assert.strictEqual(Number((await hide_row(K)).hn), 12);
                let stop = false;
                const k_op = async (c, rnd) => {
                    const r = rnd();
                    if (r < 0.4) { return tally('K 생성', await create(c, K, 'k' + (++n), stamp(++seq), 1 + pick(rnd, 8))); }
                    if (r < 0.6) {
                        // 보이는 cin 하나 — 라우트처럼 대상 조회(숨었으면 404) 뒤 삭제. 그 사이에 밀려 숨으면 freeze 가 404-1 이다
                        const w = await wnd(K, c);
                        const rows = await raw('select ri, ct from lookup where pi = ? and ty = 4 order by ct desc, ri desc limit 12', [K], c);
                        const vis = rows.filter((x) => !win.hidden(w, x));
                        if (!vis.length) { return tally('K 삭제', '보이는 것 없음'); }
                        const row = await target(vis[pick(rnd, vis.length)].ri, c);
                        if (!row) { return tally('K 삭제', '이미 없음'); }
                        if (await p((cb) => win.target_hidden(c, row, cb))) { return tally('K 삭제', '대상 조회 404'); }
                        return tally('K 삭제', await del(c, row));
                    }
                    if (r < 0.8) { return tally('K PUT', await put_mni(c, K, 1 + pick(rnd, 8))); }
                    return tally('K 스윕', await sweep_one(c, K));
                };
                const workers = [];
                for (let w = 0; w < K_WORKERS; w++) {
                    const rnd = mulberry32(1000 * k + w + 1);
                    workers.push((async () => { while (!stop) { await k_op(conns[w], rnd); } })());
                }
                // D — 생성, 가끔 한도 PUT(경계가 서면 컨테이너를 지울 때 CASCADE 로 같이 지워져야 한다)
                workers.push((async () => {
                    const rnd = mulberry32(3000 * k + 1);
                    while (!stop) {
                        if (rnd() < 0.15) { tally('D PUT', await put_mni(conns[6], D, 1 + pick(rnd, 3))); }
                        else { tally('D 생성', await create(conns[6], D, 'd' + (++n), stamp(++seq), 1)); }
                    }
                })());
                await sleep(150);
                // 컨테이너 삭제 — 요청 경로처럼 자기 lookup 행 하나를 지우고, FK CASCADE 가 cnt → cnt_hide · 자식 cin 을 지운다
                const d = await new Promise((res) => sql.delete_ri_lookup(conns[7], D, (e, out) => res(e ? (out && (out.driverCode || out.code)) || 'err' : 'ok')));
                tally('D 삭제', d);
                await sleep(20);
                stop = true;
                await Promise.all(workers);

                await consistent(K, 'K' + k);
                // 자식 lookup 행은 요청 경로에서 배경 정리가 지운다(외래키가 아니다) — 여기서는 cnt · cnt_hide 만 본다
                assert.strictEqual(Number((await raw('select count(*) n from cnt where ri = ?', [D]))[0].n), 0, 'D' + k + ' 의 cnt 행이 남았다');
                assert.strictEqual(await hide_row(D), null, 'D' + k + ' 를 지웠는데 경계 행이 남았다');
            }
        });
        await cleanups_done();
    } finally {
        var out = collected; collected = null;
    }
    const errors = driver_errors(f0);
    assert.deepStrictEqual(errors, {}, '드라이버 오류(교착 · 잠금 대기 초과 포함)\n' + (Object.keys(errors).length ? await deadlock_report() : '') +
        '\n연산: ' + JSON.stringify(stats));
    assert.deepStrictEqual(out, [], '예상하지 않은 로그');
    // 갈래를 다 지나갔는가
    for (const k of REQUIRED) {
        assert.ok(stats[k] > 0, k + ' 가 ' + rounds + '바퀴 동안 한 번도 없었다 ' + JSON.stringify(stats));
    }
    assert.deepStrictEqual(Object.keys(stats).filter((k) => !/ (200|404-1|ok|보이는 것 없음|이미 없음|대상 조회 404|gone)$/.test(k)), [],
        '예상하지 않은 결과 ' + JSON.stringify(stats));
});

// 같은 초(같은 ct)에 이름 순서가 섞인 생성 둘과 2단계 조각 하나를 한도 1 컨테이너에서 겹친다. 같은 초 cin 은 ri 로 줄을 서므로 새
// 행이 경계 w 앞이나 바로 뒤에 낄 수 있다. 2단계 조각은 트랜잭션 하나에서 컨테이너 lookup 행을 먼저 잠그고 w 이하를 지우는데, 그 삭제가
// w 너머의 레코드를 잠그려 들면 아직 커밋 안 된 그 새 행을 기다리고, 그 생성은 cin 삽입 트리거가 컨테이너 lookup 행을 기다려 교착이다
// (2026-12-24 — 경계까지 한 문장으로 지우는 범위 DELETE 를 쓰던 판은 20바퀴에 생성 614~637건 + 조각 242~263건, 숨김 경계 앞 ea74838 도 생성
// 405 · 406건). 지금 조각은 비잠금 읽기(select_cin_upto)로 고른 행을 하나씩 지운다 — 커밋 안 된 행은 읽기에 안 보이고 점 삭제는 w 너머를
// 잠그지 않는다. 교착을 포함한 드라이버 오류가 하나라도 있으면 실패하고 InnoDB 의 마지막 교착 기록을 낸다.
test('같은 초 생성과 2단계 조각 — 교착 0, 카운터 = 실제 행', async () => {
    const ROUNDS = 20;
    const stats = {};
    const tally = (op, code) => { const k = op + ' ' + code; stats[k] = (stats[k] || 0) + 1; };
    const f0 = failures.length;
    let n = 0, purged = 0;
    collected = [];
    try {
        await with_conns(3, async (conns) => {
            for (let k = 0; k < ROUNDS; k++) {
                const S = await make_cnt('/Mobius/cs' + k, 1);
                const CT = stamp(100000 + k);          // 이 바퀴의 생성은 모두 이 한 초다
                let stop = false;
                const workers = [];
                for (let w = 0; w < 2; w++) {
                    const rnd = mulberry32(2000 * k + w + 1);
                    workers.push((async () => {
                        while (!stop) { tally('S 생성', await create(conns[w], S, 's' + Math.floor(rnd() * 1e9).toString(36) + '_' + (++n), CT, 1)); }
                    })());
                }
                workers.push((async () => {
                    while (!stop) {
                        const r = await new Promise((resolve) => win.purge(conns[2], S, { budgetMs: -1 }, (e, out) => resolve(e ? { code: 'err' } : { code: 'ok', n: out.deleted })));
                        tally('S 스윕', r.code);
                        purged += r.n || 0;
                    }
                })());
                await sleep(170);
                stop = true;
                await Promise.all(workers);
                const m = await drift(S);
                assert.deepStrictEqual([m.d_cni, m.d_cbs], [0, 0], 'S' + k + ' 카운터가 실제 행과 다르다: ' + JSON.stringify(m));
                assert.strictEqual(await hide_row(S), null, 'S' + k + ' 에 경계가 섰다 — 2단계만 보려던 장면이 아니다');
            }
        });
    } finally {
        var out = collected; collected = null;
    }
    const errors = driver_errors(f0);
    const report = Object.keys(errors).length ? await deadlock_report() : '';
    assert.deepStrictEqual(errors, {}, '드라이버 오류(교착 포함) — 연산 ' + JSON.stringify(stats) + '\n' + report);
    assert.deepStrictEqual(Object.keys(stats).sort(), ['S 생성 200', 'S 스윕 ok'], JSON.stringify(stats));
    assert.ok(purged > 0, '2단계 조각이 아무것도 지우지 않았다 — 장면이 성립하지 않는다');
    assert.deepStrictEqual(out, [], '예상하지 않은 로그');
});

// DELETE …/ol 은 대상 조회(/ol 이 고른 행)와 freeze 의 잠금 사이에 틈이 있다. 그 틈에 생성이 커밋되면 고른 행이 한도 밖으로 밀려
// 숨는다 — freeze 가 잠금 안에서 다시 보고 404-1 로 되돌려야 하고(지우면 숨은 cin 이 지워진 것이고, 그 자리를 다음 행이 채워 숨었던
// 것이 다시 보이게 된다), 숨었던 cin 은 계속 숨어 있어야 한다.
test('DELETE /ol 과 cin 생성이 겹쳐도 — 404-1 이면 아무것도 지우지 않았고 숨었던 cin 이 다시 보이지 않는다', async () => {
    // 두 갈래(200 · 404-1)는 겹치는 순서에 달렸다 — 둘 다 나올 때까지 바퀴를 더 돌되 기본의 세 배에서 멈춘다
    const ROUNDS = 200, MAX_ROUNDS = 600, MNI = 3;
    const C = await make_cnt('/Mobius/ol', MNI);
    for (let i = 0; i < MNI; i++) { assert.strictEqual(await create(f.conn, C, 'o' + i, stamp(++seq), 1 + (i % 3)), '200'); }
    const stats = {};
    const f0 = failures.length;
    let n = MNI, rounds = 0;
    const rnd = mulberry32(77);
    const both = () => stats['A 200'] > 0 && stats['A 404-1'] > 0;
    collected = [];
    try {
        await with_conns(2, async ([A, B]) => {
            for (let k = 0; k < MAX_ROUNDS && (k < ROUNDS || !both()); k++) {
                rounds = k + 1;
                // 이 바퀴 앞에서 숨은 것(H0) — 바퀴 뒤에도 그대로 숨어 있어야 한다(스윕을 돌리지 않으므로 지워지지도 않는다)
                const w0 = await wnd(C);
                const rows0 = await raw('select ri, ct from lookup where pi = ? and ty = 4', [C]);
                const H0 = rows0.filter((x) => win.hidden(w0, x)).map((x) => x.ri);
                let picked = null;
                // A 는 질의 여럿(대상 · /ol · 대상 · freeze), B 는 생성 트랜잭션 하나라 B 를 0~9ms 늦춰 앞뒤가 섞이게 한다
                const a = (async () => {
                    const parent = await target(C, A);
                    const out = [];
                    assert.strictEqual(await new Promise((r) => win.select_oldest(A, parent, out, r)), '200');
                    picked = out[0];
                    assert.ok(picked, '/ol 이 아무것도 고르지 않았다');
                    const row = await target(picked.ri, A);
                    return del(A, row);
                })();
                const b = (async () => { await sleep(pick(rnd, 10)); return create(B, C, 'o' + (++n), stamp(++seq), 1 + pick(rnd, 3)); })();
                const [ra, rb] = await Promise.all([a, b]);
                stats['A ' + ra] = (stats['A ' + ra] || 0) + 1;
                assert.strictEqual(rb, '200', 'k=' + k + ' 생성');
                assert.ok(ra === '200' || ra === '404-1', 'k=' + k + ' 삭제가 ' + ra);
                const left = Number((await raw('select count(*) n from lookup where ri = ?', [picked.ri]))[0].n);
                assert.strictEqual(left, ra === '200' ? 0 : 1, 'k=' + k + ' ' + ra + ' 인데 대상 행이 ' + (left ? '남았다' : '지워졌다'));

                const w1 = await wnd(C);
                const still = await raw('select ri, ct from lookup where pi = ? and ty = 4', [C]);
                const by = new Map(still.map((x) => [x.ri, x]));
                for (const ri of H0) {
                    assert.ok(by.has(ri), 'k=' + k + ' 숨었던 ' + ri + ' 가 지워졌다');
                    assert.ok(win.hidden(w1, by.get(ri)), 'k=' + k + ' 숨었던 ' + ri + ' 가 다시 보인다');
                }
                if (ra === '404-1') { assert.ok(win.hidden(w1, by.get(picked.ri)), 'k=' + k + ' 404-1 인데 고른 행이 보인다'); }
                const { m, h } = await consistent(C, 'k=' + k);
                // 컨테이너 표현의 cni = b 보다 새 행에 한도 3 을 적용한 수
                const above = h ? still.filter((x) => !win.hidden({ ct: h.ct, ri: h.cri }, x)).length : still.length;
                const shown = copy(await target(C));
                await p((cb) => win.present(f.conn, shown, cb));
                assert.strictEqual(Number(shown.cni), Math.min(MNI, above), 'k=' + k + ' 컨테이너의 cni ' + JSON.stringify({ m, h, above }));
            }
        });
        await cleanups_done();
    } finally {
        var out = collected; collected = null;
    }
    assert.deepStrictEqual(driver_errors(f0), {});
    assert.deepStrictEqual(out, [], '예상하지 않은 로그');
    // 두 갈래를 다 지나갔는가
    assert.ok(both(), rounds + '바퀴 동안 두 갈래(A 200 · A 404-1)를 다 지나가지 않았다 ' + JSON.stringify(stats));
});
