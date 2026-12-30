'use strict';
/*
 * Release 3 의 CE_DMR 시험(ATS f_CSE_DMR_{CRE,RET,UPD,DEL}_*) — IN 프로파일에는 없다. 같은 ATS 함수를 IN 프로파일과 다른 인자로
 * 부르는 것(CRE 001 · 012 · 018, UPD 015 · 019, DEL 011)은 cases/_dmr.js 의 절차를 같이 쓴다.
 *
 * CRE_001_SUB_GRP   CSEBase 아래 그룹(AE 도 하나 등록) 아래 rn 없는 구독 → 2001 · rn · 읽힌다. LCP_CB 는 CSEBase 아래 locationPolicy
 * CRE_012           선택 속성(et · or · 구독의 enc exc gpi nfu bn rl psn pn nsp ln nct nec) → 2001 · 그 속성이 있다 · 읽힌다
 * CRE_018           rcn 4 ~ 8 은 생성에 쓸 수 없다 → 4000
 * RET_002           없는 이름 → 4004 · 009 빈 컨테이너의 /la · 011 /ol → 4004
 * RET_004 ~ 008     AE 아래 리소스의 속성만 조회. 004 는 주소 끝의 #pi, 005 는 Content 의 {pi}, 006 은 {pi, ct} → 2000 · 그 속성만.
 *                   007 {lbl} · 008 {lbl, at} 은 없는 속성 → 4004
 * RET_015 ~ 019     같은 다섯을 CSEBase 아래(모두에게 열린 ACP 를 단) 리소스에 AE 가
 * RET_022 ~ 025     자식 하나를 둔 리소스를 rcn 4(속성 + 자식) · 5(속성 + 자식 주소) · 6(자식 주소만) · 8(자식만)로 → 2000
 * UPD_015           선택 속성 갱신 → 2004 · 응답과 다시 읽은 값이 보낸 것
 * UPD_019           rcn 4 ~ 8 은 갱신에 쓸 수 없다 → 4000
 * DEL_003           없는 이름 → 4004 · 008 · 010 빈 컨테이너의 /la · /ol 삭제 → 4004
 * DEL_004           부모를 지운 뒤 자식을 지우면 4004
 * DEL_011_RCN_7     삭제에 쓸 수 없는 rcn → 4000
 * DEL_014 ~ 017     자식 하나를 둔 리소스를 rcn 4 · 5 · 6 · 8 로 삭제 → 2002 · 본문은 RET_022 ~ 025 와 같다
 *
 * 속성만 조회(partial retrieve)의 HTTP 모양은 TS-0009 V3.5.0 6.2.2.2 다 — Content 의 속성 목록은 ?atrl=pi+ct, 주소 끝의 #pi 는
 * 떼어 ?atrl=pi 로 보낸다. 그래서 004 와 005(015 와 016)는 HTTP 로는 같은 요청이다.
 * 자식 주소 목록의 모양은 TS-0004 V3.11.2 7.5.2 의 보기를 따른다 — rcn 5 는 리소스 안의 ch(nm · typ · val), 6 은 m2m:rrl(목록이나 그 안의 rrf).
 *
 * 옮기지 않은 것(decisions.js): 원격 CSE 로의 announcement(CRE_022 · 023 · RET_026 · UPD_004_ACP_PV_AT_LBL · 017 · 018),
 * 자식이 schedule 인 구독 줄(RET_022 ~ 025 · DEL_004 · 014 ~ 017 의 _SUB).
 */
var M = require('../../lib/match');
var T = require('../../lib/templates');
var D = require('../_dmr');

var cases = [];
function add(id, run) { cases.push({ id: 'TC_CSE_DMR_' + id, run: run }); }

function root_of(type) { return T.TYPES[type].root; }

// ── 생성 ─────────────────────────────────────────────────────────────

