// 요청 본문의 형식 검사 — app.js 에서 옮겼다(2026-12-24, 구조 개편 2번).
//
// parse_body_format 이 입구다: 본문을 JSON 으로 읽고(parse_to_json), 긴 이름을 짧은 이름으로 바꾸고
// (make_short_nametype), 속성마다 모양(문자열 · 목록 · 객체 · 숫자 · 불리언)을 본다. 규칙의 표는
// numeric_attrs · name_limits · sub_enc 에 있고 여기서는 부르기만 한다.

var name_limits = require('../name_limits');

// 숫자 속성의 입구 검사 — parse_body_format 이 부른다 (400-73)
var numeric_attrs = require('../numeric_attrs');

// 구독 enc 의 모양 검사 — parse_body_format 이 부른다(400-82~84 · 501-8)
var sub_enc = require('../sub_enc');

// nu · poa 가 주소로 읽히는 값인가 — parse_body_format 이 부른다(400-89)
var poa_util = require('../poa');

exports.parse_body_format = parse_body_format;
exports.parse_to_json = parse_to_json;

function make_short_nametype(body_Obj) {
    if (body_Obj[Object.keys(body_Obj)[0]]['$'] != null) {
        if (body_Obj[Object.keys(body_Obj)[0]]['$'].rn != null) {
            body_Obj[Object.keys(body_Obj)[0]].rn = body_Obj[Object.keys(body_Obj)[0]]['$'].rn;
        }
        delete body_Obj[Object.keys(body_Obj)[0]]['$'];
    }

    var arr_rootnm = Object.keys(body_Obj)[0].split(':');

    if(arr_rootnm[0] === 'hd') {
        var rootnm = Object.keys(body_Obj)[0].replace('hd:', 'hd_');
    }
    else {
        rootnm = Object.keys(body_Obj)[0].replace('m2m:', '');
    }

    body_Obj[rootnm] = body_Obj[Object.keys(body_Obj)[0]];
    delete body_Obj[Object.keys(body_Obj)[0]];

    for (var attr in body_Obj[rootnm]) {
        if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], attr)) {
            // cin 의 con 은 받은 타입을 지킨다 — 0 과 "0" 은 다르다(mobius/con_value.js). 타입을 적을
            // 자리(cin.con_type, migrations/020)가 있을 때만이다. 없으면 지금까지처럼 문자열로 바꾼다 —
            // 저장한 뒤 다시 읽으면 어차피 문자열이라, 생성 응답과 조회가 갈리지 않게.
            if (rootnm === 'cin' && attr === 'con' && global.cin_has_con_type) {
            }
            else if (typeof body_Obj[rootnm][attr] === 'boolean') {
                body_Obj[rootnm][attr] = body_Obj[rootnm][attr].toString();
            }
            else if (typeof body_Obj[rootnm][attr] === 'string') {
            }
            else if (typeof body_Obj[rootnm][attr] === 'number') {
                body_Obj[rootnm][attr] = body_Obj[rootnm][attr].toString();
            }
            else {
            }
        }
    }
}

// 프로토콜 프록시(mqtt/ws/coap)가 받은 메시지를 객체로 바꾼다.
//
// 호출부는 rsc 가 '1' 이면 result 를 곧바로 역참조한다. 그래서 '1' 은
// "파싱이 성공했다" 가 아니라 "역참조해도 되는 객체를 준다" 는 뜻이어야 한다.
//
// 그 둘이 어긋나 있었다. cbor.decodeFirst('f6') 는 err 없이 null 을 준다 —
// CBOR 의 null 값이라 파서 입장에서는 정상이다. 그런데 '1' 로 넘기면
// pxy_ws.js:225 의 jsonObj['m2m:rqp'] 가 null 을 역참조한다.
// 프록시는 cluster.isMaster 블록에서 require 되므로 워커가 아니라
// **마스터가 죽고, 워커 재시작 로직까지 함께 사라진다.**
//
// 실측: WS 7577(인증 없음)에 subprotocol onem2m.r2.0.cbor 로 붙어
// 1바이트 0xF6 을 보내면 리스닝 포트가 전부 사라졌다.
//
// 최상위가 객체가 아니면(null, 숫자, 문자열, 배열) 어차피 oneM2M 요청이
// 아니므로 여기서 실패로 돌린다.
function usable_object(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
}

