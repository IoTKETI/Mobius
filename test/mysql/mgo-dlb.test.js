'use strict';
// dvi(deviceInfo)의 deviceLabel 은 규격 약칭이 dlb 다. mgo 표의 컬럼은 오타 dbl 이었다 — 022 가 맞춘다.
//
// 실제 MySQL 로 보는 것: 새 설치(mobiusdb.sql)는 dlb 이고 생성 SQL 이 거기에 쓴다 · 옛 모양(dbl)에
// 022 를 돌리면 ALGORITHM=INSTANT 가 받아들여지고 값이 그대로다 · 다시 돌려도 이력만 남긴다.
// 022 는 기동 때 자동 적용(autoApply)이라 INSTANT 를 서버가 거절하면 기동마다 실패가 찍힌다 —
// 그래서 스텁이 아니라 서버에 물어야 한다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '2a';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261210T120000';
let f = null, sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const cols = async () => (await raw("select column_name c from information_schema.columns where table_schema = database()" +
    " and table_name = 'mgo' and column_name in ('dbl', 'dlb')")).map((r) => Object.values(r)[0]);

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
});
test.after(async () => { if (f) { await f.close(); } });

test('새 설치는 dlb 이고 dvi 생성 SQL 이 거기에 쓴다', async () => {
    assert.deepStrictEqual(await cols(), ['dlb']);
    const obj = { ri: '/Mobius/dvi1', pi: '/Mobius', ty: '13', rn: 'dvi1', ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate('13-'), spi: '', cr: 'Cowner',
        mgd: '1007', objs: '', obps: '', dc: '', dlb: 'label-1', man: 'm', mod: 'x', dty: 't', fwv: '1', swv: '1', hwv: '1' };
    await p((cb) => sql.insert_dvi(f.conn, obj, cb));
    assert.strictEqual((await raw('select dlb from mgo where ri = ?', ['/Mobius/dvi1']))[0].dlb, 'label-1');
});

test('옛 모양(dbl)에 022 — INSTANT 로 이름만 바뀌고 값은 그대로, 두 번째는 이력만', async () => {
    await raw('ALTER TABLE mgo RENAME COLUMN dlb TO dbl');
    assert.deepStrictEqual(await cols(), ['dbl']);
    const mig = require(path.join(lane.ROOT, 'migrations', '022-mgo-rename-dbl-dlb.js'));
    const c = { db: f.db, conn: f.conn, backend: 'mysql' };
    assert.match(String(await p((cb) => mig.inspect(c, cb))), /dbl → dlb/);
    const quiet = console.log; console.log = () => {};
    try { await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }
    assert.deepStrictEqual(await cols(), ['dlb']);
    assert.strictEqual((await raw('select dlb from mgo where ri = ?', ['/Mobius/dvi1']))[0].dlb, 'label-1', '이름을 바꾸면서 값을 잃었다');
    assert.match(String(await p((cb) => mig.inspect(c, cb))), /이미 dlb/);
    const again = await p((cb) => { console.log = () => {}; mig.up(c, (e, r) => { console.log = quiet; cb(e, r); }); });
    assert.strictEqual(again.affectedRows, 0);
});
