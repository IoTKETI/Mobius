'use strict';
/*
 * 구독 시험이 같이 쓰는 앞준비와 알림 판정 — cases/sub.js(IN 프로파일)와 cases/r3/sub.js(Release 3)가 부른다.
 * 이름이 _ 로 시작해 실행기가 시험 파일로 읽지 않는다. 알림 판정은 ATS 처럼:
 *   f_cse_notifyProcedure_representationHandler — 첫 알림이 mw_contentNotification(sur · nev.rep · nev.net)이고 rep 가 내용과 맞는다
 *   f_cse_notifyProcedure_aggregatedNoficationHandler — m2m:agn 이면 건수와 내용, 낱개면 건수만큼 하나씩 내용
 */
var M = require('../lib/match');
var T = require('../lib/templates');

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

// recv 를 주면 그 수신기에서 기다린다(기본은 시험기의 수신기)
async function expect_aggregated(t, rn, root, pattern, count, what, recv) {
    for (var got = 0; got < count; got++) {
        var n = await t.expect_notify(to_rn(rn), null, what + (got ? ' — ' + count + '건 중 ' + got + '건만 왔다' : ''), recv);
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

// AE2 에 구독(nu = AE1, bn{num=2, dur=PT10S}, pn=2) → AE2 lbl 갱신 → bn.dur(10초)가 지난 뒤에 알림
// ATS 는 PX_TAC 가 10초 이상이어야 돌고 알림을 PX_TAC 만큼 기다린다 — 여기서는 20초
// more 는 구독에 더할 속성(NTF_004 의 ln)
async function batch_duration(t, more) {
    var acp = await t.acp_aux({ rn: t.uniq('atsacp') });
    var ae1 = await t.register_ae({ poa: true, attrs: { acpi: [acp.ri] } });
    var ae2 = await t.register_ae({ attrs: { api: 'NMyApp2Id' } });
    await t.aux(ae2, 'sub', { attrs: Object.assign({ nu: [t.addr(ae1)], bn: { num: 2, dur: 'PT10S' }, nct: 1, pn: 2 }, more || {}) });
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

module.exports = {
    to_rn: to_rn, check_notification: check_notification, expect_representation: expect_representation,
    check_agn: check_agn, expect_aggregated: expect_aggregated, update_aux: update_aux, rc1: rc1,
    sub_attrs: sub_attrs, sub_setup: sub_setup, batch_duration: batch_duration
};
