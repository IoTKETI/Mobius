'use strict';
// 구독 생성·갱신이 enc 의 chty 와 nct 를 본다 — mobius/sub.js(생성) · resource.js 의 update_resource(갱신)
// (Release 3 맞추기 4단계, 2026-12-16. 모양 검사는 입구 parse_body_format 이 먼저 한다 — test/sub-enc.test.js)
//
//   chty 에 구독한 리소스의 자식이 될 수 없는 타입이 있으면 400-85 (TS-0004 7.4.8.2.1 Recv-6.5 · 7.4.8.2.3 Recv-6.5)
//   nct 는 net 마다 받는 값만(net 6 은 4, net 7 은 2) — 아니면 400-86 (TS-0001 V3.22 표 9.6.8-4)
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

process.env.MOBIUS_SQLITE_PATH = path.join(os.tmpdir(), 'mobius-sub-enc-' + process.pid + '.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));
const sub = require(M('sub.js'));
const db_sql = require(M('sql_action.js'));

// ── 생성 ────────────────────────────────────────────────────────────────

function create(body, parent_ty) {
    const request = { rootnm: 'sub', fr: 'Cs',
        targetObject: { 'm2m:x': { ri: '/Mobius/p', ty: parent_ty } } };
    const resource_Obj = { sub: { ri: '/Mobius/p/s', pi: '/Mobius/p', ty: 23 } };
    let got = '콜백 없음';
    sub.build_sub(request, resource_Obj, { sub: Object.assign({ nu: ['http://h/x'] }, body) }, (c) => { got = c; });
    return { code: got, made: request.resourceObj };
}

test('생성 — chty 가 구독한 리소스의 자식 타입이 아니면 400-85', function () {
    assert.strictEqual(create({ enc: { net: [3], chty: [4] } }, 3).code, '200', '컨테이너 아래 cin');
    assert.strictEqual(create({ enc: { net: [3], chty: [4] } }, 2).code, '400-85', 'AE 아래 cin');
    assert.strictEqual(create({ enc: { chty: ['3', '23'] } }, '2').code, '200');
    assert.strictEqual(create({ enc: { net: [3] } }, 2).code, '200', 'chty 가 없으면 보지 않는다');
});

test('생성 — nct 4 는 net 6 이 있을 때만, 없으면 400-86', function () {
    assert.strictEqual(create({ nct: '4', enc: { net: [6] } }, 2).code, '200');
    assert.strictEqual(create({ nct: '4', enc: { net: [1] } }, 2).code, '400-86');
    assert.strictEqual(create({ nct: '4' }, 2).code, '400-86', 'enc 를 안 주면 기본값 net 1');
    assert.strictEqual(create({ nct: '5' }, 2).code, '400-86');
    assert.strictEqual(create({ nct: '2', enc: { net: [3] } }, 3).code, '200');
    assert.strictEqual(create({ nct: '1', enc: { net: [6] } }, 2).code, '400-86', 'net 6 은 nct 4 만');
    assert.strictEqual(create({ nct: '1', enc: { net: [7] } }, 2).code, '400-86', 'net 7 은 nct 2 만');
});

test('생성 — nct 를 안 주면 net 6 은 4, net 7 은 2 로 채운다', function () {
    const six = create({ enc: { net: [6] } }, 2);
    assert.deepStrictEqual([six.code, six.made.sub.nct], ['200', '4']);
    const seven = create({ enc: { net: ['7'] } }, 2);
    assert.deepStrictEqual([seven.code, seven.made.sub.nct], ['200', '2']);
});

test('생성 — enc 를 안 주면 기본값, nct 를 안 주면 1', function () {
    const r = create({}, 3);
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.made.sub.enc, { net: ['1'] });
    assert.strictEqual(r.made.sub.nct, '1');
});

// ── 응답 ────────────────────────────────────────────────────────────────

test('응답 정규화 — net 이 첫 키가 아닌 enc 에서 던지지 않고, 목록·숫자 조건을 숫자로 낸다', function () {
    const responder = require(M('responder.js'));
    // 첫 키가 net 이 아니면 문자열로 보고 JSON.parse 했다 — 객체면 SyntaxError 로 워커가 죽는다
    const body = { 'm2m:sub': { enc: { chty: ['4'], net: ['3'], fo: '2', sts: '1', szb: '10', atr: ['lbl'] } } };
    assert.doesNotThrow(() => responder.typeCheckforJson(body));
    assert.deepStrictEqual(body['m2m:sub'].enc, { chty: [4], net: [3], fo: 2, sts: 1, szb: 10, atr: ['lbl'] });
    const stored = { 'm2m:sub': { enc: '{"chty":["4"],"net":["3"]}' } };
    responder.typeCheckforJson(stored);
    assert.deepStrictEqual(stored['m2m:sub'].enc, { chty: [4], net: [3] });
});

// ── 갱신 ────────────────────────────────────────────────────────────────

