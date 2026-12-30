/**
 * fanOutPoint 는 멤버 응답을 기다리기 전에 DB 커넥션을 반납한다(2026-12-18).
 *
 * 라우트는 시작할 때 커넥션을 빌리고(app.js 의 with_connection) 정산기가 응답 뒤에 반납한다. fanOutPoint 가
 * DB 를 쓰는 일은 앞의 두 질의(원격 CSE 목록 update_route · 멤버 목록 get_ri_list_sri)뿐인데, 멤버 응답을 다
 * 받을 때까지(멤버 하나가 늦으면 outboundTimeoutMs, 기본 10초) 커넥션을 쥐고 있었다. 그룹 안의 그룹이면 단계마다
 * 하나씩 더 쥔다. 팬아웃 뒤의 일(집계 · 응답 · rt=2 결과 알림 sgn_man.post)은 DB 를 쓰지 않고, rt=2 의 알릴 곳은
 * 확인 응답 전에 푼다(nonblocking.accept).
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 정산기가 일찍 반납한 뒤 응답할 때 또 반납   → 반납 2번(풀이 남이 빌린 커넥션을 빼앗는다)
 *   - 반납한 뒤 request.db_connection 을 남김      → 반납한 커넥션에 질의할 수 있다
 *   - fopt.check 가 멤버 요청 뒤에 반납            → 순서 기록에서 run 이 release 앞
 *   - fopt.check 가 질의 전에 반납                 → 순서 기록에서 release 가 질의 앞
 *   - run_fanout 이 반납 함수를 넘기지 않음         → fopt.check 가 받은 인자가 정산기의 것이 아니다
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
global.NOPRINT = 'true';
const settle_mod = require('../mobius/http/settle');

// ── 정산기 ────────────────────────────────────────────────────────────────

function settler(connection) {
    const log = [];
    const request = { query: {}, db_connection: connection };
    const on_error = (req, res, code, finish) => { log.push(['respond', code]); finish(); };
    const release = (c) => log.push(['release', c.id]);
    return { log, request, s: settle_mod.make(request, {}, connection, on_error, release) };
}

test('release_now 는 한 번 반납하고 request 에서 커넥션을 뗀다 — 뒤의 응답은 다시 반납하지 않는다', function () {
    const { log, request, s } = settler({ id: 'c1' });
    s.release_now();
    assert.deepStrictEqual(log, [['release', 'c1']]);
    assert.strictEqual(request.db_connection, null);
    s.release_now();
    s.error('404-5');
    assert.deepStrictEqual(log, [['release', 'c1'], ['respond', '404-5']]);
});

test('정산이 끝난 뒤의 release_now 는 반납하지 않는다', function () {
    const { log, s } = settler({ id: 'c2' });
    s.error('403-5');
    s.release_now();
    assert.deepStrictEqual(log, [['respond', '403-5'], ['release', 'c2']]);
});

test('커넥션을 못 빌린 정산기(null)의 release_now 는 아무것도 하지 않는다', function () {
    const { log, s } = settler(null);
    s.release_now();
    s.error('500-5');
    assert.deepStrictEqual(log, [['respond', '500-5']]);
});

// ── fopt.check ────────────────────────────────────────────────────────────
// fopt.js 는 resource.js 를 끌어와 sgn_man 까지 연다 — require.cache 에 대역을 먼저 심는다.

const order = [];
let fail_at = null;
require.cache[require.resolve('../mobius/resource')] = { id: 'resource', loaded: true, exports: {} };
require.cache[require.resolve('../mobius/fanout')] = { id: 'fanout', loaded: true, exports: {
    route: (list) => list.map((ri) => ({ ri, hostname: 'localhost', port: 1 })),
    run: (req, targets, cb) => { order.push('run'); cb({ m: { fr: 'm', rsc: '2000' } }); }
} };
global.usecsebase = 'Mobius';
global.usecsebaseport = '7579';
global.make_internal_ri = (arr) => arr;
global.update_route = (conn, cse_poa, cb) => { order.push('update_route'); cb(fail_at === 'route' ? '500-1' : '200'); };
global.get_ri_list_sri = (req, list, out, i, cb) => {
    order.push('get_ri_list_sri');
    list.forEach((r, k) => { out[k] = r; });
    cb(fail_at === 'list' ? '500-1' : '200');
};
const fopt = require('../mobius/fopt');

function check(fail) {
    order.length = 0;
    fail_at = fail || null;
    const request = { headers: {}, db_connection: { id: 'c' } };
    let result = null;
    fopt.check(request, { mid: ['Mobius/ae/c0'] }, {}, (code, out) => { result = [code, out && out.rsc]; },
        () => order.push('release'));
    return { order: order.slice(), result };
}

test('fopt.check 는 질의 둘을 마친 뒤, 멤버 요청 전에 반납한다', function () {
    const r = check();
    assert.deepStrictEqual(r.order, ['update_route', 'get_ri_list_sri', 'release', 'run']);
    assert.deepStrictEqual(r.result, [null, 'OK']);
});

test('저장된 mid 에 문자열이 아닌 값이 있으면 그 멤버만 뺀다 — 목록을 풀 때도 보낼 때도', function () {
    order.length = 0; fail_at = null;
    let listed = null;
    const list_sri = global.get_ri_list_sri;
    global.get_ri_list_sri = (req, list, out, i, cb) => { listed = list.slice(); list_sri(req, list, out, i, cb); };
    const quiet = console.error; console.error = () => {};
    try { fopt.check({ headers: {}, db_connection: {} }, { ri: '/Mobius/g', mid: [123, 'Mobius/ae/c0', ['x'], null] }, {}, () => {}); }
    finally { console.error = quiet; global.get_ri_list_sri = list_sri; }
    assert.deepStrictEqual(listed, ['Mobius/ae/c0', 'Mobius/ae/c0']);   // 원값과 접은 값
});

test('질의가 실패하면 반납하지 않고 사유 코드를 올린다 — 반납은 정산기가 한다', function () {
    assert.deepStrictEqual(check('route'), { order: ['update_route'], result: ['500-1', undefined] });
    assert.deepStrictEqual(check('list'), { order: ['update_route', 'get_ri_list_sri'], result: ['500-1', undefined] });
});

// ── run_fanout 의 연결 ────────────────────────────────────────────────────

function app_fn(name) {
    const text = app_source.fn(name);
    const tmp = path.join(os.tmpdir(), 'mobius-fopt-release-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, text + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

test('run_fanout 은 정산기의 release_now 를 fopt.check 에 넘긴다 — 블로킹과 rt=2 모두', function () {
    const run_fanout = app_fn('run_fanout');
    global.check_request_query_rt = app_fn('check_request_query_rt');
    global.accept_nonblocking = app_fn('accept_nonblocking');
    global.nu_resolve = { resolve: function () {} };
    global.reply = { respond: function () {} };
    global.sgn_man = { post: function () {} };
    global.fanout = { read_path: () => [], members_acpi: (grp) => grp.macp };   // 권한 목록은 test/fopt-macp-fallback
    global.usecseid = '/Mobius2';
    global.check_grp = (req, cb) => cb('1', { ri: '/Mobius/g1', macp: [], cr: 'Cowner', mid: ['m'] });
    global.security = { check: (req, ty, macp, acc, cr, cb) => cb('1') };
    global.parse_body_format = (req, cb) => cb('200');
    global.nonblocking = { targets: require('../mobius/nonblocking').targets,
        accept: (req, run) => run() };

    [['3', {}], ['2', { 'x-m2m-rtu': 'http://n.test/x' }]].forEach(([rt, headers]) => {
        const log = [];
        const settle = { error: (c) => log.push(['error', c]), done: (c) => log.push(['done', c]),
            release_now: () => log.push(['release_now']) };
        global.fopt = { check: (req, grp, body, cb, release_db) => {
            release_db();
            cb(null, { rsc: 'OK' });
        } };
        run_fanout({ query: { rt }, headers, targetObject: { 'm2m:grp': { ty: 9, ri: '/Mobius/g1' } } }, {}, settle, '2', false);
        assert.deepStrictEqual(log, [['release_now'], ['done', null]], 'rt=' + rt);
    });
});
