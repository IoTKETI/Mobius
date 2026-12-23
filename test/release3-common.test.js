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
const app_source = require('./lib/app_source');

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
const reply = require(M('http/reply.js'));   // HTTP 응답 쓰기 — 3단계 구조 개편 4번에 responder 에서 옮겼다
require(M('resource.js'));   // global.ty_list

// app.js 에서 함수 하나를 떼어 낸다 — 다음 최상위 function 앞까지. app.js 맨 위의 모듈 변수 중 떼어 낸 함수가
// 부르는 것은 앞에 붙인다(check_xm2m_headers 의 filter_criteria).
const APP_DEPS = 'var filter_criteria = require(' + JSON.stringify(M('filter_criteria.js')) + ');\n';
function app_fn(name) {
    const text = app_source.fn(name);
    const tmp = path.join(os.tmpdir(), 'mobius-r3c-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, APP_DEPS + text + '\nmodule.exports = ' + name + ';\n', 'utf8');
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
    reply.respond({ method: 'GET', url: '/x', headers: { 'x-m2m-ri': 'r1', 'x-m2m-rvi': '2a' }, query: {} }, r.res,
        { status: 200, rsc: '2000', body: {} }, function () {});
    assert.strictEqual(r.h['X-M2M-RVI'], '3');
    assert.strictEqual(r.h['X-M2M-RI'], 'r1');
});

