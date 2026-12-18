'use strict';
/*
 * CE_GEN — 주소 형식(TS-0001 7.2). ATS f_CSE_GEN_{CRE,RET,UPD,DEL}_00{1,2,3,4}.
 *   _001 비구조(ri) · _002 구조(rn 경로) · _003 구조 + CSEBase 이름 자리에 '-' · _004 그룹의 비구조 주소 + /fopt
 *   _CSR CSE 상대 · _SPR SP 상대 · _ABS 절대
 * 모두: AE 등록 → 그 아래 컨테이너 → 그 컨테이너를 그 주소 형식으로 대상 삼아 연산.
 */
var A = require('../lib/address');

var SCOPE = { CSR: 'cse', SPR: 'sp', ABS: 'abs' };
var OK = { CRE: 2001, RET: 2000, UPD: 2004, DEL: 2002 };

async function setup(t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    return { ae: ae, cnt: cnt };
}

// 컨테이너를 대상으로 op 를 to 주소로
function op_on(t, op, cnt, to) {
    if (op === 'CRE') { return t.create(cnt, 'cnt', { to: to }); }
    if (op === 'RET') { return t.retrieve(cnt, { to: to }); }
    if (op === 'UPD') { return t.update(cnt, { lbl: ['MyLabel'] }, { to: to }); }
    return t.del(cnt, { to: to });
}

var cases = [];
['CRE', 'RET', 'UPD', 'DEL'].forEach(function (op) {
    Object.keys(SCOPE).forEach(function (sfx) {
        var scope = SCOPE[sfx];
        cases.push({
            id: 'TC_CSE_GEN_' + op + '_001_' + sfx,
            run: async function (t) {
                t.require_pics('PICS_UNSTRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT');
                var s = await setup(t);
                var r = await op_on(t, op, s.cnt, t.addr(s.cnt, { method: 'unstructured', scope: scope }));
                t.expect_rsc(r, OK[op]);
            }
        });
        cases.push({
            id: 'TC_CSE_GEN_' + op + '_002_' + sfx,
            run: async function (t) {
                t.require_pics('PICS_STRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT');
                var s = await setup(t);
                var r = await op_on(t, op, s.cnt, t.addr(s.cnt, { method: 'structured', scope: scope }));
                t.expect_rsc(r, OK[op]);
            }
        });
        cases.push({
            id: 'TC_CSE_GEN_' + op + '_003_' + sfx,
            run: async function (t) {
                t.require_pics('PICS_STRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT');
                var s = await setup(t);
                var r = await op_on(t, op, s.cnt, A.shortcut(t.addr(s.cnt, { method: 'structured', scope: scope })));
                t.expect_rsc(r, OK[op]);
            }
        });
        // _004: 컨테이너를 멤버로 둔 그룹을 비구조 주소 + /fopt 로 — 팬아웃 응답은 2000(집계)
        cases.push({
            id: 'TC_CSE_GEN_' + op + '_004_' + sfx,
            run: async function (t) {
                t.require_pics('PICS_STRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT');
                var s = await setup(t);
                var grp = await t.aux(s.ae, 'grp', { attrs: { mid: [t.addr(s.cnt)] } });
                var to = t.addr(grp, { method: 'unstructured', scope: scope }) + '/fopt';
                var r;
                if (op === 'CRE') { r = await t.create(grp, 'cnt', { to: to }); }
                else if (op === 'RET') { r = await t.retrieve(grp, { to: to }); }
                else if (op === 'UPD') { r = await t.update(s.cnt, { lbl: ['MyLabel'] }, { to: to }); }
                else { r = await t.send({ op: 'delete', to: to, fr: t.origin_for(s.cnt) }); }
                t.expect_rsc(r, 2000);
            }
        });
    });
});

module.exports = cases;
