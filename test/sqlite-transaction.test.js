'use strict';
// SQLite 의 트랜잭션 — 워커당 커넥션 하나를 두고, 어댑터가 핸들마다 관문을 세운다(mobius/db/sqlite.js).
//
// 커넥션을 빌릴 때마다 다른 핸들을 주고, 한 핸들이 트랜잭션을 연 동안 다른 핸들의 문장은 그 트랜잭션이 끝날 때까지
// 기다린다. 그래서 파사드의 transaction 이 MySQL 과 같은 코드로 돈다 — 되돌리면 그 트랜잭션의 쓰기만 사라지고, 남의
// 쓰기는 섞이지 않는다. 기다림은 잠금 대기 한도(sqliteBusyTimeoutMs)를 넘으면 LOCK_CONFLICT 로 끝난다(MySQL 의
// innodb_lock_wait_timeout 에 해당한다).
//
// 진짜 드라이버와 진짜 파일로 본다 — 관문이 지키는 것은 같은 연결에 문장이 섞이는 순서라 대역으로는 증명이 안 된다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE = path.join(os.tmpdir(), 'mobius-sqlite-txn-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.usedb = 'sqlite';
const DB = path.join(__dirname, '..', 'mobius', 'db');

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db, adapter;

async function open(conf) {
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    db = require(DB);
    adapter = require(path.join(DB, 'sqlite.js'));
    db.applyConf(conf || {});
    const quiet = console.log; console.log = () => {};
    try { await new Promise((resolve) => db.connect(resolve)); } finally { console.log = quiet; }
    await run(db.raw('create table if not exists t_txn (a text primary key)'), null);
    await run(db.raw('delete from t_txn'), null);
}

function close() { return new Promise((resolve) => adapter.end(() => resolve())); }
function conn() { return new Promise((resolve) => db.getConnection((code, h) => resolve(h))); }
function run(qb, h) { return new Promise((resolve, reject) => db.run(qb, h, (e, r) => (e ? reject(r) : resolve(r)))); }
const ins = (a) => db.k('t_txn').insert({ a: a });
async function has(a) { return (await run(db.k('t_txn').count('* as n').where({ a: a }), null))[0].n; }

test.before(wipe);
test.after(async () => { await close(); wipe(); });

test('SQLite 도 트랜잭션 능력이 있고, 커넥션을 빌릴 때마다 반납할 수 있는 다른 핸들을 준다', async () => {
    await open();
    assert.strictEqual(db.can('transaction'), true);
    const a = await conn(), b = await conn();
    assert.notStrictEqual(a, b, '두 요청이 같은 핸들을 받는다 — 누구의 트랜잭션인지 가를 수 없다');
    assert.strictEqual(typeof a.release, 'function');
    db.release(a); db.release(b);
});

test('되돌리면 그 트랜잭션의 쓰기만 사라지고, 커밋하면 남는다', async () => {
    const a = await conn();
    const tx = (rowA, fail) => new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins(rowA), c, (e, r) => (e ? finish(e, r) : finish(fail ? true : null, fail ? { code: 'X' } : r)));
    }, (err) => resolve(err)));
    assert.strictEqual(await tx('gone', true), true);
    assert.strictEqual(await tx('kept', false), null);
    assert.strictEqual(await has('gone'), 0, '되돌린 쓰기가 남았다');
    assert.strictEqual(await has('kept'), 1);
    db.release(a);
});

test('다른 핸들의 문장은 트랜잭션이 끝날 때까지 기다린다 — 커밋되지 않은 행을 보지 않는다', async () => {
    const a = await conn(), b = await conn();
    const order = [];
    let bDone;
    const bSeen = new Promise((resolve) => { bDone = resolve; });
    await new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('pending'), c, (e) => {
            if (e) { return finish(true, e); }
            // 트랜잭션이 열린 동안 다른 요청이 읽는다
            db.run(db.k('t_txn').count('* as n').where({ a: 'pending' }), b, (e2, rows) => {
                order.push('b:' + (e2 ? 'err' : rows[0].n)); bDone();
            });
            setTimeout(() => { order.push('a:finish'); finish(true, { code: 'X' }); }, 30);
        });
    }, () => { order.push('a:done'); resolve(); }));
    await bSeen;
    assert.deepStrictEqual(order, ['a:finish', 'a:done', 'b:0'], '다른 요청이 열린 트랜잭션 안에서 돌았다');
    db.release(a); db.release(b);
});

test('트랜잭션 전에 보낸 다른 핸들의 쓰기는 그 트랜잭션에 섞이지 않는다 — 되돌려도 남는다', async () => {
    const a = await conn(), b = await conn();
    const early = run(ins('early'), b);   // 기다리지 않고 바로 트랜잭션을 연다
    await new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('mine'), c, (e) => finish(true, e || { code: 'X' }));
    }, () => resolve()));
    await early;
    assert.strictEqual(await has('early'), 1, '앞서 보낸 남의 쓰기가 되돌려졌다');
    assert.strictEqual(await has('mine'), 0);
    db.release(a); db.release(b);
});

