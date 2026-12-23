// HTTP 라우트와 연산 흐름 — app.js 에서 옮겼다(2026-12-24, 구조 개편 2번).
//
// install(app) 이 json 관문과 네 라우트(POST · GET · PUT · DELETE)를 건다. 라우트는 with_connection(커넥션 ·
// 정산기) → 메서드별 관문(request_check) → run_operation(대상 조회 · lookup_*) 순서이고, 팬아웃은
// run_fanout, 원격 CSE 는 forward_csr 이다. app.js 는 기동 때 install 을 한 번 부른다 — 미들웨어 순서는
// app.js 의 cors · morgan 뒤다.

var RSC = require('../rsc').RSC;

// 부모·자식 타입 표 — lookup_create 가 묻는다(403-2). 구독 enc 의 chty 도 같은 표다
var child_types = require('../child_types');

// 컨테이너의 disr 이 켜져 있으면 그 아래 cin 의 조회·삭제를 405-6 으로 — lookup_retrieve · lookup_delete
var disable_retrieval = require('../disable_retrieval');

var fanout = require('../fanout');

var fopt = require('../fopt');

// rt=2 의 결과 알림 — 발송기·nu 해석은 구독 알림과 같은 것을 쓴다(sgn 이 이미 sgn_man 을 연다)
var nonblocking = require('../nonblocking');

var nu_resolve = require('../nu_resolve');

var resource = require('../resource');

var responder = require('../responder');

var route_gate = require('../route_gate');

var security = require('../security');

// 응답 전송과 커넥션 반납을 한 번만 하도록 모은다
var settle_mod = require('../settle');

var db = require('../db');
var hit_counter = require('../hit_counter');
var reason = require('../reason');
var sgn_man = require('../sgn_man');

var request_body = require('./request_body');
var parse_body_format = request_body.parse_body_format;
var request_check = require('./request_check');
var check_allowed_app_ids = request_check.check_allowed_app_ids;
var check_post_content_type = request_check.check_post_content_type;
var check_request_query_rt = request_check.check_request_query_rt;
var check_resource_supported = request_check.check_resource_supported;
var check_type_delete_resource = request_check.check_type_delete_resource;
var check_type_update_resource = request_check.check_type_update_resource;
var check_xm2m_headers = request_check.check_xm2m_headers;
var forward_csr = require('./forward_csr');
var forward_to_csr = forward_csr.forward_to_csr;
var target_url = require('./target_url');
var get_target_url = target_url.get_target_url;

// fanOutPoint 요청의 대상이 그룹인지, 멤버가 있는지 판정만 한다.
//
// 응답은 보내지 않는다. 호출부 4곳이 이미 결과 코드로 응답한다.
//   '1' -> 그룹이고 멤버가 있다. 두 번째 인자로 그룹 리소스를 넘긴다
//   '2' -> 그룹이지만 mid 가 비었다   -> 호출부가 403-6 으로 응답
//   '0' -> 그룹이 아니다              -> 호출부가 404-4 로 응답
//
// 예전에는 여기서도 responder.response_result 를 직접 불렀다. 그런데 인자가
// 밀려 있었다 — 시그니처는 (request, response, status, rsc, cap, callback) 인데
// rsc 자리에 객체를, callback 자리에 request.url 을 넘겼다. 게다가
// response_result 는 request.resourceObj 를 읽는데 여기서는 그걸 세팅하지 않아
// Object.keys(undefined) 로 워커가 죽었다.
//
//   재현: GET /Mobius/fopt  (CSEBase 는 ty=5 라 그룹이 아니다)
//
// 호출부가 이미 응답하므로 이 호출 자체가 중복이었다. 문구도 카탈로그의
// 403-6 / 404-4 와 같은 내용이라 잃는 것이 없다.
/**
 * fanOutPoint(/fopt) 요청을 처리한다.
 *
 * 네 메서드가 같은 흐름을 네 벌 들고 있었다. 다른 것은 둘뿐이다.
 *
 *   access_value  POST '1' / GET '2'(discovery 는 '32') / PUT '4' / DELETE '8'
 *   parse_body    본문을 읽어야 하는가. POST 와 PUT 만 참이다.
 *
 * 흐름은 이렇다.
 *   1. 대상이 그룹이고 멤버가 있는지 본다 (check_grp)
 *   2. 그룹의 macp 로 권한을 본다 — macp 가 없으면 그룹의 acpi(fanout.members_acpi)
 *   3. (필요하면) 본문을 읽는다
 *   4. 멤버마다 요청을 흘려보낸다 (fopt.check)
 *
 * 거부 코드가 일반 경로와 다르다 — 권한 없음이 403-3 이 아니라 403-5 다.
 *
 * rt 는 다른 라우트와 같이 판정한다(check_request_query_rt) — rt=1 은 501-5(5206), 모르는 값은 405-4.
 * rt=2 는 위 넷을 통과한 요청에 확인 응답을 내고, 멤버 응답을 모은 결과를 알린다(TS-0004 7.4.14.2.5).
 * X-M2M-RTU 가 없으면 확인 응답 대신 501-7 이다(accept_nonblocking).
 * 멤버에게는 블로킹으로 묻는다 — rt 와 X-M2M-RTU 는 fanout.js 가 멤버 요청에서 뺀다.
 */
