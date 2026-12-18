'use strict';
/*
 * 그룹 관리(CE_GMG) — ATS f_CSE_GMG_*.
 *
 * 생성 CRE_001~007 · 조회 RET_001 · 갱신 UPD_001~009: mnm · 중복 mid · 멤버 타입(mt · csy · mtv) 검사.
 *   CRE_002 · UPD_001 · UPD_009 는 원격 CSE(ATS CseSimu)가 필요하다 — 이 CSE 에 csr 을 등록하고(poa = 수신기),
 *   원격 멤버 요청은 t.recv.handle 이 답한다. Mobius 는 멤버 주소의 CSE-ID 자리를 csr 의 rn 으로 찾으므로
 *   csr 의 rn 을 CSE-ID 에서 '/' 를 뗀 값으로 둔다(ATS 기본값은 rn 과 csi 가 다르다).
 * 기본 연산 001~006 × CRE/UPD/RET/DEL: <group>/fopt 로 보낸 연산.
 *   001 macp 가 허용 → 2000 + 멤버마다 그 연산의 rsc · 002 macp 가 그 연산만 막음 → 4103
 *   003 macp 없이 그룹 acpi 가 허용 → 2000 · 004 그룹 acpi 가 막음 → 4103
 *   005 멤버가 AE 둘 · 006 멤버가 AE 둘이고 /fopt/<컨테이너 이름> — 멤버 응답의 내용(pc)을 본다
 * 집계 응답은 m2m:agr 의 m2m:rsp 목록이고, 원소마다 mw_responsePrimitive(rsc · rqi · rvi)를 본다.
 * UPD_010 은 옮기지 않았다 — ATS 함수가 미완성이다(대상이 CSEBase 가 된다, 보고서 참조).
 */
var M = require('../lib/match');
var T = require('../lib/templates');

var CNT = 3, AE = 2;

function grp_of(t, r) {
    var g = r.pc && r.pc['m2m:grp'];
    if (!g) { t.fail('본문에 m2m:grp 가 없다: ' + (r.text || '').slice(0, 160)); }
    return g;
}

// mtv 가 있고 false 가 아니다(ATS: ispresent · == false 면 fail)
function expect_mtv(t, g, want, what) {
    t.expect(g.mtv !== undefined && g.mtv !== null, (what || '') + 'memberTypeValidated 가 없다');
    if (want === undefined) { t.expect(g.mtv !== false, (what || '') + 'memberTypeValidated 가 false 다'); }
    else { t.expect(g.mtv === want, (what || '') + 'memberTypeValidated 가 ' + JSON.stringify(g.mtv) + ' (기대 ' + want + ')'); }
}

// 집계 응답 — m2m:agr 의 m2m:rsp 목록
function agr_list(t, r) {
    var agr = r.pc && r.pc['m2m:agr'];
    var list = agr && agr['m2m:rsp'];
    if (!Array.isArray(list)) { t.fail('aggregatedResponse 가 없다: ' + (r.text || '').slice(0, 160)); }
    return list;
}

// 멤버 응답마다 mw_responsePrimitive(code)
function expect_each_rsc(t, list, code) {
    list.forEach(function (x, i) {
        var probs = M.check(x, { rsc: code, rqi: M.ANY, rvi: M.ANY }, 'm2m:rsp[' + i + ']');
        t.expect(!probs.length, '멤버 응답이 ' + code + ' 가 아니다: ' + probs.join(' / '));
    });
}

// 멤버 응답 n 개, 각 pc 가 pattern(ABSENT 면 pc 없음)
function expect_each_pc(t, list, n, pattern) {
    t.expect(list.length === n, 'aggregatedResponse 길이 ' + list.length + ' (기대 ' + n + ')');
    list.forEach(function (x, i) {
        var probs = M.check(x.pc, pattern, 'm2m:rsp[' + i + '].pc');
        t.expect(!probs.length, '멤버 응답 내용: ' + probs.join(' / '));
    });
}

