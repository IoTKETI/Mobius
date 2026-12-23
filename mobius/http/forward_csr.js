// 원격 CSE 로 넘기기 — app.js 에서 옮겼다(2026-12-24, 구조 개편 2번).
//
// 대상 주소의 첫 조각이 csr 의 rn 이면 forward_to_csr 가 그 CSE 의 poa 로 요청을 그대로 보내고 응답을
// 돌려준다. 나가는 헤더는 relay_headers 가 고르고 Accept 는 outbound_headers 가 json 으로 고정한다.

// 응답·커넥션 반납을 하는 콜백을 한 번만 통과시킨다
var once = require('../once');

// 아웃바운드 요청 타임아웃 (D16)
var outbound = require('../outbound');

var util = require('util');

var body = require('../body');
var db_sql = require('../sql_action');
var http = require('http');
var poa_util = require('../poa');
var url = require('url');

exports.forward_to_csr = forward_to_csr;

/**
 * 대상이 이 CSE 밑에 없다(get_target_url 이 301-1) — remoteCSE 로 넘긴다.
 *
 * check_csr 이 csr 의 poa 로 요청을 흘려보내고 응답을 response.body /
 * response.statusCode 에 실어 '301-2' 를 준다. 그것을 settle.raw 로 그대로
 * 내보낸다 — responder 모양이 아니라서(상류가 만든 본문) 정산기의 유일한
 * 인정된 우회다. 네 라우트에 이 12줄이 글자까지 같게 있었다. 3단계 11번.
 */
function forward_to_csr(request, response, settle) {
    check_csr(request, response, (code) => {
        if (code === '301-2') {
            settle.raw('csr forward', function () {
                response.status(response.statusCode).end(response.body);
            });
        }
        else {
            settle.error(code);
        }
    });
}

/**
 * 상류(원격 CSE)로 나가는 요청의 헤더를 다듬는다.
 *
 * check_csr -> forward_http 가 **클라이언트의 헤더를 그대로** 상류에 넘긴다.
 * 거기에는 클라이언트의 Accept 도 들어 있다. (AE 알림 중계 경로 check_ae_notify ->
 * notify_http 도 같았는데 2026-09-06 에 지웠다.)
 *
 * 그런데 이 CSE 는 json 만 읽고 json 만 만든다 — xml/cbor 처리를 전부
 * 걷어냈다. 클라이언트가 `Accept: application/xml` 을 보냈다고 상류에
 * 그것을 그대로 물어보면, 돌아온 xml 을 우리가 다룰 방법이 없다.
 *
 * **우리가 감당할 수 있는 것을 묻는다.**
 */
// app.js 의 지역 함수였던 것을 mobius/outbound_headers.js 로 뺐다 —
// fopt.js 도 같은 규칙이 필요해서다. 머리말은 그 파일에 있다.
var outbound_headers = require('../outbound_headers');

/**
 * 상류 응답의 헤더를 우리 응답으로 옮긴다.
 *
 * ── Content-Type 만 다르게 다룬다 ───────────────────────────────────────
 * 예전에는 상류가 준 Content-Type 을 그대로 복사했다. 이 경로(csr forward —
 * 한때 ae notify 도)는 settle.raw 를 지나 responder.apply_headers 를 **우회**
 * 하므로, "응답은 언제나 json" 이라는 선언이 여기서는 안 걸렸다. 상류가 xml 을
 * 주면 그것이 그대로 우리 응답으로 나갔다.
 *
 * 선택지가 셋이었다:
 *   그대로 복사   정직하지만 **우리가 xml 을 내보낸 것**이 된다
 *   json 이라 붙임 더 나쁘다 — 내용과 이름이 어긋난다
 *   흘려보내지 않음  <- 이것을 고른다
 *
 * 상류가 json 이 아닌 것을 주면 그 응답을 만들어 줄 방법이 없다. 끊는다.
 * 나가는 요청에 Accept: application/json 을 붙이므로 규격을 지키는 상류라면
 * 여기 걸리지 않는다. 걸리면 상류가 그것을 무시한 것이고, 그 사실이
 * 로그에 남아야 한다.
 *
 * @returns true 면 옮겼다. false 면 옮기지 않았고 호출자가 오류로 끝내야 한다.
 */
var RELAY_JSON_OK = /^(application|text)\/(.*\+)?json\b/;

