'use strict';
/*
 * Release 3 의 CE_REG 시험 — IN 프로파일에는 없다. AE 의 요청자는 cases/reg.js 처럼 ATS 그대로 헤더 없음(aeIdStem omit)이다.
 *
 * REG_CRE_012_AE_{NL,OR}   선택 속성 nl · or 을 준 AE 등록 → 2001 (ATS 는 응답 본문을 보지 않는다)
 * REG_RET_004_{NL,CSZ}     nl · csz 를 준 AE 를 자기가 조회 → 2000 · 필수 속성과 그 속성이 있다
 *
 * REG_CRE_027(IUT 가 다른 CSE 에 등록한다)은 옮기지 않았다 — decisions.js.
 */
var M = require('../../lib/match');
var T = require('../../lib/templates');

var cases = [];

// ATS 는 nl 에 시험기의 주소를 넣는다(f_getLocalPoA)
function value_of(t, attr) {
    if (attr === 'nl') { return t.recv.url('atsnode'); }
    return { or: 'MyOntologyRef', csz: ['application/xml'] }[attr];
}

[['NL', 'nl'], ['OR', 'or']].forEach(function (x) {
    cases.push({
        id: 'TC_CSE_REG_CRE_012_AE_' + x[0],
        run: async function (t) {
            var attrs = {}; attrs[x[1]] = value_of(t, x[1]);
            var r = await t.create(null, 'ae', { fr: null, attrs: attrs });
            t.expect_rsc(r, 2001);
        }
    });
});

[['NL', 'nl'], ['CSZ', 'csz']].forEach(function (x) {
    cases.push({
        id: 'TC_CSE_REG_RET_004_' + x[0],
        run: async function (t) {
            var attrs = {}; attrs[x[1]] = value_of(t, x[1]);
            var ae = await t.register_ae({ fr: null, attrs: attrs });
            var r = await t.retrieve(ae);
            t.expect_rsc(r, 2000);
            var want = Object.assign({}, T.TYPES.ae.must); want[x[1]] = M.ANY;
            t.expect_body(r, { 'm2m:ae': want });
        }
    });
});

module.exports = cases;
