'use strict';
// 네 라우트(POST · GET · PUT · DELETE)가 무엇을 어떤 순서로 부르고 어디서 끊기는가 — 동작으로 잠근다.
//
// mobius/http/routes.js 가 부르는 모듈을 require.cache 에 기록용 대역으로 먼저 심고 install(app) 으로 받은
// 핸들러를 직접 부른다. 대역은 모두 동기라 핸들러가 돌아오면 기록이 끝나 있다. 단계마다 하나씩 실패시켜
// "그 단계까지 부르고 그 사유로 끝난다" 를 본다. 소스 글자가 아니라 부른 순서를 보므로, 라우트를 어떤
// 모양(중첩 콜백 · 단계 배열)으로 적든 같아야 한다 — 3단계 구조 개편 3번(2026-12-24)이 이 시험을 먼저 통과시켰다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const M = (rel) => path.join(ROOT, 'mobius', rel);

let trace = [];
let plan = {};
let seen = {};      // 단계(헤더 관문)와 정산기가 받은 요청 객체
const rec = (label) => { trace.push(label); };
const code_of = (label, dflt) => (Object.prototype.hasOwnProperty.call(plan, label) ? plan[label] : (dflt === undefined ? '200' : dflt));

function stub(file, exp) {
    const id = require.resolve(file);
    const m = new Module(id);
    m.filename = id;
    m.loaded = true;
    m.exports = exp;
    require.cache[id] = m;
}

// 대상 — 생성은 부모, 나머지는 자기 자신. fopt 는 멤버가 있는 그룹
const TARGET = () => ({ cb: { ty: 5, ri: '/Mobius', pi: '', acpi: [], cr: '' } });
const GROUP = () => ({ grp: { ty: 9, ri: '/Mobius/g', pi: '/Mobius', mid: ['/Mobius/a'], acpi: [], macp: [], cr: 'Cg' } });

stub(M('http/request_check.js'), {
    check_xm2m_headers: (request, cb) => { rec('headers'); seen.step = request; seen.step_keys = Object.keys(request).sort(); seen.step_url = request.url; cb(code_of('headers')); },
    // 실물은 본문의 최상위 이름으로 ty 를 정한다(type_resolver) — 생성의 부모-자식 검사가 그것을 본다
    check_resource_supported: (request, cb) => { rec('supported'); request.ty = plan.ty || 3; cb(code_of('supported')); },
    check_allowed_app_ids: (request, cb) => { rec('app_ids'); cb(code_of('app_ids')); },
    check_post_content_type: (request, cb) => { rec('content_type'); cb(code_of('content_type')); },
    check_type_update_resource: (request, cb) => { rec('type_update'); cb(code_of('type_update')); },
    check_type_delete_resource: (request, cb) => { rec('type_delete'); cb(code_of('type_delete')); },
    check_request_query_rt: (request, cb) => { rec('rt'); cb(code_of('rt')); }
});
stub(M('http/request_body.js'), {
    parse_body_format: (request, cb) => { rec('body_format'); request.pc = { cnt: { lbl: ['a'] } }; cb(code_of('body_format')); },
    parse_to_json: (request, cb) => { cb('200'); }
});
stub(M('http/target_url.js'), {
    get_target_url: (request, cb) => {
        rec('target');
        request.targetObject = plan.target_obj ? plan.target_obj() : (plan.fopt ? GROUP() : TARGET());
        request.option = plan.fopt ? '/fopt' : '';
        cb(code_of('target'));
    }
});
stub(M('http/forward_csr.js'), {
    forward_to_csr: (request, response, settle) => { rec('forward'); }
});
stub(M('db'), {
    getConnection: (cb) => { rec('conn'); const c = code_of('conn'); cb(c, c === '200' ? { fake: true } : undefined); },
    release: () => { rec('release'); }
});
stub(M('hit_counter.js'), { add: (binding) => { rec('hit:' + binding); } });
stub(M('http/settle.js'), {
    make: (request, response, connection) => {
        rec('settler:' + (connection ? 'conn' : 'null'));
        seen.settle = request;
        return {
            error: (c) => { rec('error:' + c); },
            done: (c) => { rec('done:' + c); },
            raw: (what) => { rec('raw:' + what); },
            release_now: () => { rec('release_now'); }
        };
    }
});
stub(M('route_gate.js'), {
    reject: (method) => { rec('gate:' + method); return code_of('gate', null); }
});
stub(M('security.js'), {
    ACOP: { CREATE: 'C', SUB_CREATE: 'SC', RETRIEVE: 'R', UPDATE: 'U', DELETE: 'D', DISCOVERY: 'DISC' },
    check: (request, ty, acpi, access_value, cr, cb) => { rec('security:' + access_value); seen.security_to = request.to; cb(code_of('security', '0')); }
});
stub(M('fanout.js'), { members_acpi: () => [], read_path: () => [] });
stub(M('fopt.js'), {
    check: (request, grp, body, cb) => { rec('fopt'); seen.fopt_to = request.to; cb(null, {}); }
});
const op = (name) => (request, cb) => { rec('resource.' + name); seen.op_to = request.to; seen.op_request = request; cb(null, {}); };
stub(M('resource.js'), { create: op('create'), retrieve: op('retrieve'), update: op('update'), delete: op('delete') });
stub(M('disable_retrieval.js'), { guard: (fn) => fn });
stub(M('nonblocking.js'), {});
stub(M('nu_resolve.js'), {});
stub(M('sgn_man.js'), {});
stub(M('http/reply.js'), {});