// 001 — 만든 뒤 응답에 rn 이 있고 읽힌다
async function create_without_name(t, parent, type, attrs) {
    var r = await t.create(parent, type, { rn: null, attrs: attrs });
    t.expect_rsc(r, 2001);
    var res = r.pc && r.pc[root_of(type)];
    t.expect(res && res.rn !== undefined && res.rn !== null, '응답에 rn 이 없다');
    await D.expect_present(t, r.rec);
}
add('CRE_001_SUB_GRP', async function (t) {
    await t.register_ae();
    var grp = await D.make(t, null, 'grp');
    await create_without_name(t, grp, 'sub', await D.sub_attrs(t, 'sub'));
});
add('CRE_001_LCP_CB', async function (t) {
    var acp = await t.acp_aux();
    await create_without_name(t, null, 'lcp', { acpi: [acp.ri] });
});

// 012 — [타입, 속성, 값](OneM2M_Testcases_CSE_Release_3.ttcn 의 TC 인자)
var ET = '20301231T012345';
var CRE012 = {
    CNT_ET: ['cnt', 'et', ET], CIN_ET: ['cin', 'et', ET], ACP_ET: ['acp', 'et', ET], SUB_ET: ['sub', 'et', ET],
    CIN_OR: ['cin', 'or', 'MyOntologyRef'],
    SUB_ENC: ['sub', 'enc', { net: [1] }],
    SUB_EXC: ['sub', 'exc', 1],
    SUB_GPI: ['sub', 'gpi', 'MyGroupID'],
    SUB_NFU: ['sub', 'nfu', 'MyForwardingURI'],
    SUB_BN: ['sub', 'bn', { num: 0, dur: 'PT1S' }],
    SUB_RL: ['sub', 'rl', { mnn: 0, tww: 'PT2S' }],
    SUB_PSN: ['sub', 'psn', 1],
    SUB_PN: ['sub', 'pn', 1],
    SUB_NSP: ['sub', 'nsp', 1],
    SUB_LN: ['sub', 'ln', true],
    SUB_NCT: ['sub', 'nct', 1],
    SUB_NEC: ['sub', 'nec', 100]
};
Object.keys(CRE012).forEach(function (sfx) {
    var c = CRE012[sfx];
    add('CRE_012_' + sfx, function (t) { return D.create_with(t, c[0], c[1], c[2]); });
});

// 018 — 생성에 쓸 수 없는 rcn
[4, 5, 6, 7, 8].forEach(function (rcn) {
    add('CRE_018_RCN_' + rcn, async function (t) {
        var ae = await t.register_ae();
        var r = await t.create(ae, 'cnt', { rcn: rcn });
        t.expect_rsc(r, 4000);
    });
});

// ── 없는 대상 ────────────────────────────────────────────────────────

add('RET_002', async function (t) {
    var ae = await t.register_ae();
    var r = await t.retrieve(ae, { to: t.addr(ae) + '/nonExistingName' });
    t.expect_rsc(r, 4004);
});
add('DEL_003', async function (t) {
    var ae = await t.register_ae();
    var r = await t.send({ op: 'delete', to: t.addr(ae) + '/NotExistingResource', fr: ae.origin });
    t.expect_rsc(r, 4004);
});

// 빈 컨테이너의 <latest> · <oldest>
[['RET_009', 'retrieve', 'la'], ['RET_011', 'retrieve', 'ol'], ['DEL_008', 'delete', 'la'], ['DEL_010', 'delete', 'ol']].forEach(function (x) {
    add(x[0], async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.send({ op: x[1], to: t.addr(cnt) + '/' + x[2], fr: t.origin_for(cnt) });
        t.expect_rsc(r, 4004);
    });
});

// ── 속성만 조회 ──────────────────────────────────────────────────────

// mw_content*_allOmit 에 적힌 속성만 '?' — 그 속성이 있고 다른 것은 없다
function expect_only(t, r, type, attrs) {
    var p = {}; p[root_of(type)] = {};
    attrs.forEach(function (a) { p[root_of(type)][a] = M.ANY; });
    t.expect_body(r, p);
    var extra = Object.keys(r.pc[root_of(type)]).filter(function (k) { return attrs.indexOf(k) < 0; });
    t.expect(!extra.length, '요청하지 않은 속성이 있다: ' + extra.join(', '));
}

