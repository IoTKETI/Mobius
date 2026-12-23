'use strict';
// 관리자 API — 사용자 관리 · AE 관리 · 콘솔 기록. 실제 SQLite 와 엄격한 가짜 CSE.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e instanceof Error ? e : new Error(JSON.stringify(r))) : res(r))));

function exec(h, sql) {
    return new Promise((resolve, reject) => {
        h.db.execRaw(sql, h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r)));
    });
}

// 라우트가 없어 응답이 안 오면 멈추지 않고 실패하게 한다
function rq(h, method, p_, body, headers) {
    return Promise.race([
        h.request(method, p_, body, headers),
        new Promise((_, rej) => setTimeout(() => rej(new Error('응답 없음 ' + method + ' ' + p_)), 5000))
    ]);
}

function base(pi, rn, ty, extra) {
    return Object.assign({
        pi: pi, ri: pi + '/' + rn, ty: ty, ct: T0, st: 0, rn: rn, lt: T0, et: '20990101T000000',
        acpi: [], lbl: [], at: [], aa: [], sri: ty + '-' + pi + '/' + rn, spi: pi, cr: 'Cowner', or: ''
    }, extra || {});
}
async function seed_ae(h, rn, aei, extra) {
    const o = base('/Mobius', rn, 2, Object.assign({ sri: aei, cr: aei, apn: '', api: 'Napp', aei: aei, poa: [], nl: '', rr: 'true', csz: [], srv: [] }, extra || {}));
    await p((cb) => h.db_sql.insert_ae(h.conn, o, cb));
    return o.ri;
}
async function seed_cnt(h, pi, rn) {
    const o = base(pi, rn, 3, { mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' });
    await p((cb) => h.db_sql.insert_cnt(h.conn, o, cb));
    return o.ri;
}
async function seed_acp(h, pi, rn) {
    const o = base(pi, rn, 1, { pv: { acr: [{ acor: ['Cae1'], acop: 63 }] }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } });
    await p((cb) => h.db_sql.insert_acp(h.conn, o, cb));
    return o.ri;
}
async function link(h, aid, aei) {
    await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: aei, aid: aid, via: 'admin', linked_at: T0 }, cb));
}
async function log_rows(h) {
    const r = await p((cb) => h.db_sql.select_console_log(h.conn, { limit: 200 }, cb));
    return r.rows;
}

async function world(h) {
    for (const t of ['acp', 'cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
    const a1 = await h.seed('admin1', 'password-admin1', 'admin');
    const a2 = await h.seed('admin2', 'password-admin2', 'admin');
    const alice = await h.seed('alice', 'password-alice', 'user');
    const ae1 = await seed_ae(h, 'ae1', 'Cae1');
    const ae2 = await seed_ae(h, 'ae2', 'Cae2');
    return { a1, a2, alice, ae1, ae2, A1: { Cookie: await h.login('admin1', 'password-admin1') } };
}

test('마지막 활성 관리자는 내리기·정지·삭제가 409 LAST_ADMIN', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        let r = await rq(h, 'POST', '/api/admin/users/' + w.a2 + '/role', { role: 'user' }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        for (const [m, u, b] of [['POST', '/role', { role: 'user' }], ['POST', '/status', { status: 'suspended' }], ['DELETE', '', undefined]]) {
            r = await rq(h, m, '/api/admin/users/' + w.a1 + u, b, w.A1);
            assert.strictEqual(r.status, 409, m + u);
            assert.strictEqual(r.body.error, 'LAST_ADMIN');
        }
        const row = await p((cb) => h.db_sql.select_console_account(h.conn, w.a1, cb));
        assert.strictEqual(row.role, 'admin');
        assert.strictEqual(row.status, 'active');
    } finally { await h.close(); }
});

test('관리자 둘이 서로를 동시에 내려도 한 건만 통과한다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const A2 = { Cookie: await h.login('admin2', 'password-admin2') };
        const rs = await Promise.all([
            rq(h, 'POST', '/api/admin/users/' + w.a2 + '/role', { role: 'user' }, w.A1),
            rq(h, 'POST', '/api/admin/users/' + w.a1 + '/role', { role: 'user' }, A2)
        ]);
        // 이긴 쪽이 진 쪽의 세션을 끊으므로, 진 쪽 요청이 관문에 늦게 닿으면 409 대신 401 NO_SESSION 이다 —
        // 서버는 맞고 도착 순서만 다르다. 어느 쪽이든 200 은 정확히 하나여야 한다.
        const codes = rs.map((r) => r.status);
        assert.strictEqual(codes.filter((c) => c === 200).length, 1, JSON.stringify(rs.map((r) => r.body)));
        const loser = rs.find((r) => r.status !== 200);
        assert.ok((loser.status === 409 && loser.body.error === 'LAST_ADMIN') || (loser.status === 401 && loser.body.error === 'NO_SESSION'),
            JSON.stringify(loser.body));
        const n = await p((cb) => h.db_sql.count_console_admins(h.conn, {}, cb));
        assert.strictEqual(n, 1);
    } finally { await h.close(); }
});

