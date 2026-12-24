'use strict';
// 컨테이너 한도(mni · mbs)를 넘은 cin 은 생성이 지우지 않고 **숨긴다**(mobius/cin_window.js, 2026-12-18 사용자 결정).
//
// 생성 요청 안에서 지우던 판(옛 cin_limit.js)은 같은 컨테이너에 몰린 요청들이 같은 "가장 오래된 행" 의 잠금을 줄지어
// 기다려 꼬리 지연이 길었다. 생성은 넣기만 하고, 읽을 때 한도 밖 cin 을 숨기며, 실제 삭제는 주기 스윕이 한다.
//
// 이 파일이 보는 것:
//   - 생성은 지우지 않는다
//   - 무엇이 숨는가 — 최신부터 mni 건 안이면서 최신부터 더한 cs 가 mbs 를 넘지 않는 범위 밖(ATS DMR_CRE_007 · 008)
//   - 경계를 구하는 비용 — 숨길 건수와 보이는 건수 중 작은 쪽만큼만 읽는다, 넘지 않았으면 읽지 않는다
//   - 읽는 자리 — cin 대상 · la · ol · 컨테이너 표현 · discovery(rcn=4·5·6 포함)
//   - 지우는 자리 — purge(경계 이하만), 한도를 높이는 PUT · 넘친 컨테이너에서 보이는 cin 을 지우는 DELETE 는 먼저 지운다
//   - 주기 스윕 — 한 바퀴 100건 상한 없이, 앞 바퀴 확인 없이
// 같은 장면을 두 모드로 돈다 — trigger(카운터를 lookup 트리거 026 이 센다) · app(트리거가 없는 DB, 앱이 센다).

const test = require('node:test');
const { describe, before } = test;
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-cinwindow-' + process.pid + '.db');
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
let seq = 0;
let MODE = 'trigger';

