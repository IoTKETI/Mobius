'use strict';
/*
 * CE_GEN_00002 · 생성의 결과 내용(rcn). ATS f_CSE_DMR_CRE_015 · 016 · 017 · 019 · 020.
 *   AE 를 등록하고(구독이면 AE2 와 ACP 앞준비도), AE 아래에 그 타입을 rcn 을 달아 만든다.
 *   015 rcn=0  2001 · 본문 없음
 *   016 rcn=2  2001 · m2m:uri 가 구조 주소
 *   017 rcn=3  2001 · m2m:rce 에 리소스와 구조 주소 uri
 *   019 rcn=1  2001 · 리소스(rc1 템플릿의 필수 속성)
 *   020 rcn=9  2001 · 바뀐 속성만 — 요청에 준 속성(rn, 타입별 아래 표)은 없어야 한다
 */
var M = require('../lib/match');
var T = require('../lib/templates');

var TYPES = { CNT: 'cnt', GRP: 'grp', ACP: 'acp', SUB: 'sub', PCH: 'pch' };

// 020 에서 응답에 없어야 하는 것(요청이 준 값) · 있어도 되는 것 — ATS TC 의 v_contentResponse 수정
var RC9 = {
    cnt: { rn: M.ABSENT },
    grp: { rn: M.ABSENT, mnm: M.ABSENT, mid: undefined },
    acp: { rn: M.ABSENT, pv: M.ABSENT, pvs: M.ABSENT },
    sub: { rn: M.ABSENT, nu: M.ABSENT },
    pch: { rn: M.ABSENT }
};

function rc9_pattern(type) {
    var p = Object.assign({}, T.TYPES[type].must);
    var mod = RC9[type];
    Object.keys(mod).forEach(function (k) { if (mod[k] === undefined) { delete p[k]; } else { p[k] = mod[k]; } });
    return p;
}

async function make(t, type, rcn) {
    var ae = await t.register_ae();
    var opts = { rcn: rcn };
    if (type === 'sub') {
        var ae2 = await t.subscription_preamble();
        opts.attrs = { nu: [t.addr(ae2)] };
    }
    return t.create(ae, type, opts);
}

var cases = [];
Object.keys(TYPES).forEach(function (sfx) {
    var type = TYPES[sfx];
    var root = T.TYPES[type].root;
    cases.push({
        id: 'TC_CSE_DMR_CRE_015_' + sfx,
        run: async function (t) {
            var r = await make(t, type, 0);
            t.expect_rsc(r, 2001);
            t.expect_no_body(r);
        }
    });
    cases.push({
        id: 'TC_CSE_DMR_CRE_016_' + sfx,
        run: async function (t) {
            var r = await make(t, type, 2);
            t.expect_rsc(r, 2001);
            t.expect_body(r, { 'm2m:uri': M.is.structured });
        }
    });
    cases.push({
        id: 'TC_CSE_DMR_CRE_017_' + sfx,
        run: async function (t) {
            var r = await make(t, type, 3);
            t.expect_rsc(r, 2001);
            var rce = {}; rce[root] = M.ANY; rce.uri = M.is.structured;
            t.expect_body(r, { 'm2m:rce': rce });
        }
    });
    cases.push({
        id: 'TC_CSE_DMR_CRE_019_' + sfx,
        run: async function (t) {
            var r = await make(t, type, 1);
            t.expect_rsc(r, 2001);
            var p = {}; p[root] = T.TYPES[type].must;
            t.expect_body(r, p);
        }
    });
    cases.push({
        id: 'TC_CSE_DMR_CRE_020_' + sfx,
        run: async function (t) {
            var r = await make(t, type, 9);
            t.expect_rsc(r, 2001);
            var p = {}; p[root] = rc9_pattern(type);
            t.expect_body(r, p);
        }
    });
});

module.exports = cases;
