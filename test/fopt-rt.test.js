/**
 * fanOutPoint(/fopt) 의 rt — Release 3 맞추기 3단계에서 남긴 일(2026-12-16).
 *
 * TS-0004 7.4.14.2.5: rt=2(nonBlockingRequestAsynch)면 그룹을 가진 CSE 가 멤버 응답을 모아 Originator
 * (또는 X-M2M-RTU 의 대상)에게 알린다. <request> 를 지원하지 않는 CSE 의 rt=1 은 5206(7.3.2.2) — 다른
 * 라우트와 같다. 멤버에게는 블로킹으로 묻는다 — rt 를 처리하는 것은 그룹을 가진 이 CSE 다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - run_fanout 이 rt 를 보지 않음          → rt=1 이 501-5 가 아니라 팬아웃까지 간다
 *   - rt=2 를 확인 응답 없이 블로킹으로 처리  → accept_nonblocking 이 불리지 않는다
 *   - 받을 수 없는 요청(그룹 아님)에 확인 응답 → 404-4 앞에 accept 가 불린다
 *   - 멤버 요청에 rt·X-M2M-RTU 를 실어 보냄   → 멤버 서버가 rt=2 와 RTU 를 받는다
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

// app.js 에서 함수 하나를 떼어 낸다 — 다음 최상위 function 앞까지(test/release3-common.test.js 와 같다).
// 떼어 낸 함수의 자유 변수는 전역에서 찾으므로 시험이 전역에 대역을 심는다.
function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-fopt-rt-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

// ── 멤버 요청 ─────────────────────────────────────────────────────────────

test('member_suffix — /fopt 뒤를 그대로 두고 쿼리의 rt 만 뺀다', function () {
    const cases = [
        ['/Mobius/g1/fopt', ''],
        ['/Mobius/g1/fopt?rt=2', ''],
        ['/Mobius/g1/fopt?rt=3&rcn=1', '?rcn=1'],
        ['/Mobius/g1/fopt/la?rt=2', '/la'],
        ['/Mobius/g1/fopt?rcn=1&rt=2&fu=1', '?rcn=1&fu=1'],
        ['/Mobius/g1/fopt?lbl=a%20b&rt', '?lbl=a%20b'],
        ['/Mobius/g1/fopt?art=1&rtx=2', '?art=1&rtx=2']
    ];
    cases.forEach(([url, want]) => assert.strictEqual(fanout.member_suffix(url), want, url));
});

test('멤버에게는 블로킹으로 묻는다 — rt 와 X-M2M-RTU 를 빼고 나머지 쿼리·헤더는 그대로 보낸다', async function () {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push({ url: req.url, headers: req.headers });
        req.resume();
        req.on('end', () => {
            res.setHeader('X-M2M-RSC', '2000');
            res.setHeader('Content-Type', 'application/json');
            res.end('{"m2m:cnt":{"rn":"c"}}');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const request = { url: '/Mobius/g1/fopt/la?rt=2&rcn=1&lbl=a%20b', method: 'GET', body: '',
            headers: { 'x-m2m-ri': 'fo1', 'x-m2m-origin': 'Stest', 'x-m2m-rtu': 'http://n.test/x' } };
        const target = { ri: '/Remote/m1', hostname: '127.0.0.1', port: server.address().port };
        const agr = await new Promise((resolve) => fanout.run(request, [target], resolve));
        assert.strictEqual(seen.length, 1);
        assert.strictEqual(seen[0].url, '/Remote/m1/la?rcn=1&lbl=a%20b');
        assert.strictEqual(seen[0].headers['x-m2m-rtu'], undefined, 'RTU 는 원 요청의 것이다 — 멤버가 알리면 안 된다');
        assert.strictEqual(seen[0].headers['x-m2m-origin'], 'Stest');
        assert.strictEqual(seen[0].headers['x-m2m-ri'], 'fo1');
        assert.strictEqual(Object.keys(agr).length, 1, '멤버 응답이 집계된다');
    }
    finally { server.close(); }
});

// ── run_fanout 의 rt 판정 ────────────────────────────────────────────────

const run_fanout = app_fn('run_fanout');
global.check_request_query_rt = app_fn('check_request_query_rt');
global.accept_nonblocking = app_fn('accept_nonblocking');   // 진짜 — rtu 판정이 여기 있다
global.nu_resolve = { resolve: function () {} };
global.responder = { respond: function () {} };
global.sgn_man = { post: function () {} };
global.fanout = fanout;          // 순환 판정(read_path) — test/fopt-cycle.test.js
global.usecseid = '/Mobius2';

function fan(rt, grp_code, headers) {
    const log = [];
    global.check_grp = (req, res, cb) => cb(grp_code || '1', { ri: '/Mobius/g1', macp: [], cr: 'Cowner', mid: ['m'] });
    global.security = { check: (req, res, ty, macp, acc, cr, cb) => cb('1') };
    global.parse_body_format = (req, res, cb) => cb('200');
    global.fopt = { check: (req, res, grp, body, cb) => {
        log.push(['fopt', res.real ? 'real' : 'sink']);
        cb(null, { rsc: 'OK', shape: 'grouped', rootnm: 'agr', body: {} });
    } };
    global.nonblocking = { targets: require('../mobius/nonblocking').targets,
        accept: (req, res, run) => { log.push(['accept']); run({ sink: true }); } };
    const settle = { error: (c) => log.push(['error', c]), done: (c, out) => log.push(['done', c, out && out.rsc]) };
    const request = { query: { rt: rt }, headers: headers || {}, targetObject: { 'm2m:grp': { ty: 9 } } };
    run_fanout(request, { real: true }, settle, '2', false);
    return log;
}
const RTU = { 'x-m2m-rtu': 'http://n.test/x' };

test('rt=1 은 501-5(5206) — 팬아웃까지 가지 않는다', function () {
    assert.deepStrictEqual(fan('1'), [['error', '501-5']]);
});

test('모르는 rt 는 다른 라우트와 같이 405-4', function () {
    assert.deepStrictEqual(fan('4'), [['error', '405-4']]);
});

test('rt=3 은 블로킹 — 진짜 응답으로 팬아웃하고 정산한다', function () {
    assert.deepStrictEqual(fan('3'), [['fopt', 'real'], ['done', null, 'OK']]);
});

test('rt=2 는 확인 응답 뒤 대역 응답으로 팬아웃하고, 집계 결과를 같은 정산 자리로 넘긴다', function () {
    assert.deepStrictEqual(fan('2', '1', RTU), [['accept'], ['fopt', 'sink'], ['done', null, 'OK']]);
});

test('rt=2 에 X-M2M-RTU 가 없으면 확인 응답 없이 501-7 — 팬아웃하지 않는다', function () {
    assert.deepStrictEqual(fan('2'), [['error', '501-7']]);
});

test('rt=2 여도 받을 수 없는 요청(그룹 아님·멤버 없음)은 확인 응답 없이 바로 에러다', function () {
    assert.deepStrictEqual(fan('2', '0', RTU), [['error', '404-4']]);
    assert.deepStrictEqual(fan('2', '2', RTU), [['error', '403-6']]);
});

test('rt=2 의 확인 응답·결과 알림은 run_operation 과 같은 함수(accept_nonblocking)가 한다', function () {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const body = (name) => {
        const at = src.indexOf('\nfunction ' + name + '(');
        return src.slice(at, src.indexOf('\nfunction ', at + 10));
    };
    assert.match(body('run_operation'), /request\.query\.rt == 2[\s\S]*accept_nonblocking\(/);
    assert.match(body('accept_nonblocking'), /nonblocking\.accept\(/);
});
