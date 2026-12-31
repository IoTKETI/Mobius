'use strict';
//
// 사유 카탈로그 — 무엇이 잘못됐는가
//
// RSC 카탈로그(mobius/rsc.js)가 "어떤 결과 코드인가"를 담는다면, 여기는
// "왜 그 코드가 났는가"를 담는다. 한 결과 코드를 여러 사유가 공유한다
// (BAD_REQUEST 하나에 사유 48개).
//
// ─────────────────────────────────────────────────────────────────────────
// 키는 아직 '400-8' 같은 옛 이름 그대로다. 의미 있는 이름으로 바꾸는 것은
// 별도 단계에서 한다 — 구조 변경과 개명을 같이 하면 회귀가 났을 때 원인을
// 가릴 수 없다.
//
// 문구도 아직 손대지 않는다. 접두어('BAD REQUEST: ' 등)가 msg 에 그대로
// 들어 있고, 오타와 이스케이프 잔재도 원본 그대로다. 값 보존이 우선이다.
//
// 처음에는 app.js 의 resultStatusCode 리터럴에서 기계로 만들었다
// (tools/response-golden/gen-reason.js). 그 리터럴은 이제 없으므로 생성기는
// 더 이상 돌지 않는다 — 이 파일이 원본이고, 손으로 유지한다.
// 생성기는 값이 어디서 왔는지 남기는 근거로만 남겨 둔다.
//
// detail 은 "코드만 봐서는 어디서 났는지 모를 때" 만 붙인다. 응답 본문에는
// 나가지 않고 reply.respond 가 console.error 로 찍는다. 흔한 사유에 붙이면
// 정상 트래픽이 에러 로그를 채운다 — 404-1 이 실제로 그랬다.
// ─────────────────────────────────────────────────────────────────────────

var RSC = require('./rsc').RSC;
var LIMITS = require('./name_limits');   // 길이 사유 문구의 숫자 — 스키마를 넓힐 때 한 곳만 바꾼다
var NUMERIC = require('./numeric_attrs'); // 숫자 속성 목록과 상한 — 400-73 문구

// ── 키 규칙 (2026-09-06) ─────────────────────────────────────────────────
// 키의 접두는 곧 HTTP 상태다. 301-3·301-4·301-5(실제 405) 와 500-6(실제 400) 가
// 규칙을 어기고 있었고, 409-1~409-4 는 4005 를 409 로 내고 있었다(한 rsc 한 HTTP 위반).
// 여덟을 교정했다 — 501-3 · 501-4 · 404-9 · 400-67 · 405-13~15 · 400-66(2026-12-18 에 405-16 으로).
// test/reason-catalog.test.js 가 접두 = HTTP 를 잠근다. 남은 일 §5.6.

