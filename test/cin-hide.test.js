'use strict';
// 숨김 경계 b(표 cnt_hide, migrations/031)를 읽는 자리 — mobius/cin_window.js (2026-12-24).
//
// 컨테이너마다 숨김 경계 b = (ct, ri) 와 b 이하에 남은 cin 의 건수 hn · 바이트 hb 를 둘 수 있다. b 이하는 한도와 상관없이
// 숨고, b 보다 새 cin 에 지금 규칙(최신부터 mni 건 안, 최신부터 더한 cs 가 mbs 이하)을 적용한다. b 보다 새 cin 의
// 건수 · 바이트는 cni - hn, cbs - hb 이고 0 아래면 0 이다. 실제로 쓰는 경계 E 는 b 위에서 구한 경계가 있으면 그것, 없으면 b 다.
//
// 이 파일이 보는 것:
//   - b 이하는 한도 안이어도 숨는다 · b 보다 새 cin 에 한도를 적용한다 · 한도를 모를 때도 b 이하는 숨는다
//   - 경계를 구할 때 오래된 쪽은 b 다음부터 읽고, 새 쪽은 b 에 닿으면 멈춘다
//   - 읽는 자리 — cin 대상 · la · ol · 컨테이너 표현 · discovery 가 b 를 본다, 늘어나는 질의 수
//   - hn 이 cni 보다 커도(어긋남) 보이는 건수가 0 아래로 가지 않는다
//   - 경계의 값은 리소스 행에 붙지 않는다(응답 · 알림에 새면 안 된다)
//   - SQL 함수 — 경계 쓰기(있으면 바꾼다) · 줄이기(0 밑으로 안 간다) · 지우기 · 스윕의 목록 · lookup 행 잠금
// 경계는 db_sql.upsert_cnt_hide 로 직접 심는다 — 세우는 연산과 떼어 읽는 쪽만 본다.
// 같은 장면을 두 모드로 돈다 — trigger(카운터를 트리거가 센다) · app(트리거가 없는 DB, 앱이 센다).

const test = require('node:test');
const { describe, before } = test;
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-cinhide-' + process.pid + '.db');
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

let db = null, conn = null, resource = null, db_sql = null, win = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    win = require(M('cin_window.js'));
    const quiet = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    } finally { console.log = quiet; }
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

const BIG = 3153600000;
const HIDE_KEYS = ['hct', 'hri', 'hn', 'hb', 'cri'];
let seq = 0;
let MODE = 'trigger';

