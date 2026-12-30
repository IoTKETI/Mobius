'use strict';
/*
 * Release 3 의 구독 시험 54건(ATS OneM2M_Testcases_CSE_Release_3.ttcn 의 TC_CSE_SUB_*) — IN 프로파일에는 없다.
 *
 * CRE_001_TSI · CRE_007  timeSeries(ty 29 · 30) 위의 구독 — decisions.js 의 skip
 * CRE_006                enc 조건 하나씩(crb cra ms us sts stb exb exa sza szb net om atr chty) → 2001 이고 읽힌다
 * CRE_008                gpi · nfu 를 단 구독을 <group>/fopt 로 → 2001(ATS 그대로. 같은 ATS 의 GMG_001_CRE 는 /fopt 생성에 2000 을 기대한다 — decisions.js 의 skip)
 * CRE_009 ~ 014          net · nct 의 맞지 않는 조합 → 4000, 만들어지지 않는다. 014 의 net 2~5(nct 2)는 받기로 해 decisions.js 의 skip
 * NTF_004                bn{2, PT10S} + ln=true — decisions.js 의 skip
 * NTF_005 · 006          받는 쪽이 꺼졌다 켜진다(pn 2). 005 는 마지막 것 하나, 006 은 쌓인 것까지 셋(decisions.js 의 skip)
 * NTF_007 · 008          원격 CSE 가 AE 주소로 보낸 알림을 그 AE 의 poa 로 넘긴다 — decisions.js 의 skip
 * NTF_009                옮기지 않았다 — ATS 함수가 미완성이다(decisions.js)
 * NTF_010 · 011          enc.chty 가 만든 자식의 타입을 담지 않으면 알림이 없고, 담으면 온다
 *
 * ATS 는 생성이 4xxx·5xxx 면 inconc 를 적고 이어서 "리소스가 없다" 를 fail 로 적는다 — 최종 판정이 fail 이라 바로 fail 로 낸다.
 */
var M = require('../../lib/match');
var T = require('../../lib/templates');
var Receiver = require('../../lib/receiver');
var S = require('../_sub');
var remote_cse = require('../_remote_cse');

var cases = [];

// ── 생성 ─────────────────────────────────────────────────────────────

// fx_generateTimestamp — 지금(UTC), m2m:timestamp
function now() { return new Date().toISOString().replace(/[-:]/g, '').slice(0, 15); }

