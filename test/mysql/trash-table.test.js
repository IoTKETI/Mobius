'use strict';
// 032 를 실제 MySQL 에서 본다 — 표 둘을 지우고 up → 생성, 스키마 파일이 만든 것과 같은 모양, 한 번 더 up 은 오류 없음.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

let f = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const ctx = () => ({ db: f.db, conn: f.conn, backend: 'mysql' });
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const mig = () => require(path.join(lane.ROOT, 'migrations', '032-trash.js'));
const shape = async (t) => Object.values((await raw('show create table ' + t))[0])[1].replace(/ AUTO_INCREMENT=\d+/, '');

test.before(async () => { await lane.fresh(); f = await lane.facade(); });
test.after(async () => { if (f) { await f.close(); } });

test('032 — 표를 지우고 up 하면 스키마 파일과 같은 표 둘이 생기고, 한 번 더 up 해도 오류가 없다', async () => {
    const want = { trash: await shape('trash'), trash_cnt: await shape('trash_cnt') };
    await raw('drop table trash');
    await raw('drop table trash_cnt');
    const before = await p((cb) => mig().inspect(ctx(), cb));
    assert.ok(!/^이미/.test(before), before);
    await p((cb) => mig().up(ctx(), cb));
    assert.deepStrictEqual({ trash: await shape('trash'), trash_cnt: await shape('trash_cnt') }, want);
    const after = await p((cb) => mig().inspect(ctx(), cb));
    assert.match(after, /^이미/);
    await p((cb) => mig().up(ctx(), cb));
});

test('경로 컬럼은 utf8_bin 이다 — 대소문자만 다른 두 리소스를 섞지 않는다', async () => {
    const rows = await raw("select table_name t, column_name c, collation_name k from information_schema.columns where table_schema = database() " +
        "and ((table_name = 'trash' and column_name in ('path', 'pi')) or (table_name = 'trash_cnt' and column_name = 'ri'))");
    assert.strictEqual(rows.length, 3);
    rows.forEach((r) => assert.ok(/^utf8(mb3)?_bin$/.test(r.k), JSON.stringify(r)));
});
