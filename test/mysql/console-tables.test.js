'use strict';
// 030 을 실제 MySQL 에서 본다 — 표를 지우고 up → 생성, inspect 가 적용됨, 한 번 더 up 은 오류 없음. 식별자 콜레이션.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

const TABLES = ['console_account', 'console_ae_link', 'console_link_request', 'console_log'];
let f = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const ctx = () => ({ db: f.db, conn: f.conn, backend: 'mysql' });
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
const mig = () => require(path.join(lane.ROOT, 'migrations', '030-console-accounts.js'));

test.before(async () => { await lane.fresh(); f = await lane.facade(); });
test.after(async () => { if (f) { await f.close(); } });

test('표를 지우고 up 하면 넷이 생기고 inspect 가 적용됨이다 — 한 번 더 up 해도 오류가 없다', async () => {
    for (const t of TABLES) { await raw('drop table if exists ' + t); }
    const before = await p((cb) => mig().inspect(ctx(), cb));
    assert.ok(!/이미/.test(before), before);
    await p((cb) => mig().up(ctx(), cb));
    const rows = await raw("select table_name n from information_schema.tables where table_schema = database() and table_name like 'console\\_%'");
    assert.deepStrictEqual(rows.map((r) => r.n || r.N || r.TABLE_NAME).sort(), TABLES.slice().sort());
    const after = await p((cb) => mig().inspect(ctx(), cb));
    assert.ok(/이미/.test(after), after);
    await p((cb) => mig().up(ctx(), cb));
});

test('aei · login 은 utf8mb3_bin 이다', async () => {
    const rows = await raw("select table_name t, column_name c, collation_name k from information_schema.columns where table_schema = database() and ((table_name = 'console_ae_link' and column_name = 'aei') or (table_name = 'console_account' and column_name = 'login') or (table_name = 'console_link_request' and column_name = 'aei') or (table_name = 'console_log' and column_name = 'login'))");
    assert.strictEqual(rows.length, 4);
    rows.forEach((r) => assert.ok(/^utf8(mb3)?_bin$/.test(r.k || r.K), JSON.stringify(r)));
});
