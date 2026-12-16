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
var attr_defaults = require('./attr_defaults');
var db_sql = require('./sql_action');
var sub_enc = require('./sub_enc');

function verify_nu(request, response, body_Obj, req_count, callback) {
    var rootnm = request.headers.rootnm;
    var nu_arr = body_Obj[rootnm].nu;

    if(req_count == nu_arr.length) {
        callback('200');
        return;
    }

    var nu = nu_arr[req_count];
    var sub_nu = url.parse(nu);
    if(sub_nu.protocol == null) { // ID format
        if (nu.charAt(0) != '/') {
            var absolute_url = '/' + nu;
        }
        else {
            absolute_url = nu.replace(/\/\/[^\/]+\/?/, '\/');
            absolute_url = absolute_url.replace(/\/[^\/]+\/?/, '/');
        }

        var absolute_url_arr = absolute_url.split('/');

        db_sql.get_ri_sri(request.db_connection, absolute_url_arr[1].split('?')[0], function (err, results) {
            if (err) {
                callback('500-2');
            }
            else {
                absolute_url = (results.length == 0) ? absolute_url : ((results[0].hasOwnProperty('ri')) ? absolute_url.replace('/' + absolute_url_arr[1], results[0].ri) : absolute_url);

                results = null;
                db_sql.select_ri_lookup(request.db_connection, absolute_url, function (err, results_ri) {
                    if (results_ri.length == 0) {
                        callback('500-2');
                        return;
                    }

                    results_ri = null;
                    verify_nu(request, response, body_Obj, ++req_count, function (code) {
                        callback(code);
                    });
                });
            }
        });
    }
    else {
        verify_nu(request, response, body_Obj, ++req_count, function (code) {
            callback(code);
        });
    }
}

exports.build_sub = function(request, response, resource_Obj, body_Obj, callback) {
    var rootnm = request.headers.rootnm;

    // body

    // enc 의 모양은 입구(app.js 의 parse_body_format)가 봤다. 여기서는 구독할 리소스를 알아야 하는 둘을 본다
    // (Release 3 맞추기 4단계, 2026-12-16, mobius/sub_enc.js) — chty 가 그 리소스의 자식 타입인가(Recv-6.5, 400-85),
    // nct 4 면 net 6 이 있는가(400-86). nu 검증(DB 조회)보다 먼저 본다.
    var parent = request.targetObject ? request.targetObject[Object.keys(request.targetObject)[0]] : null;
    var enc_given = body_Obj[rootnm].enc ? body_Obj[rootnm].enc : attr_defaults.of('sub', 'enc');
    var enc_code = sub_enc.check_chty(enc_given, parent ? parent.ty : null) ||
                   sub_enc.check_nct(body_Obj[rootnm].nct, enc_given);
    if (enc_code) {
        callback(enc_code);
        return;
    }

    // verify nu
    verify_nu(request, response, body_Obj, 0, function (code) {
        if(code === '200') {
            resource_Obj[rootnm].nu = body_Obj[rootnm].nu;

            resource_Obj[rootnm].enc = (body_Obj[rootnm].enc) ? body_Obj[rootnm].enc : attr_defaults.of('sub', 'enc');
            resource_Obj[rootnm].exc = (body_Obj[rootnm].exc) ? body_Obj[rootnm].exc : attr_defaults.of('sub', 'exc');
            resource_Obj[rootnm].gpi = (body_Obj[rootnm].gpi) ? body_Obj[rootnm].gpi : attr_defaults.of('sub', 'gpi');
            resource_Obj[rootnm].nfu = (body_Obj[rootnm].nfu) ? body_Obj[rootnm].nfu : attr_defaults.of('sub', 'nfu');
            resource_Obj[rootnm].bn = (body_Obj[rootnm].bn) ? body_Obj[rootnm].bn : attr_defaults.of('sub', 'bn');
            resource_Obj[rootnm].rl = (body_Obj[rootnm].rl) ? body_Obj[rootnm].rl : attr_defaults.of('sub', 'rl');
            resource_Obj[rootnm].psn = (body_Obj[rootnm].psn) ? body_Obj[rootnm].psn : '';
            resource_Obj[rootnm].pn = (body_Obj[rootnm].pn) ? body_Obj[rootnm].pn : attr_defaults.of('sub', 'pn');
            resource_Obj[rootnm].nsp = (body_Obj[rootnm].nsp) ? body_Obj[rootnm].nsp : attr_defaults.of('sub', 'nsp');
            resource_Obj[rootnm].ln = (body_Obj[rootnm].ln) ? body_Obj[rootnm].ln : attr_defaults.of('sub', 'ln');
            resource_Obj[rootnm].nct = (body_Obj[rootnm].nct) ? body_Obj[rootnm].nct : attr_defaults.of('sub', 'nct');
            resource_Obj[rootnm].nec = (body_Obj[rootnm].nec) ? body_Obj[rootnm].nec : attr_defaults.of('sub', 'nec');
            resource_Obj[rootnm].su = (body_Obj[rootnm].su) ? body_Obj[rootnm].su : '';
            // cr 은 서버가 정한다 — 이유는 mobius/cnt.js 의 같은 자리 주석 참조.
            resource_Obj[rootnm].cr = request.headers['x-m2m-origin'];

            request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
            resource_Obj = null;

            callback(code);
        }
        else {
            callback(code)
        }
    });
};


// exports.modify_sub = function(request, response, resource_Obj, body_Obj, callback) {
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
//             body_Obj['dbg'] = 'expiration time is before now';
//             responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//             callback('0', resource_Obj);
//             return '0';
//         }
//     }
//
//     callback('1', resource_Obj);
// };


