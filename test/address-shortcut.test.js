/**
 * 구조 주소의 CSEBase 이름 자리 '-' (TS-0001 7.2 표 7.2-1 — 구조 CSE 상대 리소스 ID 에서 CSEBase 의 이름 대신 '-' 를 쓸 수
 * 있다. ATS f_useShortcutInResourceId, TC_CSE_GEN_{CRE,RET,UPD,DEL}_003_{CSR,SPR,ABS}).
 *
 * get_target_url 이 '/~/<cse-id>/' · '/_/<sp-id>/<cse-id>/' 를 '/' 로 접은 뒤 첫 조각이 '-' 면 CSEBase 이름으로 바꾼다.
 * 바꾸지 않으면 첫 조각 '-' 를 sri 로 보고 '/-/ae/cnt' 를 찾아 404-3(CSEBase was not found)이었다(2026-12-18 ATS 시험기).
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - '-' 를 바꾸지 않음                → ri '/-/ae/cnt', sri '-'
 *   - 첫 조각이 아닌 '-' 도 바꿈        → 이름이 '-' 인 자식 '/Mobius/ae/-' 가 '/Mobius/ae/Mobius' 가 된다
 *   - '-' 로 시작하는 조각을 글자로 바꿈 → 비구조 id '-abc' 가 'Mobiusabc' 가 된다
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
    const tmp = path.join(os.tmpdir(), 'mobius-addr-shortcut-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

global.url = require('node:url');
global.usespid = '//sp.test';
global.usecsebase = 'Mobius';
const get_target_url = app_fn('get_target_url');

function target(method, u) {
    const out = { ri: null, sri: null, option: null };
    const request = { method: method, url: u, headers: {}, query: {} };
    global.get_resource_from_url = (conn, ri, sri, option) => { out.ri = ri; out.sri = sri; out.option = option; };
    get_target_url(request, {}, () => {});
    out.absolute_url = request.absolute_url;
    return out;
}

test("CSE 상대 · SP 상대 · 절대의 구조 주소에서 첫 조각 '-' 는 CSEBase 이름이다", function () {
    ['/-/ae/cnt', '/~/Mobius2/-/ae/cnt', '/_/sp.test/Mobius2/-/ae/cnt'].forEach((u) => {
        assert.deepStrictEqual(target('GET', u), { ri: '/Mobius/ae/cnt', sri: null, option: '', absolute_url: '/Mobius/ae/cnt' }, u);
    });
});

test("CSEBase 자신 · 쿼리 · 가상 리소스 · fanOutPoint 도 같다", function () {
    assert.deepStrictEqual(target('GET', '/-'), { ri: '/Mobius', sri: null, option: '', absolute_url: '/Mobius' });
    assert.deepStrictEqual(target('GET', '/-?fu=1&ty=3'), { ri: '/Mobius', sri: null, option: '', absolute_url: '/Mobius?fu=1&ty=3' });
    assert.deepStrictEqual(target('GET', '/-/ae/cnt?rcn=1'), { ri: '/Mobius/ae/cnt', sri: null, option: '', absolute_url: '/Mobius/ae/cnt?rcn=1' });
    assert.deepStrictEqual(target('GET', '/-/ae/cnt/la'), { ri: '/Mobius/ae/cnt', sri: null, option: '/latest', absolute_url: '/Mobius/ae/cnt/la' });
    assert.deepStrictEqual(target('POST', '/-/ae/g/fopt'), { ri: '/Mobius/ae/g', sri: null, option: '/fopt', absolute_url: '/Mobius/ae/g/fopt' });
});

test("첫 조각이 아닌 '-' 와 '-' 로 시작하는 id 는 그대로다", function () {
    assert.deepStrictEqual(target('GET', '/Mobius/ae/-'), { ri: '/Mobius/ae/-', sri: null, option: '', absolute_url: '/Mobius/ae/-' });
    assert.deepStrictEqual(target('GET', '/-abc'), { ri: '/-abc', sri: '-abc', option: '', absolute_url: '/-abc' });
    assert.deepStrictEqual(target('GET', '/~/Mobius2/-abc'), { ri: '/-abc', sri: '-abc', option: '', absolute_url: '/-abc' });
});
