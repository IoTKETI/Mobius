'use strict';
/*
 * 시험 하나의 문맥 — ATS 의 AeSimu 컴포넌트가 하던 일(앞준비 · 요청 · 판정 · 뒷정리)을 한다.
 *
 * 리소스 기록(rec): { type, ty, rn, ri, parent, origin, deleted }
 *   parent 가 없으면 CSEBase 의 자식이다. CSEBase 자체는 null 로 쓴다(t.cb).
 *   origin 은 그 리소스를 만든 요청자 — 그 아래 요청과 뒷정리에 쓴다(ATS f_getOriginator).
 *
 * 판정: 실패는 t.fail(던진다 → 'fail'), 앞준비가 안 되면 t.inconc(→ 'inconc').
 * 요청 helper(create · retrieve · update · del · send)는 실패해도 던지지 않고 응답을 돌려준다 —
 * 판정은 expect_* 가 한다. 앞준비용 aux · register_ae 만 실패하면 inconc 로 던진다.
 */
var client = require('./client');
var A = require('./address');
var M = require('./match');
var T = require('./templates');

class Verdict extends Error {}
class Fail extends Verdict {}
class Inconc extends Verdict {}

function Tester(env, tc) {
    this.env = env;
    this.cfg = env.cfg;
    this.recv = env.receiver;
    this.tc = tc;
    this.cb = null;
    this.created = [];
    this.steps = [];
    this.n = 0;
    this.M = M;
}

Tester.prototype.uniq = function (prefix) { return prefix + this.env.run_id + 'n' + (++this.env.seq); };
Tester.prototype.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

Tester.prototype.fail = function (msg) { throw new Fail(msg); };
Tester.prototype.inconc = function (msg) { throw new Inconc(msg); };
Tester.prototype.expect = function (cond, msg) { if (!cond) { this.fail(msg); } };

Tester.prototype.pics = function (name) {
    if (!(name in this.cfg.pics)) { throw new Error('pics.js 에 없는 PICS: ' + name); }
    return this.cfg.pics[name];
};
// ATS 의 "if(not(PICS_X)) { setverdict(inconc) }" — 기대와 다르면 inconc
Tester.prototype.require_pics = function (name, want) {
    if (want === undefined) { want = true; }
    if (this.pics(name) !== want) { this.inconc(name + ' = ' + this.pics(name) + ' 라 돌지 않는다'); }
};

// 로그에 수퍼유저 origin 을 적지 않는다
Tester.prototype.safe = function (fr) { return fr === this.cfg.su ? '(superuser)' : fr; };

Tester.prototype.send = async function (prim) {
    prim = Object.assign({ rqi: this.tc.id + '-' + (++this.n), rvi: this.cfg.rvi }, prim);
    var t0 = Date.now();
    var r = await client.send(this.cfg.base, prim, this.cfg.timeout);
    this.steps.push({
        op: prim.op, req: r.request ? r.request.method + ' ' + r.request.path : prim.to,
        fr: this.safe(prim.fr), status: r.status, rsc: r.rsc, ms: Date.now() - t0, error: r.error
    });
    return r;
};

Tester.prototype.addr = function (rec, how) { return A.address(rec || null, this.cfg, how); };

// ATS f_compareURIs — 받은 주소의 형식(구조/비구조 · 범위)을 읽고, 그 형식으로 만든 rec 의 주소와 같은지
Tester.prototype.same_address = function (rec, uri) {
    if (typeof uri !== 'string') { return false; }
    var how = {
        method: M.non_hierarchical(uri) ? 'unstructured' : 'structured',
        scope: uri.indexOf('//') === 0 ? 'abs' : (uri[0] === '/' ? 'sp' : 'cse')
    };
    return this.addr(rec, how) === uri;
};

Tester.prototype.ri = function (rec) {
    if (!rec) { return this.cfg.cseRi; }
    if (!rec.ri) { throw new Error('ri 를 모르는 기록: ' + rec.rn); }
    return rec.ri;
};

