'use strict';
// AE 연결 · 연결 요청 — 실제 SQLite 와 실제 express 앱으로 본다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const ROOT = path.join(__dirname, '..');

function exec(h, sql) {
    return new Promise((resolve, reject) => {
        h.db.execRaw(sql, h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r)));
    });
}

async function seed_ae(h, name, aei) {
    await exec(h, "insert or ignore into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '20260101T000000', 0, 'Mobius', '20260101T000000', '20990101T000000', 'cb1')");
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri, lbl) values ('/Mobius', '/Mobius/" + name + "', 2, '20260101T000000', 0, '" + name + "', '20260101T000000', '20990101T000000', '" + aei + "', '[\"x\"]')");
}

async function as_user(h, name) {
    await h.seed(name, 'password-' + name, 'user');
    return { Cookie: await h.login(name, 'password-' + name) };
}

async function ask(h, cookie, aei, memo) {
    return h.request('POST', '/api/me/link-requests', { aei: aei, memo: memo === undefined ? '' : memo }, cookie);
}

test('없는 AE 는 404 NO_AE', async () => {
    const h = await boot({ cse: null });
    try {
        const u = await as_user(h, 'alice');
        const r = await ask(h, u, 'Cnone');
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.body.error, 'NO_AE');
    } finally { await h.close(); }
});

test('superUser · adminOrigin 과 같은 aei 는 400 RESERVED_AEI', async () => {
    const h = await boot({ cse: null });
    try {
        const u = await as_user(h, 'alice');
        const r = await ask(h, u, 'Sponde');
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'RESERVED_AEI');
    } finally { await h.close(); }
});

test('메모 501자는 400', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const u = await as_user(h, 'alice');
        const r = await ask(h, u, 'Cae1', 'x'.repeat(501));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'MEMO_TOO_LONG');
        const ok = await ask(h, u, 'Cae1', 'x'.repeat(500));
        assert.strictEqual(ok.status, 201);
    } finally { await h.close(); }
});

test('메모에 BMP 밖 문자가 있으면 400', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const u = await as_user(h, 'alice');
        const r = await ask(h, u, 'Cae1', 'hi \u{1F600}');
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'MEMO_CHARSET');
    } finally { await h.close(); }
});

test('이미 연결된 aei 는 409 이고 응답에 소유자가 없다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const bob = await h.seed('bob', 'password-bob', 'user');
        await exec(h, "insert into console_ae_link (aei, aid, via, linked_at) values ('Cae1', " + bob + ", 'admin', '20260101T000000')");
        const u = await as_user(h, 'alice');
        const r = await ask(h, u, 'Cae1');
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'ALREADY_LINKED');
        const text = JSON.stringify(r.body);
        assert.ok(text.indexOf('bob') < 0 && text.indexOf(String(bob) + ',') < 0 && !('aid' in r.body) && !('login' in r.body));
    } finally { await h.close(); }
});

test('같은 계정의 같은 aei 대기 요청은 409 ALREADY_REQUESTED', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const u = await as_user(h, 'alice');
        assert.strictEqual((await ask(h, u, 'Cae1')).status, 201);
        const r = await ask(h, u, 'Cae1');
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'ALREADY_REQUESTED');
    } finally { await h.close(); }
});

test('상한 20 을 넘으면 409 QUOTA', async () => {
    const h = await boot({ cse: null });
    try {
        for (let i = 0; i < 21; i++) { await seed_ae(h, 'ae' + i, 'Cae' + i); }
        const u = await as_user(h, 'alice');
        for (let i = 0; i < 20; i++) {
            const r = await ask(h, u, 'Cae' + i);
            assert.strictEqual(r.status, 201, 'i=' + i);
        }
        const r = await ask(h, u, 'Cae20');
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'QUOTA');
    } finally { await h.close(); }
});

