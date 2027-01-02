'use strict';
// 카운터 트리거를 두 백엔드에서 한 모양으로 (마이그레이션 029, 2026-12-21) — 실제 MySQL 에서 돌린다.
// test/counter-triggers-unify.test.js 의 짝이다.
//
// 스텁과 SQLite 가 못 보는 것:
//   - 컨테이너를 지우는 동안 같은 컨테이너에 cin 을 만들어도 교착이 없는가. 컨테이너 삭제는 lookup 행을 지우고 FK CASCADE 로
//     cnt 행을 지운다(lookup → cnt). 028 의 삽입 트리거는 cnt 를 먼저 잠가 순서가 거꾸로였다 — 같은 시험에서 40바퀴에 280건이
//     교착으로 죽었다(2026-12-21 로컬 실측). 029 는 부모 lookup 을 먼저 잠근다(STRAIGHT_JOIN)
//   - 삭제 트리거가 cin 행이 있는 lookup 행만 빼는가(BEFORE DELETE + EXISTS) — 넣을 때 세지 않은 행을 지울 때 빼지 않는다
//   - 트리거가 실제로 부모 lookup 행의 배타 잠금을 cin insert 안에서 잡는가

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261221T120000';
let f = null, sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a, conn) => p((cb) => f.db.run(f.db.raw(s, a || []), conn || f.conn, cb));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };
const borrow = () => new Promise((res, rej) => f.db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error(code)))));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };
const cin = (ri, cs) => base(ri, 4, { cnf: '', con: 'x'.repeat(cs), cs: cs });

async function state(ri) {
    const r = (await raw('select c.cni, c.cbs, l.st from cnt c join lookup l on l.ri = c.ri where c.ri = ?', [ri]))[0];
    return { cni: Number(r.cni), cbs: Number(r.cbs), st: Number(r.st) };
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    global.cnt_counter_trigger = undefined; global.cin_insert_trigger = undefined;
    await quietly(() => new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));
});
test.after(async () => { if (f) { await f.close(); } });

test('mobiusdb.sql 의 트리거는 029 의 둘이고 스위치 둘이 켜진다', async () => {
    const t = await raw('select trigger_name n, event_object_table o, action_timing w from information_schema.triggers where trigger_schema = database() order by 1');
    assert.deepStrictEqual(t.map((r) => [r.n || r.N, r.o || r.O, r.w || r.W]),
        [['cin_counter_del', 'lookup', 'BEFORE'], ['cin_counter_ins', 'cin', 'AFTER']]);
    assert.strictEqual(global.cnt_counter_trigger, true);
    assert.strictEqual(global.cin_insert_trigger, true);
});

test('cin insert 가 부모 lookup 행과 cnt 행을 같은 문장에서 배타로 잠근다 — lookup insert 뒤에는 둘 다 없다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/lk', 3, CNT), cb));
    const c = await borrow();
    // 부모 행의 잠금만 — 자식 lookup 행(ri = /Mobius/lk/a)의 삽입 잠금은 뺀다
    const locks = async () => (await raw("select object_name o, lock_mode m, lock_data d from performance_schema.data_locks" +
        " where object_schema = database() and lock_type = 'RECORD' and object_name in ('lookup', 'cnt')", [], c))
        .filter((r) => /'\/Mobius\/lk'/.test(String(r.d || r.D)) && !/\/Mobius\/lk\/a/.test(String(r.d || r.D)))
        .map((r) => (r.o || r.O) + ' ' + (r.m || r.M));
    try {
        await raw('start transaction', [], c);
        await p((cb) => sql.insert_lookup(c, base('/Mobius/lk/a', 4, { cs: 5, cnf: '' }), cb));
        assert.deepStrictEqual(await locks(), [], 'lookup insert 가 부모 행을 잠갔다');
        await raw("insert into cin (ri, pi, cr, cnf, cs, `or`, con) values ('/Mobius/lk/a', '/Mobius/lk', 'Cowner', '', 5, '', 'vvvvv')", [], c);
        const after = await locks();
        assert.ok(after.some((x) => /^lookup X/.test(x)), '부모 lookup 행의 배타 잠금이 없다: ' + JSON.stringify(after));
        assert.ok(after.some((x) => /^cnt X/.test(x)), '부모 cnt 행의 배타 잠금이 없다: ' + JSON.stringify(after));
    } finally {
        await raw('rollback', [], c);
        f.db.release(c);
    }
});