// 그 리소스(와 그 아래)에 보낼 요청자 — 가장 가까운 조상 중 origin 이 있는 것, 없으면 수퍼유저
Tester.prototype.origin_for = function (rec) {
    for (var r = rec; r; r = r.parent) { if (r.origin) { return r.origin; } }
    return this.cfg.su;
};

Tester.prototype.owner_ae = function (rec) {
    for (var r = rec; r; r = r.parent) { if (r.type === 'ae') { return r; } }
    return null;
};

function resource_of(r, root) {
    if (!r.pc) { return undefined; }
    if (r.pc[root]) { return r.pc[root]; }
    if (r.pc['m2m:rce'] && r.pc['m2m:rce'][root]) { return r.pc['m2m:rce'][root]; }
    return undefined;
}

/*
 * 생성. opts:
 *   rn      이름(기본: 겹치지 않는 이름) · null 이면 보내지 않는다
 *   attrs   기본 본문에 덮어쓸 속성 · omit 빼낼 속성 이름 목록
 *   to      주소를 직접 · how 주소 형식({ method, scope })
 *   fr      요청자(기본 origin_for(parent)) — null 이면 헤더를 뺀다
 *   rcn rt rtu query headers raw   binding.js 와 같다
 */
Tester.prototype.create = async function (parent, type, opts) {
    opts = opts || {};
    var tp = T.TYPES[type];
    if (!tp || !tp.base) { throw new Error('만들 수 없는 타입: ' + type); }
    var rn = opts.rn === undefined ? this.uniq('ats' + type) : opts.rn;
    var body = Object.assign(tp.base({ parent: parent || null, tester: this }), rn === null ? {} : { rn: rn }, opts.attrs || {});
    (opts.omit || []).forEach(function (k) { delete body[k]; });
    var pc = {}; pc[tp.root] = body;
    var fr = opts.fr !== undefined ? opts.fr : this.origin_for(parent);
    var r = await this.send({
        op: 'create', to: opts.to || this.addr(parent, opts.how), fr: fr, ty: tp.ty, pc: pc, raw: opts.raw,
        rcn: opts.rcn, rt: opts.rt, rtu: opts.rtu, query: opts.query, headers: opts.headers
    });
    if (r.rsc === 2001) {
        var res = resource_of(r, tp.root);
        var rec = { type: type, ty: tp.ty, rn: (res && res.rn) || rn, ri: res && res.ri, parent: parent || null, origin: fr || undefined };
        if (type === 'ae' && res && res.aei) { rec.origin = res.aei; }
        this.created.push(rec);
        r.rec = rec;
        if (!rec.ri && rec.rn) { await this.learn_ri(rec); }
    }
    return r;
};

// rcn 이 1 이 아니면 응답에 ri 가 없다 — 구조 주소로 읽어 채운다(단계에 'aux' 로 남는다)
Tester.prototype.learn_ri = async function (rec) {
    var r = await this.send({ op: 'retrieve', to: this.addr(rec), fr: this.origin_for(rec), rqi: 'aux-' + (++this.n) });
    var res = resource_of(r, T.TYPES[rec.type].root);
    if (res && res.ri) { rec.ri = res.ri; }
};

// 앞준비 생성 — 2001 이 아니면 inconc
Tester.prototype.aux = async function (parent, type, opts) {
    var r = await this.create(parent, type, opts);
    if (r.rsc !== 2001) {
        this.inconc('앞준비: ' + type + ' 생성이 ' + (r.rsc || r.status || r.error) + ' — ' + snippet(r));
    }
    return r.rec;
};

/*
 * AE 등록(ATS f_cse_preamble_registerAe). opts:
 *   poa   true 면 알림 수신기 주소 하나(rr 은 true 로 — ATS f_getCreateRequestPrimitive), 목록이면 그대로
 *   fr    X-M2M-Origin(기본 'C' — CSE 가 AE-ID 를 정한다)
 *   attrs api acpi 등 덮어쓸 속성 · rn
 */
