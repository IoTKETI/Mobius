'use strict';
/*
 * 생성(DMR_CRE) — ATS f_CSE_DMR_CRE_001 ~ 014 · 001_cseSimu · 002_FLXC. 015 ~ 020(rcn)은 dmr_cre_rcn.js.
 *
 *   001  rn 없이 만든다 — 2001 · 응답에 rn · 만든 것이 읽힌다. 부모가 CSEBase 면 ACP 앞준비를 acpi 로 단다(ACP 자신은 빼고),
 *        그룹이면 AE 도 하나 등록한다. 부모(cnt · acp)는 CSEBase 아래 수퍼유저로 만든다(f_getOriginator(-1)).
 *        SUB_CSR 은 원격 CSE(CseSimu)가 등록한 remoteCSE 아래 그 CSE 로 만든다
 *   002  AE 아래 rn 을 주고 만든다 — 2001 · 응답 rn 이 보낸 것 · 읽힌다. FLXC 는 genericInterworkingService(ty 28)
 *   003  같은 rn 으로 두 번 — 4105
 *   004  ACP(만들기 권한 없음, 구독이면 읽기도 없음)를 단 AE 가 자기 아래에 — 4103 · 만들어지지 않았다
 *   005  mni · mbs · mia 가 -1 — 4000 · 만들어지지 않았다
 *   007  mni=1 컨테이너에 cin 둘 — 2001 · 첫 cin 이 4004 / 008 은 mbs=10 에 8바이트 둘
 *   009  cin 을 만들면 컨테이너 st 가 1 오른다
 *   010 · 011  컨테이너 아래 rn 'la' · 'ol' 컨테이너 — 4005 · 만들어지지 않았다
 *   012  선택 속성을 준 생성 — 2001 · 그 속성이 응답에 있다(f_getTemplateFromPrimitiveContent). cr 은 null 로 보낸다
 *   013  mbs=1 컨테이너에 8바이트 cin — 5207
 *   014  mbs=512 컨테이너에 cin("AnyValue") — 2001 · 컨테이너 cbs 가 8
 */
var M = require('../lib/match');
var T = require('../lib/templates');

// 앞준비 생성 — 응답까지 돌려준다(t.aux 는 기록만 준다)
async function made(t, parent, type, opts) {
    var r = await t.create(parent, type, opts);
    if (r.rsc !== 2001) { t.inconc('앞준비: ' + type + ' 생성이 ' + (r.rsc || r.status || r.error)); }
    return r;
}

// ATS f_cse_isResourcePresent — 2000 이 아니면 '만들어지지 않았다'
async function expect_present(t, rec) {
    t.expect(rec && await t.present(rec), '만든 리소스가 읽히지 않는다: ' + (rec ? t.addr(rec) : '(기록 없음)'));
}

// ATS f_cse_isResourceNotPresent — 4004 가 아니면 '만들어졌다'
async function expect_absent(t, parent, rn) {
    t.expect(await t.not_present(parent, rn), '만들어지면 안 되는 리소스가 있다(4004 아님): ' + t.addr(parent) + '/' + rn);
}

function expect_rn(t, r, want) {
    var rn = r.res && r.res.rn;
    t.expect(rn !== undefined && rn !== null, '응답에 rn 이 없다');
    if (want !== undefined) { t.expect(rn === want, 'rn 이 보낸 것과 다르다: ' + rn + ' (보낸 것 ' + want + ')'); }
}

/*
 * 원격 CSE 등록(ATS f_cse_registerRemoteCse(m_createRemoteCSEBase)) — From 은 원격 CSE-ID, 본문 cb 는 CSE-ID, rr false, poa 없음.
 * ATS 템플릿은 csi(cSE_ID)를 보내지 않는다(m_contentCreateRemoteCSE 의 cSE_ID := omit). 규격은 생성에서 M 이라(TS-0004
 * 표 7.4.4.1-3) csi(= From)를 넣어 보낸다 — cases/README.md 「ATS 와 다르게 보내는 것」. 2xxx 가 아니면 inconc.
 */
