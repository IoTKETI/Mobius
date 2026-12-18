'use strict';
/*
 * DMR_DEL — 삭제. ATS f_CSE_DMR_DEL_001 · 002 · 005 · 006 · 007 · 009 · 011 · 012 · 013.
 *   001  AE 아래(cin 은 그 아래 컨테이너 아래) 리소스를 만든 요청자로 삭제 → 2002, 그 뒤 AE/rn 이 4004
 *        (ATS 는 cin 도 부모를 AE 로 보고 확인한다 — f_cse_isResourceNotPresent(v_aeIndex, …) 그대로)
 *   002  DELETE 가 빠진 ACP(acor = AE 의 ri, acop 55)를 단 리소스를 AE 가 삭제 → 4103, 그 뒤 조회가 2000. ACP 자신은 pvs 를 그렇게
 *   005  컨테이너 아래 컨테이너를 삭제 → 2002, 부모 컨테이너의 st 가 2(자식 생성 + 삭제)
 *   006  cin 삭제 전후로 부모 컨테이너의 cni · cbs 가 줄어든다
 *   007  cin 둘(사이 1초) → 컨테이너/la 삭제 → 2002, 둘째 cin 조회는 실패
 *   009  cin 둘(사이 1초) → 컨테이너/ol 삭제 → 2002, 첫 cin 조회는 실패
 *   011  rcn 2 · 3 · 9 삭제 → 4000
 *   012  자식을 하나 둔 리소스를 rcn=0 으로 삭제 → 2002 · 본문 없음. 자식이 구독이면 AE2 가 sud=true · sur 있음 · nev 없음 인 알림을 받는다
 *   013  012 와 같되 rcn=1 → 2002 · rc1(자식 없음)
 */
var T = require('../lib/templates');

// f_cse_createResource — 그룹이면 mid 수와 cnm 이 같아야 한다(아니면 inconc)
async function make(t, parent, type, opts) {
    if (type !== 'grp') { return t.aux(parent, type, opts); }
    var r = await t.create(parent, 'grp', opts);
    if (r.rsc !== 2001) { t.inconc('앞준비: grp 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    var mid = (opts && opts.attrs && opts.attrs.mid) || (parent ? [t.ri(parent)] : []);
    var g = r.pc && r.pc['m2m:grp'];
    if (g && g.cnm !== undefined && Number(g.cnm) !== mid.length) { t.inconc('앞준비: grp cnm ' + g.cnm + ' (mid ' + mid.length + '개)'); }
    return r.rec;
}

// f_cse_retrieveResource — 실패면 inconc
async function read(t, rec) {
    var r = await t.retrieve(rec);
    if (!(r.rsc >= 2000 && r.rsc < 3000)) { t.inconc('조회가 ' + (r.rsc || r.status || r.error)); }
    return r.pc && r.pc[T.TYPES[rec.type].root];
}

// mw_responsePrimitiveKO — 4xxx · 5xxx · 6xxx
function is_ko(r) { return r.rsc >= 4000; }

var cases = [];

// 001
var DEL001 = { CNT: 'cnt', CIN: 'cin', SUB: 'sub', ACP: 'acp', GRP: 'grp' };
Object.keys(DEL001).forEach(function (sfx) {
    var type = DEL001[sfx];
    cases.push({
        id: 'TC_CSE_DMR_DEL_001_' + sfx,
        run: async function (t) {
            var ae = await t.register_ae();
            var attrs = {};
            if (type === 'sub') { attrs.nu = [t.addr(await t.subscription_preamble())]; }
            var parent = type === 'cin' ? await t.aux(ae, 'cnt') : ae;
            var rec = await make(t, parent, type, { attrs: attrs });
            var r = await t.del(rec);
            t.expect_rsc(r, 2002);
            t.expect(await t.not_present(ae, rec.rn), '삭제 뒤에도 ' + t.addr(ae) + '/' + rec.rn + ' 가 4004 가 아니다');
        }
    });
});

// 002
var DEL002 = { CNT: 'cnt', ACP: 'acp', SUB: 'sub', GRP: 'grp' };
Object.keys(DEL002).forEach(function (sfx) {
    var type = DEL002[sfx];
    cases.push({
        id: 'TC_CSE_DMR_DEL_002_' + sfx,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var ae = await t.register_ae();
            var acp = await t.acp_aux({ acor: [t.ri(ae)], acop: 55 });
            var attrs = {};
            if (type === 'sub') { attrs.nu = [t.addr(await t.subscription_preamble())]; }
            if (type === 'acp') { attrs.pvs = { acr: [{ acor: [t.ri(ae)], acop: 55 }] }; }
            else { attrs.acpi = [t.addr(acp)]; }
            var rec = await make(t, ae, type, { attrs: attrs });
            var r = await t.del(rec, { fr: ae.origin });
            t.expect_rsc(r, 4103);
            t.expect(await t.present(rec), '거부된 삭제 뒤 리소스가 없다');
        }
    });
});

cases.push({
    id: 'TC_CSE_DMR_DEL_005_CNT',
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var child = await t.aux(cnt, 'cnt');
        var r = await t.del(child);
        t.expect_rsc(r, 2002);
        var p = await read(t, cnt);
        t.expect(p && Number(p.st) === 2, '부모 컨테이너 st 가 2 가 아니다: ' + (p && JSON.stringify(p.st)));
    }
});

