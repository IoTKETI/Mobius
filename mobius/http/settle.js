/**
 * 요청 하나의 정산기.
 *
 * 정산 = 응답을 보내고 connection.release() 를 하는 일. 라우트 하나에 이 일을
 * 하는 클로저가 열댓 개씩 흩어져 있었고, 전부 같은 다섯 줄이었다.
 *
 *     responder.response_result(request, response, '200', '2000', '', () => {
 *         connection.release();
 *         request = null;
 *         response = null;
 *     });
 *
 * app.js 에만 이 모양이 68곳이었다. 그중 54곳은 response_error_result 로
 * 완전히 같은 형태였다.
 *
 * ── request/response = null 은 어디로 갔나
 *
 * 그 두 줄은 라우트 클로저의 참조를 끊어 GC 를 돕자는 것이었는데, 안쪽
 * 콜백들이 같은 값을 따로 캡처하고 있어 실효가 크지 않았다. 대신 부작용이
 * 하나 있었다 — 정산이 두 번 일어나면 두 번째가 null 을 역참조해 워커가
 * 죽었고, **그 크래시가 이중 정산을 드러내는 유일한 신호**였다.
 *
 * 그 신호를 잃지 않으려고 두 번째 정산을 삼키지 않고 로그로 남긴다.
 * 워커는 죽지 않으면서 문제는 드러난다.
 *
 * ── 왜 release 를 여기서만 하나
 *
 * 반납이 한 곳으로 모이면 "응답은 했는데 반납을 빠뜨렸다" 가 구조적으로
 * 불가능해진다. 그 부류(정산 유실 -> 커넥션 고갈)를 여러 번 고쳤다.
 */

// 본문 모양은 코어(responder.body_of), 전송은 HTTP 쓰기(reply.respond)다
var responder = require('../responder');
var reply = require('./reply');
var RSC = require('../rsc').RSC;

/**
 * ── 옛 세 갈래(result / search / rcn3)는 어디로 갔나
 *
 * 2단계(2026-09-05) 전에는 lookup_* 이 **코드 문자열만** 돌려줬다 — '200' 은
 * 일반, '200-1' 은 discovery, '201-3' 은 rcn=3. 모양 정보가 코드에 인코딩되어
 * 라우트가 그것을 보고 settle.result / .search / .rcn3 중 하나를 골랐고,
 * 그것이 responder 의 세 함수 중 하나를 골랐다. 세 층을 관통하는 암묵 계약이었다.
 *
 * 이제 생산자(resource.create/retrieve/update/delete · fopt.check)가 결과
 * 객체 out 을 인자로 올리고, 정산은 done 하나다. 옛 갈래로 돌리던 이행기
 * 표(LEGACY)는 생산자가 하나씩 옮겨가며 줄이 빠졌고 10번에서 표째 지웠다.
 * 옛 코드를 주는 생산자가 남아 있었다면 on_error 로 500 이 나서 드러났을 것이다
 * — 골든이 그것을 확인했다.
 */

/**
 * 연산 결과(out)에 실린 응답 매개변수를 HTTP 헤더로 옮긴다(TS-0009) — 코어는 헤더를 모른다.
 *
 *   location       생성한 리소스의 주소(rt=3 일 때만 실린다)   → Content-Location
 *   cnst · cnot    discovery 결과가 잘렸을 때 contentStatus · contentOffset → X-M2M-CTS · X-M2M-CTO
 *   partial_scope  lbl 로 찾으며 ty 를 안 주어 cin 을 뺐을 때 'ty!=4'(이 CSE 의 헤더) → X-M2M-Partial-Scope
 *
 * 하나도 없으면 null — 추가 헤더가 없다. rt=2 면 이 헤더가 알림(m2m:rsp)의 cnst · cnot 가 된다(reply.send →
 * request.deliver). test/settle-done.test.js · test/core-binding-boundary.test.js
 */
function out_headers(out) {
    var h = null;
    function put(name, v) {
        if (v === undefined || v === null) { return; }
        h = h || {};
        h[name] = v;
    }
    put('Content-Location', out.location);
    put('X-M2M-CTS', out.cnst);
    put('X-M2M-CTO', out.cnot);
    put('X-M2M-Partial-Scope', out.partial_scope);
    return h;
}
exports.out_headers = out_headers;

/**
 * @param request
 * @param response
 * @param connection  db.getConnection 이 준 커넥션. 못 빌린 경로에서는 null 을
 *                    넘긴다 — 반납할 것이 없다는 뜻이고, 응답만 보낸다.
 * @param on_error    사유 코드로 에러 응답을 보내는 함수
 *                    (mobius/http/routes.js 의 response_error_result). 그 함수가 reason 카탈로그와
 *                    reply.respond 를 엮고 있어 여기서 직접 만들지 않는다.
 */
