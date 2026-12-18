'use strict';
/*
 * CE_DMR · 갱신(UPDATE). ATS f_CSE_DMR_UPD_001 ~ 016 · 019 ~ 022(PermutationFunctions) 와 005 · 012 · 013(Release_1).
 * 시험 이름의 꼬리가 타입과 속성이다(_CNT_LBL = 컨테이너의 lbl). ATS TC 가 함수 뒤에 하는 확인(응답과 다시 읽은
 * 리소스의 속성 값)도 같이 옮겼다 — 응답 본문에 그 리소스가 있을 때만 본다(ATS: ispresent · ischosen).
 *
 *   001 lbl 이 있는 것을 다른 lbl 로 2004 · 002 lbl 없는 것에 lbl 2004 · 003 lbl 을 null 로(지운다) 2004
 *   004 여러 속성을 한 번에(그중 하나는 null) 2004 · 005 없는 리소스 4004 · 006 갱신 권한 없는 ACP(acop 59) 4103
 *   007 ct(RO) 4000 · 008 필수 RW 속성을 null 로 4000 · 009 그 타입에 없는 속성 4000 · 010 갱신 뒤 st 가 1
 *   011 cin 갱신 4005 · 012 /la 갱신 4005 · 013 /ol 갱신 4005
 *   014 AE 아래 리소스의 선택 속성 2004(응답만 본다) · 015 CSEBase 아래(acpi 를 단) 리소스의 선택 속성 2004
 *   016 CSEBase 아래 리소스의 필수 RW 속성 2004(remoteCSE 는 원격 CSE 로 등록)
 *   019 rcn 2 · 3 은 갱신에 쓸 수 없다 4000 · 020 rcn 0 본문 없음 · 021 rcn 1 리소스 · 022 rcn 9 바뀐 속성만(lt · st)
 * 앞준비: 001~004 · 006~009 · 014 · 019~022 는 AE 를 등록하고 그 아래에 만든다(구독이면 AE2 · ACP 앞준비, nu = AE2).
 * 015 · 016 은 ACP 를 CSEBase 아래 만들고(acpi) 대상을 CSEBase 아래 수퍼유저로 만든다(AE 는 등록, remoteCSE 는 CSE 가 등록).
 */
var M = require('../lib/match');
var T = require('../lib/templates');

var TYPE = { CNT: 'cnt', SUB: 'sub', ACP: 'acp', GRP: 'grp', AE: 'ae', CSR: 'csr' };
var ET = '20301231T012345';
var CT = '21001231T012345';

// ── 값 비교 · 보이기 ──

function canon(v) {
    if (Array.isArray(v)) { return v.map(canon); }
    if (v !== null && typeof v === 'object') {
        var o = {};
        Object.keys(v).sort().forEach(function (k) { o[k] = canon(v[k]); });
        return o;
    }
    return v;
}
function same(a, b) { return JSON.stringify(canon(a)) === JSON.stringify(canon(b)); }
// 수퍼유저 origin 은 보이지 않는다
function show(t, v) { return v === undefined ? '없음' : JSON.stringify(v).split(t.cfg.su).join('(superuser)'); }

function res_of(r, type) { return r.pc ? r.pc[T.TYPES[type].root] : undefined; }
function ok(rsc) { return [2000, 2001, 2002, 2004].indexOf(rsc) >= 0; }   // ATS mw_responsePrimitiveOK

/*
 * want = { 속성: 기대 } — 기대는 값(같아야 한다) · M.ABSENT(없어야 한다) · 술어(label 이 문장에 쓰인다).
 * res 가 없으면(ATS: ischosen 아님) 보지 않는다.
 */
function check(t, res, want, where) {
    if (res === undefined || res === null) { return; }
    Object.keys(want).forEach(function (k) {
        var w = want[k], v = res[k];
        var good = w === M.ABSENT ? v === undefined : (typeof w === 'function' ? w(v) : same(v, w));
        if (!good) {
            t.fail(where + ' ' + k + ' = ' + show(t, v) + ' (기대 ' + (w === M.ABSENT ? '없음' : typeof w === 'function' ? w.label : show(t, w)) + ')');
        }
    });
}