// 위 시험은 드라이버가 문장을 보낸 순서대로 돌려 대개 통과한다. 여기서는 남의 쓰기가 드라이버 안에서 늦게 실행되게 만든다
// (Database#run 한 번을 40ms 미룬다) — 그 문장이 끝나기 전에 BEGIN 을 보내면 그 쓰기가 트랜잭션 안에서 돌고 같이 되돌려진다.
test('남의 쓰기가 늦게 실행돼도 BEGIN 은 그것이 끝난 뒤에 간다', async () => {
    const a = await conn(), b = await conn();
    const P = require('sqlite3').Database.prototype;
    const orig = P.run;
    let late;
    P.run = function () { const self = this, args = arguments; setTimeout(() => orig.apply(self, args), 40); return this; };
    try { late = run(ins('late'), b); } finally { P.run = orig; }
    await new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('mine2'), c, (e) => finish(true, e || { code: 'X' }));
    }, () => resolve()));
    await late;
    assert.strictEqual(await has('late'), 1, '먼저 보낸 남의 쓰기가 트랜잭션에 섞여 되돌려졌다');
    assert.strictEqual(await has('mine2'), 0);
    db.release(a); db.release(b);
});

test('파사드: 같은 핸들의 안쪽 트랜잭션은 바깥 것과 함께 되돌려진다', async () => {
    const a = await conn();
    await new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('outer'), c, () => {
            db.transaction(c, (c2, finish2) => {
                db.run(ins('inner'), c2, (e, r) => finish2(e ? true : null, r));
            }, (err) => finish(true, { code: 'X', inner: err }));
        });
    }, () => resolve()));
    assert.strictEqual(await has('outer'), 0);
    assert.strictEqual(await has('inner'), 0, '안쪽 쓰기가 따로 커밋됐다');
    db.release(a);
});

test('트랜잭션을 쥔 채 반납하면 되돌리고 로그를 남긴다 — 다음 요청이 막히지 않는다', async () => {
    const a = await conn(), b = await conn();
    const errs = [];
    const orig = console.error; console.error = (m) => errs.push(String(m));
    try {
        await new Promise((resolve) => db.transaction(a, (c) => {
            db.run(ins('leak'), c, () => resolve());   // finish 를 부르지 않는다 — 본문의 결함
        }, () => {}));
        db.release(a);
        assert.strictEqual(await has('leak'), 0, '반납한 핸들의 트랜잭션이 커밋되었거나 열린 채다');
        await run(ins('after'), b);
        assert.strictEqual(await has('after'), 1);
    } finally { console.error = orig; }
    assert.ok(errs.some((m) => /트랜잭션/.test(m)), '로그가 없다: ' + errs.join(' | '));
    db.release(b);
});

test('트랜잭션을 가진 적 없는 핸들의 commit · rollback 은 남의 트랜잭션을 건드리지 않는다', async () => {
    const a = await conn(), b = await conn();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const txDone = new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('owner'), c, () => held.then(() => finish(null)));
    }, (err) => resolve(err)));
    await new Promise((r) => setTimeout(r, 20));
    const rb = await new Promise((resolve) => adapter.rollback(b, (e) => resolve(e || null)));
    const cm = await new Promise((resolve) => adapter.commit(b, (e) => resolve(e || null)));
    assert.strictEqual(rb, null, '열린 트랜잭션이 없는 핸들의 되돌리기는 할 일이 없다');
    assert.ok(cm, '열린 트랜잭션이 없는 핸들의 커밋이 성공했다');
    release();
    assert.strictEqual(await txDone, null, '남의 commit · rollback 이 이 트랜잭션을 건드렸다');
    assert.strictEqual(await has('owner'), 1);
    db.release(a); db.release(b);
});

test('기다림이 잠금 대기 한도를 넘으면 LOCK_CONFLICT 로 끝난다', async () => {
    await close();
    await open({ sqliteBusyTimeoutMs: 150 });
    const a = await conn(), b = await conn();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const txDone = new Promise((resolve) => db.transaction(a, (c, finish) => {
        db.run(ins('slow'), c, () => held.then(() => finish(null)));
    }, (err) => resolve(err)));
    const t0 = Date.now();
    const got = await new Promise((resolve) => db.run(ins('waiter'), b, (e, r) => resolve({ e, r })));
    const ms = Date.now() - t0;
    release();
    assert.strictEqual(await txDone, null);
    assert.strictEqual(got.e, true, '한도가 지나도 기다리기만 한다');
    assert.strictEqual(got.r.code, 'LOCK_CONFLICT');
    assert.ok(ms >= 120, '한도보다 일찍 끝났다: ' + ms + 'ms');
    assert.strictEqual(await has('waiter'), 0, '포기한 문장이 나중에 실행됐다');
    assert.strictEqual(await has('slow'), 1);
    db.release(a); db.release(b);
});
