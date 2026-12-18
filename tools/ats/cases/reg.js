'use strict';
/*
 * CE_REG — AE 등록과 remoteCSE 등록(TS-0001 10.1). ATS f_CSE_REG_{CRE,RET,UPD,DEL}_*.
 *
 * AE 쪽(AeSimu) — 요청자(X-M2M-Origin)는 ATS 그대로다: PX_TS_AE1.aeIdStem 은 omit(헤더 없음), 'C' · 'S' · '' ·
 *   아래 PIXIT 의 AE-ID. f_cse_preamble_registerAe 도 aeIdStem(omit)이라 Origin 없이 등록한다(register_ae 기본 'C' 가 아니다).
 * remoteCSE 쪽(CseSimu "CSE1") — 시험기가 원격 CSE 다. CSE-ID 는 실행마다 '/atscse…', poa 는 수신기 주소.
 *   ATS m_createRemoteCSEBase 는 csi 를 보내지 않는다(템플릿 주석은 '//M' 인데 omit). 규격은 생성에서 M 이라(TS-0004
 *   표 7.4.4.1-3) csi(= From)를 넣어 보낸다 — cases/README.md 「ATS 와 다르게 보내는 것」. ATS_REG_CSI=0 이면 ATS 그대로 뺀다.
 * MN-CSE 전용 함수(_CRE_005 · 006 · 007 · DEL_006 · 007)는 첫머리 PICS 검사에서 inconc 다 — 그 뒤(MN-CSE 가
 *   IN-CSE 에 등록하고 AE 를 announce)는 IN-CSE 인 IUT 에서 일어나지 않아 옮기지 않았다.
 * PIXIT 의 허용·불허 AE-ID / App-ID 는 IUT 설정(conf allowedAeIds · allowedAppIds)과 맞아야 _004 · _016 이 뜻을 갖는다.
 */
var M = require('../lib/match');
var T = require('../lib/templates');

// ATS PIXIT(OneM2M_Pixits.ttcn) — 기본값 그대로. PX_SRT 만 IUT 가 밝힌 지원 타입으로 채웠다(ATS 기본 {1,2,3,4} 는 예시)
var PX = {
    ALLOWED_C_AE_IDS: ['C-AllowedAeId'],
    NOT_ALLOWED_C_AE_IDS: ['C-NotAllowedAeId'],
    ALLOWED_S_AE_IDS: ['S-AllowedAeId'],
    NOT_ALLOWED_APP_ID: 'NotAllowedAppId',
    SRT: [1, 2, 3, 4, 5, 9, 10, 13, 14, 16, 23, 24, 28, 46],
    NODE_ID: 'atsNodeID'        // c_defaultNodeID — 값은 보지 않는다(nl 이 있는지만)
};
var SRV = ['1', '2', '2a', '3'];
var CSI_FIX = process.env.ATS_REG_CSI !== '0';

function must(list) { var o = {}; list.forEach(function (k) { o[k] = M.ANY; }); return o; }
function add(base, extra) { return Object.assign({}, base, extra || {}); }
function ok(r) { return r.rsc >= 2000 && r.rsc < 3000; }

