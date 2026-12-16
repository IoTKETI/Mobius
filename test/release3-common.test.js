'use strict';
// Release 3 맞추기 3단계 — 공통 절차 (2026-12-16).
//
// TS-0004 V3.11.2 · TS-0001 V3.22.0(ETSI TS 118 101) 원문을 기준으로 한다.
//
//   가. 응답의 rvi 는 "이 응답이 따르는 판"(TS-0001 8.1.3)이다 — 요청 값을 되돌려 주지 않고 CSE 의 판(uservi)을
//       낸다. 기본은 3. 요청에 rvi 가 없으면 Receiver CSE 가 1 로 채운다(TS-0004 7.3.2.1). 값은 검사하지 않는다
//       (사용자 결정 2026-12-15). CSEBase srv 에 3 을 더한다 — 결정 E2 의 세 선택지가 모두 3 을 갖는다
//   나. rcn 을 주지 않으면 생성·조회·갱신은 1, 삭제는 0(nothing)이다(TS-0004 7.3.3.12 · TS-0001 표 8.1.2-1)
//   다. From(X-M2M-Origin)이 없는 요청은 AE 생성만 받는다(TS-0004 7.3.2.1). AE-ID 는 CSE 가 정한다 —
//       TS-0001 10.1.2 step 002 v) "선호가 없으면 From 을 보내지 않는다", 빈 From 과 같이 'S' 로 받는다
//   라. 받지 않는 본문 형식(xml·cbor)은 4015 UNSUPPORTED_MEDIA_TYPE(HTTP 415)로 거절한다(TS-0004 7.3.2.1,
//       TS-0009 V3.3.1 매핑). 옛 사유 400-64(4000)
//   마. expirationTime(et) — 형식은 m2m:timestamp(YYYYMMDDThhmmss, 소수 초 6자리까지, 6.3.3). 지난 시각이면 400
//       (7.3.3.3·7.3.3.4). 생성은 부모 et 보다 늦으면(안 주면 기본값도) 부모 et 로 맞춘다(7.3.3.3). 갱신으로 et 를
//       앞당길 때 그보다 늦게 만료되는 자식이 있으면 400(7.3.3.4)
//   바. rcn 9(modified attributes)는 생성·갱신에 받는다(TS-0001 표 8.1.2-1). 응답은 요청에 없던 속성 중 CSE 가
//       넣거나 바꾼 것과, 요청과 다른 값으로 정해진 속성만 담는다(TS-0001 8.1.2 Result Content)
//
// app.js 의 함수는 서버를 띄우지 않고 떼어 내 돌린다(test/relay-headers.test.js 와 같은 방식).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-r3-common-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';
global.allowed_ae_ids = [];

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const responder = require(M('responder.js'));
require(M('resource.js'));   // global.ty_list

// app.js 에서 함수 하나를 떼어 낸다 — 다음 최상위 function 앞까지.
function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-r3c-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

const check_xm2m_headers = app_fn('check_xm2m_headers');

function headers_check(method, headers, query) {
    const request = { method: method, headers: Object.assign({ 'x-m2m-ri': 'r1' }, headers), query: Object.assign({}, query) };
    let code;
    check_xm2m_headers(request, (c) => { code = c; });
    return { code: code, request: request };
}

function rec() {
    const h = {};
    const res = {
        header: function (k, v) { h[k] = v; return res; },
        status: function () { return res; },
        end: function () { return res; }
    };
    return { res: res, h: h };
}

// ── 가. rvi ─────────────────────────────────────────────────────────────

test('응답 rvi 는 CSE 의 판이다 — 요청 rvi 를 되돌려 주지 않는다', function () {
    const r = rec();
    responder.respond({ method: 'GET', url: '/x', headers: { 'x-m2m-ri': 'r1', 'x-m2m-rvi': '2a' }, query: {} }, r.res,
        { status: 200, rsc: '2000', body: {} }, function () {});
    assert.strictEqual(r.h['X-M2M-RVI'], '3');
    assert.strictEqual(r.h['X-M2M-RI'], 'r1');
});

test('에러 응답에도 CSE 의 판을 싣는다', function () {
    const r = rec();
    const reason = require(M('reason.js'));
    responder.respond({ method: 'GET', url: '/x', headers: { 'x-m2m-ri': 'r1' }, query: {} }, r.res,
        { code: reason.REASON['404-1'].code, dbg: 'x' }, function () {});
    assert.strictEqual(r.h['X-M2M-RVI'], '3');
});

