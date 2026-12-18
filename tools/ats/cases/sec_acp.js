'use strict';
/*
 * SEC_ACP — accessControlPolicy 와 접근 판정. ATS f_CSE_SEC_ACP_CRE_00{1..4} · f_CSE_SEC_ACP_UPD_00{1,2} · f_CSE_SEC_ACP_0{01..12}.
 *
 * ACP 앞준비(ATS f_cse_createResource(int1, …), 부모 -1)는 CSEBase 아래 수퍼유저로 만든다(t.acp_aux). ACP 의 pv 를 고치는
 * 앞준비(f_cse_updateResource(int1, …))도 수퍼유저다(f_getOriginator(-1)). acpi 에 적는 값은 ATS 대로 ACP 의 구조 주소다
 * (f_getResourceAddress — PX_ADDRESSING_METHOD 기본 hierarchical, CSE 상대).
 *
 * CRE_001 AE 가 자기 아래 ACP(pv = 수퍼유저/63 · AE/55)를 만든다 → 2001, 그 AE 로 읽어 있다
 * CRE_002 같은데 pvs 에 두 규칙                                    → 2001, 그 AE 로 읽어 있다
 * CRE_003 CSEBase 아래 pv.acr 이 빈 목록                          → 2001 · 본문 pv.acr = [] , 있다
 * CRE_004 CSEBase 아래 pvs.acr 이 빈 목록                         → 4000, 없다(4004)
 * UPD_001 AE 의 acpi = [ACP1](pv AE/59 — U 없음 · pvs 수퍼유저+AE/63) → AE 가 자기 acpi 를 ACP2 로 → 2004, acpi[0] 이 ACP2
 * UPD_002 ACP1 이 pv AE/63 · pvs 수퍼유저+AE/59(U 없음)              → 4103, acpi 가 안 바뀌었다
 *
 * 0NN_{CRE,UPD,RET,DEL} — 대상(AE 또는 컨테이너)에 연산 하나. CRE 는 대상 아래 컨테이너, UPD 는 lbl {"VALUE_1"}.
 *   001 acpi=[ACP(AE+수퍼유저/63)] 인 AE 에 AE2(요청자 = AE2 의 ri)       → 4103
 *   002 acpi=[ACP1(AE/3 CR), ACP2(AE/60 UDNDi)] 인 AE 에 AE 자신        → 성공
 *   003 acpi=[ACP(acor testDomain/63)] 인 AE 에 요청자 "testDomain"        → 성공
 *   004 acpi=[ACP(all/63)] 인 AE 에 AE2                                   → 성공
 *   005 ACP(all/63, actw = 이번 달)                                      → 성공
 *   006 ACP(all/63, actw = 다음 달)                                      → 4103
 *   007 ACP(all/63, aclr 국가 ES)                                        → 성공
 *   008 007 과 앞준비가 같다                                             → 4103
 *   009 ACP(all/63, acip = 시험기 IPv4), AE poa 있음                      → 성공
 *   010 ACP(all/63, acip = 240.0.0.0), AE poa 있음                        → 4103
 *   011 acpi 없는 AE 아래 컨테이너에 AE 자신                              → 성공
 *   012 acpi=[ACP] 인 AE 아래 컨테이너(acpi 없음)에 AE 자신, ACP 는 수퍼유저/63 · AE/연산 하나만 뺀 것 → 4103
 * 005~010 은 AE 자신이 자기 AE 에 연산한다.
 */
var T = require('../lib/templates');

var OPS = ['CRE', 'UPD', 'RET', 'DEL'];
var OK = { CRE: 2001, UPD: 2004, RET: 2000, DEL: 2002 };
// 012 — AE 규칙에서 그 연산만 뺀 acop(TC 인자)
var ACOP_WITHOUT = { CRE: 62, UPD: 59, RET: 61, DEL: 55 };

function acr(acor, acop, acco) {
    var o = { acor: acor, acop: acop };
    if (acco) { o.acco = acco; }
    return o;
}

function ok2xxx(r) { return r.rsc >= 2000 && r.rsc < 3000; }

// ATS f_cse_updateResource — 2xxx 가 아니면 inconc. 요청자는 그 리소스의 요청자(ACP 는 수퍼유저)
async function upd_aux(t, rec, attrs) {
    var r = await t.update(rec, attrs);
    if (!ok2xxx(r)) { t.inconc('앞준비: ' + rec.type + ' 갱신이 ' + (r.rsc || r.status || r.error)); }
}

// ATS f_cse_updateAcpAuxResource(int63) — 뒷정리 전에 vc_acpIndex 의 pv 를 all/63 으로(수퍼유저). 안 되면 inconc
async function acp_open(t, acp) {
    var r = await t.update(acp, { pv: { acr: [acr(['all'], 63)] } });
    if (!ok2xxx(r)) { t.inconc('뒷정리 앞: ACP 갱신이 ' + (r.rsc || r.status || r.error)); }
}