async function register_csr(t) {
    var csi = '/' + t.uniq('atsC');
    var body = { rn: t.uniq('atscsr'), csi: csi, cb: csi, rr: false, srv: ['1', '2', '2a', '3'] };
    var r = await t.send({ op: 'create', to: t.addr(null), fr: csi, ty: 16, pc: { 'm2m:csr': body } });
    if (!(r.rsc >= 2000 && r.rsc < 3000)) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120)); }
    var res = r.res || {};
    var rec = { type: 'csr', ty: 16, rn: res.rn || body.rn, ri: res.ri, parent: null, origin: res.csi || csi };
    t.created.push(rec);
    return rec;
}

var cases = [];

// ---- 001: rn 없이 ----
var C001 = {
    CNT_CB: ['cnt', null], CNT_AE: ['cnt', 'ae'], CNT_CNT: ['cnt', 'cnt'],
    GRP_CB: ['grp', null], GRP_AE: ['grp', 'ae'],
    ACP_CB: ['acp', null], ACP_AE: ['acp', 'ae'],
    SUB_CB: ['sub', null], SUB_AE: ['sub', 'ae'], SUB_CNT: ['sub', 'cnt'], SUB_ACP: ['sub', 'acp'],
    CIN_CNT: ['cin', 'cnt']
};
Object.keys(C001).forEach(function (sfx) {
    var type = C001[sfx][0], ptype = C001[sfx][1];
    cases.push({
        id: 'TC_CSE_DMR_CRE_001_' + sfx,
        run: async function (t) {
            var parent = null;
            var attrs = {};
            if (ptype === 'ae') { parent = await t.register_ae(); }
            else if (ptype) { parent = await t.aux(null, ptype); }
            else {
                if (type !== 'acp') { attrs.acpi = [(await t.acp_aux()).ri]; }
                if (type === 'grp') { await t.register_ae(); }
            }
            if (type === 'sub') { attrs.nu = [t.addr(await t.subscription_preamble())]; }
            var r = await t.create(parent, type, { rn: null, attrs: attrs });
            t.expect_rsc(r, 2001);
            expect_rn(t, r);
            await expect_present(t, r.rec);
        }
    });
});

// 원격 CSE 아래 구독(ATS f_CSE_DMR_CRE_001_cseSimu) — 알림 받을 AE1(poa = 수신기, 모두에게 열린 ACP)의 주소가 nu
cases.push({
    id: 'TC_CSE_DMR_CRE_001_SUB_CSR',
    run: async function (t) {
        var csr = await register_csr(t);
        var acp = await t.acp_aux();
        var ae1 = await t.register_ae({ poa: true, attrs: { acpi: [acp.ri] } });
        var r = await t.create(csr, 'sub', { rn: null, fr: csr.origin, attrs: { nu: [t.addr(ae1)] } });
        t.expect_rsc(r, 2001);
        expect_rn(t, r);
        await expect_present(t, r.rec);
    }
});

// ---- 002: AE 아래 rn 을 주고 ----
['cnt', 'grp', 'acp', 'sub'].forEach(function (type) {
    cases.push({
        id: 'TC_CSE_DMR_CRE_002_' + type.toUpperCase(),
        run: async function (t) {
            var ae = await t.register_ae();
            var rn = t.uniq('ats' + type);
            var opts = { rn: rn };
            if (type === 'sub') { opts.attrs = { nu: [t.addr(await t.subscription_preamble())] }; }
            var r = await t.create(ae, type, opts);
            t.expect_rsc(r, 2001);
            expect_rn(t, r, rn);
            await expect_present(t, r.rec);
        }
    });
});

/*
 * flexContainer 의 genericInterworkingService(m_createGenericInterworkingServiceBase) — 시험기 표에 base 가 없어 본문을 직접 만든다.
 * 필수는 cnd(PX_CND_GENERIC_INTERWORKING_SERVICE) 와 serviceName("MyService"). 루트 'm2m:gis' 와 serviceName 약칭 'srvN' 은
 * 규격 원문에서 확인하지 못했다.
 */
