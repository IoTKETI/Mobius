'use strict';
/*
 * 원격 CSE 로 넘기기(retargeting) — ATS f_CSE_DMR_001(CseSimu 가 주체) · f_CSE_DMR_002(AeSimu 가 주체).
 *   원격 CSE(CSE1, 수신기가 대역)를 poa 와 함께 remoteCSE 로 등록하고, AE 를 등록한다. CSE1 은 자기 CSEBase 아래 컨테이너를 하나
 *   가진 것으로 친다. AE 가 그 컨테이너의 SP 상대 구조 주소(/CSE1-ID/CSE1 이름/컨테이너)로 연산을 보내면 IUT 가 CSE1 에 넘겨야 한다.
 *   CSE1 이 받는 요청(mw_create · mw_retrieve · mw_update · mw_delete): 연산 · To 가 그 주소 · From 이 AE 의 SP 상대 비구조 주소
 *   (/<IUT CSE-ID>/<AE ri>) · 생성은 ty 와 본문, 갱신은 본문, 삭제는 본문 없음, 조회 · 삭제는 rvi(PX_RELEASE_VERSION).
 *   맞으면 성공으로 답하고, 다르면 4000 으로 답한다(f_cse_*ResourceHandler 의 둘째 갈래).
 *   001  CSE1 이 맞는 요청을 받아야 pass(못 받거나 다르면 fail). AE 가 받은 응답이 2xxx 가 아니면 inconc
 *   002  AE 가 받은 응답의 rsc 가 연산의 성공 코드(2001 · 2000 · 2004 · 2002)여야 pass. CSE1 이 다른 요청을 받았으면 inconc
 * ATS 의 remoteCSE 등록 템플릿(m_createRemoteCSE_poa)은 csi(cSE_ID)를 보내지 않는다. 규격은 생성에서 M 이라(TS-0004 표 7.4.4.1-3)
 * csi(= From)를 넣어 보낸다 — ATS 와 다른 요청이다(cases/README.md 「ATS 와 다르게 보내는 것」).
 */
var A = require('../lib/address');

var OP = {
    CRE: { op: 'create', method: 'POST', ok: 2001 },
    UPD: { op: 'update', method: 'PUT', ok: 2004 },
    RET: { op: 'retrieve', method: 'GET', ok: 2000 },
    DEL: { op: 'delete', method: 'DELETE', ok: 2002 }
};

// CSE1 의 지역 컨테이너 표현(f_generateLocalResource 가 만드는 모양)
function local_cnt(rn, pi) {
    return { rn: rn, ty: 3, ri: 'cnt-' + rn, pi: pi, ct: '20171231T012345', lt: '20171231T012345', et: '20301231T012345', st: 0, cni: 0, cbs: 0 };
}

async function setup(t) {
    var id = t.uniq('C');
    var cse = { csi: '/ats' + id, name: 'atscb' + id };
    // ATS f_cse_registerRemoteCse(m_createRemoteCSE_poa(cseId, -, -, -, -, {f_getLocalPoA()})) — 2xxx 가 아니면 inconc
    var body = { rn: t.uniq('atscsr'), csi: cse.csi, cb: cse.csi + '/' + cse.name, poa: [t.recv.url('')], rr: true, srv: ['1', '2', '2a', '3'] };
    var r = await t.send({ op: 'create', to: t.addr(null), fr: cse.csi, ty: 16, pc: { 'm2m:csr': body } });
    if (!(r.rsc >= 2000 && r.rsc < 3000)) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 120)); }
    var res = r.res || {};
    t.created.push({ type: 'csr', ty: 16, rn: res.rn || body.rn, ri: res.ri, parent: null, origin: res.csi || cse.csi });
    var ae = await t.register_ae();
    var cnt_rn = t.uniq('atscnt');
    cse.cnt = local_cnt(cnt_rn, 'cb-' + cse.name);
    cse.target = cse.csi + '/' + cse.name + '/' + cnt_rn;             // f_getLocalResourceAddress(구조, SP 상대)
    cse.from = t.addr(ae, { method: 'unstructured', scope: 'sp' });   // f_getResourceAddress(AE, 비구조, SP 상대)
    return { cse: cse, ae: ae };
}