async function make_cnt(rn, mni, mbs) {
    rn = MODE + '-' + rn;
    const ri = '/Mobius/' + rn;
    await p((cb) => db_sql.insert_cnt(conn, {
        pi: '/Mobius', ri: ri, ty: 3, ct: '20261218T000000', st: 0, rn: rn,
        lt: '20261218T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: 'cnt-' + rn, spi: 'cb', cr: 'Ctest', mni: String(mni), mbs: String(mbs), mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    }, cb));
    return ri;
}

// app.js 의 대상 조회가 주는 것과 같은 행 — lookup 과 그 타입 표를 합친 것(makeObject 를 거친다)
async function target(ri) {
    const rows = await p((cb) => db_sql.select_resource_from_url(conn, ri, null, cb));
    const row = JSON.parse(JSON.stringify(rows[0]));
    global.makeObject(row);
    return row;
}

function cs_of(con) { return Buffer.byteLength(con, 'utf8'); }

async function create_cin(pri, rn, con, ct) {
    const par = await target(pri);
    seq++;
    const t = ct || ('20261218T' + String(100000 + seq).slice(-6));
    const request = {
        rootnm: 'cin',
        ty: '4',
        db_connection: conn,
        targetObject: { cnt: par },
        resourceObj: { cin: {
            pi: pri, ri: pri + '/' + rn, ty: 4, ct: t, st: 0, rn: rn,
            lt: t, et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
            sri: '4-' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: cs_of(con), or: '', con: con
        } }
    };
    return new Promise((resolve) => {
        let calls = 0;
        resource._create_action(request, function (code) { calls++; resolve({ code, calls }); });
    });
}

async function fill(pri, names, con) {
    for (const rn of names) {
        const r = await create_cin(pri, rn, con || 'v');
        assert.strictEqual(r.code, '200', rn);
    }
}

async function children(pri) {
    return (await raw("select rn from lookup where pi = ? and ty = '4' order by ct, ri", [pri])).map((r) => r.rn);
}

async function counters(pri) {
    const r = (await raw('select cni, cbs from cnt where ri = ?', [pri]))[0];
    return { cni: parseInt(r.cni, 10), cbs: parseInt(r.cbs, 10) };
}

const wnd = (pi) => p((cb) => win.window(conn, pi, cb));

// 보이는 cin 이름 — 물리 행 중 숨지 않은 것
async function visible(pri) {
    const w = await wnd(pri);
    const rows = await raw("select ri, ct, rn from lookup where pi = ? and ty = '4' order by ct, ri", [pri]);
    return rows.filter((r) => !win.hidden(w, r)).map((r) => r.rn);
}

// 함수 호출을 센다 — 원본은 그대로 부른다
function spy(obj, name) {
    const orig = obj[name];
    const calls = [];
    obj[name] = function () { calls.push(Array.prototype.slice.call(arguments)); return orig.apply(this, arguments); };
    return { calls, restore: () => { obj[name] = orig; } };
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

    // ── 생성 ──────────────────────────────────────────────────────────────────────────────
    test('생성은 지우지 않는다 — mni=1 에 둘을 만들면 둘 다 남고 카운터는 둘을 센다', async () => {
        const c = await make_cnt('keep', 1, BIG);
        const first = await create_cin(c, 'ContentInstance', 'AnyValue');
        const second = await create_cin(c, 'ContentInstance2', 'AnyValue');
        assert.strictEqual(first.code, '200');
        assert.strictEqual(second.code, '200');
        assert.strictEqual(second.calls, 1);
        assert.deepStrictEqual(await children(c), ['ContentInstance', 'ContentInstance2']);
        assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 16 });
    });

    // ── 무엇이 숨는가 ──────────────────────────────────────────────────────────────────────
    test('ATS DMR_CRE_007 — mni=1: 첫 cin 이 숨고 보이는 것은 하나다', async () => {
        const c = await make_cnt('m1', 1, BIG);
        await fill(c, ['ContentInstance', 'ContentInstance2'], 'AnyValue');
        const w = await wnd(c);
        assert.strictEqual(w.ri, c + '/ContentInstance');
        assert.strictEqual(w.cni, 1);
        assert.strictEqual(w.cbs, 8);
        assert.strictEqual(await p((cb) => win.target_hidden(conn, null, cb)), false);
        assert.strictEqual(await p(async (cb) => win.target_hidden(conn, await target(c + '/ContentInstance'), cb)), true);
        assert.strictEqual(await p(async (cb) => win.target_hidden(conn, await target(c + '/ContentInstance2'), cb)), false);
    });

    test('ATS DMR_CRE_008 — mbs=10: 8바이트 둘이면 첫 cin 이 숨는다', async () => {
        const c = await make_cnt('b10', BIG, 10);
        await create_cin(c, 'ContentInstance', 'Content1');
        await create_cin(c, 'ContentInstance2', 'Content2');
        assert.deepStrictEqual(await visible(c), ['ContentInstance2']);
        const w = await wnd(c);
        assert.deepStrictEqual([w.cni, w.cbs], [1, 8]);
    });

    test('크기 한도는 모자란 바이트를 채울 만큼만 숨긴다 — 오래된 것부터', async () => {
        const c = await make_cnt('b12', BIG, 12);
        await fill(c, ['a1', 'a2', 'a3'], 'xxxx');
        await create_cin(c, 'a4', 'yyyyyy');   // 18 바이트 → 6 바이트를 비워야 한다 → a1 · a2
        assert.deepStrictEqual(await visible(c), ['a3', 'a4']);
        const w = await wnd(c);
        assert.deepStrictEqual([w.cni, w.cbs], [2, 10]);
    });

    test('같은 초에 만든 cin 은 ri 로 줄을 세운다 — la · ol 과 같은 순서', async () => {
        const c = await make_cnt('same', 1, BIG);
        await create_cin(c, 'ContentInstance', 'v', '20261218T000005');
        await create_cin(c, 'ContentInstance2', 'v', '20261218T000005');
        assert.deepStrictEqual(await visible(c), ['ContentInstance2']);
    });

    test('mni 를 0 으로 낮추면 모두 숨는다', async () => {
        const c = await make_cnt('zero', BIG, BIG);
        await fill(c, ['z1', 'z2', 'z3']);
        await raw("update cnt set mni = '0' where ri = ?", [c]);
        assert.deepStrictEqual(await visible(c), []);
        const w = await wnd(c);
        assert.deepStrictEqual([w.cni, w.cbs], [0, 0]);
    });

    test('카운터가 부풀어 있어도(실제는 한도 안) 숨기지 않는다', async () => {
        const c = await make_cnt('inflated', 5, BIG);
        await fill(c, ['f1', 'f2', 'f3']);
        await raw("update cnt set cni = '100' where ri = ?", [c]);
        assert.strictEqual(await wnd(c), null);
    });

    // ── 비용 ──────────────────────────────────────────────────────────────────────────────
    test('한도 안이면 행을 읽지 않는다 — window · present 는 카운터와 경계 한 행(select_cni_parent)', async () => {
        const c = await make_cnt('roomy', 100, BIG);
        await fill(c, ['r1', 'r2']);
        const side = spy(db_sql, 'select_cin_side');
        try {
            assert.strictEqual(await wnd(c), null);
            const row = await target(c);
            // present 는 행의 카운터를 쓰지 않고 다시 읽는다 — 숨김 경계(cnt_hide)는 행에 없어서다
            const run = spy(db, 'run');
            const par = spy(db_sql, 'select_cni_parent');
            try {
                await p((cb) => win.present(conn, row, cb));
                assert.strictEqual(run.calls.length, 1, 'present 가 한도 안인 컨테이너에 질의를 ' + run.calls.length + '개 냈다');
                assert.strictEqual(par.calls.length, 1, 'present 의 질의가 select_cni_parent 가 아니다');
            } finally { run.restore(); par.restore(); }
        } finally { side.restore(); }
        assert.strictEqual(side.calls.length, 0, '한도 안인데 cin 을 읽었다');
    });

    test('조금 넘었으면 오래된 쪽부터 숨길 만큼만 읽는다', async () => {
        const c = await make_cnt('few', 5, BIG);
        await fill(c, ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
        const side = spy(db_sql, 'select_cin_side');
        let w;
        try { w = await wnd(c); } finally { side.restore(); }
        assert.strictEqual(w.ri, c + '/e1');
        assert.ok(side.calls.length >= 1 && side.calls.every((a) => a[2] === 'asc'), '오래된 쪽부터 읽지 않았다');
        assert.ok(side.calls[0][4] <= 2, '숨길 1건에 ' + side.calls[0][4] + '건을 읽었다');
    });

    test('많이 넘었으면(mni 를 낮춘 뒤) 새 쪽부터 보이는 만큼만 읽는다', async () => {
        const c = await make_cnt('lowered', BIG, BIG);
        const names = [];
        for (let i = 0; i < 14; i++) { names.push('k' + String(i).padStart(2, '0')); }
        await fill(c, names);
        await raw("update cnt set mni = '3' where ri = ?", [c]);
        const side = spy(db_sql, 'select_cin_side');
        let w;
        try { w = await wnd(c); } finally { side.restore(); }
        assert.strictEqual(w.ri, c + '/k10');
        assert.deepStrictEqual([w.cni, w.cbs], [3, 3]);
        assert.ok(side.calls.every((a) => a[2] === 'desc'), '새 쪽부터 읽지 않았다');
        assert.ok(side.calls[0][4] <= 4, '보이는 3건에 ' + side.calls[0][4] + '건을 읽었다');
    });

    // ── 읽는 자리 ─────────────────────────────────────────────────────────────────────────
    test('la — 가장 새 cin 은 보통 숨지 않는다, mni 0 이면 없다', async () => {
        const c = await make_cnt('la', 2, BIG);
        await fill(c, ['l1', 'l2', 'l3']);
        let out = [];
        await p(async (cb) => win.select_latest(conn, await target(c), out, (code) => cb(code === '200' ? null : true, code)));
        assert.deepStrictEqual(out.map((r) => r.rn), ['l3']);
        await raw("update cnt set mni = '0' where ri = ?", [c]);
        out = [];
        await p(async (cb) => win.select_latest(conn, await target(c), out, (code) => cb(code === '200' ? null : true, code)));
        assert.deepStrictEqual(out, [], 'mni 0 인데 la 가 나왔다');
    });

    test('ol — 넘쳤으면 숨은 것 다음 것, 넘지 않았으면 가장 오래된 것', async () => {
        const c = await make_cnt('ol', 2, BIG);
        await fill(c, ['o1', 'o2', 'o3', 'o4']);
        let out = [];
        await p(async (cb) => win.select_oldest(conn, await target(c), out, (code) => cb(code === '200' ? null : true, code)));
        assert.deepStrictEqual(out.map((r) => r.rn), ['o3']);
        await raw("update cnt set mni = '10' where ri = ?", [c]);
        out = [];
        await p(async (cb) => win.select_oldest(conn, await target(c), out, (code) => cb(code === '200' ? null : true, code)));
        assert.deepStrictEqual(out.map((r) => r.rn), ['o1']);
    });

    test('컨테이너 표현의 cni · cbs 는 보이는 것만이다', async () => {
        const c = await make_cnt('present', 2, BIG);
        await fill(c, ['p1', 'p2', 'p3', 'p4'], 'abc');
        const row = await target(c);
        await p((cb) => win.present(conn, row, cb));
        assert.deepStrictEqual([row.cni, row.cbs], [2, 6]);
    });

    test('discovery · rcn=4 — 숨은 cin 을 빼고, 다른 컨테이너의 cin 은 두고, 컨테이너 행의 cni · cbs 를 고친다', async () => {
        const a = await make_cnt('disc-a', 1, BIG);
        const b = await make_cnt('disc-b', 10, BIG);
        await fill(a, ['x1', 'x2', 'x3']);
        await fill(b, ['y1', 'y2']);
        const found = {};
        for (const ri of [a, b, a + '/x1', a + '/x2', a + '/x3', b + '/y1', b + '/y2']) { found[ri] = await target(ri); }
        await p((cb) => win.filter_found(conn, found, true, cb));
        assert.deepStrictEqual(Object.keys(found), [a, b, a + '/x3', b + '/y1', b + '/y2']);
        // 한도 안인 컨테이너 행은 건드리지 않는다 — SQLite 는 TEXT 라 문자열 그대로다(응답 정규화가 수로 바꾼다)
        assert.deepStrictEqual([Number(found[a].cni), Number(found[b].cni)], [1, 2]);
    });

    test('discovery(fu=1) — 부모 컨테이너가 결과에 없으면 한 질의로 읽는다, cin 이 없으면 읽지 않는다', async () => {
        const a = await make_cnt('fu1', 1, BIG);
        await fill(a, ['u1', 'u2']);
        const found = { [a + '/u1']: await target(a + '/u1'), [a + '/u2']: await target(a + '/u2') };
        const ins = spy(db_sql, 'select_cnt_counters_in');
        try { await p((cb) => win.filter_found(conn, found, false, cb)); } finally { ins.restore(); }
        assert.strictEqual(ins.calls.length, 1);
        assert.deepStrictEqual(Object.keys(found), [a + '/u2']);

        const only_cnt = { [a]: await target(a) };
        const run = spy(db, 'run');
        try { await p((cb) => win.filter_found(conn, only_cnt, false, cb)); } finally { run.restore(); }
        assert.strictEqual(run.calls.length, 0, 'cin 이 없는 결과에 질의했다');
    });

    // ── 지우는 자리 ───────────────────────────────────────────────────────────────────────
    test('purge — 숨은 것만 지우고 카운터를 맞춘다, 몇 건씩 나눠 지운다', async () => {
        const c = await make_cnt('purge', 3, BIG);
        const names = [];
        for (let i = 0; i < 25; i++) { names.push('q' + String(i).padStart(2, '0')); }
        await fill(c, names, 'ab');
        const r = await p((cb) => win.purge(conn, c, {}, cb));
        assert.strictEqual(r.deleted, 22);
        assert.strictEqual(r.done, true);
        assert.deepStrictEqual(await children(c), ['q22', 'q23', 'q24']);
        assert.deepStrictEqual(await counters(c), { cni: 3, cbs: 6 });
        assert.strictEqual(await wnd(c), null);
        assert.ok(win.PURGE_CHUNK > 0 && win.PURGE_CHUNK < 22, '한 문장에 다 지운다');
    });

    test('purge — 숨은 것이 없으면 아무것도 지우지 않는다, 한도를 모르면 지우지 않는다', async () => {
        const c = await make_cnt('purge-none', 5, BIG);
        await fill(c, ['n1', 'n2']);
        assert.strictEqual((await p((cb) => win.purge(conn, c, {}, cb))).deleted, 0);
        await raw("update cnt set mni = 'x', cni = '9' where ri = ?", [c]);
        assert.strictEqual((await p((cb) => win.purge(conn, c, {}, cb))).deleted, 0);
        assert.deepStrictEqual(await children(c), ['n1', 'n2']);
        // 되돌린다 — 뒤의 스윕 시험이 이 컨테이너를 "한도가 비어 있다" 실패로 세지 않게
        await raw("update cnt set mni = '5', cni = '2' where ri = ?", [c]);
    });

    test('purge — 예산을 넘기면 멈추고 남은 것은 다음에 지운다', async () => {
        const c = await make_cnt('purge-budget', 1, BIG);
        const names = [];
        for (let i = 0; i < 3 * win.PURGE_CHUNK; i++) { names.push('g' + String(i).padStart(3, '0')); }
        await fill(c, names);
        const r = await p((cb) => win.purge(conn, c, { budgetMs: -1 }, cb));
        assert.strictEqual(r.done, false);
        assert.ok(r.deleted <= win.PURGE_CHUNK, '예산을 넘긴 뒤에도 지웠다: ' + r.deleted);
        const rest = await p((cb) => win.purge(conn, c, {}, cb));
        assert.strictEqual(rest.done, true);
        assert.deepStrictEqual(await children(c), [names[names.length - 1]]);
    });

    test('PUT 으로 한도를 높이면 숨은 cin 을 먼저 지운다 — 다시 보이지 않는다', async () => {
        const c = await make_cnt('raise', 1, BIG);
        await fill(c, ['h1', 'h2', 'h3']);
        const row = await target(c);
        const request = { ty: '3', rootnm: 'cnt', db_connection: conn,
            targetObject: { cnt: JSON.parse(JSON.stringify(row)) }, resourceObj: { cnt: Object.assign(row, { mni: '10' }) } };
        const code = await new Promise((resolve) => resource._update_action(request, resolve));
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(await children(c), ['h3'], '숨어 있던 cin 이 남아 다시 보인다');
        assert.deepStrictEqual(await visible(c), ['h3']);
        assert.strictEqual(Number(request.resourceObj.cnt.cni), 1);
    });

    test('PUT 으로 한도를 낮추면 지우지 않고 응답의 cni · cbs 는 보이는 것만이다', async () => {
        const c = await make_cnt('lower', BIG, BIG);
        await fill(c, ['d1', 'd2', 'd3', 'd4', 'd5']);
        const row = await target(c);
        const request = { ty: '3', rootnm: 'cnt', db_connection: conn,
            targetObject: { cnt: JSON.parse(JSON.stringify(row)) }, resourceObj: { cnt: Object.assign(row, { mni: '2' }) } };
        const code = await new Promise((resolve) => resource._update_action(request, resolve));
        assert.strictEqual(code, '200');
        assert.strictEqual((await children(c)).length, 5);
        assert.deepStrictEqual([Number(request.resourceObj.cnt.cni), Number(request.resourceObj.cnt.cbs)], [2, 2]);
    });

    test('넘친 컨테이너에서 보이는 cin 을 지우면 숨은 cin 을 먼저 지운다 — 다시 보이지 않는다', async () => {
        const c = await make_cnt('delvis', 3, BIG);
        await fill(c, ['k1', 'k2', 'k3', 'k4', 'k5']);
        const request = { db_connection: conn, headers: {}, resourceObj: { cin: await target(c + '/k5') } };
        const code = await new Promise((resolve) => resource._delete_action(request, resolve));
        assert.strictEqual(code, '200');
        assert.deepStrictEqual(await children(c), ['k3', 'k4'], 'k2 가 다시 보인다');
        assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 2 });
    });

    // ── 주기 스윕 ─────────────────────────────────────────────────────────────────────────
    test('스윕은 한 바퀴 100건 상한 없이, 처음 넘어 보인 컨테이너도 지운다', async () => {
        const c = await make_cnt('sweep', 1, BIG);
        const names = [];
        for (let i = 0; i < 130; i++) { names.push('s' + String(i).padStart(3, '0')); }
        await fill(c, names);
        const quiet = console.log; console.log = () => {};
        let report;
        try { report = await p((cb) => db_sql.purge_sweep(conn, { limit: 100 }, cb)); }
        finally { console.log = quiet; }
        assert.strictEqual(report.failed, 0);
        assert.deepStrictEqual(await children(c), ['s129']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 1 });
    });

    test('스윕은 컨테이너 하나를 지우는 도중에도 진전을 알린다 — 큰 컨테이너 하나에 오래 걸려도 굳은 것이 아니다', async () => {
        const c = await make_cnt('tick', 1, BIG);
        const names = [];
        for (let i = 0; i < 41; i++) { names.push('t' + String(i).padStart(3, '0')); }
        await fill(c, names);
        const quiet = console.log; console.log = () => {};
        const ticks = [];
        try { await p((cb) => db_sql.purge_sweep(conn, { limit: 100, onProgress: (ri) => ticks.push(ri) }, cb)); }
        finally { console.log = quiet; }
        assert.deepStrictEqual(await children(c), ['t040']);
        const mine = ticks.filter((ri) => ri === c).length;
        assert.ok(mine >= 4, '40건을 10건씩 지우는 동안 ' + mine + '번만 알렸다 — 한 컨테이너에서 임계를 넘기면 멀쩡한 프로세스를 끝낸다');
    });
    });
}