/*
 * 번호 → [요청할 속성, 기대 rsc]. where 가 'ae' 면 AE 아래에 만들고 만든 요청자로, 'cb' 면 CSEBase 아래에 두고 AE 의 요청자로 읽는다.
 */
function partial(id, where, type, attrs, rsc) {
    add(id, async function (t) {
        var rec, fr;
        if (where === 'ae') {
            var parent = await t.register_ae();
            rec = await D.make(t, parent, type, { attrs: await D.sub_attrs(t, type) });
            fr = t.origin_for(rec);
        } else {
            var s = await D.cse_child(t, type, 63);
            rec = s.rec;
            fr = s.ae.origin;
        }
        var r = await t.retrieve(rec, { fr: fr, query: { atrl: attrs } });
        t.expect_rsc(r, rsc);
        if (rsc === 2000) { expect_only(t, r, type, attrs); }
    });
}
var UNDER_AE = ['cnt', 'grp', 'acp', 'sub'];
var UNDER_CB = ['acp', 'ae', 'cnt', 'grp', 'csr', 'sub'];
[
    ['RET_004', 'ae', UNDER_AE, '', ['pi'], 2000],
    ['RET_005', 'ae', UNDER_AE, '', ['pi'], 2000],
    ['RET_006', 'ae', UNDER_AE, '', ['pi', 'ct'], 2000],
    ['RET_007', 'ae', UNDER_AE, '_LBL', ['lbl'], 4004],
    ['RET_008', 'ae', UNDER_AE, '_LBL_AT', ['lbl', 'at'], 4004],
    ['RET_015', 'cb', UNDER_CB, '', ['pi'], 2000],
    ['RET_016', 'cb', UNDER_CB, '', ['pi'], 2000],
    ['RET_017', 'cb', UNDER_CB.concat('lcp'), '', ['pi', 'ct'], 2000],
    ['RET_018', 'cb', UNDER_CB, '_LBL', ['lbl'], 4004],
    ['RET_019', 'cb', UNDER_CB, '_LBL_AT', ['lbl', 'at'], 4004]
].forEach(function (x) {
    x[2].forEach(function (type) { partial(x[0] + '_' + type.toUpperCase() + x[3], x[1], type, x[4], x[5]); });
});

// ── 자식을 둔 리소스의 rcn 4 · 5 · 6 · 8 ─────────────────────────────

function child_keys(res) { return Object.keys(res).filter(function (k) { return k === 'ch' || k.indexOf('m2m:') === 0; }); }

// m2m:childResourceRef — 이름 · 타입 · 주소(TS-0004 표 6.3.5.29-1)
function ref_of(t, child) {
    return { nm: child.rn, typ: child.ty, val: M.label(function (v) { return t.same_address(child, v); }, '자식의 주소') };
}

function expect_children(t, r, rcn, rec, child) {
    var root = root_of(rec.type), kid = root_of(child.type);
    var p = {};
    if (rcn === 6) {
        // 참조 목록만 — 리소스 본문은 없다
        var list = r.pc && r.pc['m2m:rrl'];
        if (list && !Array.isArray(list)) { list = list.rrf; }
        t.expect(Array.isArray(list), 'm2m:rrl 이 없다: ' + (r.text || '').slice(0, 160));
        var probs = M.check(list, [ref_of(t, child)], 'm2m:rrl');
        t.expect(!probs.length, probs.join(' / '));
        return;
    }
    if (rcn === 8) {
        // 리소스의 속성은 없고 자식만
        p[root] = {};
        p[root][kid] = [T.TYPES[child.type].must];
        t.expect_body(r, p);
        var attrs = Object.keys(r.pc[root]).filter(function (k) { return k !== kid; });
        t.expect(!attrs.length, 'rcn 8 인데 리소스의 속성이 있다: ' + attrs.join(', '));
        return;
    }
    p[root] = Object.assign({}, T.TYPES[rec.type].must);
    if (rcn === 4) { p[root][kid] = [T.TYPES[child.type].must]; }
    else { p[root].ch = [ref_of(t, child)]; }
    t.expect_body(r, p);
    var kids = child_keys(r.pc[root]);
    t.expect(kids.length === 1, '자식 자리가 하나가 아니다: ' + kids.join(', '));
}

