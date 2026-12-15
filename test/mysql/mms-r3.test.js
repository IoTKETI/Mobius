'use strict';
// mms 를 Release 3 의 multimediaSession(46)으로 — migrations/023 을 실제 MySQL 로 본다(2026-12-15).
//
// 스텁이 못 보는 것: CHANGE COLUMN 으로 soi 가 varchar(200) utf8_bin 이 되는가 · MODIFY 로 asd·osd 가
// text 가 되어 45자 넘는 SDP 를 받는가 · lookup 의 ty 27→46 이 idx_lookup_ty 를 타는가(배포 6,200만 행).

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '2a';

const short_ri = require(path.join(lane.ROOT, 'mobius', 'short_ri'));
const NOW = '20261215T120000';
const SDP = 'v=0\r\no=- 2890844526 2890844526 IN IP4 10.1.1.1\r\ns=stream\r\nc=IN IP4 10.1.1.1\r\nm=video 49170 RTP/AVP 96';
let f = null, sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const cols = async () => (await raw("select column_name c, column_type t, collation_name k from information_schema.columns" +
    " where table_schema = database() and table_name = 'mms' order by ordinal_position"))
    .map((r) => { const v = Object.values(r); return { c: v[0], t: v[1], k: v[2] }; });

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
});
test.after(async () => { if (f) { await f.close(); } });

test('새 설치의 mms 는 soi·asd·osd·sst 이고 생성 SQL 이 45자 넘는 SDP 를 저장한다', async () => {
    const c = await cols();
    assert.deepStrictEqual(c.map((x) => x.c), ['ri', 'soi', 'asd', 'osd', 'sst', 'cr']);
    assert.strictEqual(c[1].t, 'varchar(200)');
    assert.match(c[1].k, /_bin$/);
    assert.strictEqual(c[2].t, 'text');
    assert.strictEqual(c[3].t, 'text');
    const obj = { ri: '/Mobius/mms1', pi: '/Mobius', ty: '46', rn: 'mms1', ct: NOW, lt: NOW, et: '99991231T235959', st: 0,
        acpi: [], lbl: [], at: [], aa: [], sri: short_ri.generate('46-'), spi: '', cr: 'Cowner',
        soi: 'Cowner', osd: [SDP], asd: [], sst: '1' };
    await p((cb) => sql.insert_mms(f.conn, obj, cb));
    const row = (await raw('select soi, asd, osd, sst from mms where ri = ?', ['/Mobius/mms1']))[0];
    assert.deepStrictEqual([row.soi, JSON.parse(row.osd), row.asd, row.sst], ['Cowner', [SDP], '[]', '1']);
});

test('lookup 의 ty 27→46 은 idx_lookup_ty 를 탄다 — 풀스캔이 아니다', async () => {
    const plan = await raw('EXPLAIN update lookup set ty = 46 where ty = 27');
    const r = plan[0];
    const get = (k) => r[k] !== undefined ? r[k] : r[k.toUpperCase()];
    assert.notStrictEqual(get('type'), 'ALL', JSON.stringify(r));
    assert.strictEqual(get('key'), 'idx_lookup_ty', JSON.stringify(r));
});

test('옛 모양(ty 27 · sid · soid · stid · varchar(45))에 023 — 표·값·lookup 이 바뀌고, 두 번째는 이력만', async () => {
    await raw('DROP TABLE mms');
    await raw('CREATE TABLE `mms` (' +
        '`ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL, `sid` varchar(45) DEFAULT NULL,' +
        ' `soid` varchar(45) DEFAULT NULL, `stid` varchar(45) DEFAULT NULL, `asd` varchar(45) DEFAULT NULL,' +
        ' `osd` varchar(45) DEFAULT NULL, `sst` varchar(45) DEFAULT NULL,' +
        ' `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL, PRIMARY KEY (`ri`), UNIQUE KEY `ri_UNIQUE` (`ri`),' +
        ' CONSTRAINT `mms_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE' +
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8');
    await raw('update lookup set ty = 27 where ri = ?', ['/Mobius/mms1']);
    await raw("insert into mms values ('/Mobius/mms1', '27-s', 'Cowner', 't', '60', '', 'ONLINE', 'Cowner')");

    const mig = require(path.join(lane.ROOT, 'migrations', '023-mms-release3.js'));
    const c = { db: f.db, conn: f.conn, backend: 'mysql' };
    assert.match(String(await p((cb) => mig.inspect(c, cb))), /lookup ty 27 1행/);
    const quiet = console.log; console.log = () => {};
    try { await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }

    const after = await cols();
    assert.deepStrictEqual(after.map((x) => x.c), ['ri', 'soi', 'asd', 'osd', 'sst', 'cr']);
    assert.strictEqual(after[1].t, 'varchar(200)');
    assert.match(after[1].k, /_bin$/, 'soi 는 식별자 컬럼과 같이 대소문자를 가린다');
    assert.strictEqual(after[2].t, 'text');
    const row = (await raw('select soi, asd, osd, sst from mms where ri = ?', ['/Mobius/mms1']))[0];
    assert.deepStrictEqual([row.soi, row.asd, row.osd, row.sst], ['Cowner', '["60"]', '[]', '2']);
    assert.strictEqual(Number((await raw('select ty from lookup where ri = ?', ['/Mobius/mms1']))[0].ty), 46);
    await raw('update mms set osd = ? where ri = ?', [JSON.stringify([SDP]), '/Mobius/mms1']);

    assert.match(String(await p((cb) => mig.inspect(c, cb))), /이미/);
    let again;
    console.log = () => {};
    try { again = await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }
    assert.strictEqual(again.affectedRows, 0);
});
