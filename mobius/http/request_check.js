// 요청의 헤더 · 쿼리 · 대상 타입 검사 — app.js 에서 옮겼다(2026-12-24, 구조 개편 2번).
//
// 라우트가 연산 전에 부르는 관문들이다: X-M2M-* 헤더와 filterCriteria(check_xm2m_headers), rt
// (check_request_query_rt), POST 의 Content-Type 과 ty(check_post_content_type), 허용 App-ID ·
// 백엔드가 지원하는 타입 · 갱신 · 삭제할 수 있는 타입. 결과는 사유 코드('200' 이면 통과)로 올린다.

// filterCriteria 의 숫자 조건(sts · szb · lvl · stb · sza · lim · ofst) — check_xm2m_headers 가 400-87 로 거절한다
var filter_criteria = require('../filter_criteria');

// ty 결정의 단일 진실원 (§9.1)
var type_resolver = require('../type_resolver');

var responder = require('../responder');
var url = require('url');

var request_body = require('./request_body');
var parse_to_json = request_body.parse_to_json;

exports.check_allowed_app_ids = check_allowed_app_ids;
exports.check_post_content_type = check_post_content_type;
exports.check_request_query_rt = check_request_query_rt;
exports.check_resource_supported = check_resource_supported;
exports.check_type_delete_resource = check_type_delete_resource;
exports.check_type_update_resource = check_type_update_resource;
exports.check_xm2m_headers = check_xm2m_headers;

function check_request_query_rt(request, callback) {
    //var ri = url.parse(request.url).pathname;

    //var url_arr = ri.split('/');
    //var last_url = url_arr[url_arr.length-1];
    //var op = 'direct';

    if (request.query.rt == 3) { // default, blocking
        callback('200');
    }
    // 논블로킹은 지원하지 않는다.
    //
    // 예전에는 여기서 req 리소스를 만들고 202 + 그 URI 를 돌려줬는데,
    // 정작 요청한 연산은 수행하지 않았다. 클라이언트는 영영 채워지지 않을
    // 결과를 기다리게 된다. 게다가 202 를 받아 응답하는 분기가 app.post 에만
    // 있어서 GET/PUT/DELETE 는 사유 표에 없는 코드로 흘러가 500 이 났다.
    //
    // 절반만 구현된 것을 남겨 두는 것보다 지원하지 않는다고 답하는 편이 낫다.
    // 이제 req 리소스를 만드는 곳이 없다 — ty=17 직접 생성은 405-2 가 막는다.
    else if (request.query.rt == 1) { // nonBlockingRequestSynch
        // <request> 리소스가 없는 CSE 의 원문 응답이다 — 5206/501(TS-0004 7.3.2.2).
        console.log('[check_request_query_rt] 논블로킹(rt=1)은 지원하지 않는다');
        callback('501-5');
    }
    else if (request.query.rt == 2) { // nonBlockingRequestAsynch
        // 받는다 — 확인 응답은 run_operation 이 이미 냈고 지금은 연산을 대역 응답으로 돌리는 중이다
        // (mobius/nonblocking.js, Release 3 맞추기 3단계 2026-12-16). X-M2M-RTU 가 없는 rt=2 는 확인 응답
        // 앞(accept_nonblocking)에서 501-7 로 끝나 여기 오지 않는다.
        callback('200');
    }
    else {
        callback('405-4');
    }
}