test('정지하면 그 계정의 세션 요청이 바로 401 이고 연결은 남는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await link(h, w.alice, 'Cae1');
        const U = { Cookie: await h.login('alice', 'password-alice') };
        assert.strictEqual((await rq(h, 'GET', '/api/me/aes', undefined, U)).status, 200);
        const r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/status', { status: 'suspended' }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual((await rq(h, 'GET', '/api/me/aes', undefined, U)).status, 401);
        const lk = await p((cb) => h.db_sql.select_console_link(h.conn, 'Cae1', cb));
        assert.ok(lk);
        assert.ok((await log_rows(h)).some((x) => x.action === 'status_set' && x.target === 'alice → suspended'));
    } finally { await h.close(); }
});

test('세션이 남아 있어도 정지된 계정이면 /api/me 는 401 이다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const U = { Cookie: await h.login('alice', 'password-alice') };
        await p((cb) => h.db_sql.update_console_account(h.conn, w.alice, { status: 'suspended' }, cb));
        const r = await rq(h, 'GET', '/api/me/aes', undefined, U);
        assert.strictEqual(r.status, 401);
        assert.strictEqual(r.body.error, 'NO_SESSION');
        assert.strictEqual((await rq(h, 'GET', '/api/me/aes', undefined, U)).status, 401);   // 세션이 끊겼다
    } finally { await h.close(); }
});

test('비밀번호 재설정 뒤 그 계정은 must_change 로 로그인된다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const U = { Cookie: await h.login('alice', 'password-alice') };
        let r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/password', { password: 'short' }, w.A1);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'BAD_PASSWORD');
        r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/password', { password: 'brand-new-pw' }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual((await rq(h, 'GET', '/api/me/aes', undefined, U)).status, 401);
        r = await rq(h, 'POST', '/api/login', { login: 'alice', password: 'brand-new-pw' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.mustChange, true);
        const rows = await log_rows(h);
        const rec = rows.find((x) => x.action === 'password_reset');
        assert.ok(rec);
        assert.ok(JSON.stringify(rows).indexOf('brand-new-pw') < 0);
    } finally { await h.close(); }
});

test('비밀번호 재설정은 정지를 풀지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await p((cb) => h.db_sql.update_console_account(h.conn, w.alice, { status: 'suspended' }, cb));
        const r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/password', { password: 'brand-new-pw' }, w.A1);
        assert.strictEqual(r.status, 200);
        const row = await p((cb) => h.db_sql.select_console_account(h.conn, w.alice, cb));
        assert.strictEqual(row.status, 'suspended');
        assert.strictEqual(row.must_change, 1);
    } finally { await h.close(); }
});

