'use strict';
// 마이그레이션 하나가 바꾼 세션 설정이 다음 마이그레이션에 남지 않는다 — 실제 MySQL 로.
//
// tools/migrate.js 의 apply 는 커넥션 하나로 남은 마이그레이션을 차례로 돈다. 020 이 건
// SET SESSION lock_wait_timeout = 10 이 같은 --apply 의 021 에 그대로 남았다(2026-12-10 로컬 실측).
// 몇 시간짜리 재작성이 그 뒤에 오면 끝의 배타 잠금을 10초만 기다리고 통째로 되돌려진다.
// 러너가 하나 끝날 때마다 파사드의 resetSession 으로 되돌린다. npm test 는 문장 모양만 보므로
// 서버가 그 문장으로 정말 기본값을 돌려주는지는 여기서 본다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');
const migrate = require(path.join(lane.ROOT, 'tools', 'migrate.js'));

let f = null;
test.before(async () => { await lane.fresh(); f = await lane.facade(); });
test.after(async () => { if (f) { await f.close(); } });

const ctx = () => ({ db: f.db, conn: f.conn, backend: 'mysql' });
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r) : res(r))));
const lockWait = () => p((cb) => f.db.run(f.db.raw(
    'select @@session.lock_wait_timeout as s, @@global.lock_wait_timeout as g'), f.conn, cb))
    .then((rows) => ({ s: Number(rows[0].s), g: Number(rows[0].g) }));

function quietly(fn) {
    const keep = { log: console.log, error: console.error, write: process.stdout.write };
    console.log = () => {}; console.error = () => {}; process.stdout.write = () => true;
    return fn().finally(() => { console.log = keep.log; console.error = keep.error; process.stdout.write = keep.write; });
}

test('앞 마이그레이션이 lock_wait_timeout 을 바꿔도 다음 마이그레이션은 서버 기본값을 본다', async () => {
    await p((cb) => migrate.ensureTable(ctx(), cb));
    const base = await lockWait();
    assert.strictEqual(base.s, base.g, '시작부터 세션 값이 기본값이 아니다');
    assert.notStrictEqual(base.g, 10, '서버 기본값이 10 이면 이 시험이 아무것도 못 가른다');

    let inside = null, seenByNext = null;
    const set = { id: 'zz-990-set', description: 'set', up: (c, cb) =>
        f.db.run(f.db.raw('SET SESSION lock_wait_timeout = 10'), f.conn, () =>
            lockWait().then((v) => { inside = v.s; cb(null, {}); })) };
    const read = { id: 'zz-991-read', description: 'read', up: (c, cb) =>
        lockWait().then((v) => { seenByNext = v.s; cb(null, {}); }) };

    const applied = await quietly(() => p((cb) => migrate.apply(ctx(), [set, read], cb)));
    assert.deepStrictEqual(applied, ['zz-990-set', 'zz-991-read']);
    assert.strictEqual(inside, 10, '마이그레이션 안에서는 자기가 건 값이 먹어야 한다');
    assert.strictEqual(seenByNext, base.g, '다음 마이그레이션이 앞의 세션 설정을 물려받았다');
    assert.strictEqual((await lockWait()).s, base.g, '러너가 끝난 뒤에도 커넥션에 남았다 — 기동 경로는 이것을 풀에 돌려준다');
});

test('실패한 마이그레이션이 바꾼 값도 되돌린다', async () => {
    const base = await lockWait();
    const bad = { id: 'zz-992-bad', description: 'bad', up: (c, cb) =>
        f.db.run(f.db.raw('SET SESSION lock_wait_timeout = 7'), f.conn, () => cb(true, { code: 'BOOM' })) };
    await quietly(() => new Promise((res) => migrate.apply(ctx(), [bad], () => res())));
    assert.strictEqual((await lockWait()).s, base.g);
});
