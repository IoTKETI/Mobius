/**
 * 가상 리소스(la · latest · ol · oldest · fopt) 뒤에 쿼리가 붙어도 가상 리소스로 알아본다.
 *
 * get_target_url 이 마지막 경로 조각을 쿼리째 비교해서 'la?rcn=1' · 'fopt?rt=2' 를 알아보지
 * 못했다 — 그 경로를 리소스 이름으로 찾아 404 였다(2026-12-16 로컬 서버 실측: GET …/c/la 200,
 * GET …/c/la?rcn=1 404). fanOutPoint 의 rt(test/fopt-rt.test.js)도 이 때문에 닿지 않았다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 마지막 조각을 쿼리째 비교함 → la?rcn=1 의 option 이 '' 이고 ri 에 '/la' 가 남는다
 *   - 쿼리를 떼면서 ri 계산을 바꿈 → ri 가 컨테이너 경로가 아니다
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-vrq-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

global.url = require('node:url');
global.usespid = '//sp.test';
global.usecsebase = 'Mobius';
const get_target_url = app_fn('get_target_url');

// 대상 조회 앞까지만 본다 — get_resource_from_url 에 무엇을 넘기는가.
function target(method, u) {
    const out = { code: null, ri: null, option: null };
    global.get_resource_from_url = (conn, ri, sri, option) => { out.ri = ri; out.option = option; };
    get_target_url({ method: method, url: u, headers: {}, query: {} }, {}, (code) => { out.code = code; });
    return out;
}

test('쿼리가 붙은 la · latest · ol · oldest 를 가상 리소스로 알아본다', function () {
    [['/Mobius/ae/c/la?rcn=1', '/latest'], ['/Mobius/ae/c/latest?rcn=1', '/latest'],
     ['/Mobius/ae/c/ol?rcn=1', '/oldest'], ['/Mobius/ae/c/oldest?rcn=1&x=2', '/oldest']].forEach(([u, opt]) => {
        const got = target('GET', u);
        assert.deepStrictEqual(got, { code: null, ri: '/Mobius/ae/c', option: opt }, u);
    });
});

test('쿼리가 붙은 fopt 를 fanOutPoint 로 알아본다', function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/g/fopt?rt=2'), { code: null, ri: '/Mobius/ae/g', option: '/fopt' });
    assert.deepStrictEqual(target('POST', '/Mobius/ae/g/fopt?rt=2&rcn=1'), { code: null, ri: '/Mobius/ae/g', option: '/fopt' });
});

test('쿼리 없는 주소와 일반 리소스는 그대로다', function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/c/la'), { code: null, ri: '/Mobius/ae/c', option: '/latest' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/g/fopt'), { code: null, ri: '/Mobius/ae/g', option: '/fopt' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/c?rcn=1'), { code: null, ri: '/Mobius/ae/c', option: '' });
    assert.deepStrictEqual(target('GET', '/Mobius/ae/lamp?rcn=1'), { code: null, ri: '/Mobius/ae/lamp', option: '' });
});

test('쿼리가 붙어도 la · ol 에 POST·PUT 은 405 다', function () {
    assert.strictEqual(target('POST', '/Mobius/ae/c/la?rcn=1').code, '405-13');
    assert.strictEqual(target('PUT', '/Mobius/ae/c/ol?rcn=1').code, '405-14');
});