function rc1(type) { return Object.assign({}, T.TYPES[type].must, { ch: M.ABSENT }); }
function with_lbl(type) { return Object.assign({}, T.TYPES[type].must, { lbl: M.ANY }); }
function wrap(root, body) { var o = {}; o[root] = body; return o; }

/*
 * 원격 CSE(ATS f_cse_registerRemoteCse) — csr 을 이 CSE 에 등록한다. poa 를 주면 rr=true(m_createRemoteCSE_poa).
 * 돌려주는 csi 는 '/' 로 시작한다. 원격 CSE 안의 리소스는 만들지 않는다(f_generateAndSetLocalResource — ri 만 정한다).
 */
async function remote_cse(t, poa) {
    var name = t.uniq('atscse');
    var csi = '/' + name;
    var body = { rn: name, cb: csi + '/' + name, csi: csi, rr: !!poa, srv: ['1', '2', '2a', '3'] };
    if (poa) { body.poa = [t.recv.url(name)]; }
    var r = await t.send({ op: 'create', to: t.addr(null), fr: csi, ty: 16, pc: { 'm2m:csr': body } });
    if (r.rsc !== 2001) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    var res = r.pc && r.pc['m2m:csr'];
    t.created.push({ type: 'csr', ty: 16, rn: name, ri: res && res.ri, parent: null, origin: csi });
    return { name: name, csi: csi };
}

// ATS f_cse_memberTypeValidationHandler(멤버, 4103) — 원격 CSE 가 멤버 조회에 4103 으로 답한다. 받은 GET 을 센다
function deny_member_retrieve(t, cse) {
    var got = [];
    t.recv.handle(cse.name, function (rec) {
        if (rec.method === 'GET') { got.push(rec.path); }
        return { rsc: 4103 };
    });
    return got;
}

// 원격 CSE 대역의 판정(f_aeSimu_checkComponentDoneAndGetVerdict) — 멤버 조회가 오지 않았으면 inconc
function expect_member_retrieved(t, got, member_ri) {
    if (!got.length) { t.inconc('원격 CSE 가 멤버 조회를 받지 못했다'); }
    if (!got.some(function (p) { return p.indexOf(member_ri) >= 0; })) { t.inconc('원격 CSE 가 다른 리소스 조회를 받았다: ' + got.join(', ')); }
}

var cases = [];

// ── 생성 ─────────────────────────────────────────────────────────────

cases.push({
    id: 'TC_CSE_GMG_CRE_001',
    // mnm 1 에 멤버 둘 → 6010, 만들어지지 않는다
    run: async function (t) {
        var ae = await t.register_ae();
        var c1 = await t.aux(ae, 'cnt');
        var c2 = await t.aux(ae, 'cnt');
        var rn = t.uniq('atsgrp');
        var r = await t.create(ae, 'grp', { rn: rn, attrs: { mnm: 1, mid: [t.addr(c1), t.addr(c2)], mt: CNT } });
        t.expect_rsc(r, 6010);
        t.expect(await t.not_present(ae, rn), '그룹이 만들어졌다');
    }
});

cases.push({
    id: 'TC_CSE_GMG_CRE_002',
    // 원격 멤버의 조회가 4103(권한 없음)이면 그룹 생성은 5105
    run: async function (t) {
        t.require_pics('PICS_ACP_SUPPORT');
        var cse = await remote_cse(t, true);
        var ae = await t.register_ae();
        var member_ri = t.uniq('atscnt');
        var member = cse.csi + '/' + member_ri;   // SP 상대 비구조 주소
        var got = deny_member_retrieve(t, cse);
        var rn = t.uniq('atsgrp');
        var r = await t.create(ae, 'grp', { rn: rn, attrs: { mnm: 1, mid: [member], mt: CNT } });
        t.expect_rsc(r, 5105);
        expect_member_retrieved(t, got, member_ri);
        t.expect(await t.not_present(ae, rn), '그룹이 만들어졌다');
    }
});