function run_fanout(request, response, settle, access_value, parse_body) {
    check_request_query_rt(request, response, (rt_code) => {
        if (rt_code !== '200') { settle.error(rt_code); return; }

        check_grp(request, response, (rsc, result_grp) => {
            if (rsc !== '1') {
                // '2' 는 그룹이지만 mid 가 비었다는 뜻, 그 밖은 그룹이 아니다.
                settle.error(rsc === '2' ? '403-6' : '404-4');
                return;
            }

            var body_Obj = {};
            var target_ty = request.targetObject[Object.keys(request.targetObject)[0]].ty;

            // macp 가 없으면 그룹의 acpi 로 본다(TS-0004 7.4.14.2.1~4, fanout.members_acpi).
            security.check(request, response, target_ty, fanout.members_acpi(result_grp), access_value, result_grp.cr, (code) => {
                if (code === '0') { settle.error('403-5'); return; }
                if (code !== '1') { settle.error(code); return; }

                // 팬아웃 순환 — 지나온 그룹 경로에 이 그룹이 이미 있으면 끊는다(fanout.js 의 PATH_HEADER).
                // 항목은 CSE-ID + 구조 경로다. 권한 검사 뒤라 권한 없는 요청은 경로와 상관없이 403-5 이고,
                // rt=2 의 확인 응답보다 앞이다. test/fopt-cycle.test.js
                var self_id = usecseid + result_grp.ri;
                var seen = fanout.read_path(request.headers);
                if (seen.indexOf(self_id) >= 0) { settle.error('409-7'); return; }
                request.fopt_path = seen.concat([self_id]);

                function fan_out() {
                    if (request.query.rt == 2) {
                        accept_nonblocking(request, response, settle, run);
                        return;
                    }
                    run(response);
                }

                // 블로킹이면 진짜 응답, rt=2 면 nonblocking 의 대역이다. 정산은 이 한 자리다.
                // 멤버 요청 전에 커넥션을 반납한다 — fopt.check 가 질의 둘을 마치고 settle.release_now 를 부른다.
                function run(response) {
                    fopt.check(request, response, result_grp, body_Obj, (code, out) => {
                        settle.done(code, out);
                    }, settle.release_now);
                }

                if (!parse_body) { fan_out(); return; }

                parse_body_format(request, response, (code) => {
                    if (code !== '200') { settle.error(code); return; }
                    fan_out();
                });
            });
        });
    });
}

function check_grp(request, response, callback) {
    var result_Obj = request.targetObject;
    var rootnm = Object.keys(result_Obj)[0];

    if (result_Obj[rootnm].ty == 9) {
        if (result_Obj[rootnm].mid.length == 0) {
            callback('2');
            return '0';
        }
        else {
            callback('1', result_Obj[rootnm]);
            return '1';
        }
    }
    else {
        callback('0');
        return '0';
    }
}

/**
 * 요청 하나에 커넥션을 빌려 정산기를 만들어 준다. 못 빌리면 반납할 것이
 * 없으니 커넥션 없는 정산기로 그 사유를 응답한다.
 *
 * 네 라우트가 각자 갖고 있던 취득 + 실패 else + 정산기 생성 12줄이다(주석까지
 * 같았다). fn 은 정산기만 받는다 — 커넥션은 request.db_connection 으로 가고,
 * 반납은 정산기가 한다. 3단계 12번(2026-09-05).
 */