function check_xm2m_headers(request, callback) {
    // Check X-M2M-RI Header
    if (Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-ri')) {
        if (request.headers['x-m2m-ri'] === '') {
            callback('400-1');
            return;
        }
    }
    else {
        callback('400-1');
        return;
    }

    // X-M2M-RVI — 없으면 Receiver CSE 가 1 로 채운다(TS-0004 7.3.2.1). 값은 검사하지 않는다(사용자 결정
    // 2026-12-15, 4001 을 내지 않는다). 응답의 rvi 는 요청과 상관없이 CSE 의 판이다(responder.apply_headers).
    // 채운 값은 원격 CSE 포워딩·팬아웃 멤버 요청에 그대로 실린다.
    if (!Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-rvi')) {
        request.headers['x-m2m-rvi'] = '1';
    }

    // request.ty — 이 요청이 만들거나 고칠 리소스의 타입. 안 줬으면 null.
    //
    // 값은 아래 순서로 정해지고, **뒤집히지 않는다.**
    //   1. Content-Type 의 ty=N  (바로 아래)
    //   2. 본문 루트 이름         (type_resolver.resolve)
    // 둘이 어긋나면 resolve 가 400-42 로 끊는다. 일치하면 본문 쪽으로
    // 정밀해질 뿐이다(ty=28 + hd:dooLk -> 98). 그래서 "헤더가 말한 것" 과
    // "확정된 것" 을 따로 들 이유가 없다 — 한 필드면 된다.
    //
    // null 은 "안 줬다" 다. 예전에는 '99' 로 표시했는데 그것이 typeRsrc 의
    // 실제 키('rsp')여서 "안 줬다" 와 "rsp 타입이다" 가 같은 값이 됐다.
    // 그 겹침 때문에 DELETE 의 headers.rootnm 이 'rsp' 로 새어 나갔다.
    // null 은 어떤 타입 값과도 겹치지 않는다.
    //
    // GET·DELETE 는 본문이 없어 null 로 남는다. 그 둘은 request.ty 를 읽지
    // 않는다 — 대상 행에 이미 ty 가 있다(mobius/resource.js retrieve/delete).
    request.ty = null;

    if (Object.prototype.hasOwnProperty.call(request.headers, 'content-type')) {
        var content_type = request.headers['content-type'].split(';');
        for (var i in content_type) {
            if (Object.prototype.hasOwnProperty.call(content_type, i)) {
                var ty_arr = content_type[i].replace(/ /g, '').split('=');
                if (ty_arr[0].replace(/ /g, '') == 'ty') {
                    // 'ty' 에 값이 없으면(Content-Type: application/json;ty)
                    // ty_arr[1] 이 undefined 다. 예전에는 곧바로 .replace 를 불러
                    // TypeError 로 워커가 죽었다 — 이 코드는 db.getConnection 콜백
                    // 안이라 빌린 커넥션도 반납되지 않았다.
                    // 헤더 한 줄로 워커를 죽일 수 있었다.
                    if (ty_arr[1] == null || ty_arr[1] === '') {
                        console.log('[check_xm2m_headers] Content-Type 의 ty 에 값이 없다: ' +
                                    request.headers['content-type']);
                        content_type = null;
                        callback('400-55');
                        return;
                    }
                    request.ty = ty_arr[1].replace(' ', '');
                    content_type = null;
                    break;
                }
            }
        }

        // ty=5(CSEBase)는 **목록에 있지만** 남이 만들 수 없다.
        // "지원하지 않는다" 와 "지원하지만 만들 수 없다" 는 다른 사유라 따로 본다.
        if (request.ty == '5') {
            callback('405-1');
            return;
        }

        // ty 를 명시했으면 이 CSE 가 다루는 타입인지 여기서 본다.
        //
        // 예전에는 지원을 걷어낸 타입마다 분기를 하나씩 더했다(ty=17 -> 405-2).
        // 그러면 타입을 뺄 때마다 여기도 같이 고쳐야 하고, 빠뜨리면 이 관문을
        // 그냥 지나 build_resource(resource.js) 까지 내려가서야 걸린다 —
        // 그 사이에 커넥션을 빌리고 대상을 조회한 뒤다.
        //
        // 판단 근거는 ty_list 하나여야 한다. 목록에서 빼면 여기서 막힌다.
        //
        // null 이면 "헤더에 ty 가 없었다" 는 뜻이라 거를 것이 없다 — WS/MQTT 의
        // PUT 은 ty 를 안 붙인다. 그건 본문을 읽고 resolve 가 정한다.
        if (request.ty != null && !ty_list.includes(String(request.ty))) {
            console.log('[check_xm2m_headers] 지원하지 않는 ty: ' + request.ty);
            callback('400-3');
            return;
        }
    }

    // 여기 `request.usebodytype = 'json'` 이 두 자리(if 와 else) 있었다.
    // **지웠다** (2026-09-03). 읽는 코드가 하나도 없었다.
    //
    // 형식을 정하는 곳은 둘뿐이다 — 들어오는 것은 json_only 관문,
    // 나가는 것은 responder.apply_headers 의 Content-Type 이다.
    // 요청 객체에 실어 응답 경로까지 옮길 이유가 없다.

    // Check X-M2M-Origin Header
    if (Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-origin')) {
        if (request.headers['x-m2m-origin'] === '') {
            // 아직 본문을 안 읽었다 — 헤더가 선언한 것으로만 판단한다.
            if (request.ty == '2' || request.ty == '16') {
                request.headers['x-m2m-origin'] = 'S';
            }
            else {
                callback('400-2');
                return;
            }
        }
    }
    // From 이 아예 없으면 AE 생성만 받는다(TS-0004 7.3.2.1). AE 는 "AE-ID 선호가 없으면 From 을 보내지
    // 않는다"(TS-0001 10.1.2 step 002 v) — CSE 가 정하고, 빈 From 과 같이 'S' 로 받는다. remoteCSE 등록은
    // From 이 필요하다. 아직 본문을 안 읽어 헤더의 ty 로만 판단한다.
    else if (request.method === 'POST' && request.ty == '2') {
        request.headers['x-m2m-origin'] = 'S';
    }
    else {
        callback('400-2');
        return;
    }

    if (!Object.prototype.hasOwnProperty.call(request.query, 'fu')) {
        request.query.fu = 2;
    }

    // filterCriteria 의 숫자 조건 — 잘못된 값은 버리지 않고 거절한다(TS-0004 6.3.5.8, ATS DIS_007)
    var fc_code = filter_criteria.check(request.query);
    if (fc_code) {
        callback(fc_code);
        return;
    }

    // rcn 을 주지 않으면 생성·조회·갱신은 1(attributes), 삭제는 0(nothing)이다(TS-0004 7.3.3.12,
    // Release 3 맞추기 3단계 2026-12-16). 삭제 응답에 지운 리소스를 받으려면 rcn=1 을 준다.
    if (!Object.prototype.hasOwnProperty.call(request.query, 'rcn')) {
        request.query.rcn = (request.method === 'DELETE') ? 0 : 1;
    }

    if (!Object.prototype.hasOwnProperty.call(request.query, 'rt')) {
        request.query.rt = 3;
    }

    var allow = 1;
    if (allowed_ae_ids.length > 0) {
        allow = 0;
        for (var idx in allowed_ae_ids) {
            if (Object.prototype.hasOwnProperty.call(allowed_ae_ids, idx)) {
                if (usecseid == request.headers['x-m2m-origin']) {
                    allow = 1;
                    break;
                }
                else if (allowed_ae_ids[idx] == request.headers['x-m2m-origin']) {
                    allow = 1;
                    break;
                }
            }
        }

        if (allow == 0) {
            callback('403-1');
            return;
        }
    }

    // 여기 있던 `typeRsrc.hasOwnProperty(request.ty)` 관문(405-3)은 걷어냈다.
    // 통과하지 못할 값이 도달할 수 없어 사문이었다 — 헤더로 온 ty 는 바로 위
    // ty_list 관문이 400-3 으로 끊고, 본문으로 온 ty 는 type_resolver 가
    // typeRsrc 키에서만 만들어 준다(mobius/type_resolver.js).
    // 대상 행의 타입이 이 CSE 소관인지는 get_target_url 이 본다(target_url.js 405-3).

    // 코어가 읽는 프리미티브 이름(3단계 구조 개편 4번 3단계, 2026-12-24) — 위에서 채운 기본값(From 'S') 그대로다.
    // 코어는 헤더를 읽지 않는다(test/core-binding-boundary). 헤더는 원격 CSE 전달 · 팬아웃 멤버 요청이 그대로 옮긴다.
    request.fr = request.headers['x-m2m-origin'];
    request.rqi = request.headers['x-m2m-ri'];
    request.rtu = request.headers['x-m2m-rtu'];     // rt=2 결과를 알릴 곳(rt 의 nu)
    request.nm = request.headers['x-m2m-nm'];       // 만들 리소스 이름(rn 보다 먼저)
    callback('200');
}