exports.make = function (request, response, connection, on_error, release) {
    var settled = false;

    // 반납하는 법을 **주입받는다.** 이 모듈이 db_action 을 require 하면
    // 파사드를 우회하는 파일이 하나 늘고, test/db-adapter-contract.test.js 가
    // 그 수를 세고 있다. 정산기는 "반납한다" 만 알면 되고 "무엇으로 반납하는지"
    // 는 몰라야 한다 — 그게 백엔드를 바꿔 끼울 수 있게 하는 조건이다.
    //
    // 기본값은 지금과 같은 덕타이핑이다. 인자를 안 주는 호출부(테스트 포함)가
    // 그대로 돈다.
    release = release || function (c) {
        if (c && typeof c.release === 'function') { c.release(); }
    };

    function claim(what) {
        if (settled) {
            // 어디서 두 번째로 정산하려 했는지가 유일한 단서다.
            var where = (new Error().stack || '').split('\n').slice(2, 5).join('\n');
            console.error('[settle] 이미 정산된 요청을 또 정산하려 했다 (' + what + ')\n' + where);
            return false;
        }
        settled = true;
        return true;
    }

    // 반납은 한 번이다 — 일찍 반납한(release_now) 요청이 응답 뒤에 또 반납하면 그 사이 남이 빌린
    // 커넥션을 풀에 돌려 빼앗는다(mobius/db/mysql.js 의 once 주석과 같은 부류).
    var released = false;
    function finish() {
        if (connection && !released) {
            released = true;
            release(connection);
        }
    }

    var api = {
        /**
         * 연산 결과로 정산한다 — 2단계의 단일 진입점.
         *
         *   done(code)        실패. 사유 코드로 에러 응답 (error 와 같다)
         *   done(null, out)   성공. out = { rsc, shape, rootnm, body }
         *                     rsc 는 rsc.js 카탈로그 이름('CREATED'), shape 는
         *                     shape.js 의 네 모양 이름. 본문이 **인자**로 온다 —
         *                     request.resourceObj 에 숨지 않는다.
         *
         * out 이 잘못됐으면(모르는 rsc·shape, 본문 조립이 던짐) **던지지 않고**
         * 500 으로 낸다. 응답 전에 던지면 반납을 못 하고 backstop 이 워커를
         * 죽인다 — 프로그래밍 오류를 요청 하나의 500 으로 가두는 것이다.
         */
        done: function (code, out) {
            if (out) {
                if (!claim('done ' + out.rsc)) { return; }
                var c = Object.prototype.hasOwnProperty.call(RSC, out.rsc) ? RSC[out.rsc] : null;
                var body;
                try {
                    if (!c) { throw new TypeError('unknown rsc ' + JSON.stringify(out.rsc)); }
                    body = responder.body_of(out, request.query.rcn);
                }
                catch (e) {
                    console.error('[settle] done: ' + e.message);
                    on_error(request, response, '500-8', finish);
                    return;
                }
                reply.respond(request, response, { status: c.http, rsc: c.rsc, body: body, headers: out_headers(out) }, finish);
                return;
            }
            api.error(code);
        },

        /** 사유 코드로 에러 응답. app.js 에서 가장 흔한 정산이다. */
        error: function (code) {
            if (!claim('error ' + code)) { return; }
            on_error(request, response, code, finish);
        },

        /**
         * 위 형태에 안 맞는 응답을 직접 보낸다 (원격 CSE 포워딩 결과 등).
         * fn 이 응답을 보내고 나면 반납한다.
         */
        raw: function (what, fn) {
            if (!claim('raw ' + what)) { return; }
            fn();
            finish();
        },

        /**
         * 응답 전에 커넥션만 먼저 반납한다 — DB 일을 마친 뒤 오래 기다리는 요청(fanOutPoint 가 멤버
         * 응답을 기다린다, fopt.check)이 그동안 풀을 묶지 않게. 응답과 정산은 그대로 done/error 가 한다.
         *
         * request.db_connection 도 뗀다. 반납한 커넥션은 풀이 곧 남에게 주므로, 그 뒤에 실수로 쓰면 남의
         * 요청 커넥션에 질의한다 — null 이면 그 자리에서 오류로 드러난다. this 를 쓰지 않는다(함수째 넘긴다).
         * test/fopt-early-release.test.js
         */
        release_now: function () {
            if (!connection || released) { return; }
            finish();
            request.db_connection = null;
        },

        /** 이미 정산됐는가. 테스트와 진단용. */
        isSettled: function () { return settled; }
    };
    return api;
};
