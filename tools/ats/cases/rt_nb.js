'use strict';
/*
 * CE_GEN_00002 · 논블로킹 요청. ATS f_CSE_RT_NBS_001~003(rt=1) · f_CSE_RT_NBA_001~005(rt=2).
 *   앞준비: AE1 등록(003~005 는 poa = 수신기) → CRE 가 아니면 AE1 아래 컨테이너. 요청자는 AE1.
 *   CRE: AE1 아래 컨테이너 생성 · UPD/RET/DEL: 그 컨테이너. UPD 본문은 빈 컨테이너(m_updateContainerBase) —
 *   NBS_003 · NBA_003 만 lbl ['VALUE_1'](TC 의 v_updateRequest).
 *
 * 함수 첫머리의 PICS 조건(ATS 원문 그대로 — 프로파일 조건은 비어 있다):
 *   NBS_001        PICS_NON_BLOCKING_REQUEST_SYNCH 가 false 여야 돈다. rt=1 → 5206
 *   NBS_002 · 003  PICS_NON_BLOCKING_REQUEST_SYNCH 가 true 여야 돈다. rt=1 → 1001 + m2m:uri(<request>), 003 은 그 <request> 를 읽는다
 *   NBA_001        PICS_NON_BLOCKING_REQUEST_ASYNCH 가 false 여야 돈다. rt=2(rtu 없음) → 1002 · 본문 없음
 *   NBA_002~005    PICS_NON_BLOCKING_REQUEST_SYNCH 가 true 여야 돈다(ASYNCH 가 아니다 — 원문이 그렇다). rt=2 → 1002 + m2m:uri
 *     002  rtu 없음
 *     003  rtu 없음 → AE1(Originator)이 결과 Notify(m2m:rsp, rsc = 연산 결과)를 받는다
 *     004  rtu 빈 목록 → 10초 동안 AE1 에 알림이 없어야 한다
 *     005  rtu = [AE1, AE2] 의 주소 → 둘 다 결과 Notify 를 받는다
 */
var M = require('../lib/match');
var T = require('../lib/templates');

var OPS = ['CRE', 'UPD', 'RET', 'DEL'];
var OK = { CRE: 2001, UPD: 2004, RET: 2000, DEL: 2002 };
var SYNCH = 'PICS_NON_BLOCKING_REQUEST_SYNCH';
var ASYNCH = 'PICS_NON_BLOCKING_REQUEST_ASYNCH';

// 앞준비 — f_cse_preamble_registerAe(-, poa) 와 (CRE 가 아니면) f_cse_createResource(컨테이너, AE1)
async function prepare(t, op, poa) {
    var ae = await t.register_ae(poa ? { poa: true } : {});
    var cnt = op === 'CRE' ? null : await t.aux(ae, 'cnt');
    return { ae: ae, cnt: cnt, fr: t.origin_for(ae) };
}

// 시험 요청 — opts 는 rt · rtu. lbl 이면 갱신 본문에 lbl
function request(t, s, op, opts, lbl) {
    opts = Object.assign({ fr: s.fr }, opts);
    if (op === 'CRE') { return t.create(s.ae, 'cnt', opts); }
    if (op === 'UPD') { return t.update(s.cnt, lbl ? { lbl: ['VALUE_1'] } : {}, opts); }
    if (op === 'RET') { return t.retrieve(s.cnt, opts); }
    return t.del(s.cnt, opts);
}

// mw_responsePrimitive(code, {uRI := ?}) — 확인 응답에 <request> 리소스 주소. 코드가 맞고 uri 가 없으면 "URI attribute is not set"
function expect_request_ref(t, r, code) {
    t.expect_rsc(r, code);
    t.expect_body(r, { 'm2m:uri': M.ANY }, 'URI attribute(<request> 주소)');
    return r.pc['m2m:uri'];
}

// mw_notify 의 rcn(resultContent := int0 ifpresent) · ty(resourceType := omit) · RI · RVI(?)
function notify_frame_problems(x) {
    var probs = [];
    if (x.method !== 'POST') { probs.push('메서드 ' + x.method); }
    if (!x.headers['x-m2m-ri']) { probs.push('X-M2M-RI 없음'); }
    if (!x.headers['x-m2m-rvi']) { probs.push('X-M2M-RVI 없음'); }
    if (/;\s*ty=/.test(x.headers['content-type'] || '')) { probs.push('Content-Type 에 ty: ' + x.headers['content-type']); }
    var m = /[?&]rcn=([^&]*)/.exec(x.path);
    if (m && m[1] !== '0') { probs.push('rcn=' + m[1]); }
    return probs;
}

// ATS f_cse_notifyProcedure_responsePrimitiveHandler(mw_responsePrimitive(rsc)) — 그 AE 의 수신기로 오는 Notify(m2m:rsp)
async function expect_result_notify(t, ae, rsc) {
    var x = await t.expect_notify(function (n) { return n.name === ae.rn && n.rsp !== undefined; }, null, ae.rn + ' 결과 알림(m2m:rsp)');
    var probs = notify_frame_problems(x).concat(M.check(x.rsp, { rsc: rsc, rqi: M.ANY, rvi: M.ANY }, 'm2m:rsp'));
    t.expect(!probs.length, 'Notification received but the content doesn\'t match — ' + probs.join(' / '));
    return x;
}

// ATS f_cse_notifyProcedure_noNotificationHandler(10.0) — m2m:sgn 이든 m2m:rsp 든 오면 fail
async function expect_no_notify(t, ae, ms) {
    var got = await t.recv.quiet(function (n) { return n.name === ae.rn && (n.sgn !== undefined || n.rsp !== undefined); }, ms);
    t.expect(!got.length, 'Non expected notification received: ' + got.map(function (n) { return n.text.slice(0, 120); }).join(' | '));
}

