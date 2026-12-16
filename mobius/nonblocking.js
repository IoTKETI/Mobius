'use strict';
/**
 * rt=2(nonBlockingRequestAsynch) — 받아서 확인 응답을 내고, 처리한 결과를 Notify 로 알린다.
 *
 *   확인 응답  <request>(17)를 지원하지 않는 CSE 는 받을 수 있는 요청에 참조 없는 확인 응답을 낸다
 *             (TS-0004 V3.11.2 7.3.2.2). 1002 ACCEPTED_NONBLOCKING_ASYNC, HTTP 202, 본문 없음
 *   결과       연산이 끝나면 m2m:rsp(responsePrimitive)를 Notify 한다(7.5.1.2.5). From 은 이 CSE(sgn_man 이
 *             X-M2M-Origin 에 usecseid 를 싣는다). rtu 의 각 항목에 하나씩, 비어 있으면 보내지 않는다
 *   rtu        HTTP 는 X-M2M-RTU 헤더 — notificationURI 목록을 '&' 로 잇는다(TS-0009 V3.5.0 6.4.11)
 *
 * **rtu 가 없는 rt=2 는 지원하지 않는다** — app.js 의 accept_nonblocking 이 확인 응답 대신 501-7 로 끝낸다
 * (사용자 결정 2026-12-16). 원문은 결과를 Originator 에게 보내라고 하지만 그 주소는 등록 때 검증하지 않은
 * poa 이고, rt=2 AE 등록이면 그 AE 가 아직 없다. 그래서 이 파일에 Originator 에게 보내는 갈래는 없다.
 *
 * "받을 수 있는 요청" 은 app.js 의 run_operation 에 닿은 요청(헤더·본문 형식·대상 존재·(fu, rcn) 게이트를
 * 지났다)과 run_fanout 의 그룹·권한·본문 검사를 지난 요청이다. 그 앞에서 막힌 요청은 블로킹과 같이 바로 에러로
 * 답한다. 대상이 원격 CSE 면 이 CSE 를 거치지 않고 그대로 전달한다(forward_to_csr) — 확인 응답과 결과 알림은
 * 그 CSE 의 일이다.
 *
 * rtu 의 ID 형 항목(AE-ID 등)은 그 리소스의 poa 로 푼다(nu_resolve — 구독 nu 와 같다). 요청자가 적은 곳이다.
 * **확인 응답 전에** 푼다 — 그때는 요청의 커넥션이 살아 있고, 결과를 낼 때는 정산기가 곧 반납한다.
 *
 * 연산은 응답 대역(sink)에 쓴다. 확인 응답을 보낸 뒤라 진짜 응답에 헤더를 걸면 던진다 — discovery 가 거는
 * X-M2M-CTS·CTO 가 그렇다. 대역이 그 둘을 받아 m2m:rsp 의 cnst·cnot 로 옮긴다. 결과 본문은 응답 배출구
 * (responder.send)가 request.deliver 로 넘긴다 — 정산기·커넥션 반납은 블로킹과 같은 길이다.
 *
 * 발송은 구독 알림과 같은 fire-and-forget 이다(sgn_man.post) — 재시도·실패 기록이 없다. 로그는 "[noti]" 줄에
 * sub=rt2:<원래 rqi> 로 남는다.
 *
 * Release 3 맞추기 3단계(2026-12-16). fanOutPoint(/fopt)도 이 길을 탄다 — 멤버 응답을 모은 결과를 알린다.
 */

var short_ri = require('./short_ri');

/**
 * @param rtu  X-M2M-RTU 헤더 값
 * @returns {string[]|null}  null 이면 "rtu 가 없다 — app.js 가 501-7", [] 이면 "보내지 않는다"
 */
exports.targets = function (rtu) {
    if (rtu === undefined || rtu === null) { return null; }
    return String(rtu).split('&').map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
};

/**
 * 결과를 m2m:rsp 로. to(Originator)는 싣지 않는다 — 선택 항목이고, 수퍼유저 값이 알림 수신처로 나갈 수 있다.
 *
 * @param rsc      네 자리 결과 코드(문자열)
 * @param body     응답 본문(없으면 null)
 * @param headers  대역 응답에 걸린 헤더 — X-M2M-CTS·CTO 만 본다
 */
exports.primitive = function (request, rsc, body, headers) {
    var rsp = { rsc: parseInt(rsc, 10), rqi: request.headers['x-m2m-ri'] };
    if (body !== null && body !== undefined) { rsp.pc = body; }
    rsp.fr = global.usecseid;
    if (global.uservi) { rsp.rvi = global.uservi; }
    if (headers && headers['X-M2M-CTS'] !== undefined) { rsp.cnst = parseInt(headers['X-M2M-CTS'], 10); }
    if (headers && headers['X-M2M-CTO'] !== undefined) { rsp.cnot = parseInt(headers['X-M2M-CTO'], 10); }
    return { 'm2m:rsp': rsp };
};

/**
 * @param request   rt=2 요청(대상·게이트를 지났고, X-M2M-RTU 가 있다 — 없으면 app.js 가 501-7 로 끝냈다)
 * @param response  진짜 응답 — 확인 응답만 여기로 나간다
 * @param run       run(sink) — 연산을 대역 응답으로 돌린다. 결과는 배출구가 request.deliver 로 넘긴다
 * @param deps      { resolve, respond, post } — nu_resolve.resolve · responder.respond · sgn_man.post (시험이 갈아 끼운다)
 */
exports.accept = function (request, response, run, deps) {
    var rqi = request.headers['x-m2m-ri'];
    var tag = 'rt2:' + rqi;
    // rtu 가 없으면 보낼 곳이 없다 — Originator 에게 보내지 않는다(위 머리말). app.js 가 먼저 거절하므로
    // 여기 오지 않지만, 와도 확인 응답만 내고 아무 데도 보내지 않는다.
    var list = exports.targets(request.headers['x-m2m-rtu']) || [];

    if (list.length === 0) { go([]); return; }
    deps.resolve(request.db_connection, list, tag, go);

    function go(urls) {
        deps.respond(request, response, { status: 202, rsc: '1002', body: null }, function () {});

        var captured = {};
        var sink = {
            header: function (k, v) { captured[k] = v; return sink; },
            setHeader: function (k, v) { captured[k] = v; return sink; },
            status: function () { return sink; },
            end: function () { return sink; }
        };
        request.deliver = function (rsc, body) {
            var s = JSON.stringify(exports.primitive(request, rsc, body, captured));
            urls.forEach(function (u) {
                deps.post(u, short_ri.generate('rsp-'), s, tag);
            });
        };
        run(sink);
    }
};