function with_connection(request, response, fn) {
    db.getConnection((code, connection) => {
        if (code !== '200') {
            // 커넥션을 못 빌린 경로다 — 반납할 것이 없어 null 을 넘긴다.
            make_settler(request, response, null).error(code);
            return;
        }
        request.db_connection = connection;
        fn(make_settler(request, response, connection));
    });
}

/**
 * 대상이 정해진 뒤의 공통 꼬리 — 대상 ri 를 request.url 로 · (fu, rcn) 게이트 ·
 * lookup_* 호출 · 정산. 네 라우트가 각자 갖고 있던 것을 접었다. 3단계 13번.
 *
 * request.url 은 게이트 **앞에서** 세운다 — 옛 라우트 넷이 그랬다. DELETE 는
 * request.pi 도 세운다(resource.delete 가 부모를 그것으로 찾는다). 게이트의
 * 허용 조합은 mobius/route_gate.js 표이고, 옛 조건식과 같은지는 시험이
 * 전수 대조한다 — 옮기다 조합 하나를 빠뜨리면 400 이 새로 나간다.
 */
// **method 는 라우트가 아는 이름을 넘긴다 — request.method 가 아니다.** Express 4 는
// HEAD 를 app.get('*') 로 태우고 request.method 는 'HEAD' 그대로다. 그것을 표에
// 넣으면 모르는 메서드라 던지고, 그 자리가 DB 콜백 안이라 backstop 이 워커를
// 죽였다(066c550 배포 직후 독립 검토가 잡았다, 2026-09-05). 옛 라우트는 메서드를
// 안 보고 GET 조건식을 썼으므로 HEAD 는 GET 이다 — 본문은 Node 가 버린다.
function run_operation(request, response, settle, method, lookup) {
    var rootnm = Object.keys(request.targetObject)[0];
    request.url = request.targetObject[rootnm].ri;
    if (method === 'DELETE') { request.pi = request.targetObject[rootnm].pi; }

    var reject = route_gate.reject(method, request.query);
    if (reject) { settle.error(reject); return; }

    // rt=2(nonBlockingRequestAsynch) — 여기까지 온 요청이 "받을 수 있는 요청" 이다. 확인 응답(1002/202)을
    // 먼저 내고, 연산은 응답 대역으로 돌려 결과를 m2m:rsp 로 알린다(mobius/nonblocking.js, TS-0004 7.3.2.2 ·
    // 7.5.1.2.5). 정산기는 그대로 — 결과를 응답 배출구가 request.deliver 로 넘기고, 커넥션도 같은 자리에서 반납한다.
    if (request.query.rt == 2) {
        accept_nonblocking(request, response, settle, run);
        return;
    }
    run(response);

    // 연산이 쓰는 응답 — 블로킹이면 진짜 응답, rt=2 면 nonblocking 의 대역이다. 정산은 이 한 자리다.
    function run(response) {
        lookup(request, response, (code, out) => { settle.done(code, out); });
    }
}

/**
 * rt=2 — 확인 응답(1002/202)을 내고 run(대역 응답)으로 연산을 돌려 결과를 m2m:rsp 로 알린다.
 * run_operation 과 run_fanout(그룹이면 집계 결과를 알린다, TS-0004 7.4.14.2.5)이 같이 쓴다.
 *
 * X-M2M-RTU 가 없으면 확인 응답 없이 501-7 이다(5001 NOT_IMPLEMENTED, 사용자 결정 2026-12-16). 원문은 결과를
 * Originator 에게 보내라고 하지만(7.5.1.2.5), 그 주소는 등록 때 검증하지 않은 poa 이고 rt=2 AE 등록이면 그 AE 가
 * 아직 없다. 결과는 요청자가 X-M2M-RTU 에 적은 곳으로만 간다 — 비어 있으면 아무 데도 보내지 않는다.
 * 확인 응답으로 가는 문은 여기 하나라 이 판정도 여기 하나다.
 */
function accept_nonblocking(request, response, settle, run) {
    if (nonblocking.targets(request.headers['x-m2m-rtu']) === null) { settle.error('501-7'); return; }
    nonblocking.accept(request, response, run, { resolve: nu_resolve.resolve, respond: responder.respond, post: sgn_man.post });
}

