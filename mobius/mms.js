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

var url = require('url');
var util = require('util');
var responder = require('./responder');
var attr_defaults = require('./attr_defaults');   // 생성 기본값 — 갱신 null 도 같은 표를 읽는다


// 부모가 AE 인데 sessionCapabilities(scp)가 없는가 — TS-0004 7.4.56.2.1 은 "대상 <AE> 에 scp 가 없으면
// TARGET_HAS_NO_SESSION_CAPABILITY" 라고만 말한다. remoteCSE 에는 scp 속성이 없어 보지 않는다.
// scp 는 024 의 컬럼이라 그 전(스위치 꺼짐)에는 저장할 곳이 없다 — 보지 않는다. 안 그러면 mms 를 하나도
// 못 만든다.
function parent_lacks_scp(request) {
    if (!global.r3_attr_columns || !request.targetObject) {
        return false;
    }
    var parent = request.targetObject[Object.keys(request.targetObject)[0]];
    if (!parent || String(parent.ty) !== '2') {
        return false;
    }
    return !Array.isArray(parent.scp) || parent.scp.length === 0;
}

exports.build_mms = function(request, response, resource_Obj, body_Obj, callback) {
    var rootnm = request.headers.rootnm;

    if (parent_lacks_scp(request)) {
        callback('403-9');
        return;
    }

    // Release 3 multimediaSession(46, TS-0004 7.4.56). soi·osd 는 필수라 생성 검사가 이미 봤고, asd·sst 는
    // 생성 불가라 본문에 올 수 없다 — 기본값(빈 목록 · 1 OFFLINE)으로 시작한다.
    resource_Obj[rootnm].soi = body_Obj[rootnm]['soi'];
    resource_Obj[rootnm].osd = body_Obj[rootnm]['osd'];
    resource_Obj[rootnm].asd = attr_defaults.of('mms', 'asd');
    resource_Obj[rootnm].sst = attr_defaults.of('mms', 'sst');

    // 생성자. security.check 가 이 값을 요청자와 대조한다 — 비어 있으면 만든 AE 도
    // 자기 mms 를 갱신·삭제하지 못하고 403 을 받았다(2026-12-08 실측, 두 백엔드 모두).
    resource_Obj[rootnm].cr = request.headers['x-m2m-origin'];

    request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
    resource_Obj = null;

    callback('200');
};

//
//
// exports.modify_mms = function(request, response, resource_Obj, body_Obj, callback) {
//     var rootnm = request.headers.rootnm;
//
//     // check M
//     for (var attr in update_m_attr_list[rootnm]) {
//         if (update_m_attr_list[rootnm].hasOwnProperty(attr)) {
//             if (body_Obj[rootnm].includes(attr)) {
//             }
//             else {
//                 body_Obj = {};
//                 body_Obj['dbg'] = 'BAD REQUEST: ' + attr + ' is \'Mandatory\' attribute';
//                 responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//                 callback('0', resource_Obj);
//                 return '0';
//             }
//         }
//     }
//
//     // check NP and body
//     for (attr in body_Obj[rootnm]) {
//         if (body_Obj[rootnm].hasOwnProperty(attr)) {
//             if (update_np_attr_list[rootnm].includes(attr)) {
//                 body_Obj = {};
//                 body_Obj['dbg'] = 'BAD REQUEST: ' + attr + ' is \'Not Present\' attribute';
//                 responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//                 callback('0', resource_Obj);
//                 return '0';
//             }
//             else {
//                 if (update_opt_attr_list[rootnm].includes(attr)) {
//                 }
//                 else {
//                     body_Obj = {};
//                     body_Obj['dbg'] = 'NOT FOUND: ' + attr + ' attribute is not defined';
//                     responder.response_result(request, response, 404, body_Obj, 4004, request.url, body_Obj['dbg']);
//                     callback('0', resource_Obj);
//                     return '0';
//                 }
//             }
//         }
//     }
//
//     update_body(rootnm, body_Obj, resource_Obj); // (attr == 'aa' || attr == 'poa' || attr == 'lbl' || attr == 'acpi' || attr == 'srt' || attr == 'nu' || attr == 'mid' || attr == 'macp')
//
//     resource_Obj[rootnm].st = (parseInt(resource_Obj[rootnm].st, 10) + 1).toString();
//
//     var cur_d = new Date();
//     resource_Obj[rootnm].lt = cur_d.toISOString().replace(/-/, '').replace(/-/, '').replace(/:/, '').replace(/:/, '').replace(/\..+/, '');
//
//     if (resource_Obj[rootnm].et != '') {
//         if (resource_Obj[rootnm].et < resource_Obj[rootnm].ct) {
//             body_Obj = {};
//             body_Obj['dbg'] = 'expiration is before now';
//             responder.response_result(request, response, 400, body_Obj, 4000, request.url, 'expiration is before now');
//             callback('0', resource_Obj);
//             return '0';
//         }
//     }
//
//     callback('1', resource_Obj);
// };

