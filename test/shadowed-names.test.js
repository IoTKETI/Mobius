/**
 * 클라이언트가 보낸 객체에 hasOwnProperty 라는 이름이 있어도 워커가 죽지 않는다.
 *
 * 보낸 객체에 obj.hasOwnProperty('acr') 를 부르면, 그 안에 "hasOwnProperty" 라는 값이 있을 때 함수가 가려져
 * TypeError 다. 요청 처리는 DB 콜백 안이라 그대로 워커가 죽는다 — GET /Mobius?hasOwnProperty=1 은 인증도 필요 없었다
 * (2026-12-30 실측: 쿼리 · ACP 의 pv/규칙/acco/acip · 그룹 mid 가 죽고, 구독 bn 은 500).
 * 기준은 하나다 — 그런 이름은 이 CSE 가 모르는 다른 이름('zzz')과 똑같이 다룬다.
 *
 * 코어 전체에 obj.hasOwnProperty( 를 다시 쓰지 못하게 하는 것은 test/core-invariants.test.js 다.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const M = (n) => path.join(__dirname, '..', 'mobius', n);
process.env.MOBIUS_SQLITE_PATH = path.join(os.tmpdir(), 'mobius-shadowed-names-' + process.pid + '.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite'; global.usesuperuser = 'Ssuper';
global.allowed_ae_ids = []; global.allowed_app_ids = [];

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

require(M('resource.js'));   // global.ty_list
const acp = require(M('acp.js'));
require(M('grp.js'));        // global.remove_duplicated_mid
const security = require(M('security.js'));
const responder = require(M('responder.js'));
const request_check = require(M('http/request_check.js'));
const request_body = require(M('http/request_body.js'));

const UNKNOWN = 'zzz';
const NAMES = ['hasOwnProperty'];
const plus = (o, name) => Object.assign({}, o, { [name]: 1 });

test('쿼리 — 헤더 검사를 통과하고 기본값(fu · rcn · rt)이 채워진다', function () {
    function run(name) {
        const request = { method: 'GET', headers: { 'x-m2m-ri': '1', 'x-m2m-origin': 'Ca' }, query: { [name]: '1' } };
        const codes = [];
        request_check.check_xm2m_headers(request, (c) => { codes.push(c); });
        return { codes: codes, fu: request.query.fu, rcn: request.query.rcn, rt: request.query.rt };
    }
    assert.deepStrictEqual(run(UNKNOWN), { codes: ['200'], fu: 2, rcn: 1, rt: 3 });
    NAMES.forEach((n) => { assert.deepStrictEqual(run(n), run(UNKNOWN), n); });
});

const RULE = { acor: ['Ca'], acop: 63 };
// pv 안의 네 자리 — pv 자신 · 규칙 · acco 원소 · acip
const PV = {
    'pv': (n) => plus({ acr: [RULE] }, n),
    '규칙': (n) => ({ acr: [plus(RULE, n)] }),
    'acco': (n) => ({ acr: [Object.assign({}, RULE, { acco: [plus({ acip: { ipv4: ['10.0.0.7'] } }, n)] })] }),
    'acip': (n) => ({ acr: [Object.assign({}, RULE, { acco: [{ acip: plus({ ipv4: ['10.0.0.7'] }, n) }] })] })
};

Object.keys(PV).forEach((where) => {
    test('ACP 쓰기 — ' + where + ' 안의 이름: 본문 형식 검사와 권한 검사', function () {
        function run(name) {
            const pv = PV[where](name);
            const request = { method: 'POST', body: JSON.stringify({ 'm2m:acp': { pv: pv, pvs: { acr: [RULE] } } }), headers: {}, query: {} };
            const codes = [];
            request_body.parse_body_format(request, (c) => { codes.push(c); });
            return { format: codes, privileges: acp.validate_privileges(pv, 'pv').code };
        }
        // 규칙 · acco · acip 은 규격에 있는 이름만 받는다 — 다른 이름이 있으면 평가가 그 조건을 없는 것으로 읽을 수 있다
        const code = { 'pv': null, '규칙': '400-91', 'acco': '400-91', 'acip': '400-90' }[where];
        assert.deepStrictEqual(run(UNKNOWN), { format: ['200'], privileges: code });
        NAMES.forEach((n) => { assert.deepStrictEqual(run(n), run(UNKNOWN), n); });
    });

    test('저장된 ACP 읽기 — ' + where + ' 안의 이름: 허용과 거부가 그대로다', function () {
        function run(name, from, ip) {
            const rows = [{ ri: '/Mobius/acp1', pv: JSON.stringify(PV[where](name)), pvs: '{}' }];
            const request = { fr: from, remote_address: ip, headers: {}, query: {} };
            return security._evaluate_acp_rows(rows, request, 'Ccr', '2', 'pv', 'no_acr_cr');
        }
        const allowed = run(UNKNOWN, 'Ca', '10.0.0.7'), denied = run(UNKNOWN, 'Cb', '10.0.0.7');
        assert.notDeepStrictEqual(allowed, denied, '대조가 되지 않는다');
        NAMES.forEach((n) => {
            assert.deepStrictEqual(run(n, 'Ca', '10.0.0.7'), allowed, n);
            assert.deepStrictEqual(run(n, 'Cb', '10.0.0.7'), denied, n);
        });
    });
});

test('그룹 — 멤버 목록의 중복 제거', function () {
    NAMES.forEach((n) => { assert.deepStrictEqual(global.remove_duplicated_mid([n, 'Mobius/a', 'Mobius/a']), [n, 'Mobius/a']); });
});

test('응답 정규화 — 객체 속성(구독 bn) 안의 이름은 그대로 나간다', function () {
    NAMES.concat([UNKNOWN]).forEach((n) => {
        const body = { 'm2m:sub': { rn: 's', ty: 23, bn: { [n]: 1 } } };
        responder.typeCheckforJson(body['m2m:sub']);
        responder.typeCheckforJson2(body);
        assert.deepStrictEqual(Object.keys(body['m2m:sub'].bn), [n]);
    });
});