function relay_headers(response, res, label) {
    var ct = res.headers['content-type'];

    if (ct) {
        var mime = String(ct).split(';')[0].trim().toLowerCase();
        if (!RELAY_JSON_OK.test(mime)) {
            console.error('[' + label + '] 상류가 json 이 아닌 것을 보냈다: ' + mime +
                          ' — 흘려보내지 않는다');
            return false;
        }
        response.header('Content-Type', ct);
    }
    // Content-Type 이 아예 없으면 본문도 없다고 보고 그대로 진행한다.
    // 있는데 형식이 안 맞는 경우만 끊는다.

    // 받는 이름은 소문자(node 가 그렇게 준다), 내보내는 이름은 표기 그대로.
    // 재조립하지 않고 표로 둔다 — HTTP 헤더는 대소문자를 안 가리지만,
    // 로그와 골든 하네스에 찍히는 이름이 예전과 달라지면 대조가 어긋난다.
    var RELAY = {
        'x-m2m-ri':         'X-M2M-RI',
        'x-m2m-rvi':        'X-M2M-RVI',
        'x-m2m-rsc':        'X-M2M-RSC',
        'content-location': 'Content-Location'
    };
    Object.keys(RELAY).forEach(function (k) {
        if (res.headers[k]) { response.header(RELAY[k], res.headers[k]); }
    });
    return true;
}

function check_csr(request, response, callback) {
    // 이 콜백은 응답 전송과 커넥션 반납을 함께 하고, 그 뒤 request/response 를
    // null 로 비운다. 두 번 불리면 워커가 죽는다. 원인은 아래에서 없앴지만,
    // 다시 생겨도 워커까지 가지 않게 한 번만 통과시킨다.
    callback = once(callback, 'check_csr');

    var ri = util.format('/%s/%s', usecsebase, url.parse(request.absolute_url).pathname.split('/')[1]);
    console.log('[check_csr] : ' + ri);
    db_sql.select_csr(request.db_connection, ri, (err, result_csr) => {
        if (!err) {
            if (result_csr.length == 1) {
                var point = {};
                point.forwardcbname = result_csr[0].cb.replace('/', '');

                // poa 는 DB 에 저장된 값이다. 깨져 있으면 여기서 던져 워커가 죽었다.
                var poa_arr = poa_util.parse(result_csr[0].poa, '[check_csr] ' + ri);
                if (poa_arr === null) {
                    result_csr = null;
                    callback('500-1');
                    return;
                }

                // poa 는 접속점 후보 목록이다. 예전에는 전부 순회하며 매번 콜백을
                // 불러, 2개 이상이면 두 번째 호출이 null 이 된 response 를 만졌다.
                // 이제 쓸 수 있는 첫 http poa 하나만 고른다.
                var chosen = null;
                var saw_mqtt = false;
                for (var i = 0; i < poa_arr.length; i++) {
                    var poa = url.parse(poa_arr[i]);
                    if (poa.protocol == 'http:') {
                        chosen = poa;
                        break;
                    }
                    else if (poa.protocol == 'mqtt:') {
                        saw_mqtt = true;
                    }
                }

                if (chosen === null) {
                    // poa 가 비어 있으면 예전에는 루프가 0회 돌아 콜백이 아예
                    // 불리지 않았다 — 요청이 매달리고 커넥션도 반납되지 않았다.
                    // poa 는 미지정 시 [] 가 기본값이라 드문 상황이 아니었다.
                    var why;
                    if (poa_arr.length === 0) {
                        console.log('[check_csr] poa 가 비어 있어 포워딩할 곳이 없다: ' + ri);
                        why = '404-9';    // TARGET_NOT_REACHABLE — 옛 301-5(405)
                    }
                    else if (saw_mqtt) {
                        console.log('forwarding with mqtt is not supported');
                        why = '501-3';    // NOT_IMPLEMENTED — 옛 301-3(405)
                    }
                    else {
                        console.log('protocol in poa of csr is not supported');
                        why = '501-4';    // NOT_IMPLEMENTED — 옛 301-4(405)
                    }
                    result_csr = null;
                    callback(why);
                    return;
                }

                point.forwardcbhost = chosen.hostname;
                point.forwardcbport = chosen.port;
                result_csr = null;

                console.log('csebase forwarding to ' + point.forwardcbname);

                // Accept 를 json 으로 바꿔 보낸다. outbound_headers 참조.
                forward_http(point.forwardcbhost, point.forwardcbport, request.url, request.method, outbound_headers(request.headers), request.body, (code, _res) => {
                    if (code === '200') {
                        // 예전에는 JSON.parse(JSON.stringify(_res)) 였다. _res 는
                        // http.IncomingMessage 이고 socket -> _httpMessage -> agent 로
                        // 자기 자신에게 돌아오는 순환 참조를 갖는다. 그래서 stringify 가
                        // *언제나* TypeError 를 던졌고, 원격이 정상 응답할 때마다
                        // 워커가 죽었다 — 포워딩 성공 경로는 한 번도 동작한 적이 없다.
                        //
                        //   TypeError: Converting circular structure to JSON
                        //       --> starting at object with constructor 'Socket'
                        //
                        // 쓰는 것은 헤더 몇 개와 body, statusCode 뿐이라 그것만 옮긴다.
                        var res = {
                            headers: _res.headers || {},
                            body: _res.body,
                            statusCode: _res.statusCode
                        };
                        _res = null;

                        // 상류가 json 이 아닌 것을 주면 흘려보내지 않는다.
                        // 이 경로는 settle.raw 로 응답을 직접 내보내므로
                        // responder.apply_headers 를 거치지 않는다 — "응답은
                        // 언제나 json" 이 여기서는 안 걸린다.
                        if (!relay_headers(response, res, 'csr forward')) {
                            callback('500-7');
                            return;
                        }

                        response.body = res.body;
                        response.statusCode = res.statusCode;

                        callback('301-2');
                    }
                    else {
                        callback(code);
                    }
                });
            }
            else {
                result_csr = null;
                callback('404-3');
            }
        }
        else {
            // db_action.getResult 는 에러일 때 callback(true, err) 로 부른다.
            // 즉 에러 객체는 두 번째 인자에 온다. 시그니처를 그대로 둔다.
            console.log('[check_csr] query error: ' + result_csr.message);
            callback('404-3');
        }
    });
}

