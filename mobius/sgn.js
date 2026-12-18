/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * @file
 * @copyright KETI Korea 2018, KETI
 * @author Il Yeup Ahn [iyahn@keti.re.kr]
 */

var util = require('util');
var url = require('url');
var http = require('http');
var https = require('https');
var coap = require('coap');
var fs = require('fs');
// DB 파사드. 예전에는 db_action.js 라는 껍데기를 한 겹 거쳤다.
var db = require('./db');
var db_sql = require('./sql_action');

var responder = require('./responder');
// 접두 규칙의 단일 진실원. 아래 nev.rep 의 키를 이것으로 만든다.
var shape = require('./shape');
var poa_util = require('./poa');
var sub_entry = require('./sub_entry');
// 알림 라우팅의 원천은 sub 테이블이다 — lookup.subl 사본이 아니다 (2026-09-05).
// 어느 행에 보낼지는 sub_source, ID 형 nu 를 주소로 푸는 것은 nu_resolve 가 맡는다.
// 둘 다 sgn_man 을 모르므로 시험이 로드할 수 있다. 사본을 지키던 장치는 이중 쓰기로
// 한 단계 더 남아 있다가 걷힌다.
// 스펙: docs/superpowers/specs/2026-09-05-notification-routing-source-design.md
var sub_source = require('./sub_source');
var nu_resolve = require('./nu_resolve');
// 구독 enc 의 판정과 nct 로 담을 것(Release 3 맞추기 4단계, 2026-12-16)
var sub_enc = require('./sub_enc');

var sgn_man = require('./sgn_man');

function make_json_noti_message(nu, pc, xm2mri, short_flag) {
    try {
        var noti_message = {};
        noti_message['m2m:rqp'] = {};
        noti_message['m2m:rqp'].op = 5; // notification
        noti_message['m2m:rqp'].rqi = xm2mri;
        // rvi 는 요청 프리미티브의 파라미터다 — m2m:sgn 본문이 아니라 여기 싣는다(TS-0004 6.4.1).
        // HTTP·CoAP 은 sgn_man 이 헤더·옵션으로 싣는다. 2026-12-15 Release 3 맞추기 1단계.
        noti_message['m2m:rqp'].rvi = uservi;

        if(short_flag == 1) {

        }
        else {
            //noti_message['m2m:rqp'].net = pc['m2m:sgn'].net;
            noti_message['m2m:rqp'].to = nu;
            noti_message['m2m:rqp'].fr = usecseid;
        }

        noti_message['m2m:rqp'].pc = pc;

        var notiString = JSON.stringify(noti_message['m2m:rqp']);
        delete noti_message;
        noti_message = null;
        return notiString;
    }
    catch (e) {
        console.log('[make_json_noti_message] json parsing error');
    }
}

/**
 * 알림 본문을 만든다. **언제나 json 이다.**
 *
 * 예전에는 xml / cbor 도 만들었고, 그 형식이 두 곳에서 정해졌다:
 *   1) 알림을 유발한 **요청**의 Content-Type
 *      (sgn.check 가 request.usebodytype 을 그대로 넘겼다)
 *   2) 구독 nu 의 ?ct= 파라미터 (nu 마다 1) 을 덮었다)
 *
 * 1) 이 특히 이상했다 — 남이 XML 로 CIN 을 하나 넣으면 그 컨테이너를 구독한
 * 사람들의 알림이 전부 XML 로 나갔다. 받는 쪽이 요청한 적 없는 형식이다.
 *
 * 배포 실측: 구독 3,452건 중 nu 에 ct 를 안 붙인 것이 66건이고, 그 66건의
 * 알림 형식이 남의 요청에 따라 흔들리고 있었다. MQTT 는 형식이 토픽 이름에
 * 들어가므로(/oneM2M/req/<cse>/<AE-ID>/<형식>) 형식이 흔들리면 받는 쪽이
 * 아예 못 받는다. ct=xml 인 구독은 0건이라 이 변경으로 잃는 것은 없고,
 * ct 없는 66건은 오히려 결정적이 된다.
 */