test('요청에 rvi 가 없으면 1 로 채운다 (TS-0004 7.3.2.1) — 값은 검사하지 않는다', function () {
    const a = headers_check('GET', { 'x-m2m-origin': 'Cae' });
    assert.strictEqual(a.code, '200');
    assert.strictEqual(a.request.headers['x-m2m-rvi'], '1');
    const b = headers_check('GET', { 'x-m2m-origin': 'Cae', 'x-m2m-rvi': '9z' });
    assert.strictEqual(b.code, '200');
    assert.strictEqual(b.request.headers['x-m2m-rvi'], '9z');
});

// sql_action 의 함수 하나가 만드는 SQL 을 잡는다(mysql 어댑터, 실행하지 않는다).
function capture(fn_name, ...args) {
    const DB = M('db');
    const mods = [DB, path.join(DB, 'mysql.js'), path.join(DB, 'sqlite.js'), M('sql_action.js')];
    mods.forEach((m) => { delete require.cache[require.resolve(m)]; });
    const saved = global.usedb;
    global.usedb = 'mysql';
    const seen = [];
    const quiet = console.log; console.log = () => {};
    try {
        const db = require(DB);
        require(path.join(DB, 'mysql.js')).execute = function (conn, sql, bindings, cb) {
            seen.push({ sql: sql, bindings: bindings || [] });
            cb(null, Object.assign([], { affectedRows: 1, insertId: 0 }));
        };
        db.connect(function () {});
        require(M('sql_action.js'))[fn_name]({}, ...args, function () {});
    }
    finally {
        console.log = quiet;
        global.usedb = saved;
        mods.forEach((m) => { delete require.cache[require.resolve(m)]; });
    }
    return seen;
}

test('CSEBase 는 srv 에 3 을 광고하고, 이미 있는 cb 행도 기동이 srv 를 다시 쓴다', function () {
    const src = fs.readFileSync(M('cb.js'), 'utf8');
    assert.match(src, /srv\.push\('3'\)/);
    assert.match(src, /update_cb_srv\(/);
    const seen = capture('update_cb_srv', { ri: '/Mobius', srv: ['1', '2', '2a', '3'] });
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].sql, 'update `cb` set `srv` = ? where `ri` = ?');
    assert.deepStrictEqual(seen[0].bindings, ['["1","2","2a","3"]', '/Mobius']);
});

test('releaseVersion 의 기본은 3 이고, 고를 수 있는 값에 3 이 있다', function () {
    const schema = require(M('conf_schema.js'));
    assert.strictEqual(schema.get('releaseVersion').dflt, '3');
    assert.ok(schema.choices('releaseVersion').indexOf('3') >= 0);
});

// ── 나. 삭제의 기본 rcn ─────────────────────────────────────────────────

test('rcn 을 주지 않은 삭제는 0(본문 없음), 나머지는 1 이다', function () {
    assert.strictEqual(headers_check('DELETE', { 'x-m2m-origin': 'Cae' }).request.query.rcn, 0);
    ['GET', 'POST', 'PUT'].forEach(function (m) {
        assert.strictEqual(headers_check(m, { 'x-m2m-origin': 'Cae' }).request.query.rcn, 1, m);
    });
    assert.strictEqual(headers_check('DELETE', { 'x-m2m-origin': 'Cae' }, { rcn: '1' }).request.query.rcn, '1', '준 값은 그대로');
});

test('삭제 응답은 rcn 0 이면 본문이 없다', function () {
    assert.strictEqual(responder.body_of({ shape: 'single', body: { cnt: { rn: 'c', ty: 3 } } }, 0), null);
});

// ── 다. From 이 없는 AE 생성 ────────────────────────────────────────────

test('X-M2M-Origin 이 없는 AE 생성은 받는다 — CSE 가 AE-ID 를 정한다(S)', function () {
    const a = headers_check('POST', { 'content-type': 'application/json;ty=2' });
    assert.strictEqual(a.code, '200');
    assert.strictEqual(a.request.headers['x-m2m-origin'], 'S');
});

test('X-M2M-Origin 이 없는 요청은 AE 생성이 아니면 400 이다', function () {
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json;ty=3' }).code, '400-2');
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json;ty=16' }).code, '400-2', 'remoteCSE 등록은 From 이 필요하다');
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json' }).code, '400-2', 'ty 가 없으면 AE 생성인지 모른다');
    assert.strictEqual(headers_check('GET', {}).code, '400-2');
    assert.strictEqual(headers_check('PUT', { 'content-type': 'application/json;ty=2' }).code, '400-2', '생성만');
    assert.strictEqual(headers_check('DELETE', {}).code, '400-2');
});

