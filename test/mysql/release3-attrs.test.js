'use strict';
// Release 3 맞추기 2단계 — migrations/024 와 새 컬럼 쓰기를 실제 MySQL 로 본다(2026-12-15).
//
// 스텁이 못 보는 것: 새 설치(import)에 컬럼과 이력이 있는가 · 옛 모양에 ALGORITHM=INSTANT 의 ADD COLUMN 을
// 서버가 받아들이는가(조건이 안 맞으면 서버가 거절한다) · 예약어 컬럼 fcnt.`or` · 목록·복합형이 JSON 으로
// 저장되어 그대로 돌아오는가 · 갱신의 null 이 NULL 로 지워지는가.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '2a';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const mig = require(path.join(lane.ROOT, 'migrations', '024-release3-attrs.js'));
const NOW = '20261215T120000';
let f = null, sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const ctx = () => ({ db: f.db, conn: f.conn, backend: 'mysql' });
const quietly = async (fn) => { const q = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = q; } };

// 024 의 표마다 {컬럼: column_type}
async function types() {
    const tables = mig.COLUMNS.map((t) => t[0]);
    const rows = await raw('select table_name t, column_name c, column_type y from information_schema.columns' +
        ' where table_schema = database() and table_name in (' + tables.map(() => '?').join(', ') + ')', tables);
    const out = {};
    tables.forEach((t) => { out[t] = {}; });
    rows.forEach((r) => { const v = Object.values(r); out[v[0]][v[1]] = v[2]; });
    return out;
}
function missing(have) {
    const bad = [];
    mig.COLUMNS.forEach(([t, cols]) => cols.forEach(([c, y]) => {
        if (have[t][c] !== y) { bad.push(t + '.' + c + ' ' + (have[t][c] || '없음') + ' (기대 ' + y + ')'); }
    }));
    return bad;
}

function base(ri, ty, extra) {
    return Object.assign({ ri: ri, pi: '/Mobius', ty: String(ty), rn: ri.split('/').pop(), ct: NOW, lt: NOW,
        et: '99991231T235959', st: 0, acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate(ty + '-'), spi: '',
        cr: 'Cowner' }, extra);
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
});
test.after(async () => { if (f) { await f.close(); } });

test('새 설치(mobiusdb.sql import)는 024 의 컬럼을 그 형으로 갖고 이력도 있다', async () => {
    assert.deepStrictEqual(missing(await types()), []);
    const h = await raw("select id from schema_migrations where id = '024-release3-attrs'");
    assert.strictEqual(h.length, 1, '이력이 없으면 기동 전에는 스위치가 꺼져 새 속성이 400-25 다');
    assert.match(String(await p((cb) => mig.inspect(ctx(), cb))), /이미/);
});