// mw_contentRemoteCSEBase 의 '?'
var CSR_MUST = must(['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'et', 'cb', 'csi', 'rr', 'srv']);
// mw_contentCSEBase_rc1 — pi 는 "" (코덱이 null 로 쓴다), choice(자식)는 omit
var PI_NULL = M.label(function (v) { return v === null || v === ''; }, 'null(ATS 의 "")');
var CB_RC1 = add(must(['rn', 'ty', 'ri', 'ct', 'lt', 'csi', 'srt', 'poa', 'srv']), { pi: PI_NULL, ch: M.ABSENT });
// mw_contentAeAnnc_base
var AEA_MUST = must(['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'et', 'lnk']);

function body_of(r, root) { return r.pc && r.pc[root]; }

// ── AE ─────────────────────────────────────────────────────────────────
// m_createAe(appId, omit, from) + f_getCreateRequestPrimitive — poa 가 있으면 rr = true. from 기본은 aeIdStem(omit)
function create_ae(t, opts) {
    opts = opts || {};
    var attrs = add(opts.attrs);
    if (attrs.poa) { attrs.rr = true; }
    return t.create(null, 'ae', { fr: opts.fr === undefined ? null : opts.fr, rn: opts.rn, attrs: attrs, omit: opts.omit });
}

// f_cse_preamble_registerAe — aeIdStem(omit)
function pre_ae(t) { return t.register_ae({ fr: null }); }

// f_cse_createResource(int2, …) — 2001 이 아니면 inconc
async function aux_ae(t, opts) {
    var r = await create_ae(t, opts);
    if (r.rsc !== 2001) { t.inconc('앞준비: AE 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120)); }
    return r.rec;
}

// f_resourceIdCleaner — SP 상대 · 절대 앞부분을 떼고 ri 만
function ri_clean(ri) { return String(ri).split('/').pop(); }

// ── remoteCSE(CSE1) ───────────────────────────────────────────────────
function new_cse(t) { return { csi: t.uniq('/atscse'), rn: t.uniq('atscsr'), name: t.uniq('atscb') }; }

// m_createRemoteCSEBase — From · cb 는 CSE1 의 CSE-ID, rr=false, srv. poa 가 있으면 rr = true(f_getCreateRequestPrimitive)
function csr_pc(cse, extra) {
    var b = add({ rn: cse.rn, cb: cse.csi, rr: false, srv: SRV.slice() }, extra);
    if (b.poa) { b.rr = true; }
    if (CSI_FIX) { b.csi = cse.csi; }
    return { 'm2m:csr': b };
}

async function create_csr(t, cse, extra) {
    var r = await t.send({ op: 'create', to: t.addr(null), fr: cse.csi, ty: 16, pc: csr_pc(cse, extra) });
    if (r.rsc === 2001) {
        var res = body_of(r, 'm2m:csr') || {};
        // f_getOriginator(csr) = 응답의 cSE_ID
        r.rec = { type: 'csr', ty: 16, rn: res.rn || cse.rn, ri: res.ri, parent: null, origin: res.csi || cse.csi };
        t.created.push(r.rec);
        if (!r.rec.ri) { await t.learn_ri(r.rec); }
    }
    return r;
}

// f_cse_registerRemoteCse(요청, 기대 내용) — OK 가 아니면 inconc. 내용이 어긋나면 ATS 는 tc_ac 시간 초과로 inconc
async function register_csr(t, cse, extra, content) {
    var r = await create_csr(t, cse, extra);
    if (!ok(r)) { t.inconc('앞준비: remoteCSE 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120)); }
    if (content) {
        var probs = M.check(r.pc, content);
        if (probs.length) { t.inconc('remoteCSE 생성 응답이 기대 내용과 다르다(ATS 는 시간 초과로 inconc): ' + probs.slice(0, 4).join(' / ')); }
    }
    return r.rec;
}

// f_cse_isResourcePresent(_cseSimu) — 2000 true · 4004 false · 그 밖은 inconc
async function present(t, rec) {
    var r = await t.retrieve(rec);
    if (r.rsc === 2000) { return true; }
    if (r.rsc === 4004) { return false; }
    return t.inconc('있는지 확인: rsc ' + (r.rsc || r.status || r.error));
}

// m_createAEAnnc(-, -, omit, link) — lbl Credential-ID:None, et 20301231T012345. From 은 f_getOriginator(remoteCSE)
async function create_aea(t, csr, lnk) {
    var r = await t.send({
        op: 'create', to: t.addr(csr), fr: t.origin_for(csr), ty: 10002,
        pc: { 'm2m:aeA': { lbl: ['Credential-ID:None'], et: '20301231T012345', lnk: lnk } }
    });
    if (r.rsc === 2001) {
        var res = body_of(r, 'm2m:aeA') || {};
        r.rec = { type: 'aeA', ty: 10002, rn: res.rn, ri: res.ri, parent: csr, origin: t.origin_for(csr), aei: res.aei };
        if (res.rn) { t.created.push(r.rec); }
    }
    return r;
}

// f_getUpdateRequestPrimitive(int10002, …) — 주소는 SP 상대
function update_aea(t, rec, attrs) {
    return t.send({ op: 'update', to: t.addr(rec, { scope: 'sp' }), fr: t.origin_for(rec), pc: { 'm2m:aeA': attrs } });
}

function mn_only(t) { t.require_pics('PICS_MN_CSE'); }

var cases = [];
function tc(id, run) { cases.push({ id: 'TC_CSE_REG_' + id, run: run }); }

// ── CRE ───────────────────────────────────────────────────────────────
// _001 SP 상대 AE-ID(PX_CSE_ID/stem) · _002 stem 그대로 — 허용 목록에 있는 AE-ID 로 2001
[['CAE', PX.ALLOWED_C_AE_IDS[0]], ['SAE', PX.ALLOWED_S_AE_IDS[0]]].forEach(function (p) {
    tc('CRE_001_' + p[0], async function (t) {
        if (p[1][0] === 'S') { t.require_pics('PICS_IN_CSE'); }
        var r = await create_ae(t, { fr: t.cfg.cseId + '/' + p[1] });
        t.expect_rsc(r, 2001);
    });
    tc('CRE_002_' + p[0], async function (t) {
        if (p[1][0] === 'S') { t.require_pics('PICS_IN_CSE'); }
        var r = await create_ae(t, { fr: p[1] });
        t.expect_rsc(r, 2001);
    });
});

// 허용되지 않은 AE-ID → 4126(APP_RULE_VALIDATION_FAILED)
tc('CRE_004', async function (t) {
    var r = await create_ae(t, { fr: PX.NOT_ALLOWED_C_AE_IDS[0] });
    if (ok(r)) { t.fail('허용되지 않은 AE-ID 로 AE 가 만들어졌다: rsc ' + r.rsc); }
    t.expect_rsc(r, 4126);
});

// MN-CSE 가 AE 등록을 IN-CSE 로 announce(AEAnnc)하는지 — MN-CSE 전용
tc('CRE_005', async function (t) { mn_only(t); t.fail('MN-CSE 시험 본문은 옮기지 않았다'); });
tc('CRE_006', async function (t) {
    if (!t.pics('PICS_MN_CSE') && !t.pics('PICS_ASN_CSE')) { t.inconc('PICS_MN_CSE · PICS_ASN_CSE = false 라 돌지 않는다'); }
    t.fail('MN/ASN-CSE 시험 본문은 옮기지 않았다');
});
tc('CRE_007', async function (t) { mn_only(t); t.fail('MN-CSE 시험 본문은 옮기지 않았다'); });

// CSE1 이 등록하고 AEAnnc(link 'S')를 만든 뒤 link=INACTIVE 로(탈퇴 흉내) → lbl · link 를 다시 쓰는 갱신이 2004
tc('CRE_009', async function (t) {
    t.require_pics('PICS_IN_CSE');
    var cse = new_cse(t);
    var csr = await register_csr(t, cse);
    var a = await create_aea(t, csr, cse.name + '/S');
    if (!ok(a)) { t.inconc('앞준비: AEAnnc 생성이 ' + (a.rsc || a.status || a.error) + ' — ' + (a.text || '').slice(0, 120)); }
    var u = await update_aea(t, a.rec, { lnk: 'INACTIVE' });
    if (!ok(u)) { t.inconc('앞준비: AEAnnc 갱신(INACTIVE)이 ' + (u.rsc || u.status || u.error)); }
    var r = await update_aea(t, a.rec, { lbl: ['Credential-ID:None'], lnk: cse.csi + '/' + a.rec.aei });
    t.expect_rsc(r, 2004);
});

// Origin 'C' → CSE 가 정한 ri 가 'C' 로 시작
tc('CRE_011', async function (t) {
    var r = await create_ae(t, { fr: 'C' });
    t.expect_rsc(r, 2001);
    var ri = (body_of(r, 'm2m:ae') || {}).ri;
    t.expect(typeof ri === 'string' && ri[0] === 'C', 'ri 가 C 로 시작하지 않는다: ' + ri);
});

// 선택 속성을 담은 AE 생성 → 2001
[['AE_LBL', function () { return { lbl: ['labels'] }; }],
 ['AE_APN', function () { return { apn: 'AeAppName' }; }],
 ['AE_POA', function (t, rn) { return { poa: [t.recv.url(rn)] }; }]].forEach(function (p) {
    tc('CRE_012_' + p[0], async function (t) {
        var rn = t.uniq('atsae');
        var r = await create_ae(t, { rn: rn, attrs: p[1](t, rn) });
        t.expect_rsc(r, 2001);
    });
});

// 선택 속성을 담은 remoteCSE 생성 → 2001 · 그 속성이 응답에 있다(f_getTemplateFromPrimitiveContent)
var CSR_OPT = {
    LBL: function () { return { lbl: ['MyLabel'] }; },
    CST: function () { return { cst: 1 }; },
    POA: function (t, cse) { return { poa: [t.recv.url(cse.rn)] }; },
    NL: function () { return { nl: PX.NODE_ID }; }
};
function csr_with(attrs) {
    var p = add(CSR_MUST);
    Object.keys(attrs).forEach(function (k) { if (!(k in p)) { p[k] = M.ANY; } });
    return { 'm2m:csr': p };
}
['LBL', 'CST', 'POA', 'NL'].forEach(function (sfx) {
    tc('CRE_013_' + sfx, async function (t) {
        var cse = new_cse(t);
        var extra = CSR_OPT[sfx](t, cse);
        var r = await create_csr(t, cse, extra);
        t.expect_rsc(r, 2001);
        t.expect_body(r, csr_with(extra));
    });
});

// 허용되지 않은 App-ID → 4126
tc('CRE_016', async function (t) {
    var r = await create_ae(t, { attrs: { api: PX.NOT_ALLOWED_APP_ID } });
    if (ok(r)) { t.fail('허용되지 않은 App-ID 로 AE 가 만들어졌다: rsc ' + r.rsc); }
    t.expect_rsc(r, 4126);
});

// 필수 속성(api · rr)이 빠진 AE 생성 → 4000
[['API', 'api'], ['RR', 'rr']].forEach(function (p) {
    tc('CRE_017_' + p[0], async function (t) {
        var r = await create_ae(t, { omit: [p[1]] });
        if (ok(r)) { t.fail('AE 가 등록됐다: rsc ' + r.rsc); }
        t.expect_rsc(r, 4000);
    });
});

// remoteCSE 생성 — _018 은 2001, _019 는 2xxx 이면 된다
tc('CRE_018', async function (t) {
    var r = await create_csr(t, new_cse(t));
    t.expect_rsc(r, 2001);
});
tc('CRE_019', async function (t) {
    var r = await create_csr(t, new_cse(t));
    t.expect(ok(r), 'remoteCSE 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120));
});

// Origin 'S' → ri 가 'S' 로 시작
tc('CRE_020', async function (t) {
    t.require_pics('PICS_IN_CSE');
    var r = await create_ae(t, { fr: 'S' });
    t.expect_rsc(r, 2001);
    var ae = body_of(r, 'm2m:ae');
    t.expect(ae, 'AE 표현이 없다');
    t.expect(ae.ri !== undefined, 'ri 가 없다');
    t.expect(ri_clean(ae.ri)[0] === 'S', 'ri 가 S 로 시작하지 않는다: ' + ae.ri);
});

// AE 가 CSEBase 를 만들려 한다 → 4005
tc('CRE_021', async function (t) {
    var ae = await pre_ae(t);
    var r = await t.send({ op: 'create', to: t.addr(null), fr: t.origin_for(ae), ty: 5, pc: { 'm2m:cb': { rn: t.uniq('atscb'), srv: SRV.slice() } } });
    t.expect_rsc(r, 4005);
});

// Origin 'C' 로 등록 → 2001 · 그 AE 가 있다
tc('CRE_022', async function (t) {
    var r = await create_ae(t, { fr: 'C' });
    t.expect_rsc(r, 2001);
    t.expect(await present(t, r.rec), 'AE 가 만들어지지 않았다');
});

// 같은 rn · 같은 AE-ID 로 다시 등록 → 4105
tc('CRE_023', async function (t) {
    var ae = await pre_ae(t);
    var r = await create_ae(t, { fr: ae.origin, rn: ae.rn });
    t.expect_rsc(r, 4105);
});

// remoteCSE 생성 — 2xxx 면 통과, 실패는 inconc(ATS 그대로)
tc('CRE_025', async function (t) {
    var r = await create_csr(t, new_cse(t));
    if (!ok(r)) { t.inconc('remoteCSE 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120)); }
});

// cst=2(MN) 와 선택 속성을 담은 remoteCSE 생성 → 응답이 그 값을 담고, 그 csr 이 있다
var CSR_028 = {
    LBL: function () { return { lbl: ['VALUE_1'] }; },
    POA: function (t, cse) { return { poa: [t.recv.url(cse.rn)] }; },
    NL: function () { return { nl: PX.NODE_ID }; }
};
['LBL', 'POA', 'NL'].forEach(function (sfx) {
    tc('CRE_028_' + sfx, async function (t) {
        var cse = new_cse(t);
        var extra = add({ cst: 2 }, CSR_028[sfx](t, cse));
        var csr = await register_csr(t, cse, extra, { 'm2m:csr': add(CSR_MUST, extra) });
        t.expect(await present(t, csr), 'remoteCSE 가 만들어지지 않았다');
    });
});

// CSE1 이 AEAnnc(link = CSE1/S-AllowedAeId) 생성 → 2001 · link · lbl 이 보낸 값
tc('CRE_029', async function (t) {
    t.require_pics('PICS_IN_CSE');
    var cse = new_cse(t);
    var csr = await register_csr(t, cse);
    var lnk = cse.csi + '/' + PX.ALLOWED_S_AE_IDS[0];
    var r = await create_aea(t, csr, lnk);
    t.expect_rsc(r, 2001);
    t.expect_body(r, { 'm2m:aeA': AEA_MUST });
    var a = body_of(r, 'm2m:aeA');
    t.expect(a.lnk === lnk, 'lnk 가 맞지 않다: ' + a.lnk);
    t.expect(JSON.stringify(a.lbl) === JSON.stringify(['Credential-ID:None']), 'lbl 이 맞지 않다: ' + JSON.stringify(a.lbl));
});

// CSE1 이 AEAnnc(link = CSE1/S) 생성 → 2001. ATS 는 link 가 "PX_CSE_ID/S*" 에 맞으면 실패로 본다(원문 그대로)
tc('CRE_031', async function (t) {
    t.require_pics('PICS_IN_CSE');
    var cse = new_cse(t);
    var csr = await register_csr(t, cse);
    var r = await create_aea(t, csr, cse.csi + '/S');
    t.expect_rsc(r, 2001);
    t.expect_body(r, { 'm2m:aeA': AEA_MUST });
    var a = body_of(r, 'm2m:aeA');
    t.expect(!(typeof a.lnk === 'string' && a.lnk.indexOf(t.cfg.cseId + '/S') === 0), 'lnk 가 맞지 않다: ' + a.lnk);
    t.expect(JSON.stringify(a.lbl) === JSON.stringify(['Credential-ID:None']), 'lbl 이 맞지 않다: ' + JSON.stringify(a.lbl));
});

// 빈 Origin("") 으로 등록 → 2001
tc('CRE_032', async function (t) {
    var r = await create_ae(t, { fr: '' });
    t.expect_rsc(r, 2001);
});

// ── RET ───────────────────────────────────────────────────────────────
// AE 가 CSEBase 를 읽는다 → 2000 · mw_contentCSEBase_rc1(+ 시험별 속성)
async function retrieve_cb(t) {
    var ae = await pre_ae(t);
    return t.retrieve(null, { fr: t.origin_for(ae) });
}
tc('RET_001', async function (t) {
    var r = await retrieve_cb(t);
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:cb': CB_RC1 });
});
[['CST', 'cst'], ['NL', 'nl']].forEach(function (p) {
    tc('RET_002_' + p[0], async function (t) {
        var r = await retrieve_cb(t);
        t.expect_rsc(r, 2000);
        var want = {}; want[p[1]] = M.ANY;
        t.expect_body(r, { 'm2m:cb': add(CB_RC1, want) });
    });
});
tc('RET_005', async function (t) {
    var r = await retrieve_cb(t);
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:cb': add(CB_RC1, { cst: 1 }) });     // PX_IN_CSE — cst 1(IN_CSE)
});
// srt 가 PX_SRT 와 같고 poa 에 f_getPoA()(시험기가 IUT 에 닿는 주소)가 있다
tc('RET_008', async function (t) {
    var r = await retrieve_cb(t);
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:cb': CB_RC1 });
    var cb = body_of(r, 'm2m:cb');
    t.expect(JSON.stringify(cb.srt) === JSON.stringify(PX.SRT), 'srt 가 PX_SRT 와 다르다: ' + JSON.stringify(cb.srt) + ' (PX_SRT ' + JSON.stringify(PX.SRT) + ')');
    var poa = t.cfg.base.replace(/\/+$/, '');
    t.expect(Array.isArray(cb.poa) && cb.poa.indexOf(poa) >= 0, 'poa 에 ' + poa + ' 가 없다: ' + JSON.stringify(cb.poa));
});

// AE 가 자기를 읽는다 → mw_contentAeBase
tc('RET_003', async function (t) {
    var ae = await pre_ae(t);
    var r = await t.retrieve(ae);
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:ae': T.TYPES.ae.must });
});
// 선택 속성을 담아 만든 AE 를 읽는다 → 그 속성이 있다
[['LBL', 'lbl', function () { return { lbl: ['VALUE_1'] }; }],
 ['APN', 'apn', function () { return { apn: 'AeAppName' }; }],
 ['POA', 'poa', function (t, rn) { return { poa: [t.recv.url(rn)] }; }]].forEach(function (p) {
    tc('RET_004_' + p[0], async function (t) {
        var rn = t.uniq('atsae');
        var ae = await aux_ae(t, { rn: rn, attrs: p[2](t, rn) });
        var r = await t.retrieve(ae);
        t.expect_rsc(r, 2000);
        var want = {}; want[p[1]] = M.ANY;
        t.expect_body(r, { 'm2m:ae': add(T.TYPES.ae.must, want) });
    });
});

// CSE1 이 자기 remoteCSE 를 읽는다 → mw_contentRemoteCSEBase
['RET_006', 'RET_010'].forEach(function (id) {
    tc(id, async function (t) {
        var csr = await register_csr(t, new_cse(t));
        var r = await t.retrieve(csr);
        t.expect_rsc(r, 2000);
        t.expect_body(r, { 'm2m:csr': CSR_MUST });
    });
});
// 선택 속성을 담아 등록한 remoteCSE 를 읽는다 → 그 속성이 있다
var CSR_RET = {
    LBL: function () { return { lbl: ['VALUE_1'] }; },
    CST: function () { return { cst: 1 }; },
    POA: function (t, cse) { return { poa: [t.recv.url(cse.rn)] }; },
    NL: function () { return { nl: PX.NODE_ID }; }
};
['LBL', 'CST', 'POA', 'NL'].forEach(function (sfx) {
    tc('RET_007_' + sfx, async function (t) {
        var cse = new_cse(t);
        var extra = CSR_RET[sfx](t, cse);
        var csr = await register_csr(t, cse, extra);
        var r = await t.retrieve(csr);
        t.expect_rsc(r, 2000);
        t.expect_body(r, csr_with(extra));
    });
});

// ── UPD ───────────────────────────────────────────────────────────────
// CSEBase 갱신(f_getOriginator(-1) = PX_SUPER_AE_ID) → 4005
tc('UPD_001', async function (t) {
    await pre_ae(t);
    var r = await t.send({ op: 'update', to: t.addr(null), fr: t.cfg.su, pc: { 'm2m:cb': { lbl: ['VALUE_1'] } } });
    t.expect_rsc(r, 4005);
});
// CSE1 이 자기 remoteCSE 의 속성을 갱신 → 2004 · 그 속성이 있다
var CSR_UPD = {
    LBL: function () { return { lbl: ['MyLabel'] }; },
    POA: function (t, cse) { return { poa: [t.recv.url(cse.rn)] }; },
    NL: function () { return { nl: PX.NODE_ID }; }
};
['LBL', 'POA', 'NL'].forEach(function (sfx) {
    tc('UPD_002_' + sfx, async function (t) {
        var cse = new_cse(t);
        var csr = await register_csr(t, cse);
        var attrs = CSR_UPD[sfx](t, cse);
        var r = await t.update(csr, attrs);
        t.expect_rsc(r, 2004);
        t.expect_body(r, csr_with(attrs));
    });
});

// ── DEL ───────────────────────────────────────────────────────────────
// CSEBase 삭제(PX_SUPER_AE_ID) → 4005
tc('DEL_001', async function (t) {
    await pre_ae(t);
    var r = await t.send({ op: 'delete', to: t.addr(null), fr: t.cfg.su });
    t.expect_rsc(r, 4005);
});
// CSE1 이 자기 remoteCSE 를 지운다 → 2002 · 다시 읽으면 4004
tc('DEL_002', async function (t) {
    var csr = await register_csr(t, new_cse(t));
    var r = await t.del(csr);
    t.expect_rsc(r, 2002);
    t.expect(!(await present(t, csr)), 'remoteCSE 가 지워지지 않았다');
});
// AE 탈퇴 → 2002
tc('DEL_003', async function (t) {
    var ae = await pre_ae(t);
    var r = await t.del(ae);
    t.expect_rsc(r, 2002);
});
// Origin 'S' 로 등록한 AE 탈퇴 → 2002
tc('DEL_005', async function (t) {
    t.require_pics('PICS_IN_CSE');
    var ae = await aux_ae(t, { fr: 'S' });
    var r = await t.del(ae);
    t.expect_rsc(r, 2002);
});
// AE 탈퇴를 IN-CSE 의 AEAnnc 로 알리는지(link=INACTIVE) — MN-CSE 전용
tc('DEL_006', async function (t) { mn_only(t); t.fail('MN-CSE 시험 본문은 옮기지 않았다'); });
tc('DEL_007', async function (t) { mn_only(t); t.fail('MN-CSE 시험 본문은 옮기지 않았다'); });

module.exports = cases;
