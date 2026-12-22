'use strict';
// 생성을 트랜잭션 하나로 (resource.js 의 create_action, 2026-12-21) — 실제 MySQL 에서 돌린다.
// test/create-transaction.test.js(SQLite — 되돌리기까지 본다)의 짝이다. MySQL 의 잠금 · 교착 · 풀 커넥션은 여기서만 보인다.
//
// 스텁과 SQLite 가 못 보는 것:
//   - 부모 st 갱신이 실패하면 앞서 넣은 lookup · cnt 행까지 되돌리는가(반쪽 컨테이너가 남지 않는다)
//   - 실패한 뒤 커넥션이 열린 트랜잭션 없이 돌아오는가
//   - AE-ID 중복(sri UNIQUE 가 먼저 막는다)은 403-7, 같은 rn 은 409-5 이고 남는 행이 없는가

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const smPath = require.resolve(path.join(lane.ROOT, 'mobius', 'sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261221T120000';
let f = null, sql = null, resource = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a, conn) => p((cb) => f.db.run(f.db.raw(s, a || []), conn || f.conn, cb));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

function base(ri, ty, extra) {
    const pi = ri.replace(/\/[^/]+$/, '');
    return Object.assign({ ri, pi, ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '', cr: 'Cowner', or: '' }, extra || {});
}
const CNT = { cbs: 0, cni: 0, disr: '', li: '', mbs: 3153600000, mia: 0, mni: 3153600000 };
const CB = { ri: '/Mobius', ty: '5', st: 0 };

const create = (rootnm, ty, obj, parent) => new Promise((resolve) => resource._create_action({
    headers: { rootnm: rootnm }, ty: String(ty), db_connection: f.conn, targetObject: parent, resourceObj: { [rootnm]: obj }
}, {}, resolve));
const count = async (table, ri) => Number((await raw('select count(*) n from `' + table + '` where ri = ?', [ri]))[0].n);
const st_of = async (ri) => Number((await raw('select st from lookup where ri = ?', [ri]))[0].st);
// 다른 커넥션에서 센다 — 요청 커넥션이 열린 트랜잭션에 남아 있으면 그 커넥션의 쓰기는 여기서 보이지 않는다
async function seen_elsewhere(table, ri) {
    const c = lane.rawConnection(lane.DB_NAME);
    try { return Number((await lane.q(c, 'select count(*) n from `' + table + '` where ri = ?', [ri]))[0].n); } finally { c.end(); }
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    resource = require(path.join(lane.ROOT, 'mobius', 'resource'));
    await quietly(() => new Promise((r) => require(path.join(lane.ROOT, 'mobius', 'db_bootstrap.js')).readDataSwitches(r)));
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', csi: '/Mobius2', cst: '1', ncp: '', nl: '', poa: [], pv: {}, pvs: {}, srt: '', srv: [] }), cb));
});
test.after(async () => { if (f) { await f.close(); } });

test('cnt 생성: 부모 st 갱신이 실패하면 lookup · cnt 행까지 되돌리고 500-4 다', async () => {
    await p((cb) => sql.insert_cnt(f.conn, base('/Mobius/par', 3, CNT), cb));
    const par = (await raw('select ri, pi, ty, st from lookup where ri = ?', ['/Mobius/par']))[0];
    const st0 = await st_of('/Mobius/par');
    // 부모 st 를 올리는 UPDATE 만 실패시킨다
    await raw("create trigger lookup_st_fail_test before update on lookup for each row begin " +
        "if new.ri = '/Mobius/par' then signal sqlstate '45000' set message_text = 'st boom'; end if; end");
    try {
        const code = await quietly(() => create('cnt', 3, base('/Mobius/par/c1', 3, CNT), { cnt: par }));
        assert.strictEqual(code, '500-4');
    } finally { await raw('drop trigger if exists lookup_st_fail_test'); }
    assert.strictEqual(await count('lookup', '/Mobius/par/c1'), 0, 'lookup 행이 남았다 — 반쪽 컨테이너');
    assert.strictEqual(await count('cnt', '/Mobius/par/c1'), 0, 'cnt 행이 남았다');
    assert.strictEqual(await st_of('/Mobius/par'), st0);
    // 커넥션이 열린 트랜잭션 없이 돌아왔다 — 다음 생성이 커밋된다
    assert.strictEqual(await create('cnt', 3, base('/Mobius/par/c2', 3, CNT), { cnt: par }), '200');
    assert.strictEqual(await seen_elsewhere('cnt', '/Mobius/par/c2'), 1, '커밋되지 않았다 — 커넥션이 트랜잭션에 남았다');
    assert.strictEqual(await st_of('/Mobius/par'), st0 + 1);
});

test('ae 생성: 같은 AE-ID 는 403-7, 같은 rn 은 409-5 — 남는 행이 없다', async () => {
    const ae = (rn, aei) => base('/Mobius/' + rn, 2, { sri: aei, apn: 'a', api: 'Nx', aei: aei, poa: [], nl: '', rr: 'true', csz: [], srv: ['3'] });
    assert.strictEqual(await create('ae', 2, ae('ae1', 'Cdup-ae'), { cb: CB }), '200');
    assert.strictEqual(await quietly(() => create('ae', 2, ae('ae2', 'Cdup-ae'), { cb: CB })), '403-7');
    assert.strictEqual(await count('lookup', '/Mobius/ae2'), 0);
    assert.strictEqual(await quietly(() => create('ae', 2, ae('ae1', 'Cother-ae'), { cb: CB })), '409-5');
    assert.strictEqual(Number((await raw("select count(*) n from ae where aei = 'Cother-ae'"))[0].n), 0);
    assert.strictEqual(await create('ae', 2, ae('ae3', 'Cnext-ae'), { cb: CB }), '200');
    assert.strictEqual(await seen_elsewhere('ae', '/Mobius/ae3'), 1, '커밋되지 않았다 — 커넥션이 트랜잭션에 남았다');
});