test('생성·갱신 SQL 이 새 속성을 저장한다 — 목록·복합형은 JSON, 갱신의 null 은 NULL, 보내지 않으면 그대로', async () => {
    const esi = { esct: 1, esf: 'x' };
    await p((cb) => sql.insert_ae(f.conn, base('/Mobius/ae1', 2, { aei: 'Sr3lane', api: 'Nlane', apn: '', csz: [], nl: '', or: '',
        poa: [], rr: 'true', srv: ['3'], daci: ['/Mobius/dac1'], esi: esi, scp: ['video', 'audio'], regs: '1', trps: 'true',
        mei: 'ext-1' }), cb));
    let ae = (await raw('select esi, mei, regs, trps, scp, tren, ape from ae where ri = ?', ['/Mobius/ae1']))[0];
    assert.deepStrictEqual([JSON.parse(ae.esi), ae.mei, ae.regs, ae.trps, JSON.parse(ae.scp), ae.tren, ae.ape],
        [esi, 'ext-1', '1', 'true', ['video', 'audio'], null, null]);
    assert.deepStrictEqual(JSON.parse((await raw('select daci from lookup where ri = ?', ['/Mobius/ae1']))[0].daci), ['/Mobius/dac1']);

    // 갱신: scp 만 바꾸고 esi 는 지운다(null), daci 는 보내지 않는다 — 그대로 남아야 한다
    await p((cb) => sql.update_ae(f.conn, base('/Mobius/ae1', 2, { apn: '', poa: [], or: '', rr: 'true', nl: '', csz: [], srv: ['3'],
        scp: ['audio'], esi: null }), cb));
    ae = (await raw('select esi, scp, regs from ae where ri = ?', ['/Mobius/ae1']))[0];
    assert.deepStrictEqual([ae.esi, JSON.parse(ae.scp), ae.regs], [null, ['audio'], '1']);
    assert.deepStrictEqual(JSON.parse((await raw('select daci from lookup where ri = ?', ['/Mobius/ae1']))[0].daci), ['/Mobius/dac1']);

    // 예약어 컬럼 fcnt.`or` — 빌더가 인용한다
    await p((cb) => sql.insert_fcnt(f.conn, base('/Mobius/fc1', 28, { cnd: 'org.onem2m.home.device.deviceLight', or: 'http://o', nl: 'nod-1' }), cb));
    const fc = (await raw('select `or`, nl from fcnt where ri = ?', ['/Mobius/fc1']))[0];
    assert.deepStrictEqual([fc.or, fc.nl], ['http://o', 'nod-1']);
});

test('cb 의 csz 는 생성 때 쓰고, 이미 있는 cb 는 update_cb_csz 가 채운다', async () => {
    await p((cb) => sql.insert_cb(f.conn, base('/Mobius', 5, { pi: '', cst: '1', csi: '/Mobius2', srt: [1, 2, 3], poa: [],
        nl: '', ncp: '', srv: ['3'], csz: ['application/json'] }), cb));
    assert.strictEqual((await raw('select csz from cb where ri = ?', ['/Mobius']))[0].csz, '["application/json"]');
    await raw('update cb set csz = NULL where ri = ?', ['/Mobius']);
    await p((cb) => sql.update_cb_csz(f.conn, { ri: '/Mobius', csz: ['application/json'] }, cb));
    assert.strictEqual((await raw('select csz from cb where ri = ?', ['/Mobius']))[0].csz, '["application/json"]');
});

test('옛 모양(024 컬럼 없음)에 024 — INSTANT 로 더하고 옛 행은 NULL, 두 번째는 이력만', async () => {
    for (const [t, cols] of mig.COLUMNS) {
        await raw('ALTER TABLE `' + t + '` ' + cols.map(([c]) => 'DROP COLUMN `' + c + '`').join(', '));
    }
    await raw("delete from schema_migrations where id = '024-release3-attrs'");
    assert.strictEqual(missing(await types()).length, mig.COLUMNS.reduce((n, t) => n + t[1].length, 0));
    assert.match(String(await p((cb) => mig.inspect(ctx(), cb))), /더할 컬럼 lookup\.daci, cb\.csz/);

    const r = await quietly(() => p((cb) => mig.up(ctx(), cb)));
    assert.strictEqual(r.affectedRows, mig.COLUMNS.length, '표마다 ALTER 한 번');
    assert.deepStrictEqual(missing(await types()), []);
    const ae = (await raw('select aei, esi, scp from ae where ri = ?', ['/Mobius/ae1']))[0];
    assert.deepStrictEqual([ae.aei, ae.esi, ae.scp], ['Sr3lane', null, null], '옛 행이 바뀌었다');
    // 러너가 세션을 되돌리기 전이라 lock_wait_timeout 은 10 이다 — 되돌리는 일은 migrate.apply 의 db.resetSession
    await raw('SET SESSION lock_wait_timeout = DEFAULT');

    assert.match(String(await p((cb) => mig.inspect(ctx(), cb))), /이미/);
    const again = await quietly(() => p((cb) => mig.up(ctx(), cb)));
    assert.strictEqual(again.affectedRows, 0);
});
