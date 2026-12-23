'use strict';
// 사용자 쓰기 — /api/me/aes(POST) · /api/me/resources · /api/me/acpi. 실제 SQLite 와 엄격한 가짜 CSE.
// 가짜 CSE 가 받은 헤더를 기록하므로 "7579 로 간 요청의 Origin" 을 직접 본다.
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
    const o = base(pi, rn, 3, { cr: cr || 'Cowner', mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' });
    await p((cb) => h.db_sql.insert_cnt(h.conn, o, cb));
    return o.ri;
}
async function seed_acp(h, pi, rn, acor) {
    const o = base(pi, rn, 1, { pv: { acr: [{ acor: acor, acop: 63 }] }, pvs: { acr: [{ acor: ['Admin'], acop: 63 }] } });
    await p((cb) => h.db_sql.insert_acp(h.conn, o, cb));
    return o.ri;
}
async function link(h, aid, aei) {
    await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: aei, aid: aid, via: 'admin', linked_at: T0 }, cb));
}

async function world(h) {
    for (const t of ['acp', 'cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
    const alice = await h.seed('alice', 'password-alice', 'user');
    const bob = await h.seed('bob', 'password-bob', 'user');
    const ae1 = await seed_ae(h, 'ae1', 'Cae1');
    const ae2 = await seed_ae(h, 'ae2', 'Cae2');
    const c1 = await seed_cnt(h, ae1, 'c1');
    await link(h, alice, 'Cae1');
    return {
        alice, bob, ae1, ae2, c1,
        u: { Cookie: await h.login('alice', 'password-alice') },
        b: { Cookie: await h.login('bob', 'password-bob') }
    };
}

function ok201(body) { return { status: 201, rsc: '2001', body: body || {} }; }

test('사용자 경로의 7579 요청은 모두 소유 AE 의 aei 를 Origin 으로 보낸다 — 수퍼유저·adminOrigin 은 한 번도 없다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2000', body: {} } });
    try {
        const w = await world(h);
        const acp1 = await seed_acp(h, w.ae1, 'acp1', ['Cae1', 'Cowner']);
        h.cse.set({ status: 201, rsc: '2001', body: { 'm2m:cnt': {} } });
        let r = await h.request('POST', '/api/me/resources', { parent: w.ae1, ty: 3, attrs: { rn: 'c2', lbl: ['a'] }, origin: 'Sponde' }, w.u);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        h.cse.set({ status: 200, rsc: '2004', body: {} });
        r = await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: ['z'] } }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await h.request('PUT', '/api/me/acpi', { ri: w.c1, acpi: [acp1] }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        h.cse.set({ status: 200, rsc: '2002', body: {} });
        r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.c1), undefined, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls.length, 4);
        for (const c of h.cse.calls) {
            assert.strictEqual(c.headers['x-m2m-origin'], 'Cae1');
            assert.notStrictEqual(c.headers['x-m2m-origin'], 'Sponde');
        }
        assert.deepStrictEqual(h.cse.calls.map((c) => c.method), ['POST', 'PUT', 'PUT', 'DELETE']);
    } finally { await h.close(); }
});

test('클라이언트가 보낸 origin 필드는 무시되고, X-M2M-Origin 헤더가 든 요청은 게이트가 거절한다', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        let r = await h.request('POST', '/api/me/resources', { parent: w.ae1, ty: 3, attrs: { rn: 'c9' }, origin: 'Cae2' }, w.u);
        assert.strictEqual(r.status, 201);
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cae1');
        // oneM2M 헤더가 든 요청은 이 API 의 것이 아니다(M3) — 7579 로 가기 전에 400
        r = await h.request('POST', '/api/me/resources', { parent: w.ae1, ty: 3, attrs: { rn: 'c8' } },
            Object.assign({ 'X-M2M-Origin': 'Sponde' }, w.u));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'NOT_CONSOLE_REQUEST');
        assert.strictEqual(h.cse.calls.length, 1);
    } finally { await h.close(); }
});