// ATS 의 "== 값이면 fail"(갱신되지 않아야 한다)
function not_set(want) { return M.label(function (v) { return !same(v, want); }, JSON.stringify(want) + ' 이 아님'); }
// ATS 003: 있으면 {""} 와 맞아야 한다
var LBL_GONE = M.label(function (v) { return v === undefined || same(v, ['']); }, '없거나 [""]');
var PRESENT = M.label(function (v) { return v !== undefined && v !== null; }, '있음');

// ATS f_cse_retrieveResource — 그 리소스의 요청자로 다시 읽는다. 2xxx 가 아니면 inconc
async function reread(t, rec) {
    var g = await t.retrieve(rec);
    if (!ok(g.rsc)) { t.inconc('다시 읽기: rsc ' + (g.rsc || g.status || g.error)); }
    return res_of(g, rec.type);
}

// ── 앞준비 ──

// AE 등록 → 구독이면 AE2 앞준비(nu = AE2) → AE 아래에 만든다(ATS: f_cse_preamble_registerAe · subscriptionVerification · createResource)
async function under_ae(t, type, attrs, ae) {
    ae = ae || await t.register_ae();
    attrs = Object.assign({}, attrs || {});
    if (type === 'sub') {
        var ae2 = await t.subscription_preamble();
        attrs.nu = [t.addr(ae2)];
    }
    return t.aux(ae, type, { attrs: attrs });
}

// ATS f_cse_registerRemoteCse(m_createRemoteCSEBase) — 원격 CSE 가 CSEBase 에 등록한다. From = 그 CSE-ID, cb = CSE-ID, rr false.
// ATS 템플릿은 csi(M) 를 보내지 않는다. 규격대로(TS-0004 표 7.4.4.1-3) From 과 같은 값을 넣는다 — cases/README.md
// 「ATS 와 다르게 보내는 것」. 뒷정리가 지우도록 기록을 t.created 에 넣는다
async function register_csr(t, attrs) {
    var csi = '/' + t.uniq('atscse');
    var rn = t.uniq('atscsr');
    var body = Object.assign({ rn: rn, csi: csi, cb: csi, rr: false, srv: ['1', '2', '2a', '3'] }, attrs || {});
    var r = await t.send({ op: 'create', to: t.addr(null), fr: csi, ty: 16, pc: { 'm2m:csr': body } });
    if (!ok(r.rsc)) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    var res = res_of(r, 'csr') || {};
    var rec = { type: 'csr', ty: 16, rn: res.rn || rn, ri: res.ri, parent: null, origin: res.csi || csi };
    t.created.push(rec);
    if (!rec.ri) { await t.learn_ri(rec); }
    return rec;
}

// ── 시험 ──

var cases = [];
function add(id, run) { cases.push({ id: 'TC_CSE_DMR_UPD_' + id, run: run }); }

// 갱신 → 2004 → 응답과 다시 읽은 리소스의 속성 확인(get 이 false 면 다시 읽지 않는다 — 014)
async function expect_updated(t, rec, upd, want_resp, want_get) {
    var r = await t.update(rec, upd);
    t.expect_rsc(r, 2004);
    check(t, res_of(r, rec.type), want_resp, '응답의');
    if (want_get !== false) { check(t, await reread(t, rec), want_get || want_resp, '다시 읽은'); }
}

// 001 · 002 · 003 — lbl
['CNT', 'SUB', 'ACP', 'GRP'].forEach(function (sfx) {
    var type = TYPE[sfx];
    add('001_' + sfx + '_LBL', async function (t) {
        var rec = await under_ae(t, type, { lbl: ['VALUE_1'] });
        await expect_updated(t, rec, { lbl: ['VALUE_2'] }, { lbl: ['VALUE_2'] });
    });
    add('002_' + sfx + '_LBL', async function (t) {
        var rec = await under_ae(t, type);
        await expect_updated(t, rec, { lbl: ['VALUE_1'] }, { lbl: ['VALUE_1'] });
    });
    // ATS: lbl 을 null 로 보낸다(nullFields)
    add('003_' + sfx + '_LBL', async function (t) {
        var rec = await under_ae(t, type, { lbl: ['VALUE_1'] });
        await expect_updated(t, rec, { lbl: null }, { lbl: LBL_GONE });
    });
});

