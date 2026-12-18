'use strict';
// acpiAttachPolicy — acpi 가 빈 리소스에 ACP 를 **처음 붙일** 수 있는 사람(resource.js 의 check_acp_update_acpi).
//
//   creator(기본, 2026-12-18)  그 리소스의 생성자와 수퍼유저만 붙인다
//   open                       아무나 붙인다
//
// 붙이는 것이 없는 갱신(acpi 를 안 보냄 · 빈 목록)은 이 정책을 보지 않는다. 기본값을 creator 로 바꾼 날
// ATS 가 잡았다 — acpi 를 안 보낸 갱신도 이 갈래를 지나서, 생성자가 아닌 쪽의 모든 갱신(cr 이 없는 ACP 는
// 언제나)이 403 이었다(DMR_UPD_001_ACP_LBL · SEC_ACP_003_UPD · GMG_005_UPD 등 12건).
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

process.env.MOBIUS_SQLITE_PATH = path.join(os.tmpdir(), 'mobius-acpi-attach-' + process.pid + '.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite'; global.usesuperuser = 'Sponde';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));

function with_policy(policy, fn) {
    const saved = global.acpi_attach_policy;
    global.acpi_attach_policy = policy;
    return Promise.resolve().then(fn).finally(() => { global.acpi_attach_policy = saved; });
}

// ── 갱신 경로 그대로 — acpi 를 안 보낸 갱신 ─────────────────────────────────

function update(origin, body) {
    const row = { ri: '/Mobius/p/s', pi: '/Mobius/p', ty: 23, rn: 's', ct: '20261218T000000',
        lt: '20261218T000000', et: '20291218T000000', st: '0', acpi: [], lbl: [], sri: '23-x',
        nu: ['http://h/x'], enc: '{"net":[1]}', nct: '1', cr: 'Cowner' };
    const request = { ty: 23, method: 'PUT', url: '/Mobius/p/s', headers: { rootnm: 'sub', 'x-m2m-origin': origin },
        bodyObj: { sub: body }, targetObject: { 'm2m:sub': row }, db_connection: {} };
    return new Promise((resolve) => resource._update_resource(request, {}, resolve));
}

test('creator 정책 — acpi 를 안 보낸 갱신은 생성자가 아니어도 막지 않는다(대상 권한은 앞에서 봤다)', function () {
    return with_policy('creator', async function () {
        assert.strictEqual(await update('Cother', { lbl: ['a'] }), '200');
        assert.strictEqual(await update('Cowner', { lbl: ['a'] }), '200');
    });
});

// ── 판정 함수 — 붙일 때만 정책을 본다 ─────────────────────────────────────

function decide(origin, cr, newAcpi) {
    const request = { headers: { 'x-m2m-origin': origin }, url: '/Mobius/p/s', ty: 23 };
    return new Promise((resolve) => resource._check_acp_update_acpi(request, {}, [], cr, newAcpi, resolve));
}

test('creator 정책 — 붙이는 것이 없으면(안 보냄 · 빈 목록) 통과', function () {
    return with_policy('creator', async function () {
        assert.strictEqual(await decide('Cother', 'Cowner', undefined), '1');
        assert.strictEqual(await decide('Cother', 'Cowner', []), '1');
        assert.strictEqual(await decide('Cother', undefined, undefined), '1', 'cr 이 없는 리소스(ACP)도');
    });
});

test('creator 정책 — 처음 붙이는 것은 생성자와 수퍼유저만', function () {
    return with_policy('creator', async function () {
        assert.strictEqual(await decide('Cowner', 'Cowner', ['/Mobius/acp1']), '1');
        assert.strictEqual(await decide('Sponde', 'Cowner', ['/Mobius/acp1']), '1');
        assert.strictEqual(await decide('/Sponde', 'Cowner', ['/Mobius/acp1']), '1');
        assert.strictEqual(await decide('Cother', 'Cowner', ['/Mobius/acp1']), '0');
        assert.strictEqual(await decide('Cother', undefined, ['/Mobius/acp1']), '0', 'cr 이 없으면 수퍼유저만');
        assert.strictEqual(await decide(undefined, undefined, ['/Mobius/acp1']), '0', '빈 원본이 빈 cr 과 맞지 않는다');
    });
});

test('open 정책 — 아무나 붙인다', function () {
    return with_policy('open', async function () {
        assert.strictEqual(await decide('Cother', 'Cowner', ['/Mobius/acp1']), '1');
        assert.strictEqual(await decide('Cother', 'Cowner', undefined), '1');
    });
});
