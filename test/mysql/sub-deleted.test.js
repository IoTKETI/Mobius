'use strict';
// net 2(구독한 리소스의 삭제) — 지울 리소스와 그 아래에 걸린 구독을 한 질의로 읽는다(select_subs_under, 2026-12-16).
//
// 스텁이 못 보는 것: utf8_bin 인 sub.pi 에서 범위('/a/' < pi < '/a0')가 바이트 순서로 자손만 고르는가 —
// 형제 '/a-b'·'/ab'·'/a_b'·'/A' 는 빠져야 한다. LIKE 를 쓰지 않은 까닭(rn 의 '_'·'%' 가 와일드카드)도 여기서 본다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '2a';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261216T120000';
let f = null, sql = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };
const SUB = { nu: ['http://127.0.0.1:1/x'], enc: { net: [2] }, nct: 1, exc: '', gpi: '', ln: false, nec: '', nfu: '', nsp: '', pn: '', psn: '', rl: '', su: '', bn: '' };

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));
    for (const c of ['a', 'a/c', 'a/c/d', 'a-b', 'ab', 'a_b', 'A']) {
        await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/' + c, 3, CNT), cb));
        await p((cb) => sql.insert_sub(f.conn, base('/Mobius/' + c + '/s', 23, SUB), cb));
    }
    await raw('analyze table lookup, sub');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('지울 리소스와 그 자손에 걸린 구독만 — 형제 a-b · ab · a_b · A 는 빠진다', async () => {
    const rows = await p((cb) => sql.select_subs_under(f.conn, '/Mobius/a', cb));
    assert.deepStrictEqual(rows.map((r) => r.ri), ['/Mobius/a/s', '/Mobius/a/c/s', '/Mobius/a/c/d/s']);
    assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['cr', 'enc', 'nct', 'nec', 'nu', 'pi', 'ri']);
});

test('잎에 가까운 대상 — 자기 구독 하나, 이름에 _ 가 있어도 와일드카드가 아니다', async () => {
    const d = await p((cb) => sql.select_subs_under(f.conn, '/Mobius/a/c/d', cb));
    assert.deepStrictEqual(d.map((r) => r.ri), ['/Mobius/a/c/d/s']);
    const u = await p((cb) => sql.select_subs_under(f.conn, '/Mobius/a_b', cb));
    assert.deepStrictEqual(u.map((r) => r.ri), ['/Mobius/a_b/s']);
});

test('sub 표를 풀스캔하지 않는다 — idx_sub_pi 를 탄다', async () => {
    tap.seen.length = 0;
    await p((cb) => sql.select_subs_under(f.conn, '/Mobius/a', cb));
    const hit = tap.seen.filter((s) => /from `sub`/.test(s.sql)).pop();
    assert.ok(hit, 'sub 질의가 기록되지 않았다');
    const plan = await raw('explain ' + hit.sql, hit.bindings);
    const r = plan[0];
    assert.notStrictEqual(r.type, 'ALL', JSON.stringify(plan));
    assert.match(String(r.key), /idx_sub_pi/, JSON.stringify(plan));
});
