'use strict';
//
// 결과 코드 카탈로그 — 단일 진실원
//
// 지금까지 결과 코드는 다섯 곳에 흩어져 있었다.
//   app.js  resultStatusCode      키 -> [http, rsc, 문구]      93행
//   pxy_coap.js  coap_rsc_code    rsc -> CoAP 코드             36행
//   responder.* 호출부 리터럴      (http, rsc) 쌍               12곳
//   *.rsc = '5000' 인라인 대입                                  23곳
//   dbg 인라인 문자열                                           다수
//
// HTTP 표와 CoAP 표가 서로를 몰라서 매핑이 어긋나 있었다. 여기서는 한 항목에
// 모든 바인딩 값을 함께 둔다. 새 코드를 추가하면 두 바인딩을 동시에 채우게 되고,
// 빠뜨리면 assertComplete() 가 잡는다.
//
// ─────────────────────────────────────────────────────────────────────────
// 이 파일의 값은 전부 현재 코드에서 기계적으로 옮긴 것이다. 값을 바꾸지 않는다.
//   추출 근거였던 tools/response-golden/extract-codes.js 는 2026-09-04 에
//   지웠다. 출처 세 곳 중 둘이 이미 없어졌기 때문이다 — app.js 의
//   resultStatusCode 는 카탈로그로 옮겨지면서, pxy_coap.js 의 coap_rsc_code 는
//   프로토콜 프록시 삭제와 함께. 값 자체는 test/fixtures/coap-table-original.json
//   이 원본으로 붙들고 있고 test/rsc-catalog.test.js 가 대조한다.
//
// 이름은 코드베이스가 이미 쓰던 어휘에서 가져왔다(대부분 메시지 접두어).
// oneM2M TS-0004 원문과 대조하지 않았다 — 값 교정은 별도 작업이다.
// (docs/superpowers/specs/2026-09-04-request-flow-remaining.md §5)
//
// **한 rsc 는 한 http 다** (oneM2M TS-0009 의 매핑). 4005 가 405 와 409 두 갈래로
// 나가던 것(CONFLICT_OPERATION)은 2026-09-06 에 405 로 합쳤다 — 남은 일 §5.6.
// 예외는 CONTENT_TOO_LARGE(4000/413) 하나뿐이고 그 근거는 그 항목에 있다.
// test/rsc-catalog.test.js 가 이 불변식을 잠근다.
// ─────────────────────────────────────────────────────────────────────────

// coap 이 null 인 항목은 현재 CoAP 매핑이 없다는 뜻이다. pxy_coap.js 가
// coap_rsc_code[rsc] 로 조회해 undefined 를 응답 코드에 넣던 결함(D19)의 원인이다.
// Task 5 에서 폴백으로 처리한다 — 여기서 값을 지어내지 않는다.