cases.push({
    id: 'TC_CSE_GMG_CRE_003',
    // 같은 멤버 둘 → 2001, mid 에는 하나만
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.create(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(cnt), t.addr(cnt)], mt: CNT } });
        t.expect_rsc(r, 2001);
        var g = grp_of(t, r);
        t.expect(Array.isArray(g.mid) && g.mid.length === 1, 'mid 의 길이가 1 이 아니다: ' + JSON.stringify(g.mid));
        t.expect(t.same_address(cnt, g.mid[0]), 'mid[0] 이 컨테이너 주소가 아니다: ' + g.mid[0]);
    }
});

cases.push({
    id: 'TC_CSE_GMG_CRE_004',
    // mt=컨테이너, 멤버가 컨테이너 → 2001, mtv 가 true
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.create(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(cnt)], mt: CNT } });
        t.expect_rsc(r, 2001);
        expect_mtv(t, grp_of(t, r));
    }
});

cases.push({
    id: 'TC_CSE_GMG_CRE_005',
    // mt=AE, 멤버가 컨테이너, csy=SET_MIXED → 2001, mtv true · mt 0(mixed)
    run: async function (t) {
        var ae = await t.register_ae();
        var cnt = await t.aux(ae, 'cnt');
        var r = await t.create(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(cnt)], mt: AE, csy: 3 } });
        t.expect_rsc(r, 2001);
        var g = grp_of(t, r);
        expect_mtv(t, g);
        t.expect(g.mt === 0, 'memberType 이 ' + JSON.stringify(g.mt) + ' (기대 0 mixed)');
    }
});

// CRE_006 · 007: 멤버가 하위 그룹(/fopt 없음 → 그룹 자신)과 컨테이너, mt=컨테이너
async function subgroup_and_cnt(t) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var sub = await t.aux(ae, 'grp');     // m_createGroupBase — mnm 1, mid 는 부모 AE
    return { ae: ae, cnt: cnt, sub: sub };
}

cases.push({
    id: 'TC_CSE_GMG_CRE_006',
    // csy=ABANDON_MEMBER → 2001, mtv true, 그룹 멤버가 빠져 mid[0] 이 컨테이너
    run: async function (t) {
        var s = await subgroup_and_cnt(t);
        var r = await t.create(s.ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(s.sub), t.addr(s.cnt)], mt: CNT, csy: 1 } });
        t.expect_rsc(r, 2001);
        var g = grp_of(t, r);
        expect_mtv(t, g);
        t.expect(Array.isArray(g.mid), 'memberIDs 가 없다');
        t.expect(t.same_address(s.cnt, g.mid[0]), 'mid[0] 이 컨테이너 주소가 아니다: ' + JSON.stringify(g.mid));
    }
});

cases.push({
    id: 'TC_CSE_GMG_CRE_007',
    // csy=ABANDON_GROUP → 4110
    run: async function (t) {
        var s = await subgroup_and_cnt(t);
        var r = await t.create(s.ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(s.sub), t.addr(s.cnt)], mt: CNT, csy: 2 } });
        t.expect_rsc(r, 4110);
    }
});

// ── 조회 ─────────────────────────────────────────────────────────────

cases.push({
    id: 'TC_CSE_GMG_RET_001',
    // CSEBase 아래 그룹(macp = 모두 허용 ACP)의 /fopt/la → 2000, 멤버 응답 둘이 각각 cin
    run: async function (t) {
        t.require_pics('PICS_ACP_SUPPORT');
        var ae = await t.register_ae();
        var acp = await t.aux(null, 'acp', { fr: t.cfg.su });          // m_createAcpBase, 부모 CSEBase
        var c1 = await t.aux(ae, 'cnt', { attrs: { acpi: [t.addr(acp)] } });
        var c2 = await t.aux(ae, 'cnt', { attrs: { acpi: [t.addr(acp)] } });
        await t.aux(c1, 'cin');
        await t.aux(c2, 'cin');
        var g = await t.aux(null, 'grp', { fr: t.cfg.su, attrs: { mnm: 2, mid: [t.addr(c1), t.addr(c2)], mt: CNT, macp: [t.addr(acp)] } });
        var r = await t.retrieve(g, { to: t.addr(g) + '/fopt/la', fr: t.origin_for(ae) });
        t.expect_rsc(r, 2000);
        expect_each_pc(t, agr_list(t, r), 2, { 'm2m:cin': T.TYPES.cin.must });
    }
});