// 004 — 여러 속성(셋째는 null). 응답과 다시 읽은 것에서 보는 속성이 TC 마다 다르다
var U004 = {
    CNT_ET_MNI_LBL: {
        type: 'cnt', create: { lbl: ['VALUE_1'] }, upd: { et: ET, mni: 5, lbl: null },
        resp: { et: ET, mni: 5, lbl: M.ABSENT }, get: { et: ET, mni: 5, lbl: M.ABSENT }
    },
    SUB_ET_LBL_EXC: {
        type: 'sub', create: { exc: 10 }, upd: { et: ET, lbl: ['VALUE_1'], exc: null },
        resp: { lbl: ['VALUE_1'], et: ET, exc: M.ABSENT }, get: { exc: M.ABSENT }
    },
    // 만들 때 pv 의 acr 은 빈 목록, 갱신에서 pvs(all/62) · pv(all/63) · lbl null
    ACP_PVS_PV_LBL: {
        type: 'acp', create: { lbl: ['VALUE_1'], pv: { acr: [] } },
        upd: { pvs: { acr: [{ acor: ['all'], acop: 62 }] }, pv: { acr: [{ acor: ['all'], acop: 63 }] }, lbl: null },
        resp: {
            pvs: M.label(function (v) { return !!(v && v.acr && v.acr[0] && v.acr[0].acop === 62); }, 'acr[0].acop 62'),
            pv: { acr: [{ acor: ['all'], acop: 63 }] }, lbl: M.ABSENT
        },
        get: { lbl: M.ABSENT }
    },
    GRP_ET_GN_LBL: {
        type: 'grp', create: { lbl: ['VALUE_1'] }, upd: { et: ET, gn: 'VALUE_1', lbl: null },
        resp: { gn: 'VALUE_1', et: ET, lbl: M.ABSENT }, get: { gn: 'VALUE_1', et: ET, lbl: M.ABSENT }
    }
};
Object.keys(U004).forEach(function (sfx) {
    var c = U004[sfx];
    add('004_' + sfx, async function (t) {
        var rec = await under_ae(t, c.type, c.create);
        await expect_updated(t, rec, c.upd, c.resp, c.get);
    });
});

// 005 — AE 아래 없는 이름(구조 주소)으로 컨테이너 갱신 → 4004
add('005', async function (t) {
    var ae = await t.register_ae();
    var r = await t.send({ op: 'update', to: t.addr(ae) + '/nonExistingName', fr: t.origin_for(ae), pc: { 'm2m:cnt': {} } });
    t.expect_rsc(r, 4004);
});

// 006 — CSEBase 아래 ACP(acor all, acop 59 = 갱신 없음). 대상은 acpi 로 그 ACP 의 구조 주소, ACP 는 pvs 의 acop 59 → 4103
['CNT', 'ACP', 'SUB', 'GRP'].forEach(function (sfx) {
    var type = TYPE[sfx];
    add('006_' + sfx + '_LBL', async function (t) {
        t.require_pics('PICS_ACP_SUPPORT');
        var acp = await t.acp_aux({ acop: 59 });
        var ae = await t.register_ae();
        var attrs = type === 'acp' ? { pvs: { acr: [{ acor: ['all'], acop: 59 }] } } : { acpi: [t.addr(acp)] };
        var rec = await under_ae(t, type, attrs, ae);
        var r = await t.update(rec, { lbl: ['VALUE_1'] });
        t.expect_rsc(r, 4103);
        check(t, await reread(t, rec), { lbl: not_set(['VALUE_1']) }, '다시 읽은');
    });
});

// 007 — ct 는 RO → 4000, 그대로여야 한다
['CNT', 'SUB', 'ACP', 'GRP'].forEach(function (sfx) {
    var type = TYPE[sfx];
    add('007_' + sfx + '_CT', async function (t) {
        var rec = await under_ae(t, type);
        var r = await t.update(rec, { ct: CT });
        t.expect_rsc(r, 4000);
        check(t, await reread(t, rec), { ct: not_set(CT) }, '다시 읽은');
    });
});

// 008 — 필수 RW 속성을 null 로 → 4000, 그대로 있어야 한다
var U008 = { SUB_NU: ['sub', 'nu'], ACP_PVS: ['acp', 'pvs'], GRP_MNM: ['grp', 'mnm'] };
Object.keys(U008).forEach(function (sfx) {
    var type = U008[sfx][0], attr = U008[sfx][1];
    add('008_' + sfx, async function (t) {
        var rec = await under_ae(t, type);
        var upd = {}; upd[attr] = null;
        var r = await t.update(rec, upd);
        t.expect_rsc(r, 4000);
        var want = {}; want[attr] = PRESENT;
        check(t, await reread(t, rec), want, '다시 읽은');
    });
});

