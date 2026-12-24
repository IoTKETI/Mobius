'use strict';
// 031 을 실제 MySQL 에서 본다 — 표를 지우고 up → 생성, inspect 가 적용됨, 한 번 더 up 은 오류 없음. 식별자 콜레이션. CASCADE.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

let f = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const ctx = () => ({ db: f.db, conn: f.conn, backend: 'mysql' });
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const mig = () => require(path.join(lane.ROOT, 'migrations', '031-cnt-hide.js'));

test.before(async () => { await lane.fresh(); f = await lane.facade(); });
test.after(async () => { if (f) { await f.close(); } });

test('031 — 표를 지우고 up 하면 생기고, 한 번 더 up 해도 오류가 없다, inspect 가 적용됨을 낸다', async () => {
    await raw('drop table if exists cnt_hide');
    const before = await p((cb) => mig().inspect(ctx(), cb));
    assert.ok(!/이미/.test(before), before);
    await p((cb) => mig().up(ctx(), cb));
    const rows = await raw("select column_name c from information_schema.columns where table_schema = database() and table_name = 'cnt_hide' order by ordinal_position");
    assert.deepStrictEqual(rows.map((r) => r.c || r.C || r.COLUMN_NAME), ['ri', 'ct', 'cri', 'hn', 'hb']);
    const after = await p((cb) => mig().inspect(ctx(), cb));
    assert.ok(/이미/.test(after), after);
    await p((cb) => mig().up(ctx(), cb));
});

test('ri · cri 는 utf8_bin 이다', async () => {
    const rows = await raw("select column_name c, collation_name k from information_schema.columns where table_schema = database() and table_name = 'cnt_hide' and column_name in ('ri', 'cri')");
    assert.strictEqual(rows.length, 2);
    rows.forEach((r) => assert.ok(/^utf8(mb3)?_bin$/.test(r.k || r.K), JSON.stringify(r)));
});

test('lookup 행을 지우면 cnt → cnt_hide 로 CASCADE 된다', async () => {
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, `at`, aa, sri, spi) values ('/Mobius', '/Mobius/h1', 3, '20261224T000000', 0, 'h1', '20261224T000000', '20991231T000000', '[]', '[]', '[]', '[]', '3-h1', '2-x')");
    await raw("insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, `or`) values ('/Mobius/h1', 'C', 100, 1000, 0, 0, 0, '', '')");
    await raw("insert into cnt_hide (ri, ct, cri, hn, hb) values ('/Mobius/h1', '20261224T000000', '/Mobius/h1/i', 1, 1)");
    assert.strictEqual((await raw('select * from cnt_hide')).length, 1);
    await raw("delete from lookup where ri = '/Mobius/h1'");
    assert.strictEqual((await raw('select * from cnt_hide')).length, 0);
});
