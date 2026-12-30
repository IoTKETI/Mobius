'use strict';
/*
 * Release 3 의 SEC_ACP 시험 — accessControlOriginators 에 그룹의 ID 를 적은 ACP(TS-0001 9.6.2.1). IN 프로파일에는 없다.
 *
 * CRE_005            AE 아래에 pv 의 acor = [그룹의 ri] 인 ACP 를 만든다 → 2001 · 읽힌다. 그룹(mt 2)의 멤버는 AE2
 * 015_{CRE,UPD,RET,DEL}  AE2 의 acpi = [ACP(acor = AE2, 그룹)] 이고 그룹의 멤버가 AE1 → AE1 이 AE2 에 연산하면 성공
 * 016_{…}            015 와 같은데 그룹의 멤버가 AE3 → AE1 의 연산은 4103
 * CRE 는 AE2 아래 컨테이너, UPD 는 lbl. 그룹과 ACP 는 CSEBase 아래 수퍼유저가 만든다(f_getOriginator(-1)).
 */
var D = require('../_dmr');

var UNSTRUCTURED = { method: 'unstructured', scope: 'cse' };
var OK = { CRE: 2001, UPD: 2004, RET: 2000, DEL: 2002 };

function acr(acor) { return { acr: [{ acor: acor, acop: 63 }] }; }
function ae_named(t, api) { return t.register_ae({ attrs: { api: api } }); }

var cases = [];

cases.push({
    id: 'TC_CSE_SEC_ACP_CRE_005',
    run: async function (t) {
        var ae1 = await t.register_ae();
        var aux = await t.acp_aux();
        var ae2 = await t.register_ae({ attrs: { api: 'NMyApp2Id', acpi: [aux.ri] } });
        var grp = await D.make(t, ae1, 'grp', { attrs: { mnm: 1, mt: 2, mid: [t.addr(ae2, UNSTRUCTURED)] } });
        var r = await t.create(ae1, 'acp', { attrs: { pv: acr([t.ri(grp)]) } });
        t.expect_rsc(r, 2001);
        t.expect(await t.present(r.rec), '만든 ACP 가 읽히지 않는다');
    }
});

function group_originator(op, member) {
    return async function (t) {
        var ae1 = await t.register_ae();
        var ae2 = await ae_named(t, 'NMyApp2Id');
        var in_group = member === 'ae1' ? ae1 : await ae_named(t, 'NMyApp3Id');
        var grp = await D.make(t, null, 'grp', { attrs: { mnm: 1, mt: 2, mid: [t.addr(in_group)] } });
        var acp = await t.aux(null, 'acp', { attrs: { pv: acr([t.addr(ae2, UNSTRUCTURED), t.addr(grp, UNSTRUCTURED)]) } });
        var u = await t.update(ae2, { acpi: [t.addr(acp)] });
        if (u.rsc !== 2004) { t.inconc('앞준비: AE2 의 acpi 갱신이 ' + (u.rsc || u.status || u.error)); }
        var opts = { fr: ae1.origin, to: t.addr(ae2, UNSTRUCTURED) };
        var r;
        if (op === 'CRE') { r = await t.create(ae2, 'cnt', opts); }
        else if (op === 'UPD') { r = await t.update(ae2, { lbl: ['VALUE_1'] }, opts); }
        else if (op === 'RET') { r = await t.retrieve(ae2, opts); }
        else { r = await t.del(ae2, opts); }
        t.expect_rsc(r, member === 'ae1' ? OK[op] : 4103);
    };
}
Object.keys(OK).forEach(function (op) {
    cases.push({ id: 'TC_CSE_SEC_ACP_015_' + op, run: group_originator(op, 'ae1') });
    cases.push({ id: 'TC_CSE_SEC_ACP_016_' + op, run: group_originator(op, 'ae3') });
});

module.exports = cases;
