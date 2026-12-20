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

// sql_action is required for its side effect: loading it installs global.getType, which typeCheckAction below uses. The db_sql name itself is not referenced here.
var db_sql = require('./sql_action');


var _this = this;

var shape = require('./shape');
var attr_lists = require('./attr_lists');

// The resource type tables live in shape.js and are re-exported here for callers that use responder.typeRsrc.
var typeRsrc = shape.typeRsrc;
var mgoType = shape.mgoType;

exports.typeRsrc = typeRsrc;
exports.mgoType = mgoType;

/** Sets the response headers. The response is always application/json regardless of Accept; Content-Type and X-M2M-RSC are always set, and X-M2M-RI, X-M2M-RVI and Locale are echoed from the request when present. */
function apply_headers(request, response, rsc) {
    var h = request.headers || {};

    if (h.hasOwnProperty('x-m2m-ri'))  { response.header('X-M2M-RI',  h['x-m2m-ri']); }
    // rvi is the release version this response follows (TS-0001 8.1.3): the version of this CSE, not the one of the request. The guard is for callers that did not set it (tests): a throw while building a response would also lose the connection release.
    if (global.uservi) { response.header('X-M2M-RVI', global.uservi); }
    if (h.hasOwnProperty('locale'))    { response.header('Locale',    h['locale']); }

    response.header('Content-Type', 'application/json');
    response.header('X-M2M-RSC', rsc);
}

// Folds an address of this CSE (absolute, SP-relative, internal ri '/<CSEBase>/...') into a CSE-relative one. An SP-relative address of another CSE ('/csr1/grp/fopt') stays, because without the leading '/' it would become a path under this CSE. CSE-relative and unstructured addresses stay as they are.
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

// acpi and macp are always stored as internal ri by validate_acpi, so they are read as internal ri first. When the CSE-ID is '/' plus the CSEBase name, the internal ri '/Mobius/acp1' and the SP-relative unstructured '/Mobius/acp1' are the same text, and reading it as SP-relative would give 'acp1', which does not exist. mid is stored as received and follows the order of fold_cse_relative.
function fold_stored_acpi(v) {
    var folded = fold_internal_ri(v);
    return (folded !== v) ? folded : fold_cse_relative(v);
}

/** Reads a column that must be an array as an array. Never throws; an unreadable value becomes an empty array, matching makeObject in resource.js. */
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

// ── "No value" markers removed from responses ──
//
// Storage writes an attribute without a value as '', '[]', 'undefined' or '""', and makeObject turns '' and '[]' of list columns into []. Only those markers are removed from a response.
//
// '' and an empty list of a mandatory attribute (create_m_attr_list, the table the create check uses) are values: a mandatory attribute cannot be absent, so a stored '' or [] is what was sent (cin con:"", grp mid:[]). For an optional attribute they mean "no value", since storage cannot tell the two apart.
//
// 0, false, a list with entries and an object are always returned.
var NO_VALUE_MARKS = ['', 'undefined', '[]', '""'];

// Response root key ('m2m:cin', 'hd:bat', 'm2m:fwr') to attribute table key ('cin', 'hd_bat', 'fwr')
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

// Reads a stored boolean ("true" / "false" in a varchar) as the response boolean. Core code that acts on a stored value (disr in mobius/disable_retrieval.js) uses it too, so the behaviour matches what the response says. The comparison is loose, so an old row's "1" is true.
function as_bool(v) {
    return (v == 'true') || (v == true);
}

exports.as_bool = as_bool;

