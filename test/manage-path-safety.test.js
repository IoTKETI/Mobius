'use strict';
// C1 — 한글 · '?' · '#' · '%' 가 든 이름의 리소스를 포털이 고치거나 지워도 관리 프로세스가 살아 있다.
// 7579 는 이름을 막지 않는다(포털 화면만 영문으로 막는다). 구조 경로에 ASCII 밖의 글자가 있으면 http.request 가 동기로 던지고
// 그 호출은 DB 콜백 안이라 프로세스가 끝났다. 이제 그 행의 sri 로 보낸 비구조 주소('/<sri>')를 쓰고, 못 쓰면 400 BAD_PATH 다.
// 단정은 둘이다 — 응답이 올바른 결과이거나 오류이고, **다음 요청이 200**(프로세스 생존)이다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e instanceof Error ? e : new Error(JSON.stringify(r))) : res(r))));
function exec(h, sql) {
    return new Promise((resolve, reject) => { h.db.execRaw(sql, h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r))); });
}
function base(pi, rn, ty, extra) {
    return Object.assign({
        pi: pi, ri: pi + '/' + rn, ty: ty, ct: T0, st: 0, rn: rn, lt: T0, et: '20990101T000000',
        acpi: [], lbl: [], at: [], aa: [], sri: ty + '-' + pi + '/' + rn, spi: pi, cr: 'Cowner', or: ''
    }, extra || {});
}
async function seed_ae(h, rn, aei) {
    const o = base('/Mobius', rn, 2, { sri: aei, cr: aei, apn: '', api: 'Napp', aei: aei, poa: [], nl: '', rr: 'true', csz: [], srv: [] });
    await p((cb) => h.db_sql.insert_ae(h.conn, o, cb));
    return o.ri;
}
async function seed_cnt(h, pi, rn, sri) {
    const o = base(pi, rn, 3, { sri: sri, mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' });
    await p((cb) => h.db_sql.insert_cnt(h.conn, o, cb));
    return o.ri;
}
async function seed_acp(h, pi, rn) {
    const o = base(pi, rn, 1, { sri: 'acp-' + rn, pv: { acr: [{ acor: ['Cae1'], acop: 63 }] }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } });
    await p((cb) => h.db_sql.insert_acp(h.conn, o, cb));
    return o.ri;
}

const KO = '온도';
const Q = 'a?b';
const PCT = 'p%41';
const HASH = 'h#x';

async function world(h) {
    for (const t of ['acp', 'cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
    const admin = await h.seed('admin1', 'password-admin1', 'admin');
    const alice = await h.seed('alice', 'password-alice', 'user');
    const ae1 = await seed_ae(h, 'ae1', 'Cae1');
    await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: 'Cae1', aid: alice, via: 'admin', linked_at: T0 }, cb));
    const rows = {
        ko: await seed_cnt(h, ae1, KO, 'sKo1'),
        q: await seed_cnt(h, ae1, Q, 'sQ1'),
        pct: await seed_cnt(h, ae1, PCT, 'sP1'),
        hash: await seed_cnt(h, ae1, HASH, 'sH1'),
        nosri: await seed_cnt(h, ae1, '이름', '3-no/sri')   // sri 에 빗금이 있어 비구조 주소로도 못 보낸다
    };
    const acp1 = await seed_acp(h, ae1, 'acp1');
    return { ae1, rows, acp1, u: { Cookie: await h.login('alice', 'password-alice') }, A: { Cookie: await h.login('admin1', 'password-admin1') }, admin, alice };
}
async function alive(h, headers) {
    const r = await h.request('GET', '/api/me/aes', undefined, headers);
    assert.strictEqual(r.status, 200, '관리 프로세스가 죽었거나 응답하지 않는다: ' + JSON.stringify(r.body));
}

test('사용자 DELETE — 한글 · ? · # · % 이름은 sri 비구조 주소로 가고 다음 요청이 200 이다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        const want = { ko: '/sKo1', q: '/sQ1', pct: '/sP1', hash: '/sH1' };
        for (const k of Object.keys(want)) {
            const r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.rows[k]), undefined, w.u);
            assert.strictEqual(r.status, 200, k + ' ' + JSON.stringify(r.body));
            assert.strictEqual(h.cse.calls[h.cse.calls.length - 1].path, want[k], k);
            assert.strictEqual(h.cse.calls[h.cse.calls.length - 1].headers['x-m2m-origin'], 'Cae1');
            await alive(h, w.u);
        }
    } finally { await h.close(); }
});

test('사용자 DELETE — sri 로도 못 보내면 400 BAD_PATH 이고 7579 로 가지 않는다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        const r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.rows.nosri), undefined, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'BAD_PATH');
        assert.strictEqual(h.cse.calls.length, 0);
        await alive(h, w.u);
    } finally { await h.close(); }
});