// 본문에서 리소스 타입을 정한다. 여기가 CREATE·UPDATE 의 ty 결정 지점이다.
//
// 예전에는 이 함수가 본문을 따로 한 번 더 파싱하고, typeRsrc 를 직접
// 역탐색하고, Content-Type 의 ty 를 조용히 덮어썼다. 덮어쓰기 때문에
// application/json;ty=3 에 {"m2m:ae":...} 를 보내면 AE 가 201 로 만들어졌다.
// 이제 파싱은 parse_to_json 한 곳, 타입 판정은 type_resolver 한 곳이다.
function check_resource_supported(request, callback) {
    parse_to_json(request, (code) => {
        if (code !== '200') {
            callback(code);
            return;
        }

        // 정규화 전 원문 키로 판정한다 — 옛 코드와 같은 입력이다.
        // 지금 request.ty 에 든 것은 헤더가 말한 값(없으면 null)이다. resolve 가
        // 본문과 대조해 확정값을 돌려주고, 어긋나면 400-42 로 끊는다.
        var resolved = type_resolver.resolve(request.rawRootKey, request.ty);
        if (resolved.rsc !== '200') {
            callback(resolved.rsc);
            return;
        }

        request.ty = resolved.ty;
        callback('200');
    });
}

function check_allowed_app_ids(request, callback) {
    // request.ty 는 check_resource_supported 가 본문 루트로 확정한 값이라 여기서
    // 어긋날 수 없다 — 방어로만 남긴다. 여기 있던 mgo 갈래(mgoType 표를 돌며 구체
    // 타입 다섯을 봐주던 것)는 type_resolver 가 그 타입들을 400-3 으로 먼저 끊어
    // 도달하지 않았다(남은 일 §5.6). mgmtObj 를 여는 날 type_resolver 쪽에서 푼다.
    if (responder.typeRsrc[request.ty] != Object.keys(request.pc)[0]) {
        callback('400-42');
        return;
    }

    if (request.ty == '2') {
        var allow = 1;
        if (allowed_app_ids.length > 0) {
            allow = 0;
            for (var idx in allowed_app_ids) {
                if (Object.prototype.hasOwnProperty.call(allowed_app_ids, idx)) {
                    if (allowed_app_ids[idx] == request.pc.ae.api) {
                        allow = 1;
                        break;
                    }
                }
            }
            if (allow == 0) {
                callback('403-4');
                return;
            }
        }
    }

    callback('200');
}