/**
 * 요청 하나를 hit 집계에 센다 — 워커 메모리에만 더하고, 표에는 hit_counter 의
 * 타이머가 주기마다 한 번 쓴다(성능 1단계, 2026-12-18). 커넥션을 빌리지 않는다.
 * 요청마다 쓰지 않는 이유와 그 대가(재기동 때 잃는 몫)는 mobius/hit_counter.js 머리말.
 *
 * 세는 **위치**는 남은 일 §5.1 에서 옮겼다 — 네 라우트 다 check_xm2m_headers 를
 * 통과한 뒤다. 예전에는 검증 앞에서 세어 X-M2M-RI·Origin 이 없어 400 으로
 * 거절될 요청도 hit 에 들어갔다. GET 은 extra api(/hit 등)를 뺀 뒤이기도 하다.
 * test/hit-after-validation.test.js 가 순서를 잠근다.
 */
function count_hit(binding) {
    hit_counter.add(binding);
}

// (결과 코드·사유 카탈로그는 파일 상단에서 require 한다)
//
// 에러 응답의 단일 통로. 코드 키('400-8')만 넘기면 나머지는 카탈로그가 채운다.
//
// 예전에는 호출부마다 resultStatusCode[code][0], [1], [2] 를 직접 펼쳐 넘겼다.
// 표의 3원소 배열 구조가 47곳에 새어 나가 있어서, 표에 필드를 하나 더하려면
// 그 47곳을 전부 봐야 했다.
// 정산기는 mobius/settle.js 에 있다. 여기서는 response_error_result 를 엮어
// 넘기기만 한다 — 그 함수가 reason 카탈로그와 responder.respond 를 잇고 있다.
function make_settler(request, response, connection) {
    // 반납하는 법을 주입한다 — settle.js 가 db_action 을 알면 파사드를
    // 우회하는 파일이 하나 늘고, 커넥션 원천을 옮길 때 같이 고칠 곳이 늘어난다.
    return settle_mod.make(request, response, connection, response_error_result, db.release);
}

function response_error_result(request, response, code, callback) {
    var r = reason.get(code);
    if (!r) {
        // 표에 없는 코드. 예전에는 resultStatusCode[code][0] 에서 TypeError 가 나
        // 워커가 죽었다. 500 으로 응답하고 로그에 남긴다.
        console.error('[response_error_result] 정의되지 않은 코드: ' + code);
        responder.respond(request, response, {
            code: RSC.INTERNAL_SERVER_ERROR,
            dbg: 'internal error',
            detail: 'unknown result code: ' + code
        }, callback);
        return;
    }
    // dbg 는 클라이언트 응답 본문(m2m:dbg)으로, detail 은 로그로만 나간다.
    responder.respond(request, response, { code: r.code, dbg: r.msg, detail: r.detail }, callback);
}

/**
 * 판정 대상의 cr(생성자)을 정한다.
 *
 * AE 는 aei, remoteCSE 는 csi 가 곧 생성자다. ACP 가 하나도 안 걸린 리소스는
 * security 가 "요청자 == cr" 로만 판정하므로 이 값이 결과를 좌우한다.
 *
 * create 는 이 함수를 쓰지 않는다 — 부모가 remoteCSE 일 때 csi 를 넣지 않는
 * 것이 원래 동작이고, 바꾸면 ACP 없는 remoteCSE 아래 생성의 판정이 달라진다.
 */
function resolve_cr(target) {
    if (target.ty == 2) {
        target.cr = target.aei;
    }
    else if (target.ty == 16) {
        target.cr = target.csi;
    }
}

/**
 * lookup_* 넷의 공통 꼬리 — 권한을 확인하고 연산을 수행한다.
 *
 * create / retrieve / update / delete 는 앞부분(무엇을 검사하느냐)이 다를 뿐
 * 이 꼬리는 같았다. 네 곳에 똑같이 적혀 있던 것을 모은다.
 *
 *   1. security.check 로 권한을 본다.
 *   2. '1' 이면 연산, '0' 이면 403-3, 그 밖은 받은 코드를 그대로 올린다.
 *
 * cr 은 호출부가 미리 정해 둔다 — create 와 나머지가 다르기 때문이다.
 *
 * @param target        판정 대상 리소스. create 는 부모, 나머지는 자기 자신이다.
 * @param access_value  oneM2M acop 비트. create '1'(sub 는 '3') / retrieve '2'
 *                      (discovery 는 '32') / update '4' / delete '8'
 * @param run           권한이 있을 때 수행할 연산 (resource.create 등)
 */