var RSC = {
    // ── 성공 ─────────────────────────────────────────────────────────────
    OK:        { name: 'OK',        rsc: '2000', http: 200, coap: '2.05' },
    CREATED:   { name: 'CREATED',   rsc: '2001', http: 201, coap: '2.01' },
    DELETED:   { name: 'DELETED',   rsc: '2002', http: 200, coap: '2.02' },
    UPDATED:   { name: 'UPDATED',   rsc: '2004', http: 200, coap: '2.04' },

    // 논블로킹 요청 접수. rt=1 이면 SYNC, rt=2(+X-M2M-RTU)면 ASYNC
    ACCEPTED_NONBLOCKING_SYNC:  { name: 'ACCEPTED_NONBLOCKING_SYNC',  rsc: '1001', http: 202, coap: null },
    ACCEPTED_NONBLOCKING_ASYNC: { name: 'ACCEPTED_NONBLOCKING_ASYNC', rsc: '1002', http: 202, coap: null },

    // ── 400 ──────────────────────────────────────────────────────────────
    BAD_REQUEST:                   { name: 'BAD_REQUEST',                   rsc: '4000', http: 400, coap: '4.00' },
    MAX_NUMBER_OF_MEMBER_EXCEEDED: { name: 'MAX_NUMBER_OF_MEMBER_EXCEEDED', rsc: '6010', http: 400, coap: '4.00' },
    // 그룹 멤버 타입 불일치(csy=ABANDON_GROUP). 6011 을 냈는데 어느 판에도 없는 번호였다 —
    // 4110 이 맞다(TS-0004 7.4.13, TS-0009 표 6.3.2-1 은 400). 2026-12-15 Release 3 맞추기 1단계.
    GROUP_MEMBER_TYPE_INCONSISTENT: { name: 'GROUP_MEMBER_TYPE_INCONSISTENT', rsc: '4110', http: 400, coap: null },

    // ── 403 ──────────────────────────────────────────────────────────────
    ACCESS_DENIED:           { name: 'ACCESS_DENIED',           rsc: '4103', http: 403, coap: '4.03' },
    // 메시지는 "AE-ID is not allowed" / "APP-ID in AE is not allowed".
    // allowed_ae_ids / allowed_app_ids 화이트리스트 거부에 쓰인다. fanOutPoint 권한 실패(403-5)도
    // 여기 있었는데 일반 권한 검사를 따르므로(TS-0004 7.4.14.3.2) ACCESS_DENIED(4103)로 옮겼다.
    AE_NOT_ALLOWED:          { name: 'AE_NOT_ALLOWED',          rsc: '4107', http: 403, coap: null },
    NO_MEMBERS:              { name: 'NO_MEMBERS',              rsc: '4109', http: 403, coap: null },
    // 실제 조건은 "부모 밑에 만들 수 없는 ty" 인데 rsc 는 구독 관련이다. §8.3 참조
    TARGET_NOT_SUBSCRIBABLE: { name: 'TARGET_NOT_SUBSCRIBABLE', rsc: '5203', http: 403, coap: '4.03' },

    // 그룹을 만들거나 고칠 때 멤버의 리소스 타입을 읽을 권한이 없다(TS-0004 7.4.13.2.1 · 7.4.13.2.3). TS-0009 V3.5.0 은
    // 403. coap 은 원본 표(픽스처)의 값이다 — 예전에는 COAP_ONLY 에 있었다.
    RECEIVER_HAS_NO_PRIVILEGE:
        { name: 'RECEIVER_HAS_NO_PRIVILEGE', rsc: '5105', http: 403, coap: '4.03' },

    // ── 404 / 405 / 406 ──────────────────────────────────────────────────
    NOT_FOUND:             { name: 'NOT_FOUND',             rsc: '4004', http: 404, coap: '4.04' },
    // 대상에 닿을 수 없다 — remoteCSE 에 poa 가 없을 때(404-9). TS-0009 는 5103 을 404 로.
    // 예전에는 OPERATION_NOT_ALLOWED(405)로 나가 "메서드가 안 된다" 는 뜻이 됐다.
    TARGET_NOT_REACHABLE:  { name: 'TARGET_NOT_REACHABLE',  rsc: '5103', http: 404, coap: '4.04' },
    OPERATION_NOT_ALLOWED: { name: 'OPERATION_NOT_ALLOWED', rsc: '4005', http: 405, coap: '4.05' },
    NOT_ACCEPTABLE:        { name: 'NOT_ACCEPTABLE',        rsc: '5207', http: 406, coap: '4.06' },

    // ── 409 ──────────────────────────────────────────────────────────────
    // CONFLICT_OPERATION(4005/409)이 여기 있었다 — la/ol 에 POST·PUT, 예약어 rn, 미지원
    // 리소스가 썼다. 4005 는 405 이므로 OPERATION_NOT_ALLOWED 로 합쳤다(405-13~16, 예약어 rn 은 405-16).
    ALREADY_EXISTS:     { name: 'ALREADY_EXISTS',     rsc: '4105', http: 409, coap: '4.03' },
    // 팬아웃 순환(409-7) — 지나온 그룹 경로에 자기가 이미 있다. 원래는 같은 그룹 요청 식별자(X-M2M-GID)를
    // 다시 받은 CSE 의 코드다(TS-0001 10.2.7.1). 이 CSE 는 GID 대신 경로로 같은 일을 한다(fanout.js).
    // HTTP 409 는 TS-0009 V3.5.0 표의 409 묶음(4104 · 4105 · 4124 · 5106)이다. coap 은 원본 표(픽스처)의
    // 값이다 — 예전에는 COAP_ONLY 에 있었다.
    GROUP_REQUEST_IDENTIFIER_EXISTS:
        { name: 'GROUP_REQUEST_IDENTIFIER_EXISTS', rsc: '4104', http: 409, coap: '4.00' },
    // 같은 AE-ID 재등록은 403 가족이다(TS-0004 7.4.5.2.1, 2A 부터. TS-0009 는 403). 옛 4106/409 는
    // ORIGINATOR_HAS_NOT_REGISTERED — 뜻이 반대인 번호였다. 사유 키도 409-6 → 403-7.
    ORIGINATOR_HAS_ALREADY_REGISTERED:
        { name: 'ORIGINATOR_HAS_ALREADY_REGISTERED', rsc: '4117', http: 403, coap: null },
    // ONLINE 인 multimediaSession(46)의 osd·asd 를 OFFLINE 으로 바꾸지 않고 갱신하려 할 때(TS-0004 7.4.56.2.3).
    // 번호·HTTP 는 TS-0009 V3.3.1 의 매핑 표("5215 (SESSION_IS_ONLINE)" → 403)에서 확인했다.
    SESSION_IS_ONLINE:  { name: 'SESSION_IS_ONLINE',  rsc: '5215', http: 403, coap: null },
    // multimediaSession 을 만들 부모 AE 에 sessionCapabilities 가 없을 때(TS-0004 7.4.56.2.1).
    // 번호·HTTP 는 같은 TS-0009 V3.3.1 매핑 표("5214 (TARGET_HAS_NO_SESSION_CAPABILITY)" → 403).
    TARGET_HAS_NO_SESSION_CAPABILITY:
        { name: 'TARGET_HAS_NO_SESSION_CAPABILITY', rsc: '5214', http: 403, coap: null },

    // ── 413 ──────────────────────────────────────────────────────────────
    // oneM2M 에는 "본문이 너무 크다" 에 해당하는 rsc 가 없다. 그래서 rsc 는
    // BAD_REQUEST 와 같은 4000 이고 http 만 413 이다 — oneM2M 은 "잘못된 요청"
    // 이라고만 말할 수 있고, HTTP 는 왜 잘못됐는지까지 말할 수 있다.
    //
    // (http, rsc) 쌍은 유일하므로 아래 selfCheck 의 중복 검사를 통과한다. "한 rsc 는 한
    // http" 규칙의 **유일한 예외**다 — HTTP 가 oneM2M 보다 더 말할 수 있는 자리라서.
    //
    // coap 은 4.13(Request Entity Too Large)이 아니라 **4.00** 이다. CoAP 에
    // 그 코드가 있긴 하지만, 이 표의 불변식은 "같은 rsc 는 같은 coap" 이고
    // (test/rsc-catalog.test.js 가 강제한다) 4000 은 이미 4.00 에 묶여 있다.
    // 처음에 4.13 을 넣었다가 그 테스트에 걸렸다.
    //
    // 즉 "본문이 크다" 를 말할 수 있는 것은 HTTP 뿐이다. oneM2M 과 CoAP 은
    // "잘못된 요청" 까지만 말한다. 그것이 이 세 값이 갈리는 이유다.
    CONTENT_TOO_LARGE: { name: 'CONTENT_TOO_LARGE', rsc: '4000', http: 413, coap: '4.00' },

    // ── 415 ──────────────────────────────────────────────────────────────
    // 받지 않는 본문 형식(xml·cbor — 이 CSE 는 json 만 다룬다). TS-0004 7.3.2.1 "may be rejected with
    // UNSUPPORTED_MEDIA_TYPE", TS-0009 V3.3.1 매핑 4015 → 415. Release 3 맞추기 3단계(2026-12-16), 옛 400-64(4000).
    UNSUPPORTED_MEDIA_TYPE: { name: 'UNSUPPORTED_MEDIA_TYPE', rsc: '4015', http: 415, coap: null },

    // ── 423 / 500 / 501 ──────────────────────────────────────────────────
    LOCKED:                { name: 'LOCKED',                rsc: '4230', http: 423, coap: null },
    INTERNAL_SERVER_ERROR: { name: 'INTERNAL_SERVER_ERROR', rsc: '5000', http: 500, coap: '5.00' },
    SUBSCRIPTION_VERIFICATION_INITIATION_FAILED:
        { name: 'SUBSCRIPTION_VERIFICATION_INITIATION_FAILED', rsc: '5204', http: 500, coap: '5.00' },
    NOT_IMPLEMENTED:       { name: 'NOT_IMPLEMENTED',       rsc: '5001', http: 501, coap: '5.01' },
    // <request> 리소스가 없는 CSE 가 rt=1 을 거절하는 코드(TS-0004 7.3.2.2). TS-0009 는 501.
    // coap 은 원본 표(픽스처)의 값이다 — 예전에는 COAP_ONLY 에 있었다.
    NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED:
        { name: 'NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED', rsc: '5206', http: 501, coap: '5.00' }
};

