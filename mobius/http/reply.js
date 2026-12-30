'use strict';
/**
 * HTTP 응답 쓰기 — 헤더 · 상태 · 본문을 Express 응답에 싣는 유일한 자리다(바인딩).
 *
 * mobius/responder.js 에 있던 apply_headers · send · respond 를 글자 그대로 옮겼다(2026-12-24, 3단계 구조 개편 4번).
 * 코어(resource · 타입 빌더 · security · responder 의 본문 모양)는 응답 객체를 받지 않는다 — 연산 결과(out)와
 * 사유 코드만 올리고, 그것을 HTTP 로 내는 것은 이 파일과 정산기(mobius/http/settle.js)다.
 * test/core-binding-boundary.test.js
 */

/**
 * 응답 헤더를 세우고 이 응답의 직렬화 형식을 정한다.
 *
 * 이 일을 하는 코드가 다섯 벌 있었다 — response_result 의 진입부와 그 안의
 * rt=3 분기, response_rcn3_result, search_result, sendError. 복붙으로 늘어난
 * 것인데 이미 세 갈래로 갈려 있었다.
 *
 *   Accept 에코        response_result / sendError 만 했다. discovery 와
 *                      rcn=3 은 안 했다. 같은 서버가 요청 경로에 따라 다르게
 *                      답하고 있었다.
 *   Accept 없을 때     response_result / sendError 는 Content-Type 을 아예
 *                      안 세웠고, 나머지 셋은 json 으로 명시했다.
 *   헤더 이름          'X-M2M-RI' 리터럴, chk 소문자, chk.toUpperCase() 세 가지.
 *                      전선에서는 같지만 소스가 셋으로 갈려 있었다.
 *
 * ── Accept 에코를 없앤 이유 ─────────────────────────────────────────
 * Accept 는 HTTP 의 **요청** 헤더다. 응답에 되돌려주라는 조항이 oneM2M HTTP
 * 바인딩에도 없다. 다섯 중 둘만 하고 있었으니 어느 쪽이든 통일해야 했고,
 * 규격에 없는 쪽을 뺐다.
 *
 * ── 응답은 언제나 json 이다. Accept 를 보지 않는다 ─────────────────
 * 이 CSE 는 json 만 만든다. 그러니 무엇을 요구받든 json 으로 답한다.
 *
 * 예전에는 `accept.includes('xml')` 로 형식을 정했는데, 부분 문자열 검사라
 * 두 가지가 어긋나 있었다. 실측한 그대로다:
 *
 *   Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*&#47;*;q=0.8
 *     -> XML. **브라우저로 Mobius 를 열면 XML 이 나왔다.**
 *             application/xhtml+xml 의 'xml' 에 걸린 것이다.
 *   Accept: application/json, application/xml
 *     -> XML. json 을 먼저 적었는데도 그렇다. 순서도 q값도 보지 않았다.
 *   Accept: application/cbor
 *     -> 헤더는 application/cbor 인데 본문은 JSON 이었다.
 *
 * 이것을 "Accept 를 제대로 파싱한다" 로 고칠 수도 있었지만, json 만 만드는
 * 서버에는 협상할 것이 없다. 분기를 지우는 쪽이 같은 결과를 더 적은 코드로
 * 낸다. 클라이언트가 xml 을 요구해도 json 을 준다 — 물어봤을 뿐이고 우리는
 * 그것을 만들지 않는다.
 *
 * 요청 **본문**이 xml/cbor 인 것은 다른 이야기다. 그쪽은 보낸 사람이 명확히
 * 정한 것이므로 진입 관문에서 400 으로 거절한다.
 *
 * Content-Type 은 언제나 명시한다. 예전에 sendError 는 안 세워서 JSON 본문을
 * Content-Type 없이 내보내고 있었다.
 */
function apply_headers(request, response, rsc) {
    var h = request.headers || {};

    if (Object.prototype.hasOwnProperty.call(h, 'x-m2m-ri'))  { response.header('X-M2M-RI',  h['x-m2m-ri']); }
    // rvi 는 "이 응답이 따르는 판"이다(TS-0001 8.1.3) — 요청 값을 되돌려 주지 않고 CSE 의 판을 낸다.
    // 상대가 Release 1 이면 빼라고 하지만(같은 절 NOTE 2) rvi 로 가르지 않는다(사용자 결정 2026-12-15).
    // 값은 conf_load 가 언제나 세운다. 전역을 읽어 두는 것은 세우지 않은 호출(시험)에서 던지지 않게 — 응답 도중에
    // 던지면 커넥션 반납도 못 한다.
    if (global.uservi) { response.header('X-M2M-RVI', global.uservi); }
    if (Object.prototype.hasOwnProperty.call(h, 'locale'))    { response.header('Locale',    h['locale']); }

    // 여기 `request.usebodytype = 'json'` 이 있었다. **지웠다** (2026-09-03).
    // 응답을 만드는 함수가 **요청** 객체를 고칠 이유가 없었고, 그 값을 읽는
    // 코드도 없었다. 형식은 아래 Content-Type 한 줄로 정해진다.
    response.header('Content-Type', 'application/json');
    response.header('X-M2M-RSC', rsc);
}