function authorize_and_run(request, response, target, access_value, run, callback) {
    security.check(request, response, target.ty, target.acpi, access_value, target.cr, (code) => {
        if (code === '1') {
            // 콜백을 그대로 넘긴다. 여기 있던 `(code) => { callback(code); }` 는
            // 두 번째 인자를 버렸다 — 2단계에서 resource.* 가 (null, out) 을
            // 주기 시작하면 그 out 이 여기서 사라진다. 2단계 7번(2026-09-05).
            run(request, response, callback);
        }
        else if (code === '0') {
            callback('403-3');
        }
        else {
            callback(code);
        }
    });
}

function lookup_create(request, response, callback) {
    check_request_query_rt(request, response, (code) => {
        if (code === '200') {
            var parentObj = request.targetObject[Object.keys(request.targetObject)[0]];

                // 어느 타입 아래에 무엇을 만들 수 있는가 — 표는 mobius/child_types.js 다(여기 if-else 사슬이었다,
                // 구독 enc 의 chty 가 같은 표를 쓰게 옮겼다 — 4단계, 2026-12-16, test/child-types.test.js 가 옛 사슬과 대조)
                if (!child_types.allowed(request.ty, parentObj.ty)) {
                    callback('403-2');
                    return;
                }

                if ((request.ty == 4) && (parentObj.ty == 3)) { // contentInstance
                    if (parseInt(parentObj.mni) == 0) {
                        callback('406-1');
                        return;
                    }
                    else if (parseInt(parentObj.mbs) == 0) {
                        callback('406-2');
                        return;
                    }
                    // disr 검사가 여기 있었다 — 생성 자리이고, 저장값 "true" 를 `== true` 로 비교해
                    // 한 번도 맞은 적이 없다. 규격은 생성이 아니라 조회·삭제를 막는다
                    // (mobius/disable_retrieval.js, lookup_retrieve · lookup_delete).

                    request.headers.mni = parentObj.mni;
                    request.headers.mbs = parentObj.mbs;
                    request.headers.cni = parentObj.cni;
                    request.headers.cbs = parentObj.cbs;
                    request.headers.st = parentObj.st;
                }

                if (parentObj.length == 0) {
                    parentObj = {};
                    parentObj.cr = '';
                    console.log('no creator');
                }
                else {
                    if (parentObj.ty == 2) {
                        parentObj.cr = parentObj.aei;
                    }
                }

                // sub 생성은 CREATE(1)가 아니라 NOTIFY 를 포함한 3 을 본다.
                var access_value = (request.ty == 23) ? security.ACOP.SUB_CREATE : security.ACOP.CREATE;

                // 예전에는 여기서 두 가지를 더 했다.
                //   - 요청마다 shortid 를 만들어 security.check 를 console.time 으로 쟀다.
                //     CREATE 마다 로그 두 줄이 나가는 계측이라 걷어냈다.
                //   - cache_security_check 에 판정 결과를 적었다. **읽는 곳이 없다** —
                //     origin 과 ri 로 키를 만들어 무한히 쌓이기만 하는 메모리 누수였다.
                authorize_and_run(request, response, parentObj, access_value, resource.create, callback);
        }
        else {
            callback(code);
        }
    });
}

function lookup_retrieve(request, response, callback) {
    check_request_query_rt(request, response, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        if(!resultObj.hasOwnProperty('acpi')) {
            resultObj.acpi = [];
        }

        // discovery(fu=1)는 DISCOVER(32), 일반 조회는 RETRIEVE(2).
        // 예전에는 이 둘 때문에 같은 블록이 두 벌 있었다.
        var access_value = (request.query.fu == 1) ? security.ACOP.DISCOVERY : security.ACOP.RETRIEVE;
        // discovery 는 주소만 낸다 — disr 이 막는 것은 cin 의 조회다
        var run = (request.query.fu == 1) ? resource.retrieve : disable_retrieval.guard(resource.retrieve);
        resolve_cr(resultObj);
        authorize_and_run(request, response, resultObj, access_value, run, callback);
    });
}

/**
 * 본문이 acpi 말고 다른 속성도 건드리는가.
 *
 * acpi 만 바꾸는 UPDATE 는 권한 검사를 건너뛴다 — 그 리소스에 어떤 ACP 를
 * 걸지는 selfPrivileges(pvs)가 정하는 일이라는 취지다.
 * (그 판단이 옳은지는 별개 문제다. 여기서는 동작을 그대로 옮긴다.)
 */