// 009 — 그 타입에 없는 속성 → 4000
var U009 = { CNT_EXC: ['cnt', { exc: 1 }], SUB_MNI: ['sub', { mni: 5 }], ACP_EXC: ['acp', { exc: 1 }], GRP_EXC: ['grp', { exc: 1 }] };
Object.keys(U009).forEach(function (sfx) {
    add('009_' + sfx, async function (t) {
        var rec = await under_ae(t, U009[sfx][0]);
        var r = await t.update(rec, U009[sfx][1]);
        t.expect_rsc(r, 4000);
    });
});

// 010 — 컨테이너 lbl 갱신 뒤 다시 읽으면 st 가 1
add('010_CNT', async function (t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var u = await t.update(cnt, { lbl: ['VALUE_1'] });   // ATS f_cse_updateResource — 실패면 inconc
    if (!ok(u.rsc)) { t.inconc('앞준비: 갱신이 ' + (u.rsc || u.status || u.error)); }
    var g = await t.retrieve(cnt);
    t.expect(ok(g.rsc), '조회: rsc ' + (g.rsc || g.status || g.error));
    check(t, await reread(t, cnt), { st: 1 }, '다시 읽은');
});

// 011 — cin 은 갱신할 수 없다 → 4005, lbl 이 들어가지 않아야 한다
add('011_CNT_CIN', async function (t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var cin = await t.aux(cnt, 'cin');
    var r = await t.update(cin, { lbl: ['LABEL'] });
    t.expect_rsc(r, 4005);
    check(t, await reread(t, cin), { lbl: not_set(['LABEL']) }, '다시 읽은 cin 의');
});

// 012 · 013 — 컨테이너의 /la · /ol 에 cin 갱신 → 4005, cin 의 lbl 이 그대로
[['012', 'la'], ['013', 'ol']].forEach(function (x) {
    add(x[0], async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var cin = await t.aux(cnt, 'cin');
        var r = await t.send({ op: 'update', to: t.addr(cnt) + '/' + x[1], fr: t.origin_for(cnt), pc: { 'm2m:cin': { lbl: ['LABEL'] } } });
        t.expect_rsc(r, 4005);
        check(t, await reread(t, cin), { lbl: not_set(['LABEL']) }, '다시 읽은 cin 의');
    });
});

// 014 — AE 아래 리소스의 선택 속성(만들 때 값 → 바꾼 값). 응답만 본다
var U014 = {
    CNT_MNI: ['cnt', 'mni', 1, 2], CNT_MBS: ['cnt', 'mbs', 256, 512], CNT_MIA: ['cnt', 'mia', 60, 120],
    CNT_LBL: ['cnt', 'lbl', ['VALUE_1'], ['VALUE_2']], SUB_LBL: ['sub', 'lbl', ['VALUE_1'], ['VALUE_2']],
    ACP_LBL: ['acp', 'lbl', ['VALUE_1'], ['VALUE_2']]
};
Object.keys(U014).forEach(function (sfx) {
    var c = U014[sfx];
    add('014_' + sfx, async function (t) {
        var a = {}; a[c[1]] = c[2];
        var u = {}; u[c[1]] = c[3];
        var rec = await under_ae(t, c[0], a);
        await expect_updated(t, rec, u, u, false);
    });
});
// ATS p_acpsRequired: AE 아래 ACP 둘(MyAcp1 · MyAcp2), acpi 는 구조 주소로 하나 → 다른 하나
add('014_CNT_ACPI', async function (t) {
    var ae = await t.register_ae();
    var acp1 = await t.aux(ae, 'acp');
    var acp2 = await t.aux(ae, 'acp');
    var rec = await under_ae(t, 'cnt', { acpi: [t.addr(acp1)] }, ae);
    var u = { acpi: [t.addr(acp2)] };
    await expect_updated(t, rec, u, u, false);
});