// ATS 의 p_requestPrimitive 를 to = 대상, from = fr 로
function op_on(t, op, target, fr) {
    if (op === 'CRE') { return t.create(target, 'cnt', { fr: fr }); }
    if (op === 'UPD') { return t.update(target, { lbl: ['VALUE_1'] }, { fr: fr }); }
    if (op === 'RET') { return t.retrieve(target, { fr: fr }); }
    return t.del(target, { fr: fr });
}

// 앞준비: ACP(acp_aux opts) 를 acpi 로 단 AE. ae_opts 는 register_ae 에 더할 것
async function ae_with_acp(t, acp_opts, ae_opts) {
    var acp = await t.acp_aux(acp_opts);
    var o = Object.assign({}, ae_opts || {});
    o.attrs = Object.assign({ acpi: [t.addr(acp)] }, o.attrs || {});
    var ae = await t.register_ae(o);
    return { acp: acp, ae: ae, me: t.origin_for(ae) };
}

// ATS: AE2 등록(f_cf01Up(true) · m_createAe(PX_TS_AE2.appId …)) — 요청자로는 그 ri 를 쓴다(f_getResourceId)
async function ae2(t) {
    var a = await t.register_ae({ attrs: { api: 'NMyApp2Id' } });
    return a.ri;
}

// actw 한 칸 — ATS "* * * * <월> * *"(초 분 시 일 월 요일 년)
function month_window(m) { return '* * * * ' + m + ' * *'; }
function this_month() { return new Date().getUTCMonth() + 1; }

var BY_FN = {
    '001': async function (t, op) {
        var s = await ae_with_acp(t);
        var other = await ae2(t);
        var rules = { acr: [acr([s.me, t.cfg.su], 63)] };
        await upd_aux(t, s.acp, { pv: rules, pvs: rules });
        var r = await op_on(t, op, s.ae, other);
        t.expect_rsc(r, 4103);
    },
    '002': async function (t, op) {
        var acp1 = await t.acp_aux();
        var acp2 = await t.acp_aux();
        var ae = await t.register_ae({ attrs: { acpi: [t.addr(acp1), t.addr(acp2)] } });
        var me = t.origin_for(ae);
        await upd_aux(t, acp1, { pv: { acr: [acr([me], 3)] } });
        await upd_aux(t, acp2, { pv: { acr: [acr([me], 60)] } });
        var r = await op_on(t, op, ae, me);
        t.expect_rsc(r, OK[op]);
    },
    '003': async function (t, op) {
        var s = await ae_with_acp(t, { acor: ['testDomain'] });
        var r = await op_on(t, op, s.ae, 'testDomain');
        t.expect_rsc(r, OK[op]);
        // ATS 뒷정리 앞: testDomain 이 ACP 를 all/63 으로(로그만 — 판정 없음)
        var all = { acr: [acr(['all'], 63)] };
        await t.update(s.acp, { pv: all, pvs: all }, { fr: 'testDomain' });
    },
    '004': async function (t, op) {
        var s = await ae_with_acp(t);
        var other = await ae2(t);
        var r = await op_on(t, op, s.ae, other);
        t.expect_rsc(r, OK[op]);
    },
    '005': async function (t, op) {
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ actw: [month_window(this_month())] }])] } } });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, OK[op]);
        await acp_open(t, s.acp);
    },
    '006': async function (t, op) {
        var m = this_month() === 12 ? 1 : this_month() + 1;
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ actw: [month_window(m)] }])] } } });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, 4103);
        await acp_open(t, s.acp);
    },
    // 007 · 008: 원문 TODO — "AE1 의 위치를 어떻게 알리나". 앞준비가 같고 기대만 반대다
    '007': async function (t, op) {
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ aclr: { accc: ['ES'] } }])] } } });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, OK[op]);
    },
    '008': async function (t, op) {
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ aclr: { accc: ['ES'] } }])] } } });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, 4103);
    },
    // 009: acip 는 시험기 수신 주소의 IPv4(f_getIpv4Address(mcaPortIn)), actw 는 빈 목록
    '009': async function (t, op) {
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ actw: [], acip: { ipv4: [t.recv.public_host] } }])] } } }, { poa: true });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, OK[op]);
        await acp_open(t, s.acp);
    },
    '010': async function (t, op) {
        var s = await ae_with_acp(t, { attrs: { pv: { acr: [acr(['all'], 63, [{ acip: { ipv4: ['240.0.0.0'] } }])] } } }, { poa: true });
        var r = await op_on(t, op, s.ae, s.me);
        t.expect_rsc(r, 4103);
        await acp_open(t, s.acp);
    },
    '011': async function (t, op) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await op_on(t, op, cnt, t.origin_for(ae));
        t.expect_rsc(r, OK[op]);
    },
    '012': async function (t, op) {
        var s = await ae_with_acp(t);
        var cnt = await t.aux(s.ae, 'cnt');
        await upd_aux(t, s.acp, { pv: { acr: [acr([t.cfg.su], 63), acr([s.me], ACOP_WITHOUT[op])] } });
        var r = await op_on(t, op, cnt, s.me);
        t.expect_rsc(r, 4103);
    }
};

