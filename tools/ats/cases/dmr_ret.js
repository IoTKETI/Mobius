'use strict';
/*
 * DMR_RET — 조회. ATS f_CSE_DMR_RET_001 · 003 · 010 · 012 · 013 · 014 · 020 · 021.
 *   001  AE 아래(cin 은 그 아래 컨테이너 아래) 리소스를 만든 요청자로 조회 → 2000 · rc1(자식 없음)
 *   003  RETRIEVE 가 빠진 ACP(acop 61)를 단 리소스를 AE 가 조회 → 4103. ACP 자신은 pvs 를 61 로
 *   010  cin 둘(rn 없이) → 컨테이너/ol → 2000 · 첫 cin 의 rn
 *   012  cin 둘(사이 1초) → 컨테이너/la → 2000 · 둘째 cin 의 rn
 *   013  CSEBase 아래(수퍼유저가) 모두에게 열린 ACP 를 단 리소스 → AE 가 조회 → 2000 · rc1(AE 는 Base)
 *   014  013 과 같되 ACP 가 acop 61 → 4103. CSR 은 원격 CSE 등록(ATS m_createRemoteCSEBase — csi 를 보내지 않는다)
 *   020  rcn 0 · 2 · 3 · 9 조회 → 4000
 *   021  자식을 하나 둔 리소스를 rcn=1 로 → 2000 · rc1(자식 없음). SUB 의 자식은 schedule(ty 18)
 * 구독(SUB)은 앞준비가 AE2(poa = 수신기)와 그 ACP 를 만들고 nu 를 AE2 로 한다(f_cse_preamble_subscriptionVerification).
 */
var T = require('../lib/templates');

// rc1 템플릿 — Base 의 '?' 와 choice := omit(자식 리소스가 없다). base 만이면(choice := *) 자식은 안 본다
function expect_rc(t, r, type, base_only) {
    var root = T.TYPES[type].root;
    var p = {}; p[root] = T.TYPES[type].must;
    t.expect_body(r, p);
    if (base_only) { return; }
    var res = r.pc[root];
    var kids = Object.keys(res).filter(function (k) { return k === 'ch' || k.indexOf('m2m:') === 0; });
    t.expect(!kids.length, '자식 리소스가 없어야 한다(rc1): ' + kids.join(', '));
}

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

// 구독이면 AE2 앞준비 후 nu 를 AE2 로
async function sub_attrs(t, type, attrs) {
    attrs = attrs || {};
    if (type === 'sub') {
        var ae2 = await t.subscription_preamble();
        attrs.nu = [t.addr(ae2)];
    }
    return attrs;
}

// t.send 로 만든 리소스를 뒷정리 목록에 올린다(templates.js 에 base 가 없는 타입)
function adopt(t, r, type, ty, rn, parent, origin) {
    var res = r.pc && r.pc[T.TYPES[type] ? T.TYPES[type].root : ''];
    var rec = { type: type, ty: ty, rn: (res && res.rn) || rn, ri: res && res.ri, parent: parent || null, origin: origin };
    t.created.push(rec);
    return rec;
}

var cases = [];

// 001
var RET001 = { CNT: 'cnt', CIN: 'cin', SUB: 'sub', ACP: 'acp', GRP: 'grp' };
Object.keys(RET001).forEach(function (sfx) {
    var type = RET001[sfx];
    cases.push({
        id: 'TC_CSE_DMR_RET_001_' + sfx,
        run: async function (t) {
            var ae = await t.register_ae();
            var attrs = await sub_attrs(t, type);
            var parent = type === 'cin' ? await t.aux(ae, 'cnt') : ae;
            var rec = await make(t, parent, type, { attrs: attrs });
            var r = await t.retrieve(rec);
            t.expect_rsc(r, 2000);
            expect_rc(t, r, type);
        }
    });
});

// 003 — 리소스는 AE 아래, 요청자는 AE
var RET003 = { CNT: 'cnt', GRP: 'grp', SUB: 'sub', ACP: 'acp' };
Object.keys(RET003).forEach(function (sfx) {
    var type = RET003[sfx];
    cases.push({
        id: 'TC_CSE_DMR_RET_003_' + sfx,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var attrs = {};
            if (type !== 'acp') {
                var acp = await t.acp_aux({ acop: 61 });
                attrs.acpi = [t.addr(acp)];
            } else {
                attrs.pvs = { acr: [{ acor: ['all'], acop: 61 }] };   // TC: selfPrivileges acop 61
            }
            var ae = await t.register_ae();
            attrs = await sub_attrs(t, type, attrs);
            var rec = await make(t, ae, type, { attrs: attrs });
            var r = await t.retrieve(rec);
            t.expect_rsc(r, 4103);
        }
    });
});

// 010 · 012 — <oldest> · <latest>
async function two_cins(t, gap_ms) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var c1 = await t.aux(cnt, 'cin', { rn: null });
    if (gap_ms) { await t.sleep(gap_ms); }
    var c2 = await t.aux(cnt, 'cin', { rn: null });
    return { ae: ae, cnt: cnt, c1: c1, c2: c2 };
}
cases.push({
    id: 'TC_CSE_DMR_RET_010',
    run: async function (t) {
        var s = await two_cins(t, 0);
        var r = await t.retrieve(s.cnt, { to: t.addr(s.cnt) + '/ol' });
        t.expect_rsc(r, 2000);
        t.expect_body(r, { 'm2m:cin': Object.assign({}, T.TYPES.cin.must, { rn: s.c1.rn }) });
    }
});
cases.push({
    id: 'TC_CSE_DMR_RET_012',
    run: async function (t) {
        var s = await two_cins(t, 1000);
        var r = await t.retrieve(s.cnt, { to: t.addr(s.cnt) + '/la' });
        t.expect_rsc(r, 2000);
        t.expect_body(r, { 'm2m:cin': Object.assign({}, T.TYPES.cin.must, { rn: s.c2.rn }) });
    }
});

