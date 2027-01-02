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
var responder = require('./responder');
var attr_defaults = require('./attr_defaults');
var sub_enc = require('./sub_enc');
var nu_resolve = require('./nu_resolve');

exports.build_sub = function(request, resource_Obj, body_Obj, callback) {
    var rootnm = request.rootnm;

    // body

    // The shape of enc was checked at the entry (parse_body_format in mobius/http/request_body.js). Two checks need the resource being subscribed to (mobius/sub_enc.js): whether chty lists types that can be its children (Recv-6.5, 400-85), and whether nct fits the net of enc (400-86). They come before the nu check, which queries the DB.
    var parent = request.targetObject ? request.targetObject[Object.keys(request.targetObject)[0]] : null;
    var enc_given = body_Obj[rootnm].enc ? body_Obj[rootnm].enc : attr_defaults.of('sub', 'enc');
    var enc_code = sub_enc.check_chty(enc_given, parent ? parent.ty : null) ||
                   sub_enc.check_nct(body_Obj[rootnm].nct, enc_given);
    if (enc_code) {
        callback(enc_code);
        return;
    }

    // nu check; an update (resource.update_resource) calls the same one
    nu_resolve.verify(request.db_connection, body_Obj[rootnm].nu, function (ok) {
        if(ok) {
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
            resource_Obj[rootnm].nct = (body_Obj[rootnm].nct) ? body_Obj[rootnm].nct : sub_enc.default_nct(enc_given);
            resource_Obj[rootnm].nec = (body_Obj[rootnm].nec) ? body_Obj[rootnm].nec : attr_defaults.of('sub', 'nec');
            resource_Obj[rootnm].su = (body_Obj[rootnm].su) ? body_Obj[rootnm].su : '';
            // cr is set by the server from the origin header.
            resource_Obj[rootnm].cr = request.fr;

            request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
            resource_Obj = null;

            callback('200');
        }
        else {
            callback('500-2');
        }
    });
};