test('계정 목록과 AE 상한', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await link(h, w.alice, 'Cae1');
        let r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/quota', { quota: -1 }, w.A1);
        assert.strictEqual(r.status, 400);
        r = await rq(h, 'POST', '/api/admin/users/' + w.alice + '/quota', { quota: 3 }, w.A1);
        assert.strictEqual(r.status, 200);
        r = await rq(h, 'GET', '/api/admin/users', undefined, w.A1);
        assert.strictEqual(r.status, 200);
        const a = r.body.users.find((u) => u.login === 'alice');
        assert.strictEqual(a.aeQuota, 3);
        assert.strictEqual(a.aeCount, 1);
        assert.strictEqual(a.mustChange, false);
        assert.strictEqual(a.pw_hash, undefined);
        assert.strictEqual(JSON.stringify(r.body).indexOf('scrypt'), -1);
        r = await rq(h, 'POST', '/api/admin/users/99999/quota', { quota: 3 }, w.A1);
        assert.strictEqual(r.status, 404);
    } finally { await h.close(); }
});

test('계정 삭제 — 연결이 풀리고 대기 요청이 사라지며 기록의 login 은 남는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await link(h, w.alice, 'Cae1');
        const U = { Cookie: await h.login('alice', 'password-alice') };
        let r = await rq(h, 'POST', '/api/me/link-requests', { aei: 'Cae2', memo: 'x' }, U);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        r = await rq(h, 'DELETE', '/api/admin/users/' + w.alice, undefined, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(await p((cb) => h.db_sql.select_console_account(h.conn, w.alice, cb)), null);
        assert.strictEqual(await p((cb) => h.db_sql.select_console_link(h.conn, 'Cae1', cb)), null);
        const reqs = await p((cb) => h.db_sql.select_console_link_requests(h.conn, {}, cb));
        assert.strictEqual(reqs.length, 0);
        assert.strictEqual((await rq(h, 'GET', '/api/me/aes', undefined, U)).status, 401);
        const rows = await log_rows(h);
        assert.ok(rows.some((x) => x.login === 'alice' && x.action === 'link_request'));
        assert.ok(rows.some((x) => x.action === 'account_delete' && x.target === 'alice' && x.login === 'admin1'));
    } finally { await h.close(); }
});

test('관리자 AE 만들기도 aei 또는 S 를 Origin 으로 보낸다', async () => {
    const h = await boot({ cse: { status: 201, rsc: '2001', body: { 'm2m:ae': { aei: 'Cgen' } } } });
    try {
        const w = await world(h);
        h.ctx.cseOrigin = 'Adminx';
        h.ctx.cse.origin = 'Adminx';
        h.cse.set({ status: 201, rsc: '2001', body: { 'm2m:ae': { aei: 'Cnew' } } });
        let r = await rq(h, 'POST', '/api/admin/aes', { aei: 'Cnew', rn: 'n1', api: 'Nx', rr: true, owner: w.alice }, w.A1);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cnew');
        const lk = await p((cb) => h.db_sql.select_console_link(h.conn, 'Cnew', cb));
        assert.strictEqual(Number(lk.aid), Number(w.alice));
        assert.strictEqual(lk.via, 'admin');
        h.cse.set({ status: 201, rsc: '2001', body: { 'm2m:ae': { aei: 'Cgen' } } });
        r = await rq(h, 'POST', '/api/admin/aes', { rn: 'n2', api: 'Nx', rr: false }, w.A1);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[1].headers['x-m2m-origin'], 'S');
        assert.strictEqual(await p((cb) => h.db_sql.select_console_link(h.conn, 'Cgen', cb)), null);
        // 막는 aei · 모양 · 다른 계정 연결
        for (const v of ['Sponde', '/Sponde', 'Adminx', ' Adminx']) {
            r = await rq(h, 'POST', '/api/admin/aes', { aei: v, rn: 'n3', api: 'Nx', rr: true }, w.A1);
            assert.strictEqual(r.status, 400, v);
        }
        r = await rq(h, 'POST', '/api/admin/aes', { aei: '/x', rn: 'n3', api: 'Nx', rr: true }, w.A1);
        assert.strictEqual(r.body.error, 'BAD_AEI');
        await link(h, w.alice, 'Cowned');
        r = await rq(h, 'POST', '/api/admin/aes', { aei: 'Cowned', rn: 'n4', api: 'Nx', rr: true }, w.A1);
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'LINKED_ELSEWHERE');
        assert.strictEqual(h.cse.calls.length, 2);
        for (const c of h.cse.calls) { assert.ok(['Cnew', 'S'].indexOf(c.headers['x-m2m-origin']) >= 0); }
        const rows = await log_rows(h);
        assert.ok(rows.some((x) => x.action === 'resource_create' && x.login === 'admin1'));
        assert.strictEqual(JSON.stringify(rows).indexOf('Adminx'), -1);
        assert.strictEqual(JSON.stringify(rows).indexOf('Sponde'), -1);
    } finally { await h.close(); }
});

