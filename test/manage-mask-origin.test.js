'use strict';
// R12 — 사용자 출력(/api/me/*)에 수퍼유저·adminOrigin 값이 나가지 않는다. 두 값을 서로 다르게 두어(Sup3r · Adm1n)
// 하나만 가려도 통과하는 시험을 막는다. 관리자 출력은 원본 그대로다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';
const SU = 'Sup3r';
const ADM = 'Adm1n';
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
async function seed_cnt(h, pi, rn, cr) {
    const o = base(pi, rn, 3, { cr: cr, mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' });
    await p((cb) => h.db_sql.insert_cnt(h.conn, o, cb));
    return o.ri;
}
async function seed_acp(h, pi, rn, acor) {
    const o = base(pi, rn, 1, { pv: { acr: [{ acor: acor, acop: 63 }] }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } });
    await p((cb) => h.db_sql.insert_acp(h.conn, o, cb));
    return o.ri;
}
async function world(h) {
    for (const t of ['acp', 'cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
    const admin = await h.seed('admin1', 'password-admin1', 'admin');
    const alice = await h.seed('alice', 'password-alice', 'user');
    const ae1 = await seed_ae(h, 'ae1', 'Cae1');
    await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: 'Cae1', aid: alice, via: 'admin', linked_at: T0 }, cb));
    return { ae1, u: { Cookie: await h.login('alice', 'password-alice') }, A: { Cookie: await h.login('admin1', 'password-admin1') } };
}
const q = encodeURIComponent;

test('mask_origin — blocked_aei 와 같은 폭(trim · 값 · /값)이고 두 값 모두 가린다', async () => {
    const h = await boot({ cse: null, superUser: SU, adminOrigin: ADM });
    try {
        const links = require('../mobius/manage/links');
        for (const v of [SU, '/' + SU, ' ' + SU + ' ', ADM, '/' + ADM, '\t' + ADM]) {
            assert.strictEqual(links.mask_origin(v, h.ctx), '(reserved)', JSON.stringify(v));
        }
        assert.strictEqual(links.mask_origin('Cae1', h.ctx), 'Cae1');
        assert.strictEqual(links.mask_origin(undefined, h.ctx), undefined);
    } finally { await h.close(); }
});

test('사용자 /api/me/resource — cr 과 otherCreators 에서 수퍼유저·adminOrigin 이 (reserved) 로, 개수는 합쳐진다', async () => {
    const h = await boot({ cse: null, superUser: SU, adminOrigin: ADM });
    try {
        const w = await world(h);
        const c1 = await seed_cnt(h, w.ae1, 'c1', SU);          // 수퍼유저가 만든 컨테이너
        await seed_cnt(h, w.ae1, 'c2', SU);
        await seed_cnt(h, w.ae1, 'c3', ADM);
        await seed_cnt(h, w.ae1, 'c4', 'Cdev');
        // 컨테이너 본문의 cr
        let r = await h.request('GET', '/api/me/resource?ri=' + q(c1), undefined, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body.body['m2m:cnt'].cr, '(reserved)');
        assert.ok(!JSON.stringify(r.body).includes(SU), '수퍼유저 값이 나간다');
        // AE 의 otherCreators — 가린 것끼리 합친다
        r = await h.request('GET', '/api/me/resource?ri=' + q(w.ae1), undefined, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        const text = JSON.stringify(r.body);
        assert.ok(!text.includes(SU) && !text.includes(ADM), text);
        const by = {};
        r.body.otherCreators.forEach((o) => { by[o.cr] = o.n; });
        assert.deepStrictEqual(by, { '(reserved)': 3, Cdev: 1 });
        // 관리자 출력은 원본이다
        r = await h.request('GET', '/api/admin/resource?ri=' + q(w.ae1), undefined, w.A);
        assert.strictEqual(r.status, 200);
        const crs = r.body.otherCreators.map((o) => o.cr).sort();
        assert.deepStrictEqual(crs, [ADM, 'Cdev', SU].sort());
    } finally { await h.close(); }
});

test('사용자 acpi 409 WILL_BLOCK — blocked[].origin 의 adminOrigin 이 (reserved) 다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} }, superUser: SU, adminOrigin: ADM });
    try {
        const w = await world(h);
        await seed_cnt(h, w.ae1, 'byadmin', ADM);            // adminOrigin 이 만든 것 — 새 ACP 에 없으면 막힌다
        await seed_cnt(h, w.ae1, 'bydev', 'Cdev1');
        const acp1 = await seed_acp(h, w.ae1, 'acp1', ['Cae1']);
        const r = await h.request('PUT', '/api/me/acpi', { ri: w.ae1, acpi: [acp1] }, w.u);
        assert.strictEqual(r.status, 409, JSON.stringify(r.body));
        const text = JSON.stringify(r.body);
        assert.ok(!text.includes(ADM) && !text.includes(SU), text);
        assert.ok(r.body.blocked.some((b) => b.origin === '(reserved)'), text);
        assert.ok(r.body.blocked.some((b) => b.origin === 'Cdev1'), text);
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('RESERVED_AEI 연결 요청의 기록 target 도 가린다', async () => {
    const h = await boot({ cse: null, superUser: SU, adminOrigin: ADM });
    try {
        const w = await world(h);
        const r = await h.request('POST', '/api/me/link-requests', { aei: SU }, w.u);
        assert.strictEqual(r.status, 400, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'RESERVED_AEI');
        await new Promise((res) => setTimeout(res, 50));
        const log = await h.request('GET', '/api/admin/log', undefined, w.A);
        assert.strictEqual(log.status, 200);
        const text = JSON.stringify(log.body);
        assert.ok(!text.includes(SU), text);
        assert.ok(log.body.entries.some((e) => e.action === 'link_request' && e.target === '(reserved)'), text);
    } finally { await h.close(); }
});