function make_body_string_for_noti(protocol, nu, node, xm2mri, short_flag, callback) {
    // http / https / coap 은 알림 본문을 그대로 싣는다.
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'coap:') {
        callback(JSON.stringify(node));
        return;
    }

    // ws / mqtt 는 oneM2M 요청 프리미티브(m2m:rqp)로 감싸서 보낸다.
    if (protocol === 'ws:' || protocol === 'mqtt:') {
        callback(make_json_noti_message(nu, node, xm2mri, short_flag));
        return;
    }

    // 아는 스킴이 아니다. 빈 본문을 주면 호출부가 보내지 않고 남긴다.
    callback('');
}

function sgn_action_send(nu_arr, req_count, node, short_flag, check_value, ss_cr, ss_ri, xm2mri, exc, parentObj, callback) {
    if(nu_arr.length <= req_count) {
        callback('200');
        return;
    }

    var nu = nu_arr[req_count];
    var sub_nu = url.parse(nu);

    // nu 마다 자기 값을 쓴다. 예전에는 파라미터 자체를 덮어쓰고 그 값을
    // 그대로 다음 nu 로 넘겨서, 앞선 nu 의 옵션이 뒤에 전부 번졌다.
    //
    // 실측: nu = ['http://a/?rcn=9', 'http://b/'] 로 두면 b 도 축약본을 받았다.
    // 요청하지도 않은 형식·내용이 가는 것이고, 로그에는 아무것도 남지 않는다.
    var this_node = node;
    var this_short = short_flag;

    if (sub_nu.query != null) {
        var sub_nu_query_arr = sub_nu.query.split('&');
        for (var prop in sub_nu_query_arr) {
            if (sub_nu_query_arr.hasOwnProperty(prop)) {
                // ct= 는 더 읽지 않는다. 알림은 언제나 json 이다
                // (make_body_string_for_noti 의 설명 참고).
                if (sub_nu_query_arr[prop].split('=')[0] == 'rcn') {
                    if (sub_nu_query_arr[prop].split('=')[1] == '9') {
                        // 여기서만 복제한다. 대부분의 nu 는 옵션이 없으므로
                        // 매번 복제하면 알림마다 그만큼이 그대로 낭비다.
                        this_node = JSON.parse(JSON.stringify(node));

                        for (var index in this_node['m2m:sgn'].nev.rep) {
                            if (this_node['m2m:sgn'].nev.rep.hasOwnProperty(index)) {
                                if (this_node['m2m:sgn'].nev.rep[index].cr) {
                                    delete this_node['m2m:sgn'].nev.rep[index].cr;
                                }

                                if (this_node['m2m:sgn'].nev.rep[index].st) {
                                    delete this_node['m2m:sgn'].nev.rep[index].st;
                                }

                                delete this_node['m2m:sgn'].nev.rep[index].ct;
                                delete this_node['m2m:sgn'].nev.rep[index].lt;
                                delete this_node['m2m:sgn'].nev.rep[index].et;
                                delete this_node['m2m:sgn'].nev.rep[index].ri;
                                delete this_node['m2m:sgn'].nev.rep[index].pi;
                                delete this_node['m2m:sgn'].nev.rep[index].rn;
                                delete this_node['m2m:sgn'].nev.rep[index].ty;
                                delete this_node['m2m:sgn'].nev.rep[index].fr;

                                this_short = 1;
                            }
                        }
                    }
                }
            }
        }
    }

    // nu 와 무관하게 모든 수신자에게 똑같이 적용된다.
    // 몇 번을 돌려도 같은 결과라 공유 객체에 그대로 둔다.
    //
    // 구독 검증 요청(check_value 256, vrq=true)을 만드는 갈래가 여기 있었다 — 부르는 곳이
    // 없었다. oneM2M 은 구독 생성 때 수신자에게 검증 요청을 보내 2000 을 받아야 성공으로
    // 치지만 이 CSE 는 검증하지 않는다. 구현하면 배포 구독자(MQTT 로 받는 GCS 등)가 검증에
    // 답하지 않을 때 구독 생성이 깨지므로 지원하지 않기로 결정했다(2026-09-06).
    if(check_value == 128) {
        this_node['m2m:sgn'].sud = true;
        delete this_node['m2m:sgn'].nev;
    }

    // rvi 를 여기(m2m:sgn 본문)에 넣었다. Release 3 의 m2m:notification(표 6.3.5.13-1)에는 그
    // 멤버가 없다 — 요청 프리미티브의 rvi 는 바인딩이 나른다: HTTP 헤더 X-M2M-RVI · CoAP 옵션
    // 271(sgn_man), MQTT 의 m2m:rqp.rvi(make_json_noti_message). test/noti-rvi.test.js

    make_body_string_for_noti(sub_nu.protocol, nu, this_node, xm2mri, this_short, function (bodyString) {
        if (bodyString === '') { // parse error
            // 어느 구독인지 없으면 이 줄로 아무것도 못 한다.
            console.error('[noti] fail - sub=' + (ss_ri || '?') + ' nu=' + nu +
                          ' (본문을 만들지 못했다)');
        }
        else {
            // ss_ri 는 이 함수가 이미 인자로 들고 있던 값이다 — 추가 조회가 없다.
            // 알림 로그에 구독 ri 가 없어서 "어느 구독이 실패했나" 를
            // 역추적할 수 없었다. 관리 UI 가 물어볼 첫 번째 질문이 그것이다.
            // 'json' 리터럴을 넘기던 bodytype 자리를 없앴다 (2026-09-01).
            // 알림은 언제나 json 이고, 그 사실은 위 머리말이 이미 말한다.
            //
            // 여기에 setTimeout(1~10ms 랜덤) 이 있었다 — 아래 sgn_action 의 같은 자리 주석 참조.
            // 지연 없이 곧바로 보낸다. 한 워커 안에서 nu 순서 · 사건 순서가 그대로 발송 순서다.
            sgn_man.post(nu, xm2mri, bodyString, ss_ri);
        }

        // 다음 nu 에는 **원래 값**을 넘긴다. 이 nu 의 옵션이 번지면 안 된다.
        sgn_action_send(nu_arr, ++req_count, node, short_flag, check_value, ss_cr, ss_ri, xm2mri, exc, parentObj, function (code) {
            callback(code);
        });
    });
}

