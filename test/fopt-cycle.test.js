/**
 * fanOutPoint 순환 차단 — 지나온 그룹 경로를 헤더에 싣는다(2026-12-18).
 *
 * 그룹 A 의 mid 에 B/fopt, B 의 mid 에 A/fopt 를 넣는 것은 막히지 않는다. 그 상태에서 A/fopt 를 한 번
 * 부르면 A → B → A → … 가 끝없이 이어졌다 — 로컬 실측(SQLite) 20초에 팬아웃 요청 8,328건, 클라이언트가
 * 끊은 뒤에도 초당 500~800건씩 늘었고, MySQL 은 커넥션을 잡은 채 기다리는 요청이 쌓여 다른 요청이 3초씩
 * 걸렸다.
 *
 * 팬아웃을 보내는 그룹은 멤버 요청에 자기까지의 경로(X-Mobius-Fopt-Path)를 싣고, 받는 그룹은 자기가 이미
 * 경로에 있으면 409-7(4104 GROUP_REQUEST_IDENTIFIER_EXISTS)로 끊는다. 경로의 항목은 CSE-ID + 그룹의 구조
 * 경로라 워커가 몇 개든, 원격 CSE 를 거쳐 돌아오든 같은 그룹은 같은 값이다. 상태를 저장하지 않는다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 멤버 요청에 경로를 싣지 않음              → 멤버 서버가 헤더를 받지 못한다
 *   - 클라이언트가 보낸 경로 헤더를 그대로 넘김   → 멤버 서버가 위조 값을 받는다
 *   - 경로 항목을 인코딩하지 않음                → 한글 이름에서 http.request 가 던지고 워커가 죽는다
 *   - run_fanout 이 경로를 보지 않음             → 순환이 409-7 이 아니라 fopt.check 까지 간다
 *   - 자기를 경로에 더하지 않음                  → 다음 그룹이 받는 경로에 자기가 없다
 *   - 권한 검사보다 먼저 봄                      → 권한 없는 요청이 403-5 가 아니라 409-7 을 받는다
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
global.NOPRINT = 'true';
const fanout = require('../mobius/fanout');
const reason = require('../mobius/reason');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-fopt-cycle-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

// ── 경로 헤더의 모양 ──────────────────────────────────────────────────────

test('경로 헤더는 x-mobius-fopt-path 다', function () {
    assert.strictEqual(fanout.PATH_HEADER, 'x-mobius-fopt-path');
});

test('헤더가 없으면 빈 경로다', function () {
    assert.deepStrictEqual(fanout.read_path({}), []);
    assert.deepStrictEqual(fanout.read_path({ 'x-mobius-fopt-path': '' }), []);
});

test('경로는 ASCII 로 실리고 읽으면 그대로 돌아온다 — 한글 · 쉼표가 든 이름도', function () {
    const ids = ['/Mobius2/Mobius/ae/g1', '/Mobius2/Mobius/온도/그룹', '/Mobius2/Mobius/a,b'];
    const v = fanout.format_path(ids);
    assert.match(v, /^[\x21-\x7e]+$/, '헤더 값은 인쇄 가능한 ASCII 여야 한다: ' + v);
    assert.deepStrictEqual(fanout.read_path({ 'x-mobius-fopt-path': v }), ids);
});

test('깨진 항목과 빈 항목은 건너뛰고 나머지를 읽는다', function () {
    const v = '%2FMobius2%2Fa, %E0%A4%A,,%2FMobius2%2Fb';
    assert.deepStrictEqual(fanout.read_path({ 'x-mobius-fopt-path': v }), ['/Mobius2/a', '/Mobius2/b']);
});

// ── 멤버 요청에 싣기 ──────────────────────────────────────────────────────

async function member_headers(request) {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push(req.headers);
        req.resume();
        req.on('end', () => {
            res.setHeader('X-M2M-RSC', '2000');
            res.setHeader('Content-Type', 'application/json');
            res.end('{"m2m:cnt":{"rn":"c"}}');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const target = { ri: '/Remote/m1', hostname: '127.0.0.1', port: server.address().port };
        await new Promise((resolve) => fanout.run(request, [target], resolve));
        assert.strictEqual(seen.length, 1);
        return seen[0];
    }
    finally { server.close(); }
}

test('멤버 요청에 지나온 경로를 싣는다 — 클라이언트가 보낸 같은 헤더는 버리고 바꾼다', async function () {
    const request = { url: '/Mobius/g1/fopt', method: 'GET', body: '',
        headers: { 'x-m2m-ri': 'c1', 'X-Mobius-Fopt-Path': 'spoof', 'x-mobius-fopt-path': 'spoof2' },
        fopt_path: ['/Mobius2/Mobius/g0', '/Mobius2/Mobius/한글'] };
    const h = await member_headers(request);
    assert.strictEqual(h['x-mobius-fopt-path'], fanout.format_path(request.fopt_path));
    assert.strictEqual(h['x-m2m-ri'], 'c1');
});

test('경로를 정하지 않은 요청은 클라이언트가 보낸 경로 헤더도 넘기지 않는다', async function () {
    const request = { url: '/Mobius/g1/fopt', method: 'GET', body: '',
        headers: { 'x-mobius-fopt-path': 'spoof' } };
    const h = await member_headers(request);
    assert.strictEqual(h['x-mobius-fopt-path'], undefined);
});

// ── run_fanout 의 판정 ───────────────────────────────────────────────────

const run_fanout = app_fn('run_fanout');
global.check_request_query_rt = app_fn('check_request_query_rt');
global.accept_nonblocking = app_fn('accept_nonblocking');
global.nu_resolve = { resolve: function () {} };
global.responder = { respond: function () {} };
global.sgn_man = { post: function () {} };
global.fanout = fanout;
global.usecseid = '/Mobius2';

function fan(opts) {
    const log = [];
    global.check_grp = (req, res, cb) => cb('1', { ri: '/Mobius/g1', macp: [], cr: 'Cowner', mid: ['m'] });
    global.security = { check: (req, res, ty, macp, acc, cr, cb) => cb(opts.denied ? '0' : '1') };
    global.parse_body_format = (req, res, cb) => cb('200');
    global.fopt = { check: (req, res, grp, body, cb) => {
        log.push(['fopt', req.fopt_path]);
        cb(null, { rsc: 'OK', shape: 'grouped', rootnm: 'agr', body: {} });
    } };
    global.nonblocking = { targets: require('../mobius/nonblocking').targets,
        accept: (req, res, run) => { log.push(['accept']); run({ sink: true }); } };
    const settle = { error: (c) => log.push(['error', c]), done: (c, out) => log.push(['done', c, out && out.rsc]) };
    const headers = Object.assign({}, opts.headers || {});
    if (opts.path) { headers['x-mobius-fopt-path'] = fanout.format_path(opts.path); }
    const request = { query: { rt: opts.rt || '3' }, headers: headers, targetObject: { 'm2m:grp': { ty: 9, ri: '/Mobius/g1' } } };
    run_fanout(request, {}, settle, '2', !!opts.parse_body);
    return log;
}

test('경로가 없으면 자기 하나를 경로로 정하고 팬아웃한다', function () {
    assert.deepStrictEqual(fan({}), [['fopt', ['/Mobius2/Mobius/g1']], ['done', null, 'OK']]);
});

test('지나온 경로에 자기가 없으면(다이아몬드) 자기를 더해 팬아웃한다', function () {
    const log = fan({ path: ['/Mobius2/Mobius/g0', '/Mobius2/Mobius/g2'] });
    assert.deepStrictEqual(log, [['fopt', ['/Mobius2/Mobius/g0', '/Mobius2/Mobius/g2', '/Mobius2/Mobius/g1']], ['done', null, 'OK']]);
});

test('지나온 경로에 자기가 있으면 409-7 — 팬아웃하지 않는다', function () {
    assert.deepStrictEqual(fan({ path: ['/Mobius2/Mobius/g1', '/Mobius2/Mobius/g2'] }), [['error', '409-7']]);
    assert.deepStrictEqual(fan({ path: ['/Mobius2/Mobius/g1'], parse_body: true }), [['error', '409-7']]);
});

test('같은 구조 경로라도 다른 CSE 의 그룹이면 순환이 아니다', function () {
    const log = fan({ path: ['/Other/Mobius/g1'] });
    assert.deepStrictEqual(log[0], ['fopt', ['/Other/Mobius/g1', '/Mobius2/Mobius/g1']]);
});

test('권한이 먼저다 — 권한 없는 요청은 경로와 상관없이 403-5', function () {
    assert.deepStrictEqual(fan({ denied: true, path: ['/Mobius2/Mobius/g1'] }), [['error', '403-5']]);
});

test('rt=2 의 순환은 확인 응답 없이 409-7', function () {
    const log = fan({ rt: '2', headers: { 'x-m2m-rtu': 'http://n.test/x' }, path: ['/Mobius2/Mobius/g1'] });
    assert.deepStrictEqual(log, [['error', '409-7']]);
});

// ── 결과 코드 ─────────────────────────────────────────────────────────────

test('409-7 은 4104 GROUP_REQUEST_IDENTIFIER_EXISTS / HTTP 409 다', function () {
    const r = reason.REASON['409-7'];
    assert.ok(r, '409-7 이 없다');
    assert.strictEqual(r.code.name, 'GROUP_REQUEST_IDENTIFIER_EXISTS');
    assert.strictEqual(r.code.rsc, '4104');
    assert.strictEqual(r.code.http, 409);
});
