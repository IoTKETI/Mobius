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

// require 가 이것 하나뿐이다. 아래 열 개를 걷어냈다:
//   url util merge xml2js xmlbuilder js2xmlparser cbor coap outbound
// 전부 XML 직렬화 구간이 쓰던 것이거나 처음부터 안 쓰던 것이다.
// (url 은 6회 나오지만 전부 `request.url` 속성이지 모듈 사용이 아니었다)
//
// ── 이 줄은 이름이 안 쓰여도 지우면 안 된다 ─────────────────────────────
// db_sql 이라는 **이름**은 이 파일 어디에도 안 나온다. 그래도 남긴다 —
// require 자체에 부수효과가 있다. sql_action.js 가 로드되면서
// `global.getType` 을 설치하고, 이 파일의 typeCheckAction 이 그것을 부른다.
//
// 이 줄을 지우면 test/db-value-robustness.test.js 가 깨진다. 그 테스트는
// responder 만 require 하고 sql_action 을 직접 부르지 않는다.
// 운영에서는 app.js 가 sql_action 을 따로 require 해서 살아남지만,
// 그것은 우연한 로드 순서에 기대는 것이다.
var db_sql = require('./sql_action');


var _this = this;





var shape = require('./shape');
var attr_lists = require('./attr_lists');

// 리소스 타입 표는 shape.js 로 갔다. 여기서 그대로 다시 export 한다 —
// app.js·mobius/manage/server.js·resource.js·sql_action.js 가 `responder.typeRsrc`
// 로 부르고 있어서, 그 호출부를 한 줄도 안 고치기 위해서다.
var typeRsrc = shape.typeRsrc;
var mgoType = shape.mgoType;

exports.typeRsrc = typeRsrc;
exports.mgoType = mgoType;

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

    if (h.hasOwnProperty('x-m2m-ri'))  { response.header('X-M2M-RI',  h['x-m2m-ri']); }
    // rvi 는 "이 응답이 따르는 판"이다(TS-0001 8.1.3) — 요청 값을 되돌려 주지 않고 CSE 의 판을 낸다.
    // 상대가 Release 1 이면 빼라고 하지만(같은 절 NOTE 2) rvi 로 가르지 않는다(사용자 결정 2026-12-15).
    // 값은 conf_load 가 언제나 세운다. 전역을 읽어 두는 것은 세우지 않은 호출(시험)에서 던지지 않게 — 응답 도중에
    // 던지면 커넥션 반납도 못 한다.
    if (global.uservi) { response.header('X-M2M-RVI', global.uservi); }
    if (h.hasOwnProperty('locale'))    { response.header('Locale',    h['locale']); }

    // 여기 `request.usebodytype = 'json'` 이 있었다. **지웠다** (2026-09-03).
    // 응답을 만드는 함수가 **요청** 객체를 고칠 이유가 없었고, 그 값을 읽는
    // 코드도 없었다. 형식은 아래 Content-Type 한 줄로 정해진다.
    response.header('Content-Type', 'application/json');
    response.header('X-M2M-RSC', rsc);
}

// 이 CSE 의 주소(절대 · SP 상대 · 내부 ri '/<CSEBase>/…')를 CSE 상대로 접는다. 다른 CSE 의 SP 상대 주소('/csr1/grp/fopt')는
// 앞 '/' 를 떼면 이 CSE 아래 경로가 되므로 그대로 둔다(ATS GMG_UPD_009). CSE 상대 · 비구조 주소는 그대로다.
function fold_cse_relative(v) {
    if (v.indexOf(usespid + usecseid + '/') === 0) {
        return v.slice((usespid + usecseid).length + 1);
    }
    if (v.indexOf(usecseid + '/') === 0) {
        return v.slice(usecseid.length + 1);
    }
    return fold_internal_ri(v);
}

function fold_internal_ri(v) {
    if (v.indexOf('/' + usecsebase + '/') === 0 || v === '/' + usecsebase) {
        return v.slice(1);
    }
    return v;
}

// acpi · macp 는 validate_acpi 가 언제나 내부 ri 로 저장하므로 내부 ri 로 먼저 읽는다. CSE-ID 가 '/' + CSEBase 이름이면
// (cseId '/Mobius' · cseBase 'Mobius') 내부 ri '/Mobius/acp1' 과 SP 상대 비구조 '/Mobius/acp1' 이 같은 글자라, SP 상대로
// 먼저 읽으면 'acp1' 이 나가 없는 리소스를 가리킨다. mid 는 받은 글자 그대로 저장되므로 fold_cse_relative 의 순서대로 읽는다.
// test/acpi-output · test/grp-mid-output
function fold_stored_acpi(v) {
    var folded = fold_internal_ri(v);
    return (folded !== v) ? folded : fold_cse_relative(v);
}