var REASON = {
    '400-1': { code: RSC.BAD_REQUEST, msg: "X-M2M-RI is none" },
    '400-2': { code: RSC.BAD_REQUEST, msg: "X-M2M-Origin header is Mandatory" },
    '400-3': { code: RSC.BAD_REQUEST, msg: "not supported resource type requested" },
    '400-7': { code: RSC.BAD_REQUEST, msg: "root tag of body does not match a known resource type", detail: 'parse_to_json: rootnm' },
    '400-8': { code: RSC.BAD_REQUEST, msg: "(aa, at, poa, acpi, srt, nu, mid, macp, rels, rqps, srv, csz, osd, asd, " +
                                           "daci, scp, dcse, adri, apri, airi, hael, hsl) attribute should be json array format" },
    '400-9': { code: RSC.BAD_REQUEST, msg: "(lbl) attribute should be json array format" },
    '400-10': { code: RSC.BAD_REQUEST, msg: "(enc.net) attribute should be json array format" },
    '400-12': { code: RSC.BAD_REQUEST, msg: "(pv.acr, pvs.acr) attribute should be json array format" },
    '400-13': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acor, pvs.acr.acor) attribute should be json array format" },
    '400-14': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco, pvs.acr.acco) attribute should be json array format" },
    '400-15': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.acip.ipv4, pvs.acr.acco.acip.ipv4) attribute should be json array format" },
    '400-16': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.acip.ipv6, pvs.acr.acco.acip.ipv6) attribute should be json array format" },
    '400-17': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.actw, pvs.acr.acco.actw) attribute should be json array format" },
    '400-18': { code: RSC.BAD_REQUEST, msg: "(uds, cas) attribute should be json array format" },
    // AE 알림 중계(ty 없는 POST 에 m2m:sgn 본문)를 지우면서(2026-09-06) 문구를 "ty 가 있어야
    // 한다" 로 좁혔다 — 예전 문구는 알림 본문이면 통과한다는 뜻이었다.
    '400-19': { code: RSC.BAD_REQUEST, msg: "POST must carry ty in Content-Type", detail: 'check_post_content_type' },
    '400-20': { code: RSC.BAD_REQUEST, msg: "Content-Type header is required", detail: 'check_notification' },
    // 400-21("X-M2M-RTU is none")이 여기 있었다 — rtu 가 없는 rt=2 는 잘못된 요청이 아니라 이 CSE 가
    // 지원하지 않는 것이라 501-7 로 옮겼다(2026-12-16). 번호는 다시 쓰지 않는다.
    '400-22': { code: RSC.BAD_REQUEST, msg: "'Not Present' attribute" },
    '400-23': { code: RSC.BAD_REQUEST, msg: ".acr must have values" },
    '400-24': { code: RSC.BAD_REQUEST, msg: "nu must have values" },
    '400-25': { code: RSC.BAD_REQUEST, msg: "attribute is not defined" },
    '400-26': { code: RSC.BAD_REQUEST, msg: "attribute is 'Mandatory' attribute" },
    '400-27': { code: RSC.BAD_REQUEST, msg: "expiration time is in the past" },
    '400-29': { code: RSC.BAD_REQUEST, msg: "mni is a negative value" },
    '400-30': { code: RSC.BAD_REQUEST, msg: "mbs is a negative value" },
    '400-31': { code: RSC.BAD_REQUEST, msg: "mia is a negative value" },
    '400-32': { code: RSC.BAD_REQUEST, msg: "contentInfo(cnf) format does not match" },
    '400-33': { code: RSC.MAX_NUMBER_OF_MEMBER_EXCEEDED, msg: "MAX_NUMBER_OF_MEMBER_EXCEEDED" },
    '400-34': { code: RSC.GROUP_MEMBER_TYPE_INCONSISTENT, msg: "member type is inconsistent with mt and csy is ABANDON_GROUP" },
    '400-35': { code: RSC.BAD_REQUEST, msg: "mgmtDefinition does not match the mgmtObj resource" },
    '400-36': { code: RSC.BAD_REQUEST, msg: "resource type is not supported for create" },
    '400-40': { code: RSC.BAD_REQUEST, msg: "body is empty" },
    '400-42': { code: RSC.BAD_REQUEST, msg: "ty does not match the body" },
    '400-43': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at POST request" },
    '400-44': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at GET request" },
    '400-45': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at PUT request" },
    '400-46': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at DELETE request" },
    '400-51': { code: RSC.BAD_REQUEST, msg: "requested mgmtObj does not match the body content type" },
    '400-52': { code: RSC.BAD_REQUEST, msg: "resource type is not supported for update" },
    '400-53': { code: RSC.BAD_REQUEST, msg: "this resource of mgmtObj is not supported" },
    '400-54': { code: RSC.BAD_REQUEST, msg: "cdn of flexContainer does not match the fcnt resource" },
    // Content-Type: application/json;ty 처럼 ty 에 값이 없는 경우.
    // 예전에는 ty_arr[1] 이 undefined 인 채 .replace 를 불러 워커가 죽었다.
    '400-55': { code: RSC.BAD_REQUEST, msg: "ty parameter of Content-Type has no value" },

    // ── ACP 가드레일 ──────────────────────────────────────────────────
    // 잘못된 ACP 는 조용히 저장됐다가 나중에 403 이나 500 으로 나타난다.
    // 그때는 어느 값이 문제였는지 알 방법이 없으므로 쓰는 시점에 막는다.
    // msg 는 정적이라 어느 원소가 문제인지 담지 못한다 — 그건 detail 로
    // 로그에만 남고, 관리 콘솔은 acp.validate_privileges 를 직접 불러 위치를 얻는다.
    '400-56': { code: RSC.BAD_REQUEST, msg: "privileges must be a JSON object", detail: 'acp: privileges shape' },
    '400-57': { code: RSC.BAD_REQUEST, msg: "acop must be an integer from 0 to 63", detail: 'acp: acop' },
    '400-58': { code: RSC.BAD_REQUEST, msg: "acor entries must be strings", detail: 'acp: acor' },
    '400-59': { code: RSC.BAD_REQUEST, msg: "actw must be a scheduleEntry (sec min hour day month weekday year)", detail: 'acp: actw' },
    '400-60': { code: RSC.BAD_REQUEST, msg: "acip cannot carry both ipv4 and ipv6", detail: 'acp: acip' },
    '400-61': { code: RSC.BAD_REQUEST, msg: "acpi entries must be strings", detail: 'acpi: element type' },
    '400-62': { code: RSC.BAD_REQUEST, msg: "acpi is too long to store (200 characters when serialized)", detail: 'acpi: length' },
    '400-63': { code: RSC.BAD_REQUEST, msg: "acpi refers to an accessControlPolicy that does not exist", detail: 'acpi: dangling' },

    // 이 CSE 는 json 만 다룬다. 요청 본문이 xml/cbor 이면 여기서 끊는다.
    //
    // 응답 쪽은 거절하지 않는다 — Accept 로 무엇을 요구받든 json 으로 답한다.
    // 물어봤을 뿐이고 우리는 그것을 만들지 않는다. 브라우저 기본 Accept 에는
    // application/xml 이 들어 있으므로, 그것까지 거절하면 브라우저로 열기만
    // 해도 400 이 된다.
    //
    // detail 은 응답에 안 나가고 reply.respond 가 console.error 로 찍는다.
    // 어떤 형식이 왔는지가 거기 남으므로 이 사유의 로그가 곧 계측이다.
    //
    // 키는 415-1 이다 — 4015 UNSUPPORTED_MEDIA_TYPE(HTTP 415, TS-0004 7.3.2.1). 옛 키 400-64(4000/400)는
    // Release 3 맞추기 3단계(2026-12-16)에서 옮겼다. 400-64 번호는 비워 둔다(다시 쓰지 않는다).
    '415-1': { code: RSC.UNSUPPORTED_MEDIA_TYPE, msg: "only json is supported; send the request body as application/json", detail: 'json_only' },
    // cty(contentType) 필터는 받지 않는다.
    //
    // 이 필터는 cin.cnf 와 정확 일치로 견준다. 그런데 cnf 에 들어가는 값은
    // **클라이언트가 보낸 것뿐**이다 — 서버가 Content-Type 헤더에서 유추하지
    // 않고, 안 보내면 빈 문자열이 저장된다. 배포 표본에서 거의 전부 빈 값이다.
    //
    // 그래서 두 가지가 동시에 일어난다.
    //   답이 틀린다   값을 채운 소수를 빼면 무엇을 물어도 0건이다. 클라이언트는
    //                 "그런 형식의 CIN 이 없다" 로 읽지만 사실은 서버가 모른다.
    //   느리다        cnf 에 인덱스가 없어 후보를 건당 찾아간다. 배포 EXPLAIN 으로
    //                 한 subtree 에서 rows 27,084,214 / cost 60,898,288 이다
    //                 (같은 부모에 cty 를 빼면 rows 93 / cost 110).
    //
    // **기본값을 빈 문자열 말고 다른 것으로 바꿔도 안 빨라진다.** 배포에서
    // 재 봤다 — cnf 가 실제로 채워진 subtree(walwal/training, cnf='text')에서
    // 맞는 값 / 안 맞는 값 / 필터 없음의 계획이 **완전히 같다**(cost 1271.55,
    // 같은 접근, 같은 행 수). 조건이 attached_condition 이라 후보를 **먼저
    // 가져온 뒤에** 값을 보기 때문이다. 값이 무엇이든 가져오는 비용은 같다.
    // 게다가 임의의 기본값을 넣으면 답이 다르게 틀린다 — 그 값을 물으면
    // 전건이 나오고, 다른 값을 물으면 여전히 0건이다.
    //
    // 인덱스로 풀 문제도 아니다. 값이 없는데 인덱스를 만들어도 답은 그대로
    // 틀리고, cin 은 1억4,560만 행 / 249GB 라 인덱스 하나가 매우 비싸다.
    // 그래서 **지원하지 않는다고 말한다.** 30초를 태우고 400 을 내는 것보다,
    // 처음부터 "그 필터는 없다" 를 알려주는 편이 정직하다.
    //
    // 되살리려면 cnf 를 채우는 것부터다 — 생성 경로에서 Content-Type 을 넣든,
    // 클라이언트에게 요구하든. 그 다음이 인덱스이고, 그 다음이 이 게이트 제거다.
    '400-65': { code: RSC.BAD_REQUEST,
                msg: "the cty filter is not supported by this CSE",
                detail: 'cty: unsupported filter' },
    // 본문을 다 받기 전에 끊는다. 실제 상한값은 로그(detail)에만 남긴다 —
    // 응답에 적으면 "얼마까지 되는지" 를 물어보지 않고 알아낼 수 있게 된다.
    '413-1':  { code: RSC.CONTENT_TOO_LARGE, msg: "request body is too large", detail: 'body_limit' },

    '403-1': { code: RSC.AE_NOT_ALLOWED, msg: "AE-ID is not allowed" },
    '403-2': { code: RSC.TARGET_NOT_SUBSCRIBABLE, msg: "this resource type cannot be created under the parent resource" },
    '403-3': { code: RSC.ACCESS_DENIED, msg: "ACCESS DENIED" },
    '403-4': { code: RSC.AE_NOT_ALLOWED, msg: "APP-ID in AE is not allowed" },
    '403-5': { code: RSC.ACCESS_DENIED, msg: "ACCESS DENIED (fanOutPoint)", detail: 'fopt: access check failed' },
    '403-6': { code: RSC.NO_MEMBERS, msg: "memberID in parent group is empty" },
    // 같은 AE-ID 로 다시 등록(옛 409-6, 4106/409). rn 이 같으면 409-5(4105)가 먼저다 —
    // resource.js 의 AE 생성 분기가 가른다.
    '403-7': { code: RSC.ORIGINATOR_HAS_ALREADY_REGISTERED, msg: "aei is already registered", detail: 'create_action: aei duplicate' },
    // ONLINE 인 세션(mms sst=2)의 osd·asd 를 sst 를 1(OFFLINE)로 바꾸지 않고 갱신 — resource.js 의 update_resource.
    '403-8': { code: RSC.SESSION_IS_ONLINE, msg: "session is online — set sst to 1 (OFFLINE) to change osd or asd" },
    // mms 를 만들 부모 AE 에 sessionCapabilities(scp)가 없다(TS-0004 7.4.56.2.1) — mms.build_mms.
    '403-9': { code: RSC.TARGET_HAS_NO_SESSION_CAPABILITY, msg: "parent AE has no sessionCapabilities (scp)" },
    // 원격 CSE 가 그룹 멤버 조회에 권한이 없다고(4103) 답했다 — grp.validate_members.
    '403-10': { code: RSC.RECEIVER_HAS_NO_PRIVILEGE, msg: "no privilege to retrieve the resource type of a remote member" },

    // detail 을 일부러 두지 않는다. 이 사유는 정상 운영에서 가장 흔한 404 이고,
    // reply.respond 가 detail 이 있으면 console.error 를 찍기 때문에
    // 평범한 404 마다 에러 로그가 쌓였다. 어느 함수가 냈는지는 코드를 보면
    // 바로 알 수 있어(get_target_url 한 곳뿐) 진단에 detail 이 필요 없다.
    '404-1': { code: RSC.NOT_FOUND, msg: "resource does not exist" },
    '404-3': { code: RSC.NOT_FOUND, msg: "CSEBase was not found" },
    '404-4': { code: RSC.NOT_FOUND, msg: "group resource does not exist" },
    '404-5': { code: RSC.NOT_FOUND, msg: "response did not come from fanOutPoint" },
    // 404-6 · 404-7 · 404-8(AE 알림 중계의 사유 셋)과 400-47 · 405-10~12(그 경로의 poa 프로토콜
    // 사유)가 여기 있었다 — 경로째 지웠다(2026-09-06). forward_http 가 404-7 을 빌려 쓰던
    // 자리는 404-10 으로.
    // remoteCSE 의 poa 가 비어 포워딩할 곳이 없다(옛 301-5). 예전에는 이 상황에서 콜백이
    // 아예 불리지 않아 요청이 매달렸고, 그 뒤로는 OPERATION_NOT_ALLOWED(405)로 나가
    // "메서드가 안 된다" 는 뜻이 됐다. 대상에 닿을 수 없는 것이니 TS-0009 대로 5103/404.
    // poa 는 미지정 시 [] 가 기본값이라 드물지 않다.
    '404-9': { code: RSC.TARGET_NOT_REACHABLE, msg: "remoteCSE has no point of access" },
    // remoteCSE 포워딩에서 상류가 답하지 않았다(연결 실패 · 타임아웃 · 본문 못 받음).
    // forward_http 는 지워진 AE 알림 중계의 404-7("AE for notification does not exist")을
    // 빌려 쓰고 있었다 — 뜻이 어긋나 따로 둔다(2026-09-06).
    '404-10': { code: RSC.TARGET_NOT_REACHABLE, msg: "remoteCSE did not respond" },

    '405-1': { code: RSC.OPERATION_NOT_ALLOWED, msg: "CSEBase can not be created by others" },
    '405-3': { code: RSC.OPERATION_NOT_ALLOWED, msg: "requested resource type is not supported" },
    '405-4': { code: RSC.OPERATION_NOT_ALLOWED, msg: "rt query is not supported" },
    '405-5': { code: RSC.OPERATION_NOT_ALLOWED, msg: "creating this resource is not supported" },
    // 부모 컨테이너의 disr 이 true — 그 아래 cin(la · ol 포함)의 조회·삭제를 막는다(mobius/disable_retrieval.js)
    '405-6': { code: RSC.OPERATION_NOT_ALLOWED, msg: "disr attribute is true" },
    '405-7': { code: RSC.OPERATION_NOT_ALLOWED, msg: "Update cin is not supported" },
    '405-8': { code: RSC.OPERATION_NOT_ALLOWED, msg: "req is not supported when put request" },
    '405-9': { code: RSC.OPERATION_NOT_ALLOWED, msg: "csebase is not supported when put request" },
    // 옛 409-1 · 409-2 · 409-4. 4005 를 409 로 내던 CONFLICT_OPERATION 항목을 없애며 405 로.
    '405-13': { code: RSC.OPERATION_NOT_ALLOWED, msg: "can not use post, put method at latest resource" },
    '405-14': { code: RSC.OPERATION_NOT_ALLOWED, msg: "can not use post, put method at oldest resource" },
    '405-15': { code: RSC.OPERATION_NOT_ALLOWED, msg: "requested resource is not supported" },
    // rn 이 예약어(la · ol · latest · oldest)다 — ATS DMR_CRE_010·011 이 4005 를 기대한다(2026-12-18).
    // 2026-09-06 에 잘못된 값이라 400-66(4000)으로 보냈었다.
    '405-16': { code: RSC.OPERATION_NOT_ALLOWED, msg: "resource name can not use that is keyword" },

    '406-1': { code: RSC.NOT_ACCEPTABLE, msg: "can not create cin because mni value is zero" },
    '406-2': { code: RSC.NOT_ACCEPTABLE, msg: "can not create cin because mbs value is zero" },
    '406-3': { code: RSC.NOT_ACCEPTABLE, msg: "cs is exceed mbs" },

    // 409-1 ~ 409-4(CONFLICT_OPERATION, 4005/409)가 여기 있었다 — 405-13~16 으로.
    '409-5': { code: RSC.ALREADY_EXISTS, msg: "resource already exists" },
    // 409-6(aei 중복, 4106/409)은 403-7(4117)로 옮겼다(2026-12-15).
    // 팬아웃 순환 — 지나온 그룹 경로(x-mobius-fopt-path)에 이 그룹이 이미 있다(app.js 의 run_fanout).
    '409-7': { code: RSC.GROUP_REQUEST_IDENTIFIER_EXISTS, msg: "group is already on the fanOutPoint path (loop)" },


    '500-1': { code: RSC.INTERNAL_SERVER_ERROR, msg: "database error" },
    '500-2': { code: RSC.SUBSCRIPTION_VERIFICATION_INITIATION_FAILED, msg: "SUBSCRIPTION_VERIFICATION_INITIATION_FAILED" },
    '500-4': { code: RSC.INTERNAL_SERVER_ERROR, msg: "resource could not be created", detail: 'create_action: insert failed' },
    '500-5': { code: RSC.INTERNAL_SERVER_ERROR, msg: "DB Error : No Connection Pool" },
    // 탐색이 문장 상한에 걸린 경우. DB 고장이 아니라 "이 범위를 감당 못 한다" 다.
    // 예전에는 500 "database error" 로 뭉개져서 호출자가 무엇을 고쳐야 할지
    // 알 수 없었다 — 30초를 기다린 끝에 받는 응답이 그것뿐이었다.
    //
    // **BAD_REQUEST 다(예전에는 INTERNAL_SERVER_ERROR).** 서버가 고장난 것이
    // 아니라 요청의 범위가 감당 밖이다. 같은 요청을 다시 보내면 반드시 또
    // 실패하므로, "재시도하면 될 수도 있다" 를 뜻하는 5xx 는 호출자를
    // 오해시킨다 — 30초를 태우고 같은 응답을 받는 일이 반복된다.
    // 고칠 사람은 호출자이고, 무엇을 고쳐야 하는지는 msg 에 있다.
    //
    // 이 사유가 남은 자리(2026-09-02 기준): sza / szb 처럼 cin 을 조인하는 필터.
    //
    // **비용은 cty 와 같다.** 배포 EXPLAIN 으로 확인했다 — 옵티마이저가
    // cin_ri_idx(pi, ri, cs) 가 아니라 PRIMARY(ri, pi) 로 조인하고, InnoDB 에서
    // PRIMARY 는 곧 행이므로 cs 를 보든 cnf 를 보든 후보마다 클러스터드 인덱스를
    // 한 번씩 찾아간다. 세 계획의 cost 가 같았다(맞는 값/안 맞는 값/필터 없음
    // 모두 1271.55). 코드 주석이 "cs 는 인덱스에 담겨 끝난다" 고 말하던 것은
    // 사실과 다르다.
    //
    // 그런데도 sza / szb 는 받는다. cty 와 갈리는 것은 속도가 아니라 **정확성**이다.
    //   cs   서버가 채운다. 답이 맞다. 느릴 뿐이라 범위를 좁히면 된다.
    //   cnf  클라이언트가 준 것뿐이고 대부분 비어 있다. 범위를 좁혀도 답이 틀린다.
    // 그래서 하나는 상한으로 묶어 두고, 다른 하나는 아예 받지 않는다(아래 400-65).
    // 옛 500-6 — 값은 그대로 BAD_REQUEST 고 키 접두만 HTTP(400)에 맞췄다.
    '400-67': { code: RSC.BAD_REQUEST,
                msg: "discovery scope too large — narrow the target path, " +
                     "add a ty filter, or use cra/crb to bound the time range",
                detail: 'search_lookup: statement timeout' },
    // 생성 시 이름·경로·AE-ID 길이 — 한계는 oneM2M 이 아니라 이 CSE 의 저장소다(lookup.rn · ri · sri).
    // 넘으면 MySQL strict 모드가 "Data too long" 으로 거절해 500 이 나갔다. 문구는 상수에서
    // 만들어 스키마를 넓힐 때 어긋나지 않게 한다 (mobius/name_limits.js).
    '400-68': { code: RSC.BAD_REQUEST,
                msg: "resource name exceeds " + LIMITS.RN_MAX + " characters (this CSE stores names up to " + LIMITS.RN_MAX + ")" },
    '400-69': { code: RSC.BAD_REQUEST,
                msg: "resource path exceeds " + LIMITS.PATH_MAX + " characters (this CSE stores structured paths up to " +
                     LIMITS.PATH_MAX + " — the tree is too deep or the names too long)" },
    '400-70': { code: RSC.BAD_REQUEST,
                msg: "AE-ID exceeds " + LIMITS.ID_MAX + " characters (this CSE stores identifiers up to " + LIMITS.ID_MAX + ")" },
    // 만들 리소스의 생성자(cr = X-M2M-Origin)가 cr 컬럼(11개 표 모두 45)보다 길다. MySQL 에서 500
    // 이던 자리다(2026-12-10 실측). 넓히지 않기로 했다(사용자 결정 A) — mobius/name_limits.js.
    '400-75': { code: RSC.BAD_REQUEST,
                msg: "originator (X-M2M-Origin) exceeds " + LIMITS.CREATOR_MAX + " characters " +
                     "(this CSE stores the creator of a resource up to " + LIMITS.CREATOR_MAX + ")" },
    // 목록 속성(lbl·nu·mid·poa·enc.net …)의 원소가 null. 원소를 문자열로 읽는 자리(sub 의
    // nu 검증 · grp 의 멤버 확인)가 그 null 에서 워커를 죽였다(2026-12-08 실측). 받아서
    // 저장하면 알림·주소 해석이 나중에 같은 값을 읽는다 — 그래서 입구(app.js 의
    // parse_body_format)에서 끊는다.
    '400-71': { code: RSC.BAD_REQUEST, msg: "list attribute must not contain null entries" },
    // 갱신에서 null 은 "그 속성을 지워라" 다(oneM2M). 생성 필수 속성(create_m_attr_list)은
    // 지울 수 없다 — resource.js 의 null_on_update. 그대로 받으면 smd dcrp·dsp · nod ni ·
    // csr rr · mms asd 가 200 으로 비었다(2026-12-08 실측).
    '400-72': { code: RSC.BAD_REQUEST, msg: "mandatory attribute can not be deleted" },
    // 숫자 속성에 0 이상의 정수가 아닌 값 — 입구(app.js 의 parse_body_format)가 mobius/numeric_attrs.js
    // 로 본다. 받아 두면 SQLite 는 무엇이든 저장하고 MySQL 은 500 을 냈다(2026-12-09 실측).
    '400-73': { code: RSC.BAD_REQUEST,
                msg: "numeric attribute (" + NUMERIC.NUMERIC.join(', ') + ") must be a non-negative integer " +
                     "no larger than " + NUMERIC.MAX_SAFE + " (mia: " + NUMERIC.LIMIT.mia + ")" },
    // 저장 폭을 넘는 값 — 입구(app.js 의 parse_body_format)가 name_limits.check_stored 로 본다.
    // ae nl·csz·srv · csr srv 를 저장하기 시작하면서(2026-12-10) 넘는 값이 MySQL 에서 500 이
    // 되지 않게 400 으로 끊는다. 400-68~70 과 같이 이 CSE 의 저장 한계라고 말한다.
    '400-74': { code: RSC.BAD_REQUEST,
                msg: "attribute value exceeds what this CSE stores (characters, lists counted as JSON text: " +
                     LIMITS.stored_summary() + ")" },
    // 불리언 속성에 true · false 가 아닌 값 — 입구가 numeric_attrs.BOOLEAN 으로 본다(2026-12-10,
    // sub ln 으로 시작해 ae·csr rr · cnt disr · mgmtObj 의 불리언까지).
    // 받아 두면 그대로 저장되고 응답은 false 다(responder 가 'true' 만 참으로 읽는다) — 1 · "yes" 를
    // 보낸 클라이언트는 켰다고 믿는다.
    '400-76': { code: RSC.BAD_REQUEST,
                msg: "boolean attribute (" + NUMERIC.BOOLEAN.join(', ') + ") must be true or false" },
    // 문자열이어야 하는 자리에 객체·배열 — ae·csr nl(nodeLink, URI 하나)과 ae csz 의 원소(MIME 형식).
    // 입구(app.js 의 parse_body_format)가 본다. 받아 두면 MySQL 생성은 500(드라이버가 배열을 펼쳐
    // 열 수가 어긋난다), 갱신은 보낸 값을 돌려주면서 "[object Object]" 를 저장했다(2026-12-10 실측).
    // csz 자체가 목록이 아니면 400-8 이다(lbl 의 400-9 와 원소 null 의 400-71 을 가른 것과 같다).
    // Release 3 맞추기 2단계(2026-12-15)에서 or·mei·egid·aid·nfu 와 새 목록 속성의 원소를 더했다(app.js 의 STRING_ATTRS ·
    // STRING_LIST_ATTRS). nu·poa·mid 의 원소는 2026-12-30 — 받아 두면 주소로 읽다가 워커가 죽었다.
    // rn 부터 cnd 까지는 2026-12-31 — 문자열로 바꾸거나 split 을 부르다가 워커가 죽었다.
    '400-77': { code: RSC.BAD_REQUEST, msg: "(nl, soi, or, mei, egid, aid, nfu, rn, cnf, gpi, su, gn, api, apn, cb, csi, tri, lou, lot, " +
                                            "lor, lon, ni, hcl, mgca, dcrp, dsp, soe, cnd) attribute and (nu, poa, mid, csz, osd, asd, daci, scp, dcse, adri, " +
                                            "apri, airi, hael, hsl) entries should be strings" },
    // 복합형 속성(esi·ape·spty·nar·conr)에 객체가 아닌 값 — 입구(app.js 의 OBJECT_ATTRS)가 본다(2026-12-15).
    // 저장·반환만 하는 속성이라 안은 보지 않는다. 받아 두면 문자열·목록이 JSON 으로 저장되어 규격과 다른
    // 모양으로 돌아간다.
    '400-79': { code: RSC.BAD_REQUEST, msg: "(esi, ape, spty, nar, conr) attribute should be a json object" },
    // 실수 속성(hd_tempe curT0)에 유한한 숫자가 아닌 값 — 입구가 numeric_attrs.FLOAT 로 본다(2026-12-10).
    // 400-73 은 "0 이상의 정수" 라 온도(음수·소수)를 담지 못해 따로 둔다. 받아 두면 "warm" · "1e400" 이
    // 201 로 저장되고 응답이 null 을 냈다.
    '400-78': { code: RSC.BAD_REQUEST,
                msg: "numeric attribute (" + NUMERIC.FLOAT.join(', ') + ") must be a finite number " +
                     "(no longer than " + NUMERIC.FLOAT_MAX_LEN + " characters as text)" },
    // et(expirationTime)가 m2m:timestamp 가 아니다(TS-0004 6.3.3) — mobius/et_rules.js. 받아 두면 문자열
    // 비교로 만료를 판정하는 자리(관리 콘솔의 만료 목록 · 구독 enc 의 exb/exa)가 엉뚱한 답을 낸다
    // (Release 3 맞추기 3단계, 2026-12-16). 400-81(더 늦게 만료되는 자식)은 2026-12-17 에 뺐다 — et 는
    // 부모와 자식을 엮지 않는다(사용자 결정, et_rules.js 머리말).
    '400-80': { code: RSC.BAD_REQUEST, msg: "expirationTime must be a timestamp YYYYMMDDThhmmss (optionally ,ffffff)" },
    // 구독 enc(eventNotificationCriteria)와 nct — mobius/sub_enc.js(Release 3 맞추기 4단계, 2026-12-16).
    // net 이 없는 enc 는 받는다(net 1 이다, TS-0004 7.5.1.2.2) — 그래서 옛 400-11(net 없음)은 없다.
    '400-82': { code: RSC.BAD_REQUEST, msg: "(enc) attribute should be a json object" },
    '400-83': { code: RSC.BAD_REQUEST,
                msg: "(enc) condition has an invalid value — net 1~8, crb/cra/ms/us/exb/exa timestamps, sts/szb >= 1, " +
                     "stb/sza >= 0, atr a list of attribute names, chty a list of resource types, fo 1 or 2" },
    // 갱신으로 Blocking_Update(7)를 넣을 수 없다(TS-0004 7.4.8.2.3 Recv-6.4).
    '400-84': { code: RSC.BAD_REQUEST, msg: "(enc.net) Blocking_Update (7) can not be set by an update" },
    // chty 에 구독한 리소스의 자식이 될 수 없는 타입이 있다(TS-0004 7.4.8.2.1 · 7.4.8.2.3 Recv-6.5) — 표는 mobius/child_types.js.
    '400-85': { code: RSC.BAD_REQUEST, msg: "(enc.chty) contains a type that can not be a child of the subscribed-to resource" },
    // nct 는 1~4 이고 net 마다 받는 값이 정해져 있다(TS-0001 V3.22 표 9.6.8-4).
    '400-86': { code: RSC.BAD_REQUEST,
                msg: "(nct) must be 1, 2, 3, or 4 and fit (enc.net) — notificationEventType 6 only with 4 (Trigger Payload), " +
                     "7 only with 2 (modified attributes), 4 only with notificationEventType 6" },
    // filterCriteria 의 숫자 조건(TS-0004 6.3.5.8, mobius/filter_criteria.js) — ATS DIS_007. ofst 0 은 받는다(배포 클라이언트).
    '400-87': { code: RSC.BAD_REQUEST,
                msg: "filter criteria has an invalid value — sts/szb/lvl integers >= 1, stb/sza/lim/ofst integers >= 0" },
    // 구독의 net 6(AE 트리거) · 7(Blocking_Update)은 혼자만 쓴다(TS-0001 V3.22 표 9.6.8-3 · 9.6.8-4, mobius/sub_enc.js).
    '400-88': { code: RSC.BAD_REQUEST,
                msg: "(enc.net) notificationEventType 6 and 7 can not be combined with other values" },
    // 주소로 읽을 수 없는 nu · poa(mobius/poa.js 의 readable) — 'http://[abc' 나 포트 99999. 받아 두면 알림 · 원격 CSE 전달이
    // 그 값을 읽다가 워커가 죽었다(2026-12-30).
    '400-89': { code: RSC.BAD_REQUEST, msg: "(nu, poa) entries should be readable as an address (host, port up to 65535)" },
    // ACP acip 의 모양(acp.validate_privileges, 2026-12-31) — 객체가 아니거나, ipv4 · ipv6 가 아닌 이름이 있거나, 그 값이
    // null · '' · false 면(다른 값은 400-15 · 400-16 이 먼저 본다) 평가가 못 읽어 잠그려던 ACP 가 열린다. 원소에 {"toString":1} 을
    // 받아 두면 비교가 던져 그 ACP 가 붙은 리소스의 조회가 500 이었다.
    // 읽을 수 없는 대역('10.0.0.0/33')도 여기다 — 받아 두면 어느 주소와도 안 맞아 허용하려던 쪽이 막힌다(mobius/ip_range.js).
    '400-90': { code: RSC.BAD_REQUEST,
                msg: "acip must be an object with only ipv4 or ipv6, a list of address strings or ranges such as 10.0.0.0/8" },
    // ACP 규칙이나 acco 원소에 규격(TS-0004 표 6.3.5.27-1)에 없는 이름이 있다(acp.validate_privileges, 2026-12-31). 평가가
    // 그 조건을 없는 것으로 읽어 잠그려던 ACP 가 열렸다.
    '400-91': { code: RSC.BAD_REQUEST,
                msg: "acr entries may only have acor, acop, acco, acod, acaf, and acco entries only actw, acip, aclr" },
    // 상류(원격 CSE 나 AE)가 json 이 아닌 것을 돌려준 경우.
    //
    // 이 CSE 는 json 만 만든다고 선언했다. 상류의 응답을 그대로 흘려보내면
    // **우리가 xml 을 내보낸 것**이 된다. 형식만 json 이라고 붙이면 더 나쁘다 —
    // 내용과 이름이 어긋난다. 그래서 흘려보내지 않고 여기서 끊는다.
    //
    // 나가는 요청에 Accept: application/json 을 붙이므로, 규격을 지키는
    // 상류라면 이 사유는 나지 않는다. 나면 상류가 그것을 무시한 것이다.
    // detail 에 실제로 받은 형식이 남는다 — 어느 상대가 그러는지 알아야 한다.
    '500-7': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "upstream returned a body this CSE cannot relay",
               detail: 'relay: non-json content-type' },
    // 정산기가 받은 결과 객체(out)가 잘못됐다 — 모르는 rsc 이름이나 shape, 또는
    // 본문 조립이 던졌다. 클라이언트 탓이 아니라 **생산자(resource.js 등)의
    // 프로그래밍 오류**다. 던지면 커넥션 반납을 못 하고 backstop 이 워커를
    // 죽이므로, 요청 하나의 500 으로 가둔다. 무엇이 틀렸는지는 [settle] 로그에 있다.
    '500-8': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "internal error",
               detail: 'settle.done: bad result object' },
    // 라우트의 마지막 단계가 응답하지 않고 다음으로 넘겼다(mobius/http/step_runner.js) — 단계 배열을
    // 잘못 짠 **프로그래밍 오류**다. 그대로 두면 요청이 매달려 커넥션이 묶이므로 500 으로 끝낸다.
    '500-9': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "internal error: request was not answered",
               detail: 'step_runner: last step passed on' },
    // 백엔드 이름을 말하지 않는다. 여기 "the SQLite backend" 라고 적혀 있었는데
    // **틀린 문장이었다** — 이 사유는 SQLite 라서 나가는 것이 아니라, 어댑터가
    // supportedResourceTypes 목록을 선언했고 요청한 타입이 그 목록에 없어서
    // 나간다. 지금 그 목록을 선언한 어댑터가 sqlite 하나뿐이라 우연히 맞았을 뿐,
    // 부분 지원 상태의 새 백엔드를 붙이면 클라이언트가 쓰지도 않는 DB 이름을 듣는다.
    '501-2': { code: RSC.NOT_IMPLEMENTED,
               msg: "this resource type is not supported by the configured storage backend" },
    // remoteCSE 포워딩에서 우리가 구현하지 않은 방식(옛 301-3 · 301-4, 그때는 4005/405 로 나가
    // "메서드가 안 된다" 는 뜻이 됐다). 구현하지 않은 것이니 NOT_IMPLEMENTED.
    '501-3': { code: RSC.NOT_IMPLEMENTED, msg: "forwarding with mqtt is not supported" },
    '501-4': { code: RSC.NOT_IMPLEMENTED, msg: "protocol in poa of csr is not supported" },
    // rt=1(nonBlockingRequestSynch). <request> 리소스가 없는 CSE 의 원문 응답이다(TS-0004 7.3.2.2).
    '501-5': { code: RSC.NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED, msg: "non-blocking synchronous request (rt=1) is not supported" },
    // 내용 기반 탐색 조건(cfs · cfq). 원문은 지원하지 않는 CSE 가 NOT_IMPLEMENTED 로 답하게 한다
    // (TS-0004 7.3.3.17.13.2). resource.js 의 presearch_action 이 DB 에 가기 전에 끊는다.
    '501-6': { code: RSC.NOT_IMPLEMENTED, msg: "content-based discovery (cfs, cfq) is not supported" },
    // rt=2 에 X-M2M-RTU 가 없다. 원문은 결과를 Originator 에게 보내라고 하지만(TS-0004 7.5.1.2.5) 지원하지
    // 않는다(사용자 결정 2026-12-16) — 결과는 요청자가 X-M2M-RTU 에 적은 곳으로만 보낸다. Originator 의 poa 는
    // 등록 때 검증하지 않은 값이고, rt=2 AE 등록이면 그 AE 가 아직 없다. app.js 의 accept_nonblocking 이 낸다.
    '501-7': { code: RSC.NOT_IMPLEMENTED, msg: "non-blocking asynchronous request (rt=2) without X-M2M-RTU is not supported" },
    // 구독 enc 의 om(operationMonitor) · md(missingData)는 받지 않는다(사용자 결정 2026-12-16) — 저장해 두면
    // 알림이 안 가는데 구독자는 감시한다고 믿는다. md 는 timeSeries 용이고 이 CSE 에 timeSeries 가 없다. mobius/sub_enc.js.
    '501-8': { code: RSC.NOT_IMPLEMENTED, msg: "(enc) operationMonitor (om) and missingData (md) are not supported" }
};