test('사용자 PUT · acpi · POST(부모가 한글) — 같은 길을 지나고 프로세스가 산다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        let r = await h.request('PUT', '/api/me/resources', { ri: w.rows.ko, attrs: { lbl: ['z'] } }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].path, '/sKo1');
        await alive(h, w.u);
        r = await h.request('PUT', '/api/me/acpi', { ri: w.rows.q, acpi: [w.acp1], confirm: true }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[1].path, '/sQ1');
        await alive(h, w.u);
        h.cse.set({ status: 201, rsc: '2001', body: {} });
        r = await h.request('POST', '/api/me/resources', { parent: w.rows.ko, ty: 4, attrs: { con: 'x' } }, w.u);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[2].path, '/sKo1');
        await alive(h, w.u);
        // sri 도 없는 행은 거절
        for (const [m, u, b] of [['PUT', '/api/me/resources', { ri: w.rows.nosri, attrs: { lbl: [] } }],
            ['PUT', '/api/me/acpi', { ri: w.rows.nosri, acpi: [], confirm: true }],
            ['POST', '/api/me/resources', { parent: w.rows.nosri, ty: 4, attrs: { con: 'x' } }]]) {
            const rr = await h.request(m, u, b, w.u);
            assert.strictEqual(rr.status, 400, m + ' ' + u + ' ' + JSON.stringify(rr.body));
            assert.strictEqual(rr.body.error, 'BAD_PATH');
        }
        assert.strictEqual(h.cse.calls.length, 3);
        await alive(h, w.u);
    } finally { await h.close(); }
});

test('관리자 정리 · et 연장 · acpi — 같은 길을 지나고 프로세스가 산다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        let r = await h.request('DELETE', '/api/admin/resources?ri=' + encodeURIComponent(w.rows.ko), undefined, w.A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].path, '/sKo1');
        r = await h.request('POST', '/api/admin/resources/expiry', { ri: w.rows.q, et: '20991231T000000' }, w.A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[1].path, '/sQ1');
        r = await h.request('PUT', '/api/admin/acpi', { ri: w.rows.pct, acpi: [] }, w.A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[2].path, '/sP1');
        for (const [m, u, b] of [['DELETE', '/api/admin/resources?ri=' + encodeURIComponent(w.rows.nosri)],
            ['POST', '/api/admin/resources/expiry', { ri: w.rows.nosri, et: '20991231T000000' }],
            ['PUT', '/api/admin/acpi', { ri: w.rows.nosri, acpi: [] }]]) {
            const rr = await h.request(m, u, b, w.A);
            assert.strictEqual(rr.status, 400, m + ' ' + u + ' ' + JSON.stringify(rr.body));
            assert.strictEqual(rr.body.error, 'BAD_PATH');
        }
        assert.strictEqual(h.cse.calls.length, 3);
        await alive(h, w.u);
    } finally { await h.close(); }
});

test('Client.request 는 보낼 수 없는 경로에서 던지지 않고 실패로 끝낸다 — 안전망', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2000', body: {} } });
    try {
        for (const bad of ['/Mobius/ae1/' + KO, '/Mobius/a b', '/Mobius/x#y', 'Mobius/no-slash']) {
            const r = await new Promise((resolve) => h.ctx.cse.request('GET', bad, null, resolve));
            assert.strictEqual(r.ok, false, bad);
            assert.strictEqual(r.status, 0);
            assert.ok(r.error, bad);
        }
        assert.strictEqual(h.cse.calls.length, 0);
        const ok = await new Promise((resolve) => h.ctx.cse.request('GET', '/Mobius/ae1/c1', null, resolve));
        assert.strictEqual(ok.ok, true);
    } finally { await h.close(); }
});

test('주소 정하기 — 구조 경로가 안전하면 그대로, 아니면 sri, 둘 다 안 되면 null', () => {
    const { address } = require('../mobius/manage/cse.js');
    global.usecsebase = 'Mobius';
    assert.strictEqual(address('/Mobius/ae1/c1', 'x'), '/Mobius/ae1/c1');
    assert.strictEqual(address('/Mobius/ae1/' + KO, 'sK'), '/sK');
    assert.strictEqual(address('/Mobius/ae1/a?b', 'sQ'), '/sQ');
    assert.strictEqual(address('/Mobius/ae1/p%41', 'sP'), '/sP');
    assert.strictEqual(address('/Mobius/ae1/' + KO, '3-a/b'), null);
    assert.strictEqual(address('/Mobius/ae1/' + KO, 'a?b'), null);
    assert.strictEqual(address('/Mobius/ae1/' + KO, '-'), null);
    assert.strictEqual(address('/Mobius/ae1/' + KO, 'Mobius'), null);
    assert.strictEqual(address('/Mobius/ae1/' + KO, null), null);
    assert.strictEqual(address('Mobius/x', 'sK'), '/sK');
});