test('같은 aei 에 두 사람이 요청하고 하나를 승인하면 나머지가 rejected', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const a = await as_user(h, 'alice');
        const b = await as_user(h, 'bob');
        const ra = await ask(h, a, 'Cae1', '내 것');
        const rb = await ask(h, b, 'Cae1', '내 것이다');
        assert.strictEqual(ra.status, 201); assert.strictEqual(rb.status, 201);
        await h.seed('boss', 'password-boss', 'admin');
        const adm = { Cookie: await h.login('boss', 'password-boss') };
        const list = await h.request('GET', '/api/admin/link-requests', undefined, adm);
        assert.strictEqual(list.status, 200);
        assert.strictEqual(list.body.length, 1);
        assert.strictEqual(list.body[0].aei, 'Cae1');
        assert.strictEqual(list.body[0].ae.rn, 'ae1');
        assert.strictEqual(list.body[0].requests.length, 2);
        const ap = await h.request('POST', '/api/admin/link-requests/' + ra.body.rid + '/approve', {}, adm);
        assert.strictEqual(ap.status, 200);
        const mine_b = await h.request('GET', '/api/me/aes', undefined, b);
        assert.strictEqual(mine_b.body.requests[0].status, 'rejected');
        const mine_a = await h.request('GET', '/api/me/aes', undefined, a);
        assert.strictEqual(mine_a.body.aes.length, 1);
        assert.strictEqual(mine_a.body.aes[0].aei, 'Cae1');
        assert.strictEqual(mine_a.body.aes[0].exists, true);
        assert.strictEqual(mine_a.body.aes[0].rn, 'ae1');
        const again = await h.request('POST', '/api/admin/link-requests/' + ra.body.rid + '/approve', {}, adm);
        assert.strictEqual(again.status, 409);
        assert.strictEqual(again.body.error, 'NOT_PENDING');
    } finally { await h.close(); }
});

test('이미 연결된 aei 의 요청을 승인하면 409 이고 요청은 그대로다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const a = await as_user(h, 'alice');
        const ra = await ask(h, a, 'Cae1');
        const bob = await h.seed('bob', 'password-bob', 'user');
        // 요청 뒤에 관리자가 다른 사람에게 직접 연결했다
        await exec(h, "insert into console_ae_link (aei, aid, via, linked_at) values ('Cae1', " + bob + ", 'admin', '20260101T000000')");
        await h.seed('boss', 'password-boss', 'admin');
        const adm = { Cookie: await h.login('boss', 'password-boss') };
        const ap = await h.request('POST', '/api/admin/link-requests/' + ra.body.rid + '/approve', {}, adm);
        assert.strictEqual(ap.status, 409);
        assert.strictEqual(ap.body.error, 'ALREADY_LINKED');
        const mine = await h.request('GET', '/api/me/aes', undefined, a);
        assert.strictEqual(mine.body.requests[0].status, 'pending');
        assert.strictEqual(mine.body.aes.length, 0);
    } finally { await h.close(); }
});

test('사용자는 연결 요청 목록(관리자 라우트)을 못 본다', async () => {
    const h = await boot({ cse: null });
    try {
        const u = await as_user(h, 'alice');
        const r = await h.request('GET', '/api/admin/link-requests', undefined, u);
        assert.strictEqual(r.status, 403);
        const p = await h.request('POST', '/api/admin/link-requests/1/approve', {}, u);
        assert.strictEqual(p.status, 403);
    } finally { await h.close(); }
});

test('다른 요청자의 메모는 /api/me 응답에 없다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const a = await as_user(h, 'alice');
        const b = await as_user(h, 'bob');
        await ask(h, a, 'Cae1', '앨리스의 비밀 메모');
        await ask(h, b, 'Cae1', '밥의 메모');
        const mine = await h.request('GET', '/api/me/aes', undefined, b);
        const text = JSON.stringify(mine.body);
        assert.ok(text.indexOf('앨리스') < 0);
        assert.strictEqual(mine.body.requests.length, 1);
        assert.strictEqual(mine.body.quota, 20);
        assert.strictEqual(mine.body.used, 1);
    } finally { await h.close(); }
});

test('반려하면 rejected 가 되고 같은 aei 를 다시 요청할 수 있다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        const a = await as_user(h, 'alice');
        const ra = await ask(h, a, 'Cae1');
        await h.seed('boss', 'password-boss', 'admin');
        const adm = { Cookie: await h.login('boss', 'password-boss') };
        const rj = await h.request('POST', '/api/admin/link-requests/' + ra.body.rid + '/reject', {}, adm);
        assert.strictEqual(rj.status, 200);
        assert.strictEqual((await ask(h, a, 'Cae1')).status, 201);
    } finally { await h.close(); }
});

// ── 보강 ──────────────────────────────────────────────────────────────────
const links = require(path.join(ROOT, 'mobius', 'manage', 'links.js'));
const CTX = { superUser: 'Sponde', cseOrigin: 'AdminOrigin' };

function call(fn) {
    return new Promise((resolve) => fn((err, res) => resolve({ err: err, res: res })));
}