function update(stored, body) {
    const row = Object.assign({ ri: '/Mobius/p/s', pi: '/Mobius/p', ty: 23, rn: 's', ct: '20261216T000000',
        lt: '20261216T000000', et: '20291216T000000', st: '0', acpi: [], lbl: [], sri: '23-x',
        nu: ['http://h/x'], enc: '{"net":[3]}', nct: '1', cr: 'Cs' }, stored);
    const request = { ty: 23, to: '/Mobius/p/s', rootnm: 'sub', fr: 'Cs',
        pc: { sub: body }, targetObject: { 'm2m:sub': row }, db_connection: {} };
    return new Promise((resolve) => resource._update_resource(request, resolve));
}

test('갱신 — chty 는 구독한 리소스(부모)의 타입으로 본다', async function () {
    const asked = [];
    const orig = db_sql.select_lookup;
    db_sql.select_lookup = (c, ri, cb) => { asked.push(ri); setImmediate(() => cb(null, [{ ri: ri, ty: 2 }])); };
    try {
        assert.strictEqual(await update({}, { enc: { net: [3], chty: [4] } }), '400-85', 'AE 아래 cin');
        assert.strictEqual(await update({}, { enc: { net: [3], chty: [3] } }), '200', 'AE 아래 컨테이너');
        assert.deepStrictEqual(asked, ['/Mobius/p', '/Mobius/p']);
        asked.length = 0;
        assert.strictEqual(await update({}, { enc: { net: [1] } }), '200');
        assert.strictEqual(await update({}, { lbl: ['a'] }), '200');
        assert.deepStrictEqual(asked, [], 'chty 가 없는 갱신이 부모를 읽었다');
    }
    finally { db_sql.select_lookup = orig; }
});

test('갱신 — 부모를 못 읽으면 500-1, 부모 행이 없으면(옛 데이터) 막지 않는다', async function () {
    const orig = db_sql.select_lookup;
    try {
        db_sql.select_lookup = (c, ri, cb) => setImmediate(() => cb(new Error('x')));
        assert.strictEqual(await update({}, { enc: { chty: [4] } }), '500-1');
        db_sql.select_lookup = (c, ri, cb) => setImmediate(() => cb(null, []));
        assert.strictEqual(await update({}, { enc: { chty: [4] } }), '200', '부모 행이 없으면(옛 데이터) 막지 않는다');
    }
    finally { db_sql.select_lookup = orig; }
});

test('갱신 — nct 4 는 갱신 뒤의 enc 에 net 6 이 있을 때만', async function () {
    assert.strictEqual(await update({ enc: '{"net":[6]}' }, { nct: '4' }), '200', '저장된 enc 의 net 6');
    assert.strictEqual(await update({ enc: '{"net":[3]}' }, { nct: '4' }), '400-86');
    assert.strictEqual(await update({ nct: '4', enc: '{"net":[6]}' }, { enc: { net: [1] } }), '400-86', '저장된 nct 4 인데 net 6 을 뺐다');
    assert.strictEqual(await update({ nct: '4', enc: '{"net":[6]}' }, { enc: { net: [1] }, nct: '1' }), '200');
    assert.strictEqual(await update({}, { nct: '0' }), '400-86');
    assert.strictEqual(await update({}, { enc: { net: [6] } }), '400-86', '저장된 nct 1 인데 net 6 으로 바꿨다');
    assert.strictEqual(await update({}, { enc: { net: [6] }, nct: '4' }), '200');
    assert.strictEqual(await update({ nct: '2', enc: '{"net":[7]}' }, { nct: '1' }), '400-86', '저장된 net 7');
});

test('갱신 — nct 를 null 로 지우면 갱신 뒤의 net 이 정한 기본값으로 돌아간다', async function () {
    const six = { nct: null };
    assert.strictEqual(await update({ nct: '4', enc: '{"net":[6]}' }, six), '200');
    assert.strictEqual(six.nct, '4');
    const seven = { nct: null };
    assert.strictEqual(await update({ nct: '2', enc: '{"net":[7]}' }, seven), '200');
    assert.strictEqual(seven.nct, '2');
    const back = { nct: null, enc: { net: [1] } };
    assert.strictEqual(await update({ nct: '4', enc: '{"net":[6]}' }, back), '200', '본문의 enc 로 정한다');
    assert.strictEqual(back.nct, '1');
});

test('갱신 — enc · nct 를 안 건드리면 저장된 조합을 보지 않는다(검사 전에 만든 구독도 고칠 수 있다)', async function () {
    assert.strictEqual(await update({ nct: '1', enc: '{"net":[1,6]}' }, { lbl: ['a'] }), '200');
    assert.strictEqual(await update({ nct: '1', enc: '{"net":[7]}' }, { lbl: ['a'] }), '200');
    assert.strictEqual(await update({ nct: '1', enc: '{"net":[7]}' }, { nct: '3' }), '400-86', '건드리면 본다');
});