// [부모 타입, 자식 타입] — 구독의 자식은 schedule 이라 decisions.js 의 skip
var PAIRS = { CNT: ['cnt', 'cnt'], GRP: ['grp', 'sub'], ACP: ['acp', 'sub'] };

async function with_child(t, pair) {
    var ae = await t.register_ae();
    var attrs = await D.sub_attrs(t, pair[1]);
    var rec = await D.make(t, ae, pair[0]);
    return { rec: rec, child: await t.aux(rec, pair[1], { attrs: attrs }) };
}

[['RET_022', 'DEL_014', 4], ['RET_023', 'DEL_015', 5], ['RET_024', 'DEL_016', 6], ['RET_025', 'DEL_017', 8]].forEach(function (x) {
    var rcn = x[2];
    Object.keys(PAIRS).forEach(function (sfx) {
        add(x[0] + '_' + sfx, async function (t) {
            var s = await with_child(t, PAIRS[sfx]);
            var r = await t.retrieve(s.rec, { rcn: rcn });
            t.expect_rsc(r, 2000);
            expect_children(t, r, rcn, s.rec, s.child);
        });
        add(x[1] + '_' + sfx, async function (t) {
            var s = await with_child(t, PAIRS[sfx]);
            var r = await t.del(s.rec, { rcn: rcn });
            t.expect_rsc(r, 2002);
            expect_children(t, r, rcn, s.rec, s.child);
        });
    });
});

// 004 — 부모를 지우면 자식도 없다
Object.keys(PAIRS).forEach(function (sfx) {
    add('DEL_004_' + sfx, async function (t) {
        var s = await with_child(t, PAIRS[sfx]);
        var fr = t.origin_for(s.child);
        var d = await t.del(s.rec);
        if (d.rsc !== 2002) { t.inconc('앞준비: 부모 삭제가 ' + (d.rsc || d.status || d.error)); }
        var r = await t.send({ op: 'delete', to: t.addr(s.child), fr: fr });
        t.expect_rsc(r, 4004);
    });
});

add('DEL_011_RCN_7', async function (t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var r = await t.del(cnt, { rcn: 7 });
    t.expect_rsc(r, 4000);
});

// ── 갱신 ─────────────────────────────────────────────────────────────

var UPD015 = {
    CNT_OR: ['cnt', { or: 'MyOntologyRef' }],
    CNT_LI: ['cnt', { li: 'MyLocationID' }],
    SUB_ENC: ['sub', { enc: { net: [3] } }],
    SUB_EXC: ['sub', { exc: 10 }],
    SUB_GPI: ['sub', { gpi: 'MyGroupID' }],
    SUB_NFU: ['sub', { nfu: 'MyNotificationForwardingURI' }],
    SUB_BN: ['sub', { bn: { num: 1, dur: 'PT1S' } }],
    SUB_RL: ['sub', { rl: { mnn: 2, tww: 'PT1S' } }],
    SUB_PN: ['sub', { pn: 2 }],
    SUB_NSP: ['sub', { nsp: 10 }],
    SUB_LN: ['sub', { ln: true }],
    SUB_NEC: ['sub', { nec: 300 }]
};
Object.keys(UPD015).forEach(function (sfx) {
    var c = UPD015[sfx];
    add('UPD_015_' + sfx, function (t) {
        return D.f015(t, c[0], function () { return JSON.parse(JSON.stringify(c[1])); });
    });
});

[4, 5, 6, 7, 8].forEach(function (rcn) {
    add('UPD_019_RCN_' + rcn, async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.update(cnt, { lbl: ['VALUE_1'] }, { rcn: rcn });
        t.expect_rsc(r, 4000);
    });
});

module.exports = cases;