// ty 29 · 30 은 이 CSE 가 모르는 타입이라 templates.js 에 없다 — 본문을 직접 적는다. 2001 이 아니면 inconc
async function aux_raw(t, parent, ty, root, attrs) {
    var rn = t.uniq('atsr3');
    var pc = {}; pc[root] = Object.assign({ rn: rn }, attrs);
    var r = await t.send({ op: 'create', to: t.addr(parent), fr: t.origin_for(parent), ty: ty, pc: pc });
    if (r.rsc !== 2001) { t.inconc('앞준비: ty ' + ty + ' 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    var rec = { type: root, ty: ty, rn: rn, ri: r.pc && r.pc[root] && r.pc[root].ri, parent: parent };
    t.created.push(rec);
    return rec;
}

cases.push({
    id: 'TC_CSE_SUB_CRE_001_TSI',
    // timeSeriesInstance 아래 구독 → 5203
    run: async function (t) {
        var ae = await t.register_ae();
        var ts = await aux_raw(t, ae, 29, 'm2m:ts', {});
        var tsi = await aux_raw(t, ts, 30, 'm2m:tsi', { con: 'Random Value', dgt: now() });
        var rn = t.uniq('atssub');
        var r = await t.create(tsi, 'sub', { rn: rn });
        t.expect_rsc(r, 5203);
        t.expect(await t.not_present(tsi, rn), '구독이 만들어졌다');
    }
});

// f_CSE_SUB_CRE_006 — AE 아래 enc 를 단 구독(nu 는 그 AE) → 2001, 다시 읽힌다
async function accepts_enc(t, enc) {
    var ae = await t.register_ae();
    var r = await t.create(ae, 'sub', { attrs: { enc: enc(t) } });
    t.expect_rsc(r, 2001);
    t.expect(await t.present(r.rec), '만든 구독이 읽히지 않는다');
}

var ENC = {
    CRB: function () { return { crb: now() }; },
    CRA: function () { return { cra: now() }; },
    MS: function () { return { ms: now() }; },
    US: function () { return { us: now() }; },
    STS: function () { return { sts: 5 }; },
    STB: function () { return { stb: 5 }; },
    EXB: function () { return { exb: now() }; },
    EXA: function () { return { exa: now() }; },
    SZA: function () { return { sza: 5 }; },
    SZB: function () { return { szb: 5 }; },
    ET: function () { return { net: [1] }; },
    // ops(operations) · or(originator) 는 규격에서 확인하지 못한 약칭이다 — 이 CSE 는 om 이 있기만 하면 501 이라 판정에 닿지 않는다
    OM: function (t) { return { om: [{ ops: 1, or: t.cfg.cseId }] }; },
    ATR: function () { return { net: [1], atr: ['apn'] }; },
    CRT: function () { return { net: [3], chty: [23] }; }
};
Object.keys(ENC).forEach(function (k) {
    cases.push({ id: 'TC_CSE_SUB_CRE_006_' + k, run: function (t) { return accepts_enc(t, ENC[k]); } });
});

cases.push({
    id: 'TC_CSE_SUB_CRE_007',
    // timeSeries 에 enc.md{num 1, dur PT1M} 구독 → 2001
    run: async function (t) {
        var ae = await t.register_ae();
        var ts = await aux_raw(t, ae, 29, 'm2m:ts', { mdd: true, pei: 5000, mdt: 2000 });
        var ae2 = await t.subscription_preamble();
        var r = await t.create(ts, 'sub', { attrs: { nu: [t.addr(ae2)], enc: { md: { num: 1, dur: 'PT1M' } } } });
        t.expect_rsc(r, 2001);
        t.expect(await t.present(r.rec), '만든 구독이 읽히지 않는다');
    }
});

cases.push({
    id: 'TC_CSE_SUB_CRE_008',
    // 컨테이너 하나를 담은 그룹의 /fopt 로 gpi(그룹 ri) · nfu(= nu) 를 단 구독 생성. 요청자는 AE-ID 가 아니라 AE 의 주소다(ATS)
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var grp = await t.aux(ae, 'grp', { attrs: { mnm: 1, mid: [cnt.ri], mt: 3 } });
        var rn = t.uniq('atssub');
        var nu = t.addr(ae);
        var r = await t.send({
            op: 'create', to: t.addr(grp) + '/fopt', fr: t.addr(ae), ty: 23,
            pc: { 'm2m:sub': { rn: rn, nu: [nu], gpi: grp.ri, nfu: nu } }
        });
        t.expect_rsc(r, 2001, '/fopt 로 만든 구독');
        var res = r.pc && r.pc['m2m:sub'];
        t.expect(!!res, '본문에 m2m:sub 가 없다: ' + (r.text || '').slice(0, 160));
        var got = await t.retrieve({ type: 'sub', rn: res.rn || rn, ri: res.ri, parent: cnt }, { fr: t.origin_for(ae) });
        t.expect_rsc(got, 2000, '만든 구독 다시 읽기');
    }
});

// f_CSE_SUB_CRE_009 ~ 014 — 맞지 않는 net · nct 로 구독 → 4000, 만들어지지 않는다
async function rejects(t, attrs) {
    var ae = await t.register_ae();
    var rn = t.uniq('atssub');
    var r = await t.create(ae, 'sub', { rn: rn, attrs: attrs });
    t.expect_rsc(r, 4000);
    t.expect(await t.not_present(ae, rn), '구독이 만들어졌다');
}

function reject_cases(prefix, values, attrs) {
    values.forEach(function (v) {
        cases.push({ id: 'TC_CSE_SUB_CRE_' + prefix + v, run: function (t) { return rejects(t, attrs(v)); } });
    });
}

reject_cases('009_NET_', [1, 2, 3, 4, 5, 7], function (v) { return { enc: { net: [6, v] } }; });       // 6(AE 트리거)과 다른 net
reject_cases('010_NET_', [1, 2, 3, 4, 5, 6], function (v) { return { enc: { net: [7, v] } }; });       // 7(Blocking Update)과 다른 net
reject_cases('011_NCT_', [1, 2, 3], function (v) { return { enc: { net: [6] }, nct: v }; });           // 6 인데 nct 4(Trigger Payload)가 아니다
reject_cases('012_NCT_', [1, 3, 4], function (v) { return { enc: { net: [7] }, nct: v }; });           // 7 인데 nct 2(modified attributes)가 아니다
reject_cases('013_NET_', [1, 2, 3, 4, 5, 7], function (v) { return { enc: { net: [v] }, nct: 4 }; });  // nct 4 인데 net 6 이 아니다
reject_cases('014_NET_', [2, 3, 4, 5, 6], function (v) { return { enc: { net: [v] }, nct: 2 }; });     // nct 2 인데 net 1 · 7 이 아니다

// ── 알림 ─────────────────────────────────────────────────────────────

cases.push({
    id: 'TC_CSE_SUB_NTF_004',
    // NTF_003 + ln=true
    run: function (t) { return S.batch_duration(t, { ln: true }); }
});

/*
 * AE2 를 따로 연 수신기(다음 포트)에 등록하고 pn=2 로 구독한 뒤, 수신기를 끄고 lbl 을 두 번 갱신하고, 다시 켜고 한 번 더 갱신한다.
 * 꺼진 동안의 발송이 접속 거절로 끝나기를 기다렸다가 켠다 — 바로 켜면 접속을 다시 시도하던 것이 켜진 수신기에 닿을 수 있다.
 */
async function connectionless(t, judge) {
    var recv = new Receiver({ port: t.recv.port + 1, host: t.recv.host, public_host: t.recv.public_host });
    var up = false;
    try {
        await recv.start(); up = true;
        var ae = await t.register_ae();
        var acp = await t.acp_aux();
        var rn2 = t.uniq('atsae');
        var ae2 = await t.register_ae({ rn: rn2, poa: [recv.url(rn2)], attrs: { api: 'NMyApp2Id', acpi: [acp.ri] } });
        await t.aux(ae, 'sub', { attrs: { nu: [t.addr(ae2)], nct: 1, pn: 2 } });
        await recv.stop(); up = false;
        await S.update_aux(t, ae, { lbl: ['VALUE_1'] });
        await S.update_aux(t, ae, { lbl: ['VALUE_2'] });
        await t.sleep(t.cfg.notify_ms);
        await recv.start(); up = true;
        await S.update_aux(t, ae, { lbl: ['VALUE_3'] });
        await judge(recv, ae2);
    } finally {
        if (up) { await recv.stop(); }
    }
}

cases.push({
    id: 'TC_CSE_SUB_NTF_005',
    // 다시 켜진 뒤 받는 알림이 마지막 갱신(VALUE_3)의 것
    run: function (t) {
        var want = Object.assign({}, T.TYPES.ae.must, { lbl: ['VALUE_3'] });
        return connectionless(t, function (recv, ae2) {
            return S.expect_aggregated(t, ae2.rn, 'm2m:ae', want, 1, '다시 켜진 뒤의 알림', recv);
        });
    }
});

cases.push({
    id: 'TC_CSE_SUB_NTF_006',
    // 꺼진 동안의 둘까지 셋(m2m:agn 하나에 셋이거나 낱개 셋), 내용은 AE 전체
    run: function (t) {
        return connectionless(t, function (recv, ae2) {
            return S.expect_aggregated(t, ae2.rn, 'm2m:ae', T.TYPES.ae.must, 3, '쌓인 알림', recv);
        });
    }
});

// 원격 CSE 가 AE 의 주소로 NOTIFY(m_contentNotification_subscriptionVerification)를 보낸다. 응답을 돌려준다
async function relay(t) {
    var cse = await remote_cse(t, true);
    var acp = await t.acp_aux();
    var ae = await t.register_ae({ poa: true, attrs: { acpi: [acp.ri] } });
    var r = await t.send({ op: 'notify', to: t.addr(ae), fr: cse.csi, pc: { 'm2m:sgn': { vrq: true, sur: 'MySubscription', cr: cse.csi } } });
    return { ae: ae, res: r };
}

async function expect_relayed(t, s) {
    var got = '원격 CSE 가 받은 응답 ' + (s.res.rsc || s.res.status || s.res.error) + ' ' + (s.res.text || '').slice(0, 120);
    var n = await t.expect_notify(S.to_rn(s.ae.rn), null, 'AE 의 poa 로 넘어온 알림(' + got + ')');
    var probs = M.check(n.sgn, { vrq: true, sur: M.ANY, cr: M.ANY }, 'm2m:sgn');   // mw_contentNotificationVerification
    t.expect(!probs.length, '넘어온 알림: ' + probs.join(' / '));
}

cases.push({
    id: 'TC_CSE_SUB_NTF_007',
    // AE 가 poa 로 그 알림을 받는다
    run: async function (t) {
        var s = await relay(t);
        await expect_relayed(t, s);
        if (s.res.rsc !== 2000) { t.inconc('원격 CSE 가 받은 응답이 ' + (s.res.rsc || s.res.status || s.res.error)); }
    }
});

cases.push({
    id: 'TC_CSE_SUB_NTF_008',
    // AE 의 응답이 원격 CSE 로 돌아간다(2xxx)
    run: async function (t) {
        var s = await relay(t);
        t.expect(s.res.rsc >= 2000 && s.res.rsc < 3000,
            '원격 CSE 가 받은 응답이 ' + (s.res.rsc || s.res.status || s.res.error) + ' ' + (s.res.text || '').slice(0, 160));
        await expect_relayed(t, s);
    }
});

// AE 에 enc{net [3], chty} 구독(nu = AE2) → 컨테이너 생성 2001
async function child_filter(t, chty) {
    var s = await S.sub_setup(t, { enc: { net: [3], chty: chty } });
    var r = await t.create(s.ae, 'cnt');
    t.expect_rsc(r, 2001);
    return s;
}

cases.push({
    id: 'TC_CSE_SUB_NTF_010',
    // chty [15](pollingChannel) — 컨테이너를 만들어도 알림이 없다
    run: async function (t) {
        var s = await child_filter(t, [15]);
        var got = await t.recv.quiet(S.to_rn(s.ae2.rn), t.cfg.notify_ms);
        t.expect(!got.length, '오지 않아야 할 알림이 왔다: ' + (got[0] && (got[0].text || '').slice(0, 200)));
    }
});

cases.push({
    id: 'TC_CSE_SUB_NTF_011',
    // chty [3] — 컨테이너 전체(rc1) 알림
    run: async function (t) {
        var s = await child_filter(t, [3]);
        await S.expect_representation(t, s.ae2.rn, 'm2m:cnt', S.rc1('cnt'), '자식 생성 알림');
    }
});

module.exports = cases;
