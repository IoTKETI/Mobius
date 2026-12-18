'use strict';
/*
 * CE_GEN_00002 · 요청 응답 방식. ATS f_CSE_RT_BR_001 — rt=3(blockingRequest)으로 보낸 연산이 바로 그 결과로 답한다.
 *   CRE: AE 아래 컨테이너(2001) · RET/UPD/DEL: AE 아래 컨테이너를 대상으로(2000 · 2004 · 2002). UPD 본문은 빈 컨테이너다(m_contentUpdateContainer).
 */
var OK = { CRE: 2001, RET: 2000, UPD: 2004, DEL: 2002 };

module.exports = ['CRE', 'RET', 'UPD', 'DEL'].map(function (op) {
    return {
        id: 'TC_CSE_RT_BR_001_' + op,
        run: async function (t) {
            t.require_pics('PICS_BLOCKING_REQUEST');
            var ae = await t.register_ae();
            var r;
            if (op === 'CRE') { r = await t.create(ae, 'cnt', { rt: 3 }); }
            else {
                var cnt = await t.aux(ae, 'cnt');
                var fr = t.origin_for(ae);
                if (op === 'RET') { r = await t.retrieve(cnt, { rt: 3, fr: fr }); }
                else if (op === 'UPD') { r = await t.update(cnt, {}, { rt: 3, fr: fr }); }
                else { r = await t.del(cnt, { rt: 3, fr: fr }); }
            }
            t.expect_rsc(r, OK[op]);
        }
    };
});