// pxy_coap.js 의 표에는 있으나 이 서버가 실제로 내보내지 않는 rsc 들.
// 어디서도 생성되지 않으므로 죽은 매핑으로 보이지만, 확인 전까지 버리지 않는다.
// Task 5 에서 pxy_coap.js 를 카탈로그로 옮길 때 함께 판단한다.
var COAP_ONLY = {
    '4008': '4.04', '4101': '4.03', '4102': '4.00',
    '5106': '5.06', '5205': '4.03',
    '6003': '4.04', '6005': '4.04', '6011': '4.00', '6020': '5.00', '6021': '5.00', '6022': '4.00',
    '6023': '4.00', '6024': '4.00', '6025': '5.00', '6026': '5.00',
    '6028': '4.00', '6029': '4.00'
};

// (http, rsc) 쌍으로 카탈로그 항목을 찾는다. 기존 resultStatusCode 항목을
// 카탈로그에 붙일 때 썼다 — 그때는 rsc 만으로 4005 를 가릴 수 없었다(405/409 두 갈래).
// 지금은 CONTENT_TOO_LARGE(4000/413) 하나 때문에 쌍이 필요하다.
function byPair(http, rsc) {
    var want = String(http);
    for (var k in RSC) {
        if (Object.prototype.hasOwnProperty.call(RSC, k)) {
            if (RSC[k].rsc === String(rsc) && String(RSC[k].http) === want) { return RSC[k]; }
        }
    }
    return null;
}

