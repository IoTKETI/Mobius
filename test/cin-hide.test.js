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
//   - 경계를 세우는 두 연산(cin_window.freeze) — 한도를 바꾸는 PUT(본문에 mni · mbs) · cin 의 DELETE 는 숨은 cin 을 지우지
//     않고 그 순간의 실제 경계를 b 로 저장한다. 잠금 안에서 다시 본 DELETE 대상이 숨었으면 404-1 이고 아무것도 쓰지 않는다
// 읽는 쪽을 볼 때는 경계를 db_sql.upsert_cnt_hide 로 직접 심는다 — 세우는 연산과 떼어 본다.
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

// 세운 경계 — 경계 cin 과 그 이하의 건수 · 바이트(SQLite 는 TEXT 라 수로 바꾼다), 없으면 null
async function frozen(c) {
    const h = await hide_row(c);
    return h ? { cri: h.cri, hn: Number(h.hn), hb: Number(h.hb) } : null;
}

// 물리 행 — 숨은 것까지
async function children(pri) {
    return (await raw("select rn from lookup where pi = ? and ty = '4' order by ct, ri", [pri])).map((r) => r.rn);
}

async function counters(pri) {
    const r = (await raw('select cni, cbs from cnt where ri = ?', [pri]))[0];
    return { cni: parseInt(r.cni, 10), cbs: parseInt(r.cbs, 10) };
}