/*
 * 013 · 014 — 리소스는 CSEBase 아래(수퍼유저가 만든다), acpi 는 ACP 의 resourceID. 조회는 AE 의 요청자로.
 * acop 63(013) · 61(014). ACP 자신은 acpi 대신 그 ACP 의 pvs 가 정한다(013 은 Base 그대로 63, 014 는 61).
 */
async function cse_child(t, type, acop) {
    var ae = type === 'ae' ? null : await t.register_ae();
    var attrs = {};
    if (type !== 'acp') {
        var acp = await t.acp_aux({ acop: acop });
        attrs.acpi = [acp.ri];
    } else if (acop !== 63) {
        attrs.pvs = { acr: [{ acor: ['all'], acop: acop }] };
    }
    if (type === 'ae') {
        ae = await t.register_ae({ attrs: attrs });
        return { ae: ae, rec: ae };
    }
    if (type === 'csr') { return { ae: ae, rec: await csr_aux(t, attrs) }; }
    attrs = await sub_attrs(t, type, attrs);
    return { ae: ae, rec: await make(t, null, type, { attrs: attrs }) };
}

// ATS f_cse_registerRemoteCse(m_createRemoteCSEBase) — From 은 원격 CSE 의 CSE-ID, cb 도 그 값. csi 는 템플릿이 omit 이지만
// 규격은 생성에서 M 이라(TS-0004 표 7.4.4.1-3) From 과 같은 값을 넣는다 — cases/README.md 「ATS 와 다르게 보내는 것」
async function csr_aux(t, attrs) {
    var cse_id = '/' + t.uniq('atscse');
    var rn = t.uniq('atscsr');
    var body = Object.assign({ rn: rn, csi: cse_id, cb: cse_id, rr: false, srv: ['1', '2', '2a', '3'] }, attrs);
    var r = await t.send({ op: 'create', to: t.addr(null), fr: cse_id, ty: 16, pc: { 'm2m:csr': body } });
    if (r.rsc !== 2001) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    return adopt(t, r, 'csr', 16, rn, null, cse_id);
}

var RET013 = { AE: 'ae', CNT: 'cnt', SUB: 'sub', ACP: 'acp', GRP: 'grp' };
Object.keys(RET013).forEach(function (sfx) {
    var type = RET013[sfx];
    cases.push({
        id: 'TC_CSE_DMR_RET_013_' + sfx,
        run: async function (t) {
            var s = await cse_child(t, type, 63);
            var r = await t.retrieve(s.rec, { fr: s.ae.origin });
            t.expect_rsc(r, 2000);
            expect_rc(t, r, type, type === 'ae');   // AE 는 mw_contentAeBase(choice := *)
        }
    });
});

var RET014 = { ACP: 'acp', AE: 'ae', CNT: 'cnt', GRP: 'grp', CSR: 'csr', SUB: 'sub' };
Object.keys(RET014).forEach(function (sfx) {
    var type = RET014[sfx];
    cases.push({
        id: 'TC_CSE_DMR_RET_014_' + sfx,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await cse_child(t, type, 61);
            var r = await t.retrieve(s.rec, { fr: s.ae.origin });
            t.expect_rsc(r, 4103);
        }
    });
});

// 020 — 조회에 쓸 수 없는 rcn
[0, 2, 3, 9].forEach(function (rcn) {
    cases.push({
        id: 'TC_CSE_DMR_RET_020_RCN_' + rcn,
        run: async function (t) {
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt');
            var r = await t.retrieve(cnt, { rcn: rcn });
            t.expect_rsc(r, 4000);
        }
    });
});

// 021 — [부모 타입, 자식 타입]
var RET021 = { CNT: ['cnt', 'cnt'], GRP: ['grp', 'sub'], ACP: ['acp', 'sub'], SUB: ['sub', 'sch'] };
Object.keys(RET021).forEach(function (sfx) {
    var type = RET021[sfx][0], child = RET021[sfx][1];
    cases.push({
        id: 'TC_CSE_DMR_RET_021_' + sfx,
        run: async function (t) {
            var ae = await t.register_ae();
            var ae2 = (child === 'sub' || type === 'sub') ? await t.subscription_preamble() : null;
            var rec = await make(t, ae, type, { attrs: type === 'sub' ? { nu: [t.addr(ae2)] } : {} });
            if (child === 'sch') {
                // m_createScheduleBase — templates.js 에 base 가 없어 직접 보낸다
                var rn = t.uniq('atssch');
                var r0 = await t.send({ op: 'create', to: t.addr(rec), fr: t.origin_for(rec), ty: 18, pc: { 'm2m:sch': { rn: rn, se: { sce: ['* * * * * * *'] } } } });
                if (r0.rsc !== 2001) { t.inconc('앞준비: schedule 생성이 ' + (r0.rsc || r0.status || r0.error) + ' — ' + (r0.text || '').slice(0, 160)); }
                adopt(t, r0, 'sch', 18, rn, rec, t.origin_for(rec));
            } else {
                await make(t, rec, child, { attrs: child === 'sub' ? { nu: [t.addr(ae2)] } : {} });
            }
            var r = await t.retrieve(rec, { rcn: 1 });
            t.expect_rsc(r, 2000);
            expect_rc(t, r, type);
        }
    });
});

module.exports = cases;