// global.make_json_obj 가 여기 있었다. **2026-09-04 에 지웠다.**
//
// 프로토콜 프록시 3종만 부르던 함수다 — pxy_mqtt 3곳, pxy_ws 2곳이 전부였고
// 그 셋을 지우면서 호출자가 0이 됐다. 코어의 본문 파싱은 아래 parse_body 가
// 한다(본문을 한 번만 읽는다).
//
// 지운 근거와 되살릴 때 필요한 접점은
// docs/superpowers/reports/2026-09-04-protocol-proxy-removal.md 에 있다.
// 되살린다면 시그니처는 (str, callback) 이다 — 2026-09-01 에 bodytype 인자가
// 빠졌으므로 옛 3인자로 부르면 조용히 틀린다.

// make_json_arraytype 을 걷어냈다 (2026-08-31).
// XML 파서가 만든 결과에서 "원소가 하나면 배열이 아니라 값" 이 되는 것을
// 배열로 되돌리는 함수였다. 호출처가 xml 분기 둘뿐이라 함께 죽었다.
// JSON.parse 는 배열을 배열로 주므로 json 경로에는 필요가 없다.

// 요청 본문을 딱 한 번 읽는다.
//
// 예전에는 같은 본문을 두 번 파싱했다 — check_resource_supported 가
// make_json_obj 로 한 번, parse_body_format 이 parse_to_json 으로 또 한 번.
// 두 파싱이 서로 다른 정규화를 적용해서(앞은 원문 키, 뒤는 접두를 뗀 키),
// 그 어긋남이 몇몇 400 판정을 우연히 만들어 내고 있었다.
//
// 이제 한 번만 읽고, 정규화 전 원문 키를 request.rawRootKey 에 남긴다.
// ty 결정은 원문 키로 한다 — 옛 check_resource_supported 와 같은 입력이라
// 판정이 그대로 보존된다.
function parse_to_json(request, callback) {
    if (request.bodyParsed) {
        callback('200');
        return;
    }

    // 파서가 성공했다고 최상위가 객체인 것은 아니다. cbor.decodeFirst 는
    // 'f6'(CBOR null)에 err 없이 null 을 주고, JSON.parse('3') 은 숫자를 준다.
    // 그대로 Object.keys 에 넣으면 던지는데, cbor 콜백은 비동기라 바깥 try 를
    // 벗어난다. db.getConnection 콜백 안이라 빌린 커넥션도 새어 나갔다.
    //
    // 실측: POST /Mobius, Content-Type: application/cbor, 본문 'f6' 한 건으로
    // 워커가 죽었다.
    function settle(result) {
        if (!usable_object(result)) {
            return false;
        }
        request.rawRootKey = Object.keys(result)[0];
        request.pc = result;
        make_short_nametype(request.pc);
        return true;
    }

    try {
        if (!settle(JSON.parse(request.body.toString()))) {
            callback('400-7');
            return;
        }

        if (Object.keys(request.pc)[0] == 'undefined') {
            callback('400-7');
        }
        else {
            request.rootnm = Object.keys(request.pc)[0];
            request.bodyParsed = true;
            callback('200');
        }
    }
    catch (e) {
        callback('400-7');
    }
}

// 목록의 원소 중 null(또는 undefined)이 있는가. 원소를 문자열로 읽는 자리가 그 null 에서
// 워커를 죽였다 — sub 의 nu 검증(url.parse), grp 의 멤버 확인(charAt). 2026-12-08 실측.
function has_null_entry(list) {
    for (var i = 0; i < list.length; i++) {
        if (list[i] == null) {
            return true;
        }
    }
    return false;
}