test('소유자 지정·해제', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        let r = await rq(h, 'POST', '/api/admin/aes/owner', { aei: 'Cae1', aid: w.alice }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(Number((await p((cb) => h.db_sql.select_console_link(h.conn, 'Cae1', cb))).aid), Number(w.alice));
        r = await rq(h, 'POST', '/api/admin/aes/owner', { aei: 'Cae1', aid: null }, w.A1);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(await p((cb) => h.db_sql.select_console_link(h.conn, 'Cae1', cb)), null);
        r = await rq(h, 'POST', '/api/admin/aes/owner', { aei: 'Cnone', aid: w.alice }, w.A1);
        assert.strictEqual(r.status, 404);
        r = await rq(h, 'POST', '/api/admin/aes/owner', { aei: 'Sponde', aid: w.alice }, w.A1);
        assert.strictEqual(r.status, 404);
        const rows = await log_rows(h);
        assert.strictEqual(rows.filter((x) => x.action === 'owner_set').length >= 2, true);
        assert.strictEqual(JSON.stringify(rows).indexOf('Sponde'), -1);
    } finally { await h.close(); }
});

test('관리자 정리 쓰기는 adminOrigin 을 Origin 으로 보낸다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        h.ctx.cseOrigin = 'Adminx';
        h.ctx.cse.origin = 'Adminx';
        const c1 = await seed_cnt(h, w.ae1, 'c1');
        const acp1 = await seed_acp(h, w.ae1, 'acp1');
        let r = await rq(h, 'POST', '/api/admin/resources/expiry', { ri: c1, et: '20991231T000000' }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await rq(h, 'PUT', '/api/admin/acpi', { ri: w.ae1, acpi: [acp1] }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await rq(h, 'PUT', '/api/admin/acpi', { ri: w.ae1, acpi: [] }, w.A1);
        assert.strictEqual(r.status, 200);
        r = await rq(h, 'DELETE', '/api/admin/resources?ri=' + encodeURIComponent(c1), undefined, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(h.cse.calls.map((c) => c.method), ['PUT', 'PUT', 'PUT', 'DELETE']);
        for (const c of h.cse.calls) { assert.strictEqual(c.headers['x-m2m-origin'], 'Adminx'); }
        assert.deepStrictEqual(h.cse.calls[0].body['m2m:cnt'], { et: '20991231T000000' });
        // AE 아래가 아니면(CSEBase · 없는 것) 보내지 않는다
        const n = h.cse.calls.length;
        for (const ri of ['/Mobius', '/Mobius/nope']) {
            r = await rq(h, 'DELETE', '/api/admin/resources?ri=' + encodeURIComponent(ri), undefined, w.A1);
            assert.strictEqual(r.status, 404, ri);
        }
        r = await rq(h, 'POST', '/api/admin/resources/expiry', { ri: '/Mobius', et: '20991231T000000' }, w.A1);
        assert.strictEqual(r.status, 404);
        assert.strictEqual(h.cse.calls.length, n);
        const acts = (await log_rows(h)).map((x) => x.action);
        for (const a of ['expiry_extend', 'acpi_set', 'resource_delete']) { assert.ok(acts.indexOf(a) >= 0, a); }
    } finally { await h.close(); }
});

test('AE 목록 — 연결 여부·만료로 거르고 소유자 아이디로 찾는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await seed_ae(h, 'sensor1', 'Csen1', { lbl: ['warehouse', 'temp'], ct: '20260301T000000', lt: '20260305T000000' });
        await seed_ae(h, 'old1', 'Cold1', { et: '20200101T000000', ct: '20260201T000000', lt: '20260202T000000' });
        await link(h, w.alice, 'Csen1');
        let r = await rq(h, 'GET', '/api/admin/aes', undefined, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Csen1', 'Cold1', 'Cae1', 'Cae2']);   // ct 내림차순
        assert.strictEqual(r.body.aes[0].owner, 'alice');
        assert.strictEqual(r.body.aes[1].owner, null);
        r = await rq(h, 'GET', '/api/admin/aes?linked=yes', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Csen1']);
        r = await rq(h, 'GET', '/api/admin/aes?linked=no&expired=yes', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Cold1']);
        r = await rq(h, 'GET', '/api/admin/aes?q=ali', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Csen1']);
        r = await rq(h, 'GET', '/api/admin/aes?q=wareh', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Csen1']);
        r = await rq(h, 'GET', '/api/admin/aes?q=old', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei), ['Cold1']);
        r = await rq(h, 'GET', '/api/admin/aes?q=Cae', undefined, w.A1);
        assert.deepStrictEqual(r.body.aes.map((a) => a.aei).sort(), ['Cae1', 'Cae2']);
        r = await rq(h, 'GET', '/api/admin/aes?sort=lt', undefined, w.A1);
        assert.strictEqual(r.body.aes[0].aei, 'Csen1');
        assert.strictEqual(r.body.aes[1].aei, 'Cold1');
        // 쪽 넘기기 — 50 개를 넘는 목록
        for (let i = 0; i < 55; i++) { await seed_ae(h, 'bulk' + i, 'Cb' + i, { ct: '2025' + String(1000 + i) + 'T000000' }); }
        r = await rq(h, 'GET', '/api/admin/aes?q=Cb', undefined, w.A1);
        assert.strictEqual(r.body.aes.length, 50);
        assert.strictEqual(r.body.more, true);
        const r2 = await rq(h, 'GET', '/api/admin/aes?q=Cb&cursor=' + encodeURIComponent(r.body.next), undefined, w.A1);
        assert.strictEqual(r2.body.aes.length, 5);
        assert.strictEqual(r2.body.more, false);
        assert.strictEqual(new Set(r.body.aes.concat(r2.body.aes).map((a) => a.aei)).size, 55);
        r = await rq(h, 'GET', '/api/admin/aes?cursor=%%', undefined, w.A1);
        assert.strictEqual(r.status, 400);
        // 이름이 프로토타입 키여도 죽지 않는다
        await seed_ae(h, 'proto', '__proto__');
        r = await rq(h, 'GET', '/api/admin/aes?q=__proto__', undefined, w.A1);
        assert.strictEqual(r.status, 200);
    } finally { await h.close(); }
});

test('콘솔 기록 — 최신부터, before 로 다음 쪽', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        for (const q of [1, 2, 3, 4, 5]) {
            await rq(h, 'POST', '/api/admin/users/' + w.alice + '/quota', { quota: q }, w.A1);
        }
        let r = await rq(h, 'GET', '/api/admin/log?limit=2', undefined, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body.entries.length, 2);
        assert.strictEqual(r.body.more, true);
        assert.ok(r.body.entries[0].lid > r.body.entries[1].lid);
        assert.strictEqual(r.body.entries[0].action, 'quota_set');
        const r2 = await rq(h, 'GET', '/api/admin/log?limit=2&before=' + r.body.next, undefined, w.A1);
        assert.strictEqual(r2.body.entries.length, 2);
        assert.ok(r2.body.entries[0].lid < r.body.entries[1].lid);
        // 관리자만
        const U = { Cookie: await h.login('alice', 'password-alice') };
        assert.strictEqual((await rq(h, 'GET', '/api/admin/log', undefined, U)).status, 403);
        assert.strictEqual((await rq(h, 'GET', '/api/admin/users', undefined, U)).status, 403);
    } finally { await h.close(); }
});

test('지금 관리자 쓰기에도 기록이 남고 작업은 시작한 계정을 안다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2000', body: {} } });
    try {
        const w = await world(h);
        const acp1 = await seed_acp(h, w.ae1, 'acp1');
        let r = await rq(h, 'POST', '/api/acp/save', { ri: acp1, pv: { acr: [{ acor: ['Cae1'], acop: 63 }] } }, w.A1);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await rq(h, 'POST', '/api/jobs/expired-delete', { ris: ['/Mobius/ae1/nothing'] }, w.A1);
        assert.strictEqual(r.status, 202, JSON.stringify(r.body));
        assert.strictEqual(r.body.by, 'admin1');
        const acts = (await log_rows(h)).map((x) => x.action);
        assert.ok(acts.indexOf('acp_save') >= 0);
        assert.ok(acts.indexOf('job_start') >= 0);
    } finally { await h.close(); }
});

