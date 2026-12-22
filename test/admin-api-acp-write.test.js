'use strict';
// ACP 를 만들고 AE 에 붙이는 두 쓰기. 둘 다 CSE HTTP 한 번이고 DB 는 프리플라이트로만
// 읽는다. 잠금 단위는 AE 하나다 — 컨테이너·CIN 에는 붙이지 않는다(이전 결정).
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./admin_app_helper');

function lookup_rows(byRi) {
    return function (sql, bindings) {
        if (/from `lookup`/.test(sql)) {
            const row = byRi[bindings[0]];
            return row ? [row] : [];
        }
        return [];
    };
}

test('create: AE 아래에 ty=1 POST 한 번, 검사에 걸리면 CSE 를 부르지 않는다', async function () {
    const h = await boot({
        execute: lookup_rows({ '/M/ae': { ri: '/M/ae', ty: '2' }, '/M/ae/c': { ri: '/M/ae/c', ty: '3' } }),
        cse: { status: 201, rsc: '2001', body: { 'm2m:acp': { ri: '/M/ae/acp1' } } }
    });
    try {
        await h.login();
        const pv = { acr: [{ acor: ['Cdev'], acop: 63 }] };
        const pvs = { acr: [{ acor: ['Cadmin'], acop: 63 }] };
        const ok = await h.request('POST', '/api/acp/create', { parentRi: '/M/ae', rn: 'acp1', pv, pvs });
        assert.strictEqual(ok.status, 201, JSON.stringify(ok.body));
        assert.strictEqual(ok.body.ri, '/M/ae/acp1');
        const post = h.cse.calls[0];
        assert.strictEqual(post.method, 'POST');
        assert.strictEqual(post.path, '/M/ae');
        assert.match(post.headers['content-type'], /;ty=1$/);
        assert.deepStrictEqual(post.body, { 'm2m:acp': { rn: 'acp1', pv, pvs } });

        const n = h.cse.calls.length;
        const badRn = await h.request('POST', '/api/acp/create', { parentRi: '/M/ae', rn: 'a b', pv, pvs });
        assert.strictEqual(badRn.status, 400);
        const badParent = await h.request('POST', '/api/acp/create', { parentRi: '/M/ae/c', rn: 'x', pv, pvs });
        assert.strictEqual(badParent.status, 400);
        assert.match(badParent.body.error, /AE/);
        const badPv = await h.request('POST', '/api/acp/create', { parentRi: '/M/ae', rn: 'x', pv: { acr: [{ acor: ['a'] }] }, pvs });
        assert.strictEqual(badPv.status, 400);
        assert.ok(badPv.body.problems && badPv.body.problems.length);
        assert.strictEqual(h.cse.calls.length, n, '검사에 걸린 요청은 CSE 로 가지 않는다');
    } finally { await h.close(); }
});

test('attach: AE 에 acpi 배열을 PUT 한 번 — 대상·ACP 존재를 먼저 본다', async function () {
    const lookup = lookup_rows({
        '/M/ae': { ri: '/M/ae', ty: '2', acpi: '[]' },
        '/M/ae/c': { ri: '/M/ae/c', ty: '3' },
        '/M/ae/acp1': { ri: '/M/ae/acp1', ty: '1' },
        '/M/other/acp9': { ri: '/M/other/acp9', ty: '1' }
    });
    // 붙이기 전 점검이 AE 본문(aei)과 ACP 본문을 읽는다 — AE 자신이 적힌 ACP 라 점검에 걸리지 않는다
    const pv = JSON.stringify({ acr: [{ acor: ['Cae'], acop: 63 }] });
    const h = await boot({
        execute: function (sql, bindings) {
            if (/from `ae`/.test(sql)) { return bindings[0] === '/M/ae' ? [{ ri: '/M/ae', aei: 'Cae' }] : []; }
            if (/from `acp`/.test(sql)) { return [{ ri: '/M/ae/acp1', pv: pv, pvs: '{}' }, { ri: '/M/other/acp9', pv: pv, pvs: '{}' }]; }
            return lookup(sql, bindings);
        },
        cse: { status: 200, rsc: '2004', body: {} }
    });
    try {
        await h.login();
        const ok = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1', '/M/other/acp9'] });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        const put = h.cse.calls[0];
        assert.strictEqual(put.method, 'PUT');
        assert.strictEqual(put.path, '/M/ae');
        assert.deepStrictEqual(put.body, { 'm2m:ae': { acpi: ['/M/ae/acp1', '/M/other/acp9'] } });

        const n = h.cse.calls.length;
        const notAe = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae/c', acpi: ['/M/ae/acp1'] });
        assert.strictEqual(notAe.status, 400);
        const missing = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/nope'] });
        assert.strictEqual(missing.status, 400);
        assert.match(missing.body.error, /nope/);
        const tooMany = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: Array.from({ length: 8 }, (_, i) => '/M/ae/acp' + i) });
        assert.strictEqual(tooMany.status, 400);
        assert.strictEqual(h.cse.calls.length, n);

        // 빈 배열은 전부 해제다.
        const clear = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: [] });
        assert.strictEqual(clear.status, 200);
        assert.deepStrictEqual(h.cse.calls[h.cse.calls.length - 1].body, { 'm2m:ae': { acpi: [] } });
    } finally { await h.close(); }
});