async function make_cnt(rn, mni, mbs) {
    rn = MODE + '-' + rn;
    const ri = '/Mobius/' + rn;
    await p((cb) => db_sql.insert_cnt(conn, {
        pi: '/Mobius', ri: ri, ty: 3, ct: '20261224T000000', st: 0, rn: rn,
        lt: '20261224T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: 'cnt-' + rn, spi: 'cb', cr: 'Ctest', mni: String(mni), mbs: String(mbs), mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    }, cb));
    return ri;
}

// http/target_url.js 의 대상 조회가 주는 것과 같은 행 — lookup 과 그 타입 표를 합친 것(makeObject 를 거친다)
async function target(ri) {
    const rows = await p((cb) => db_sql.select_resource_from_url(conn, ri, null, cb));
    const row = JSON.parse(JSON.stringify(rows[0]));
    global.makeObject(row);
    return row;
}

async function create_cin(pri, rn, con) {
    const par = await target(pri);
    seq++;
    const t = '20261224T' + String(100000 + seq).slice(-6);
    const request = {
        rootnm: 'cin',
        ty: '4',
        db_connection: conn,
        targetObject: { cnt: par },
        resourceObj: { cin: {
            pi: pri, ri: pri + '/' + rn, ty: 4, ct: t, st: 0, rn: rn,
            lt: t, et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
            sri: '4h-' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: Buffer.byteLength(con, 'utf8'), or: '', con: con
        } }
    };
    return new Promise((resolve) => {
        resource._create_action(request, function (code) { resolve(code); });
    });
}

async function fill(pri, names) {
    for (const rn of names) {
        assert.strictEqual(await create_cin(pri, rn, 'v'), '200', rn);
    }
}

function names(prefix, n) {
    const out = [];
    for (let i = 1; i <= n; i++) { out.push(prefix + i); }
    return out;
}

// 컨테이너 c 의 경계를 그 아래 cin rn 에 심는다
async function mark(c, rn, hn, hb) {
    const r = (await raw('select ct, ri from lookup where ri = ?', [c + '/' + rn]))[0];
    await p((cb) => db_sql.upsert_cnt_hide(conn, c, { ct: r.ct, ri: r.ri }, hn, hb, cb));
}

async function hide_row(c) {
    return (await raw('select ri, ct, cri, hn, hb from cnt_hide where ri = ?', [c]))[0] || null;
}

const wnd = (pi) => p((cb) => win.window(conn, pi, cb));

// 보이는 cin 이름 — 물리 행 중 실제 경계 E 이하가 아닌 것
async function visible(pri) {
    const w = await wnd(pri);
    const rows = await raw("select ri, ct, rn from lookup where pi = ? and ty = '4' order by ct, ri", [pri]);
    return rows.filter((r) => !win.hidden(w, r)).map((r) => r.rn);
}

async function is_hidden(ri) {
    const row = await target(ri);
    return p((cb) => win.target_hidden(conn, row, cb));
}

// la · ol — 라우트(http/target_url.js)처럼 컨테이너 행을 주고 결과 이름을 받는다
async function edge_of(fn, c) {
    const parent = await target(c);
    const out = [];
    const code = await new Promise((resolve) => win[fn](conn, parent, out, resolve));
    assert.strictEqual(code, '200', fn);
    return out.map((r) => r.rn);
}
const la = (c) => edge_of('select_latest', c);
const ol = (c) => edge_of('select_oldest', c);

// 함수 호출을 센다 — 원본은 그대로 부른다
function spy(obj, name) {
    const orig = obj[name];
    const calls = [];
    obj[name] = function () { calls.push(Array.prototype.slice.call(arguments)); return orig.apply(this, arguments); };
    return { calls, restore: () => { obj[name] = orig; } };
}

function no_hide_keys(row, what) {
    HIDE_KEYS.forEach((k) => { assert.ok(!(k in row), what + ' 에 cnt_hide 의 ' + k + ' 가 붙었다'); });
}

function scenarios(mode) {
    describe(mode, () => {
    before(async () => {
        MODE = mode;
        if (mode === 'app') {
            // 카운터 트리거(026 의 이름 · 029 의 이름) — 앱이 세는 모드라 걷어 낸다
            for (const t of ['lookup_cin_counter_ins', 'lookup_cin_counter_del', 'cin_counter_ins', 'cin_counter_del']) {
                await raw('drop trigger if exists ' + t);
            }
        }
        global.cnt_counter_trigger = (mode === 'trigger');
        // 트리거 모드의 SQLite 는 cin 삽입 트리거(029)가 부모 st 도 올린다 — 앱이 st 문장을 같이 보내면 두 번 오른다
        global.cin_insert_trigger = (mode === 'trigger');
    });

    // ── 무엇이 숨는가 ──────────────────────────────────────────────────────────────────────
    test('b 이하는 한도 안이어도 숨는다', async () => {
        const c = await make_cnt('under', 10, BIG);
        await fill(c, names('a', 5));
        await mark(c, 'a2', 2, 2);
        assert.deepStrictEqual(await visible(c), ['a3', 'a4', 'a5']);
        const E = await wnd(c);
        assert.deepStrictEqual([E.ri, E.cni, E.cbs], [c + '/a2', 3, 3]);
        assert.strictEqual(await is_hidden(c + '/a1'), true);
        assert.strictEqual(await is_hidden(c + '/a2'), true);
        assert.strictEqual(await is_hidden(c + '/a3'), false);
    });

    test('b 보다 새 cin 에 한도를 적용한다', async () => {
        const c = await make_cnt('above', 2, BIG);
        await fill(c, names('a', 6));
        await mark(c, 'a2', 2, 2);
        assert.deepStrictEqual(await visible(c), ['a5', 'a6']);
        const E = await wnd(c);
        assert.deepStrictEqual([E.ri, E.cni, E.cbs], [c + '/a4', 2, 2]);
        assert.strictEqual(await is_hidden(c + '/a4'), true);
        assert.strictEqual(await is_hidden(c + '/a5'), false);

        // 크기 한도도 b 보다 새 cin 의 바이트(cbs - hb)로 판단한다
        const s = await make_cnt('above-bytes', BIG, 3);
        await fill(s, names('a', 6));
        await mark(s, 'a2', 2, 2);
        assert.deepStrictEqual(await visible(s), ['a4', 'a5', 'a6']);
        const F = await wnd(s);
        assert.deepStrictEqual([F.ri, F.cni, F.cbs], [s + '/a3', 3, 3]);
    });

    test('한도를 모를 때도 b 이하는 숨는다 — b 보다 새 것은 모두 보인다', async () => {
        const c = await make_cnt('nolimit', BIG, BIG);
        await fill(c, names('a', 4));
        await mark(c, 'a2', 2, 2);
        await raw("update cnt set mni = 'x' where ri = ?", [c]);
        assert.deepStrictEqual(await visible(c), ['a3', 'a4']);
        assert.strictEqual(await is_hidden(c + '/a2'), true);
        assert.strictEqual(await is_hidden(c + '/a3'), false);
        assert.deepStrictEqual(await la(c), ['a4']);
        assert.deepStrictEqual(await ol(c), ['a3']);
        const row = await target(c);
        await p((cb) => win.present(conn, row, cb));
        assert.deepStrictEqual([Number(row.cni), Number(row.cbs)], [2, 2]);
    });

    test('hn 이 cni 보다 커도 보이는 건수가 0 아래로 가지 않는다', async () => {
        const c = await make_cnt('drift', 10, BIG);
        await fill(c, names('a', 3));
        await mark(c, 'a1', 99, 99);
        const E = await wnd(c);
        assert.strictEqual(E.ri, c + '/a1');
        assert.deepStrictEqual([E.cni, E.cbs], [0, 0]);
        assert.deepStrictEqual(await visible(c), ['a2', 'a3']);
        const row = await target(c);
        await p((cb) => win.present(conn, row, cb));
        assert.deepStrictEqual([Number(row.cni), Number(row.cbs)], [0, 0]);
        // 한도 0 이어도 던지지 않는다 — b 보다 새 것이 "0건" 이라 넘지 않았다
        await raw("update cnt set mni = '0' where ri = ?", [c]);
        const G = await wnd(c);
        assert.ok(G.cni >= 0 && G.cbs >= 0, JSON.stringify(G));
    });

    // ── 경계를 구하는 길 ──────────────────────────────────────────────────────────────────
    test('오래된 쪽은 b 다음부터 읽는다', async () => {
        const c = await make_cnt('after-b', 3, BIG);
        await fill(c, names('a', 6));
        await mark(c, 'a1', 1, 1);
        const side = spy(db_sql, 'select_cin_side');
        let E;
        try { E = await wnd(c); } finally { side.restore(); }
        assert.strictEqual(E.ri, c + '/a3', 'b 부터 읽으면 a2 가 경계가 되어 a3 이 보인다');
        assert.deepStrictEqual([E.cni, E.cbs], [3, 3]);
        assert.ok(side.calls.length >= 1 && side.calls.every((a) => a[2] === 'asc'), '오래된 쪽부터 읽지 않았다');
        assert.strictEqual(side.calls[0][3] && side.calls[0][3].ri, c + '/a1', '첫 쪽을 b 다음부터 읽지 않았다');
        assert.deepStrictEqual(await visible(c), ['a4', 'a5', 'a6']);
    });

    test('새 쪽으로 읽다 b 에 닿으면 b 가 경계다', async () => {
        const c = await make_cnt('reach-b', 2, BIG);
        await fill(c, names('a', 3));
        await mark(c, 'a2', 0, 0);
        await raw("update cnt set cni = '5' where ri = ?", [c]);   // 숨길 3건 > 보일 2건 — 새 쪽으로 읽는다
        const side = spy(db_sql, 'select_cin_side');
        let E;
        try { E = await wnd(c); } finally { side.restore(); }
        assert.ok(side.calls.length >= 1 && side.calls.every((a) => a[2] === 'desc'), '새 쪽부터 읽지 않았다');
        assert.strictEqual(E.ri, c + '/a2', '멈추지 않으면 a2 를 보이는 것으로 세어 a1 이 경계가 된다');
        assert.deepStrictEqual(await visible(c), ['a3']);
    });

    // ── 읽는 자리 ─────────────────────────────────────────────────────────────────────────
    test('la — 가장 새 cin 이 b 이하면 없고, 질의는 cnt_hide 하나가 는다', async () => {
        const c = await make_cnt('la', 10, BIG);
        await fill(c, names('a', 3));
        await mark(c, 'a2', 2, 2);
        assert.deepStrictEqual(await la(c), ['a3']);

        await mark(c, 'a3', 3, 3);   // 같은 컨테이너에 다시 쓰면 바꾼다
        const parent = await target(c);
        const out = [];
        const run = spy(db, 'run');
        const hin = spy(db_sql, 'select_cnt_hide_in');
        let code;
        try { code = await new Promise((resolve) => win.select_latest(conn, parent, out, resolve)); }
        finally { run.restore(); hin.restore(); }
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(out, [], 'b 이하인 가장 새 cin 이 la 로 나왔다');
        assert.strictEqual(run.calls.length, 2, 'la 의 질의가 ' + run.calls.length + '개다 — 가장 새 cin 하나와 cnt_hide 하나');
        assert.strictEqual(hin.calls.length, 1);
        assert.deepStrictEqual(hin.calls[0][1], [c]);
    });

    test('la — cnt_hide 를 읽지 못하면 500-1', async () => {
        const c = await make_cnt('la-fail', 10, BIG);
        await fill(c, names('a', 2));
        const parent = await target(c);
        const orig = db_sql.select_cnt_hide_in;
        db_sql.select_cnt_hide_in = function (cn, ris, cb) { cb(true, { message: 'boom' }); };
        const quiet = console.error; console.error = () => {};
        let code;
        try { code = await new Promise((resolve) => win.select_latest(conn, parent, [], resolve)); }
        finally { db_sql.select_cnt_hide_in = orig; console.error = quiet; }
        assert.strictEqual(code, '500-1');
    });

    test('ol — 실제 경계 다음', async () => {
        const c = await make_cnt('ol', 10, BIG);
        await fill(c, names('a', 6));
        await mark(c, 'a2', 2, 2);
        const parent = await target(c);
        const out = [];
        const run = spy(db, 'run');
        let code;
        try { code = await new Promise((resolve) => win.select_oldest(conn, parent, out, resolve)); }
        finally { run.restore(); }
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(out.map((r) => r.rn), ['a3'], '한도 안이면 b 다음');
        // 카운터와 경계(select_cni_parent) 하나 · 경계 다음(select_oldest_after) 하나
        assert.strictEqual(run.calls.length, 2, 'ol 의 질의가 ' + run.calls.length + '개다');
        await raw("update cnt set mni = '2' where ri = ?", [c]);
        assert.deepStrictEqual(await ol(c), ['a5'], '넘었으면 b 위에서 구한 경계 다음');
    });

    test('present — 질의 하나(select_cni_parent)로 보이는 것만 센다', async () => {
        const c = await make_cnt('present', 10, BIG);
        await fill(c, names('a', 5));
        await mark(c, 'a2', 2, 2);
        const row = await target(c);
        row.cni = '999'; row.cbs = '999';   // 행의 카운터를 쓰지 않고 다시 읽는다
        const run = spy(db, 'run');
        const par = spy(db_sql, 'select_cni_parent');
        try { await p((cb) => win.present(conn, row, cb)); } finally { run.restore(); par.restore(); }
        assert.deepStrictEqual([Number(row.cni), Number(row.cbs)], [3, 3]);
        assert.strictEqual(run.calls.length, 1, 'present 의 질의가 ' + run.calls.length + '개다');
        assert.strictEqual(par.calls.length, 1);
        no_hide_keys(row, '컨테이너 표현');

        // 넘었으면 b 위에서 구한 경계의 보이는 건수
        await raw("update cnt set mni = '2' where ri = ?", [c]);
        const row2 = await target(c);
        await p((cb) => win.present(conn, row2, cb));
        assert.deepStrictEqual([Number(row2.cni), Number(row2.cbs)], [2, 2]);
        no_hide_keys(row2, '컨테이너 표현');
    });

    test('discovery — 결과의 컨테이너로 cnt_hide 를 한 번 읽는다', async () => {
        const a = await make_cnt('disc-a', 10, BIG);
        const b = await make_cnt('disc-b', 10, BIG);
        await fill(a, names('x', 4));
        await fill(b, names('y', 2));
        await mark(a, 'x2', 2, 2);
        const found = {};
        for (const ri of [a, b, a + '/x1', a + '/x2', a + '/x3', a + '/x4', b + '/y1', b + '/y2']) { found[ri] = await target(ri); }
        const hin = spy(db_sql, 'select_cnt_hide_in');
        const ins = spy(db_sql, 'select_cnt_counters_in');
        let stat;
        try { stat = await p((cb) => win.filter_found(conn, found, true, cb)); } finally { hin.restore(); ins.restore(); }
        assert.strictEqual(hin.calls.length, 1, 'cnt_hide 를 ' + hin.calls.length + '번 읽었다');
        assert.deepStrictEqual(hin.calls[0][1].slice().sort(), [a, b].sort());
        assert.strictEqual(ins.calls.length, 0, '결과에 있는 컨테이너의 카운터를 다시 읽었다');
        assert.deepStrictEqual(Object.keys(found), [a, b, a + '/x3', a + '/x4', b + '/y1', b + '/y2']);
        assert.strictEqual(stat.removed, 2);
        assert.deepStrictEqual([Number(found[a].cni), Number(found[a].cbs)], [2, 2]);
        assert.deepStrictEqual([Number(found[b].cni), Number(found[b].cbs)], [2, 2]);
        no_hide_keys(found[a], 'discovery 의 컨테이너 행');
        no_hide_keys(found[b], 'discovery 의 컨테이너 행');
    });

    test('discovery(fu=1) — 부모가 결과에 없으면 select_cnt_counters_in 이 경계를 싣는다', async () => {
        const a = await make_cnt('fu1', 10, BIG);
        await fill(a, names('u', 3));
        await mark(a, 'u1', 1, 1);
        const found = {};
        for (const ri of [a + '/u1', a + '/u2', a + '/u3']) { found[ri] = await target(ri); }
        const hin = spy(db_sql, 'select_cnt_hide_in');
        const ins = spy(db_sql, 'select_cnt_counters_in');
        try { await p((cb) => win.filter_found(conn, found, false, cb)); } finally { hin.restore(); ins.restore(); }
        assert.strictEqual(ins.calls.length, 1);
        assert.strictEqual(hin.calls.length, 0, '결과에 컨테이너가 없는데 cnt_hide 를 따로 읽었다');
        assert.deepStrictEqual(Object.keys(found), [a + '/u2', a + '/u3']);
    });
    });
}

scenarios('trigger');
scenarios('app');

// ── SQL 함수 ─────────────────────────────────────────────────────────────────────────────────
test('cnt_hide 쓰기 — 있으면 바꾸고, 줄여도 0 밑으로 가지 않고, 지우면 없다 · 스윕 목록 · lookup 행 잠금', async () => {
    MODE = 'sql';
    const c = await make_cnt('fn', 2, BIG);
    await fill(c, names('a', 3));
    await mark(c, 'a1', 1, 1);
    await mark(c, 'a2', 5, 7);
    let h = await hide_row(c);
    assert.deepStrictEqual([h.cri, Number(h.hn), Number(h.hb)], [c + '/a2', 5, 7]);
    assert.strictEqual((await raw('select count(*) n from cnt_hide where ri = ?', [c]))[0].n, 1);

    const rows = await p((cb) => db_sql.select_cnt_hide_in(conn, [c, '/Mobius/none'], cb));
    assert.deepStrictEqual(rows.map((r) => [r.ri, r.ct, r.cri, Number(r.hn), Number(r.hb)]), [[c, h.ct, c + '/a2', 5, 7]]);

    await p((cb) => db_sql.reduce_cnt_hide(conn, c, 2, 10, cb));
    h = await hide_row(c);
    assert.deepStrictEqual([Number(h.hn), Number(h.hb)], [3, 0], '줄이기가 상대값이 아니거나 0 밑으로 갔다');

    const list = await p((cb) => db_sql.select_hide_containers(conn, cb));
    const mine = list.filter((r) => r.ri === c);
    assert.strictEqual(mine.length, 1);
    assert.deepStrictEqual([String(mine[0].ty), Number(mine[0].cni), Number(mine[0].cbs), Number(mine[0].mni), Number(mine[0].mbs)],
        ['3', 3, 3, 2, BIG]);

    const locked = await p((cb) => db_sql.lock_lookup_row(conn, c, cb));
    assert.deepStrictEqual(locked.map((r) => r.ri), [c]);

    await p((cb) => db_sql.delete_cnt_hide(conn, c, cb));
    assert.strictEqual(await hide_row(c), null);
    assert.strictEqual((await p((cb) => db_sql.select_hide_containers(conn, cb))).filter((r) => r.ri === c).length, 0);
});

test('스윕 목록 질의는 cnt_hide 에서 시작한다 — 죽은 커넥션 시험의 from `cnt` 와 겹치지 않는다', async () => {
    const run = spy(db, 'run');
    try { await p((cb) => db_sql.select_hide_containers(conn, cb)); } finally { run.restore(); }
    assert.strictEqual(run.calls.length, 1);
    const sql = run.calls[0][0].toSQL().toNative().sql;
    assert.match(sql, /from `cnt_hide`/);
    assert.doesNotMatch(sql, /from `cnt`/);
});
