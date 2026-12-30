'use strict';
/*
 * Release 3 의 CE_SEM 시험(시맨틱) — IN 프로파일에는 없다. 52건 중 semanticDescriptor(ty 24) 자체를 보는 것만 옮겼다.
 * 앞준비는 모두 같다 — 모두에게 열린 ACP 와 그 acpi 를 단 AE, 그 AE 아래 semanticDescriptor.
 *
 * CRE_001  dsp 가 RDF 가 아니다("WrongDescriptor") → 4000
 * CRE_017  dcrp 가 1(IRI)인데 dsp 는 RDF/XML → 4000
 * UPD_001  soe 와 dsp 를 함께 갱신 → 5207
 * UPD_002  soe 가 SPARQL 이 아니다 → 5207 · 003 dsp 가 RDF 가 아니다 → 5207
 * UPD_014  dcrp 를 1(IRI)로 하고 dsp 는 RDF/XML → 4000
 * UPD_015  soe 는 맞는 SPARQL 이지만 실행할 수 없다 → 5212
 * RET_015  조회한 본문에 soe 가 없다 → 2000
 *
 * 나머지는 decisions.js 의 skip 이다 — ontologyRepository · semanticMashup 류 타입, 온톨로지로 검증(vlde), 시맨틱 질의 · 탐색.
 * c_validDescriptor 는 받은 ATS 소스에 정의가 없어(값이 다른 파일에 있다) 여기서 RDF/XML 하나를 만들어 쓴다.
 */
var M = require('../../lib/match');
var T = require('../../lib/templates');

var WRONG = Buffer.from('WrongDescriptor').toString('base64');
var SPARQL_DELETE = "DELETE { ?person <http://bigco.example/HR/Person/fname> 'Miguel' }";   // ATS 의 v_semanticOpExec
var IRI = 1;

var cases = [];
function add(id, run) { cases.push({ id: 'TC_CSE_SEM_' + id, run: run }); }

async function ae_with_acp(t) {
    var acp = await t.acp_aux();
    return t.register_ae({ attrs: { acpi: [acp.ri] } });
}

function rejects_create(id, attrs, rsc) {
    add(id, async function (t) {
        var ae = await ae_with_acp(t);
        var r = await t.create(ae, 'smd', { attrs: attrs });
        t.expect_rsc(r, rsc);
    });
}
function rejects_update(id, attrs, rsc) {
    add(id, async function (t) {
        var ae = await ae_with_acp(t);
        var smd = await t.aux(ae, 'smd');
        var r = await t.update(smd, attrs);
        t.expect_rsc(r, rsc);
    });
}

rejects_create('CRE_001', { dsp: WRONG }, 4000);
rejects_create('CRE_017', { dcrp: IRI }, 4000);
rejects_update('UPD_001', { soe: SPARQL_DELETE, dsp: T.RDF }, 5207);
rejects_update('UPD_002', { soe: 'SELECT WHERE FILTER name' }, 5207);
rejects_update('UPD_003', { dsp: WRONG }, 5207);
rejects_update('UPD_014', { dcrp: IRI, dsp: T.RDF }, 4000);
rejects_update('UPD_015', { soe: SPARQL_DELETE }, 5212);

add('RET_015', async function (t) {
    var ae = await ae_with_acp(t);
    var smd = await t.aux(ae, 'smd');
    var r = await t.retrieve(smd);
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:smd': Object.assign({}, T.TYPES.smd.must, { soe: M.ABSENT }) });
});

module.exports = cases;