/*
 * 015 — 선택 속성. ACP(CSEBase 아래, acor all/63)를 만들어 대상의 acpi 로 걸고, AE 는 그 acpi 로 등록한다.
 * 대상은 CSEBase 아래에 수퍼유저가 만든다(AE 는 그 acpi 로 등록 · ACP 는 ACP 앞준비 없이).
 * second 면 두 번째 ACP(CSEBase 아래)를 만들어 갱신의 acpi(grp 의 macp 면 macp)에 쓴다.
 */
async function f015(t, type, upd_of, second) {
    var attrs = {};
    var acp = null, acp2 = null;
    if (type !== 'acp') { acp = await t.acp_aux(); attrs.acpi = [acp.ri]; }
    if (type !== 'ae' && type !== 'acp') { await t.register_ae({ attrs: { acpi: [acp.ri] } }); }
    if (second) { acp2 = await t.aux(null, 'acp', { fr: t.cfg.su }); }
    var rec;
    if (type === 'ae') { rec = await t.register_ae({ attrs: attrs }); }
    else {
        if (type === 'sub') { var ae2 = await t.subscription_preamble(); attrs.nu = [t.addr(ae2)]; }
        rec = await t.aux(null, type, { attrs: attrs, fr: t.cfg.su });
    }
    var u = upd_of({ t: t, acp2: acp2 });
    await expect_updated(t, rec, u, u);
}
var U015 = {
    AE_LBL: ['ae', function () { return { lbl: ['MyLabel'] }; }],
    AE_APN: ['ae', function () { return { apn: 'MyAppName' }; }],
    AE_POA: ['ae', function (x) { return { poa: [x.t.recv.url('ae2poa')] }; }],
    CNT_MNI: ['cnt', function () { return { mni: 5 }; }],
    CNT_MBS: ['cnt', function () { return { mbs: 512 }; }],
    CNT_MIA: ['cnt', function () { return { mia: 1 }; }],
    CNT_LBL: ['cnt', function () { return { lbl: ['MyLabel'] }; }],
    SUB_LBL: ['sub', function () { return { lbl: ['MyLabel'] }; }],
    ACP_LBL: ['acp', function () { return { lbl: ['MyLabel'] }; }],
    AE_ACPI: ['ae', function (x) { return { acpi: [x.acp2.ri] }; }, true],
    CNT_ACPI: ['cnt', function (x) { return { acpi: [x.acp2.ri] }; }, true],
    GRP_ACPI: ['grp', function (x) { return { acpi: [x.acp2.ri] }; }, true],
    SUB_ACPI: ['sub', function (x) { return { acpi: [x.acp2.ri] }; }, true],
    GRP_LBL: ['grp', function () { return { lbl: ['MyLabel'] }; }],
    GRP_GN: ['grp', function () { return { gn: 'MyGroupName' }; }],
    GRP_MACP: ['grp', function (x) { return { macp: [x.acp2.ri] }; }, true]
};
Object.keys(U015).forEach(function (sfx) {
    var c = U015[sfx];
    add('015_' + sfx, function (t) { return f015(t, c[0], c[1], !!c[2]); });
});

/*
 * 016 — 필수 RW 속성. AE1 을 수신기 poa 로 등록(대상이 AE 가 아니면), ACP(CSEBase 아래)를 만들어 acpi 로 걸고,
 * 대상은 CSEBase 아래 수퍼유저로(AE 는 그 acpi 로 등록, remoteCSE 는 원격 CSE 가 등록). 구독의 nu 갱신은 AE1 의 주소,
 * 그룹이면 AE2(같은 acpi, 수신기 poa)를 등록하고 mid 갱신은 AE2 의 주소다.
 */