test('연결되지 않은 AE 아래 쓰기는 404 이고 7579 로 가지 않는다', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        const c2 = await seed_cnt(h, w.ae2, 'c2');
        const calls = [
            ['POST', '/api/me/resources', { parent: w.ae2, ty: 3, attrs: { rn: 'x' } }],
            ['PUT', '/api/me/resources', { ri: c2, attrs: { lbl: [] } }],
            ['DELETE', '/api/me/resources?ri=' + encodeURIComponent(c2), undefined],
            ['PUT', '/api/me/acpi', { ri: c2, acpi: [] }]
        ];
        for (const c of calls) {
            const r = await h.request(c[0], c[1], c[2], w.u);
            assert.strictEqual(r.status, 404, c[0] + ' ' + c[1]);
            assert.strictEqual(r.body.error, 'NOT_FOUND');
        }
        // bob 은 아무 AE 도 없다
        const rb = await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: [] } }, w.b);
        assert.strictEqual(rb.status, 404);
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('AE 만들기 — aei 를 비우면 S, 201 이면 그 aei 가 바로 연결된다', async () => {
    const h = await boot({ cse: ok201({ 'm2m:ae': { aei: 'CnewAe', rn: 'ae9' } }) });
    try {
        const w = await world(h);
        const r = await h.request('POST', '/api/me/aes', { aei: '', rn: 'ae9', api: 'Nx', rr: true }, w.u);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(r.body.aei, 'CnewAe');
        assert.strictEqual(h.cse.calls.length, 1);
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'S');
        assert.strictEqual(h.cse.calls[0].path, '/Mobius');
        assert.deepStrictEqual(h.cse.calls[0].body['m2m:ae'], { rn: 'ae9', api: 'Nx', rr: true });
        const lk = await p((cb) => h.db_sql.select_console_link(h.conn, 'CnewAe', cb));
        assert.strictEqual(Number(lk.aid), w.alice);
        assert.strictEqual(lk.via, 'create');
    } finally { await h.close(); }
});

test('AE 만들기 — 입력한 aei 가 Origin 이 된다', async () => {
    const h = await boot({ cse: ok201({ 'm2m:ae': { aei: 'Cmine' } }) });
    try {
        const w = await world(h);
        const r = await h.request('POST', '/api/me/aes', { aei: 'Cmine', rn: 'ae9', api: 'Nx', rr: false }, w.u);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cmine');
    } finally { await h.close(); }
});

test('AE 만들기 — superUser 와 같은 aei 는 400 이고 7579 로 가지 않는다', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        const r = await h.request('POST', '/api/me/aes', { aei: 'Sponde', rn: 'ae9', api: 'Nx', rr: true }, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'RESERVED_AEI');
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('AE 만들기 — 다른 계정에 연결된 aei 는 409 LINKED_ELSEWHERE', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        const r = await h.request('POST', '/api/me/aes', { aei: 'Cae1', rn: 'ae9', api: 'Nx', rr: true }, w.b);
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'LINKED_ELSEWHERE');
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('AE 만들기 — 상한이면 409 QUOTA', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        await exec(h, 'update console_account set ae_quota = 1 where aid = ' + w.alice);
        const r = await h.request('POST', '/api/me/aes', { aei: '', rn: 'ae9', api: 'Nx', rr: true }, w.u);
        assert.strictEqual(r.status, 409);
        assert.strictEqual(r.body.error, 'QUOTA');
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('AE 지우기 — confirmAei 가 다르면 400, 지운 뒤에도 연결은 남고 exists:false', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        const w = await world(h);
        let r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.ae1) + '&confirmAei=Cwrong', undefined, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'CONFIRM_AEI');
        assert.strictEqual(h.cse.calls.length, 0);
        r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.ae1) + '&confirmAei=Cae1', undefined, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls.length, 1);
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cae1');
        // 7579 가 실제로 지운 것처럼 행을 치운다
        await exec(h, "delete from lookup where ri like '/Mobius/ae1%'");
        const l = await h.request('GET', '/api/me/aes', undefined, w.u);
        const mine = l.body.aes.filter((a) => a.aei === 'Cae1')[0];
        assert.ok(mine, '연결은 남는다');
        assert.strictEqual(mine.exists, false);
    } finally { await h.close(); }
});

test('7579 가 4103 이면 hint 를 붙여 그대로 낸다', async () => {
    const h = await boot({ cse: { status: 403, rsc: '4103', body: { 'm2m:dbg': 'originator has no privilege' } } });
    try {
        const w = await world(h);
        const r = await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: ['q'] } }, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'CSE');
        assert.strictEqual(r.body.status, 403);
        assert.strictEqual(r.body.rsc, '4103');
        assert.strictEqual(r.body.dbg, 'originator has no privilege');
        assert.strictEqual(r.body.hint, '다른 원본이 만든 리소스이거나 ACP 에 aei 가 없습니다. 관리자에게 요청하세요');
    } finally { await h.close(); }
});

test('7579 에 닿지 못하면 502 CSE_UNREACHABLE', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        await new Promise((r) => h.cse.srv.close(() => r()));
        const r = await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: ['q'] } }, w.u);
        assert.strictEqual(r.status, 502);
        assert.strictEqual(r.body.error, 'CSE_UNREACHABLE');
    } finally { await h.close(); }
});