var GIS_ROOT = 'm2m:gis';
cases.push({
    id: 'TC_CSE_DMR_CRE_002_FLXC',
    run: async function (t) {
        var ae = await t.register_ae();
        var rn = t.uniq('atsgis');
        var pc = {}; pc[GIS_ROOT] = { rn: rn, cnd: 'urn:m2m:CDT-gis-v2_21_0.xsd', srvN: 'MyService' };
        var fr = t.origin_for(ae);
        var r = await t.send({ op: 'create', to: t.addr(ae), fr: fr, ty: 28, pc: pc });
        if (r.rsc === 2001) { t.created.push({ type: 'fcnt', ty: 28, rn: rn, ri: r.res && r.res.ri, parent: ae, origin: fr }); }
        t.expect_rsc(r, 2001);
        expect_rn(t, r, rn);
        var p = await t.send({ op: 'retrieve', to: t.addr(ae) + '/' + rn, fr: fr });
        t.expect(p.rsc === 2000, '만든 리소스가 읽히지 않는다: rsc ' + p.rsc);
    }
});

// ---- 003: 같은 rn 으로 두 번 ----
['cnt', 'grp', 'acp', 'sub'].forEach(function (type) {
    cases.push({
        id: 'TC_CSE_DMR_CRE_003_' + type.toUpperCase(),
        run: async function (t) {
            var ae = await t.register_ae();
            var opts = { rn: t.uniq('ats' + type) };
            if (type === 'sub') { opts.attrs = { nu: [t.addr(await t.subscription_preamble())] }; }
            await t.aux(ae, type, opts);
            var r = await t.create(ae, type, opts);
            t.expect_rsc(r, 4105);
        }
    });
});

// ---- 004: 만들기 권한이 없는 AE ----
['cnt', 'grp', 'acp', 'sub'].forEach(function (type) {
    cases.push({
        id: 'TC_CSE_DMR_CRE_004_' + type.toUpperCase(),
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var acp = await t.acp_aux({ acop: type === 'sub' ? 60 : 62 });
            var ae = await t.register_ae({ attrs: { acpi: [t.addr(acp)] } });
            var rn = t.uniq('ats' + type);
            var r = await t.create(ae, type, { rn: rn });
            t.expect_rsc(r, 4103);
            await expect_absent(t, ae, rn);
        }
    });
});

// ---- 005: 잘못된 값(-1) ----
['mni', 'mbs', 'mia'].forEach(function (attr) {
    cases.push({
        id: 'TC_CSE_DMR_CRE_005_' + attr.toUpperCase(),
        run: async function (t) {
            var ae = await t.register_ae();
            var rn = t.uniq('atscnt');
            var attrs = {}; attrs[attr] = -1;
            var r = await t.create(ae, 'cnt', { rn: rn, attrs: attrs });
            t.expect_rsc(r, 4000);
            await expect_absent(t, ae, rn);
        }
    });
});

// ---- 007 · 008: 한도를 넘는 cin — 가장 오래된 cin 이 없어진다 ----
function over_limit(id, cnt_attrs, con1, con2) {
    return {
        id: id,
        run: async function (t) {
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt', { attrs: cnt_attrs });
            var rn1 = t.uniq('atscin');
            await t.aux(cnt, 'cin', { rn: rn1, attrs: con1 ? { con: con1 } : {} });
            var r = await t.create(cnt, 'cin', { rn: rn1 + '2', attrs: con2 ? { con: con2 } : {} });
            t.expect_rsc(r, 2001);
            t.expect(await t.not_present(cnt, rn1), '가장 오래된 cin 이 남아 있다(4004 아님): ' + t.addr(cnt) + '/' + rn1);
        }
    };
}
cases.push(over_limit('TC_CSE_DMR_CRE_007_CNT_CIN', { mni: 1 }));
cases.push(over_limit('TC_CSE_DMR_CRE_008_CNT_CIN', { mbs: 10 }, 'Content1', 'Content2'));

// ---- 009: cin 생성 뒤 컨테이너 st ----
cases.push({
    id: 'TC_CSE_DMR_CRE_009',
    run: async function (t) {
        var ae = await t.register_ae();
        var rc = await made(t, ae, 'cnt');
        var st0 = rc.res && rc.res.st;
        await t.aux(rc.rec, 'cin');
        var r = await t.retrieve(rc.rec);
        t.expect_rsc(r, 2000);
        t.expect_body(r, { 'm2m:cnt': T.TYPES.cnt.must });
        var st1 = r.res.st;
        t.expect(typeof st0 === 'number' && st1 === st0 + 1, 'st 가 1 오르지 않았다: 생성 ' + JSON.stringify(st0) + ' → ' + JSON.stringify(st1));
    }
});

