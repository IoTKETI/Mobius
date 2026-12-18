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

/*
 * 그 밖의 구독 시험(SUB_CRE · SUB_UPD_002~009 · SUB_DEL_002~003 · SUB_NTF_003). 알림 판정은 ATS 처럼:
 *   f_cse_notifyProcedure_representationHandler — 첫 알림이 mw_contentNotification(sur · nev.rep · nev.net)이고 rep 가 내용과 맞는다
 *   f_cse_notifyProcedure_aggregatedNoficationHandler — m2m:agn 이면 건수와 내용, 낱개면 건수만큼 하나씩 내용
 *   f_cse_notifyProcedure_noNotificationHandler — 알림이 오지 않는다(ATS 는 10초, 여기는 notify_ms)
 */
function to_rn(rn) { return function (x) { return x.name === rn && x.method === 'POST'; }; }

// mw_contentNotification + rep[root] 가 pattern(없으면 있기만)
function check_notification(t, n, root, pattern) {
    t.expect(!!n.sgn, '알림이 m2m:sgn 이 아니다: ' + (n.text || '').slice(0, 200));
    var probs = M.check(n.sgn, { sur: M.ANY, nev: { rep: M.ANY, net: M.ANY } }, 'm2m:sgn');
    t.expect(!probs.length, '알림 모양(mw_contentNotification): ' + probs.join(' / '));
    var rep = n.sgn.nev.rep;
    t.expect(rep && rep[root] !== undefined, '알림 rep 에 ' + root + ' 가 없다: ' + JSON.stringify(rep).slice(0, 200));
    if (pattern) {
        probs = M.check(rep[root], pattern, root);
        t.expect(!probs.length, '알림 내용: ' + probs.join(' / '));
    }
}

async function expect_representation(t, rn, root, pattern, what) {
    var n = await t.expect_notify(to_rn(rn), null, what);
    check_notification(t, n, root, pattern);
    return n;
}

// m2m:agn 의 알림마다 rep[root] 가 있는 것만 맞춘다(f_check_notificationContent). 알림이 없으면 실패
function check_agn(t, agn, root, pattern, count) {
    var list = [].concat(agn['m2m:sgn'] || []);
    if (count !== undefined) { t.expect(list.length === count, 'm2m:agn 의 알림 수가 ' + list.length + ' (기대 ' + count + ')'); }
    t.expect(list.length > 0, 'm2m:agn 에 알림이 없다');
    list.forEach(function (s, i) {
        var rep = s && s.nev && s.nev.rep;
        if (!rep || rep[root] === undefined) { return; }
        var probs = M.check(rep[root], pattern, 'm2m:agn[' + i + '].' + root);
        t.expect(!probs.length, '묶음 알림 내용: ' + probs.join(' / '));
    });
}

async function expect_aggregated(t, rn, root, pattern, count, what) {
    for (var got = 0; got < count; got++) {
        var n = await t.expect_notify(to_rn(rn), null, what + (got ? ' — ' + count + '건 중 ' + got + '건만 왔다' : ''));
        var agn = n.json && n.json['m2m:agn'];
        if (agn && got === 0) { check_agn(t, agn, root, pattern, count); return; }
        check_notification(t, n, root, pattern);
    }
}

