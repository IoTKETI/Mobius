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
function capture(fn_name, obj) {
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
        require(M('sql_action.js'))[fn_name]({}, obj, function () {});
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