// ── 라. 4015 ───────────────────────────────────────────────────────────

test('xml·cbor 본문은 415-1 — 4015 UNSUPPORTED_MEDIA_TYPE, HTTP 415', function () {
    const reason = require(M('reason.js'));
    const r = reason.get('415-1');
    assert.ok(r, '415-1 이 없다');
    assert.strictEqual(r.code.name, 'UNSUPPORTED_MEDIA_TYPE');
    assert.strictEqual(r.code.rsc, '4015');
    assert.strictEqual(r.code.http, 415);
    assert.strictEqual(r.detail, 'json_only', '계측 로그는 그대로');
    assert.strictEqual(reason.get('400-64'), null, '옛 사유는 없다');
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    assert.match(src, /reason\.get\('415-1'\)/);
});

// ── 마. et ─────────────────────────────────────────────────────────────

const NOW = '20261216T000000';

test('et 형식은 m2m:timestamp 다 — YYYYMMDDThhmmss, 소수 초는 쉼표 뒤 6자리까지', function () {
    const et = require(M('et_rules.js'));
    ['20261216T120000', '20261216T120000,1', '20261216T120000,123456'].forEach((v) => assert.ok(et.valid(v), v));
    ['2026-12-16T12:00:00', '20261216T120000Z', '20261216T1200', '20261316T120000', '20261216T250000',
        '20261216T120000,1234567', '20261216T120000.5', '', 'x', 20261216, null, undefined, ['20261216T120000']]
        .forEach((v) => assert.ok(!et.valid(v), JSON.stringify(v)));
});

test('생성 — 지난 et 는 400-27, 형식이 틀리면 400-80, 부모보다 늦으면 부모 et 로 맞춘다', function () {
    const et = require(M('et_rules.js'));
    const P = '20301231T000000';
    assert.deepStrictEqual(et.for_create('20200101T000000', P, NOW), { code: '400-27' });
    assert.deepStrictEqual(et.for_create('2027-01-01', P, NOW), { code: '400-80' });
    assert.deepStrictEqual(et.for_create('20280101T000000', P, NOW), { et: '20280101T000000' });
    assert.deepStrictEqual(et.for_create('20350101T000000', P, NOW), { et: P });
    assert.deepStrictEqual(et.for_create(undefined, P, NOW), { et: P }, '안 주면 기본값(2099)도 부모 et 로');
    assert.deepStrictEqual(et.for_create('', P, NOW), { et: P }, '빈 문자열은 안 준 것');
    assert.deepStrictEqual(et.for_create(undefined, undefined, NOW), { et: '20991231T235959' }, '부모 et 를 모르면 기본값');
    assert.deepStrictEqual(et.for_create('20350101T000000', 'garbage', NOW), { et: '20350101T000000' }, '읽을 수 없는 부모 et 는 보지 않는다');
});

test('갱신 — 지난 et 는 400-27, 형식이 틀리면 400-80, 앞당기는지를 알려 준다', function () {
    const et = require(M('et_rules.js'));
    const CUR = '20291215T000000';
    assert.deepStrictEqual(et.for_update('20200101T000000', CUR, NOW), { code: '400-27' });
    assert.deepStrictEqual(et.for_update('soon', CUR, NOW), { code: '400-80' });
    assert.deepStrictEqual(et.for_update('20280101T000000', CUR, NOW), { shorten: true });
    assert.deepStrictEqual(et.for_update('20300101T000000', CUR, NOW), { shorten: false });
    assert.deepStrictEqual(et.for_update(CUR, CUR, NOW), { shorten: false });
});

const reason_mod = require(M('reason.js'));
test('새 사유 400-80 · 400-81 은 BAD_REQUEST 다', function () {
    ['400-80', '400-81'].forEach((k) => {
        assert.ok(reason_mod.get(k), k);
        assert.strictEqual(reason_mod.get(k).code.rsc, '4000', k);
    });
});

const resource = require(M('resource.js'));
const sql_action = require(M('sql_action.js'));

function build(ty, rootnm, body, parent_et, parent_row) {
    return new Promise(function (resolve) {
        const parent = { 'm2m:ae': parent_row || { ty: 2, sri: 'x', ri: '/Mobius/a' } };
        if (parent_et !== undefined) { parent['m2m:ae'].et = parent_et; }
        const request = { ty: ty, url: '/Mobius/a', method: 'POST', bodyObj: {}, query: {},
            headers: { rootnm: rootnm, 'x-m2m-origin': 'Ca' }, targetObject: parent };
        request.bodyObj[rootnm] = body;
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 2000);
        resource._build_resource(request, {}, (c) => {
            clearTimeout(timer);
            resolve({ code: c, obj: request.resourceObj && request.resourceObj[rootnm] });
        });
    });
}

