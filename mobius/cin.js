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
var con_value = require('./con_value');   // type of con: a JSON-shaped string becomes an object, "null" stays a string

exports.build_cin = function(request, response, resource_Obj, body_Obj, callback) {
    var rootnm = request.headers.rootnm;

    // body
    // build_resource rejects a null con with 400-26 before this point.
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

    // A JSON-shaped string is taken as an object; "null" stays a string (mobius/con_value.js). Numbers and booleans keep their type once cin.con_type exists.
    resource_Obj[rootnm].con = con_value.normalize(resource_Obj[rootnm].con);
    if (typeof resource_Obj[rootnm].con === 'string') {
        resource_Obj[rootnm].cs = Buffer.byteLength(resource_Obj[rootnm].con, 'utf8').toString();
    }
    else {
        resource_Obj[rootnm].cs = Buffer.byteLength(JSON.stringify(resource_Obj[rootnm].con), 'utf8').toString();
    }

    // A single instance larger than the container's mbs is rejected (TS-0004 7.4.7.2.1), whatever the type of con. A total over mbs is not rejected here: the older cin that fall outside the limit are hidden when read (mobius/cin_window.js) and removed by the primary's purge_sweep.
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
    // cr is set by the server from the origin header.
    resource_Obj[rootnm].cr = request.headers['x-m2m-origin'];

    request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
    resource_Obj = null;

    callback('200');
};