cases.push({
    id: 'TC_CSE_DMR_DEL_006_CNT_CIN',
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var cin = await t.aux(cnt, 'cin');
        var before = await read(t, cnt);
        t.expect(before && before.cni !== undefined, '삭제 전 cni 가 없다');
        var d = await t.del(cin);
        if (!(d.rsc >= 2000 && d.rsc < 3000)) { t.inconc('cin 삭제가 ' + (d.rsc || d.status || d.error)); }
        var after = await read(t, cnt);
        t.expect(after && after.cni !== undefined, '삭제 뒤 cni 가 없다');
        t.expect(before.cni > after.cni && before.cbs > after.cbs,
            'cni · cbs 가 줄지 않았다: cni ' + before.cni + ' → ' + after.cni + ', cbs ' + before.cbs + ' → ' + after.cbs);
    }
});

// 007 · 009 — 가상 리소스로 삭제한 뒤 그 cin 을 읽으면 실패해야 한다
async function two_cins(t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var c1 = await t.aux(cnt, 'cin', { rn: null });
    await t.sleep(1000);
    var c2 = await t.aux(cnt, 'cin', { rn: null });
    return { cnt: cnt, c1: c1, c2: c2 };
}
[['TC_CSE_DMR_DEL_007', 'la', 'c2'], ['TC_CSE_DMR_DEL_009', 'ol', 'c1']].forEach(function (x) {
    cases.push({
        id: x[0],
        run: async function (t) {
            var s = await two_cins(t);
            var r = await t.send({ op: 'delete', to: t.addr(s.cnt) + '/' + x[1], fr: t.origin_for(s.cnt) });
            t.expect_rsc(r, 2002);
            var g = await t.retrieve(s[x[2]]);
            t.expect(g.status !== 0, '조회: 응답 없음(' + g.error + ')');
            t.expect(is_ko(g), '/' + x[1] + ' 로 지운 cin 이 아직 읽힌다: rsc ' + g.rsc);
        }
    });
});

// 011 — 삭제에 쓸 수 없는 rcn
[2, 3, 9].forEach(function (rcn) {
    cases.push({
        id: 'TC_CSE_DMR_DEL_011_RCN_' + rcn,
        run: async function (t) {
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt');
            var r = await t.del(cnt, { rcn: rcn });
            t.expect_rsc(r, 4000);
        }
    });
});

// 012 · 013 — [부모 타입, 자식 타입]
var DEL012 = { CNT: ['cnt', 'cnt'], GRP: ['grp', 'sub'], ACP: ['acp', 'sub'] };
function del_with_child(id, rcn) {
    return Object.keys(DEL012).map(function (sfx) {
        var type = DEL012[sfx][0], child = DEL012[sfx][1];
        return {
            id: id + '_' + sfx,
            run: async function (t) {
                var ae = await t.register_ae();
                var ae2 = child === 'sub' ? await t.subscription_preamble() : null;
                var rec = await make(t, ae, type);
                await make(t, rec, child, { attrs: child === 'sub' ? { nu: [t.addr(ae2)] } : {} });
                var r = await t.del(rec, { rcn: rcn });
                t.expect_rsc(r, 2002);
                if (rcn === 0) { t.expect_no_body(r); }
                else {
                    var root = T.TYPES[type].root;
                    var p = {}; p[root] = T.TYPES[type].must;
                    t.expect_body(r, p);
                    var kids = Object.keys(r.pc[root]).filter(function (k) { return k === 'ch' || k.indexOf('m2m:') === 0; });
                    t.expect(!kids.length, '자식 리소스가 없어야 한다(rc1): ' + kids.join(', '));
                }
                if (child === 'sub') {
                    // f_cse_notifyProcedure_subscriptionDeletionHandler(mw_contentNotificationBase · sur ? · nev omit)
                    var n = await t.expect_notify(function (x) { return x.name === ae2.rn && x.sgn && x.sgn.nev === undefined && x.sgn.sur !== undefined; }, null, '구독 삭제 알림');
                    t.expect(n.sgn.sud === true, 'sud 가 true 가 아니다: ' + JSON.stringify(n.sgn.sud));
                }
            }
        };
    });
}

module.exports = cases.concat(del_with_child('TC_CSE_DMR_DEL_012', 0), del_with_child('TC_CSE_DMR_DEL_013', 1));
