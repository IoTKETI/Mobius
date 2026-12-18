'use strict';
/*
 * 구독과 알림 — 알림은 AE2(poa = 수신기)가 받는다.
 *
 * TC_CSE_SUB_UPD_001 (ATS f_CSE_SUB_UPD_001)
 *   AE1 에 구독(nu = AE2) → AE1 의 lbl 을 갱신(2004) → AE2 가 그 AE 전체 표현(mw_contentAeBase)을 알림으로 받는다
 * TC_CSE_SUB_DEL_001 (ATS f_CSE_SUB_DEL_001)
 *   AE1 에 구독(nu · su = AE2) → 구독 삭제(2002) → AE2 가 sud=true 인 알림을 받고, sur 이 그 구독의 주소다
 */
var M = require('../lib/match');
var T = require('../lib/templates');

module.exports = [
    {
        id: 'TC_CSE_SUB_UPD_001',
        run: async function (t) {
            var ae = await t.register_ae();
            var ae2 = await t.subscription_preamble();
            await t.aux(ae, 'sub', { attrs: { nu: [t.addr(ae2)] } });
            var r = await t.update(ae, { lbl: ['VALUE_1'] });
            t.expect_rsc(r, 2004);
            var n = await t.expect_notify(function (x) { return x.name === ae2.rn && x.sgn && x.sgn.nev; }, null, 'AE 갱신 알림');
            var probs = M.check(n.sgn, { nev: { rep: { 'm2m:ae': T.TYPES.ae.must } } }, 'm2m:sgn');
            t.expect(!probs.length, '알림 내용: ' + probs.join(' / '));
        }
    },
    {
        id: 'TC_CSE_SUB_DEL_001',
        run: async function (t) {
            var ae = await t.register_ae();
            var ae2 = await t.subscription_preamble();
            var sub = await t.aux(ae, 'sub', { attrs: { nu: [t.addr(ae2)], su: t.addr(ae2) } });
            var r = await t.del(sub);
            t.expect_rsc(r, 2002);
            var n = await t.expect_notify(function (x) { return x.name === ae2.rn && x.sgn && x.sgn.sud !== undefined; }, null, '구독 삭제 알림');
            t.expect(n.sgn.sud === true, 'sud 가 true 가 아니다: ' + JSON.stringify(n.sgn.sud));
            t.expect(t.same_address(sub, n.sgn.sur), 'sur 이 구독 주소가 아니다: ' + n.sgn.sur + ' (구조 ' + t.addr(sub) + ' · ri ' + sub.ri + ')');
        }
    }
];
