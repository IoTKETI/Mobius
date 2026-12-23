'use strict';
// db.uniqueColumn 을 실제 MySQL 에서 본다 — 관리 프로세스가 기동 때 lookup.sri 의 유일 인덱스(019)를 묻는다(mobius/manage/cse.js).
const test = require('node:test');
const assert = require('node:assert');
const lane = require('./_lane');

let f = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s) => p((cb) => f.db.run(f.db.raw(s, []), f.conn, cb));
const uc = (t, c) => p((cb) => f.db.uniqueColumn(f.conn, t, c, cb));

test.before(async () => { await lane.fresh(); f = await lane.facade(); });
test.after(async () => { if (f) { await f.close(); } });

test('새 스키마의 lookup.sri 는 유일(019)이고 rn · 없는 컬럼은 아니다 — ae.aei 와 한 컬럼 PK(console_ae_link.aei)는 유일이다', async () => {
    assert.strictEqual(await uc('lookup', 'sri'), true);
    assert.strictEqual(await uc('lookup', 'rn'), false);
    assert.strictEqual(await uc('lookup', 'no_such_column'), false);
    assert.strictEqual(await uc('ae', 'aei'), true);
    assert.strictEqual(await uc('console_ae_link', 'aei'), true);
});

test('019 앞의 모양(비유일 idx_lookup_sri)과 두 컬럼 유일 인덱스는 유일이 아니다', async () => {
    await raw('alter table lookup add index idx_lookup_sri (sri), drop index idx_lookup_sri_unique');
    assert.strictEqual(await uc('lookup', 'sri'), false);
    await raw('create unique index idx_two on lookup (sri, rn)');
    assert.strictEqual(await uc('lookup', 'sri'), false);
});

test('식별자 모양이 아닌 이름은 오류다', async () => {
    await assert.rejects(uc("lookup' or '1'='1", 'sri'));
});
