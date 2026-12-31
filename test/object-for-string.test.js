/**
 * 문자열이 올 자리에 객체나 목록을 보내도 워커가 죽지 않는다.
 *
 * 본문의 {"rn":{"toString":1}} 처럼 toString 이라는 값을 가진 객체는 문자열로 바꾸는 순간 던진다
 * (Cannot convert object to primitive value). 요청 처리는 DB 콜백 안이라 그대로 워커가 죽는다. toString 이 없어도
 * cnf 는 split, cnd 는 includes 를 불러 죽었고, 목록은 mysql2 가 값 여러 개로 펼쳐 500 이었다
 * (2026-12-31 실측: 요청 4,150건에 워커가 143번 죽고 500 이 38건).
 *
 * 그래서 모양은 입구(request_body.parse_body_format)가 본다. 아래 첫 시험이 속성 목록(attr_lists) 전부를 훑으므로,
 * 새 속성을 더하면서 어느 검사에도 넣지 않으면 여기서 실패한다.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const M = (n) => path.join(__dirname, '..', 'mobius', n);
process.env.MOBIUS_SQLITE_PATH = path.join(os.tmpdir(), 'mobius-object-for-string-' + process.pid + '.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite'; global.usesuperuser = 'Ssuper';
global.allowed_ae_ids = []; global.allowed_app_ids = [];

const attr_lists = require(M('attr_lists.js'));
const request_body = require(M('http/request_body.js'));
const acp = require(M('acp.js'));
const et_rules = require(M('et_rules.js'));
const schedule_entry = require(M('schedule_entry.js'));
const security = require(M('security.js'));
const reason = require(M('reason.js'));

// 본문을 입구에 넣고 나온 코드 하나
function parse(rootnm, attr, value, method) {
    const root = rootnm.indexOf('hd_') === 0 ? rootnm.replace('hd_', 'hd:') : 'm2m:' + rootnm;
    const request = { method: method || 'POST', headers: {}, query: {}, body: JSON.stringify({ [root]: { [attr]: value } }) };
    const codes = [];
    request_body.parse_body_format(request, (c) => { codes.push(c); });
    assert.strictEqual(codes.length, 1, rootnm + '.' + attr + ' 콜백 ' + codes.length + '번');
    return codes[0];
}

const SHADOW = { toString: 1 };

// 객체를 받는 자리 — 까닭이 있는 것만 적는다
const TAKES_OBJECT = {
    con: '아무 타입이나 담는다(con_value)',
    gta: 'anyType — JSON 으로 저장한다',
    bn: '객체(batchNotify) — JSON 으로 저장한다', rl: '객체(rateLimit) — JSON 으로 저장한다',
    esi: '객체', ape: '객체', spty: '객체', nar: '객체', conr: '객체',
    enc: '객체 — 안은 sub_enc 가 본다',
    pv: '객체 — 안은 acp.validate_privileges 가 본다', pvs: 'pv 와 같다',
    cr: '받지만 쓰지 않는다 — 생성자는 요청자다',
    et: '뒤 단계(et_rules)가 400-80 으로 거절한다'
};
// mgmtObj(ty 13)는 HTTP 로 만들 수 없다 — 이 타입들만의 속성은 입구까지 오지 못한다
const NOT_REACHABLE = ['fwr', 'bat', 'dvi', 'dvc', 'rbo'];

function settable(t) {
    return Array.from(new Set([].concat(attr_lists.create_m_attr_list[t] || [], attr_lists.create_opt_attr_list[t] || [],
        attr_lists.update_opt_attr_list[t] || [])));
}
const TYPES = Object.keys(attr_lists.create_opt_attr_list).filter((t) => NOT_REACHABLE.indexOf(t) === -1);

test('입구 — 클라이언트가 보낼 수 있는 모든 속성: 객체를 받는 자리가 아니면 객체를 거절한다', function () {
    const passed = [];
    TYPES.forEach((t) => {
        settable(t).forEach((a) => {
            ['POST', 'PUT'].forEach((m) => {
                if (!TAKES_OBJECT[a] && parse(t, a, SHADOW, m) === '200') { passed.push(m + ' ' + t + '.' + a); }
            });
        });
    });
    assert.deepStrictEqual(passed, []);
    assert.strictEqual(et_rules.for_create(SHADOW).code, '400-80');
    assert.strictEqual(et_rules.for_update(SHADOW).code, '400-80');
});

// 문자열 하나인 속성(타입별). 값은 규격(TS-0004 V3.11.2)의 타입이 문자열인 것 — lou 는 규격이 duration 의 목록이지만
// 저장 컬럼이 문자열 하나라 목록을 담지 못한다(배포 lcp 0건, 2026-12-31).
const STRINGS = [
    ['cnt', 'rn'], ['cin', 'rn'], ['ae', 'rn'], ['hd_bat', 'rn'],
    ['cin', 'cnf'],
    ['sub', 'gpi'], ['sub', 'su'],
    ['grp', 'gn'],
    ['ae', 'api'], ['ae', 'apn'],
    ['csr', 'cb'], ['csr', 'csi'], ['csr', 'tri'],
    ['lcp', 'lou'], ['lcp', 'lot'], ['lcp', 'lor'], ['lcp', 'lon'],
    ['nod', 'ni'], ['nod', 'hcl'], ['nod', 'mgca'],
    ['smd', 'dcrp'], ['smd', 'dsp'], ['smd', 'soe'],
    ['fcnt', 'cnd'], ['hd_bat', 'cnd']
];

test('입구 — 문자열 속성: 객체 · 목록은 400-77, 문자열과 null 은 통과한다', function () {
    STRINGS.forEach(([t, a]) => {
        [SHADOW, {}, { x: 1 }, [], ['x'], [[]], [SHADOW]].forEach((v) => {
            ['POST', 'PUT'].forEach((m) => {
                assert.strictEqual(parse(t, a, v, m), '400-77', m + ' ' + t + '.' + a + ' = ' + JSON.stringify(v));
            });
        });
        ['x', '', null, 5].forEach((v) => {
            assert.strictEqual(parse(t, a, v), '200', t + '.' + a + ' = ' + JSON.stringify(v));
        });
    });
});

test('입구 — 옛 xml 모양의 $ 안에 든 rn 도 같은 검사를 받는다', function () {
    const request = { method: 'POST', headers: {}, query: {}, body: '{"m2m:cnt":{"$":{"rn":{"toString":1}}}}' };
    const codes = [];
    request_body.parse_body_format(request, (c) => { codes.push(c); });
    assert.deepStrictEqual(codes, ['400-77']);
});

test('400-77 의 문구가 막는 속성을 모두 적는다', function () {
    const names = reason.REASON['400-77'].msg.match(/[A-Za-z0-9]+/g);
    STRINGS.forEach(([, a]) => { assert.ok(names.indexOf(a) !== -1, a + ' 가 문구에 없다'); });
});

// ── ACP 안쪽 ──
const rule = (acco) => ({ acr: [{ acor: ['all'], acop: 63, acco: [acco] }] });

test('actw 의 원소가 문자열이 아니면 400-59 다', function () {
    [SHADOW, {}, [SHADOW], [], 1, null, true].forEach((v) => {
        assert.strictEqual(schedule_entry.parse(v), null, JSON.stringify(v));
        ['pv', 'pvs'].forEach((side) => {
            assert.strictEqual(acp.validate_privileges(rule({ actw: [v] }), side).code, '400-59', side + ' ' + JSON.stringify(v));
        });
    });
    assert.strictEqual(acp.validate_privileges(rule({ actw: ['* * * * * * *'] }), 'pv').code, null);
});

test('이미 저장된 actw 가 문자열이 아니면 그 창은 열리지 않는다 — 던지지 않는다', function () {
    [SHADOW, {}, 1].forEach((v) => { assert.strictEqual(security._actw_allows([v]), false, JSON.stringify(v)); });
});

// 받아 두면 그 ACP 가 붙은 리소스를 읽을 때마다 500 이었다(security.acip_allows 의 비교가 던진다)
test('acip 의 ipv4 · ipv6 원소가 문자열이 아니면 400-90 이다', function () {
    ['ipv4', 'ipv6'].forEach((k) => {
        [SHADOW, {}, [SHADOW], [], 1, null].forEach((v) => {
            ['pv', 'pvs'].forEach((side) => {
                const r = acp.validate_privileges(rule({ acip: { [k]: ['10.0.0.7', v] } }), side);
                assert.deepStrictEqual([r.code, r.path], ['400-90', side + '.acr[0].acco[0].acip.' + k + '[1]'], JSON.stringify(v));
            });
        });
        assert.strictEqual(acp.validate_privileges(rule({ acip: { [k]: ['10.0.0.7'] } }), 'pv').code, null);
        assert.strictEqual(acp.validate_privileges(rule({ acip: { [k]: [] } }), 'pv').code, null);
        // 목록 자체가 null 이면 평가가 제한 없음으로 읽으므로 받지 않는다(test/acp-validate)
        assert.strictEqual(acp.validate_privileges(rule({ acip: { [k]: null } }), 'pv').code, '400-90');
    });
});
