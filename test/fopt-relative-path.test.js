/**
 * fanOutPoint 뒤의 상대 경로 — <group>/fopt/<relative path> (TS-0001 10.2.7.6, ATS TC_CSE_GMG_RET_001).
 *
 * 그룹의 fanOutPoint 에 상대 경로를 붙이면 멤버마다 <member>/<relative path> 로 보낸다. ATS 는
 * <group>/fopt/la 를 조회해 멤버 컨테이너 둘의 최신 cin 이 집계(m2m:agr)로 오는지 본다.
 *
 * get_target_url 이 마지막 조각이 'fopt' 일 때만 fanOutPoint 로 보아, /g/fopt/la 는 '/g/fopt' 의 la 로,
 * /g/fopt/c1 은 그 경로의 리소스로 찾아 404 였다(2026-12-16 확인). 멤버에게 붙일 접미(member_suffix)는
 * 이미 '/fopt' 뒤를 그대로 넘긴다 — 그 앞의 주소 해석이 막혀 닿지 않았다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 마지막 조각만 'fopt' 로 봄            → /g/fopt/la 가 option '/latest', ri '/g/fopt'
 *   - 'fopt' 를 조각이 아니라 글자로 찾음   → 이름이 fopt 로 시작하는 그룹(foptg)의 주소·접미가 잘린다
 *   - 가상 리소스 la·ol 을 fopt 보다 먼저 봄 → /g/fopt/la 에 POST 가 405-13 (멤버가 답할 일이다)
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const fanout = require('../mobius/fanout');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-fopt-rel-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

global.url = require('node:url');
global.usespid = '//sp.test';
global.usecsebase = 'Mobius';
const get_target_url = app_fn('get_target_url');

// 대상 조회 앞까지만 본다 — get_resource_from_url 에 무엇을 넘기는가.
function target(method, u) {
    const out = { code: null, ri: null, sri: null, option: null };
    global.get_resource_from_url = (conn, ri, sri, option) => { out.ri = ri; out.sri = sri; out.option = option; };
    get_target_url({ method: method, url: u, headers: {}, query: {} }, {}, (code) => { out.code = code; });
    return out;
}

test('<group>/fopt/<상대 경로> 의 대상은 그룹이고 fanOutPoint 로 간다', function () {
    ['/Mobius/ae/g/fopt/la', '/Mobius/ae/g/fopt/ol', '/Mobius/ae/g/fopt/c1',
     '/Mobius/ae/g/fopt/c1/la?rcn=1', '/Mobius/ae/g/fopt/la?rt=2'].forEach((u) => {
        assert.deepStrictEqual(target('GET', u), { code: null, ri: '/Mobius/ae/g', sri: null, option: '/fopt' }, u);
    });
});

test('상대 경로가 la · ol 이어도 메서드로 거르지 않는다 — 멤버마다 그 멤버가 답한다', function () {
    ['POST', 'PUT', 'DELETE'].forEach((m) => {
        assert.deepStrictEqual(target(m, '/Mobius/ae/g/fopt/la'), { code: null, ri: '/Mobius/ae/g', sri: null, option: '/fopt' }, m + ' la');
        assert.deepStrictEqual(target(m, '/Mobius/ae/g/fopt/ol'), { code: null, ri: '/Mobius/ae/g', sri: null, option: '/fopt' }, m + ' ol');
    });
});

test('비구조 주소와 SP 상대 주소의 그룹도 같다', function () {
    assert.deepStrictEqual(target('GET', '/9-20261218abc/fopt/la'), { code: null, ri: '/9-20261218abc', sri: '9-20261218abc', option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/~/Mobius2/9-20261218abc/fopt/c1/la'), { code: null, ri: '/9-20261218abc', sri: '9-20261218abc', option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/_/sp.test/Mobius2/Mobius/ae/g/fopt/la'), { code: null, ri: '/Mobius/ae/g', sri: null, option: '/fopt' });
});

test('fopt 는 조각 단위로 본다 — 이름이 fopt 로 시작하는 리소스는 일반 리소스다', function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/foptg/fopt'), { code: null, ri: '/Mobius/ae/foptg', sri: null, option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/foptg/fopt/la'), { code: null, ri: '/Mobius/ae/foptg', sri: null, option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/foptg'), { code: null, ri: '/Mobius/ae/foptg', sri: null, option: '' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/foptg/la'), { code: null, ri: '/Mobius/ae/foptg', sri: null, option: '/latest' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/c/xfopt'), { code: null, ri: '/Mobius/ae/c/xfopt', sri: null, option: '' });
});

test('상대 경로 없는 fopt 와 일반 가상 리소스는 그대로다', function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/g/fopt'), { code: null, ri: '/Mobius/ae/g', sri: null, option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/Mobius/fopt'), { code: null, ri: '/Mobius', sri: null, option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/c/la'), { code: null, ri: '/Mobius/ae/c', sri: null, option: '/latest' });
    assert.strictEqual(target('POST', '/Mobius/ae/c/la').code, '405-13');
});

test('쿼리 값 안의 /fopt 는 경로가 아니다', function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/c?lbl=x/fopt/y'), { code: null, ri: '/Mobius/ae/c', sri: null, option: '' });
});

test('member_suffix — fopt 조각 뒤를 멤버에 붙인다(이름이 fopt 로 시작하는 그룹도)', function () {
    const cases = [
        ['/Mobius/g1/fopt/la', '/la'],
        ['/Mobius/g1/fopt/c1/la?rt=2&rcn=1', '/c1/la?rcn=1'],
        ['/Mobius/foptg/fopt/la', '/la'],
        ['/Mobius/foptg/fopt', ''],
        ['/Mobius/foptg/fopt?rcn=1', '?rcn=1'],
        ['/~/Mobius2/9-abc/fopt/la', '/la'],
        ['/Mobius/g1/fopt?lbl=x/fopt/y', '?lbl=x/fopt/y']
    ];
    cases.forEach(([u, want]) => assert.strictEqual(fanout.member_suffix(u), want, u));
});