global.usecseid = '/Mobius';

const handlers = {};
require(M('http/routes.js')).install({
    use: () => {},
    post: (p, mw, h) => { handlers.POST = h; },
    get: (p, mw, h) => { handlers.GET = h; },
    put: (p, mw, h) => { handlers.PUT = h; },
    delete: (p, mw, h) => { handlers.DELETE = h; }
});

// Express 가 라우트 핸들러에 넘기는 요청의 모양 — 본문은 body.collect 가 문자열로 넣었고, 소켓이 달려 있다
function express_request(method, o) {
    return {
        method: method,
        url: '/Mobius?rcn=1',
        headers: o.headers || {},
        query: o.query || {},
        body: o.body === undefined ? '{"m2m:cnt":{"lbl":["a"]}}' : o.body,
        socket: { remoteAddress: '::ffff:10.0.0.7' },
        on: () => {}
    };
}

function run(method, opts) {
    const o = opts || {};
    trace = [];
    plan = o.plan || {};
    seen = {};
    handlers[method](express_request(method, o), {});
    return trace;
}

// 끝까지 간 순서 — 권한 검사가 '0' 이라 403-3 으로 끝난다. 접근 비트가 어느 lookup 인지 알려 준다
const FULL = {
    POST: ['conn', 'settler:conn', 'headers', 'hit:H', 'supported', 'target', 'body_format', 'app_ids', 'content_type',
        'gate:POST', 'rt', 'security:C', 'done:403-3'],
    GET: ['conn', 'settler:conn', 'headers', 'hit:H', 'target', 'gate:GET', 'rt', 'security:R', 'done:403-3'],
    PUT: ['conn', 'settler:conn', 'headers', 'hit:H', 'supported', 'target', 'body_format', 'type_update',
        'gate:PUT', 'rt', 'security:U', 'done:403-3'],
    DELETE: ['conn', 'settler:conn', 'headers', 'hit:H', 'target', 'type_delete', 'gate:DELETE', 'rt', 'security:D', 'done:403-3']
};
// 라우트가 직접 부르는 관문(gate 앞) — 이것들을 하나씩 실패시킨다
const GATES = ['headers', 'supported', 'target', 'body_format', 'app_ids', 'content_type', 'type_update', 'type_delete'];
const METHODS = Object.keys(FULL);

test('네 라우트가 끝까지 가는 순서 — 커넥션 · 정산기 · 헤더 · hit · 관문 · 게이트 · 연산', () => {
    METHODS.forEach((m) => { assert.deepStrictEqual(run(m), FULL[m], m); });
});

