'use strict';
/*
 * DMR 시험들이 같이 쓰는 함수 — IN 프로파일(dmr_cre · dmr_ret · dmr_upd)과 Release 3(r3/dmr.js)이 같은 ATS 함수를 다른 인자로 부른다.
 */
var M = require('../lib/match');
var T = require('../lib/templates');

// ── 앞준비 ──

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

/*
 * RET 013 ~ 019 의 앞준비 — 리소스는 CSEBase 아래(수퍼유저가 만든다), acpi 는 ACP 의 resourceID. 조회는 AE 의 요청자로.
 * acop 63 이 기본. ACP 자신은 acpi 대신 그 ACP 의 pvs 가 정한다(63 은 Base 그대로). AE 는 그 acpi 로 등록하고 자기가 읽는다.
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

// ── CRE 012 ──

// ATS f_cse_isResourcePresent — 2000 이 아니면 '만들어지지 않았다'
async function expect_present(t, rec) {
    t.expect(rec && await t.present(rec), '만든 리소스가 읽히지 않는다: ' + (rec ? t.addr(rec) : '(기록 없음)'));
}

/*
 * 선택 속성 하나를 준 생성 — 2001 · 그 속성이 응답에 있다 · 읽힌다. 값: 'acpi' 는 앞준비 ACP 의 구조 주소
 * (f_getResourceAddress(vc_acpIndex)), 'cr' 은 null 로 보낸다(m_request 의 {creator, omit}), 'su' 는 요청자
 * (f_getCreateRequestPrimitive). 기대 본문은 그 타입의 필수 속성 + 보낸 선택 속성(cin 은 기본 본문의 cnf 도).
 */
async function create_with(t, type, attr, value) {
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

// ── 갱신 ──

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

// ATS f_cse_retrieveResource — 그 리소스의 요청자로 다시 읽는다. 2xxx 가 아니면 inconc
async function reread(t, rec) {
    var g = await t.retrieve(rec);
    if (!ok(g.rsc)) { t.inconc('다시 읽기: rsc ' + (g.rsc || g.status || g.error)); }
    return res_of(g, rec.type);
}

// 갱신 → 2004 → 응답과 다시 읽은 리소스의 속성 확인(get 이 false 면 다시 읽지 않는다 — 014)
async function expect_updated(t, rec, upd, want_resp, want_get) {
    var r = await t.update(rec, upd);
    t.expect_rsc(r, 2004);
    check(t, res_of(r, rec.type), want_resp, '응답의');
    if (want_get !== false) { check(t, await reread(t, rec), want_get || want_resp, '다시 읽은'); }
}

/*
 * UPD 015 — 선택 속성. ACP(CSEBase 아래, acor all/63)를 만들어 대상의 acpi 로 걸고, AE 는 그 acpi 로 등록한다.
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

module.exports = {
    make: make, sub_attrs: sub_attrs, adopt: adopt, csr_aux: csr_aux, cse_child: cse_child,
    expect_present: expect_present, create_with: create_with,
    same: same, show: show, res_of: res_of, ok: ok, check: check, reread: reread, expect_updated: expect_updated, f015: f015
};