async function f016(t, type, upd_of) {
    var ae = null, attrs = {};
    if (type !== 'ae') { ae = await t.register_ae({ poa: true }); }
    var acp = null;
    if (type !== 'acp') { acp = await t.acp_aux(); attrs.acpi = [acp.ri]; }
    var rec;
    if (type === 'csr') { rec = await register_csr(t, attrs); }
    else if (type === 'ae') { rec = await t.register_ae({ attrs: attrs }); }
    else {
        if (type === 'sub') { var ae2 = await t.subscription_preamble(); attrs.nu = [t.addr(ae2)]; }
        rec = await t.aux(null, type, { attrs: attrs, fr: t.cfg.su });
    }
    var u = upd_of(t);
    if (type === 'sub' && u.nu) { u.nu = [t.addr(ae)]; }
    if (type === 'grp') {
        var g2 = await t.register_ae({ poa: true, attrs: { api: 'NMyApp2Id', acpi: [acp.ri] } });
        if (u.mid) { u.mid = [t.addr(g2)]; }
    }
    await expect_updated(t, rec, u, u);
}
var U016 = {
    AE_ET: ['ae', { et: ET }], AE_RR: ['ae', { rr: true }],
    CSR_ET: ['csr', { et: ET }], CSR_RR: ['csr', { rr: true }],
    CNT_ET: ['cnt', { et: ET }],
    SUB_ET: ['sub', { et: ET }], SUB_NU: ['sub', { nu: ['NotReachableNotificationURI'] }], SUB_NCT: ['sub', { nct: 2 }],
    ACP_ET: ['acp', { et: ET }],
    ACP_PV: ['acp', function (t) { return { pv: { acr: [{ acor: [t.cfg.su], acop: 61 }] } }; }],
    ACP_PVS: ['acp', function (t) { return { pvs: { acr: [{ acor: [t.cfg.su], acop: 62 }] } }; }],
    GRP_ET: ['grp', { et: ET }], GRP_MNM: ['grp', { mnm: 10 }], GRP_MID: ['grp', { mid: ['NotInitialized'] }]
};
Object.keys(U016).forEach(function (sfx) {
    var c = U016[sfx];
    var upd_of = typeof c[1] === 'function' ? c[1] : function () { return JSON.parse(JSON.stringify(c[1])); };
    add('016_' + sfx, function (t) { return f016(t, c[0], upd_of); });
});

// 019 — rcn 2(구조 주소) · 3(속성과 구조 주소)은 갱신에 쓸 수 없다 → 4000
[2, 3].forEach(function (rcn) {
    add('019_RCN_' + rcn, async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.update(cnt, { lbl: ['VALUE_1'] }, { rcn: rcn });
        t.expect_rsc(r, 4000);
    });
});

/*
 * 020 · 021 · 022 — AE 아래에 대상을 만들고 그 아래 자식(컨테이너면 컨테이너, 그룹 · ACP 면 구독 — nu 는 AE2)을 둔 뒤
 * lbl 을 rcn 0 · 1 · 9 로 갱신한다.
 */
async function f02x(t, type) {
    var ae = await t.register_ae();
    var child = type === 'cnt' ? 'cnt' : 'sub';
    var cattrs = {};
    if (child === 'sub') { var ae2 = await t.subscription_preamble(); cattrs.nu = [t.addr(ae2)]; }
    var rec = await t.aux(ae, type);
    await t.aux(rec, child, { attrs: cattrs });
    return rec;
}
// 022: mw_content*_allOmit 에 lt(컨테이너는 st 도)만 '?' — 다른 속성은 모두 없어야 한다
function only(keys) {
    return M.label(function (v) {
        if (!v || typeof v !== 'object') { return false; }
        var have = Object.keys(v);
        return keys.every(function (k) { return v[k] !== undefined && v[k] !== null; }) &&
            have.every(function (k) { return keys.indexOf(k) >= 0; });
    }, keys.join(' · ') + ' 만 있는 것');
}
['CNT', 'GRP', 'ACP'].forEach(function (sfx) {
    var type = TYPE[sfx];
    var root = T.TYPES[type].root;
    add('020_' + sfx, async function (t) {
        var rec = await f02x(t, type);
        var r = await t.update(rec, { lbl: ['VALUE_1'] }, { rcn: 0 });
        t.expect_rsc(r, 2004);
        t.expect_no_body(r);
    });
    add('021_' + sfx, async function (t) {
        var rec = await f02x(t, type);
        var r = await t.update(rec, { lbl: ['VALUE_1'] }, { rcn: 1 });
        t.expect_rsc(r, 2004);
        var p = {}; p[root] = Object.assign({}, T.TYPES[type].must, { lbl: M.ANY });
        t.expect_body(r, p);
    });
    add('022_' + sfx, async function (t) {
        var rec = await f02x(t, type);
        var r = await t.update(rec, { lbl: ['VALUE_1'] }, { rcn: 9 });
        t.expect_rsc(r, 2004);
        var p = {}; p[root] = only(type === 'cnt' ? ['lt', 'st'] : ['lt']);
        t.expect_body(r, p);
    });
});

module.exports = cases;