/**
 * 배열이어야 하는 컬럼 값을 배열로 읽는다. 절대 던지지 않는다.
 *
 * 응답을 만드는 도중이라 여기서 예외가 나면 응답 전송도 커넥션 반납도 못 한다.
 * 깨진 행 하나가 그 리소스를 읽는 모든 요청을 죽이는 크래시 루프가 된다.
 *
 * 읽을 수 없으면 빈 배열로 둔다 — resource.js 의 makeObject 가 null/'' 을
 * '[]' 로 채우는 것과 같은 방침이다.
 */
function parse_db_array(raw, attr) {
    if (Array.isArray(raw)) {
        return raw;
    }
    if (raw == null || raw === '') {
        return [];
    }
    var parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (e) {
        console.error('[typeCheckAction] ' + attr + ' 를 배열로 읽을 수 없다: ' + e.message);
        return [];
    }
    if (!Array.isArray(parsed)) {
        console.error('[typeCheckAction] ' + attr + ' 가 배열이 아니다');
        return parsed == null ? [] : [].concat(parsed);
    }
    return parsed;
}

// ── 응답에서 뺄 "값 없음" ─────────────────────────────────────────────
//
// 저장소는 값이 없는 속성을 '' · '[]' · 'undefined' · '""' 로 적어 두고,
// makeObject 가 목록 컬럼의 '' · '[]' 를 [] 로 푼다. 응답에서는 그 표시만 지운다.
//
// 예전 판정은 느슨한 `==` 였다. `0 == ''` · `false == ''` · `[] == ''` ·
// `[""] == ''` 가 모두 참이라 실제 값까지 지웠다 — MySQL 의 묶음 응답(rcn=4)에서
// 빈 컨테이너의 cni:0 · cbs:0 · st:0 이 빠지고(단건 조회에는 나왔다),
// lbl:[""] 같은 원소 있는 목록이 사라졌다.
//
// 필수 속성(create_m_attr_list — 생성 검사가 쓰는 표 그대로)의 '' 와 빈 목록은
// **값이다.** 필수 속성은 "없음" 일 수 없으므로 저장된 '' · [] 이 곧 보낸 값이다
// (cin con:"" · grp mid:[]). 선택 속성의 '' 와 빈 목록은 "없음" 으로 본다 —
// 저장소가 둘을 가르지 못한다.
//
// 0 · false · 원소가 있는 목록 · 객체는 언제나 낸다.
var NO_VALUE_MARKS = ['', 'undefined', '[]', '""'];

// 응답 루트 키('m2m:cin' · 'hd:bat' · 'm2m:fwr') → 속성 표의 키('cin' · 'hd_bat' · 'fwr')
function attr_list_key(root_key) {
    if (typeof root_key !== 'string') {
        return null;
    }
    if (root_key.indexOf('hd:') === 0) {
        return 'hd_' + root_key.slice(3);
    }
    if (root_key.indexOf('m2m:') === 0) {
        return root_key.slice(4);
    }
    return root_key;
}

function is_mandatory(root_key, attr) {
    var key = attr_list_key(root_key);
    var table = attr_lists.create_m_attr_list;
    if (key === null || !Object.prototype.hasOwnProperty.call(table, key)) {
        return false;
    }
    return table[key].indexOf(attr) !== -1;
}

function is_no_value(root_key, attr, v) {
    if (v === null || v === undefined) {
        return true;
    }
    if (typeof v === 'string') {
        return NO_VALUE_MARKS.indexOf(v) !== -1 && !is_mandatory(root_key, attr);
    }
    if (Array.isArray(v)) {
        return v.length === 0 && !is_mandatory(root_key, attr);
    }
    return false;
}

exports.is_no_value = is_no_value;

// 저장된 불리언(varchar 의 "true" · "false")을 응답의 불리언으로 읽는다. 저장값으로 동작을
// 가르는 코어(mobius/disable_retrieval.js 의 disr)도 이것을 쓴다 — 응답이 true 라고 낸 값과
// 실제 동작이 어긋나지 않게. 느슨한 비교라 옛 행의 "1" 도 true 다(입구는 이제 막는다).
function as_bool(v) {
    return (v == 'true') || (v == true);
}

exports.as_bool = as_bool;