test('관문 하나가 실패하면 그 관문까지 부르고 그 사유로 끝난다 — hit 은 헤더 검사를 통과한 뒤에만', () => {
    let n = 0;
    METHODS.forEach((m) => {
        GATES.forEach((g) => {
            const at = FULL[m].indexOf(g);
            if (at < 0) { return; }
            const want = FULL[m].slice(0, at + 1).concat(['error:E-' + g]);
            assert.deepStrictEqual(run(m, { plan: { [g]: 'E-' + g } }), want, m + ' ' + g);
            n++;
        });
    });
    assert.strictEqual(n, 16, '실패시킨 관문 수 — POST 6 · GET 2 · PUT 5 · DELETE 3');
});

test('관문의 콜백 코드는 문자열 200 만 통과다 — 숫자 200 · undefined 도 그 값으로 끝난다', () => {
    METHODS.forEach((m) => {
        [200, undefined, null, ''].forEach((v) => {
            const got = run(m, { plan: { headers: v } });
            assert.deepStrictEqual(got, ['conn', 'settler:conn', 'headers', 'error:' + v], m + ' ' + String(v));
        });
    });
});

test('커넥션을 못 빌리면 커넥션 없는 정산기로 그 사유를 낸다 — 헤더를 보지 않는다', () => {
    METHODS.forEach((m) => {
        assert.deepStrictEqual(run(m, { plan: { conn: '500-5' } }), ['conn', 'settler:null', 'error:500-5'], m);
    });
});

test('POST · PUT 의 빈 본문은 hit 뒤 400-40 — 지원 타입을 보지 않는다', () => {
    ['POST', 'PUT'].forEach((m) => {
        assert.deepStrictEqual(run(m, { body: '' }), ['conn', 'settler:conn', 'headers', 'hit:H', 'error:400-40'], m);
    });
    // GET · DELETE 는 본문을 보지 않는다
    assert.deepStrictEqual(run('GET', { body: '' }), FULL.GET);
    assert.deepStrictEqual(run('DELETE', { body: '' }), FULL.DELETE);
});

test('대상 조회가 301-1 이면 원격 CSE 로 넘기고 끝난다 — 정산은 forward_to_csr 가 한다', () => {
    METHODS.forEach((m) => {
        const at = FULL[m].indexOf('target');
        assert.deepStrictEqual(run(m, { plan: { target: '301-1' } }), FULL[m].slice(0, at + 1).concat(['forward']), m);
    });
});

test('/fopt 는 대상 조회 뒤 팬아웃으로 간다 — 접근 비트와 본문 읽기가 메서드마다 다르다', () => {
    const fan = { POST: ['security:C', 'body_format'], GET: ['security:R'], PUT: ['security:U', 'body_format'], DELETE: ['security:D'] };
    METHODS.forEach((m) => {
        const at = FULL[m].indexOf('target');
        const head = FULL[m].slice(0, at + 1).concat(['rt']);
        // 권한 없음은 403-5
        assert.deepStrictEqual(run(m, { plan: { fopt: true } }), head.concat([fan[m][0], 'error:403-5']), m + ' 거부');
        // 권한이 있으면 (POST · PUT 은 본문을 읽고) 멤버에게 보낸다
        assert.deepStrictEqual(run(m, { plan: { fopt: true, security: '1' } }), head.concat(fan[m], ['fopt', 'done:null']), m + ' 허용');
    });
    // discovery 는 DISCOVERY 비트
    const at = FULL.GET.indexOf('target');
    assert.deepStrictEqual(run('GET', { query: { fu: '1' }, plan: { fopt: true } }),
        FULL.GET.slice(0, at + 1).concat(['rt', 'security:DISC', 'error:403-5']));
});

test('게이트가 거절하면 그 사유로 끝난다 — 연산을 부르지 않는다', () => {
    METHODS.forEach((m) => {
        const at = FULL[m].indexOf('gate:' + m);
        assert.deepStrictEqual(run(m, { plan: { gate: '400-9' } }), FULL[m].slice(0, at + 1).concat(['error:400-9']), m);
    });
});