// 목록의 원소가 전부 문자열인가. 입구(make_short_nametype)는 맨 위 값만 문자열로 바꾸고 목록
// 안은 건드리지 않는다.
function all_strings(list) {
    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] !== 'string') {
            return false;
        }
    }
    return true;
}

// 원소가 문자열이어야 하는 목록 속성. ae csz(MIME 형식) · mms osd·asd(SDP)와 Release 3 의 새 목록
// (2026-12-15) — daci·adri·apri·airi 는 m2m:listOfURIs, scp 는 MediaType, dcse·hael·hsl 은 m2m:listOfM2MID.
// nu·poa·mid 는 주소 · 리소스 ID 다 — 숫자·객체를 받아 두면 주소로 읽다가(url.parse · split) 워커가 죽었다. nu 는 구독을 만들 때,
// poa 는 그 AE 로 알림을 보낼 때마다, mid 는 /fopt 를 부를 때다(2026-12-30 실측).
var STRING_LIST_ATTRS = ['nu', 'poa', 'mid', 'csz', 'osd', 'asd', 'daci', 'scp', 'dcse', 'adri', 'apri', 'airi', 'hael', 'hsl'];

// 문자열 하나인 속성 — nl(nodeLink)·or(ontologyRef)는 URI, soi 는 m2m:ID, mei·egid·aid 는 m2m:externalID,
// sub nfu(notificationForwardingURI)는 URI 다. nfu 는 Release 3 에서 갱신할 수 있게 되며 더했다 — 목록·객체가
// SQL 바인딩으로 가면 MySQL 이 500 이다.
// 둘째 줄부터는 2026-12-31 — {"toString":1} 같은 객체는 문자열로 바꾸는 순간 던지고(rn 의 중복 검사 · 갱신의 SQL
// 바인딩), cnf 와 cnd 는 어떤 객체든 split · includes 에서 던져 워커가 죽었다. rn:{} 는 "[object Object]" 라는 이름의
// 리소스가 됐다. 문자열을 받는 속성은 여기 모두 있어야 한다 — test/object-for-string.test.js 가 속성 목록 전부를 훑는다.
// lcp lou 는 규격이 duration 의 목록이지만 저장 컬럼이 문자열 하나라 목록을 받지 않는다.
var STRING_ATTRS = ['nl', 'soi', 'or', 'mei', 'egid', 'aid', 'nfu',
                    'rn', 'cnf', 'gpi', 'su', 'gn', 'api', 'apn', 'cb', 'csi', 'tri', 'lou', 'lot', 'lor', 'lon',
                    'ni', 'hcl', 'mgca', 'dcrp', 'dsp', 'soe', 'cnd'];

// 복합형(객체) 속성 — 저장은 JSON 이고 안을 보지 않는다(저장·반환만). esi m2m:e2eSecInfo ·
// ape m2m:activityPatternElements · spty m2m:specializationType · nar m2m:batchNotify · conr m2m:contentRef.
var OBJECT_ATTRS = ['esi', 'ape', 'spty', 'nar', 'conr'];