// CSE1 대역 — 넘어온 요청을 기록하고, 기대와 맞으면 성공, 다르면 4000
function serve(t, s, spec) {
    var seen = { got: [], ok: null, why: null };
    t.recv.handle('~', function (rec) {
        var path = rec.path.split('?')[0];
        var fr = rec.headers['x-m2m-origin'];
        var probs = [];
        if (rec.method !== spec.method) { probs.push('메서드 ' + rec.method); }
        if (path !== A.http_path(s.cse.target)) { probs.push('To ' + path); }
        if (fr !== s.cse.from) { probs.push('From ' + fr + ' (기대 ' + s.cse.from + ')'); }
        if (spec.op === 'create' && !/;\s*ty=3\b/.test(rec.headers['content-type'] || '')) { probs.push('ty 없음'); }
        if ((spec.op === 'create' || spec.op === 'update') && !(rec.json && rec.json['m2m:cnt'])) { probs.push('본문 m2m:cnt 없음'); }
        if (spec.op === 'delete' && rec.text) { probs.push('삭제에 본문'); }
        if ((spec.op === 'retrieve' || spec.op === 'delete') && rec.headers['x-m2m-rvi'] !== t.cfg.rvi) { probs.push('rvi ' + rec.headers['x-m2m-rvi']); }
        seen.got.push(rec);
        if (probs.length) { seen.ok = false; seen.why = probs.join(' · '); return { rsc: 4000, body: { 'm2m:dbg': 'wrong request' } }; }
        seen.ok = true;
        if (spec.op === 'create') { return { rsc: 2001, body: { 'm2m:cnt': local_cnt(t.uniq('atscnt'), s.cse.cnt.ri) } }; }
        if (spec.op === 'delete') { return { rsc: 2002 }; }
        return { rsc: spec.ok, body: { 'm2m:cnt': s.cse.cnt } };
    });
    return seen;
}

// AE 가 CSE1 의 컨테이너로 보내는 요청(m_createContainerBase · m_updateContainerBase(lbl VALUE_1) · m_retrieve · m_delete)
function send_op(t, s, spec) {
    var prim = { op: spec.op, to: s.cse.target, fr: t.origin_for(s.ae) };
    if (spec.op === 'create') { prim.ty = 3; prim.pc = { 'm2m:cnt': { rn: t.uniq('atscnt') } }; }
    if (spec.op === 'update') { prim.pc = { 'm2m:cnt': { lbl: ['VALUE_1'] } }; }
    return t.send(prim);
}

function seen_text(seen) {
    if (!seen.got.length) { return 'CSE1 이 요청을 받지 못했다'; }
    return seen.ok ? 'CSE1 은 맞는 요청을 받았다' : 'CSE1 이 다른 요청을 받았다: ' + seen.why;
}

var cases = [];
Object.keys(OP).forEach(function (k) {
    var spec = OP[k];
    cases.push({
        id: 'TC_CSE_DMR_001_' + k,
        run: async function (t) {
            var s = await setup(t);
            var seen = serve(t, s, spec);
            var r = await send_op(t, s, spec);
            t.expect(seen.ok === true, seen_text(seen) + ' — AE 응답 rsc ' + (r.rsc || r.status || r.error));
            if (!(r.rsc >= 2000 && r.rsc < 3000)) { t.inconc('AE 응답이 2xxx 가 아니다: ' + r.rsc); }
        }
    });
    cases.push({
        id: 'TC_CSE_DMR_002_' + k,
        run: async function (t) {
            var s = await setup(t);
            var seen = serve(t, s, spec);
            var r = await send_op(t, s, spec);
            t.expect_rsc(r, spec.ok, 'AE 응답(' + seen_text(seen) + ')');
            if (seen.ok !== true) { t.inconc(seen_text(seen)); }
        }
    });
});

module.exports = cases;
