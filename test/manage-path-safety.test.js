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
            admin_text(rr.body.message);
        }
        assert.strictEqual(h.cse.calls.length, 3);
        await alive(h, w.u);
    } finally { await h.close(); }
});

// 관리자에게 보이는 BAD_PATH 문구 — 관리자에게 "관리자에게 요청하라" 고 하지 않는다
function admin_text(msg) {
    assert.ok(typeof msg === 'string' && msg.length > 0, '문구가 없다');
    assert.ok(!/관리자에게/.test(msg), msg);
}

// 이름이 한글인 AE · ACP — 하나는 sri 로 보낼 수 있고(aei/sri 가 ASCII), 하나는 sri 가 가상 리소스 낱말이라 못 보낸다
async function seed_named(h, w) {
    const aeKo = await seed_ae(h, '기기', 'Cko');
    const aeNo = await seed_ae(h, '기기2', 'la');
    const acp = (rn, sri) => base(w.ae1, rn, 1, { sri: sri, pv: { acr: [{ acor: ['Cae1'], acop: 63 }] }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } });
    const acpKo = acp('권한', 'acpKo1');
    const acpNo = acp('권한2', 'acp/no');
    await p((cb) => h.db_sql.insert_acp(h.conn, acpKo, cb));
    await p((cb) => h.db_sql.insert_acp(h.conn, acpNo, cb));
    return { aeKo, aeNo, acpKo: acpKo.ri, acpNo: acpNo.ri };
}

test('관리자 ACP 저장 · 만들기 · 붙이기 — 한글 이름은 sri 로 가고, 못 보내면 400 BAD_PATH(관리자 문구)이고 프로세스가 산다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        const n = await seed_named(h, w);
        const pv = { acr: [{ acor: ['Cae1'], acop: 63 }] };
        let r = await h.request('POST', '/api/acp/save', { ri: n.acpKo, pv: pv }, w.A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].path, '/acpKo1');
        await alive(h, w.u);
        h.cse.set({ status: 201, rsc: '2001', body: {} });
        r = await h.request('POST', '/api/acp/create', { parentRi: n.aeKo, rn: 'acpN', pv: pv, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } }, w.A);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[1].path, '/Cko');
        await alive(h, w.u);
        h.cse.set({ status: 200, rsc: '2004', body: {} });
        r = await h.request('POST', '/api/acp/attach', { targetRi: n.aeKo, acpi: [w.acp1], confirm: true }, w.A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[2].path, '/Cko');
        await alive(h, w.u);

        for (const [u, b] of [['/api/acp/save', { ri: n.acpNo, pv: pv }],
            ['/api/acp/create', { parentRi: n.aeNo, rn: 'acpM', pv: pv, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } }],
            ['/api/acp/attach', { targetRi: n.aeNo, acpi: [w.acp1], confirm: true }]]) {
            const rr = await h.request('POST', u, b, w.A);
            assert.strictEqual(rr.status, 400, u + ' ' + JSON.stringify(rr.body));
            assert.strictEqual(rr.body.error, 'BAD_PATH', u);
            admin_text(rr.body.message);
        }
        assert.strictEqual(h.cse.calls.length, 3);
        await alive(h, w.u);
    } finally { await h.close(); }
});

async function wait_job(h, id, headers) {
    let job;
    for (let i = 0; i < 300; i++) {
        job = (await h.request('GET', '/api/jobs/' + id, undefined, headers)).body;
        if (job.state !== 'running') { return job; }
        await new Promise((res) => setTimeout(res, 10));
    }
    throw new Error('작업이 끝나지 않는다: ' + JSON.stringify(job));
}

test('일괄 구독 삭제 · et 연장 — 한글 이름은 sri 로 가고, 못 보내는 것만 실패(관리자 문구)로 남고 프로세스가 산다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        const SUB = { nu: ['http://127.0.0.1:1/x'], enc: { net: [1] }, nct: 1, exc: '', gpi: '', ln: false, nec: '', nfu: '', nsp: '', pn: '', psn: '', rl: '', su: '', bn: '' };
        const subKo = base(w.ae1, '구독', 23, Object.assign({ sri: 'subKo1' }, SUB));
        const subNo = base(w.ae1, '구독2', 23, Object.assign({ sri: '23-no/sri' }, SUB));
        await p((cb) => h.db_sql.insert_sub(h.conn, subKo, cb));
        await p((cb) => h.db_sql.insert_sub(h.conn, subNo, cb));

        let r = await h.request('POST', '/api/jobs/sub-delete', { ris: [subKo.ri, subNo.ri] }, w.A);
        assert.strictEqual(r.status, 202, JSON.stringify(r.body));
        let job = await wait_job(h, r.body.id, w.A);
        assert.strictEqual(job.ok, 1, JSON.stringify(job));
        assert.strictEqual(job.failed, 1, JSON.stringify(job));
        assert.strictEqual(job.failures[0].ri, subNo.ri);
        admin_text(job.failures[0].reason);
        assert.deepStrictEqual(h.cse.calls.map((c) => c.method + ' ' + c.path), ['DELETE /subKo1']);
        await alive(h, w.u);

        h.cse.set({ status: 200, rsc: '2004', body: {} });
        r = await h.request('POST', '/api/jobs/expired-extend', { ris: [w.rows.ko, w.rows.nosri], et: '20991231T000000' }, w.A);
        assert.strictEqual(r.status, 202, JSON.stringify(r.body));
        job = await wait_job(h, r.body.id, w.A);
        assert.strictEqual(job.ok, 1, JSON.stringify(job));
        assert.strictEqual(job.failed, 1, JSON.stringify(job));
        assert.strictEqual(job.failures[0].ri, w.rows.nosri);
        admin_text(job.failures[0].reason);
        assert.deepStrictEqual(h.cse.calls.slice(1).map((c) => c.method + ' ' + c.path), ['PUT /sKo1']);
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
    const { address, set_sri_unique } = require('../mobius/manage/cse.js');
    global.usecsebase = 'Mobius';
    set_sri_unique(true);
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
    // 7579 의 get_target_url 은 마지막 조각 la · latest · ol · oldest 와 'fopt' 조각을 가상 리소스로 읽는다 —
    // sri 가 그 낱말이면 '/<sri>' 는 그 리소스에 닿지 않는다(앞이 빈 대상이라 404, PUT · POST 는 405)
    for (const w of ['la', 'latest', 'ol', 'oldest', 'fopt']) {
        assert.strictEqual(address('/Mobius/ae1/' + KO, w), null, w);
    }
    // 낱말을 포함할 뿐이면 쓴다
    assert.strictEqual(address('/Mobius/ae1/' + KO, 'Cla'), '/Cla');
    assert.strictEqual(address('/Mobius/ae1/' + KO, 'foptg'), '/foptg');
});
