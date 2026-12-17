'use strict';
// 생성 요청 안의 한도 정리(mobius/cin_limit.js)를 실제 MySQL 에서 돌린다 (Release 3 맞추기 6단계, 결정 E4 (가)).
//
// 스텁이 못 보는 것:
//   - 후보 질의가 자식 수와 상관없이 (pi, ty, ct) 인덱스로 k 건만 읽는가 — 정렬이 filesort 로 떨어지면
//     자식 전부를 읽는다(배포에 593만 건짜리 컨테이너가 있다). 예전 판이 느렸던 원인 1 과 같은 꼴이다
//   - lookup 을 지우면 cin 본문이 FK 로 따라 지워지는가
//   - cbs(bigint unsigned)가 지울 바이트보다 작아도 감산 문장이 실패하지 않는가
//
// mobiusdb.sql 을 넣으면 카운터 트리거(026)와 그 이력이 함께 선다 — 배포와 같게 스위치를 켜고 돈다
// (global.cnt_counter_trigger). 켜지 않으면 트리거와 앱이 같이 세어 카운터가 두 배로 움직인다.
// 스위치가 꺼진 갈래(앱이 세는 것)는 test/cin-limit 이 SQLite 로 본다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
let f = null, sql = null, limit = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    const ct = (extra && extra.ct) || '20261217T120000';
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
const enforce = (pri, new_ri, cs) => new Promise((resolve) => limit.enforce(f.conn, pri, new_ri, cs, (e, r) => resolve(r)));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    limit = require(path.join(lane.ROOT, 'mobius', 'cin_limit'));
    global.cnt_counter_trigger = undefined;
    const q = console.log; console.log = () => {};
    try { await new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)); } finally { console.log = q; }
    assert.strictEqual(global.cnt_counter_trigger, true, '스키마를 넣었는데 카운터 트리거 스위치가 꺼져 있다');
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));

    // 큰 컨테이너 — 자식 3,000 건, 그 옆에 다른 컨테이너 둘(같은 인덱스 범위를 나눠 쓴다)
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/big', 3, Object.assign({}, CNT, { mni: 3000 })), cb));
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/big2', 3, CNT), cb));
    const rows = [];
    for (let i = 0; i < 3000; i++) {
        const sec = String(i % 60).padStart(2, '0'), min = String(Math.floor(i / 60) % 60).padStart(2, '0');
        rows.push(['/Mobius/big', '/Mobius/big/i' + String(i).padStart(4, '0'), 4, '201701' + '01T00' + min + sec, 'i' + i]);
    }
    for (let b = 0; b < rows.length; b += 500) {
        const chunk = rows.slice(b, b + 500);
        await raw('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values ' +
            chunk.map(() => "(?, ?, ?, ?, 0, ?, ?, '99991231T235959', '[]', '[]', '[]', '[]', ?, '', 1)").join(', '),
            [].concat(...chunk.map((r) => [r[0], r[1], r[2], r[3], r[4], r[3], 'sri-' + r[4]])));
        await raw('insert into cin (ri, pi, cr, cnf, cs, `or`, con) values ' + chunk.map(() => "(?, ?, 'Cowner', '', 1, '', 'v')").join(', '),
            [].concat(...chunk.map((r) => [r[1], r[0]])));
    }
    const big = (await raw("select cni, cbs from cnt where ri = '/Mobius/big'"))[0];
    assert.deepStrictEqual([Number(big.cni), Number(big.cbs)], [3000, 3000], '트리거가 3,000 건을 세지 않았다');
    for (let i = 0; i < 50; i++) { await put_cin('/Mobius/big2', 'j' + i, 'v'); }
    await raw('analyze table lookup, cin, cnt');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('3,000 건 컨테이너가 한도에 닿으면 생성 하나에 가장 오래된 것 하나를 지우고 본문도 지운다', async () => {
    const ri = await put_cin('/Mobius/big', 'new1', 'v', '20261217T120000');
    const r = await enforce('/Mobius/big', ri, 1);
    assert.strictEqual(r.deleted, 1);
    assert.strictEqual((await raw("select count(*) n from lookup where ri = '/Mobius/big/i0000'"))[0].n, 0);
    assert.strictEqual((await raw("select count(*) n from cin where ri = '/Mobius/big/i0000'"))[0].n, 0, 'cin 본문이 남았다 — FK 연쇄가 없다');
    assert.strictEqual((await raw("select count(*) n from lookup where ri = ?", [ri]))[0].n, 1, '새 cin 을 지웠다');
    const c = (await raw("select cni, cbs from cnt where ri = '/Mobius/big'"))[0];
    assert.deepStrictEqual([Number(c.cni), Number(c.cbs)], [3000, 3000]);
});

test('후보 질의는 (pi, ty, ct) 인덱스를 정렬 없이 탄다 — 자식 수만큼 읽지 않는다', async () => {
    tap.seen.length = 0;
    await p((cb) => sql.select_oldest_cin(f.conn, '/Mobius/big', '/Mobius/big/none', 1, cb));
    const hit = tap.seen.filter((s) => /from `lookup` as `l`/.test(s.sql)).pop();
    assert.ok(hit, '후보 질의가 기록되지 않았다');
    const plan = await raw('explain ' + hit.sql, hit.bindings);
    const l = plan.find((r) => r.table === 'l');
    assert.ok(l, JSON.stringify(plan));
    assert.notStrictEqual(l.type, 'ALL', JSON.stringify(plan));
    assert.match(String(l.key), /idx_lookup_pi_ty_ct/, JSON.stringify(plan));
    assert.doesNotMatch(String(l.Extra), /filesort/i, '정렬이 filesort 다 — 자식 전부를 읽는다: ' + JSON.stringify(plan));
    const c = plan.find((r) => r.table === 'c');
    assert.ok(c && c.type !== 'ALL', 'cin 을 풀스캔한다: ' + JSON.stringify(plan));
});

test('MySQL 이 실제로 읽는 행도 k 건 근처다 — 3,000 건을 훑지 않는다', async () => {
    await raw('flush status');
    await p((cb) => sql.select_oldest_cin(f.conn, '/Mobius/big', '/Mobius/big/none', 1, cb));
    const st = await raw("show session status like 'Handler_read%'");
    const total = st.reduce((s, r) => s + Number(r.Value), 0);
    assert.ok(total < 50, '핸들러 읽기 ' + total + '건 — ' + JSON.stringify(st));
});

test('크기 한도 — cbs 가 지울 바이트보다 작아도(어긋난 카운터) 감산이 실패하지 않고 0 에서 멈춘다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/small', 3, Object.assign({}, CNT, { mbs: 10 })), cb));
    await put_cin('/Mobius/small', 'a', 'Content1', '20261217T120001');
    const second = await put_cin('/Mobius/small', 'b', 'Content2', '20261217T120002');
    assert.strictEqual((await enforce('/Mobius/small', second, 8)).deleted, 1);
    assert.deepStrictEqual((await raw("select rn from lookup where pi = '/Mobius/small' and ty = 4")).map((r) => r.rn), ['b']);
    const c = (await raw("select cni, cbs from cnt where ri = '/Mobius/small'"))[0];
    assert.deepStrictEqual([Number(c.cni), Number(c.cbs)], [1, 8]);

    await p((cb) => sql.decrement_cnt_counters(f.conn, '/Mobius/small', 5, 100, cb));
    const z = (await raw("select cni, cbs from cnt where ri = '/Mobius/small'"))[0];
    assert.deepStrictEqual([Number(z.cni), Number(z.cbs)], [0, 0]);
});