test('삭제 트리거는 cin 행이 있는 lookup 행만 뺀다 — lookup 행만 있는 ty 4 는 넣을 때도 지울 때도 세지 않는다', async () => {
    const pri = '/Mobius/half';
    await p((cb) => sql.insert_cnt(f.conn, base(pri, 3, CNT), cb));
    await p((cb) => sql.insert_cin(f.conn, cin(pri + '/real', 3), cb));
    assert.deepStrictEqual(await state(pri), { cni: 1, cbs: 3, st: 1 });
    // cin 없는 lookup 행 — 생성이 lookup 만 넣고 죽은 흔적과 같은 모양
    await p((cb) => sql.insert_lookup(f.conn, cin(pri + '/half', 5), cb));
    assert.deepStrictEqual(await state(pri), { cni: 1, cbs: 3, st: 1 }, 'lookup 행만으로 셌다');
    await p((cb) => sql.delete_ri_lookup(f.conn, pri + '/half', cb));
    assert.deepStrictEqual(await state(pri), { cni: 1, cbs: 3, st: 1 }, '세지 않은 행을 지울 때 뺐다');
    await p((cb) => sql.delete_ri_lookup(f.conn, pri + '/real', cb));
    assert.deepStrictEqual(await state(pri), { cni: 0, cbs: 0, st: 1 });
});

test('cin 을 pi 로 한꺼번에 지워도(배경 subtree 삭제) 지운 만큼 내려간다', async () => {
    const pri = '/Mobius/bulk';
    await p((cb) => sql.insert_cnt(f.conn, base(pri, 3, CNT), cb));
    for (let i = 0; i < 6; i++) { await p((cb) => sql.insert_cin(f.conn, cin(pri + '/b' + i, i + 1), cb)); }
    assert.deepStrictEqual(await state(pri), { cni: 6, cbs: 21, st: 6 });
    await raw("delete from lookup where pi = ? and ty = 4 and rn in ('b0', 'b2', 'b4')", [pri]);
    assert.deepStrictEqual(await state(pri), { cni: 3, cbs: 12, st: 6 });
});

test('컨테이너를 지우는 동안 같은 컨테이너에 cin 을 만들어도 교착이 없다 — 8연결 × 20바퀴', async () => {
    const WORKERS = 8, ROUNDS = 20;
    const conns = [];
    for (let i = 0; i < WORKERS + 1; i++) { conns.push(await borrow()); }
    for (const c of conns) { await raw('set session innodb_lock_wait_timeout = 5', [], c); }
    const del = conns[WORKERS];
    const errs = [];
    let ok = 0, n = 0;
    try {
        for (let k = 0; k < ROUNDS; k++) {
            const cri = '/Mobius/dl' + k;
            await p((cb) => sql.insert_cnt(f.conn, base(cri, 3, CNT), cb));
            let stop = false;
            // 생성은 요청 경로와 같다 — lookup · cin 두 insert 를 트랜잭션 하나로(resource.js 의 create_action)
            const workers = conns.slice(0, WORKERS).map(async (c, w) => {
                while (!stop) {
                    const ri = cri + '/w' + w + '_' + (n++);
                    const r = await new Promise((res) => f.db.transaction(c, (tc, done) => sql.insert_cin(tc, cin(ri, 1), done), (e, out) => res(e ? out : null)));
                    if (r) { errs.push('생성 ' + (r.code || r.errno || JSON.stringify(r))); } else { ok++; }
                }
            });
            await new Promise((r) => setTimeout(r, 40));
            // 컨테이너 삭제는 요청 경로와 같다 — 자기 lookup 행 하나를 지우고, FK CASCADE 가 cnt 행을 지운다
            const d = await new Promise((res) => sql.delete_ri_lookup(del, cri, (e, out) => res(e ? out : null)));
            if (d) { errs.push('삭제 ' + (d.code || d.errno || JSON.stringify(d))); }
            await new Promise((r) => setTimeout(r, 10));
            stop = true;
            await Promise.all(workers);
        }
    } finally {
        for (const c of conns) { await raw('set session innodb_lock_wait_timeout = default', [], c).catch(() => {}); f.db.release(c); }
    }
    assert.deepStrictEqual(errs, [], '교착이나 다른 실패가 있다');
    assert.ok(ok > ROUNDS * WORKERS, '생성이 거의 돌지 않았다 — 겹침을 시험하지 못했다: ' + ok);
    const left = await raw("select count(*) n from cnt where ri like '/Mobius/dl%'");
    assert.strictEqual(Number(left[0].n), 0, '지우지 못한 컨테이너가 있다');
});

