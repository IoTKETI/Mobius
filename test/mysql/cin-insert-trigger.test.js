'use strict';
// cin 삽입 트리거(마이그레이션 028)와 트랜잭션 하나로 묶은 cin 생성을 실제 MySQL 에서 돌린다 (2026-12-21 —
// test/cin-insert-trigger.test.js 의 짝). 트리거는 029 가 다시 만든 것이다 — 부모 lookup 을 먼저 잠그고, 삭제 트리거는 cin 행이
// 있는 lookup 행만 뺀다. 컨테이너 삭제와의 교착은 test/mysql/counter-triggers-unify.test.js 가 본다.
//
// 스텁과 SQLite 가 못 보는 것:
//   - 다중 표 UPDATE 트리거가 cin insert 안에서 cnt 와 부모 lookup 을 같이 바꾸는가(같은 문장이 쓰는 표를 트리거가
//     바꾸면 MySQL 은 1442 로 거절한다 — cin insert 는 lookup 을 FK 로 읽기만 해서 된다)
//   - 부모 cnt 행 잠금이 lookup insert 가 아니라 cin insert 에서 잡히는가 — 이 마이그레이션을 한 까닭이다
//   - cin 삽입이 실패하면 트랜잭션이 lookup 과 그 되돌리기 삭제의 감산까지 되돌리는가
//   - 같은 컨테이너에 동시에 만들고 한도 밖을 지워도 교착 없이 카운터와 st 가 맞는가

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

// resource.js 의 require 가 sgn_man 을 끌어오므로 대역을 먼저 심는다
const smPath = require.resolve(path.join(lane.ROOT, 'mobius', 'sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261221T120000';
let f = null, sql = null, resource = null, win = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a, conn) => p((cb) => f.db.run(f.db.raw(s, a || []), conn || f.conn, cb));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };

async function state(ri) {
    const r = (await raw('select c.cni, c.cbs, l.st, (select count(*) from cin where pi = ?) nc, (select coalesce(sum(cs), 0) from cin where pi = ?) sc ' +
        'from cnt c join lookup l on l.ri = c.ri where c.ri = ?', [ri, ri, ri]))[0];
    return { cni: Number(r.cni), cbs: Number(r.cbs), st: Number(r.st), nc: Number(r.nc), sc: Number(r.sc) };
}

// 요청 경로와 같게 resource._create_action 으로 cin 하나를 만든다
let seq = 0;
async function create(conn, pri, cs, rn) {
    rn = rn || ('c' + String(++seq).padStart(6, '0'));   // await 앞에서 정한다 — 동시 호출이 같은 이름을 갖지 않게
    const par = (await raw('select l.ri, l.pi, l.ty, l.st, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [pri], conn))[0];
    const request = {
        headers: { rootnm: 'cin' }, ty: '4', db_connection: conn, targetObject: { cnt: par },
        resourceObj: { cin: base(pri + '/' + rn, 4, { ct: NOW, cnf: '', con: 'x'.repeat(cs), cs: cs, spi: 'cnt' }) }
    };
    return new Promise((resolve) => resource._create_action(request, {}, resolve));
}

const borrow = () => new Promise((res, rej) => f.db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error(code)))));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    resource = require(path.join(lane.ROOT, 'mobius', 'resource'));
    win = require(path.join(lane.ROOT, 'mobius', 'cin_window'));
    global.cin_insert_trigger = undefined;
    await quietly(() => new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('mobiusdb.sql 을 넣으면 스위치 둘이 켜진다', () => {
    assert.strictEqual(global.cnt_counter_trigger, true);
    assert.strictEqual(global.cin_insert_trigger, true);
});

test('cin 생성은 두 insert 만 보내고, 트리거가 cni · cbs · 부모 st 를 한 번씩 올린다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/c1', 3, CNT), cb));
    tap.seen.length = 0;
    assert.strictEqual(await create(f.conn, '/Mobius/c1', 3), '200');
    const kinds = tap.seen.filter((s) => !/^\s*select/i.test(s.sql)).map((s) => /^\s*(\w+(?: into)?)\s+`?(\w+)`?/i.exec(s.sql).slice(1, 3).join(' ').toLowerCase());
    assert.deepStrictEqual(kinds, ['insert into lookup', 'insert into cin']);
    assert.deepStrictEqual(await state('/Mobius/c1'), { cni: 1, cbs: 3, st: 1, nc: 1, sc: 3 });
    assert.strictEqual(await create(f.conn, '/Mobius/c1', 4), '200');
    assert.deepStrictEqual(await state('/Mobius/c1'), { cni: 2, cbs: 7, st: 2, nc: 2, sc: 7 });
});