test('acpi 붙이기 — 막히는 원본이 있으면 409 WILL_BLOCK, confirm 이면 저장', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        await seed_cnt(h, w.ae1, 'other', 'Cdev1');           // 다른 원본이 만든 것
        const acp1 = await seed_acp(h, w.ae1, 'acp1', ['Cae1']);
        let r = await h.request('PUT', '/api/me/acpi', { ri: w.ae1, acpi: [acp1] }, w.u);
        assert.strictEqual(r.status, 409, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'WILL_BLOCK');
        assert.ok(r.body.blocked.some((b) => b.origin === 'Cdev1'));
        assert.strictEqual(h.cse.calls.length, 0);
        r = await h.request('PUT', '/api/me/acpi', { ri: w.ae1, acpi: [acp1], confirm: true }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls.length, 1);
        assert.deepStrictEqual(h.cse.calls[0].body['m2m:ae'], { acpi: [acp1] });
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cae1');
    } finally { await h.close(); }
});

test('acpi — 다른 계정의 ACP 나 ACP 가 아닌 항목은 거절하고 7579 로 가지 않는다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        const acp2 = await seed_acp(h, w.ae2, 'acp2', ['Cae2']);
        let r = await h.request('PUT', '/api/me/acpi', { ri: w.c1, acpi: [acp2] }, w.u);
        assert.strictEqual(r.status, 404);
        r = await h.request('PUT', '/api/me/acpi', { ri: w.c1, acpi: [w.c1] }, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('허용 밖 속성(poa 를 cnt 에)은 400 NOT_ALLOWED', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        let r = await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { poa: ['http://x'] } }, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'NOT_ALLOWED');
        r = await h.request('POST', '/api/me/resources', { parent: w.ae1, ty: 2, attrs: { rn: 'x' } }, w.u);
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'NOT_ALLOWED');
        r = await h.request('POST', '/api/me/resources', { parent: w.c1, ty: 1, attrs: { rn: 'x', pv: {}, pvs: {} } }, w.u);
        assert.strictEqual(r.status, 400, 'acp 의 부모는 AE 만');
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('쓰기는 console_log 에 남는다 — 결과는 ok 또는 rsc', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);
        await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: ['q'] } }, w.u);
        h.cse.set({ status: 403, rsc: '4103', body: {} });
        await h.request('PUT', '/api/me/resources', { ri: w.c1, attrs: { lbl: ['q'] } }, w.u);
        await new Promise((r) => setTimeout(r, 100));
        const rows = await exec(h, "select action, target, result from console_log where action = 'resource_update' order by 1");
        assert.deepStrictEqual(rows.map((x) => x.result).sort(), ['4103', 'ok']);
    } finally { await h.close(); }
});

test('AE 만들기 — superUser 의 다른 표기는 모두 400 이고 7579 로 가지 않는다(adminOrigin 도 같다)', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        h.ctx.cseOrigin = 'Adminx';
        const variants = [];
        for (const base_name of ['Sponde', 'Adminx']) {
            variants.push('/' + base_name, base_name + ' ', ' ' + base_name, '\t' + base_name, base_name + '\t', '/' + base_name + ' ');
        }
        for (const v of variants) {
            const r = await h.request('POST', '/api/me/aes', { aei: v, rn: 'ae9', api: 'Nx', rr: true }, w.u);
            assert.strictEqual(r.status, 400, JSON.stringify(v));
        }
        for (const v of ['Adminx']) {
            const r = await h.request('POST', '/api/me/aes', { aei: v, rn: 'ae9', api: 'Nx', rr: true }, w.u);
            assert.strictEqual(r.status, 400);
            assert.strictEqual(r.body.error, 'RESERVED_AEI');
        }
        assert.strictEqual(h.cse.calls.length, 0);
        // 공유 판정 — 연결·소유 확인도 같은 폭으로 막는다
        const links = require('../mobius/manage/links');
        for (const v of ['Sponde', '/Sponde', ' Sponde', 'Sponde ', '\tSponde', 'Adminx', '/Adminx']) {
            assert.strictEqual(links.blocked_aei(v, h.ctx), true, JSON.stringify(v));
        }
        assert.strictEqual(links.blocked_aei('Cae1', h.ctx), false);
    } finally { await h.close(); }
});

test('guard — Origin 이 막힌 값이면 500 으로 답하고 7579 로 가지 않으며 프로세스는 산다', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        h.ctx.superUser = 'S';
        const r = await h.request('POST', '/api/me/aes', { aei: '', rn: 'ae9', api: 'Nx', rr: true }, w.u);
        assert.strictEqual(r.status, 500);
        assert.strictEqual(r.body.error, 'ORIGIN_REFUSED');
        assert.strictEqual(h.cse.calls.length, 0);
        h.ctx.superUser = 'Sponde';
        const l = await h.request('GET', '/api/me/aes', undefined, w.u);
        assert.strictEqual(l.status, 200);
    } finally { await h.close(); }
});