function parse_body_format(request, callback) {
    parse_to_json(request, (code) => {
        if (code === '200') {
            var body_Obj = request.pc;
            for (var prop in body_Obj) {
                if (Object.prototype.hasOwnProperty.call(body_Obj, prop)) {
                    // 숫자 속성 — 0 이상의 정수만 받고, 빈 문자열은 null 로 바꿔 null 과 같은 길을
                    // 가게 한다. 받아 두면 SQLite 는 무엇이든 저장하고 MySQL 은 500 이었다.
                    var bad_number = numeric_attrs.check(prop, body_Obj[prop]);
                    if (bad_number) {
                        callback(bad_number);
                        return;
                    }
                    for (var attr in body_Obj[prop]) {
                        if (Object.prototype.hasOwnProperty.call(body_Obj[prop], attr)) {
                            if (attr == 'aa' || attr == 'at' || attr == 'poa' || attr == 'acpi' || attr == 'srt' ||
                                attr == 'nu' || attr == 'mid' || attr == 'macp' || attr == 'rels' || attr == 'srv' ||
                                STRING_LIST_ATTRS.indexOf(attr) !== -1) {
                                // 갱신의 null 은 "그 속성을 지워라" 다(oneM2M). 지울 수 있는지·무엇으로
                                // 돌아가는지는 resource.js 의 null_on_update 가 정한다. 생성의 null 은
                                // 그대로 400-8 이다.
                                if (body_Obj[prop][attr] === null && request.method === 'PUT') {
                                }
                                else if (!Array.isArray(body_Obj[prop][attr])) {
                                    callback('400-8');
                                    return;
                                }
                                else if (has_null_entry(body_Obj[prop][attr])) {
                                    callback('400-71');
                                    return;
                                }
                                // ae csz 는 MIME 형식 문자열의 목록이다. 원소가 문자열이 아니면 저장한 JSON 과
                                // 규격의 모양이 어긋난다. mms(46)의 osd·asd 도 SDP 문자열의 목록이다.
                                else if (STRING_LIST_ATTRS.indexOf(attr) !== -1 && !all_strings(body_Obj[prop][attr])) {
                                    callback('400-77');
                                    return;
                                }
                                // 주소로 읽을 수 없는 값('http://[abc' · 포트 99999)은 문자열이어도 url.parse · http.request 가
                                // 던져 같은 자리에서 워커가 죽었다(2026-12-30 실측). 배포의 nu · poa 는 모두 읽힌다.
                                else if ((attr == 'nu' || attr == 'poa') && !body_Obj[prop][attr].every(poa_util.readable)) {
                                    callback('400-89');
                                    return;
                                }
                            }
                            else if (attr == 'lbl') {
                                if (body_Obj[prop][attr] == null) {
                                    body_Obj[prop][attr] = [];
                                }
                                else if (!Array.isArray(body_Obj[prop][attr])) {
                                    callback('400-9');
                                    return;
                                }
                                else if (has_null_entry(body_Obj[prop][attr])) {
                                    callback('400-71');
                                    return;
                                }
                            }
                            // 아래 분기들은 값이 객체라고 보고 안을 들여다본다. null 이면 볼 모양이
                            // 없다 — 그 판단(필수면 400-26, 생성의 선택 속성이면 기본값)은 뒤 단계가
                            // 한다. 여기서 역참조하면 워커가 죽었다(enc·pv·pvs, 2026-12-08 실측,
                            // 생성·갱신 모두). 위의 배열 속성과 lbl 은 null 을 이미 따로 다룬다.
                            else if (body_Obj[prop][attr] == null) {
                            }
                            // nl(nodeLink, ae·csr)은 URI 문자열 하나다. 객체·배열을 받아 두면 MySQL 생성은
                            // 드라이버가 배열을 펼쳐 열 수가 어긋나 500 이었고, 갱신은 보낸 값을 돌려주면서
                            // "[object Object]" 를 저장했다(2026-12-10, 두 백엔드 실측). 숫자·불리언은
                            // make_short_nametype 이 이미 문자열로 바꿨다. mms 의 soi(m2m:ID)도 문자열 하나다.
                            // or·mei·egid·aid 도 같다(STRING_ATTRS) — or 는 ae·cnt·cin 이 varchar(45) 라 객체가
                            // 같은 500 이었다.
                            else if (STRING_ATTRS.indexOf(attr) !== -1 && typeof body_Obj[prop][attr] === 'object') {
                                callback('400-77');
                                return;
                            }
                            // 복합형 속성은 객체여야 한다. 문자열·목록·숫자를 받아 두면 JSON 으로 저장되어
                            // 규격과 다른 모양으로 돌아간다(Release 3 맞추기 2단계, 2026-12-15).
                            else if (OBJECT_ATTRS.indexOf(attr) !== -1 &&
                                     (typeof body_Obj[prop][attr] !== 'object' || Array.isArray(body_Obj[prop][attr]))) {
                                callback('400-79');
                                return;
                            }
                            // 구독 enc 의 모양 — mobius/sub_enc.js(Release 3 맞추기 4단계, 2026-12-16). net 이 없으면 1 이라
                            // 받는다(TS-0004 7.5.1.2.2). chty 가 구독한 리소스의 자식 타입인지 · nct 는 대상을 알아야 해서
                            // 뒤 단계(sub.build_sub · resource.update_resource)가 본다.
                            else if (attr == 'enc') {
                                var enc_code = sub_enc.check_enc(body_Obj[prop][attr], { update: request.method === 'PUT' });
                                if (enc_code) {
                                    callback(enc_code);
                                    return;
                                }
                            }
                            else if (attr == 'pv' || attr == 'pvs') {
                                if (Object.prototype.hasOwnProperty.call(body_Obj[prop][attr], 'acr')) {
                                    if (!Array.isArray(body_Obj[prop][attr].acr)) {
                                        callback('400-12');
                                        return;
                                    }
                                    var acr = body_Obj[prop][attr].acr;
                                    for (var acr_idx in acr) {
                                        if (Object.prototype.hasOwnProperty.call(acr, acr_idx)) {
                                            // acr 의 원소·acco 의 원소가 null 이면 아래 역참조가 워커를
                                            // 죽인다. 사유는 acp.validate_privileges 가 같은 경우에
                                            // 내는 것(400-56)과 맞춘다.
                                            if (acr[acr_idx] == null) {
                                                callback('400-56');
                                                return;
                                            }
                                            if (acr[acr_idx].acor) {
                                                if (!Array.isArray(acr[acr_idx].acor)) {
                                                    callback('400-13');
                                                    return;
                                                }
                                            }
                                            if (acr[acr_idx].acco) {
                                                if (!Array.isArray(acr[acr_idx].acco)) {
                                                    callback('400-14');
                                                    return;
                                                }
                                                for (var acco_idx in acr[acr_idx].acco) {
                                                    if (Object.prototype.hasOwnProperty.call(acr[acr_idx].acco, acco_idx)) {
                                                        var acco = acr[acr_idx].acco[acco_idx];
                                                        if (acco == null) {
                                                            callback('400-56');
                                                            return;
                                                        }
                                                        if (acco.acip) {
                                                            if (acco.acip['ipv4']) {
                                                                if (!Array.isArray(acco.acip['ipv4'])) {
                                                                    callback('400-15');
                                                                    return;
                                                                }
                                                            }
                                                            else if (acco.acip['ipv6']) {
                                                                if (!Array.isArray(acco.acip['ipv6'])) {
                                                                    callback('400-16');
                                                                    return;
                                                                }
                                                            }
                                                        }
                                                        if (acco.actw) {
                                                            if (!Array.isArray(acco.actw)) {
                                                                callback('400-17');
                                                                return;
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            else if (attr == 'uds') {
                                if (body_Obj[prop][attr].can && body_Obj[prop][attr].sus) {
                                }
                                else {
                                    callback('400-18');
                                    return;
                                }
                            }
                            else if (attr == 'cas') {
                                if (body_Obj[prop][attr].can && body_Obj[prop][attr].sus) {
                                }
                                else {
                                    callback('400-18');
                                    return;
                                }
                            }
                            else {
                            }
                        }
                    }
                    // 저장 폭 — 모양 검사(400-8 등) 뒤에 본다. 넘는 값은 MySQL 에서 500 이었다.
                    var too_wide = name_limits.check_stored(prop, body_Obj[prop]);
                    if (too_wide) {
                        callback(too_wide);
                        return;
                    }
                }
            }
            callback(code);
        }
        else {
            callback(code);
        }
    });
}