// ── 갱신 ─────────────────────────────────────────────────────────────

cases.push({
    id: 'TC_CSE_GMG_UPD_001',
    // 갱신한 mid 의 원격 멤버 조회가 4103 이면 5105
    run: async function (t) {
        t.require_pics('PICS_ACP_SUPPORT');
        var cse = await remote_cse(t, true);
        var ae = await t.register_ae();
        var member_ri = t.uniq('atscnt');
        var c1 = await t.aux(ae, 'cnt');
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(c1)], mt: CNT } });
        var got = deny_member_retrieve(t, cse);
        var r = await t.update(g, { mid: [cse.csi + '/' + member_ri] });
        t.expect_rsc(r, 5105);
        expect_member_retrieved(t, got, member_ri);
    }
});

// 갱신 뒤 다시 읽은 그룹(f_cse_retrieveResource)
async function reread(t, g) {
    var r = await t.retrieve(g);
    if (r.rsc !== 2000) { t.inconc('그룹 다시 읽기가 ' + (r.rsc || r.status || r.error)); }
    return grp_of(t, r);
}

cases.push({
    id: 'TC_CSE_GMG_UPD_002',
    // mid 를 [c2, c2] 로 → 2004, mid 는 [c2]
    run: async function (t) {
        var ae = await t.register_ae();
        var c1 = await t.aux(ae, 'cnt');
        var c2 = await t.aux(ae, 'cnt');
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(c1), t.addr(c2)] } });
        var r = await t.update(g, { mid: [t.addr(c2), t.addr(c2)] });
        t.expect_rsc(r, 2004);
        var got = grp_of(t, r);
        t.expect(Array.isArray(got.mid), 'memberIDs 가 없다');
        t.expect(got.mid.length === 1, 'mid 의 길이가 1 이 아니다: ' + JSON.stringify(got.mid));
        t.expect(t.same_address(c2, got.mid[0]), 'mid[0] 이 c2 가 아니다: ' + got.mid[0]);
        var now = await reread(t, g);
        t.expect(t.same_address(c2, now.mid[0]), '다시 읽은 mid[0] 이 c2 가 아니다: ' + JSON.stringify(now.mid));
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_003',
    // mt=컨테이너 그룹의 mid 를 다른 컨테이너로 → 2004, mtv true
    run: async function (t) {
        var ae = await t.register_ae();
        var c1 = await t.aux(ae, 'cnt');
        var c2 = await t.aux(ae, 'cnt');
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(c1)], mt: CNT } });
        var r = await t.update(g, { mid: [t.addr(c2)] });
        t.expect_rsc(r, 2004);
        expect_mtv(t, grp_of(t, r));
        expect_mtv(t, await reread(t, g), undefined, '다시 읽은 ');
    }
});

// UPD_004~006: 컨테이너 · 하위 그룹(/fopt 없음) · mt=컨테이너 그룹(csy 를 정해) — mid 에 하위 그룹을 더한다
async function upd_setup(t, csy) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var sub = await t.aux(ae, 'grp');
    var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(cnt)], mt: CNT, csy: csy } });
    return { ae: ae, cnt: cnt, sub: sub, g: g };
}