test('생성 경로 — cnt 의 et 를 부모 et 로 맞추고, 지난 값·틀린 형식은 거절한다', async function () {
    const P = '20301231T000000';
    let r = await build('3', 'cnt', { et: '20350101T000000' }, P);
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.obj.et, P);
    r = await build('3', 'cnt', {}, P);
    assert.strictEqual(r.obj.et, P);
    r = await build('3', 'cnt', { et: '20280101T000000' }, P);
    assert.strictEqual(r.obj.et, '20280101T000000');
    assert.strictEqual((await build('3', 'cnt', { et: '20200101T000000' }, P)).code, '400-27');
    assert.strictEqual((await build('3', 'cnt', { et: '2028-01-01' }, P)).code, '400-80');
});

test('부모가 CSEBase 면 맞추지 않는다 — CSEBase 에는 expirationTime 이 없다(TS-0001 표 9.6.3-2)', async function () {
    // 옛 판이 cb 행에 남긴 et(생성 + 10년)가 지났어도 새 AE 는 기본값을 받는다(로컬 개발 DB 에서 2036 으로 맞춰졌다)
    const cb = { ty: 5, sri: '5-x', ri: '/Mobius' };
    let r = await build('3', 'cnt', {}, '20200101T000000', cb);
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.obj.et, '20991231T235959');
    r = await build('3', 'cnt', { et: '20350101T000000' }, '20300101T000000', Object.assign({}, cb, { ty: '5' }));
    assert.strictEqual(r.obj.et, '20350101T000000', 'ty 가 문자열이어도');
});

function update(stored_et, body, children_later) {
    return new Promise(function (resolve) {
        const request = { ty: 3, method: 'PUT', url: '/Mobius/a/c', headers: { rootnm: 'cnt', 'x-m2m-origin': 'Ca' },
            bodyObj: { cnt: body }, targetObject: {}, query: {}, db_connection: {} };
        request.targetObject['m2m:cnt'] = { ty: 3, ri: '/Mobius/a/c', pi: '/Mobius/a', rn: 'c', ct: '20261215T000000',
            lt: '20261215T000000', et: stored_et, st: '0', acpi: [], lbl: [], at: [], aa: [], sri: 'c', cr: 'Ca',
            mni: '10', mbs: '10', cni: 0, cbs: 0, disr: '' };
        const asked = [];
        const saved = sql_action.select_child_et_later;
        sql_action.select_child_et_later = function (conn, pi, et, cb) {
            asked.push([pi, et]);
            cb(null, children_later ? [{ ri: '/Mobius/a/c/x' }] : []);
        };
        const timer = setTimeout(() => { sql_action.select_child_et_later = saved; resolve({ code: '콜백 없음', asked }); }, 2000);
        resource._update_resource(request, {}, (c) => {
            clearTimeout(timer);
            sql_action.select_child_et_later = saved;
            resolve({ code: c, asked: asked });
        });
    });
}

test('갱신 경로 — et 를 앞당길 때 더 늦게 만료되는 자식이 있으면 400-81', async function () {
    const CUR = '20291215T000000';
    let r = await update(CUR, { et: '20280101T000000' }, true);
    assert.strictEqual(r.code, '400-81');
    assert.deepStrictEqual(r.asked, [['/Mobius/a/c', '20280101T000000']]);
    r = await update(CUR, { et: '20280101T000000' }, false);
    assert.strictEqual(r.code, '200');
    r = await update(CUR, { et: '20300101T000000' }, true);
    assert.strictEqual(r.code, '200', '늦추는 갱신은 자식을 보지 않는다');
    assert.deepStrictEqual(r.asked, []);
    r = await update(CUR, { lbl: ['x'] }, true);
    assert.strictEqual(r.code, '200', 'et 를 안 보내면 보지 않는다');
    assert.deepStrictEqual(r.asked, []);
    assert.strictEqual((await update(CUR, { et: '20200101T000000' }, false)).code, '400-27');
    assert.strictEqual((await update(CUR, { et: 'tomorrow' }, false)).code, '400-80');
});