async function parent_st(pri) {
    return Number((await raw('select st from lookup where ri = ?', [pri]))[0].st);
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

    // ── 경계를 세우는 두 연산(cin_window.freeze) ─────────────────────────────────────────────
    // 컨테이너 PUT — request.resourceObj 는 update_resource 가 만든 새 값, request.pc 는 해석한 본문이다
    async function put(c, set, body) {
        const row = await target(c);
        const request = { ty: '3', rootnm: 'cnt', db_connection: conn,
            targetObject: { cnt: JSON.parse(JSON.stringify(row)) }, resourceObj: { cnt: Object.assign(row, set) },
            pc: { cnt: body === undefined ? Object.assign({}, set) : body } };
        const code = await new Promise((resolve) => resource._update_action(request, resolve));
        return { code, request };
    }

    // cin DELETE — row 를 주면 그 행(대상 조회가 앞서 준 것)으로 지운다
    async function del(ri, row) {
        const request = { db_connection: conn, resourceObj: { cin: row || await target(ri) } };
        return new Promise((resolve) => resource._delete_action(request, resolve));
    }

    test('한도를 올리는 PUT 은 숨은 cin 을 지우지 않고 다시 보이지도 않는다', async () => {
        const c = await make_cnt('raise', 1, BIG);
        await fill(c, ['h1', 'h2', 'h3']);
        const { code, request } = await put(c, { mni: '10' });
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(await children(c), ['h1', 'h2', 'h3'], '숨은 cin 을 지웠다');
        assert.deepStrictEqual(await visible(c), ['h3'], '숨어 있던 cin 이 다시 보인다');
        assert.strictEqual(Number(request.resourceObj.cnt.cni), 1);
        assert.deepStrictEqual(await frozen(c), { cri: c + '/h2', hn: 2, hb: 2 });
        assert.strictEqual(Number((await raw('select mni from cnt where ri = ?', [c]))[0].mni), 10, '새 한도를 쓰지 않았다');
        assert.strictEqual(await is_hidden(c + '/h2'), true);
        assert.deepStrictEqual(await la(c), ['h3']);
        assert.deepStrictEqual(await ol(c), ['h3']);
        no_hide_keys(request.resourceObj.cnt, 'PUT 응답');
    });

    test('보이는 cin 의 DELETE 는 숨은 cin 을 지우지 않는다', async () => {
        const c = await make_cnt('delvis', 3, BIG);
        await fill(c, names('k', 5));
        assert.strictEqual(await del(c + '/k5'), '200');
        assert.deepStrictEqual(await children(c), ['k1', 'k2', 'k3', 'k4'], '숨은 cin 을 지웠다');
        assert.deepStrictEqual(await visible(c), ['k3', 'k4'], 'k2 가 다시 보인다');
        assert.deepStrictEqual(await counters(c), { cni: 4, cbs: 4 });
        assert.deepStrictEqual(await frozen(c), { cri: c + '/k2', hn: 2, hb: 2 });
    });

    test('숨은 것이 없으면 경계를 쓰지 않는다 (PUT · DELETE)', async () => {
        const c = await make_cnt('nohide', 5, BIG);
        await fill(c, names('n', 3));
        assert.strictEqual((await put(c, { mni: '10' })).code, '200');
        assert.strictEqual(await frozen(c), null, 'PUT 이 숨은 것이 없는데 경계를 썼다');
        assert.strictEqual(await del(c + '/n3'), '200');
        assert.strictEqual(await frozen(c), null, 'DELETE 가 숨은 것이 없는데 경계를 썼다');
        assert.deepStrictEqual(await children(c), ['n1', 'n2']);

        // 경계가 이미 있고 그 위에 숨은 것이 없으면 있던 행을 그대로 둔다
        await mark(c, 'n1', 1, 1);
        const before = await hide_row(c);
        const up = spy(db_sql, 'upsert_cnt_hide');
        try {
            assert.strictEqual((await put(c, { mni: '20' })).code, '200');
            assert.strictEqual(await del(c + '/n2'), '200');
        } finally { up.restore(); }
        assert.strictEqual(up.calls.length, 0, '새로 숨은 것이 없는데 경계를 다시 썼다');
        assert.deepStrictEqual(await hide_row(c), before);
    });

    test('경계가 있는데 그 위에 새로 숨은 것이 있으면 b 를 올린다 — hn · hb 는 새 b 이하 전부', async () => {
        const c = await make_cnt('raiseb', 2, BIG);
        await fill(c, names('a', 5));
        await mark(c, 'a1', 1, 1);
        // b(a1) 보다 새 것은 a2 ~ a5 넷 — 한도 2 라 a2 · a3 이 숨는다. hn 은 a1 까지 센 물리 개수에서 보이는 둘을 뺀 것이다
        assert.strictEqual((await put(c, { mni: '10' })).code, '200');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/a3', hn: 3, hb: 3 });
        assert.deepStrictEqual(await children(c), names('a', 5));
        assert.deepStrictEqual(await visible(c), ['a4', 'a5']);
    });

    test('본문에 mni · mbs 가 없는 PUT 은 잠그지 않는다', async () => {
        const c = await make_cnt('nolock', 1, BIG);
        await fill(c, names('a', 3));
        const lock = spy(db_sql, 'lock_lookup_row');
        const tx = spy(db, 'transaction');
        let codes;
        try {
            codes = [
                (await put(c, {}, { lbl: ['k'] })).code,
                // 상속된 속성은 본문의 속성이 아니다 — 자기 속성만 본다
                (await put(c, {}, Object.create({ mni: '10', mbs: '10' }))).code
            ];
        } finally { lock.restore(); tx.restore(); }
        assert.deepStrictEqual(codes, ['200', '200']);
        assert.strictEqual(lock.calls.length, 0, '본문에 한도가 없는데 lookup 행을 잠갔다');
        assert.strictEqual(tx.calls.length, 0, '본문에 한도가 없는데 트랜잭션을 열었다');
        assert.strictEqual(await frozen(c), null);

        // mbs 하나만 있어도 잠근다
        const lock2 = spy(db_sql, 'lock_lookup_row');
        try { assert.strictEqual((await put(c, { mbs: String(BIG) })).code, '200'); } finally { lock2.restore(); }
        assert.strictEqual(lock2.calls.length, 1);
        assert.deepStrictEqual(lock2.calls[0][1], c);
        assert.deepStrictEqual(await frozen(c), { cri: c + '/a2', hn: 2, hb: 2 });
    });

    test('본문의 mni 가 null 이어도 경계를 세운다', async () => {
        const c = await make_cnt('nullmni', 1, BIG);
        await fill(c, ['h1', 'h2', 'h3']);
        // update_resource 가 null 을 보존 정책 값으로 바꾼다(resource.null_on_update) — 본문에는 null 그대로 남는다
        const policy = require(M('cnt.js')).retention_default(c, 'mni');
        const { code, request } = await put(c, { mni: policy }, { mni: null });
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(await children(c), ['h1', 'h2', 'h3']);
        assert.deepStrictEqual(await visible(c), ['h3'], '보존 정책 값으로 한도가 올라 숨었던 cin 이 다시 보인다');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/h2', hn: 2, hb: 2 });
        assert.strictEqual(Number(request.resourceObj.cnt.cni), 1);
    });

    test('잠금 안 재확인 — 대상 조회 뒤 생긴 cin 이 대상을 숨기면 404-1, 아무것도 바뀌지 않는다', async () => {
        const c = await make_cnt('recheck', 3, BIG);
        await fill(c, ['o2', 'o3', 'o4']);
        const tgt = await target(c + '/o2');
        assert.strictEqual(await p((cb) => win.target_hidden(conn, tgt, cb)), false, '대상 조회 때는 보인다');
        assert.strictEqual(await create_cin(c, 'o5', 'v'), '200');   // 대상 조회와 잠금 사이에 생긴 cin
        const snap = async () => ({ children: await children(c), hide: await hide_row(c), counters: await counters(c), st: await parent_st(c) });
        const before = await snap();
        const code = await new Promise((r) => resource._delete_action({ db_connection: conn, resourceObj: { cin: tgt } }, r));
        assert.strictEqual(code, '404-1');
        assert.deepStrictEqual(await snap(), before, '숨은 cin 을 가리킨 DELETE 가 무언가를 바꿨다');
        // 되돌린 뒤 커넥션이 트랜잭션 밖이다 — 다음 쓰기가 그대로 남는다
        assert.strictEqual(await del(c + '/o5'), '200');
        assert.deepStrictEqual(await children(c), ['o2', 'o3', 'o4']);
    });

    // cin DELETE 의 부모 갱신(st, 앱이 세는 모드면 cni · cbs 도)은 경계를 세우고 행을 지운 그 트랜잭션 안이다. 커밋 뒤 따로
    // 내리면 그 틈에 카운터가 실제 행보다 하나 많고, 그 틈에 도는 다른 freeze(같은 컨테이너의 DELETE · 한도 PUT)가 오래된 쪽을
    // 카운터로 세어 하나를 더 숨기고 그 경계를 저장한다 — 한도 안인 컨테이너에서 cin 하나가 영영 숨고 스윕이 지운다(리뷰 장면).
    test('cin DELETE — 커밋 직후 부모 카운터 · st 가 이미 바뀌어 있고, 그 틈의 freeze 가 하나 더 숨기지 않는다', async () => {
        const c = await make_cnt('gap', 3, BIG);
        await fill(c, ['r1', 'r2', 'r3']);
        const st0 = await parent_st(c);
        const real = win.freeze;
        let at_commit = null, inner = null, oops = null;
        // A(r3 삭제)의 freeze 가 커밋한 바로 뒤, A 의 나머지(after_row_deleted)보다 먼저 끼어든다 — 한 번만
        win.freeze = function (cn, pi, tg, act, cb) {
            win.freeze = real;
            real(cn, pi, tg, act, async function (e, r) {
                try {
                    at_commit = { counters: await counters(c), rows: (await children(c)).length, st: await parent_st(c) };
                    // 그 틈에 r4 를 만들고 B 가 r2 를 지운다
                    inner = { created: await create_cin(c, 'r4', 'v'), deleted: await del(c + '/r2') };
                } catch (x) { oops = x; }
                cb(e, r);
            });
        };
        let code;
        try { code = await del(c + '/r3'); } finally { win.freeze = real; }
        if (oops) { throw oops; }
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(inner, { created: '200', deleted: '200' });
        assert.deepStrictEqual(await children(c), ['r1', 'r4']);
        assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 2 });
        assert.deepStrictEqual(await visible(c), ['r1', 'r4'], '한도 안인 컨테이너에서 cin 이 숨었다');
        assert.strictEqual(await frozen(c), null, '한도 안인데 경계를 세웠다');
        assert.strictEqual(await parent_st(c), st0 + 3, '부모 st 를 두 번 올렸거나 빠뜨렸다');
        assert.deepStrictEqual(at_commit, { counters: { cni: 2, cbs: 2 }, rows: 2, st: st0 + 1 },
            '커밋 직후 부모 카운터 · st 가 지운 행을 아직 반영하지 않았다 — 부모 갱신이 트랜잭션 밖이다');
    });

    test('freeze 는 트랜잭션 안에서 lookup 행부터 잠근다', async () => {
        const order = [];
        function watch(obj, name) {
            const orig = obj[name];
            obj[name] = function () { order.push(name); return orig.apply(this, arguments); };
            return () => { obj[name] = orig; };
        }
        const c = await make_cnt('order', 1, BIG);
        await fill(c, names('a', 3));
        const row = await target(c + '/a3');
        let undo = ['lock_lookup_row', 'select_cni_parent', 'upsert_cnt_hide', 'delete_ri_lookup', 'update_parent_by_delete'].map((n) => watch(db_sql, n));
        undo.push(watch(db, 'transaction'));
        let code;
        try { code = await del(null, row); } finally { undo.forEach((f) => f()); }
        assert.strictEqual(code, '200');
        // 앱이 세는 모드의 update_parent_by_delete 는 안에서 transaction 을 한 번 더 부른다(중첩이라 본문만 돈다) — 앞 여섯만 본다.
        // 트랜잭션 안에 있는지는 위 「커밋 직후 부모 카운터」 시험이 본다
        assert.deepStrictEqual(order.slice(0, 6), ['transaction', 'lock_lookup_row', 'select_cni_parent', 'upsert_cnt_hide', 'delete_ri_lookup',
            'update_parent_by_delete'], 'DELETE 의 순서');
        assert.strictEqual(order.filter((n) => n === 'update_parent_by_delete').length, 1, '부모 갱신을 두 번 했다');

        order.length = 0;
        undo = ['lock_lookup_row', 'select_cni_parent', 'upsert_cnt_hide', 'update_cnt'].map((n) => watch(db_sql, n));
        undo.push(watch(db, 'transaction'));
        let r;
        try { r = await put(c, { mni: '1' }); } finally { undo.forEach((f) => f()); }
        assert.strictEqual(r.code, '200');
        // get_cni_count 와 응답의 present 도 select_cni_parent 를 읽는다 — 잠금 뒤다
        assert.deepStrictEqual(order.slice(0, 3), ['transaction', 'lock_lookup_row', 'select_cni_parent'], 'PUT 의 순서');
        assert.ok(order.indexOf('update_cnt') > order.indexOf('lock_lookup_row'));
    });

    test('freeze — act 가 실패하면 세운 경계도 되돌리고 실패를 올린다', async () => {
        const c = await make_cnt('rollback', 1, BIG);
        await fill(c, ['r1', 'r2', 'r3']);
        const out = await new Promise((resolve) => win.freeze(conn, c, null,
            (t, done) => done(true, { code: 'ER_X', message: 'boom' }),
            (err, res) => resolve({ err, res })));
        assert.ok(out.err, '실패를 올리지 않았다');
        assert.deepStrictEqual(out.res, { code: 'ER_X', message: 'boom' });
        assert.strictEqual(await frozen(c), null, 'act 가 실패했는데 경계가 남았다');

        const ok = await new Promise((resolve) => win.freeze(conn, c, null,
            (t, done) => done(null, 'written'), (err, res) => resolve({ err, res })));
        assert.deepStrictEqual(ok, { err: null, res: { hidden: false, res: 'written' } });
        assert.deepStrictEqual(await frozen(c), { cri: c + '/r2', hn: 2, hb: 2 });
    });

    // ── 스윕(purge_sweep → delete_oldest → cin_window.purge) ─────────────────────────────────
    // 경계는 실제 PUT 으로 세운다 — mni 1 에 cin n 건, PUT 으로 한도를 바꾸면 그 순간 숨은 n - 1 건이 b 이하다.
    async function frozen_by_put(rn, n, mni) {
        const c = await make_cnt(rn, 1, BIG);
        await fill(c, names('s', n));
        assert.strictEqual((await put(c, { mni: String(mni) })).code, '200');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s' + (n - 1), hn: n - 1, hb: n - 1 });
        return c;
    }

    const purge = (c, opts) => p((cb) => win.purge(conn, c, opts || {}, cb));

    // 스윕 한 바퀴. 이 파일의 다른 시험이 남긴 컨테이너(경계 · 한도를 넘은 것 · 한도가 수가 아닌 것)를 건드리지 않게 두 목록을
    // ris 로 줄인다 — 넘은 목록은 상한(limit)에 잘리지 않게 넉넉히 읽고 거른다. hides 를 주면 경계 목록 질의를 그것으로 바꾼다.
    async function sweep(ris, hides) {
        const over = db_sql.select_over_limit, hide = db_sql.select_hide_containers;
        const keep = (cb) => (e, rows) => cb(e, e ? rows : (rows || []).filter((r) => ris.indexOf(r.ri) >= 0));
        db_sql.select_over_limit = function (cn, limit, cb) { return over.call(this, cn, 100000, keep(cb)); };
        db_sql.select_hide_containers = hides || function (cn, cb) { return hide.call(this, cn, keep(cb)); };
        const errors = [];
        const l = console.log, e = console.error;
        console.log = () => {};
        console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
        try {
            const report = await p((cb) => db_sql.purge_sweep(conn, { limit: 100 }, cb));
            return { report, errors };
        } finally {
            console.log = l; console.error = e;
            db_sql.select_over_limit = over; db_sql.select_hide_containers = hide;
        }
    }

    test('스윕은 경계가 있으면 한도 안인 컨테이너도 고른다', async () => {
        const a = await frozen_by_put('sw-under', 25, 30);   // 물리 25 ≤ 새 한도 30 — 027 인덱스로는 못 찾는다
        const b = await frozen_by_put('sw-both', 25, 2);     // 물리 25 > 2 — 두 목록에 다 있다
        assert.deepStrictEqual(await visible(a), ['s25']);
        assert.deepStrictEqual(await visible(b), ['s25']);
        const { report, errors } = await sweep([a, b]);
        assert.deepStrictEqual(errors, []);
        assert.strictEqual(report.scanned, 2, 'scanned 는 두 목록을 ri 로 합친 수다(한도 안인 a 를 고르고, 두 목록에 다 있는 b 는 한 번)');
        assert.deepStrictEqual([report.failed, report.purged, report.deleted], [0, 2, 48]);
        for (const c of [a, b]) {
            assert.deepStrictEqual(await children(c), ['s25'], c);
            assert.strictEqual(await hide_row(c), null, c + ' 의 경계 행이 남았다');
            assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 }, c);
        }
        // 숨었던 s24 가 다시 보이지 않았다 — b 는 한도가 2 라 s24 가 한도 안이다
        assert.deepStrictEqual(await visible(b), ['s25']);
    });

    test('스윕은 한도가 수가 아니면 경계가 있어도 건너뛴다 — 숨은 것은 그대로 숨는다', async () => {
        const c = await frozen_by_put('sw-nolimit', 4, 30);
        await raw("update cnt set mni = 'x' where ri = ?", [c]);
        const { report } = await sweep([c]);
        assert.deepStrictEqual([report.scanned, report.failed, report.deleted], [1, 1, 0]);
        assert.deepStrictEqual(await children(c), names('s', 4));
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s3', hn: 3, hb: 3 });
        assert.deepStrictEqual(await visible(c), ['s4']);
    });

    test('1단계 — 오래된 것부터 지우며 hn · hb 를 줄인다', async () => {
        const c = await frozen_by_put('ph1', 25, 30);
        const r = await purge(c, { budgetMs: -1 });
        assert.strictEqual(r.done, false, '예산을 넘겼는데 끝났다고 한다');
        assert.strictEqual(r.deleted, win.PURGE_CHUNK, '한 조각만 지워야 한다');
        assert.deepStrictEqual(await children(c), names('s', 25).slice(r.deleted), '오래된 것부터 지우지 않았다');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s24', hn: 24 - r.deleted, hb: 24 - r.deleted },
            'hn · hb 가 지운 만큼 줄지 않았다');
        assert.deepStrictEqual(await counters(c), { cni: 25 - r.deleted, cbs: 25 - r.deleted },
            '물리 카운터가 지운 만큼 줄지 않았다(또는 두 번 줄었다)');
        assert.deepStrictEqual(await visible(c), ['s25']);
        assert.deepStrictEqual(await la(c), ['s25']);
        assert.deepStrictEqual(await ol(c), ['s25']);
        const row = await target(c);
        await p((cb) => win.present(conn, row, cb));
        assert.deepStrictEqual([Number(row.cni), Number(row.cbs)], [1, 1]);
    });

    test('1단계 — 실제로 지운 것만 센다 (다른 주체가 먼저 지운 행은 hn · 카운터에서 빼지 않는다)', async () => {
        const c = await frozen_by_put('ph1-gone', 25, 30);
        const orig = db_sql.select_cin_upto;
        let gone = null;
        // 첫 조각의 행을 읽은 바로 뒤 그 가운데 가장 오래된 것을 따로 지운다 — 그 행의 delete_cin_one 은 0 건이다
        db_sql.select_cin_upto = function (cn, pi, w, n, cb) {
            orig.call(this, cn, pi, w, n, (e, rows) => {
                if (e || gone || pi !== c || !rows.length) { return cb(e, rows); }
                gone = rows[0].ri;
                db.run(db.raw('delete from lookup where ri = ?', [gone]), cn, () => cb(e, rows));
            });
        };
        let r;
        try { r = await purge(c, { budgetMs: -1 }); } finally { db_sql.select_cin_upto = orig; }
        assert.strictEqual(gone, c + '/s1');
        assert.strictEqual(r.deleted, win.PURGE_CHUNK - 1, '지우지 않은 행까지 셌다');
        assert.deepStrictEqual(await children(c), names('s', 25).slice(win.PURGE_CHUNK));
        // hn 은 purge 가 지운 만큼만 준다 — 따로 지운 한 건은 어긋남(설계 4.7)으로 남고, 경계 행을 지울 때 함께 사라진다
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s24', hn: 24 - r.deleted, hb: 24 - r.deleted });
        // 트리거는 따로 지운 행도 셌고, 앱이 세는 모드는 purge 가 지운 것만 내렸다
        const n = (MODE === 'trigger') ? 15 : 16;
        assert.deepStrictEqual(await counters(c), { cni: n, cbs: n });
    });

    test('1단계 — b 이하가 없으면 경계 행을 지운다', async () => {
        const c = await frozen_by_put('ph1-end', 25, 30);
        assert.deepStrictEqual(await purge(c), { deleted: 24, done: true });
        assert.strictEqual(await hide_row(c), null);
        assert.deepStrictEqual(await children(c), ['s25']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 });
        assert.deepStrictEqual(await visible(c), ['s25']);

        // b 이하가 꼭 한 조각이면 다음 조각(0건)에서 지운다
        const d = await frozen_by_put('ph1-full', win.PURGE_CHUNK + 1, 30);
        assert.deepStrictEqual(await purge(d), { deleted: win.PURGE_CHUNK, done: true });
        assert.strictEqual(await hide_row(d), null);
        assert.deepStrictEqual(await children(d), ['s' + (win.PURGE_CHUNK + 1)]);

        // hn 이 어긋나 있어도(남은 행보다 크다) b 이하가 남지 않으면 지운다 — 오차가 경계와 함께 사라진다
        const e = await make_cnt('ph1-drift', 10, BIG);
        await fill(e, names('a', 3));
        await mark(e, 'a2', 99, 99);
        assert.deepStrictEqual(await purge(e), { deleted: 2, done: true });
        assert.strictEqual(await hide_row(e), null);
        assert.deepStrictEqual(await children(e), ['a3']);
        assert.deepStrictEqual(await counters(e), { cni: 1, cbs: 1 });
    });

    test('2단계는 조각마다 경계 행을 확인하고, 생기면 멈춘다', async () => {
        const c = await make_cnt('ph2', BIG, BIG);
        await fill(c, names('s', 25));
        await raw("update cnt set mni = '1' where ri = ?", [c]);   // 경계 없이 한도를 낮춘다 — 24건이 숨는다
        assert.strictEqual(await hide_row(c), null);
        const b = (await raw('select ct, ri from lookup where ri = ?', [c + '/s20']))[0];
        const orig = db_sql.select_cnt_hide_in;
        let inserted = 0;
        // 한 조각을 지운 뒤의 확인 앞에서, 그사이 두 연산이 경계를 세운 것처럼 같은 커넥션으로 cnt_hide 행을 끼워 넣는다
        db_sql.select_cnt_hide_in = function (cn, ris, cb) {
            const self = this, args = arguments;
            db.run(db.raw("select count(*) n from lookup where pi = ? and ty = '4'", [c]), cn, (e, rows) => {
                if (e || inserted || Number(rows[0].n) === 25) { return orig.apply(self, args); }
                inserted++;
                db_sql.upsert_cnt_hide(cn, c, { ct: b.ct, ri: b.ri }, 10, 10, () => orig.apply(self, args));
            });
        };
        let r;
        try { r = await purge(c); } finally { db_sql.select_cnt_hide_in = orig; }
        assert.strictEqual(inserted, 1, '한 조각을 지운 뒤 경계를 다시 확인하지 않았다');
        assert.deepStrictEqual(r, { deleted: win.PURGE_CHUNK, done: false }, '경계가 생겼는데 멈추지 않았다');
        assert.deepStrictEqual(await children(c), names('s', 25).slice(win.PURGE_CHUNK), '끼워 넣은 b 이하를 지웠다');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s20', hn: 10, hb: 10 });
        assert.deepStrictEqual(await counters(c), { cni: 15, cbs: 15 });

        // 다음 바퀴는 1단계부터 — b 이하를 hn 을 줄이며 지우고 경계 행을 지운 뒤 2단계가 나머지를 지운다
        assert.deepStrictEqual(await purge(c), { deleted: 14, done: true });
        assert.strictEqual(await hide_row(c), null);
        assert.deepStrictEqual(await children(c), ['s25']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 });
    });

    test('경계 목록 질의가 실패해도 넘은 컨테이너는 지운다', async () => {
        const c = await make_cnt('sw-hidefail', 1, BIG);
        await fill(c, names('s', 12));
        const { report, errors } = await sweep([c], function (cn, cb) { cb(true, { message: 'boom' }); });
        assert.deepStrictEqual([report.scanned, report.failed, report.purged, report.deleted], [1, 0, 1, 11]);
        assert.deepStrictEqual(await children(c), ['s12']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 });
        assert.strictEqual(errors.length, 1, '실패를 한 줄로 남기지 않았다: ' + JSON.stringify(errors));
        assert.match(errors[0], /boom/);
    });

    // ── 고아 lookup 행(cin 행이 없는 ty 4) ───────────────────────────────────────────────────
    // 카운터(cni · cbs)와 hn · hb 는 cin 행의 단위다 — 029 의 트리거는 cin 행이 들어올 때 올리고 lookup 행을 지울 때 cin 행이
    // 있어야 내리며, 정합 · 스윕의 실측도 cin 행을 센다. 고아는 옛 생성 실패로 남은 것과 같은 상태로 심는다 — cin 행을 지우고
    // 카운터에서 그 몫을 뺀다(트리거가 센 적 없는 행). 정리는 고아도 지우지만 카운터 · hn · hb 에서 세면 안 된다 — 세면 hn 이
    // b 이하에 남은 cin 보다 작아져 b 보다 새 cin 의 개수(cni - hn)가 부풀고 가장 오래된 보이는 cin 이 숨는다. 그 사이 freeze 가
    // 돌면 그 숨음을 b 로 굳히고 스윕이 지운다(최종 리뷰 I-1).
    async function orphan(c, rn) {
        const ri = c + '/' + rn;
        const cs = Number((await raw('select cs from cin where ri = ?', [ri]))[0].cs);
        await raw('delete from cin where ri = ?', [ri]);
        await raw('update cnt set cni = cni - 1, cbs = cbs - ? where ri = ?', [cs, c]);
    }
    // 실제 cin 행 — 카운터가 세는 단위
    async function cin_rows(c) {
        const r = (await raw('select count(*) n, coalesce(sum(cs), 0) s from cin where pi = ?', [c]))[0];
        return { cni: Number(r.n), cbs: Number(r.s) };
    }
    // 보이는 것 · 컨테이너 표현 · la · ol
    async function shown(c) {
        const row = await target(c);
        await p((cb) => win.present(conn, row, cb));
        return { visible: await visible(c), present: [Number(row.cni), Number(row.cbs)], la: await la(c), ol: await ol(c) };
    }

    test('1단계 — b 이하의 고아 lookup 행은 지우되 hn · 카운터에서 세지 않는다 (보이는 것 · 표현 그대로, 그 사이의 freeze 가 더 숨기지 않는다)', async () => {
        // mni 3 에 25건 — s5(첫 조각)와 s22(b 자신)가 고아다. PUT 이 새 쪽으로 세어 b 를 s22 에 세운다(b 이하 cin 20건)
        const c = await make_cnt('orph1', 3, BIG);
        await fill(c, names('s', 25));
        await orphan(c, 's5');
        await orphan(c, 's22');
        assert.strictEqual((await put(c, { mni: '3' })).code, '200');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: 20, hb: 20 });
        assert.deepStrictEqual(await counters(c), await cin_rows(c));
        let want = { visible: ['s23', 's24', 's25'], present: [3, 3], la: ['s25'], ol: ['s23'] };
        assert.deepStrictEqual(await shown(c), want);

        // 첫 조각 — s1 ~ s10(그 가운데 s5 가 고아)을 지운다. 지운 lookup 행은 10, 센 cin 은 9
        assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: 10, done: false });
        assert.deepStrictEqual(await children(c), names('s', 25).slice(10));
        assert.deepStrictEqual(await shown(c), want, '첫 조각 뒤 보이는 것 · 표현이 바뀌었다');
        assert.deepStrictEqual(await counters(c), await cin_rows(c), '카운터가 실제 cin 행과 다르다');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: 11, hb: 11 }, 'hn · hb 가 b 이하에 남은 cin 과 다르다');

        // 그 사이의 freeze — 보이는 cin 을 지운다. 새로 숨는 것이 없어 경계를 다시 쓰지 않는다
        assert.strictEqual(await del(c + '/s25'), '200');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: 11, hb: 11 }, 'freeze 가 경계를 옮겼다');
        assert.deepStrictEqual(await counters(c), await cin_rows(c));
        want = { visible: ['s23', 's24'], present: [2, 2], la: ['s24'], ol: ['s23'] };
        assert.deepStrictEqual(await shown(c), want, 'freeze 뒤 보이던 cin 이 숨었다');

        // 둘째 조각 — s11 ~ s20
        assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: 10, done: false });
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: 1, hb: 1 });
        assert.deepStrictEqual(await counters(c), await cin_rows(c));
        assert.deepStrictEqual(await shown(c), want, '둘째 조각 뒤 보이는 것 · 표현이 바뀌었다');

        // 셋째 조각 — s21 과 b 자신(고아 s22). b 이하가 남지 않아 경계 행을 지운다
        assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: 2, done: false });
        assert.strictEqual(await hide_row(c), null);
        assert.deepStrictEqual(await children(c), ['s23', 's24']);
        assert.deepStrictEqual(await counters(c), await cin_rows(c));
        assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 2 });
        assert.deepStrictEqual(await shown(c), want, '1단계를 마친 뒤 보이는 것 · 표현이 바뀌었다');

        // 끝난 뒤의 freeze — 새로 숨기는 것이 없는 한도 PUT
        assert.strictEqual((await put(c, { mni: '3' })).code, '200');
        assert.strictEqual(await frozen(c), null, '숨은 것이 없는데 경계를 세웠다');
        assert.deepStrictEqual(await shown(c), want);
        assert.deepStrictEqual(await purge(c), { deleted: 0, done: true });
    });

    test('1단계 — b 위의 고아는 지우지 않는다 (보이는 것 · 표현 그대로)', async () => {
        // b(s22)를 세운 뒤 다섯을 더 만들어 b 위가 lookup 8행이다 — 그 가운데 보이는 s29 가 고아, b 이하의 s5 도 고아.
        // b 위가 한도의 두 배를 넘어 경계를 새 쪽으로 센다 — 행만 보므로 고아가 있어도 b 가 있을 때와 없을 때가 같다
        // (오래된 쪽은 cin 단위 카운터로 lookup 행을 세어 b 위의 고아만큼 어긋난다 — 이 브랜치 앞의 창 의미, 최종 리뷰).
        const c = await make_cnt('orph-above', 3, BIG);
        await fill(c, names('s', 25));
        await orphan(c, 's5');
        assert.strictEqual((await put(c, { mni: '3' })).code, '200');
        assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: 21, hb: 21 });
        await fill(c, ['s26', 's27', 's28', 's29', 's30']);
        await orphan(c, 's29');
        const want = { visible: ['s28', 's29', 's30'], present: [3, 3], la: ['s30'], ol: ['s28'] };
        assert.deepStrictEqual(await shown(c), want);
        assert.deepStrictEqual(await counters(c), await cin_rows(c));

        for (const [deleted, hn] of [[10, 12], [10, 2]]) {
            assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: deleted, done: false });
            assert.deepStrictEqual(await frozen(c), { cri: c + '/s22', hn: hn, hb: hn });
            assert.deepStrictEqual(await counters(c), await cin_rows(c), '카운터가 실제 cin 행과 다르다');
            assert.deepStrictEqual(await shown(c), want, '조각 뒤 보이는 것 · 표현이 바뀌었다');
        }
        assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: 2, done: false });
        assert.strictEqual(await hide_row(c), null);
        assert.deepStrictEqual(await children(c), ['s23', 's24', 's25', 's26', 's27', 's28', 's29', 's30'], 'b 위를 지웠다');
        assert.deepStrictEqual(await counters(c), await cin_rows(c));
        assert.deepStrictEqual(await shown(c), want, '1단계를 마친 뒤 보이는 것 · 표현이 바뀌었다');
    });

    test('2단계 — 경계 이하의 고아는 지우되 카운터에서 세지 않는다', async () => {
        const c = await make_cnt('orph2', BIG, BIG);
        await fill(c, names('s', 15));
        await orphan(c, 's3');
        await raw("update cnt set mni = '1' where ri = ?", [c]);   // 경계 없이 한도를 낮춘다 — s15 만 보인다
        assert.deepStrictEqual(await purge(c, { budgetMs: -1 }), { deleted: 10, done: false });
        assert.deepStrictEqual(await children(c), names('s', 15).slice(10));
        assert.deepStrictEqual(await counters(c), await cin_rows(c), '카운터가 실제 cin 행과 다르다');
        assert.deepStrictEqual(await counters(c), { cni: 5, cbs: 5 });
        assert.deepStrictEqual(await visible(c), ['s15']);
        assert.deepStrictEqual(await purge(c), { deleted: 4, done: true });
        assert.deepStrictEqual(await children(c), ['s15']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 });
    });

    // 앱이 세는 모드의 부모 갱신(update_parent_by_delete)은 cin DELETE 의 freeze 트랜잭션 안이다 — 실패하면 삭제째 되돌리고 500-1.
    // 저장된 카운터가 어긋나 0 이면 빼기가 0 밑으로 가지 않아야 한다(MySQL 의 두 컬럼은 bigint unsigned 라 문장이 실패한다).
    test('cin DELETE — 저장된 cni · cbs 가 0 이어도 200 이고 0 에서 멈춘다', async () => {
        const c = await make_cnt('zero', BIG, BIG);
        await fill(c, ['z1', 'z2']);
        await raw("update cnt set cni = '0', cbs = '0' where ri = ?", [c]);
        assert.strictEqual(await del(c + '/z2'), '200');
        assert.deepStrictEqual(await children(c), ['z1']);
        assert.deepStrictEqual(await counters(c), { cni: 0, cbs: 0 }, '0 밑으로 갔다');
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