Tester.prototype.register_ae = async function (opts) {
    opts = opts || {};
    var rn = opts.rn || this.uniq('atsae');   // 시험기가 만드는 이름은 모두 'ats' 로 시작한다 — 끊긴 실행이 남긴 것을 찾을 때
    var attrs = Object.assign({}, opts.attrs || {});
    if (opts.poa === true) { attrs.poa = [this.recv.url(rn)]; attrs.rr = true; }
    else if (Array.isArray(opts.poa)) { attrs.poa = opts.poa; attrs.rr = true; }
    return this.aux(null, 'ae', { rn: rn, attrs: attrs, fr: opts.fr === undefined ? 'C' : opts.fr });
};

/*
 * 구독 시험의 앞준비(ATS f_cse_preamble_subscriptionVerification) — 모두에게 열린 ACP 를 CSEBase 아래 만들고,
 * 그 ACP 를 단 AE2 를 알림 수신기 poa 로 등록한다. 구독의 nu 는 AE2 의 주소다(돌려준 기록으로 t.addr).
 * PICS_SUBSCRIPTION_VERIFICATION 이 false 면 검증 요청에 답하는 단계는 없다.
 */
Tester.prototype.subscription_preamble = async function () {
    var acp = await this.aux(null, 'acp', { fr: this.cfg.su });
    return this.register_ae({ poa: true, attrs: { api: 'NMyApp2Id', acpi: [acp.ri] } });
};

/*
 * ATS f_cse_createAccessControlPolicyAux(이름, acor, acop) — CSEBase 아래 수퍼유저로 만든다. pv 는 { acor, acop } 하나,
 * pvs 는 all/63(m_contentCreateAcp). opts: acor(기본 ['all']) · acop(기본 63) · rn · attrs · parent · fr
 */
Tester.prototype.acp_aux = function (opts) {
    opts = opts || {};
    var acr = { acor: opts.acor || ['all'], acop: opts.acop === undefined ? 63 : opts.acop };
    return this.aux(opts.parent || null, 'acp', {
        rn: opts.rn, fr: opts.fr !== undefined ? opts.fr : this.cfg.su,
        attrs: Object.assign({ pv: { acr: [acr] }, pvs: { acr: [{ acor: ['all'], acop: 63 }] } }, opts.attrs || {})
    });
};

// ATS f_cse_isResourcePresent — 그 리소스의 요청자로 읽어 2000 이면 true(그 밖은 모두 false)
Tester.prototype.present = async function (rec, opts) {
    var r = await this.retrieve(rec, opts);
    return r.rsc === 2000;
};

// ATS f_cse_isResourceNotPresent(부모, rn) — 부모의 구조 주소 + '/' + rn 을 부모의 요청자로 읽어 4004 일 때만 true
Tester.prototype.not_present = async function (parent, rn, opts) {
    opts = opts || {};
    var r = await this.send({
        op: 'retrieve', to: this.addr(parent || null, { method: 'structured', scope: opts.scope }) + '/' + rn,
        fr: opts.fr !== undefined ? opts.fr : this.origin_for(parent || null)
    });
    return r.rsc === 4004;
};

Tester.prototype.retrieve = function (rec, opts) {
    opts = opts || {};
    return this.send({
        op: 'retrieve', to: opts.to || this.addr(rec, opts.how), fr: opts.fr !== undefined ? opts.fr : this.origin_for(rec),
        rcn: opts.rcn, rt: opts.rt, rtu: opts.rtu, query: opts.query, headers: opts.headers
    });
};

Tester.prototype.update = function (rec, attrs, opts) {
    opts = opts || {};
    var pc = {}; pc[T.TYPES[rec.type].root] = attrs;
    return this.send({
        op: 'update', to: opts.to || this.addr(rec, opts.how), fr: opts.fr !== undefined ? opts.fr : this.origin_for(rec),
        pc: pc, raw: opts.raw, rcn: opts.rcn, rt: opts.rt, rtu: opts.rtu, query: opts.query, headers: opts.headers
    });
};

