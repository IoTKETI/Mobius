'use strict';
// 숨김 경계(cnt_hide, migrations/031)의 모델 대조 — 고정 씨앗의 무작위 연산열(설계 2026-12-24 §5 첫 항목).
//
// 모델은 행 목록(rn · ct · cs — 만든 순서대로 ct 가 1초씩 는다) · 한도(mni · mbs) · 한 번이라도 숨은 행의 집합 F 다.
// 보이는 것 = F 밖의 행에 지금 한도 규칙(최신부터 mni 건 안, 최신부터 더한 cs 가 mbs 이하)을 적용한 것이고, 연산마다 보이지
// 않는 행을 F 에 넣는다 — 한 번 숨은 cin 은 계속 숨는다(설계 §2). 행의 순서는 (ct, ri) 다. **모델은 cin_window 를 부르지
// 않는다** — 기대값은 모델만으로 정하고, cin_window 는 실제 쪽에서만 부른다.
//
// 연산(씨앗 1 · 2 · 3 × 300번, 무작위로 고른다): cin 생성(cs 1~8바이트) · PUT mni(1~8) · PUT mbs(4~40) · 보이는 cin 하나
// DELETE(무작위 또는 가장 오래된 것, 보이는 것이 없으면 생성) · 스윕 한 조각(purge_sweep, budgetMs -1 — 한 컨테이너에 한 조각).
// 동시성은 없으므로 보이는 cin 의 DELETE 는 언제나 200 이다. 스윕 뒤에는 사라진 행이 모두 F 에 있었고 가장 오래된 것부터였는지
// 보고, 모델의 행 목록을 실제에 맞춘다.
//
// 연산마다 맞춘다: 물리 행과 카운터(cni · cbs) · 행마다 target_hidden · window · la(select_latest) · ol(select_oldest) ·
// present 의 cni · cbs · discovery(filter_found — 그 컨테이너의 모든 행 + 컨테이너, with_cnt)의 키와 컨테이너의 cni · cbs ·
// PUT 응답의 cni · cbs · cnt_hide 의 hn · hb 가 b 이하에 남은 실제 행의 건수 · 바이트와 같은가(어긋날 경우가 없는 순차 연산이다,
// 설계 4.7). 틀리면 씨앗 · 연산 번호 · 최근 연산 · 모델과 실제를 메시지에 낸다.
//
// 그리고 경계가 있는 컨테이너에서 응답 · 알림이 될 객체에 cnt_hide 의 값이 붙지 않는지 본다(설계 §2 「실패로 보는 것」).
// 두 모드 — trigger(카운터를 트리거가 센다) · app(트리거가 없는 DB, 앱이 센다). 틀은 test/cin-hide.test.js 와 같다.

const test = require('node:test');
const { describe, before } = test;
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-cinhide-model-' + process.pid + '.db');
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

// cin DELETE 는 자손 정리를 따로 예약하고(resource.js 의 delete_descendants_background — cin 아래에는 smd 가 올 수 있다) 끝에
// "deleted N resource(s) of <ri>" 한 줄을 남긴다. 그 줄을 삼키고, del 은 그 줄이 나올 때까지 기다린다 — 다음 연산이 그 정리와
// 겹치지 않게(연산열이 언제 돌려도 같다).
const cleanup_waiters = new Map();   // ri → resolve
let log0 = null;
function swallow_cleanup_log() {
    log0 = console.log;
    console.log = function (msg) {
        const m = (typeof msg === 'string') && /^deleted \d+ resource\(s\) of (.+)$/.exec(msg);
        if (!m) { return log0.apply(console, arguments); }
        const done = cleanup_waiters.get(m[1]);
        if (done) { cleanup_waiters.delete(m[1]); done(); }
    };
}

test.before(async () => {
    wipe();
    swallow_cleanup_log();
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
    if (log0) { console.log = log0; }
});

const SEEDS = [1, 2, 3];
const OPS = 300;
const HIDE_KEYS = ['hct', 'hri', 'hn', 'hb', 'cri'];
let MODE = 'trigger';
let seq = 0;