cases.push({
    id: 'TC_CSE_GMG_UPD_004',
    // csy=SET_MIXED → 2004, mtv true · mt 0
    run: async function (t) {
        var s = await upd_setup(t, 3);
        var r = await t.update(s.g, { mid: [t.addr(s.cnt), t.addr(s.sub)] });
        t.expect_rsc(r, 2004);
        var g = grp_of(t, r);
        expect_mtv(t, g, true);
        t.expect(g.mt === 0, 'memberType 이 ' + JSON.stringify(g.mt) + ' (기대 0 mixed)');
        var now = await reread(t, s.g);
        expect_mtv(t, now, undefined, '다시 읽은 ');
        t.expect(now.mt === 0, '다시 읽은 memberType 이 ' + JSON.stringify(now.mt) + ' (기대 0)');
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_005',
    // csy=ABANDON_MEMBER → 2004, mtv true, mid 는 [컨테이너]
    run: async function (t) {
        var s = await upd_setup(t, 1);
        var r = await t.update(s.g, { mid: [t.addr(s.sub), t.addr(s.cnt)] });
        t.expect_rsc(r, 2004);
        var g = grp_of(t, r);
        expect_mtv(t, g, true);
        t.expect(Array.isArray(g.mid), 'memberIDs 가 없다');
        t.expect(g.mid.length === 1, 'mid 의 길이가 1 이 아니다: ' + JSON.stringify(g.mid));
        t.expect(t.same_address(s.cnt, g.mid[0]), 'mid[0] 이 컨테이너가 아니다: ' + g.mid[0]);
        var now = await reread(t, s.g);
        expect_mtv(t, now, undefined, '다시 읽은 ');
        t.expect(t.same_address(s.cnt, now.mid[0]), '다시 읽은 mid[0] 이 컨테이너가 아니다: ' + JSON.stringify(now.mid));
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_006',
    // csy=ABANDON_GROUP → 4110
    run: async function (t) {
        var s = await upd_setup(t, 2);
        var r = await t.update(s.g, { mid: [t.addr(s.sub), t.addr(s.cnt)] });
        t.expect_rsc(r, 4110);
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_007',
    // mnm 2 그룹의 mid 를 셋으로 → 6010, mid 는 그대로
    run: async function (t) {
        var ae = await t.register_ae();
        var c1 = await t.aux(ae, 'cnt');
        var c2 = await t.aux(ae, 'cnt');
        var c3 = await t.aux(ae, 'cnt');
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(c1), t.addr(c2)], mt: CNT } });
        var mid = [t.addr(c1), t.addr(c2), t.addr(c3)];
        var r = await t.update(g, { mid: mid });
        t.expect_rsc(r, 6010);
        var now = await reread(t, g);
        t.expect(JSON.stringify(now.mid) !== JSON.stringify(mid), 'mid 가 갱신되었다');
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_008',
    // 멤버 둘인 그룹의 mnm 을 1 로 → 6010, mnm 은 그대로
    run: async function (t) {
        var ae = await t.register_ae();
        var c1 = await t.aux(ae, 'cnt');
        var c2 = await t.aux(ae, 'cnt');
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [t.addr(c1), t.addr(c2)], mt: CNT } });
        var r = await t.update(g, { mnm: 1 });
        t.expect_rsc(r, 6010);
        var now = await reread(t, g);
        t.expect(now.mnm !== 1, 'mnm 이 갱신되었다');
    }
});