test('HEAD 는 GET 라우트를 GET 으로 지난다 — 게이트에 request.method 를 넘기지 않는다', () => {
    // Express 4 는 HEAD 를 app.get('*') 로 태우고 request.method 는 'HEAD' 그대로다. 게이트 표에 HEAD 가 없어
    // 그것을 넘기면 던지고 워커가 죽었다(2026-09-05). 라우트가 아는 이름을 넘겨야 한다.
    trace = [];
    plan = {};
    handlers.GET(express_request('HEAD', { body: '' }), {});
    assert.deepStrictEqual(trace, FULL.GET);
});

// 3단계 구조 개편 4번 2단계(2026-12-24) — 라우트 입구에서 Express 요청을 일반 객체로 옮기고, 단계 · 정산기 · 코어는
// 그것만 받는다. 코어가 Express 에서 읽던 것은 소켓 주소(acip) 하나였고, 그것도 바인딩이 remote_address 로 넘긴다.
test('단계와 정산기가 받는 요청은 바인딩이 만든 일반 객체다 — Express 요청이 아니다', () => {
    METHODS.forEach((m) => {
        trace = [];
        plan = {};
        seen = {};
        const ex = express_request(m, { headers: { 'x-m2m-origin': 'Ca', 'x-m2m-ri': 'r1' }, query: { rcn: '1' } });
        handlers[m](ex, {});
        const r = seen.step;
        assert.ok(r, m + ' 헤더 관문까지 오지 않았다');
        assert.notStrictEqual(r, ex, m + ' Express 요청을 그대로 넘겼다');
        assert.strictEqual(Object.getPrototypeOf(r), Object.prototype, m);
        assert.strictEqual(seen.settle, r, m + ' 정산기와 단계가 다른 객체를 받았다');
        // 바인딩이 옮기는 것은 이것뿐이다 — db_connection 은 커넥션을 빌린 뒤에 붙는다
        assert.deepStrictEqual(seen.step_keys, ['body', 'db_connection', 'headers', 'method', 'query', 'remote_address', 'url'], m);
        assert.strictEqual(r.method, m);
        assert.strictEqual(seen.step_url, '/Mobius?rcn=1', m + ' 헤더 관문이 본 url');
        assert.strictEqual(r.body, ex.body);
        assert.strictEqual(r.remote_address, '::ffff:10.0.0.7', m + ' 소켓 주소');
        // 헤더 · 쿼리는 사본이다 — 파이프라인이 고쳐도(rvi 채우기 · rcn 기본값) Express 요청은 그대로다
        assert.deepStrictEqual(r.headers, ex.headers);
        assert.notStrictEqual(r.headers, ex.headers, m + ' 헤더를 같은 객체로 넘겼다');
        assert.deepStrictEqual(r.query, ex.query);
        assert.notStrictEqual(r.query, ex.query, m + ' 쿼리를 같은 객체로 넘겼다');
    });
});

// Express 의 쿼리 해석기는 rcn[toString]=1 을 { rcn: { toString: '1' } } 로 낸다. 그 값은 문자열로 바꾸는 순간 던지고
// (rcn == 0 · 목록의 이어 붙이기) 그 자리가 DB 콜백 안이면 워커가 죽는다 — GET /Mobius?rcn[toString]=1 은 읽을 권한만
// 있으면 됐다(2026-12-31 실측). 그런 이름은 이 CSE 가 모르는 이름이라 바인딩이 사본을 만들 때 뺀다.
test('쿼리 사본에는 Object.prototype 에 있는 이름이 없다 — 어느 깊이든, 메서드마다', () => {
    METHODS.forEach((m) => {
        trace = [];
        plan = {};
        seen = {};
        const query = {
            hasOwnProperty: '1', toString: '1', zzz: '1', rcn: { toString: '1', a: '2' }, ty: ['2', { toString: '1' }],
            fu: { valueOf: '1', b: { constructor: '1', c: '3' } }, lbl: ['a', 'b']
        };
        const before = JSON.stringify(query);
        handlers[m](express_request(m, { query: query }), {});
        assert.deepStrictEqual(seen.step.query, { zzz: '1', rcn: { a: '2' }, ty: ['2', {}], fu: { b: { c: '3' } }, lbl: ['a', 'b'] }, m);
        assert.strictEqual(JSON.stringify(query), before, m + ' Express 요청의 쿼리를 고쳤다');
    });
});