// rsc 로 CoAP 코드를 찾는다. 없으면 null 을 돌려준다 (호출부가 폴백을 정한다).
function coapFor(rsc) {
    for (var k in RSC) {
        if (Object.prototype.hasOwnProperty.call(RSC, k)) {
            if (RSC[k].rsc === String(rsc)) { return RSC[k].coap; }
        }
    }
    return Object.prototype.hasOwnProperty.call(COAP_ONLY, String(rsc))
        ? COAP_ONLY[String(rsc)] : null;
}

// 카탈로그 자체 점검. 기동 시 1회 부르며, 실패해도 서버를 막지 않고 경고만 남긴다.
// 운영 배포에서 서버가 안 뜨는 것이 매핑 누락보다 위험하다.
function assertComplete() {
    var problems = [];
    Object.keys(RSC).forEach(function (k) {
        var e = RSC[k];
        if (e.name !== k) { problems.push(k + ': name 이 키와 다르다 (' + e.name + ')'); }
        if (!/^\d{4}$/.test(e.rsc)) { problems.push(k + ': rsc 형식이 아니다 (' + e.rsc + ')'); }
        if (typeof e.http !== 'number') { problems.push(k + ': http 가 number 가 아니다 (' + typeof e.http + ')'); }
        if (e.coap !== null && !/^\d\.\d\d$/.test(e.coap)) {
            problems.push(k + ': coap 형식이 아니다 (' + e.coap + ')');
        }
    });

    // (http, rsc) 쌍은 유일해야 한다. 겹치면 byPair 가 어느 쪽을 줄지 알 수 없다.
    var seen = {};
    Object.keys(RSC).forEach(function (k) {
        var p = RSC[k].http + '|' + RSC[k].rsc;
        if (seen[p]) { problems.push('(http,rsc) 중복: ' + p + ' -> ' + seen[p] + ', ' + k); }
        seen[p] = k;
    });

    return problems;
}

// CoAP 매핑이 없는 항목. 아래 toCoapCode 의 폴백이 걸리는 대상이다.
function missingCoap() {
    return Object.keys(RSC).filter(function (k) { return RSC[k].coap === null; });
}

// rsc -> CoAP 응답 코드. 절대 undefined 를 돌려주지 않는다.
//
// 예전에는 pxy_coap.js 가 자체 표를 조회해 매핑이 없으면 response.code 에
// undefined 를 넣었다. 카탈로그에 매핑이 있으면 그 값을, 없으면 rsc 첫 자리로
// 정한다.
//
// 폴백은 "이 코드의 규격상 CoAP 매핑이 이것이다" 라는 주장이 아니라, 클래스
// 단위의 거친 근사다. 규격 대조 없이 세부 매핑을 지어내지 않으려는 것이다.
// CoAP 바인딩은 쓰는 배포가 없고 삭제 예정이라 여기에 더 투자하지 않는다.
function toCoapCode(rsc) {
    var known = coapFor(rsc);
    if (known) { return known; }

    switch (String(rsc).charAt(0)) {
        case '1':  // 1xxx 는 논블로킹 접수 — oneM2M 에서 성공 계열이다
        case '2':
            return '2.05';
        case '4':
            return '4.00';
        default:   // 5xxx, 6xxx, 그 외
            return '5.00';
    }
}

module.exports = {
    RSC: RSC,
    COAP_ONLY: COAP_ONLY,
    byPair: byPair,
    coapFor: coapFor,
    toCoapCode: toCoapCode,
    assertComplete: assertComplete,
    missingCoap: missingCoap
};