// ── 고정 씨앗의 난수(mulberry32) ─────────────────────────────────────────────────────────────
function mulberry32(a) {
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ct — 만든 순서대로 1초씩(2026-12-24 00:00:00 부터). 같은 초의 cin 이 없어 순서가 ct 로 정해진다
const T0 = Date.UTC(2026, 11, 24, 0, 0, 0);
function stamp(n) { return new Date(T0 + n * 1000).toISOString().replace(/[-:]/g, '').slice(0, 15); }

const copy = (o) => JSON.parse(JSON.stringify(o));
const sum = (rows) => rows.reduce((s, r) => s + r.cs, 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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
    const row = copy(rows[0]);
    global.makeObject(row);
    return row;
}

// cin 생성 — cs 바이트의 con. 모델에 넣을 행(rn · ri · ct · cs)을 함께 돌려준다
async function create_cin(pri, rn, cs) {
    const par = await target(pri);
    seq++;
    const t = stamp(seq);
    const ri = pri + '/' + rn;
    const request = {
        rootnm: 'cin',
        ty: '4',
        db_connection: conn,
        targetObject: { cnt: par },
        resourceObj: { cin: {
            pi: pri, ri: ri, ty: 4, ct: t, st: 0, rn: rn,
            lt: t, et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
            sri: '4m-' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: cs, or: '', con: 'x'.repeat(cs)
        } }
    };
    const code = await new Promise((resolve) => resource._create_action(request, resolve));
    return { code, row: { rn: rn, ri: ri, ct: t, cs: cs } };
}

// 컨테이너 PUT — request.resourceObj 는 update_resource 가 만든 새 값, request.pc 는 해석한 본문이다
async function put(c, set) {
    const row = await target(c);
    const request = { ty: '3', rootnm: 'cnt', db_connection: conn,
        targetObject: { cnt: copy(row) }, resourceObj: { cnt: Object.assign(row, set) }, pc: { cnt: Object.assign({}, set) } };
    const code = await new Promise((resolve) => resource._update_action(request, resolve));
    return { code, request };
}

// cin DELETE — 대상 조회가 준 행으로 지운다. 지웠으면 예약된 자손 정리가 끝날 때까지 기다린다(위 swallow_cleanup_log)
async function del(ri) {
    const request = { db_connection: conn, resourceObj: { cin: await target(ri) } };
    let timer = null;
    const cleaned = new Promise((resolve, reject) => {
        cleanup_waiters.set(ri, resolve);
        timer = setTimeout(() => reject(new Error(ri + ' 의 자손 정리가 5초 안에 끝나지 않았다')), 5000);
    });
    const code = await new Promise((resolve) => resource._delete_action(request, resolve));
    try {
        if (code === '200') { await cleaned; }
    } finally {
        clearTimeout(timer);
        cleanup_waiters.delete(ri);
    }
    return code;
}

// 스윕 한 바퀴 — budgetMs -1 이라 고른 컨테이너마다 한 조각. 다른 시험이 남긴 컨테이너를 건드리지 않게 두 목록을 ris 로
// 줄인다(test/cin-hide.test.js 의 sweep 과 같다).
async function sweep(ris) {
    const over = db_sql.select_over_limit, hide = db_sql.select_hide_containers;
    const keep = (cb) => (e, rows) => cb(e, e ? rows : (rows || []).filter((r) => ris.indexOf(r.ri) >= 0));
    db_sql.select_over_limit = function (cn, limit, cb) { return over.call(this, cn, 100000, keep(cb)); };
    db_sql.select_hide_containers = function (cn, cb) { return hide.call(this, cn, keep(cb)); };
    const errors = [];
    const l = console.log, e = console.error;
    console.log = () => {};
    console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
    try {
        const report = await p((cb) => db_sql.purge_sweep(conn, { limit: 100, budgetMs: -1 }, cb));
        return { report, errors };
    } finally {
        console.log = l; console.error = e;
        db_sql.select_over_limit = over; db_sql.select_hide_containers = hide;
    }
}

// 물리 행 — 숨은 것까지, (ct, ri) 순서
async function physical(pri) {
    return (await raw("select ri, rn, ct, cs from lookup where pi = ? and ty = '4' order by ct, ri", [pri]))
        .map((r) => ({ ri: r.ri, rn: r.rn, ct: String(r.ct), cs: Number(r.cs) }));
}

async function counters(pri) {
    const r = (await raw('select cni, cbs from cnt where ri = ?', [pri]))[0];
    return { cni: parseInt(r.cni, 10), cbs: parseInt(r.cbs, 10) };
}

async function hide_row(c) {
    const h = (await raw('select ct, cri, hn, hb from cnt_hide where ri = ?', [c]))[0];
    return h ? { ct: String(h.ct), cri: h.cri, hn: Number(h.hn), hb: Number(h.hb) } : null;
}

// (ct, ri) 순서로 행이 b 이하인가 — 모델 밖의 점검(hn · hb)에만 쓴다
function at_or_below(row, h) {
    return row.ct < h.ct || (row.ct === h.ct && row.ri <= h.cri);
}

// ── 모델 ─────────────────────────────────────────────────────────────────────────────────────
function model_new(mni, mbs) {
    return { rows: [], mni: mni, mbs: mbs, F: new Set() };
}

// F 밖의 행에 한도 규칙을 최신부터 — 보이는 것(오래된 것부터)
function model_visible(m) {
    const live = m.rows.filter((r) => !m.F.has(r.ri));
    const out = [];
    let v = 0, vb = 0;
    for (let i = live.length - 1; i >= 0; i--) {
        if (v + 1 > m.mni || vb + live[i].cs > m.mbs) { break; }
        v++; vb += live[i].cs;
        out.unshift(live[i]);
    }
    return out;
}

// 연산 뒤 — 보이지 않는 행을 F 에 넣는다
function model_settle(m) {
    const vis = new Set(model_visible(m).map((r) => r.ri));
    m.rows.forEach((r) => { if (!vis.has(r.ri)) { m.F.add(r.ri); } });
}

// ── 틀렸을 때의 메시지 ─────────────────────────────────────────────────────────────────────────
function show_model(m) {
    const vis = model_visible(m);
    return 'mni=' + m.mni + ' mbs=' + m.mbs +
        ' 행 [' + m.rows.map((r) => r.rn + (m.F.has(r.ri) ? '*' : '') + '·' + r.cs).join(' ') + '] (* = F)' +
        ' 보이는 것 [' + vis.map((r) => r.rn).join(' ') + '] ' + vis.length + '건 ' + sum(vis) + '바이트';
}

function show_real(rows, h, cnt) {
    const name = (ri) => { const r = rows.find((x) => x.ri === ri); return r ? r.rn : ri; };
    return '행 [' + rows.map((r) => r.rn + '·' + r.cs).join(' ') + ']' +
        ' cnt ' + cnt.cni + '건 ' + cnt.cbs + '바이트' +
        ' cnt_hide ' + (h ? '{ b: ' + name(h.cri) + ', hn: ' + h.hn + ', hb: ' + h.hb + ' }' : '없음');
}

function fail(ctx, m, diffs, rows, h, cnt) {
    assert.fail('[' + ctx.mode + '] 씨앗 ' + ctx.seed + ' · 연산 #' + ctx.i + ' (' + ctx.ops[ctx.ops.length - 1] + ') 뒤 모델과 실제가 다르다\n' +
        diffs.map((d) => '  - ' + d).join('\n') + '\n' +
        '최근 연산: ' + ctx.ops.slice(-12).join(' · ') + '\n' +
        '모델: ' + show_model(m) + '\n' +
        '실제: ' + show_real(rows, h, cnt));
}

function leaked_keys(obj) {
    const json = JSON.stringify(obj);
    return HIDE_KEYS.filter((k) => (k in obj) || json.indexOf('"' + k + '":') >= 0);
}

// ── 연산마다 맞추기 ────────────────────────────────────────────────────────────────────────────
async function verify(c, m, ctx) {
    const diffs = [];
    const want = model_visible(m);
    const want_ri = new Set(want.map((r) => r.ri));
    const vn = want.length, vb = sum(want);
    const names = (list) => '[' + list.join(' ') + ']';

    const rows = await physical(c);
    if (!same(rows.map((r) => r.rn), m.rows.map((r) => r.rn))) {
        diffs.push('물리 행 ' + names(rows.map((r) => r.rn)) + ', 모델 ' + names(m.rows.map((r) => r.rn)));
    }
    const cnt = await counters(c);
    if (cnt.cni !== m.rows.length || cnt.cbs !== sum(m.rows)) {
        diffs.push('물리 카운터 ' + cnt.cni + '건 ' + cnt.cbs + '바이트, 모델 행 ' + m.rows.length + '건 ' + sum(m.rows) + '바이트');
    }
    const want_hidden = rows.filter((r) => !want_ri.has(r.ri)).map((r) => r.rn);

    // 행마다 cin 대상 조회
    const trows = {};
    const th = [];
    for (const r of rows) {
        trows[r.ri] = await target(r.ri);
        if (await p((cb) => win.target_hidden(conn, trows[r.ri], cb))) { th.push(r.rn); }
    }
    if (!same(th, want_hidden)) { diffs.push('target_hidden 이 숨었다고 본 행 ' + names(th) + ', 모델 ' + names(want_hidden)); }

    // window(콘솔의 cin 목록)
    const w = await p((cb) => win.window(conn, c, cb));
    const wh = rows.filter((r) => win.hidden(w, r)).map((r) => r.rn);
    if (!same(wh, want_hidden)) { diffs.push('window 경계 이하 ' + names(wh) + ', 모델의 숨은 것 ' + names(want_hidden)); }
    if (w && (w.cni !== vn || w.cbs !== vb)) { diffs.push('window 의 보이는 개수 ' + w.cni + '건 ' + w.cbs + '바이트, 모델 ' + vn + '건 ' + vb + '바이트'); }

    // la · ol — 라우트처럼 컨테이너 행을 준다
    const parent = await target(c);
    for (const [fn, exp] of [['select_latest', vn ? [want[vn - 1].rn] : []], ['select_oldest', vn ? [want[0].rn] : []]]) {
        const out = [];
        const code = await new Promise((resolve) => win[fn](conn, copy(parent), out, resolve));
        const got = out.map((r) => r.rn);
        if (code !== '200' || !same(got, exp)) { diffs.push(fn + ' ' + code + ' ' + names(got) + ', 모델 ' + names(exp)); }
    }

    // 컨테이너 표현
    const prow = copy(parent);
    await p((cb) => win.present(conn, prow, cb));
    if (Number(prow.cni) !== vn || Number(prow.cbs) !== vb) {
        diffs.push('present ' + prow.cni + '건 ' + prow.cbs + '바이트, 모델 ' + vn + '건 ' + vb + '바이트');
    }

    // discovery — 컨테이너와 그 아래 모든 행
    const found = {};
    found[c] = copy(parent);
    rows.forEach((r) => { found[r.ri] = copy(trows[r.ri]); });
    await p((cb) => win.filter_found(conn, found, true, cb));
    const keys = Object.keys(found);
    const want_keys = [c].concat(want.map((r) => r.ri));
    if (!same(keys, want_keys)) {
        diffs.push('discovery 결과 ' + names(keys.map((k) => (found[k].rn))) + ', 모델 ' + names([found[c] ? found[c].rn : c].concat(want.map((r) => r.rn))));
    }
    if (found[c] && (Number(found[c].cni) !== vn || Number(found[c].cbs) !== vb)) {
        diffs.push('discovery 의 컨테이너 ' + found[c].cni + '건 ' + found[c].cbs + '바이트, 모델 ' + vn + '건 ' + vb + '바이트');
    }

    // cnt_hide 의 hn · hb — b 이하에 남은 실제 행(순차 연산이라 어긋날 경우가 없다)
    const h = await hide_row(c);
    if (h) {
        const le = rows.filter((r) => at_or_below(r, h));
        if (h.hn !== le.length || h.hb !== sum(le)) {
            diffs.push('cnt_hide hn ' + h.hn + ' hb ' + h.hb + ', b 이하 실제 행 ' + le.length + '건 ' + sum(le) + '바이트');
        }
    }

    if (diffs.length) { fail(ctx, m, diffs, rows, h, cnt); }
    return { rows, h, want };
}

// ── 연산열 하나 ──────────────────────────────────────────────────────────────────────────────
async function run_seed(seed) {
    const rnd = mulberry32(seed);
    const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const mni0 = int(1, 8), mbs0 = int(4, 40);
    const c = await make_cnt('seed' + seed, mni0, mbs0);
    const m = model_new(mni0, mbs0);
    const ctx = { mode: MODE, seed: seed, i: -1, ops: ['시작 mni=' + mni0 + ' mbs=' + mbs0] };
    // 이 연산열이 무엇을 지나갔는가 — 경계가 선 상태 · 경계 위에도 숨은 것이 있는 상태 · 스윕의 두 단계
    const stat = { create: 0, put: 0, del: 0, sweep: 0, with_b: 0, hidden_above_b: 0, swept_below_b: 0, swept_above_b: 0 };
    let n = 0;
    let state = await verify(c, m, ctx);

    for (let i = 0; i < OPS; i++) {
        ctx.i = i;
        const x = rnd();
        const vis = model_visible(m);
        let kind = (x < 0.40) ? 'create' : (x < 0.52) ? 'mni' : (x < 0.64) ? 'mbs' : (x < 0.82) ? 'del' : 'sweep';
        if (kind === 'del' && vis.length === 0) { kind = 'create'; }
        const diffs = [];

        if (kind === 'create') {
            const cs = int(1, 8);
            const rn = 'r' + (++n);
            ctx.ops.push('#' + i + ' 생성 ' + rn + '·' + cs);
            const r = await create_cin(c, rn, cs);
            if (r.code !== '200') { diffs.push('생성 ' + r.code); }
            m.rows.push(r.row);
            stat.create++;
        }
        else if (kind === 'mni' || kind === 'mbs') {
            const v = (kind === 'mni') ? int(1, 8) : int(4, 40);
            ctx.ops.push('#' + i + ' PUT ' + kind + '=' + v);
            const set = {};
            set[kind] = String(v);
            const r = await put(c, set);
            if (r.code !== '200') { diffs.push('PUT ' + r.code); }
            m[kind] = v;
            model_settle(m);
            // PUT 응답의 cni · cbs 는 새 한도로 본 보이는 것이다
            const want = model_visible(m);
            const out = r.request.resourceObj.cnt;
            if (Number(out.cni) !== want.length || Number(out.cbs) !== sum(want)) {
                diffs.push('PUT 응답 ' + out.cni + '건 ' + out.cbs + '바이트, 모델 ' + want.length + '건 ' + sum(want) + '바이트');
            }
            const leak = leaked_keys(out);
            if (leak.length) { diffs.push('PUT 응답에 cnt_hide 의 ' + leak.join(' · ')); }
            stat.put++;
        }
        else if (kind === 'del') {
            const pick = (rnd() < 0.5) ? vis[0] : vis[int(0, vis.length - 1)];
            ctx.ops.push('#' + i + ' DELETE ' + pick.rn + (pick === vis[0] ? '(가장 오래된 것)' : ''));
            const code = await del(pick.ri);
            if (code !== '200') { diffs.push('보이는 cin ' + pick.rn + ' 의 DELETE ' + code); }
            m.rows = m.rows.filter((r) => r.ri !== pick.ri);
            stat.del++;
        }
        else {
            ctx.ops.push('#' + i + ' 스윕');
            const before_rows = m.rows.slice();
            const b = state.h;
            const { report, errors } = await sweep([c]);
            if (errors.length || report.failed) { diffs.push('스윕 오류 ' + JSON.stringify({ report, errors })); }
            const after = await physical(c);
            const after_ri = new Set(after.map((r) => r.ri));
            const known = new Set(before_rows.map((r) => r.ri));
            const gone = before_rows.filter((r) => !after_ri.has(r.ri));
            const strange = after.filter((r) => !known.has(r.ri));
            if (strange.length) { diffs.push('스윕 뒤 모르는 행 [' + strange.map((r) => r.rn).join(' ') + ']'); }
            const not_f = gone.filter((r) => !m.F.has(r.ri));
            if (not_f.length) { diffs.push('스윕이 숨은 적 없는 행을 지웠다 [' + not_f.map((r) => r.rn).join(' ') + ']'); }
            if (!same(gone.map((r) => r.ri), before_rows.slice(0, gone.length).map((r) => r.ri))) {
                diffs.push('스윕이 가장 오래된 것부터 지우지 않았다 [' + gone.map((r) => r.rn).join(' ') + ']');
            }
            const below = b ? gone.filter((r) => at_or_below(r, b)).length : 0;
            stat.swept_below_b += below;
            stat.swept_above_b += gone.length - below;
            m.rows = before_rows.filter((r) => after_ri.has(r.ri));
            gone.forEach((r) => m.F.delete(r.ri));
            stat.sweep++;
        }
        model_settle(m);
        if (diffs.length) { fail(ctx, m, diffs, await physical(c), await hide_row(c), await counters(c)); }

        state = await verify(c, m, ctx);
        if (state.h) {
            stat.with_b++;
            const vis_ri = new Set(state.want.map((r) => r.ri));
            if (state.rows.some((r) => !at_or_below(r, state.h) && !vis_ri.has(r.ri))) { stat.hidden_above_b++; }
        }
    }
    return stat;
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

    for (const seed of SEEDS) {
        test('모델 대조 — 씨앗 ' + seed + ' · 연산 ' + OPS + '번', async () => {
            const stat = await run_seed(seed);
            // 연산열이 경계를 세우고 · 경계 위에서도 숨기고 · 스윕의 두 단계를 지나갔는지 — 안 지나갔으면 이 대조는 빈 것이다
            assert.ok(stat.with_b > 0 && stat.hidden_above_b > 0 && stat.swept_below_b > 0 && stat.swept_above_b > 0,
                '연산열이 경계의 갈래를 다 지나가지 않았다: ' + JSON.stringify(stat));
        });
    }

    test('응답에 경계 값이 새지 않는다', async () => {
        const c = await make_cnt('leak', 1, 1000);
        for (const rn of ['k1', 'k2', 'k3', 'k4']) { assert.strictEqual((await create_cin(c, rn, 2)).code, '200'); }
        const first = await put(c, { mni: '10' });   // 숨어 있던 k1 ~ k3 의 경계(k3)를 세운다
        assert.strictEqual(first.code, '200');
        const h = await hide_row(c);
        assert.ok(h && h.cri === c + '/k3', '경계가 서지 않았다 — 이 시험이 경계 있는 길을 보지 않는다: ' + JSON.stringify(h));
        const second = await put(c, { mbs: '999' });   // 경계가 있는 채로 한 번 더(freeze 가 b 를 읽고 지나간다)
        assert.strictEqual(second.code, '200');

        const objects = [];
        // PUT 응답 — 알림 본문도 이 객체로 만든다(resource.js 의 sgn.check(request, request.resourceObj[rootnm], 1))
        objects.push(['PUT 응답 · 알림(경계를 세운 PUT)', first.request.resourceObj.cnt]);
        objects.push(['PUT 응답 · 알림(경계가 있는 PUT)', second.request.resourceObj.cnt]);

        const prow = await target(c);
        await p((cb) => win.present(conn, prow, cb));
        assert.deepStrictEqual([Number(prow.cni), Number(prow.cbs)], [1, 2], 'present 가 경계를 보지 않았다 — 경계 있는 길이 아니다');
        objects.push(['컨테이너 조회(present)', prow]);

        // discovery rcn 4 · 5 · 6 — 컨테이너와 그 아래 행(결과의 컨테이너로 cnt_hide 를 읽는 길)
        const found = {};
        found[c] = await target(c);
        for (const rn of ['k1', 'k2', 'k3', 'k4']) { found[c + '/' + rn] = await target(c + '/' + rn); }
        await p((cb) => win.filter_found(conn, found, true, cb));
        assert.deepStrictEqual(Object.keys(found), [c, c + '/k4']);
        assert.deepStrictEqual([Number(found[c].cni), Number(found[c].cbs)], [1, 2]);
        Object.keys(found).forEach((k) => objects.push(['discovery 행 ' + k, found[k]]));

        // discovery fu=1 — 부모 컨테이너가 결과에 없다(select_cnt_counters_in 이 경계를 싣는 길)
        const only = {};
        for (const rn of ['k1', 'k4']) { only[c + '/' + rn] = await target(c + '/' + rn); }
        await p((cb) => win.filter_found(conn, only, false, cb));
        assert.deepStrictEqual(Object.keys(only), [c + '/k4']);
        Object.keys(only).forEach((k) => objects.push(['discovery(fu=1) 행 ' + k, only[k]]));

        // la · ol — 라우트처럼 컨테이너 행을 준다
        for (const fn of ['select_latest', 'select_oldest']) {
            const out = [];
            const parent = await target(c);
            assert.strictEqual(await new Promise((resolve) => win[fn](conn, parent, out, resolve)), '200');
            assert.deepStrictEqual(out.map((r) => r.rn), ['k4'], fn);
            objects.push([fn, out[0]]);
        }

        objects.forEach(([what, obj]) => {
            assert.deepStrictEqual(leaked_keys(obj), [], what + ' 에 cnt_hide 의 값이 붙었다');
        });
    });
    });
}

scenarios('trigger');
scenarios('app');