// ── 배출구 ─────────────────────────────────────────────────────────────
//
// **응답 바이트가 전선에 실리는 자리는 이 파일에서 send() 하나다.**
//
// 예전에는 세 응답 함수와 sendError 가 각자 apply_headers 를 자기 조건으로
// 부르고(무조건 2 · rt==3 게이트 2) 각자 response.status().end() 를 했다 —
// 여섯 자리. 위치 인자 여섯 개짜리 시그니처라 한 칸만 밀려도 rsc 자리에
// 객체가 가서 `X-M2M-RSC: [object Object]` 가 나갔고, callback 자리에
// 문자열이 가서 워커가 죽었다. 이 저장소에서 두 번 일어났다.
//
// 이제 respond() 가 **이름 있는 필드**로 받는다. 위치가 없으니 밀림이 성립
// 하지 않는다. 그리고 send() 가 rsc 와 status 를 검사해서, 잘못된 것이 오면
// **던지지 않고** 500 으로 내보낸다 — 응답 도중에 던지면 커넥션 반납도
// 못 하기 때문이다. 차분 하네스의 hdr/rsc-object(옛: [object Object] 가
// 전선에) 와 hdr/status-garbage(옛: ERR_HTTP_INVALID_STATUS_CODE 로 워커
// 사망)가 그 두 경우를 '의도된 차이' 로 못박는다.

/**
 * 전송. 이 파일에서 response.status().end() 를 부르는 유일한 자리.
 *
 * @param status   HTTP 상태. '200' 같은 문자열도 받는다 (parseInt)
 * @param rsc      X-M2M-RSC 에 실릴 네 자리 문자열
 * @param body     JSON 으로 직렬화할 객체. null 이면 빈 본문
 * @param headers  apply_headers 뒤에 얹을 추가 헤더 (없으면 null)
 * @param done     전송 뒤 부른다. settle 이 여기서 커넥션을 반납한다
 */
function send(request, response, status, rsc, body, headers, done) {
    var st = parseInt(status, 10);

    if (!/^\d{4}$/.test(String(rsc)) || !(st >= 100 && st <= 599)) {
        console.error('[respond] 잘못된 응답 명세: status=' + status + ' rsc=' + rsc +
                      ' (' + request.method + ' ' + request.url + ')');
        st = 500;
        rsc = '5000';
        body = { 'm2m:dbg': 'internal error' };
        headers = null;
    }

    // rt=2 — 확인 응답은 이미 나갔다. 결과는 응답이 아니라 Notify 로 간다(mobius/nonblocking.js).
    // 추가 헤더도 넘긴다 — discovery 의 X-M2M-CTS · CTO 가 m2m:rsp 의 cnst · cnot 가 된다.
    // 반납(done)은 블로킹과 같이 부른다.
    if (typeof request.deliver === 'function') {
        request.deliver(rsc, body, headers);
        done();
        return;
    }

    apply_headers(request, response, rsc);
    if (headers) {
        Object.keys(headers).forEach(function (k) { response.header(k, headers[k]); });
    }
    response.status(st).end(body == null ? '' : JSON.stringify(body));
    done();
}

/**
 * 공개 배출구.
 *
 *   respond(request, response, { code, dbg, detail }, done)          에러
 *   respond(request, response, { status, rsc, body, headers }, done) 성공
 *
 * code 는 rsc.js 카탈로그 객체다(reason.js 의 code 필드). 그것이 오면
 * status·rsc·본문을 카탈로그가 정한다 — 이 형태는 예전부터 있었고 호출부
 * 5곳(app.js 3 · body.js 1 · 시험 1)이 한 글자도 안 바뀌었다. 에러 경로의
 * 부수효과(request.query.rt = 3, detail 로그)도 그대로다.
 */
exports.respond = function (request, response, spec, done) {
    if (spec.code) {
        var code = spec.code;
        if (spec.detail) {
            console.error('[' + (code && code.name ? code.name : '?') + '] ' + spec.detail);
        }
        // 옛 sendError 가 하던 것. 논블로킹 흔적이지만 응답에 안 나타나므로
        // 바꾸지 않는다 — 하네스가 queryAfter 로 이 부수효과까지 본다.
        request.query.rt = 3;
        send(request, response, code.http, code.rsc, { 'm2m:dbg': spec.dbg }, null, done);
        return;
    }
    send(request, response, spec.status, spec.rsc, spec.body, spec.headers, done);
};

/**
 * rt=2 의 확인 응답(1002, HTTP 202, 본문 없음 — TS-0004 7.3.2.2).
 *
 * 정산 전에 따로 나가는 응답이라 정산기(settle.done)를 거칠 수 없다 — 정산기는 한 번만 보내고 그 자리에서
 * 커넥션을 반납한다. 연산 결과는 정산기를 거쳐 send 의 request.deliver 로 간다(mobius/nonblocking.js).
 * 라우트가 성공 spec 을 직접 쓰지 않게 여기에 둔다(test/core-invariants · test/responder-exit).
 * 부르는 곳은 mobius/http/routes.js 의 accept_nonblocking 이 nonblocking.accept 에 넘기는 deps.ack 하나다.
 */
exports.ack = function (request, response) {
    exports.respond(request, response, { status: 202, rsc: '1002', body: null }, function () {});
};