test('부모 cnt 행 잠금은 cin insert 에서 잡힌다 — lookup insert 뒤에는 없다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/lk', 3, CNT), cb));
    const c = await borrow();
    const cntLocks = async () => (await raw("select lock_mode m from performance_schema.data_locks where object_schema = database()" +
        " and object_name = 'cnt' and lock_type = 'RECORD'", [], c)).map((r) => r.m || r.M);
    try {
        await raw('start transaction', [], c);
        await p((cb) => sql.insert_lookup(c, base('/Mobius/lk/a', 4, { cs: 5, cnf: '' }), cb));
        assert.deepStrictEqual(await cntLocks(), [], 'lookup insert 가 부모 cnt 를 잠갔다 — 026 의 삽입 트리거가 남아 있다');
        await raw("insert into cin (ri, pi, cr, cnf, cs, `or`, con) values ('/Mobius/lk/a', '/Mobius/lk', 'Cowner', '', 5, '', 'vvvvv')", [], c);
        const after = await cntLocks();
        assert.ok(after.length >= 1 && after.every((m) => /^X/.test(m)), 'cin insert 뒤 부모 cnt 의 배타 잠금이 없다: ' + JSON.stringify(after));
    } finally {
        await raw('rollback', [], c);
        f.db.release(c);
    }
    assert.deepStrictEqual(await state('/Mobius/lk'), { cni: 0, cbs: 0, st: 0, nc: 0, sc: 0 });
});

test('cin 삽입이 실패하면 lookup 까지 되돌린다 — 되돌리기 삭제의 감산도 남지 않는다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/fail', 3, CNT), cb));
    assert.strictEqual(await create(f.conn, '/Mobius/fail', 2), '200');
    const before = await state('/Mobius/fail');
    await raw("create trigger cin_fail_test before insert on cin for each row begin " +
        "if new.ri like '%/boom' then signal sqlstate '45000' set message_text = 'boom'; end if; end");
    try {
        assert.strictEqual(await quietly(() => create(f.conn, '/Mobius/fail', 9, 'boom')), '500-4');
    } finally { await raw('drop trigger if exists cin_fail_test'); }
    assert.strictEqual(Number((await raw("select count(*) n from lookup where ri = '/Mobius/fail/boom'"))[0].n), 0, 'lookup 행이 남았다');
    // 트랜잭션이 없으면 되돌리기 삭제가 lookup 삭제 트리거로 cni 를 하나 내린다 — 넣을 때는 세지 않았는데
    assert.deepStrictEqual(await state('/Mobius/fail'), before);
    // 커넥션이 열린 트랜잭션 없이 돌아왔다
    assert.strictEqual(await create(f.conn, '/Mobius/fail', 1), '200');
    assert.deepStrictEqual(await state('/Mobius/fail'), { cni: 2, cbs: 3, st: 2, nc: 2, sc: 3 });
});

test('같은 ri 면 409-5 이고 카운터와 st 가 그대로다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/dup', 3, CNT), cb));
    assert.strictEqual(await create(f.conn, '/Mobius/dup', 2, 'same'), '200');
    assert.strictEqual(await quietly(() => create(f.conn, '/Mobius/dup', 2, 'same')), '409-5');
    assert.deepStrictEqual(await state('/Mobius/dup'), { cni: 1, cbs: 2, st: 1, nc: 1, sc: 2 });
});

test('같은 컨테이너에 동시에 만들고 한도 밖을 지워도 교착 없이 카운터와 st 가 맞는다', async () => {
    const pri = '/Mobius/hot';
    await p((cb) => sql.insert_cnt(f.conn, base(pri, 3, Object.assign({}, CNT, { mni: 5 })), cb));
    const st0 = (await state(pri)).st;
    const WORKERS = 8, EACH = 15;
    const conns = [];
    for (let i = 0; i < WORKERS + 1; i++) { conns.push(await borrow()); }
    const codes = [];
    let done = false, purged = 0, purgeErr = null;
    try {
        const purger = (async () => {
            while (!done) {
                const r = await new Promise((res) => win.purge(conns[WORKERS], pri, {}, (e, out) => res(e ? { err: out } : out)));
                if (r.err) { purgeErr = r.err; return; }
                purged += r.deleted || 0;
                await new Promise((r2) => setImmediate(r2));
            }
        })();
        await Promise.all(conns.slice(0, WORKERS).map(async (c, w) => {
            for (let i = 0; i < EACH; i++) { codes.push(await create(c, pri, 1 + ((w + i) % 4))); }
        }));
        done = true;
        await purger;
    } finally { conns.forEach((c) => f.db.release(c)); }
    assert.strictEqual(purgeErr, null, '정리가 실패했다: ' + JSON.stringify(purgeErr));
    assert.deepStrictEqual(codes.filter((x) => x !== '200'), [], '실패한 생성이 있다');
    const s = await state(pri);
    assert.strictEqual(s.cni, s.nc, '저장 cni 와 실제가 다르다');
    assert.strictEqual(s.cbs, s.sc, '저장 cbs 와 실제가 다르다');
    assert.strictEqual(s.st, st0 + WORKERS * EACH, '부모 st 가 생성 수만큼 오르지 않았다');
    assert.strictEqual(s.nc + purged, WORKERS * EACH, '남은 것과 지운 것의 합이 만든 수와 다르다');
    assert.ok(purged > 0, '생성과 겹쳐 지운 것이 없다 — 겹침을 시험하지 못했다');
});