test('자식 조회는 pi 와 et 로 한 건만 묻는다', function () {
    const seen = capture('select_child_et_later', '/Mobius/a/c', '20280101T000000');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].sql, 'select `ri` from `lookup` where `pi` = ? and `et` > ? limit ?');
    assert.deepStrictEqual(seen[0].bindings, ['/Mobius/a/c', '20280101T000000', 1]);
});

// ── 바. rcn 9 (modified attributes) ───────────────────────────────────────

const gate = require(M('route_gate.js'));
test('rcn 9 는 생성·갱신에 받고 조회·삭제에는 받지 않는다', function () {
    assert.strictEqual(gate.reject('POST', { fu: 2, rcn: '9' }), null);
    assert.strictEqual(gate.reject('PUT', { fu: 2, rcn: '9' }), null);
    assert.strictEqual(gate.reject('GET', { fu: 2, rcn: '9' }), '400-44');
    assert.strictEqual(gate.reject('DELETE', { fu: 2, rcn: '9' }), '400-46');
});

test('생성 — 요청에 없던 속성(CSE 가 넣은 것)과 요청과 다른 값만 고른다', function () {
    const mod = require(M('modified_attrs.js'));
    const final = { rn: 'c', ty: '3', ri: '/Mobius/a/c', pi: '/Mobius/a', ct: 'T1', et: '20301231T000000',
        mni: '10', lbl: ['x'], acpi: ['/Mobius/acp1'] };
    const requested = { rn: 'c', mni: 10, lbl: ['x'], et: '20350101T000000', acpi: ['acp1-sri'] };
    assert.deepStrictEqual(mod.keys(final, requested, null).sort(), ['acpi', 'ct', 'et', 'pi', 'ri', 'ty']);
});

test('갱신 — 요청에 없던 속성은 바뀐 것만, 요청한 속성은 다른 값으로 정해진 것만 고른다', function () {
    const mod = require(M('modified_attrs.js'));
    const before = { ri: '/Mobius/a/c', lt: 'T1', st: '0', lbl: ['a'], et: '20301231T000000', mni: '10' };
    // lbl 만 바꾼 갱신 — CSE 가 바꾼 것은 lt·st 뿐이다
    const final1 = Object.assign({}, before, { lt: 'T2', st: '1', lbl: ['b'] });
    assert.deepStrictEqual(mod.keys(final1, { lbl: ['b'] }, before).sort(), ['lt', 'st']);
    // et:null 은 기본값(2099)이 된다 — 요청(null)과 다르다
    const final2 = Object.assign({}, before, { lt: 'T2', st: '1', et: '20991231T235959' });
    assert.deepStrictEqual(mod.keys(final2, { et: null }, before).sort(), ['et', 'lt', 'st']);
    // 숫자 10 과 저장된 "10" 은 같은 값이다
    const final3 = Object.assign({}, before, { lt: 'T2', st: '1' });
    assert.deepStrictEqual(mod.keys(final3, { mni: 10 }, before).sort(), ['lt', 'st']);
});

test('응답 본문 — 접두는 전체로 정하고, 정규화한 뒤 고른 속성만 남긴다', function () {
    const shape = require(M('shape.js'));
    const id = (o) => o;
    assert.deepStrictEqual(shape.single({ cnt: { ri: 'x', rn: 'c', lt: 'T2' } }, '9', id, ['ri', 'lt']),
        { 'm2m:cnt': { ri: 'x', lt: 'T2' } });
    // fcnt 의 접두는 cnd 로 정한다 — 요청에 있던 cnd 가 고른 것에 없어도 hd: 로 나간다
    const out = shape.single({ fcnt: { cnd: 'org.onem2m.home.moduleclass.battery', ri: 'y', lvl: '5' } }, '9', id, ['ri']);
    assert.deepStrictEqual(Object.keys(out), ['hd:bat']);
    assert.deepStrictEqual(out['hd:bat'], { ri: 'y' });
    // keep 이 없으면 그대로
    assert.deepStrictEqual(shape.single({ cnt: { ri: 'x', rn: 'c' } }, '1', id), { 'm2m:cnt': { ri: 'x', rn: 'c' } });
});

test('resource.js 는 rcn 9 일 때 생성·갱신 결과에 keep 을 싣고, responder 가 shape 로 넘긴다', function () {
    const src = fs.readFileSync(M('resource.js'), 'utf8');
    assert.strictEqual((src.match(/modified_attrs\.keys\(/g) || []).length, 2, '생성·갱신 두 자리');
    const rsp = fs.readFileSync(M('responder.js'), 'utf8');
    assert.match(rsp, /shape\.single\(out\.body, rcn, _this\.typeCheckforJson, out\.keep\)/);
});