// Turns list entries and numeric conditions of enc into numbers; anything but an object is left as is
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
            // sub psn/nsp (positiveInteger), pn (enumeration) and nec (eventCat) are integers in the specification, and ln is in the boolean branch below; they are stored as varchar and converted here. The entry check is in mobius/numeric_attrs.js. smd dcrp is not included: it is a string in Release 2 and an integer later. The sst of mms (m2m:sessionState, 1 OFFLINE, 2 ONLINE) is an integer too.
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
                    // Values arriving here already failed to parse once in makeObject (resource.js), which leaves the original string; parse_db_array never throws, so a broken row cannot kill the worker during serialisation.
                    body_Obj[index2] = parse_db_array(body_Obj[index2], index2);
                }

                if (index2 == 'srt') {
                    for (index3 in body_Obj[index2]) {
                        if (body_Obj[index2].hasOwnProperty(index3)) {
                            body_Obj[index2][index3] = parseInt(body_Obj[index2][index3]);
                        }
                    }
                }
                // mid, acpi and macp fold addresses of this CSE into CSE-relative ones (fold_cse_relative). acpi and macp are stored as internal ri ('/Mobius/acp1'), which would read as SP-relative if returned as is. The form that was sent is not remembered: an acpi sent as an unstructured address is returned as a structured one.
                else if (index2 == 'mid' || index2 == 'acpi' || index2 == 'macp') {
                    var fold = (index2 == 'mid') ? fold_cse_relative : fold_stored_acpi;
                    for (var idx = 0; idx < body_Obj[index2].length; idx++) {
                        body_Obj[index2][idx] = fold(String(body_Obj[index2][idx]));
                    }
                }
            }
            // Subscription enc: list entries (net, chty) and numeric conditions (sts, stb, sza, szb, fo) are returned as numbers. They are stored as received ("3" or 3). A stored row is JSON text, so it is told apart by type.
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
            // Release 3 complex attributes (024), stored as JSON; parsed here for a row that did not go through makeObject. An unreadable value is left as is, since a throw here would lose the response and the connection release. gta (anyType) is not included: makeObject has already parsed it and the value may be the string "123".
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
                // getType returns 'string_object' for a string that parses as an object and 'string' when parsing fails. makeObject already parsed pv/pvs, so a value still stored as a string could not be parsed; it is left as is and logged rather than replaced with an empty object.
                if (getType(body_Obj[index2]) === 'string_object') {
                    body_Obj[index2] = JSON.parse(body_Obj[index2]);
                }
                else if (typeof body_Obj[index2] === 'string') {
                    console.error('[typeCheckAction] ' + index2 + ' 를 읽을 수 없어 원본 그대로 내보낸다');
                }
            }

            // A marker such as '' kept for a mandatory attribute is not a value once it has been converted to a number or boolean above (parseInt('') is NaN, null in JSON; '' becomes false). Numeric and boolean attributes have no '' value, so it is removed.
            if (typeof raw === 'string' && NO_VALUE_MARKS.indexOf(raw) !== -1 &&
                body_Obj.hasOwnProperty(index2) &&
                (typeof body_Obj[index2] === 'number' || typeof body_Obj[index2] === 'boolean')) {
                delete body_Obj[index2];
            }
        }
    }
}

// typeCheckAction above and typeCheckforJson below are the JSON normalisation path: sri->ri substitution, pv/pvs handling and array column recovery.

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
 * Result object -> response body. The producer gives out = { shape, rootnm, body }.
 *
 * This layer decides which normalisation each shape gets; shape.js takes the function as an argument because the depth differs per shape (uril gets none). An unknown shape throws a TypeError, which settle.done turns into a 500.
 *
 * With rcn=0 shape.single returns null and the outlet sends an empty body.
 */
// Exported so tests can build the expected grouped body from shape.grouped and this function independently of body_of.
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

// Outlet.
//
// send() below is the only place in this file that writes response bytes. respond() takes named fields, and send() validates rsc and status: an invalid spec is answered with 500 instead of throwing, because throwing mid-response would skip the connection release.

/**
 * Transmit. The only call to response.status().end() in this file.
 *
 * @param status   HTTP status; a string such as '200' is accepted (parseInt)
 * @param rsc      four-digit string for X-M2M-RSC
 * @param body     object to serialise as JSON; null sends an empty body
 * @param headers  extra headers set after apply_headers (or null)
 * @param done     called after transmission; settle releases the connection there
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

    // rt=2: the acknowledgement has already gone out, so the result is notified instead of sent (mobius/nonblocking.js). done is called as when blocking.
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
 * Public outlet.
 *
 *   respond(request, response, { code, dbg, detail }, done)          error
 *   respond(request, response, { status, rsc, body, headers }, done) success
 *
 * code is an rsc.js catalogue object (the code field of reason.js); it decides status, rsc and body. detail is logged with console.error and not sent.
 */
exports.respond = function (request, response, spec, done) {
    if (spec.code) {
        var code = spec.code;
        if (spec.detail) {
            console.error('[' + (code && code.name ? code.name : '?') + '] ' + spec.detail);
        }
        // Kept from the old error path: rt is forced to 3; it does not appear in the response.
        request.query.rt = 3;
        send(request, response, code.http, code.rsc, { 'm2m:dbg': spec.dbg }, null, done);
        return;
    }
    send(request, response, spec.status, spec.rsc, spec.body, spec.headers, done);
};