function forward_http(forwardcbhost, forwardcbport, f_url, f_method, f_headers, f_body, callback) {
    var options = {
        hostname: forwardcbhost,
        port: forwardcbport,
        path: f_url,
        method: f_method,
        headers: f_headers
    };

    var req = http.request(options, (res) => {
        body.read(res, (err, fullBody) => {
            if (err) {
                console.error('[forward_http] 원격 응답을 받지 못했다: ' + err.message);
                callback('404-10');   // 상류 무응답 — TARGET_NOT_REACHABLE (옛 404-7 은 AE 알림 중계의 사유였다)
                return;
            }
            res.body = fullBody;

            // 예전에는 여기서 res.headers 객체와 res.body 를 통째로 찍었다.
            // 두 가지가 문제였다:
            //
            //   본문 덤프  CLAUDE.md 가 금지한다 — 요청마다 응답 본문을 찍으면
            //              운영 로그가 밀려 장애 분석이 불가능해진다
            //   헤더 덤프  X-M2M-Origin 이 그대로 남는다. 그 값이
            //              수퍼유저(모든 ACP 를 건너뛰는 마스터 키)일 수 있다
            //
            // 진단에 필요한 것만 남긴다.
            console.log('[forward_http] ' + res.statusCode + '  ' + fullBody.length + '자  ' + f_url);

            callback('200', res);
        });
    });

    // 응답이 오지 않으면 요청을 끊는다. 파기하면 아래 error 핸들러가 뒷정리를 한다.
    outbound.arm(req, 'csr forward');
    req.on('error', (e) => {
        console.log('[forward_http] problem with request: ' + e.message);

        callback('404-3');
    });

    // 셋 다 걷어냈다. 본문 덤프는 위와 같은 이유이고, `console.log(f_headers)`
    // 는 더 나쁘다 — 그 안에 **X-M2M-Origin 이 평문으로 남는다.** 그 값이
    // 수퍼유저(모든 ACP 검사를 건너뛰는 마스터 키)일 수 있다.
    //
    // 이 함수의 **응답** 쪽 헤더 덤프는 앞서 같은 이유로 걷어냈는데
    // 나가는 쪽을 놓쳤다.
    console.log('[forward_http] -----> ' + f_method + ' ' + f_url +
                '  ' + (f_body ? f_body.length : 0) + '자');

    // write data to request body
    if ((f_method.toLowerCase() == 'get') || (f_method.toLowerCase() == 'delete')) {
        req.write('');
    }
    else {
        req.write(f_body);
    }
    req.end();
}