cases.push({
    id: 'TC_CSE_GMG_UPD_009',
    // 닿을 수 없는(poa 없는) 원격 CSE 의 하위 그룹 /fopt 를 mid 에 더한다 → 2004, mtv false, mid 는 보낸 그대로
    run: async function (t) {
        var ae = await t.register_ae();
        var cse = await remote_cse(t, false);           // m_createRemoteCSEBase — poa 없음
        var remote_grp = cse.csi + '/' + t.uniq('atsgrp');   // 원격 그룹의 SP 상대 비구조 주소
        var c1 = await t.aux(ae, 'cnt');
        var m1 = t.addr(c1);
        var g = await t.aux(ae, 'grp', { attrs: { mnm: 2, mid: [m1], mt: CNT } });
        var r = await t.update(g, { mid: [m1, remote_grp + '/fopt'] });
        t.expect_rsc(r, 2004);
        var got = grp_of(t, r);
        t.expect(got.mtv !== undefined && got.mtv !== null, 'memberTypeValidated 가 없다');
        t.expect(got.mtv === false, 'memberTypeValidated 가 ' + JSON.stringify(got.mtv) + ' (기대 false)');
        t.expect(Array.isArray(got.mid) && got.mid.length === 2, 'mid 의 길이가 2 가 아니다: ' + JSON.stringify(got.mid));
        t.expect(got.mid[0] === m1 && got.mid[1] === remote_grp + '/fopt',
            'mid 가 보낸 것과 다르다: ' + JSON.stringify(got.mid) + ' (기대 ' + JSON.stringify([m1, remote_grp + '/fopt']) + ')');
        var now = await reread(t, g);
        t.expect(now.mtv === false, '다시 읽은 memberTypeValidated 가 ' + JSON.stringify(now.mtv));
        // ATS 는 두 원소가 모두 다를 때만 fail 이다(and)
        t.expect(!(now.mid[0] !== m1 && now.mid[1] !== remote_grp + '/fopt'), '다시 읽은 mid 가 다르다: ' + JSON.stringify(now.mid));
    }
});

// ── 기본 연산(<group>/fopt) ──────────────────────────────────────────

// 연산마다: 성공 rsc · 그 연산만 막는 acop(ATS 의 c_RUDNDi 등) · 보내기
var OPS = {
    CRE: { ok: 2001, deny: 62 },
    UPD: { ok: 2004, deny: 59 },
    RET: { ok: 2000, deny: 61 },
    DEL: { ok: 2002, deny: 55 }
};

// 컨테이너 멤버 그룹에 op 를 to 로(요청자는 그룹의 요청자). UPD 본문은 m_updateContainerBase + lbl
function send_cnt_op(t, op, g, member, to) {
    var fr = t.origin_for(g);
    if (op === 'CRE') { return t.create(g, 'cnt', { to: to, fr: fr }); }
    if (op === 'UPD') { return t.update(member, { lbl: ['VALUE_1'] }, { to: to, fr: fr }); }
    if (op === 'RET') { return t.retrieve(g, { to: to, fr: fr }); }
    return t.send({ op: 'delete', to: to, fr: fr });
}

// 001~004 앞준비: AE · AE 아래 ACP(acop) · 컨테이너 둘 · 그 둘을 멤버로 한 그룹(ACP 를 macp 나 acpi 로)
async function basic_setup(t, acop, where) {
    var ae = await t.register_ae();
    var acp = await t.aux(ae, 'acp', { attrs: { pv: { acr: [{ acor: ['all'], acop: acop }] } } });
    var c1 = await t.aux(ae, 'cnt');
    var c2 = await t.aux(ae, 'cnt');
    var attrs = { mnm: 2, mid: [t.addr(c1), t.addr(c2)], mt: CNT };
    attrs[where] = [t.addr(acp)];
    var g = await t.aux(ae, 'grp', { attrs: attrs });
    return { ae: ae, c1: c1, c2: c2, g: g };
}

// 005 · 006 앞준비: CSEBase 아래 모두 허용 ACP · 그 ACP 를 단 AE1 · AE2 · 두 AE 를 멤버로(mt=AE, macp=ACP) 한 그룹
async function two_ae_setup(t, cnt_name) {
    var acp = await t.acp_aux();
    var acpi = [t.addr(acp)];
    var ae1 = await t.register_ae({ attrs: { acpi: acpi } });
    var ae2 = await t.register_ae({ attrs: { api: 'NMyApp2Id', acpi: acpi } });
    if (cnt_name) {
        await t.aux(ae1, 'cnt', { rn: cnt_name, attrs: { acpi: acpi } });
        await t.aux(ae2, 'cnt', { rn: cnt_name, attrs: { acpi: acpi } });
    }
    var g = await t.aux(ae1, 'grp', { attrs: { mnm: 2, mid: [t.addr(ae1), t.addr(ae2)], mt: AE, macp: acpi } });
    return { ae1: ae1, ae2: ae2, g: g };
}