// 4번 3단계(2026-12-24) — 코어는 프리미티브 이름으로 읽는다. to 는 대상 조회가 끝난 뒤의 대상 ri 다(팬아웃이면 그룹).
// 연산과 권한 검사가 그것을 본다. url 은 게이트 앞에서 대상 ri 로 바뀌지만 바인딩(응답 로그)만 읽는다.
test('to 는 대상 조회 뒤의 대상 ri 다 — 권한 검사 · 연산 · 팬아웃이 같은 값을 본다', () => {
    ['POST', 'GET', 'HEAD', 'PUT', 'DELETE'].forEach((m) => {
        trace = [];
        plan = { security: '1' };
        seen = {};
        handlers[m === 'HEAD' ? 'GET' : m](express_request(m, { body: m === 'POST' || m === 'PUT' ? undefined : '' }), {});
        assert.strictEqual(seen.step.to, '/Mobius', m + ' 단계 요청의 to');
        assert.strictEqual(seen.security_to, '/Mobius', m + ' 권한 검사가 본 to');
        assert.strictEqual(seen.op_to, '/Mobius', m + ' 연산이 본 to');
    });
    trace = [];
    plan = { fopt: true, security: '1' };
    seen = {};
    handlers.GET(express_request('GET', {}), {});
    assert.strictEqual(seen.security_to, '/Mobius/g', '팬아웃 권한 검사가 본 to');
    assert.strictEqual(seen.fopt_to, '/Mobius/g', '팬아웃이 본 to');
});

// 부모 컨테이너의 mbs 는 cin 생성(cin.build_cin 의 406-3)이 읽는다 — 바인딩이 요청 필드로 넘기고 헤더(클라이언트가 보낸 것)에는
// 넣지 않는다. 클라이언트가 같은 이름의 헤더를 보내도 그 필드가 되지 않는다.
test('cin 생성은 부모 컨테이너의 mbs 를 parent_mbs 로 받는다 — 헤더에 싣지 않고, 클라이언트의 mbs 헤더는 그 값이 아니다', () => {
    const CNT = () => ({ cnt: { ty: 3, ri: '/Mobius/c', pi: '/Mobius', acpi: [], cr: 'Cc', mni: '10', mbs: '500', cni: 2, cbs: 7, st: 3 } });
    trace = [];
    plan = { ty: 4, target_obj: CNT, security: '1' };
    seen = {};
    handlers.POST(express_request('POST', { headers: { mbs: '1' } }), {});
    assert.deepStrictEqual(trace.slice(-2), ['resource.create', 'done:null']);
    const r = seen.op_request;
    assert.strictEqual(r.parent_mbs, '500', '부모의 mbs');
    assert.deepStrictEqual(r.headers, { mbs: '1' }, '헤더는 클라이언트가 보낸 것 그대로 — 부모 정보를 싣지 않는다');
    // cin 이 아니면 넘기지 않는다 — 클라이언트의 mbs 헤더가 있어도
    trace = [];
    plan = { ty: 3, target_obj: CNT, security: '1' };
    seen = {};
    handlers.POST(express_request('POST', { headers: { mbs: '1' } }), {});
    assert.deepStrictEqual(trace.slice(-2), ['resource.create', 'done:null']);
    assert.ok(!Object.prototype.hasOwnProperty.call(seen.op_request, 'parent_mbs'), '컨테이너 아래 컨테이너');
});

test('커넥션을 못 빌린 정산기도 일반 객체를 받는다', () => {
    trace = [];
    plan = { conn: '500-5' };
    seen = {};
    const ex = express_request('GET', {});
    handlers.GET(ex, {});
    assert.ok(seen.settle);
    assert.notStrictEqual(seen.settle, ex);
    assert.strictEqual(seen.settle.remote_address, '::ffff:10.0.0.7');
});

test('권한이 있으면 그 메서드의 연산으로 간다', () => {
    const want = { POST: 'resource.create', GET: 'resource.retrieve', PUT: 'resource.update', DELETE: 'resource.delete' };
    METHODS.forEach((m) => {
        const got = run(m, { plan: { security: '1' } });
        assert.deepStrictEqual(got.slice(-2), [want[m], 'done:null'], m);
    });
});