// CRE_001 · 002: AE 가 자기 아래(f_getCreateRequestPrimitive(int1, …, v_aeIndex)) 만든다. field 는 두 규칙을 넣을 곳
function cre_in_ae(field) {
    return async function (t) {
        var ae = await t.register_ae();
        var me = t.origin_for(ae);
        var attrs = {}; attrs[field] = { acr: [acr([t.cfg.su], 63), acr([me], 55)] };
        var r = await t.create(ae, 'acp', { fr: me, attrs: attrs });
        t.expect_rsc(r, 2001);
        // f_cse_isResourcePresent — AE 아래 구조 주소를 AE 로 읽는다
        t.expect(await t.present(r.rec), 'ACP 가 만들어지지 않았다(읽기가 2000 이 아니다)');
    };
}

// UPD_001 · 002: pv · pvs 의 acop 만 다르다
function upd_acpi(pv_acop, pvs_acop, expect) {
    return async function (t) {
        var acp1 = await t.acp_aux();
        var acp2 = await t.acp_aux();
        var ae = await t.register_ae({ attrs: { acpi: [t.addr(acp1)] } });
        var me = t.origin_for(ae);
        await upd_aux(t, acp1, { pv: { acr: [acr([me], pv_acop)] }, pvs: { acr: [acr([t.cfg.su, me], pvs_acop)] } });
        var want = [t.addr(acp2)];
        var r = await t.update(ae, { acpi: want });
        t.expect_rsc(r, expect);
        // f_cse_retrieveResource — 2xxx 가 아니면 inconc
        var g = await t.retrieve(ae);
        if (!ok2xxx(g)) { t.inconc('AE 읽기가 ' + (g.rsc || g.status || g.error)); }
        var got = g.res && g.res.acpi;
        if (expect === 2004) {
            // f_compareURIs(ACP2, acpi[0])
            t.expect(Array.isArray(got) && t.same_address(acp2, got[0]),
                'acpi[0] 이 그 형식으로 만든 ACP2 주소가 아니다(f_compareURIs): ' + JSON.stringify(got) + ' (ACP2 구조 ' + t.addr(acp2) + ' · ri ' + acp2.ri + ')');
        } else {
            t.expect(JSON.stringify(got) !== JSON.stringify(want), 'acpi 가 바뀌었다: ' + JSON.stringify(got));
        }
    };
}

var cases = [
    { id: 'TC_CSE_SEC_ACP_CRE_001', run: cre_in_ae('pv') },
    { id: 'TC_CSE_SEC_ACP_CRE_002', run: cre_in_ae('pvs') },
    {
        id: 'TC_CSE_SEC_ACP_CRE_003',
        run: async function (t) {
            var r = await t.create(null, 'acp', { fr: t.cfg.su, attrs: { pv: { acr: [] } } });
            t.expect_rsc(r, 2001);
            // mw_contentAcp_rc1 에 pv.acr = {}
            t.expect_body(r, { 'm2m:acp': Object.assign({}, T.TYPES.acp.must, { pv: { acr: [] } }) });
            t.expect(await t.present(r.rec), 'ACP 가 만들어지지 않았다(읽기가 2000 이 아니다)');
        }
    },
    {
        id: 'TC_CSE_SEC_ACP_CRE_004',
        run: async function (t) {
            var rn = t.uniq('atsacp');
            var r = await t.create(null, 'acp', { rn: rn, fr: t.cfg.su, attrs: { pvs: { acr: [] } } });
            t.expect_rsc(r, 4000);
            t.expect(await t.not_present(null, rn), 'ACP 가 만들어졌다');
        }
    },
    { id: 'TC_CSE_SEC_ACP_UPD_001', run: upd_acpi(59, 63, 2004) },
    { id: 'TC_CSE_SEC_ACP_UPD_002', run: upd_acpi(63, 59, 4103) }
];

Object.keys(BY_FN).sort().forEach(function (n) {
    OPS.forEach(function (op) {
        cases.push({ id: 'TC_CSE_SEC_ACP_' + n + '_' + op, run: function (t) { return BY_FN[n](t, op); } });
    });
});

module.exports = cases;