test('aei 가 constructor 인 연결 요청도 관리자 목록이 200 으로 묶어 낸다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ctor', 'constructor');
        const a = await as_user(h, 'alice');
        assert.strictEqual((await ask(h, a, 'constructor', '프로토타입 이름')).status, 201);
        await h.seed('boss', 'password-boss', 'admin');
        const adm = { Cookie: await h.login('boss', 'password-boss') };
        const list = await h.request('GET', '/api/admin/link-requests', undefined, adm);
        assert.strictEqual(list.status, 200);
        assert.strictEqual(list.body.length, 1);
        assert.strictEqual(list.body[0].aei, 'constructor');
        assert.strictEqual(list.body[0].ae.rn, 'ctor');
        assert.strictEqual(list.body[0].requests.length, 1);
    } finally { await h.close(); }
});

test('연결된 aei 가 toString 이어도 /api/me/aes 는 그 AE 행을 낸다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ts', 'toString');
        const a = await as_user(h, 'alice');
        const ra = await ask(h, a, 'toString');
        await h.seed('boss', 'password-boss', 'admin');
        const adm = { Cookie: await h.login('boss', 'password-boss') };
        assert.strictEqual((await h.request('POST', '/api/admin/link-requests/' + ra.body.rid + '/approve', {}, adm)).status, 200);
        const mine = await h.request('GET', '/api/me/aes', undefined, a);
        assert.strictEqual(mine.body.aes.length, 1);
        assert.strictEqual(mine.body.aes[0].exists, true);
        assert.strictEqual(mine.body.aes[0].rn, 'ts');
    } finally { await h.close(); }
});

test('owner_check — 연결한 AE 아래 리소스는 그 AE 를 낸다', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/Mobius/ae1', '/Mobius/ae1/c', 3, '20260101T000000', 0, 'c', '20260101T000000', '20990101T000000', 'c1')");
        const aid = await h.seed('alice', 'password-alice', 'user');
        await exec(h, "insert into console_ae_link (aei, aid, via, linked_at) values ('Cae1', " + aid + ", 'admin', '20260101T000000')");
        const r = await call((cb) => links.owner_check(h.conn, { aid: aid }, '/Mobius/ae1/c', CTX, cb));
        assert.ifError(r.err);
        assert.strictEqual(r.res.aei, 'Cae1');
    } finally { await h.close(); }
});

test('owner_check — 남의 AE 아래 리소스는 404 NOT_FOUND', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'ae1', 'Cae1');
        await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/Mobius/ae1', '/Mobius/ae1/c', 3, '20260101T000000', 0, 'c', '20260101T000000', '20990101T000000', 'c1')");
        const alice = await h.seed('alice', 'password-alice', 'user');
        const bob = await h.seed('bob', 'password-bob', 'user');
        await exec(h, "insert into console_ae_link (aei, aid, via, linked_at) values ('Cae1', " + bob + ", 'admin', '20260101T000000')");
        const r = await call((cb) => links.owner_check(h.conn, { aid: alice }, '/Mobius/ae1/c', CTX, cb));
        assert.strictEqual(r.err.status, 404);
        assert.strictEqual(r.err.code, 'NOT_FOUND');
    } finally { await h.close(); }
});

test('owner_check — 주인 AE 의 aei 가 adminOrigin 이면 연결돼 있어도 404', async () => {
    const h = await boot({ cse: null });
    try {
        await seed_ae(h, 'adm', 'AdminOrigin');
        const aid = await h.seed('alice', 'password-alice', 'user');
        await exec(h, "insert into console_ae_link (aei, aid, via, linked_at) values ('AdminOrigin', " + aid + ", 'admin', '20260101T000000')");
        const r = await call((cb) => links.owner_check(h.conn, { aid: aid }, '/Mobius/adm', CTX, cb));
        assert.strictEqual(r.err.status, 404);
        assert.strictEqual(r.err.code, 'NOT_FOUND');
    } finally { await h.close(); }
});

test('set_owner · link_created 는 superUser aei 를 400 RESERVED_AEI 로 막고, 해제(null)는 허용한다', async () => {
    const h = await boot({ cse: null });
    try {
        const aid = await h.seed('alice', 'password-alice', 'user');
        const a = await call((cb) => links.set_owner(h.conn, 'Sponde', aid, CTX, cb));
        assert.strictEqual(a.err.status, 400);
        assert.strictEqual(a.err.code, 'RESERVED_AEI');
        const b = await call((cb) => links.set_owner(h.conn, 'AdminOrigin', aid, CTX, cb));
        assert.strictEqual(b.err.code, 'RESERVED_AEI');
        const c = await call((cb) => links.link_created(h.conn, aid, 'Sponde', CTX, cb));
        assert.strictEqual(c.err.code, 'RESERVED_AEI');
        const d = await call((cb) => links.set_owner(h.conn, 'Sponde', null, CTX, cb));
        assert.ifError(d.err);
    } finally { await h.close(); }
});