Object.keys(OPS).forEach(function (op) {
    var o = OPS[op];

    cases.push({
        id: 'TC_CSE_GMG_001_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await basic_setup(t, 63, 'macp');
            var r = await send_cnt_op(t, op, s.g, s.c1, t.addr(s.g) + '/fopt');
            t.expect_rsc(r, 2000);
            expect_each_rsc(t, agr_list(t, r), o.ok);
        }
    });

    cases.push({
        id: 'TC_CSE_GMG_002_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await basic_setup(t, o.deny, 'macp');
            var r = await send_cnt_op(t, op, s.g, s.c1, t.addr(s.g) + '/fopt');
            t.expect_rsc(r, 4103);
        }
    });

    cases.push({
        id: 'TC_CSE_GMG_003_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await basic_setup(t, 63, 'acpi');
            var r = await send_cnt_op(t, op, s.g, s.c1, t.addr(s.g) + '/fopt');
            t.expect_rsc(r, 2000);
            expect_each_rsc(t, agr_list(t, r), o.ok);
        }
    });

    cases.push({
        id: 'TC_CSE_GMG_004_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await basic_setup(t, o.deny, 'acpi');
            var r = await send_cnt_op(t, op, s.g, s.c1, t.addr(s.g) + '/fopt');
            t.expect_rsc(r, 4103);
        }
    });

    // 005: 멤버가 AE 둘 — CRE 컨테이너(rc1) · UPD AE lbl · RET AE · DEL 내용 없음
    var pc005 = {
        CRE: wrap('m2m:cnt', rc1('cnt')),
        UPD: wrap('m2m:ae', with_lbl('ae')),
        RET: wrap('m2m:ae', T.TYPES.ae.must),
        DEL: M.ABSENT
    }[op];
    cases.push({
        id: 'TC_CSE_GMG_005_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var s = await two_ae_setup(t);
            var to = t.addr(s.g) + '/fopt';
            var fr = t.origin_for(s.g);
            var r;
            if (op === 'CRE') { r = await t.create(s.g, 'cnt', { to: to, fr: fr }); }
            else if (op === 'UPD') { r = await t.update(s.ae1, { lbl: ['VALUE_1'] }, { to: to, fr: fr }); }
            else if (op === 'RET') { r = await t.retrieve(s.g, { to: to, fr: fr }); }
            else { r = await t.send({ op: 'delete', to: to, fr: fr }); }
            t.expect_rsc(r, 2000);
            expect_each_pc(t, agr_list(t, r), 2, pc005);
        }
    });

    // 006: 멤버가 AE 둘, /fopt/<두 AE 에 같은 이름으로 만든 컨테이너> — CRE cin · UPD 컨테이너 lbl · RET 컨테이너 · DEL 내용 없음
    var pc006 = {
        CRE: wrap('m2m:cin', T.TYPES.cin.must),
        UPD: wrap('m2m:cnt', with_lbl('cnt')),
        RET: wrap('m2m:cnt', T.TYPES.cnt.must),
        DEL: M.ABSENT
    }[op];
    cases.push({
        id: 'TC_CSE_GMG_006_' + op,
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var name = t.uniq('atscnt');
            var s = await two_ae_setup(t, name);
            var to = t.addr(s.g) + '/fopt/' + name;
            var fr = t.origin_for(s.g);
            var r;
            if (op === 'CRE') { r = await t.create(s.g, 'cin', { to: to, fr: fr, attrs: { con: 'Value1' } }); }
            else if (op === 'UPD') { r = await t.send({ op: 'update', to: to, fr: fr, pc: { 'm2m:cnt': { lbl: ['VALUE_1'] } } }); }
            else if (op === 'RET') { r = await t.retrieve(s.g, { to: to, fr: fr }); }
            else { r = await t.send({ op: 'delete', to: to, fr: fr }); }
            t.expect_rsc(r, 2000);
            expect_each_pc(t, agr_list(t, r), 2, pc006);
        }
    });
});

module.exports = cases;