Tester.prototype.del = async function (rec, opts) {
    opts = opts || {};
    var r = await this.send({
        op: 'delete', to: opts.to || this.addr(rec, opts.how), fr: opts.fr !== undefined ? opts.fr : this.origin_for(rec),
        rcn: opts.rcn, rt: opts.rt, rtu: opts.rtu, query: opts.query, headers: opts.headers
    });
    if (r.rsc === 2002 && rec) { rec.deleted = true; }
    return r;
};

function snippet(r) {
    if (r.status === 0) { return '응답 없음(' + r.error + ')'; }
    var t = r.text || '';
    return t.length > 160 ? t.slice(0, 157) + '...' : t;
}

// rsc 판정 — codes 는 숫자 하나나 목록
Tester.prototype.expect_rsc = function (r, codes, what) {
    codes = [].concat(codes);
    if (r.status === 0) { this.fail((what || '응답') + ': 응답 없음(' + r.error + ')'); }
    if (codes.indexOf(r.rsc) < 0) {
        this.fail((what || '응답') + ': rsc ' + r.rsc + ' (기대 ' + codes.join('|') + ') ' + snippet(r));
    }
};

// 본문 판정 — pattern 은 match.js 의 모양. 본문이 없어야 하면 expect_no_body
Tester.prototype.expect_body = function (r, pattern, what) {
    if (r.pc === undefined) { this.fail((what || '본문') + ': 본문이 없다' + (r.bad_json ? '(JSON 아님: ' + snippet(r) + ')' : '')); }
    var probs = M.check(r.pc, pattern);
    if (probs.length) { this.fail((what || '본문') + ': ' + probs.slice(0, 4).join(' / ') + (probs.length > 4 ? ' 외 ' + (probs.length - 4) : '')); }
};

Tester.prototype.expect_no_body = function (r, what) {
    if (r.text && r.text.length) { this.fail((what || '본문') + ': 없어야 하는데 ' + snippet(r)); }
};

// 알림 — 수신기에서 pred 에 맞는 것을 기다린다. 오지 않으면 fail. recv 는 시험이 따로 연 수신기(기본은 시험기의 것)
Tester.prototype.expect_notify = async function (pred, ms, what, recv) {
    var rec = await (recv || this.recv).wait(pred, ms || this.cfg.notify_ms);
    if (!rec) { this.fail((what || '알림') + ': ' + (ms || this.cfg.notify_ms) + 'ms 안에 오지 않았다'); }
    return rec;
};

// 뒷정리(ATS f_cse_postamble_deleteResources) — 만든 순서의 반대로, 만든 요청자로 지운다. 실패는 기록만 한다
Tester.prototype.cleanup = async function () {
    var notes = [];
    for (var i = this.created.length - 1; i >= 0; i--) {
        var rec = this.created[i];
        if (rec.deleted || this.gone(rec)) { continue; }
        var r = await this.send({ op: 'delete', to: this.addr(rec), fr: rec.origin || this.cfg.su, rqi: 'post-' + (++this.n) });
        if (r.rsc === 2002) { rec.deleted = true; continue; }
        if (r.rsc === 4004) { continue; }
        var r2 = await this.send({ op: 'delete', to: this.addr(rec), fr: this.cfg.su, rqi: 'post-' + (++this.n) });
        if (r2.rsc === 2002 || r2.rsc === 4004) { rec.deleted = true; continue; }
        notes.push(this.addr(rec) + ' 삭제 ' + (r2.rsc || r2.error));
    }
    return notes;
};

// 조상이 지워졌으면 같이 지워졌다
Tester.prototype.gone = function (rec) {
    for (var r = rec.parent; r; r = r.parent) { if (r.deleted) { return true; } }
    return false;
};

module.exports = { Tester: Tester, Fail: Fail, Inconc: Inconc, Verdict: Verdict };
