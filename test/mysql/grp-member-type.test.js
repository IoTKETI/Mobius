'use strict';
// 그룹 멤버 타입 검사를 실제 MySQL 로 (Release 3 맞추기 6단계, 2026-12-18 — test/grp-member-type.test.js 의 짝).
//
// 스텁이 못 보는 것: select_member_types 의 lookup ⟕ grp 가 PK 로 도는가 · 하위 그룹의 mt 가 실제로 붙어 오는가 ·
// update_grp 가 mt · cnm · mtv 를 문자열로 쓰는가(불리언 true 를 그대로 묶으면 MySQL 은 varchar 에 '1' 을 넣는다).

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

// resource.js 가 make_internal_ri 전역을 세운다. 그 require 가 sgn_man 을 끌어오므로 대역을 먼저 심는다
const smPath = require.resolve(path.join(lane.ROOT, 'mobius', 'sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261218T120000';
let f = null, sql = null, grp = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };
const GRP = (mt, mid) => ({ mt: String(mt), cnm: String(mid.length), mnm: '10', mid, macp: [], mtv: 'true', csy: '1', gn: '' });

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    require(path.join(lane.ROOT, 'mobius', 'resource'));
    grp = require(path.join(lane.ROOT, 'mobius', 'grp'));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));
    await p((cb) => sql.insert_ae(f.conn, base('/Mobius/ae1', 2, { aei: 'Sgrp1', api: 'Nlane', apn: '', csz: '', nl: '', poa: [], rr: false, srv: [] }), cb));
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/ae1/c1', 3, CNT), cb));
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/ae1/c2', 3, CNT), cb));
    await p((cb) => sql.insert_grp(f.conn, base('/Mobius/ae1/g3', 9, GRP(3, ['Mobius/ae1/c1'])), cb));
    await p((cb) => sql.insert_grp(f.conn, base('/Mobius/ae1/gm', 9, GRP(0, ['Mobius/ae1/c1', 'Mobius/ae1'])), cb));
    // grp 가 두 행뿐이면 MySQL 은 PK 대신 grp 를 통째로 읽어 해시 조인한다(그쪽이 싸다 — 실측).
    // 그룹이 쌓인 설치에서 PK 로 도는지 보려고 그룹을 더 심는다.
    for (let i = 0; i < 300; i++) {
        await p((cb) => sql.insert_grp(f.conn, base('/Mobius/ae1/gx' + i, 9, GRP(3, ['Mobius/ae1/c1'])), cb));
    }
    await raw('analyze table lookup, grp');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('멤버 타입 조회 — 하위 그룹의 mt 가 붙어 오고, lookup 은 PK, grp 는 eq_ref 로 돈다', async () => {
    tap.seen.length = 0;
    const rows = await p((cb) => sql.select_member_types(f.conn, ['/Mobius/ae1/c1', '/Mobius/ae1/g3', '/Mobius/ae1/gm', '/Mobius/ae1/nope'], cb));
    const by = {}; rows.forEach((r) => { by[r.ri] = { ty: String(r.ty), mt: r.mt === null ? null : String(r.mt) }; });
    assert.deepStrictEqual(by, {
        '/Mobius/ae1/c1': { ty: '3', mt: null },
        '/Mobius/ae1/g3': { ty: '9', mt: '3' },
        '/Mobius/ae1/gm': { ty: '9', mt: '0' }
    });
    const hit = tap.seen.filter((s) => /left join `grp`/.test(s.sql)).pop();
    assert.ok(hit, '기록된 문장이 없다');
    const plan = (await raw('explain ' + hit.sql, hit.bindings)).map((r) => ({ table: r.table, type: r.type, key: r.key }));
    assert.deepStrictEqual(plan.filter((r) => r.type === 'ALL'), [], '풀스캔이 있다: ' + JSON.stringify(plan));
    assert.ok(plan.some((r) => r.table === 'grp' && r.type === 'eq_ref'), JSON.stringify(plan));
});

function validate(group) {
    return new Promise((resolve) => grp.validate_members(f.conn, 'Cowner', group, (code) => resolve(code)));
}

test('검사가 MySQL 에서도 같은 답이다 — ABANDON_GROUP 4110 · ABANDON_MEMBER 는 빼고 · 하위 그룹(/fopt)은 mt 로', async () => {
    assert.strictEqual(await validate({ mt: '3', csy: '2', mid: ['Mobius/ae1/gm', 'Mobius/ae1/c1'] }), '400-34');
    const g = { mt: '3', csy: '1', mid: ['Mobius/ae1/gm', 'Mobius/ae1/c1', 'Mobius/ae1/g3/fopt'] };
    assert.strictEqual(await validate(g), '200');
    assert.deepStrictEqual([g.mid, g.cnm, g.mtv], [['Mobius/ae1/c1', 'Mobius/ae1/g3/fopt'], '2', 'true']);
});

test('update_grp 는 mt · cnm · mtv 를 문자열로 쓴다 — 불리언 true 도 "true"', async () => {
    const obj = base('/Mobius/ae1/g3', 9, GRP(0, ['Mobius/ae1/c1']));
    Object.assign(obj, { mtv: true, cnm: 1, st: 1 });
    await p((cb) => sql.update_grp(f.conn, obj, cb));
    const row = (await raw('select mt, cnm, mtv, mid from grp where ri = ?', ['/Mobius/ae1/g3']))[0];
    assert.deepStrictEqual([row.mt, row.cnm, row.mtv, JSON.parse(row.mid)], ['0', '1', 'true', ['Mobius/ae1/c1']]);
});
