'use strict';
/*
 * 리소스 타입 표 — ATS 의 m_create*Base(보내는 본문)와 mw_content*Base(받은 본문에 있어야 하는 속성)를 옮겼다.
 *
 *   ty    리소스 타입 번호
 *   root  본문의 최상위 키
 *   base  생성 본문의 기본값. ctx = { parent(부모 기록), tester } — 부모가 있어야 정해지는 값(grp mid 등)을 채운다
 *   must  rcn=1 응답에 있어야 하는 속성(mw_content*Base 의 '?')
 *
 * ATS 는 rn 을 늘 보낸다(c_default*ResourceName). 여기서는 실행마다 겹치지 않게 tester 가 rn 을 붙인다.
 */
var M = require('./match');

var COMMON = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'et'];

// semanticDescriptor 의 dsp(xs:base64Binary) — RDF/XML 한 문장. ATS 의 c_validDescriptor 는 받은 소스에 정의가 없다
var RDF = Buffer.from('<?xml version="1.0"?>'
    + '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:ex="http://example.org/ats#">'
    + '<rdf:Description rdf:about="http://example.org/ats#thing"><ex:name>ats</ex:name></rdf:Description>'
    + '</rdf:RDF>').toString('base64');

function must(list) {
    var o = {};
    list.forEach(function (k) { o[k] = M.ANY; });
    return o;
}

var TYPES = {
    acp: {
        ty: 1, root: 'm2m:acp',
        base: function () {
            return { pv: { acr: [{ acor: ['all'], acop: 63 }] }, pvs: { acr: [{ acor: ['all'], acop: 63 }] } };
        },
        must: must(COMMON.concat(['pv', 'pvs']))
    },
    ae: {
        ty: 2, root: 'm2m:ae',
        base: function () { return { api: 'NMyApp1Id', rr: false, srv: ['1', '2', '2a', '3'] }; },
        must: must(COMMON.concat(['api', 'aei', 'rr', 'srv']))
    },
    cnt: {
        ty: 3, root: 'm2m:cnt',
        base: function () { return {}; },
        must: must(COMMON.concat(['st', 'cni', 'cbs']))
    },
    cin: {
        ty: 4, root: 'm2m:cin',
        base: function () { return { cnf: 'application/text:1', con: 'AnyValue' }; },
        must: must(COMMON.concat(['st', 'cs', 'con']))
    },
    // ATS mw_contentCSEBaseBase 의 M: rn ty ri ct lt csi srt poa srv
    cb: { ty: 5, root: 'm2m:cb', base: null, must: must(['rn', 'ty', 'ri', 'ct', 'lt', 'csi', 'srt', 'poa', 'srv']) },
    grp: {
        ty: 9, root: 'm2m:grp',
        // ATS f_getCreateRequestPrimitive: mid 가 기본값이면 부모의 resourceID 하나(부모가 CSEBase 면 빈 목록)
        base: function (ctx) {
            return { mnm: 1, mid: ctx.parent ? [ctx.tester.ri(ctx.parent)] : [] };
        },
        must: must(COMMON.concat(['mt', 'cnm', 'mnm', 'mid']))
    },
    // m_createLocationPolicyBase — los 1(Network based) 만 필수
    lcp: { ty: 10, root: 'm2m:lcp', base: function () { return { los: 1 }; }, must: must(COMMON.concat(['los'])) },
    pch: { ty: 15, root: 'm2m:pch', base: function () { return {}; }, must: must(COMMON) },
    // ATS mw_contentRemoteCSEBase 의 M: 공통 + cb csi rr srv (cst 는 O)
    csr: { ty: 16, root: 'm2m:csr', base: null, must: must(COMMON.concat(['cb', 'csi', 'rr', 'srv'])) },
    sub: {
        ty: 23, root: 'm2m:sub',
        // ATS: nu 가 기본값이면 요청자(AE) 의 주소. 구독 시험은 앞준비가 AE2 의 주소로 바꾼다(t.subscription_preamble)
        base: function (ctx) { return { nu: [ctx.tester.addr(ctx.tester.owner_ae(ctx.parent))] }; },
        must: must(COMMON.concat(['nu']))
    },
    // m_createSemanticDescriptorBase — dcrp 는 ATS 의 int4
    smd: { ty: 24, root: 'm2m:smd', base: function () { return { dcrp: 4, dsp: RDF }; }, must: must(COMMON.concat(['dcrp', 'dsp'])) }
};

var BY_TY = {};
Object.keys(TYPES).forEach(function (k) { TYPES[k].name = k; BY_TY[TYPES[k].ty] = TYPES[k]; });

module.exports = { TYPES: TYPES, BY_TY: BY_TY, RDF: RDF };