// rows 는 sub_source.rows_for 가 준 sub 행 목록이다(옛 인자 이름은 subl — 부모 행의 사본).
//
// ev 는 사건이다 — { updated: 갱신된 속성(net 1, 모르면 null), uri: 리소스의 구조 경로(앞 / 없이) }.
// 구독마다 enc 로 거르고(sub_enc.matches) nct 로 담을 것을 정한다(sub_enc.content_of) — Release 3 맞추기 4단계
// (2026-12-16). 그 전에는 net 만 보고 nct 1·2 를 같은 전체 본문으로 보냈다.
function sgn_action(connection, rootnm, check_value, rows, req_count, noti_Obj, parentObj, ev, callback) {
    if(rows.length <= req_count) {
        callback('200');
        return;
    }

    var results_ss = sub_entry.read(rows[req_count]);
    if (!results_ss) {
        var broken = rows[req_count];
        console.error('[sgn] 구독 행을 읽을 수 없어 건너뛴다 — 부모=' +
                      ((parentObj && parentObj.ri) || '?') + ' 항목 ' + req_count +
                      ' sub=' + ((broken && broken.ri) || '?'));
        sgn_action(connection, rootnm, check_value, rows, ++req_count, noti_Obj, parentObj, ev, function (code) {
            callback(code);
        });
        return;
    }

    // 구독 삭제(128)는 enc 를 보지 않는다 — 지워진 구독 자신에게 sud 를 보낸다
    var event_net = parseInt(check_value, 10);
    var content = (check_value == 128) ? 'all' : sub_enc.content_of(results_ss.nct, event_net);
    if (check_value != 128 &&
        (!sub_enc.matches(results_ss.enc, { net: event_net, res: noti_Obj, updated: ev.updated }) || content === null)) {
        if (content === null) {
            console.log('[sgn] nct ' + results_ss.nct + ' 는 보내지 않는다 — sub=' + results_ss.ri);
        }
        sgn_action(connection, rootnm, check_value, rows, ++req_count, noti_Obj, parentObj, ev, function (code) {
            callback(code);
        });
        return;
    }

    var notiObj = Object.assign({}, noti_Obj);
    // nct 2 의 갱신은 갱신된 속성만 담는다
    if (content === 'modified' && Array.isArray(ev.updated)) {
        notiObj = {};
        ev.updated.forEach(function (k) {
            if (Object.prototype.hasOwnProperty.call(noti_Obj, k)) { notiObj[k] = noti_Obj[k]; }
        });
    }

    var nu_arr = JSON.parse(JSON.stringify(results_ss.nu));

    var xm2mri = require('shortid').generate();
    var short_flag = 0;

    var node = {};
    node['m2m:sgn'] = {};

    if(results_ss.ri.charAt(0) == '/') {
        node['m2m:sgn'].sur = results_ss.ri.replace('/', '');
    }
    else {
        node['m2m:sgn'].sur = results_ss.ri;
    }

    // nec 는 m2m:eventCat(정수)다. 저장은 varchar 라 문자열로 오므로 숫자로 낸다 — 구독 응답의
    // nec 와 같은 타입(responder.typeCheckAction). 입구가 정수만 받기 전에 저장된 행이 숫자가
    // 아니면 그 문자열을 그대로 보낸다(배포 sub 3,024행은 전부 '' 라 이 줄에 오지 않는다, 2026-12-10).
    if (results_ss.nec) {
        var nec = parseInt(results_ss.nec, 10);
        node['m2m:sgn'].nec = isNaN(nec) ? results_ss.nec : nec;
    }
    node['m2m:sgn'].nev = {};
    node['m2m:sgn'].nev.rep = {};

    // 접두 4갈래(mgo / fcnt+moduleclass 여덟 / hd_ / 그 밖)가 여기 56줄로 있었다.
    // 같은 규칙이 responder.js(응답 본문)에도 한 벌 더 있어서 한쪽만 고치면
    // 응답과 알림에서 같은 리소스가 다른 이름으로 나갔다. 이제 shape.root_key
    // 한 곳이다 — 1단계 4번(2026-09-05).
    //
    // 옛 갈래를 글자 그대로 옮긴 함수와 rootnm x cnd x mgd 6,624 조합을 대조해
    // 키와 던지는 자리(rootnm 이 undefined 면 .includes 에서 TypeError)가 전부
    // 같은 것을 확인했다. cnd 가 없을 수 있다는 것(#attr 필터로 사라진 fcnt)도
    // root_key 안의 typeof 가드가 그대로 받는다. 접두는 전체 리소스로 정한다 — nct 2 의 부분 본문에는
    // cnd·mgd 가 없을 수 있다.
    //
    // nct 3 은 리소스의 URI 다(TS-0004 표 6.3.5.62-1 의 m2m:URI) — discovery 의 uril 과 같이 구조 경로를 앞 / 없이.
    if (content === 'uri') {
        node['m2m:sgn'].nev.rep['m2m:uri'] = ev.uri;
    }
    else {
        node['m2m:sgn'].nev.rep[shape.root_key(rootnm, noti_Obj)] = JSON.parse(JSON.stringify(notiObj));
        responder.typeCheckforJson(node['m2m:sgn'].nev.rep);
    }

    notiObj = null;

    // 1 갱신 · 3 자식 생성 · 4 자식 삭제. 128(구독 삭제)은 아래 sgn_action_send 가 nev 를 지우고 sud 를 단다
    node['m2m:sgn'].nev.net = event_net;

    // ID 형 nu 는 질의 3번으로 한꺼번에 푼다(옛 get_nu_arr 은 nu 마다 2번, 순차).
    // resolve 는 코드를 주지 않고 언제나 부른다 — 못 푼 nu 는 빼고 로그를 남긴다.
    // 그래서 "다음 구독으로" 는 갈래 없이 한 줄이다.
    nu_resolve.resolve(connection, nu_arr, results_ss.ri, function (resolved) {
        // 발송 앞에 setTimeout(1~10ms 랜덤) 이 두 자리(여기와 sgn_action_send 의 sgn_man.post 앞) 있었다 —
        // 충돌을 막지 못하고 같은 워커의 사건 순서만 뒤집었다(2026-09-06). 곧바로 보낸다 —
        // test/sgn-send-order.test.js 가 순서를 잠근다.
        sgn_action_send(resolved, 0, node, short_flag, check_value, results_ss.cr, results_ss.ri, xm2mri, results_ss.exc, parentObj, function (code) {
            console.log('[sgn_action_send] - ' + code);
        });
        sgn_action(connection, rootnm, check_value, rows, ++req_count, noti_Obj, parentObj, ev, function (code) {
            callback(code);
        });
    });
}