// 029(와 028)를 적용하지 않은 서버 — master 설치는 migrations/ 가 없어 손으로 적용해야 하고, lite 도 자동 적용이 실패하면
// 이 상태로 돈다. 026 의 삽입 트리거는 lookup insert 에서 부모 cnt 를 잠그고, 그 뒤 앱이 부모 lookup 의 st 를 올린다 — 생성이
// 트랜잭션 하나라 cnt → lookup 순서로 쥐어 컨테이너 삭제(lookup → cnt)와 교착했다(2026-12-22 로컬 40바퀴 299건).
// 그래서 트리거가 없는 갈래는 부모 lookup 의 st 를 **먼저** 올린다(sql_action.create_cin).
test('026 트리거만 있는 서버에서도 컨테이너를 지우는 동안 cin 을 만들어 교착이 없다 — 요청 경로의 create_cin · 8연결 × 20바퀴', async () => {
    const MIG = (id) => require(path.join(lane.ROOT, 'migrations', id));
    const WORKERS = 8, ROUNDS = 20;
    const sw = [global.cnt_counter_trigger, global.cin_insert_trigger];
    for (const t of ['cin_counter_ins', 'cin_counter_del']) { await raw('drop trigger if exists ' + t); }
    for (const s of MIG('026-cnt-counter-triggers.js').statements('mysql')) { await raw(s); }
    global.cnt_counter_trigger = true; global.cin_insert_trigger = false;
    const conns = [];
    for (let i = 0; i < WORKERS + 1; i++) { conns.push(await borrow()); }
    for (const c of conns) { await raw('set session innodb_lock_wait_timeout = 5', [], c); }
    const del = conns[WORKERS];
    const errs = [];
    let ok = 0, n = 0, gone = 0;
    try {
        // 카운터와 st 가 맞는가 — 지우지 않은 컨테이너 하나에 먼저 둘
        await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/k26', 3, CNT), cb));
        for (let i = 0; i < 2; i++) {
            await new Promise((res, rej) => f.db.transaction(f.conn, (tc, done) => sql.create_cin(tc, cin('/Mobius/k26/c' + i, 4), '/Mobius/k26', done), (e, out) => (e ? rej(new Error(JSON.stringify(out))) : res())));
        }
        assert.deepStrictEqual(await state('/Mobius/k26'), { cni: 2, cbs: 8, st: 2 });

        for (let k = 0; k < ROUNDS; k++) {
            const cri = '/Mobius/d26_' + k;
            await p((cb) => sql.insert_cnt(f.conn, base(cri, 3, CNT), cb));
            let stop = false;
            const workers = conns.slice(0, WORKERS).map(async (c, w) => {
                while (!stop) {
                    const ri = cri + '/w' + w + '_' + (n++);
                    const r = await new Promise((res) => f.db.transaction(c, (tc, done) => sql.create_cin(tc, cin(ri, 1), cri, done), (e, out) => res(e ? out : null)));
                    if (r && r.parent_gone) { gone++; continue; }   // 컨테이너가 지워진 뒤 — 404 로 나간다
                    if (r) { errs.push('생성 ' + (r.code || r.errno || JSON.stringify(r))); } else { ok++; }
                }
            });
            await new Promise((r) => setTimeout(r, 40));
            const d = await new Promise((res) => sql.delete_ri_lookup(del, cri, (e, out) => res(e ? out : null)));
            if (d) { errs.push('삭제 ' + (d.code || d.errno || JSON.stringify(d))); }
            await new Promise((r) => setTimeout(r, 10));
            stop = true;
            await Promise.all(workers);
        }
    } finally {
        for (const c of conns) { await raw('set session innodb_lock_wait_timeout = default', [], c).catch(() => {}); f.db.release(c); }
        for (const t of ['lookup_cin_counter_ins', 'lookup_cin_counter_del']) { await raw('drop trigger if exists ' + t); }
        for (const s of MIG('029-counter-triggers-unify.js').statements('mysql')) { await raw(s); }
        [global.cnt_counter_trigger, global.cin_insert_trigger] = sw;
    }
    const dl = errs.filter((e) => /DEADLOCK|1213|LOCK_CONFLICT/.test(e)).length;
    assert.deepStrictEqual(errs, [], '교착 ' + dl + '건 · 실패 ' + errs.length + '건');
    assert.ok(gone > 0, '지운 뒤의 생성이 한 번도 없다');
    assert.strictEqual(Number((await raw("select count(*) n from lookup where ri like '/Mobius/d26%'"))[0].n), (await raw("select count(*) n from cin where ri like '/Mobius/d26%'"))[0].n);
    assert.ok(ok > ROUNDS * WORKERS, '생성이 거의 돌지 않았다 — 겹침을 시험하지 못했다: ' + ok);
});