test('에러 응답에도 CSE 의 판을 싣는다', function () {
    const r = rec();
    const reason = require(M('reason.js'));
    reply.respond({ method: 'GET', url: '/x', headers: { 'x-m2m-ri': 'r1' }, query: {} }, r.res,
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

// filterCriteria 의 숫자 조건은 fu 와 상관없이 헤더 검사에서 거절한다(ATS DIS_007 — fu 없이 szb=-1). 규칙은 test/filter-criteria.test.js
test('헤더 검사 — filterCriteria 숫자 조건이 잘못되면 400-87, 맞으면 통과', function () {
    assert.strictEqual(headers_check('GET', { 'x-m2m-origin': 'Cae' }, { szb: '-1' }).code, '400-87');
    assert.strictEqual(headers_check('GET', { 'x-m2m-origin': 'Cae' }, { fu: '1', lim: 'x' }).code, '400-87');
    assert.strictEqual(headers_check('GET', { 'x-m2m-origin': 'Cae' }, { fu: '1', lim: '10', ofst: '0' }).code, '200');
});

test('삭제 응답은 rcn 0 이면 본문이 없다', function () {
    assert.strictEqual(responder.body_of({ shape: 'single', body: { cnt: { rn: 'c', ty: 3 } } }, 0), null);
});

// ── 다. From 이 없는 AE 생성 ────────────────────────────────────────────

test('X-M2M-Origin 이 없는 AE 생성은 받는다 — CSE 가 AE-ID 를 정한다(S)', function () {
    const a = headers_check('POST', { 'content-type': 'application/json;ty=2' });
    assert.strictEqual(a.code, '200');
    assert.strictEqual(a.request.fr, 'S');
});

test('X-M2M-Origin 이 없는 요청은 AE 생성이 아니면 400 이다', function () {
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json;ty=3' }).code, '400-2');
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json;ty=16' }).code, '400-2', 'remoteCSE 등록은 From 이 필요하다');
    assert.strictEqual(headers_check('POST', { 'content-type': 'application/json' }).code, '400-2', 'ty 가 없으면 AE 생성인지 모른다');
    assert.strictEqual(headers_check('GET', {}).code, '400-2');
    assert.strictEqual(headers_check('PUT', { 'content-type': 'application/json;ty=2' }).code, '400-2', '생성만');
    assert.strictEqual(headers_check('DELETE', {}).code, '400-2');
});

// 3단계 구조 개편 4번 3단계(2026-12-24) — 코어는 헤더가 아니라 프리미티브 이름(fr · rqi · rtu · nm)으로 읽는다. 바인딩의 헤더
// 검사가 기본값을 채운 **뒤에** 세운다 — From 이 없거나 빈 AE 생성은 fr 도 'S' 다.
test('헤더 검사는 통과하면 fr · rqi · rtu · nm 을 세운다 — 채운 기본값 그대로', function () {
    const a = headers_check('POST', { 'x-m2m-origin': 'Cae', 'x-m2m-rtu': 'http://h/n&/Mobius/ae', 'x-m2m-nm': 'c1',
        'content-type': 'application/json;ty=3' });
    assert.strictEqual(a.code, '200');
    assert.deepStrictEqual([a.request.fr, a.request.rqi, a.request.rtu, a.request.nm], ['Cae', 'r1', 'http://h/n&/Mobius/ae', 'c1']);
    const none = headers_check('POST', { 'content-type': 'application/json;ty=2' });
    assert.strictEqual(none.request.fr, 'S', 'From 이 없는 AE 생성');
    const empty = headers_check('POST', { 'x-m2m-origin': '', 'content-type': 'application/json;ty=2' });
    assert.strictEqual(empty.request.fr, 'S', '빈 From 의 AE 생성');
    const plain = headers_check('GET', { 'x-m2m-origin': 'Cae' });
    assert.strictEqual(plain.request.rtu, undefined, 'RTU 가 없으면 없다');
    assert.strictEqual(plain.request.nm, undefined);
    assert.strictEqual(headers_check('GET', {}).request.fr, undefined, '거절한 요청에는 세우지 않는다');
});

// 본문 해석(parse_to_json)도 코어가 읽는 필드를 세운다 — pc(본문)와 rootnm(접두를 뗀 최상위 이름). 헤더 사본에는 넣지 않는다 —
// 그 사본은 팬아웃이 멤버 요청에 그대로 싣는다(rootnm 을 헤더에 두던 때는 멤버에게 rootnm 헤더가 갔다).
test('본문 해석은 pc 와 rootnm 을 세운다 — 헤더에 넣지 않는다', function () {
    const request_body = require(M('http/request_body.js'));
    const request = { method: 'POST', body: '{"m2m:cnt":{"rn":"c"}}', headers: { 'x-m2m-origin': 'Ca' } };
    let code = null;
    request_body.parse_to_json(request, (c) => { code = c; });
    assert.strictEqual(code, '200');
    assert.strictEqual(request.rootnm, 'cnt');
    assert.strictEqual(request.pc.cnt.rn, 'c');
    assert.deepStrictEqual(request.headers, { 'x-m2m-origin': 'Ca' }, '헤더는 받은 그대로');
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
    const src = app_source.read();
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

// et 는 받은 값 그대로 저장한다 — 부모와 자식의 et 를 엮지 않는다(사용자 결정 2026-12-17). 만료된 리소스를
// 살릴지 지울지는 관리 콘솔에서 정하고, 컨테이너 et 를 늘리거나 줄여도 그 아래 cin 은 자기 et 대로 둔다.
// 규격(TS-0004 7.3.3.3·7.3.3.4)의 "부모 et 로 맞추기"·"앞당길 때 더 늦은 자식이면 거절" 은 ATS 가 시험하지
// 않고, cin 은 갱신할 수 없어(405-7) 컨테이너 et 를 사실상 앞당길 수 없게 만든다.
test('생성 — 지난 et 는 400-27, 형식이 틀리면 400-80, 그 밖은 받은 값 그대로(안 주면 기본값)', function () {
    const et = require(M('et_rules.js'));
    assert.deepStrictEqual(et.for_create('20200101T000000', NOW), { code: '400-27' });
    assert.deepStrictEqual(et.for_create('2027-01-01', NOW), { code: '400-80' });
    assert.deepStrictEqual(et.for_create('20280101T000000', NOW), { et: '20280101T000000' });
    assert.deepStrictEqual(et.for_create('20350101T000000', NOW), { et: '20350101T000000' });
    assert.deepStrictEqual(et.for_create(undefined, NOW), { et: '20991231T235959' }, '안 주면 기본값');
    assert.deepStrictEqual(et.for_create('', NOW), { et: '20991231T235959' }, '빈 문자열은 안 준 것');
});

test('갱신 — 지난 et 는 400-27, 형식이 틀리면 400-80, 그 밖은 앞당기든 늦추든 받은 값 그대로', function () {
    const et = require(M('et_rules.js'));
    assert.deepStrictEqual(et.for_update('20200101T000000', NOW), { code: '400-27' });
    assert.deepStrictEqual(et.for_update('soon', NOW), { code: '400-80' });
    assert.deepStrictEqual(et.for_update('20280101T000000', NOW), { et: '20280101T000000' });
    assert.deepStrictEqual(et.for_update('20300101T000000', NOW), { et: '20300101T000000' });
});

const reason_mod = require(M('reason.js'));
test('사유 400-80 은 BAD_REQUEST 다 — 자식 et 거절(400-81)은 없다', function () {
    assert.ok(reason_mod.get('400-80'));
    assert.strictEqual(reason_mod.get('400-80').code.rsc, '4000');
    assert.ok(!reason_mod.REASON['400-81'], '400-81 이 되살아났다 — et 는 부모와 자식을 엮지 않는다');
});

const resource = require(M('resource.js'));
const sql_action = require(M('sql_action.js'));

function build(ty, rootnm, body, parent_et, parent_row, fields) {
    return new Promise(function (resolve) {
        const parent = { 'm2m:ae': parent_row || { ty: 2, sri: 'x', ri: '/Mobius/a' } };
        if (parent_et !== undefined) { parent['m2m:ae'].et = parent_et; }
        const request = Object.assign({ ty: ty, to: '/Mobius/a', pc: {}, query: {},
            rootnm: rootnm, fr: 'Ca', targetObject: parent }, fields || {});
        request.pc[rootnm] = body;
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 2000);
        resource._build_resource(request, (c) => {
            clearTimeout(timer);
            resolve({ code: c, obj: request.resourceObj && request.resourceObj[rootnm] });
        });
    });
}

test('생성 경로 — 부모 et 를 보지 않는다(부모보다 늦어도 받은 값), 지난 값·틀린 형식은 거절한다', async function () {
    const P = '20301231T000000';
    let r = await build('3', 'cnt', { et: '20350101T000000' }, P);
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.obj.et, '20350101T000000', '부모 et 로 맞추지 않는다');
    r = await build('3', 'cnt', {}, P);
    assert.strictEqual(r.obj.et, '20991231T235959', '안 주면 기본값 — 부모 et 가 아니다');
    r = await build('3', 'cnt', { et: '20280101T000000' }, P);
    assert.strictEqual(r.obj.et, '20280101T000000');
    r = await build('3', 'cnt', {}, '20200101T000000');
    assert.strictEqual(r.obj.et, '20991231T235959', '부모 et 가 지났어도 기본값');
    // 옛 판이 cb 행에 남긴 et(생성 + 10년)도 보지 않는다
    r = await build('3', 'cnt', {}, '20200101T000000', { ty: 5, sri: '5-x', ri: '/Mobius' });
    assert.strictEqual(r.obj.et, '20991231T235959');
    assert.strictEqual((await build('3', 'cnt', { et: '20200101T000000' }, P)).code, '400-27');
    assert.strictEqual((await build('3', 'cnt', { et: '2028-01-01' }, P)).code, '400-80');
});

// 3단계 구조 개편 4번 3단계(2026-12-24) — 만들 리소스의 이름은 X-M2M-NM 을 바인딩이 nm 으로 넘긴 것이고(본문 rn 이 먼저),
// 부모 경로는 to 다. 코어가 헤더를 다시 읽으면 nm 이 사라진다.
test('생성 — 이름은 본문 rn, 없으면 nm(X-M2M-NM), 둘 다 없으면 CSE 가 짓는다. 부모는 to', async function () {
    let r = await build('3', 'cnt', {}, undefined, undefined, { nm: 'byname' });
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.obj.rn, 'byname');
    assert.strictEqual(r.obj.pi, '/Mobius/a');
    assert.strictEqual(r.obj.ri, '/Mobius/a/byname');
    r = await build('3', 'cnt', { rn: 'inbody' }, undefined, undefined, { nm: 'byname' });
    assert.strictEqual(r.obj.rn, 'inbody', '본문 rn 이 먼저');
    r = await build('3', 'cnt', {}, undefined, undefined, { nm: 'byname', headers: { 'x-m2m-nm': 'fromheader' } });
    assert.strictEqual(r.obj.rn, 'byname', '헤더가 아니라 nm 을 본다');
    r = await build('3', 'cnt', {}, undefined, undefined, { nm: '' });
    assert.notStrictEqual(r.obj.rn, '', '빈 nm 은 없는 것');
    r = await build('3', 'cnt', {}, undefined, undefined, { to: '/Mobius/b' });
    assert.strictEqual(r.obj.pi, '/Mobius/b', '부모 경로는 to');
});

// db_connection 을 건드리면 던지는 대역 — 갱신이 et 때문에 DB 를 묻지 않는지 본다
function untouchable() {
    return new Proxy({}, { get: function (t, k) {
        if (k === 'then' || typeof k === 'symbol') { return undefined; }
        throw new Error('갱신이 et 때문에 DB 를 물었다: ' + String(k));
    } });
}

function update(stored_et, body) {
    return new Promise(function (resolve) {
        const request = { ty: 3, to: '/Mobius/a/c', rootnm: 'cnt', fr: 'Ca',
            pc: { cnt: body }, targetObject: {}, query: {}, db_connection: untouchable() };
        request.targetObject['m2m:cnt'] = { ty: 3, ri: '/Mobius/a/c', pi: '/Mobius/a', rn: 'c', ct: '20261215T000000',
            lt: '20261215T000000', et: stored_et, st: '0', acpi: [], lbl: [], at: [], aa: [], sri: 'c', cr: 'Ca',
            mni: '10', mbs: '10', cni: 0, cbs: 0, disr: '' };
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 2000);
        try {
            resource._update_resource(request, (c) => {
                clearTimeout(timer);
                resolve({ code: c, obj: request.resourceObj && request.resourceObj.cnt });
            });
        } catch (e) {
            clearTimeout(timer);
            resolve({ code: 'throw: ' + e.message });
        }
    });
}

test('갱신 경로 — et 를 앞당겨도 늦춰도 자식을 보지 않고 받은 값으로 바꾼다', async function () {
    const CUR = '20291215T000000';
    let r = await update(CUR, { et: '20280101T000000' });
    assert.strictEqual(r.code, '200', '앞당기기: ' + r.code);
    assert.strictEqual(r.obj.et, '20280101T000000');
    r = await update(CUR, { et: '20300101T000000' });
    assert.strictEqual(r.code, '200', '늦추기');
    assert.strictEqual(r.obj.et, '20300101T000000');
    r = await update(CUR, { lbl: ['x'] });
    assert.strictEqual(r.code, '200', 'et 를 안 보냄');
    assert.strictEqual(r.obj.et, CUR);
    assert.strictEqual((await update(CUR, { et: '20200101T000000' })).code, '400-27');
    assert.strictEqual((await update(CUR, { et: 'tomorrow' })).code, '400-80');
});

test('자식 et 조회(select_child_et_later)는 없다', function () {
    assert.strictEqual(sql_action.select_child_et_later, undefined);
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

// 갱신은 언제나 lt 를 고친다 — 값이 초 단위라 생성과 같은 초의 갱신은 lt 가 같은 값으로 다시 쓰인다.
// 값으로만 견주면 빠져서 ATS DMR_UPD_022(생성 직후 rcn 9 갱신, lt 가 있어야 한다)가 실패했다(2026-12-18).
test('갱신 — lt 는 값이 같아도(같은 초) 고른다', function () {
    const mod = require(M('modified_attrs.js'));
    const before = { ri: '/Mobius/a/g', lt: 'T1', lbl: ['a'] };
    const final = Object.assign({}, before, { lbl: ['b'] });
    assert.deepStrictEqual(mod.keys(final, { lbl: ['b'] }, before), ['lt']);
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

// ── 사. rt=2 (nonBlockingRequestAsynch) ─────────────────────────────────
//
// <request> 를 지원하지 않는 CSE 는 받을 수 있는 요청에 참조 없는 확인 응답(1002, HTTP 202)을 낸다(TS-0004 7.3.2.2).
// 처리한 결과는 m2m:rsp 로 Notify 한다(7.5.1.2.5) — rtu 의 각 항목에 보내고, 비어 있으면 보내지 않는다.
// HTTP 의 X-M2M-RTU 는 notificationURI 목록을 '&' 로 잇는다(TS-0009 6.4.11).
// **rtu 가 없는 rt=2 는 지원하지 않는다**(사용자 결정 2026-12-16, 501-7 — 5001 NOT_IMPLEMENTED). 원문은 결과를
// Originator 에게 보내라고 하지만, 등록 때 검증하지 않은 poa 로 요청자가 적지 않은 곳에 보내는 일이 된다.

const nonblocking = () => require(M('nonblocking.js'));

test('rtu — 없으면 null(app.js 가 501-7 로 거절), 비었으면 보내지 않음([]), 있으면 & 로 나눈다', function () {
    const nb = nonblocking();
    assert.strictEqual(nb.targets(undefined), null);
    assert.deepStrictEqual(nb.targets(''), []);
    assert.deepStrictEqual(nb.targets('http://a:1/x'), ['http://a:1/x']);
    assert.deepStrictEqual(nb.targets('http://a:1/x&mqtt://b/y& Cae1 '), ['http://a:1/x', 'mqtt://b/y', 'Cae1']);
});

test('결과는 m2m:rsp 다 — rsc 는 숫자, rqi 는 원래 요청의 것, 본문은 pc, 판은 rvi', function () {
    const nb = nonblocking();
    const request = { rqi: 'req-1', fr: 'Cae1' };
    assert.deepStrictEqual(nb.primitive(request, '2001', { 'm2m:cnt': { rn: 'c' } }, {}),
        { 'm2m:rsp': { rsc: 2001, rqi: 'req-1', pc: { 'm2m:cnt': { rn: 'c' } }, fr: '/Mobius', rvi: '3' } });
    assert.deepStrictEqual(nb.primitive(request, '2002', null, {}),
        { 'm2m:rsp': { rsc: 2002, rqi: 'req-1', fr: '/Mobius', rvi: '3' } }, '본문이 없으면 pc 도 없다');
    const d = nb.primitive(request, '2000', { 'm2m:uril': [] }, { 'X-M2M-CTS': 1, 'X-M2M-CTO': '20' });
    assert.strictEqual(d['m2m:rsp'].cnst, 1);
    assert.strictEqual(d['m2m:rsp'].cnot, 20);
    assert.ok(!('to' in d['m2m:rsp']), 'to(Originator)는 싣지 않는다 — 선택 항목이고 수퍼유저 값이 나갈 수 있다');
});

function accept_run(fields, run_result) {
    const nb = nonblocking();
    const seen = { resolved: null, acks: 0, posts: [], order: [] };
    const request = Object.assign({ rqi: 'req-9', fr: 'Cae1', query: { rt: '2' }, db_connection: {} }, fields);
    const deps = {
        resolve: function (conn, list, tag, cb) { seen.resolved = list.slice(); cb(list.map((x) => (/:\/\//.test(x) ? x : 'http://poa.test/' + x))); },
        ack: function () { seen.acks++; seen.order.push('ack'); },
        post: function (url, rqi, s, tag) { seen.posts.push({ url: url, rqi: rqi, body: JSON.parse(s), tag: tag }); }
    };
    nb.accept(request, function () {
        seen.order.push('run');
        // 응답 배출구(mobius/http/reply.js 의 send)가 넘기는 모양 — discovery 의 X-M2M-CTS 는 추가 헤더로 온다
        request.deliver(run_result.rsc, run_result.body, { 'X-M2M-CTS': 1 });
    }, deps);
    return seen;
}

test('accept — 확인 응답(202·1002, 본문 없음)을 먼저 내고, 결과를 rtu 각 항목에 m2m:rsp 로 보낸다', function () {
    const seen = accept_run({ rtu: 'http://r1.test/n&Cae2' }, { rsc: '2001', body: { 'm2m:cnt': { rn: 'c' } } });
    assert.strictEqual(seen.acks, 1);
    assert.deepStrictEqual(seen.resolved, ['http://r1.test/n', 'Cae2']);
    assert.deepStrictEqual(seen.posts.map((p) => p.url), ['http://r1.test/n', 'http://poa.test/Cae2']);
    seen.posts.forEach((p) => {
        assert.strictEqual(p.body['m2m:rsp'].rsc, 2001);
        assert.strictEqual(p.body['m2m:rsp'].rqi, 'req-9');
        assert.strictEqual(p.body['m2m:rsp'].cnst, 1, '배출구가 넘긴 추가 헤더가 결과에 실린다');
        assert.notStrictEqual(p.rqi, 'req-9', 'Notify 는 새 요청이다 — 자기 RI');
    });
    assert.deepStrictEqual(seen.order, ['ack', 'run'], '확인 응답을 먼저 내고 연산을 돌린다');
});

test('accept — 실패도 결과로 알리고, rtu 가 비어 있으면 확인 응답만 낸다', function () {
    let seen = accept_run({ rtu: 'http://r1.test/n' }, { rsc: '4004', body: { 'm2m:dbg': 'x' } });
    assert.deepStrictEqual(seen.posts[0].body['m2m:rsp'].pc, { 'm2m:dbg': 'x' }, '실패도 결과로 알린다');
    seen = accept_run({ rtu: '' }, { rsc: '2001', body: null });
    assert.strictEqual(seen.acks, 1, '확인 응답은 낸다');
    assert.deepStrictEqual(seen.posts, []);
});

test('accept — Originator 에게 보내는 갈래는 없다(rtu 없이 불려도 Originator 의 poa 를 풀지 않는다)', function () {
    const seen = accept_run({}, { rsc: '2001', body: null });
    assert.strictEqual(seen.resolved, null, 'Originator 를 nu 해석에 넘기지 않는다');
    assert.deepStrictEqual(seen.posts, []);
});

test('accept_nonblocking — X-M2M-RTU 가 없으면 확인 응답 없이 501-7(5001 NOT_IMPLEMENTED), 있거나 비었으면 받는다', function () {
    const accept_nonblocking = app_fn('accept_nonblocking');
    const real = nonblocking();
    const calls = [];
    const sent = [];   // 진짜 배출구(reply.ack)가 응답에 쓴 것
    global.nonblocking = { targets: real.targets, accept: function (req, run, deps) { calls.push('accept'); deps.ack(); } };
    global.nu_resolve = { resolve: function () {} };
    global.sgn_man = { post: function () {} };
    global.reply = reply;
    const res = {
        header: function (k, v) { if (k === 'X-M2M-RSC') { sent.push(['rsc', v]); } return res; },
        status: function (s) { sent.push(['status', s]); return res; },
        end: function (b) { sent.push(['end', b]); return res; }
    };
    try {
        [[undefined, ['error:501-7']], ['', ['accept']], ['http://r1.test/n', ['accept']]].forEach(([rtu, want]) => {
            calls.length = 0;
            sent.length = 0;
            const request = { query: { rt: '2' }, headers: rtu === undefined ? {} : { 'x-m2m-rtu': rtu } };
            accept_nonblocking(request, res, { error: (c) => calls.push('error:' + c) }, function () {});
            assert.deepStrictEqual(calls, want, 'rtu=' + JSON.stringify(rtu));
            assert.deepStrictEqual(sent, want[0] === 'accept' ? [['rsc', '1002'], ['status', 202], ['end', '']] : [],
                '확인 응답은 202 · 1002 · 본문 없음 — rtu=' + JSON.stringify(rtu));
        });
    }
    finally { delete global.nonblocking; delete global.nu_resolve; delete global.sgn_man; delete global.reply; }
    const r = reason_mod.get('501-7');
    assert.strictEqual(r.code.rsc, '5001');
    assert.strictEqual(r.code.http, 501);
});

test('배출구 — request.deliver 가 있으면 응답에 쓰지 않고 그리로 넘긴다', function () {
    const got = [];
    const request = { method: 'POST', url: '/Mobius', headers: { 'x-m2m-ri': 'r' }, query: {},
        deliver: function (rsc, body, headers) { got.push([rsc, body, headers]); } };
    const boom = { header: () => { throw new Error('응답에 썼다'); }, status: () => { throw new Error('응답에 썼다'); } };
    let done = 0;
    reply.respond(request, boom, { status: 201, rsc: '2001', body: { 'm2m:cnt': {} } }, () => { done++; });
    reply.respond(request, boom, { code: require(M('rsc.js')).RSC.NOT_FOUND, dbg: 'nope' }, () => { done++; });
    reply.respond(request, boom, { status: 200, rsc: '2000', body: { 'm2m:uril': [] }, headers: { 'X-M2M-CTS': 1 } }, () => { done++; });
    assert.deepStrictEqual(got, [['2001', { 'm2m:cnt': {} }, undefined], ['4004', { 'm2m:dbg': 'nope' }, null],
        ['2000', { 'm2m:uril': [] }, { 'X-M2M-CTS': 1 }]], '추가 헤더(discovery 의 CTS·CTO)도 넘긴다 — m2m:rsp 의 cnst·cnot 가 된다');
    assert.strictEqual(done, 3, '정산기의 반납은 그대로 부른다');
});

test('rt=2 는 check_request_query_rt 가 200 — rtu 판정은 확인 응답 직전의 accept_nonblocking 한 자리다', function () {
    const rt = app_fn('check_request_query_rt');
    ['http://x/y', '', undefined].forEach((rtu) => {
        let code;
        const request = { query: { rt: '2' }, headers: rtu === undefined ? {} : { 'x-m2m-rtu': rtu } };
        rt(request, (c) => { code = c; });
        assert.strictEqual(code, '200', 'rtu=' + JSON.stringify(rtu));
    });
    const fn = (name) => app_source.fn(name);
    assert.match(fn('run_operation'), /request\.query\.rt == 2[\s\S]*accept_nonblocking\(/);
    assert.match(fn('accept_nonblocking'), /nonblocking\.accept\(/);
    assert.strictEqual(reason_mod.get('400-21'), null, 'rtu 가 없는 것은 잘못된 요청(400)이 아니라 지원하지 않는 것(501-7)이다');
});