// ── 관리자 세션 끊기 (I2) ──────────────────────────────────────────────────────
// 게이트는 메모리 세션의 role 만 본다(DB 를 읽지 않는다). 그 세션을 지우는 것은 routes_admin.js 의 drop_account 넷 — 강등 · 정지 ·
// 비밀번호 재설정 · 삭제 — 이고, 그 줄 하나가 빠지면 내려간 관리자가 8시간 동안 관리자 권한을 쓴다. 사용자 라우트(/api/me/*)는
// load_active_account 가 계정을 다시 읽어 그 줄 없이도 통과하므로, 반드시 /api/admin/* 로 본다.
async function second_admin_cookie_is_cut(act) {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const A2 = { Cookie: await h.login('admin2', 'password-admin2') };
        let r = await rq(h, 'GET', '/api/admin/users', undefined, A2);
        assert.strictEqual(r.status, 200, '끊기 전에는 관리자 목록이 열려야 한다');
        r = await act(h, w);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await rq(h, 'GET', '/api/admin/users', undefined, A2);
        assert.strictEqual(r.status, 401, '끊긴 쿠키가 /api/admin 을 계속 연다: ' + JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'NO_SESSION');
    } finally { await h.close(); }
}

test('관리자 강등 — 그 쿠키는 /api/admin 에서 401', () => second_admin_cookie_is_cut(
    (h, w) => rq(h, 'POST', '/api/admin/users/' + w.a2 + '/role', { role: 'user' }, w.A1)));

test('관리자 정지 — 그 쿠키는 /api/admin 에서 401', () => second_admin_cookie_is_cut(
    (h, w) => rq(h, 'POST', '/api/admin/users/' + w.a2 + '/status', { status: 'suspended' }, w.A1)));

test('관리자 비밀번호 재설정 — 그 쿠키는 /api/admin 에서 401', () => second_admin_cookie_is_cut(
    (h, w) => rq(h, 'POST', '/api/admin/users/' + w.a2 + '/password', { password: 'another-password-9' }, w.A1)));

test('관리자 삭제 — 그 쿠키는 /api/admin 에서 401', () => second_admin_cookie_is_cut(
    (h, w) => rq(h, 'DELETE', '/api/admin/users/' + w.a2, undefined, w.A1)));