/*
 * NBS_003 의 뒤 — 확인 응답의 uri 로 <request> 를 읽는다(mw_contentRequestBase, pc 는 보낸 요청의 pc).
 * rs 1(COMPLETED)이면 ol 의 rqi · rsc · pc 를 본다, 2(FAILED)면 fail, 그 밖이면 다시 읽는다(PX_TAC/5 — 여기선 1초, tc_ac 는 cfg.timeout).
 */
async function check_request_resource(t, s, op, uri, sent) {
    var sent_pc = sent.request.body ? JSON.parse(sent.request.body) : M.ABSENT;
    var want_pc = op === 'DEL' ? M.ABSENT : { 'm2m:cnt': Object.assign({}, T.TYPES.cnt.must, op === 'UPD' ? { lbl: M.ANY } : {}) };
    var tpl = {
        rn: M.ANY, ty: M.ANY, ri: M.ANY, pi: M.ANY, ct: M.ANY, lt: M.ANY, et: M.ANY, st: M.ANY,
        op: M.ANY, tg: M.ANY, og: M.ANY, rid: M.ANY, mi: M.ANY, pc: sent_pc, rs: M.ANY
    };
    var deadline = Date.now() + t.cfg.timeout;
    for (;;) {
        var r = await t.send({ op: 'retrieve', to: uri, fr: s.fr });
        if (r.rsc === 4004) { t.fail('Request resource not found'); }
        t.expect_rsc(r, 2000, '<request> 조회');
        t.expect_body(r, { 'm2m:req': tpl }, '<request> 조회');
        var req = r.pc['m2m:req'];
        if (req.rs === 1) {
            var probs = M.check(req.ol, { rqi: sent.request.headers['X-M2M-RI'], rsc: OK[op], pc: want_pc }, 'm2m:req.ol');
            t.expect(!probs.length, 'RequestStatus: COMPLETED — ' + probs.join(' / '));
            return;
        }
        if (req.rs === 2) { t.fail('RequestStatus: FAIL'); }
        if (Date.now() > deadline) { t.fail('No answer while retrieving resource(rs ' + req.rs + ')'); }
        await t.sleep(1000);
    }
}

// 묶음 → 시험 본문(op 를 받는다). ATS 순서대로 묶음마다 CRE · UPD · RET · DEL
var GROUPS = {
    // rt=1 을 지원하지 않으면 5206
    NBS_001: async function (t, op) {
        t.require_pics(SYNCH, false);
        var s = await prepare(t, op);
        var r = await request(t, s, op, { rt: 1 });
        t.expect_rsc(r, 5206);
    },
    NBS_002: async function (t, op) {
        t.require_pics(SYNCH);
        var s = await prepare(t, op);
        var r = await request(t, s, op, { rt: 1 });
        expect_request_ref(t, r, 1001);
    },
    NBS_003: async function (t, op) {
        t.require_pics(SYNCH);
        var s = await prepare(t, op);
        var r = await request(t, s, op, { rt: 1 }, op === 'UPD');
        var uri = expect_request_ref(t, r, 1001);
        await check_request_resource(t, s, op, uri, r);
    },
    // <request> 를 지원하지 않는 CSE — 1002 · 본문 없음
    NBA_001: async function (t, op) {
        t.require_pics(ASYNCH, false);
        var s = await prepare(t, op);
        var r = await request(t, s, op, { rt: 2 });
        t.expect_rsc(r, 1002);
        t.expect_no_body(r, '본문(Content provided)');
    },
    NBA_002: async function (t, op) {
        t.require_pics(SYNCH);
        var s = await prepare(t, op);
        var r = await request(t, s, op, { rt: 2 });
        expect_request_ref(t, r, 1002);
    },
    NBA_003: async function (t, op) {
        t.require_pics(SYNCH);
        var s = await prepare(t, op, true);
        var r = await request(t, s, op, { rt: 2 }, op === 'UPD');
        expect_request_ref(t, r, 1002);
        await expect_result_notify(t, s.ae, OK[op]);
    },
    NBA_004: async function (t, op) {
        t.require_pics(SYNCH);
        var s = await prepare(t, op, true);
        var r = await request(t, s, op, { rt: 2, rtu: [] });
        expect_request_ref(t, r, 1002);
        await expect_no_notify(t, s.ae, 10000);
    },
    NBA_005: async function (t, op) {
        t.require_pics(SYNCH);
        // f_cf01Up(true): AE1(poa) → AE2 의 ACP(PermissionForNotificationAcp, all/63) → AE2(poa, acpi) → 컨테이너
        var ae = await t.register_ae({ poa: true });
        var ae2 = await t.subscription_preamble();
        var s = { ae: ae, cnt: op === 'CRE' ? null : await t.aux(ae, 'cnt'), fr: t.origin_for(ae) };
        var r = await request(t, s, op, { rt: 2, rtu: [t.addr(ae), t.addr(ae2)] });
        expect_request_ref(t, r, 1002);
        await expect_result_notify(t, ae2, OK[op]);
        await expect_result_notify(t, ae, OK[op]);
    }
};

var cases = [];
Object.keys(GROUPS).forEach(function (g) {
    OPS.forEach(function (op) {
        cases.push({ id: 'TC_CSE_RT_' + g + '_' + op, run: function (t) { return GROUPS[g](t, op); } });
    });
});

module.exports = cases;