// ATS f_cse_updateResource — 앞준비 갱신, 2xxx 가 아니면 inconc
async function update_aux(t, rec, attrs) {
    var r = await t.update(rec, attrs);
    if (!(r.rsc >= 2000 && r.rsc < 3000)) { t.inconc('앞준비 갱신이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    return r;
}

function rc1(type) { return Object.assign({}, T.TYPES[type].must, { ch: M.ABSENT }); }

// ATS m_createSubscriptionAdvanced(대상, -, {AE2}, enc, exc, bn, ln, su, nct=1, pn) — 생략(omit)한 것은 보내지 않는다
function sub_attrs(ae2, more) { return Object.assign({ nu: [ae2.uri], nct: 1 }, more || {}); }

async function sub_setup(t, more) {
    var ae = await t.register_ae();
    var ae2 = await t.subscription_preamble();
    ae2.uri = t.addr(ae2);
    var sub = await t.aux(ae, 'sub', { attrs: sub_attrs(ae2, more) });
    return { ae: ae, ae2: ae2, sub: sub };
}

// SUB_CRE_001 — 구독할 수 없는 리소스(cin · sub) 아래 구독 → 5203, 만들어지지 않는다
async function not_subscribable(t, parent_type) {
    var ae = await t.register_ae();
    var ae2 = await t.subscription_preamble();
    var target;
    if (parent_type === 'sub') { target = await t.aux(ae, 'sub'); }
    else { target = await t.aux(await t.aux(ae, 'cnt'), 'cin', { attrs: { con: 'Random Value' } }); }
    var rn = t.uniq('atssub');
    var r = await t.create(target, 'sub', { rn: rn, attrs: { nu: [t.addr(ae2)] } });
    t.expect_rsc(r, 5203);
    t.expect(await t.not_present(target, rn), '구독이 만들어졌다');
}

module.exports.push(
    { id: 'TC_CSE_SUB_CRE_001_SUB', run: function (t) { return not_subscribable(t, 'sub'); } },
    { id: 'TC_CSE_SUB_CRE_001_CIN', run: function (t) { return not_subscribable(t, 'cin'); } },
    {
        // ACP(acop 61 — 조회 없음)를 단 AE 에 구독 → 4103
        id: 'TC_CSE_SUB_CRE_002',
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var acp = await t.acp_aux({ acop: 61 });
            var ae = await t.register_ae({ attrs: { acpi: [t.addr(acp)] } });
            var rn = t.uniq('atssub');
            var r = await t.create(ae, 'sub', { rn: rn });
            t.expect_rsc(r, 4103);
            t.expect(await t.not_present(ae, rn), '구독이 만들어졌다');
        }
    },
    {
        // nu 가 poa 없는 AE2 → 검증 요청을 보낼 수 없다 → 5204(SUBSCRIPTION_VERIFICATION_INITIATION_FAILED)
        id: 'TC_CSE_SUB_CRE_003',
        run: async function (t) {
            var ae = await t.register_ae();
            var acp = await t.acp_aux({ rn: t.uniq('atsacp') });
            var ae2 = await t.register_ae({ attrs: { api: 'NMyApp2Id', acpi: [acp.ri] } });
            var rn = t.uniq('atssub');
            var r = await t.create(ae, 'sub', { rn: rn, attrs: { nu: [t.addr(ae2)] } });
            t.expect_rsc(r, 5204);
            t.expect(await t.not_present(ae, rn), '구독이 만들어졌다');
        }
    },
    {
        // 검증 요청의 cr 이 구독 생성 요청자 — PICS_SUBSCRIPTION_VERIFICATION 이 있어야 돈다
        id: 'TC_CSE_SUB_CRE_004',
        run: async function (t) {
            t.require_pics('PICS_SUBSCRIPTION_VERIFICATION');
            t.fail('PICS_SUBSCRIPTION_VERIFICATION 을 켰으면 이 시험을 옮겨야 한다');
        }
    },
    {
        // enc.net=[3](자식 생성) → 컨테이너 생성 2001 → 알림 rep 가 컨테이너 전체(rc1)
        id: 'TC_CSE_SUB_CRE_005',
        run: async function (t) {
            var s = await sub_setup(t, { enc: { net: [3] } });
            var r = await t.create(s.ae, 'cnt');
            t.expect_rsc(r, 2001);
            await expect_representation(t, s.ae2.rn, 'm2m:cnt', rc1('cnt'), '자식 생성 알림');
        }
    },
    {
        // nct=2(modified attributes) → AE lbl 갱신 → rep 의 m2m:ae 에 lbl · lt 만(나머지는 없어야 한다)
        id: 'TC_CSE_SUB_UPD_002',
        run: async function (t) {
            // lt 는 초 단위다 — AE 생성과 갱신이 같은 초에 들도록 초 경계 직후에 시작한다(판정이 실행마다 갈리지 않게)
            await t.sleep(1000 - Date.now() % 1000 + 20);
            var s = await sub_setup(t, { nct: 2 });
            var r = await t.update(s.ae, { lbl: ['VALUE_1'] });
            t.expect_rsc(r, 2004);
            var n = await expect_representation(t, s.ae2.rn, 'm2m:ae', { lbl: M.ANY, lt: M.ANY }, 'AE 갱신 알림');
            var extra = Object.keys(n.sgn.nev.rep['m2m:ae']).filter(function (k) { return k !== 'lbl' && k !== 'lt'; });
            t.expect(!extra.length, 'm_contentAe_allOmit — lbl · lt 밖의 속성이 왔다: ' + extra.join(','));
        }
    },
    {
        // nct=3(ResourceID) → rep 가 m2m:uri(값 대조는 ATS 가 뒤로 미뤘다 — 있기만)
        id: 'TC_CSE_SUB_UPD_003',
        run: async function (t) {
            var s = await sub_setup(t, { nct: 3 });
            var r = await t.update(s.ae, { lbl: ['VALUE_1'] });
            t.expect_rsc(r, 2004);
            await expect_representation(t, s.ae2.rn, 'm2m:uri', null, 'AE 갱신 알림');
        }
    },
    {
        // exc=3 → 알림 한 번 → 구독을 다시 읽으면 exc 가 2
        id: 'TC_CSE_SUB_UPD_004',
        run: async function (t) {
            var s = await sub_setup(t, { exc: 3 });
            await update_aux(t, s.ae, { lbl: ['VALUE_1'] });
            await expect_representation(t, s.ae2.rn, 'm2m:ae', T.TYPES.ae.must, 'AE 갱신 알림');
            var r = await t.retrieve(s.sub);
            t.expect_rsc(r, [2000]);
            t.expect_body(r, { 'm2m:sub': rc1('sub') }, '구독 내용(mw_contentSubscription_rc1)');
            var exc = r.pc['m2m:sub'].exc;
            t.expect(exc === 2, 'expirationCounter 가 ' + JSON.stringify(exc) + ' (기대 2)');
        }
    },
    {
        // exc=1 → 알림 한 번 → 구독이 지워졌다(4004)
        id: 'TC_CSE_SUB_UPD_005',
        run: async function (t) {
            var s = await sub_setup(t, { exc: 1 });
            await update_aux(t, s.ae, { lbl: ['VALUE_1'] });
            await expect_representation(t, s.ae2.rn, 'm2m:ae', T.TYPES.ae.must, 'AE 갱신 알림');
            var r = await t.retrieve(s.sub);
            t.expect_rsc(r, 4004, '구독 다시 읽기');
        }
    },
    {
        // enc{net=[1], atr=[apn]} → lbl 갱신 2004 → 알림이 오지 않는다
        id: 'TC_CSE_SUB_UPD_006',
        run: async function (t) {
            var s = await sub_setup(t, { enc: { net: [1], atr: ['apn'] } });
            var r = await t.update(s.ae, { lbl: ['VALUE_1'] });
            t.expect_rsc(r, 2004);
            var got = await t.recv.quiet(to_rn(s.ae2.rn), t.cfg.notify_ms);
            t.expect(!got.length, '오지 않아야 할 알림이 왔다: ' + (got[0] && (got[0].text || '').slice(0, 200)));
        }
    },
    {
        // bn{num=3} → lbl 갱신 3번 → 묶음 알림 하나(3건) 또는 낱개 3건, 모두 AE 전체
        id: 'TC_CSE_SUB_UPD_007',
        run: async function (t) {
            var s = await sub_setup(t, { bn: { num: 3, dur: 'PT20S' } });
            await update_aux(t, s.ae, { lbl: ['VALUE_1'] });
            await update_aux(t, s.ae, { lbl: ['VALUE_2'] });
            await update_aux(t, s.ae, { lbl: ['VALUE_3'] });
            await expect_aggregated(t, s.ae2.rn, 'm2m:ae', T.TYPES.ae.must, 3, '묶음 알림');
        }
    },
    {
        // bn{num=3} + ln=true → lbl 갱신 3번 → 마지막 것(lbl VALUE_3) 하나만
        id: 'TC_CSE_SUB_UPD_008',
        run: async function (t) {
            var s = await sub_setup(t, { bn: { num: 3, dur: 'PT20S' }, ln: true });
            await update_aux(t, s.ae, { lbl: ['VALUE_1'] });
            await update_aux(t, s.ae, { lbl: ['VALUE_2'] });
            await update_aux(t, s.ae, { lbl: ['VALUE_3'] });
            var want = Object.assign({}, T.TYPES.ae.must, { lbl: ['VALUE_3'] });
            await expect_aggregated(t, s.ae2.rn, 'm2m:ae', want, 1, '최신 알림');
        }
    },
    {
        // enc{net=[1], atr=[lbl]} → lbl 갱신 2004 → AE 전체 알림
        id: 'TC_CSE_SUB_UPD_009',
        run: async function (t) {
            var s = await sub_setup(t, { enc: { net: [1], atr: ['lbl'] } });
            var r = await t.update(s.ae, { lbl: ['VALUE_1'] });
            t.expect_rsc(r, 2004);
            await expect_representation(t, s.ae2.rn, 'm2m:ae', T.TYPES.ae.must, 'AE 갱신 알림');
        }
    },
    {
        // enc{net=[2]}(대상 삭제) → AE 삭제 2002 → AE 전체 알림
        id: 'TC_CSE_SUB_DEL_002',
        run: async function (t) {
            var s = await sub_setup(t, { enc: { net: [2] } });
            var r = await t.del(s.ae);
            t.expect_rsc(r, 2002);
            await expect_representation(t, s.ae2.rn, 'm2m:ae', T.TYPES.ae.must, 'AE 삭제 알림');
        }
    },
    {
        // AE 아래 컨테이너 · enc{net=[4]}(자식 삭제) → 컨테이너 삭제 2002 → 컨테이너 전체(rc1) 알림
        id: 'TC_CSE_SUB_DEL_003',
        run: async function (t) {
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt');
            var ae2 = await t.subscription_preamble();
            ae2.uri = t.addr(ae2);
            await t.aux(ae, 'sub', { attrs: sub_attrs(ae2, { enc: { net: [4] } }) });
            var r = await t.del(cnt);
            t.expect_rsc(r, 2002);
            await expect_representation(t, ae2.rn, 'm2m:cnt', rc1('cnt'), '자식 삭제 알림');
        }
    },
    {
        // AE2 에 구독(nu = AE1, bn{num=2, dur=PT10S}, pn=2) → AE2 lbl 갱신 → bn.dur(10초)가 지난 뒤에 알림
        // ATS 는 PX_TAC 가 10초 이상이어야 돌고 알림을 PX_TAC 만큼 기다린다 — 여기서는 20초
        id: 'TC_CSE_SUB_NTF_003',
        run: async function (t) {
            var acp = await t.acp_aux({ rn: t.uniq('atsacp') });
            var ae1 = await t.register_ae({ poa: true, attrs: { acpi: [acp.ri] } });
            var ae2 = await t.register_ae({ attrs: { api: 'NMyApp2Id' } });
            await t.aux(ae2, 'sub', { attrs: { nu: [t.addr(ae1)], bn: { num: 2, dur: 'PT10S' }, nct: 1, pn: 2 } });
            // 검증 요청 단계 — PICS_SUBSCRIPTION_VERIFICATION 이 false 라 오지 않는다(ATS 도 오지 않으면 넘어간다)
            var start = Date.now();
            await update_aux(t, ae2, { lbl: ['VALUE_1'] });
            var n = await t.expect_notify(to_rn(ae1.rn), 20000, '묶음 알림');
            var elapsed = Date.now() - start;
            var agn = n.json && n.json['m2m:agn'];
            if (agn) { check_agn(t, agn, 'm2m:ae', T.TYPES.ae.must, 1); }
            else { check_notification(t, n, 'm2m:ae', T.TYPES.ae.must); }
            t.expect(elapsed >= 10000, 'bn.dur(10초)가 지나기 전에 알림이 왔다: ' + elapsed + 'ms');
        }
    }
);