/**
 * 사건 하나의 알림. 구독한 리소스(request.targetObject)에 걸린 구독마다 enc 로 거르고 nct 대로 담아 보낸다.
 *
 * check_value  1 갱신 · 3 자식 생성 · 4 자식 삭제 · 128 구독 삭제(지워진 구독 자신에게 sud)
 * updated      갱신(1)에서 갱신된 속성 이름 — enc 의 atr 와 nct 2 가 쓴다(sub_enc.updated_attrs). 그 밖은 없다
 */
exports.check = function(request, notiObj, check_value, callback, updated) {
    // 대상 조회가 이미 "알림을 받을 행에 구독이 없다" 고 보았다(A2, 성능 1단계, 2026-12-18) —
    // sub 조회도 커넥션 대여도 하지 않는다. app.js 의 get_target_url 이 생성·갱신은 대상 자신,
    // 삭제는 대상의 부모를 보고 request.target_has_sub 에 둔다. 묻지 않은 요청(undefined)은
    // 지금까지처럼 sub 표를 읽는다. 128(구독 삭제)은 sub 표를 읽지 않으니 해당하지 않는다.
    //
    // 대상 조회와 이 자리 사이(같은 요청 안, 수 ms)에 같은 리소스에 구독이 새로 생기면 그 구독은
    // 이 사건을 받지 않는다. 구독 생성의 201 을 받은 뒤에 보낸 쓰기는 언제나 받는다.
    if (check_value != 128 && request.target_has_sub === false) {
        callback('200');
        return;
    }

    var rootnm = request.headers.rootnm;

    if((request.method.toLowerCase() == "put" && check_value == 1)) {
        var pi = notiObj.ri;
    }
    else if ((request.method.toLowerCase() == "post" && check_value == 3) || (request.method.toLowerCase() == "delete" && check_value == 4)) {
        pi = notiObj.pi;
    }

    var ri = notiObj.ri;

    var noti_Str = JSON.stringify(notiObj);
    var noti_Obj = JSON.parse(noti_Str);

    // 대상 객체 전체를 깊은 복제한 뒤 그중 하나만 꺼내 쓰고 있었다.
    // 요청마다 도는 자리라 그만큼이 그대로 낭비다. sgn_action 이 parentObj 를
    // 읽기만 하므로 복제 없이 넘긴다.
    // 구독이 붙은 리소스 자신이다 — 생성은 POST 대상, 갱신은 PUT 대상, 삭제는
    // delete_action 이 부모로 바꿔 둔 것. 옛 코드는 여기서 parentObj.subl(사본)을 읽었다.
    var target_root = Object.keys(request.targetObject)[0];
    var parentObj = request.targetObject[target_root];

    if(check_value != 128) {
        var noti_ri = noti_Obj.ri;
        noti_Obj.ri = noti_Obj.sri;
        delete noti_Obj.sri;
        noti_Obj.pi = noti_Obj.spi;
        delete noti_Obj.spi;
    }

    // 요청 커넥션을 쓰면 안 된다.
    //
    // 호출부 네 곳이 전부 빈 콜백으로 부르고 곧바로 응답을 내보낸다 —
    // 정산이 connection.release() 를 하고 나서도 여기 질의가 계속 돈다.
    // 반납된 커넥션은 풀로 돌아가 다른 요청에 넘어가므로, 알림 질의가
    // 남의 트랜잭션(checkAndPurge 의 SELECT ... FOR UPDATE) 안에서 실행될 수 있다.
    // 크래시가 아니라 조용한 뒤섞임이라 로그에 아무것도 남지 않는다.
    //
    // 실측으로 확인했다 — nu 를 ID 형식으로 둔 구독에 CIN 3건을 넣으니
    // 반납 후 질의가 6건 찍혔다(get_ri_sri, select_resource_from_url).
    //
    // 원천은 sub 테이블이다(sub_source) — 그래서 커넥션이 언제나 필요하다.
    var ev = { updated: Array.isArray(updated) ? updated : null,
               uri: (typeof notiObj.ri === 'string') ? notiObj.ri.replace(/^\//, '') : notiObj.ri };

    with_connection(function (connection, release) {
        sub_source.rows_for(connection, parentObj, notiObj, check_value, function (rows) {
            sgn_action(connection, rootnm, check_value, rows, 0, noti_Obj, parentObj, ev, function (code) {
                release();
                callback(code);
            });
        });
    }, callback);
};

/**
 * net 2(Delete_of_Resource) — 구독한 리소스가 지워졌다(Release 3 맞추기 4단계, 2026-12-16 사용자 결정).
 *
 * groups 는 resource.js 의 deleted_subs 가 **지우기 전에** 모은 묶음 { ri, res, rows } 다 — 지운 뒤에는 sub 행이 없다.
 * 묶음마다 구독한 리소스(res)를 본문으로 삼고, 구독 행마다 enc 의 조건과 nct 를 sgn_action 이 그대로 본다.
 * 묶음이 없으면(대부분의 삭제) 커넥션을 빌리지 않는다.
 *
 * 본문은 **부른 자리에서** 사본으로 뜬다 — 지운 리소스 자신의 res 는 request.resourceObj[rootnm] 이고, 라우트가 곧바로
 * 응답을 내면서 shape.single 이 그 객체를 제자리에서 정규화한다(sri→ri). 커넥션을 받은 뒤에 뜨면 ri 가 빠진다(rcn 1).
 */
exports.check_deleted = function (groups, callback) {
    if (!Array.isArray(groups) || groups.length === 0) {
        callback('200');
        return;
    }
    var jobs = groups.map(function (g) {
        var res = JSON.parse(JSON.stringify(g.res));
        var noti_Obj = JSON.parse(JSON.stringify(g.res));
        noti_Obj.ri = noti_Obj.sri;
        delete noti_Obj.sri;
        noti_Obj.pi = noti_Obj.spi;
        delete noti_Obj.spi;
        return { res: res, rows: g.rows, noti_Obj: noti_Obj,
                 ev: { updated: null, uri: String(res.ri).replace(/^\//, '') } };
    });
    with_connection(function (connection, release) {
        (function next(i) {
            if (i >= jobs.length) {
                release();
                callback('200');
                return;
            }
            var j = jobs[i];
            sgn_action(connection, responder.typeRsrc[j.res.ty], 2, j.rows, 0, j.noti_Obj, j.res, j.ev, function () {
                next(i + 1);
            });
        })(0);
    }, callback);
};

// 자기 커넥션을 빌려 넘긴다. release 는 몇 번 불려도 한 번만 반납한다.
//
// 예전에는 "이 알림에 DB 조회가 필요한가"(needs_connection — nu 가 ID 형일 때만)를
// 먼저 물었고, 대부분의 배포는 nu 가 URL 이라 커넥션을 아예 안 빌렸다. 원천이 sub
// 테이블로 옮겨진 뒤로는 언제나 필요하다 — 정상 운영에서 대여는 1ms 안팎이고 최고
// 시간대에도 초당 13번이다(배포 실측 2026-09-05). 풀이 고갈됐으면 알림을 건너뛰고
// 남긴다 — 그때는 서버가 이미 다른 이유로 아프다.
function with_connection(body, on_giveup) {
    db.getConnection(function (code, connection) {
        if (code !== '200') {
            // 알림은 fire-and-forget 이다. 여기서 매달리거나 재시도하면
            // 풀이 고갈된 상황을 더 악화시킨다. 남기고 포기한다.
            console.error('[sgn] 커넥션을 못 빌려 알림의 ID 해석을 건너뛴다 (풀 고갈?)');
            on_giveup('200');
            return;
        }

        var released = false;
        body(connection, function () {
            if (released) { return; }
            released = true;
            // 핸들에 직접 부르지 않는다 — 그건 "MySQL 풀 커넥션" 이라는 가정이다.
            // 커넥션 원천이 파사드로 옮겨진 뒤로 여기에 다른 백엔드의 핸들이
            // 올 수 있다(SQLite 싱글턴에는 release 가 없다).
            db.release(connection);
        });
    });
}

