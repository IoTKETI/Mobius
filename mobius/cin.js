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
var con_value = require('./con_value');   // con 의 타입 — JSON 모양 문자열은 객체, "null" 은 문자열

//var _this = this;



exports.build_cin = function(request, response, resource_Obj, body_Obj, callback) {
    var rootnm = request.headers.rootnm;

    // body
    // con 이 null 이면 여기 오기 전에 build_resource 가 400-26 으로 끝낸다.
    // con['$'] 이면 con['_'] 를 꺼내던 분기가 여기 있었다 — xml 파서가 만들던 모양이고
    // xml 은 지원하지 않는다(2026-08-31). null 이면 그 분기가 역참조로 워커를 죽였다.
    resource_Obj[rootnm].con = body_Obj[rootnm].con;
    /*if (Array.isArray(body_Obj[rootnm].con)) {
        return 'array';
    }
    else if (typeof body_Obj[rootnm].con == 'string') {
        return 'string';
    }
    else if (body_Obj[rootnm].con != null && typeof body_Obj[rootnm].con == 'object') {
        if(body_Obj[rootnm].con['$'] != null) {

        }
        else {
            resource_Obj[rootnm].con = body_Obj[rootnm].con;
        }
    }
    else {
        return 'other';
    }*/

    // JSON 모양 문자열은 객체로 받는다. "null" 은 문자열로 둔다 — 풀면 null 이 되어 필수 속성
    // con 이 응답에서 사라졌다(mobius/con_value.js). 숫자·불리언은 그 타입 그대로 온다(020 뒤).
    resource_Obj[rootnm].con = con_value.normalize(resource_Obj[rootnm].con);
    if (typeof resource_Obj[rootnm].con === 'string') {
        resource_Obj[rootnm].cs = Buffer.byteLength(resource_Obj[rootnm].con, 'utf8').toString();
    }
    else {
        resource_Obj[rootnm].cs = Buffer.byteLength(JSON.stringify(resource_Obj[rootnm].con), 'utf8').toString();
    }

    // 한 건이 컨테이너 mbs 보다 크면 받지 않는다(TS-0004 7.4.7.2.1) — con 의 타입과 상관없이.
    // 이 비교가 문자열 갈래 안에 있어서 숫자·불리언·객체 con 은 mbs 를 넘어도 만들어졌다
    // (test/cin-mbs.test.js). 합계가 넘는 것은 여기서 막지 않는다 — 저장한 뒤 같은 요청 안에서 오래된 것부터
    // 지운다(mobius/cin_limit.js). 한 요청이 지우지 못한 것은 마스터의 purge_sweep 이 지운다.
    if(request.headers.hasOwnProperty('mbs')) {
        if(parseInt(request.headers.mbs) < parseInt(resource_Obj[rootnm].cs)) {
            callback('406-3');
            return;
        }
    }

    resource_Obj[rootnm].cnf = (body_Obj[rootnm].cnf) ? body_Obj[rootnm].cnf : '';
    if(resource_Obj[rootnm].cnf != '') {
        if (resource_Obj[rootnm].cnf.split(':')[0] == '') {
            callback('400-32');
            return;
        }
    }

    resource_Obj[rootnm].or = (body_Obj[rootnm].or) ? body_Obj[rootnm].or : '';
    // cr 은 서버가 정한다 — 이유는 mobius/cnt.js 의 같은 자리 주석 참조.
    resource_Obj[rootnm].cr = request.headers['x-m2m-origin'];

    request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
    resource_Obj = null;

    callback('200');
};