scenarios('trigger');
scenarios('app');

// ── 배선 ─────────────────────────────────────────────────────────────────────────────────────
const sources = require('./lib/sources');

test('생성 경로는 지우지 않는다 — cin_limit 이 없다', () => {
    assert.ok(!fs.existsSync(M('cin_limit.js')), 'mobius/cin_limit.js 가 남아 있다');
    const hits = sources.grep(/cin_limit|may_exceed|delete_oldest_cin|deleteOldestCin/, { scope: 'core' });
    assert.deepStrictEqual(hits.map((h) => h.file + ':' + h.line), []);
});

test('cin 을 가리키는 요청 · la · ol 이 숨은 cin 을 본다 (app.js)', () => {
    const body = app_source.fn('check_resource_from_url', sources.code);
    assert.match(body, /cin_window\.target_hidden\(/, '대상 조회가 숨은 cin 을 보지 않는다');
    const gb = app_source.fn('get_resource_from_url', sources.code);
    assert.match(gb, /cin_window\.select_latest\(/, 'la 가 숨은 cin 을 보지 않는다');
    assert.match(gb, /cin_window\.select_oldest\(/, 'ol 이 숨은 cin 을 보지 않는다');
    assert.doesNotMatch(gb, /db_sql\.select_(latest|oldest)_resource\(/, 'la · ol 이 숨김을 거치지 않는 길이 남았다');
});

test('컨테이너 조회와 discovery 가 숨은 cin 을 본다 (resource.js)', () => {
    const src = sources.code('mobius/resource.js');
    const at = src.indexOf('exports.retrieve = function');
    const body = src.slice(at, src.indexOf('\nglobal.update_body', at));
    assert.match(body, /cin_window\.present\(/, '컨테이너 조회가 cni · cbs 를 고치지 않는다');
    assert.match(body, /cin_window\.filter_found\(/, 'discovery 가 숨은 cin 을 빼지 않는다');
});

test('주기 스윕에 앞 바퀴 확인이 없다 — 요청이 지우지 않으므로 겹칠 일이 없다', () => {
    const jobs = sources.code('mobius/periodic_jobs.js');
    assert.match(jobs, /db_sql\.purge_sweep\(/, '스윕을 부르는 자리가 여기가 아니다');
    assert.doesNotMatch(jobs, /purge_prev_over|previous\s*:/, 'periodic_jobs.js 가 앞 바퀴 목록을 넘긴다');
    const sql = sources.code(require('./lib/sql_source').file_of('purge_sweep'));
    const at = sql.indexOf('exports.purge_sweep = function');
    const body = sql.slice(at, sql.indexOf('\nexports.', at + 10));
    assert.doesNotMatch(body, /o\.previous/, 'purge_sweep 이 앞 바퀴 목록을 본다');
});