// enc 의 목록 원소와 숫자 조건을 숫자로 — 객체가 아니면 그대로 둔다
function enc_numbers(enc) {
    if (enc === null || typeof enc !== 'object' || Array.isArray(enc)) { return; }
    ['net', 'chty'].forEach(function (k) {
        if (Array.isArray(enc[k])) {
            enc[k] = enc[k].map(function (x) { return parseInt(x); });
        }
    });
    ['sts', 'stb', 'sza', 'szb', 'fo'].forEach(function (k) {
        if (enc[k] != null) { enc[k] = parseInt(enc[k]); }
    });
}

function typeCheckAction(index1, body_Obj) {
    for (var index2 in body_Obj) {
        if(body_Obj.hasOwnProperty(index2)) {
            var raw = body_Obj[index2];
            if (is_no_value(index1, index2, raw)) {
                //delete body_Obj[index2];
                if(index2 == 'pi') {
                }
                else if(index2 == 'pv') {
                }
                else {
                    delete body_Obj[index2];
                }
            }
            else if (index2 == 'et') {
                if (index1 == 'm2m:cb') {
                    delete body_Obj[index2];
                }
            }
            else if (index2 == 'cr') {
                if (index1 == 'm2m:ae' || index1 == 'm2m:csr') {
                    delete body_Obj[index2];
                }
            }
            // sub 의 psn·nsp(positiveInteger)·pn(열거)·nec(eventCat)는 규격상 정수, ln 은 아래 불리언
            // 갈래다 — 저장은 varchar 라 여기서 되돌린다(2026-12-10). 입구는 mobius/numeric_attrs.js.
            // smd dcrp 는 넣지 않는다 — Release 2 계열은 문자열(application/rdf+xml), 뒤 판은 정수다.
            // mms 의 sst(m2m:sessionState, 1 OFFLINE · 2 ONLINE)도 정수다(Release 3, 2026-12-15).
            else if (index2 == 'acp' || index2 == 'cst' || index2 == 'los' || index2 == 'mt' || index2 == 'csy' || index2 == 'nct' ||
                index2 == 'cs' || index2 == 'st' || index2 == 'ty' || index2 == 'cbs' || index2 == 'cni' || index2 == 'mni' ||
                index2 == 'cnm' || index2 == 'mia' || index2 == 'mbs' || index2 == 'mgd' || index2 == 'btl' || index2 == 'bts' ||
                index2 == 'mnm' || index2 == 'exc' || index2 == 'rs' || index2 == 'ors' ||
                index2 == 'psn' || index2 == 'pn' || index2 == 'nsp' || index2 == 'nec' || index2 == 'sst' ||
                index2 == 'regs' || index2 == 'trn' || index2 == 'mtcc' || index2 == 'lit' || index2 == 'gec' || index2 == 'luec') {

                if ((index1 == 'm2m:cb' || index1 == 'm2m:cin' || index1 == 'm2m:nod' || index1 == 'm2m:ae' || index1 == 'm2m:sub' || index1 == 'm2m:acp' ||
                        index1 == 'm2m:csr' || index1 == 'm2m:grp' || index1 == 'm2m:fwr' || index1 == 'm2m:bat' || index1 == 'm2m:dvi' || index1 == 'm2m:dvc' ||
                        index1 == 'm2m:rbo' || index1 == 'm2m:smd') &&
                    index2 == 'mni') {
                    delete body_Obj[index2];
                }
                else if ((index1 == 'm2m:cb' || index1 == 'm2m:csr' || index1 == 'm2m:ae' || index1 == 'm2m:acp' || index1 == 'm2m:grp' || index1 == 'm2m:sub' ||
                        index1 == 'm2m:nod' || index1 == 'm2m:fwr' || index1 == 'm2m:bat' || index1 == 'm2m:dvi' || index1 == 'm2m:dvc' || index1 == 'm2m:rbo' ||
                        index1 == 'm2m:smd') &&
                    index2 == 'st') {
                    delete body_Obj[index2];
                }
                else if ((index1 == 'm2m:acp') && index2 == 'acpi') {
                    delete body_Obj[index2];
                }
                else {
                    body_Obj[index2] = parseInt(body_Obj[index2]);
                }
            }
            else if (index2 == 'lvl' || index2 == 'colSn' || index2 == 'red' || index2 == 'green' || index2 == 'blue' || index2 == 'brigs' ||
                index2 == 'lock' || index2 == 'powerSe' || index2 == 'sus' || index2 == 'curT0') {
                if(index1 == 'm2m:fcnt') {
                    delete body_Obj[index2];
                }
                else if(index1 == 'hd:dooLk') {
                    if(index2 == 'lock') {
                        body_Obj[index2] = as_bool(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:bat') {
                    if(index2 == 'lvl') {
                        body_Obj[index2] = parseInt(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:tempe') {
                    if(index2 == 'curT0') {
                        body_Obj[index2] = parseFloat(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:binSh') {
                    if(index2 == 'powerSe') {
                        body_Obj[index2] = as_bool(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:fauDn') {
                    if(index2 == 'sus') {
                        body_Obj[index2] = as_bool(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:colSn') {
                    if(index2 == 'colSn') {
                        body_Obj[index2] = parseInt(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:color') {
                    if(index2 == 'red' || index2 == 'green' || index2 == 'blue') {
                        body_Obj[index2] = parseInt(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
                else if(index1 == 'hd:brigs') {
                    if(index2 == 'brigs') {
                        body_Obj[index2] = parseInt(body_Obj[index2]);
                    }
                    else {
                        delete body_Obj[index2];
                    }
                }
            }
            else if (index2 == 'srv' || index2 == 'aa' || index2 == 'at' || index2 == 'poa' || index2 == 'lbl' || index2 == 'acpi' || index2 == 'srt' || index2 == 'nu' || index2 == 'mid' || index2 == 'macp' ||
                index2 == 'osd' || index2 == 'asd' ||
                index2 == 'daci' || index2 == 'scp' || index2 == 'dcse' || index2 == 'adri' || index2 == 'apri' || index2 == 'airi' ||
                index2 == 'hael' || index2 == 'hsl') {
                if (!Array.isArray(body_Obj[index2])) {
                    // 여기 오는 값은 이미 한 번 파싱에 실패한 것이다.
                    // resource.js 의 makeObject 가 같은 컬럼을 try/catch 로 파싱하는데,
                    // 실패하면 로그만 찍고 깨진 원본 문자열을 그대로 남긴다.
                    // 그래서 이 두 번째 파싱은 "성공할 값은 안 오고 던질 값만 오는" 자리다.
                    //
                    // 응답 직렬화 도중이라 여기서 던지면 응답도 커넥션 반납도 못 하고
                    // 워커가 죽는다. 깨진 행 하나가 그 리소스를 읽는 모든 요청을
                    // 죽이는 크래시 루프가 된다.
                    body_Obj[index2] = parse_db_array(body_Obj[index2], index2);
                }

                if (index2 == 'srt') {
                    for (index3 in body_Obj[index2]) {
                        if (body_Obj[index2].hasOwnProperty(index3)) {
                            body_Obj[index2][index3] = parseInt(body_Obj[index2][index3]);
                        }
                    }
                }
                // mid · acpi · macp 는 이 CSE 의 주소를 CSE 상대로 접는다(fold_cse_relative). acpi · macp 는 validate_acpi 가
                // 내부 ri('/Mobius/acp1')로 저장하는데, 그대로 내면 SP 상대로 읽혀 "CSE-ID 가 /Mobius 인 CSE" 가 된다
                // (ATS DMR_UPD_014_CNT_ACPI · SEC_ACP_UPD_001). 받은 모양을 기억해 돌려주지는 않는다 — 비구조(ri)로 보낸
                // acpi 도 구조 주소로 나간다(ATS DMR_UPD_015 5건, tools/ats/decisions.js). test/acpi-output · test/grp-mid-output
                else if (index2 == 'mid' || index2 == 'acpi' || index2 == 'macp') {
                    var fold = (index2 == 'mid') ? fold_cse_relative : fold_stored_acpi;
                    for (var idx = 0; idx < body_Obj[index2].length; idx++) {
                        body_Obj[index2][idx] = fold(String(body_Obj[index2][idx]));
                    }
                }
            }
            // 구독 enc — 목록(net·chty)의 원소와 숫자 조건(sts·stb·sza·szb·fo)을 숫자로 낸다. 입구는 enc 안을 문자열로
            // 바꾸지 않아 받은 그대로("3" 이나 3) 저장된다. 저장된 행은 JSON 문자열이다. 첫 키가 net 이 아니면 문자열로
            // 보고 JSON.parse 하던 판정은 net 없는 enc 를 받으면서(4단계, 2026-12-16) 객체에서 던지게 되어 타입으로 가른다.
            else if (index2 == 'enc') {
                if (typeof body_Obj[index2] === 'string') {
                    try { body_Obj[index2] = JSON.parse(body_Obj[index2]); }
                    catch (e) { console.error('[typeCheckAction] enc 를 읽을 수 없어 원본 그대로 내보낸다'); }
                }
                enc_numbers(body_Obj[index2]);
            }
            else if (index2 == 'bn') {
                if(Object.keys(body_Obj[index2]).length == 0) {
                    delete body_Obj[index2];
                }
                else {
                    for (var index3 in body_Obj[index2]) {
                        if (body_Obj[index2].hasOwnProperty(index3)) {
                            if(index3 == 'num') {
                                body_Obj[index2][index3] = parseInt(body_Obj[index2][index3]);
                            }
                        }
                    }
                }
            }
            else if (index2 == 'cas' || index2 == 'uds') {
                for (var index3 in body_Obj[index2]) {
                    if (body_Obj[index2].hasOwnProperty(index3)) {
                        if(index3 == 'sus') {
                            body_Obj[index2][index3] = parseInt(body_Obj[index2][index3]);
                        }
                    }
                }
            }
            else if (index2 == 'rr' || index2 == 'mtv' || index2 == 'ud' || index2 == 'att' || index2 == 'cus' || index2 == 'ena' || index2 == 'dis' || index2 == 'rbo' ||
                index2 == 'far' || index2 == 'disr' || index2 == 'ln' ||
                index2 == 'trps' || index2 == 'tren' || index2 == 'rlkl' || index2 == 'vlde') {
                body_Obj[index2] = as_bool(body_Obj[index2]);
            }
            // Release 3 의 복합형 속성(024) — JSON 으로 저장한다. makeObject 를 거치지 않은 행이면 여기서 푼다.
            // 못 풀면 그대로 둔다(던지면 응답도 커넥션 반납도 못 한다 — parse_db_array 와 같은 이유).
            // gta(anyType)는 넣지 않는다 — makeObject 가 푼 값이 문자열 "123" 일 수 있고, 한 번 더 풀면 숫자가 된다.
            else if (index2 == 'esi' || index2 == 'ape' || index2 == 'spty' || index2 == 'nar' || index2 == 'conr') {
                if (typeof body_Obj[index2] === 'string') {
                    try {
                        body_Obj[index2] = JSON.parse(body_Obj[index2]);
                    }
                    catch (e) {
                    }
                }
            }
            else if (index2 == 'sri') {
                body_Obj.ri = body_Obj[index2];
                delete body_Obj[index2];
            }
            else if (index2 == 'spi') {
                body_Obj.pi = body_Obj[index2];
                delete body_Obj[index2];
            }
            else if (index2 == 'pv' || index2 == 'pvs') {
                // 가드가 뒤집혀 있었다. getType 은 문자열이 객체로 파싱되면
                // 'string_object' 를, *파싱에 실패하면* 'string' 을 돌려준다.
                // 그래서 === 'string' 조건은 정상적으로 저장된 pv 를 걸러내고
                // (원래 의도한 파싱은 영영 일어나지 않았다) 파싱 불가능한 값만
                // JSON.parse 로 넘겼다 — 반드시 던지는 자리였다.
                //
                // makeObject 가 이미 pv/pvs 를 파싱하므로 정상 값은 여기 오면
                // 객체다. 문자열로 남아 있다는 것은 그때 실패했다는 뜻이다.
                // 빈 객체로 바꿔치면 없는 권한을 지어내는 셈이라, 원본을 그대로
                // 두고 로그만 남긴다 — 운영자가 깨진 행을 알아볼 수 있어야 한다.
                if (getType(body_Obj[index2]) === 'string_object') {
                    body_Obj[index2] = JSON.parse(body_Obj[index2]);
                }
                else if (typeof body_Obj[index2] === 'string') {
                    console.error('[typeCheckAction] ' + index2 + ' 를 읽을 수 없어 원본 그대로 내보낸다');
                }
            }

            // 필수 속성이라 남긴 '' 같은 표시가 위에서 숫자·불리언으로 바뀌었으면
            // 그것은 값이 아니다 — parseInt('') 는 NaN(JSON 에서 null), '' 는 false 가
            // 된다. 숫자·불리언 속성에는 '' 라는 값이 없으므로 뺀다.
            if (typeof raw === 'string' && NO_VALUE_MARKS.indexOf(raw) !== -1 &&
                body_Obj.hasOwnProperty(index2) &&
                (typeof body_Obj[index2] === 'number' || typeof body_Obj[index2] === 'boolean')) {
                delete body_Obj[index2];
            }
        }
    }
}

// ── 여기 있던 XML 직렬화 514줄을 걷어냈다 (2026-08-31) ─────────────────
//
//     xmlInsert / xmlInsertAfter / xmlInsertList / xmlAction
//     convertXml / convertXml2 / convertXmlMqtt / convertXmlSgn
//
// 이 CSE 는 json 만 만든다. 관문 셋(HTTP Content-Type · WS 서브프로토콜 ·
// MQTT 토픽)이 xml/cbor 요청을 막고, apply_headers 가 모든 응답을 json 으로
// 고정하며, sgn.js 가 알림 형식에 json 리터럴을 넘긴다.
//
// 유일한 외부 호출처였던 pxy_mqtt 의 xml 분기는 앞 커밋에서 함께 지웠다.
//
// **바로 위 typeCheckAction(161-392) 과 바로 아래 typeCheckforJson 은
// json 경로 본체다.** 이름의 Xml/forJson 만 보고 경계를 잘못 잡으면
// sri->ri 치환·pv/pvs 처리·배열 컬럼 복구가 함께 날아간다.

exports.typeCheckforJson = function(body_Obj) {
    for (var index1 in body_Obj) {
        if(body_Obj.hasOwnProperty(index1)) {
            typeCheckAction(index1, body_Obj[index1]);
        }
    }
};

function typeCheckforJson2(body_Obj) {
    for (var index1 in body_Obj) {
        if(body_Obj.hasOwnProperty(index1)) {
            for (var index2 in body_Obj[index1]) {
                if (body_Obj[index1].hasOwnProperty(index2)) {
                    typeCheckAction(index1, body_Obj[index1][index2]);
                }
            }
        }
    }
}

var operation = {
    'post': 1,
    'get': 2,
    'put': 3,
    'delete': 4
};

/**
 * 결과 객체 → 응답 본문. 2단계의 생산자가 주는 out = { shape, rootnm, body }.
 *
 * 어느 모양이 어느 정규화를 받는지는 **여기(응답 층)가 안다** — shape.js 는
 * 값→값이고 정규화 함수를 인자로 받는다(갈래마다 깊이가 달라서). uril 은
 * 네 모양 중 유일하게 정규화를 안 한다 — 인자가 없는 것이 표시다.
 *
 * 모르는 shape 면 TypeError 를 던진다. 정산기(settle.done)가 잡아 500 으로
 * 낸다 — 여기서 잡으면 "무엇이 잘못됐는지" 를 정산기가 못 본다.
 *
 * **request.resourceObj 를 읽는 자리가 이 파일에는 없다.** 2단계 전에는
 * response_result / response_rcn3_result / search_result 셋이 각자 그것을
 * 읽어 본문을 만들었다 — 결과가 request 에 숨어 세 층을 건너왔다. 이제
 * 생산자(resource.js · fopt.js)가 out 을 인자로 올리고 정산기(settle.done)가
 * 여기로 가져온다. 셋은 2단계 10번(2026-09-05)에서 지웠다.
 *
 * rcn=0 이면 shape.single 이 null 을 주고 배출구가 빈 본문으로 보낸다. 옛
 * response_result 에 있던 rt 갈래(rt!=3 이면 응답 없이 콜백만 불러 요청이
 * 매달렸다)는 1단계에서 없앴다 — 실트래픽은 언제나 rt=3 이다.
 */
// 시험이 grouped 의 기대값을 body_of 자신이 아니라 shape.grouped + 이 함수로
// 따로 만들 수 있게 내보낸다. 안 내보내면 시험이 동어반복이 되어 grouped 의
// 정규화를 통째로 빼도 못 잡는다 — 배포 뒤 독립 검토가 변이로 확인했다.
exports.typeCheckforJson2 = typeCheckforJson2;

exports.body_of = function (out, rcn) {
    switch (out.shape) {
        case 'single':  return shape.single(out.body, rcn, _this.typeCheckforJson, out.keep);
        case 'rce':     return shape.rce(out.body, out.rootnm, _this.typeCheckforJson);
        case 'uril':    return shape.uril(out.body, out.rootnm);
        case 'grouped': return shape.grouped(out.body, out.rootnm, typeCheckforJson2);
    }
    throw new TypeError('body_of: unknown shape ' + JSON.stringify(out.shape));
};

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
    // 반납(done)은 블로킹과 같이 부른다.
    if (typeof request.deliver === 'function') {
        request.deliver(rsc, body);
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