test('acpi 붙이기 — 컨테이너를 만든 원본이 막히면 409 WILL_BLOCK, confirm 이면 저장', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2004', body: {} } });
    try {
        const w = await world(h);          // c1 의 cr 은 Cowner
        const acp1 = await seed_acp(h, w.ae1, 'acp1', ['Cae1']);
        let r = await h.request('PUT', '/api/me/acpi', { ri: w.c1, acpi: [acp1] }, w.u);
        assert.strictEqual(r.status, 409, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'WILL_BLOCK');
        assert.ok(r.body.blocked.some((b) => b.origin === 'Cowner'));
        assert.strictEqual(h.cse.calls.length, 0);
        r = await h.request('PUT', '/api/me/acpi', { ri: w.c1, acpi: [acp1], confirm: true }, w.u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(h.cse.calls[0].body['m2m:cnt'], { acpi: [acp1] });
        assert.strictEqual(h.cse.calls[0].headers['x-m2m-origin'], 'Cae1');
    } finally { await h.close(); }
});

test('AE 다시 만들기 — 지운 뒤 같은 aei 로 만들면 201, 연결은 하나 그대로 exists:true', async () => {
    const h = await boot({ cse: { status: 201, rsc: '2001', body: { 'm2m:ae': { aei: 'Cae1' } } } });
    try {
        const w = await world(h);
        await exec(h, 'update console_account set ae_quota = 1 where aid = ' + w.alice);   // 연결 하나로 상한이 찬 상태
        const del = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(w.ae1) + '&confirmAei=Cae1', undefined, w.u);
        assert.ok(del.status === 200 || del.status === 201, String(del.status));
        await exec(h, "delete from lookup where ri like '/Mobius/ae1%'");
        let l = await h.request('GET', '/api/me/aes', undefined, w.u);
        assert.strictEqual(l.body.aes.filter((a) => a.aei === 'Cae1')[0].exists, false);
        const r = await h.request('POST', '/api/me/aes', { aei: 'Cae1', rn: 'ae1', api: 'Nx', rr: true }, w.u);
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[h.cse.calls.length - 1].headers['x-m2m-origin'], 'Cae1');
        await seed_ae(h, 'ae1', 'Cae1');       // 7579 가 만든 것처럼
        l = await h.request('GET', '/api/me/aes', undefined, w.u);
        assert.strictEqual(l.body.aes.filter((a) => a.aei === 'Cae1').length, 1);
        assert.strictEqual(l.body.aes[0].exists, true);
        assert.strictEqual(l.body.used, 1);
    } finally { await h.close(); }
});

test('기기 연동 안내 — 키가 비면 base 는 null 이고 path · origin 만 온다', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        const r = await h.request('GET', '/api/me/aes/guide?aei=Cae1', undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body, { base: null, path: '/Mobius/ae1', origin: 'Cae1' });
    } finally { await h.close(); }
});

test('기기 연동 안내 — 키가 있으면 끝 빗금을 떼어 base 로', async () => {
    const h = await boot({ cse: ok201({}), publicCseUrl: 'http://203.0.113.10:7579/' });
    try {
        const w = await world(h);
        const r = await h.request('GET', '/api/me/aes/guide?aei=Cae1', undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.base, 'http://203.0.113.10:7579');
    } finally { await h.close(); }
});

test('기기 연동 안내 — 남의 aei · 연결 없는 aei · 없는 AE · 막힌 aei 는 모두 404', async () => {
    const h = await boot({ cse: ok201({}) });
    try {
        const w = await world(h);
        await link(h, w.bob, 'Cae2');
        for (const q of ['Cae2', 'Cnone', '']) {
            const r = await h.request('GET', '/api/me/aes/guide?aei=' + q, undefined, w.u);
            assert.strictEqual(r.status, 404, q);
        }
        await link(h, w.alice, 'Cghost');                       // 연결은 있으나 AE 가 없다
        assert.strictEqual((await h.request('GET', '/api/me/aes/guide?aei=Cghost', undefined, w.u)).status, 404);
        await link(h, w.alice, 'Sponde');                       // 수퍼유저 aei 는 안내하지 않는다
        assert.strictEqual((await h.request('GET', '/api/me/aes/guide?aei=Sponde', undefined, w.u)).status, 404);
        assert.strictEqual((await h.request('GET', '/api/me/aes/guide?aei=Cae1')).status, 401);
    } finally { await h.close(); }
});