// ---- 010 · 011: 컨테이너 아래 'la' · 'ol' ----
[['TC_CSE_DMR_CRE_010', 'la'], ['TC_CSE_DMR_CRE_011', 'ol']].forEach(function (x) {
    cases.push({
        id: x[0],
        run: async function (t) {
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt');
            var r = await t.create(cnt, 'cnt', { rn: x[1] });
            t.expect_rsc(r, 4005);
            await expect_absent(t, cnt, x[1]);
        }
    });
});

/*
 * ---- 012: 선택 속성 ----
 * 값: 'acpi' 는 앞준비 ACP 의 구조 주소(f_getResourceAddress(vc_acpIndex)), 'cr' 은 null 로 보낸다(m_request 의 {creator, omit}),
 * 'su' 는 요청자(f_getCreateRequestPrimitive). 기대 본문은 그 타입의 필수 속성 + 보낸 선택 속성(cin 은 기본 본문의 cnf 도).
 */
var C012 = {
    CNT_ACPI: ['cnt', 'acpi'], CNT_LBL: ['cnt', 'lbl', ['MyLabel']], CNT_MNI: ['cnt', 'mni', 0], CNT_MBS: ['cnt', 'mbs', 0],
    CNT_MIA: ['cnt', 'mia', 0], CNT_CR: ['cnt', 'cr'],
    CIN_LBL: ['cin', 'lbl', ['MyLabel']], CIN_CR: ['cin', 'cr'], CIN_CNF: ['cin', 'cnf', 'text/strings:0'],
    ACP_LBL: ['acp', 'lbl', ['MyLabel']],
    SUB_ACPI: ['sub', 'acpi'], SUB_LBL: ['sub', 'lbl', ['MyLabel']], SUB_CR: ['sub', 'cr'], SUB_SU: ['sub', 'su']
};
Object.keys(C012).forEach(function (sfx) {
    var type = C012[sfx][0], attr = C012[sfx][1], value = C012[sfx][2];
    cases.push({
        id: 'TC_CSE_DMR_CRE_012_' + sfx,
        run: async function (t) {
            if (attr === 'acpi') { t.require_pics('PICS_ACP_SUPPORT'); }
            var acp = attr === 'acpi' ? await t.acp_aux() : null;
            var ae = await t.register_ae();
            var attrs = {};
            if (type === 'sub') { attrs.nu = [t.addr(await t.subscription_preamble())]; }
            var parent = type === 'cin' ? await t.aux(ae, 'cnt') : ae;
            if (attr === 'acpi') { attrs.acpi = [t.addr(acp)]; }
            else if (attr === 'cr') { attrs.cr = null; }
            else if (attr === 'su') { attrs.su = t.origin_for(parent); }
            else { attrs[attr] = value; }
            var r = await t.create(parent, type, { attrs: attrs });
            t.expect_rsc(r, 2001);
            var want = Object.assign({}, T.TYPES[type].must);
            want[attr] = M.ANY;
            if (type === 'cin') { want.cnf = M.ANY; }
            var p = {}; p[T.TYPES[type].root] = want;
            t.expect_body(r, p);
            await expect_present(t, r.rec);
        }
    });
});

// ---- 013: mbs 보다 큰 cin ----
cases.push({
    id: 'TC_CSE_DMR_CRE_013_CNT_CIN',
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt', { attrs: { mbs: 1 } });
        var r = await t.create(cnt, 'cin');
        t.expect_rsc(r, 5207);
    }
});

// ---- 014: cin 생성 뒤 컨테이너 cbs ----
cases.push({
    id: 'TC_CSE_DMR_CRE_014_CNT_CIN',
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt', { attrs: { mbs: 512 } });
        var r = await t.create(cnt, 'cin');
        t.expect_rsc(r, 2001);
        var g = await t.retrieve(cnt);
        t.expect(g.rsc >= 2000 && g.rsc < 3000, '컨테이너 조회: rsc ' + g.rsc);
        var cbs = g.res && g.res.cbs;
        t.expect(cbs === 8, 'cbs 가 8 이 아니다: ' + JSON.stringify(cbs));
    }
});

module.exports = cases;