function check_type_update_resource(request, callback) {
    // 여기에 ty 결정 알고리즘이 한 벌 더 있었다 — check_resource_supported 와
    // 다른 방식으로 같은 일을 했다. 두 벌이라 한쪽만 mgoType 을 알았다.
    // 이제 둘 다 type_resolver 를 쓴다.
    var body_root = Object.keys(request.pc)[0];
    var resolved = type_resolver.resolve(body_root, null);

    if (resolved.rsc === '200') {
        if (resolved.ty === '4') {
            callback('405-7');      // contentInstance 는 수정할 수 없다
            return;
        }
        if (resolved.ty === '17') {
            // typeRsrc 에서 17(req) 이 빠진 뒤로 도달하지 않는다.
            // req 리소스가 되살아나면 다시 필요하므로 남겨 둔다.
            callback('405-8');
            return;
        }
        request.ty = resolved.ty;
    }

    // 본문 루트와 ty 가 어긋나는지. POST 는 check_allowed_app_ids 가 같은
    // 검사를 하는데 PUT 에는 없었다. 그래서 접두 없는 본문({"cnt":...})은
    // rootnm 이 undefined 인 채로, 속성표가 없는 타입({"m2m:cb":...})은
    // 그대로 resource.update 까지 흘러가 워커를 죽였다. 실측으로 확인한
    // 크래시 두 종이 여기서 막힌다.
    if (responder.typeRsrc[request.ty] != body_root) {
        callback('400-42');
        return;
    }

    if (url.parse(request.targetObject[Object.keys(request.targetObject)[0]].ri).pathname == ('/' + usecsebase)) {
        callback('405-9');
        return;
    }

    callback('200');
}

function check_type_delete_resource(request, callback) {
    if (url.parse(request.targetObject[Object.keys(request.targetObject)[0]].ri).pathname == ('/' + usecsebase)) {
        callback('405-9');
    }
    else {
        callback('200');
    }
}

// POST 는 Content-Type 에 ty 가 있어야 한다(oneM2M HTTP 바인딩의 CREATE). 예전 이름은
// check_notification 이었다 — ty 가 없으면 본문이 m2m:sgn 인지 보고 AE 알림 중계로
// 보냈는데, 그 갈래는 도달할 수 없었고 지웠다(2026-09-06). 남은 판정은 둘뿐이다.
function check_post_content_type(request, callback) {
    if (!Object.prototype.hasOwnProperty.call(request.headers, 'content-type')) {
        callback('400-20');
        return;
    }
    if (!request.headers['content-type'].includes('ty')) {
        callback('400-19');
        return;
    }
    callback('200');
}