// app.js 가 쓰던 { key: [status, rsc, msg] } 형태를 그대로 만들어 준다.
// 호출부 60곳(직접 인덱싱 47 + 래퍼 13)이 바뀌지 않고 동작한다.
// status 는 문자열이어야 한다 — 기존 표가 '400' 처럼 문자열이었다.
function toLegacyTable() {
    var out = {};
    Object.keys(REASON).forEach(function (k) {
        var r = REASON[k];
        out[k] = [String(r.code.http), r.code.rsc, r.msg];
    });
    return out;
}

// 사유 하나를 꺼낸다. 없으면 null (호출부가 판단한다).
function get(key) {
    return Object.prototype.hasOwnProperty.call(REASON, key) ? REASON[key] : null;
}

// 기동 시 1회 도는 자체 점검. 문제 목록을 돌려준다 (빈 배열이면 정상).
//
// 파일시스템을 훑는 검사(아무도 참조하지 않는 사유가 있는가 등)는 여기 넣지
// 않는다 — 기동 경로에서 소스 16개를 읽는 비용이 아깝고, 그런 검사는
// test/reason-catalog.test.js 가 이미 한다. 여기서는 메모리 안에서 끝나는
// 불변식만 본다.
function selfCheck() {
    var problems = require('./rsc').assertComplete();
    var catalog = require('./rsc').RSC;

    var byMsg = {};
    Object.keys(REASON).forEach(function (k) {
        var r = REASON[k];

        // code 가 카탈로그의 실제 항목인가
        var known = false;
        for (var c in catalog) {
            if (Object.prototype.hasOwnProperty.call(catalog, c) && catalog[c] === r.code) {
                known = true;
                break;
            }
        }
        if (!known) { problems.push(k + ': code 가 RSC 카탈로그 항목이 아니다'); }

        if (typeof r.msg !== 'string' || r.msg === '') {
            problems.push(k + ': msg 가 비었거나 문자열이 아니다');
        }
        else {
            // 결과 코드 접두어는 rsc 가 이미 나른다. 문구에 되풀이하지 않는다.
            if (/^[A-Z_ ]{3,}:/.test(r.msg)) { problems.push(k + ': 문구에 접두어가 있다 — ' + r.msg); }
            // 내부 식별자가 클라이언트 응답으로 나가면 안 된다. detail 로 옮긴다.
            if (/\[[A-Za-z_.]+\]/.test(r.msg) || /\([a-z]+_[a-z_]+\)/.test(r.msg)) {
                problems.push(k + ': 문구에 내부 식별자가 있다 — ' + r.msg);
            }
            if (!byMsg[r.msg]) { byMsg[r.msg] = []; }
            byMsg[r.msg].push(k);
        }

        if (r.detail !== undefined && typeof r.detail !== 'string') {
            problems.push(k + ': detail 이 문자열이 아니다');
        }
    });

    Object.keys(byMsg).forEach(function (m) {
        if (byMsg[m].length > 1) {
            problems.push('같은 문구를 쓰는 사유가 여럿이다: ' + byMsg[m].join(', ') + ' — ' + m);
        }
    });

    return problems;
}

// 점검 결과를 로그로 남긴다. 문제가 있어도 기동을 막지 않는다 —
// 운영 배포에서 서버가 안 뜨는 쪽이 카탈로그 흠결보다 위험하다.
// 클러스터 마스터에서 한 번만 부른다 (워커마다 부르면 같은 줄이 16번 찍힌다).
function reportSelfCheck() {
    var problems = selfCheck();
    if (problems.length === 0) {
        console.log('[reason] 자체 점검 통과 — 사유 ' + Object.keys(REASON).length + '개');
        return 0;
    }
    console.error('[reason] 자체 점검에서 문제 ' + problems.length + '건 (기동은 계속한다)');
    problems.forEach(function (p) { console.error('  - ' + p); });
    return problems.length;
}

module.exports = {
    REASON: REASON,
    toLegacyTable: toLegacyTable,
    get: get,
    selfCheck: selfCheck,
    reportSelfCheck: reportSelfCheck
};