function updates_beyond_acpi(bodyObj) {
    for (var rootnm in bodyObj) {
        if (!bodyObj.hasOwnProperty(rootnm)) { continue; }
        for (var attr in bodyObj[rootnm]) {
            if (bodyObj[rootnm].hasOwnProperty(attr) && attr !== 'acpi') {
                return true;
            }
        }
    }
    return false;
}

function lookup_update(request, response, callback) {
    check_request_query_rt(request, response, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        if (!updates_beyond_acpi(request.bodyObj)) {
            // acpi 만 바꾸는 경우 — 권한 검사 없이 진행한다.
            // 콜백을 그대로 넘긴다 — authorize_and_run 과 같은 이유(2단계 7번).
            resource.update(request, response, callback);
            return;
        }

        resolve_cr(resultObj);
        authorize_and_run(request, response, resultObj, security.ACOP.UPDATE, resource.update, callback);
    });
}

function lookup_delete(request, response, callback) {
    check_request_query_rt(request, response, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        resolve_cr(resultObj);
        authorize_and_run(request, response, resultObj, security.ACOP.DELETE, disable_retrieval.guard(resource.delete), callback);
    });
}

// 요청 본문 수집기. 왜 별도 모듈인지는 mobius/body.js 머리말 참조 —
// 요약하면 app.js 는 require 만 해도 포트를 열어서 단위 테스트가 못 부른다.
var body = require('../body');
var log_safe = require('../log_safe');
var onem2mParser = body.collect;

// CORS 수동 미들웨어(Kevin Lee, Unibest 기여)가 여기 있었다 — app.js 의 cors() 설정으로
// 합쳤다. 이유는 그 자리 주석에.

/**
 * 이 CSE 는 json 만 다룬다. 요청 **본문**이 xml/cbor 이면 여기서 끊는다.
 *
 * ── 왜 여기인가 ─────────────────────────────────────────────────────
 * 네 라우트(POST/GET/PUT/DELETE)는 전부 request.on('end') 안에서
 * db.getConnection 을 먼저 부르고 그 콜백에서 check_xm2m_headers 를 부른다.
 * 미들웨어에서 끊으면 **커넥션을 한 번도 빌리지 않고** 끝난다.
 *
 * ── Accept 는 보지 않는다 ───────────────────────────────────────────
 * 응답 형식은 거절할 일이 아니다. 무엇을 요구받든 json 으로 답한다
 * (responder 의 apply_headers). 브라우저 기본 Accept 에는
 * application/xml 이 들어 있으므로, 그것까지 거절하면 브라우저로 열기만 해도
 * 400 이 된다. 막으려는 것은 **일부러 xml 로 보낸 본문**이다.
 *
 * ── 판정은 MIME 타입만 본다 ─────────────────────────────────────────
 * 세미콜론 앞만 잘라 비교한다. 부분 문자열로 보면
 * `application/json;ty=2;note=xmlish` 같은 정상 요청이 걸린다 — 실제로 지금
 * parse_to_json 이 그 값을 xml 로 보고 400-5("valid XML 이 아니다")를 낸다.
 *
 * ── 이 거절이 곧 계측이다 ───────────────────────────────────────────
 * 요청 경로의 xml/cbor 사용량은 지금까지 기록이 없었다(hit 테이블은 프로토콜
 * 별로만 센다). 415-1(옛 400-64)의 detail 이 console.error 로 찍히므로, 이 로그가
 * 비어 있으면 xml/cbor 코드를 지워도 되는 근거가 된다.
 */
var JSON_ONLY_DENY = /^(application|text)\/(.*\+)?(xml|cbor)$/;

/**
 * json 관문과 네 라우트를 app 에 건다. app.js 가 기동 때 한 번 부른다.
 */