// 붙이기 전 자동 점검(2026-12-19) — 콘솔은 수퍼유저로 붙어 자기가 만든 잠금을 느끼지 못한다. 화면만 막으면
// 표시일 뿐이라 서버가 막는다. 판정은 acp_simulate.attach_check 의 것이다(test/acp-attach-check).
function attach_db(acor) {
    const ae = { ri: '/M/ae', ty: '2', rn: 'ae', aei: 'Cae', acpi: '[]' };
    const acp = { ri: '/M/ae/acp1', ty: '1', pv: JSON.stringify({ acr: [{ acor: acor, acop: 63 }] }), pvs: '{}' };
    return function (sql, bindings) {
        if (/from `ae`/.test(sql)) { return [ae]; }
        if (/from `cnt`/.test(sql)) { return [{ cr: 'Cdev', n: 3 }]; }
        if (/from `acp`/.test(sql)) { return [acp]; }
        if (/from `lookup`/.test(sql)) { return [{ '/M/ae': ae, '/M/ae/acp1': acp }[bindings[0]]].filter(Boolean); }
        return [];
    };
}

test('attach: 막히는 원본이 있으면 409 로 알리고 저장하지 않는다 — confirm 을 보내면 저장한다', async function () {
    const h = await boot({ execute: attach_db(['Cae']), cse: { status: 200, rsc: '2004', body: {} } });
    try {
        await h.login();
        const r = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1'] });
        assert.strictEqual(r.status, 409, JSON.stringify(r.body));
        assert.strictEqual(r.body.code, 'WILL_BLOCK');
        assert.deepStrictEqual(r.body.check.blocked.map((b) => [b.origin, b.self, b.n]), [['Cdev', false, 3]]);
        assert.strictEqual(h.cse.calls.length, 0, '확인을 받기 전에는 CSE 로 가지 않는다');

        // confirm 은 정확히 true 만이다
        const loose = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1'], confirm: 'false' });
        assert.strictEqual(loose.status, 409);

        const ok = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1'], confirm: true });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        assert.deepStrictEqual(h.cse.calls.map((c) => c.method + ' ' + c.path), ['PUT /M/ae']);
    } finally { await h.close(); }
});

test('attach: 막히는 원본이 없으면 바로 저장하고, 전부 떼는 것은 묻지 않는다', async function () {
    const h = await boot({ execute: attach_db(['Cae', 'Cdev']), cse: { status: 200, rsc: '2004', body: {} } });
    try {
        await h.login();
        assert.strictEqual((await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1'] })).status, 200);
        assert.strictEqual((await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: [] })).status, 200);
        assert.strictEqual(h.cse.calls.length, 2);
    } finally { await h.close(); }
});

test('attach: 점검이 실패하면 저장하지 않는다 — 확인하지 못한 것을 "막히는 원본 없음" 으로 보지 않는다', async function () {
    const db = attach_db(['Cae']);
    const h = await boot({ execute: (sql, b) => { if (/from `cnt`/.test(sql)) { throw new Error('boom'); } return db(sql, b); },
        cse: { status: 200, rsc: '2004', body: {} } });
    try {
        await h.login();
        const r = await h.request('POST', '/api/acp/attach', { targetRi: '/M/ae', acpi: ['/M/ae/acp1'] });
        assert.strictEqual(r.status, 500, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

// 콘솔은 CSE 신원 · 기본 정책 전역을 직접 세우지 않고 코어의 conf_load 로 세운다 — 그래야 시뮬레이터가
// defaultAccessPolicy 'enable' 인 설치에서도 코어와 같은 답을 한다(conf_load 가 useaccesscontrolpolicy 를 세운다).
test('콘솔 기동이 기본 정책 전역을 conf_load 에 맡긴다', function () {
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'mobius', 'manage', 'server.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    assert.match(src, /require\('\.\.\/conf_load'\)/);
    assert.ok(!/global\.useaccesscontrolpolicy\s*=/.test(src));
});

test('CSE 가 거절하면 그 rsc 를 그대로 전한다', async function () {
    const h = await boot({
        execute: lookup_rows({ '/M/ae': { ri: '/M/ae', ty: '2' } }),
        cse: { status: 403, rsc: '4103', body: { 'm2m:dbg': 'no privilege' } }
    });
    try {
        await h.login();
        // pvs 의 acr:[] 는 validate_privileges 자체가 400-23 으로 막는다(빈 acr — mobius/acp.js) —
        // 이 시험이 보려는 것은 그 검사가 아니라 CSE 가 거절했을 때의 전달이므로, 검사를
        // 통과하는 최소 pv/pvs 를 쓴다.
        const pv = { acr: [{ acor: ['Cdev'], acop: 2 }] };
        const r = await h.request('POST', '/api/acp/create', { parentRi: '/M/ae', rn: 'x', pv: pv, pvs: pv });
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.rsc, '4103');
    } finally { await h.close(); }
});