exports.install = function (app) {
    app.use((req, res, next) => {
        var ct = req.headers['content-type'];
        if (typeof ct !== 'string' || ct === '') { return next(); }

        // **세미콜론 앞의 MIME 만 본다.** 부분 문자열로 보면 안 된다.
        //
        // 옛 코드는 content-type 문자열 전체에 'xml' 이 들어 있는지로 판단했다.
        // 그래서 `application/json;ty=3;note=xmlish` 같은 **정상 요청**이 xml 로
        // 분류돼 400-5("valid XML 이 아니다")를 받았다. 실측으로 재현했다.
        //
        // 여기서 자르고 정규식을 `^...$` 로 묶는 이유가 그것이다. 파라미터
        // (`;ty=`, `;charset=`)에 우연히 xml·cbor 이 섞여도 오탐이 없다.
        var mime = ct.split(';')[0].trim().toLowerCase();
        if (!JSON_ONLY_DENY.test(mime)) { return next(); }

        console.error('[json_only] ' + req.method + ' ' + req.url +
                      '  Content-Type: ' + mime +
                      '  origin=' + log_safe.origin(req.headers['x-m2m-origin']));

        // 응답은 다른 모든 에러와 같은 문으로 나간다.
        //
        // 처음엔 헤더를 여기서 손으로 세웠는데, `reason` 항목의 code 는 숫자가
        // 아니라 rsc.js 의 카탈로그 **객체**다. String(r.code) 가
        // `X-M2M-RSC: [object Object]` 를 내보냈고 배포에서 잡혔다. 값을 꺼내
        // 쓰는 대신 진입점을 쓴다 — respond() 가 RI·RVI·Locale 에코, Content-Type,
        // RSC, 본문까지 한 번에 맞춘다.
        //
        // detail 은 위에서 이미 더 자세히 찍었으므로 넘기지 않는다. 넘기면
        // `[BAD_REQUEST] json_only` 가 한 줄 더 붙어 계측만 흐려진다.
        // 4015 UNSUPPORTED_MEDIA_TYPE(HTTP 415) — TS-0004 7.3.2.1(Release 3 맞추기 3단계, 옛 400-64).
        var r = reason.get('415-1');
        responder.respond(req, res, { code: r.code, dbg: r.msg }, function () {});
    });

    // var heapdump = require('heapdump');
    // app.use('/heapdump',function(req,res,next){
    //     var filename = Date.now() + '.heapsnapshot';
    //     heapdump.writeSnapshot(filename);
    //     res.send('Heapdump has been generated in '+filename);
    // });

    // var graphqlHTTP = require('express-graphql');
    // var { buildSchema } = require('graphql');
    //
    // var schema = buildSchema(`
    //     type Query {
    //         hello: String
    //     }
    // `);
    //
    // var root = { hello: () => 'Hello world!' };
    //
    // app.use('/' + usecsebase + '/discovery', graphqlHTTP({
    //     schema: schema,
    //     rootValue: root,
    //     graphiql: true,
    // }));

    // remoteCSE, ae, cnt
    app.post('*', onem2mParser, (request, response) => {
        with_connection(request, response, (settle) => {
            check_xm2m_headers(request, (code) => {
                if (code === '200') {
                    // 헤더 검증을 통과한 요청만 센다 (남은 일 §5.1). 예전에는 검증 앞에서
                    // 세어 X-M2M-RI 가 없어 400 으로 거절될 요청도 hit 에 들어갔다.
                    count_hit(request.headers['binding'] || 'H');

                    if (request.body !== "") {
                        check_resource_supported(request, response, (code) => {
                            if (code === '200') {
                                get_target_url(request, response, (code) => {
                                    if (code === '200') {
                                        if (request.option !== '/fopt') {
                                            parse_body_format(request, response, (code) => {
                                                if (code === '200') {
                                                    check_allowed_app_ids(request, (code) => {
                                                        if (code === '200') {
                                                            // 여기에 'notify' 갈래(AE 알림 중계 — check_ae_notify → notify_http →
                                                            // settle.raw)가 있었다. 앞의 check_resource_supported 가 m2m:sgn 본문을
                                                            // 400-3 으로 먼저 끊어 도달할 수 없었고, 그 기능을 쓸 원격 CSE 도 배포에
                                                            // 없다(csr 0행). 되살릴 때 새로 만든다 — 결정 2026-09-06.
                                                            check_post_content_type(request, (code) => {
                                                                if (code === '200') {
                                                                    run_operation(request, response, settle, 'POST', lookup_create);
                                                                }
                                                                else {
                                                                    settle.error(code);
                                                                }
                                                            });
                                                        }
                                                        else {
                                                            settle.error(code);
                                                        }
                                                    });
                                                }
                                                else {
                                                    settle.error(code);
                                                }
                                            });
                                        }
                                        else { // if (request.option === '/fopt') {
                                            run_fanout(request, response, settle, security.ACOP.CREATE, true);
                                        }
                                    }
                                    else if (code === '301-1') {
                                        forward_to_csr(request, response, settle);
                                    }
                                    else {
                                        settle.error(code);
                                    }
                                });
                            }
                            else {
                                settle.error(code);
                            }
                        });
                    }
                    else {
                        settle.error('400-40');
                    }
                }
                else {
                    settle.error(code);
                }
            });
        });
    });

    app.get('*', onem2mParser, (request, response) => {
        with_connection(request, response, (settle) => {
            // /hit · /total_ae · /total_cbs 가 여기(extra_api_action) 있었다. 2026-09-06 에
            // 관리 콘솔의 /api/stats/hit·total-ae·total-cbs 로 옮겼다 — 헤더·ACP 검사 **앞에서** 인증 없이
            // 호출 건수·AE 수·CIN 바이트 총합을 내보내던 경로였다(인수인계 §7, 외부에서
            // 닿는 것을 실측). 세 URL 은 이제 일반 리소스 조회로 떨어져 404 다.
            check_xm2m_headers(request, (code) => {
                if (code === '200') {
                    // 헤더 검증을 통과한 요청만 센다 (§5.1).
                    count_hit(request.headers['binding'] || 'H');

                    get_target_url(request, response, (code) => {
                        if (code === '200') {
                            if (request.option !== '/fopt') {
                                run_operation(request, response, settle, 'GET', lookup_retrieve);
                            }
                            else { //if (request.option === '/fopt') {
                                run_fanout(request, response, settle, (request.query.fu == 1) ? security.ACOP.DISCOVERY : security.ACOP.RETRIEVE, false);
                            }
                        }
                        else if (code === '301-1') {
                            forward_to_csr(request, response, settle);
                        }
                        else {
                            settle.error(code);
                        }
                    });
                }
                else {
                    settle.error(code);
                }
            });
        });
    });

    app.put('*', onem2mParser, (request, response) => {
        with_connection(request, response, (settle) => {
            check_xm2m_headers(request, (code) => {
                if (code === '200') {
                    // 헤더 검증을 통과한 요청만 센다 (§5.1).
                    count_hit(request.headers['binding'] || 'H');

                    if (request.body !== "") {
                        check_resource_supported(request, response, (code) => {
                            if (code === '200') {
                                get_target_url(request, response, (code) => {
                                    if (code === '200') {
                                        if (request.option !== '/fopt') {
                                            parse_body_format(request, response, (code) => {
                                                if (code === '200') {
                                                    check_type_update_resource(request, (code) => {
                                                        if (code === '200') {
                                                            run_operation(request, response, settle, 'PUT', lookup_update);
                                                        }
                                                        else {
                                                            settle.error(code);
                                                        }
                                                    });
                                                }
                                                else {
                                                    settle.error(code);
                                                }
                                            });
                                        }
                                        else { // if (request.option === '/fopt') {
                                            run_fanout(request, response, settle, security.ACOP.UPDATE, true);
                                        }
                                    }
                                    else if (code === '301-1') {
                                        forward_to_csr(request, response, settle);
                                    }
                                    else {
                                        settle.error(code);
                                    }
                                });
                            }
                            else {
                                settle.error(code);
                            }
                        });
                    }
                    else {
                        settle.error('400-40');
                    }
                }
                else {
                    settle.error(code);
                }
            });
        });
    });

    app.delete('*', onem2mParser, (request, response) => {
        with_connection(request, response, (settle) => {
            check_xm2m_headers(request, (code) => {
                if (code === '200') {
                    // 헤더 검증을 통과한 요청만 센다 (§5.1).
                    count_hit(request.headers['binding'] || 'H');

                    get_target_url(request, response, (code) => {
                        if (code === '200') {
                            if (request.option !== '/fopt') {
                                check_type_delete_resource(request, (code) => {
                                    if (code === '200') {
                                        run_operation(request, response, settle, 'DELETE', lookup_delete);
                                    }
                                    else {
                                        settle.error(code);
                                    }
                                });
                            }
                            else { // if (request.option === '/fopt') {
                                run_fanout(request, response, settle, security.ACOP.DELETE, false);
                            }
                        }
                        else if (code === '301-1') {
                            forward_to_csr(request, response, settle);
                        }
                        else {
                            settle.error(code);
                        }
                    });
                }
                else {
                    settle.error(code);
                }
            });
        });
    });
};
