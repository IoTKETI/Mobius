// Format checks of the request body.
//
// parse_body_format is the entry point: it reads the body as JSON (parse_to_json), turns long names into short names
// (make_short_nametype) and checks the shape of each attribute (string, list, object, number, boolean). The rule tables
// live in numeric_attrs, name_limits and sub_enc; this file only calls them.

var name_limits = require('../name_limits');

// Entry checks for numeric and boolean attributes, called by parse_body_format
var numeric_attrs = require('../numeric_attrs');

// Shape check of the subscription enc, called by parse_body_format (400-82 to 84, 501-8)
var sub_enc = require('../sub_enc');

// Whether nu and poa can be read as addresses; called by parse_body_format (400-89)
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
            // A cin con keeps the type it was sent with (mobius/con_value.js), but only when cin.con_type exists; otherwise it becomes a string like the other attributes, so the create response matches a later retrieval.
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

// Whether a parsed body is usable as a oneM2M request: a plain object, not null, not an array.
function usable_object(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
}

// Parses the request body once. The raw root key before normalisation is kept in request.rawRootKey; ty is decided from it.
function parse_to_json(request, callback) {
    if (request.bodyParsed) {
        callback('200');
        return;
    }

    // A successful parse does not mean the top level is an object (JSON.parse('3') gives a number); such bodies are rejected as 400-7.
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

// Whether a list has a null (or undefined) entry.
function has_null_entry(list) {
    for (var i = 0; i < list.length; i++) {
        if (list[i] == null) {
            return true;
        }
    }
    return false;
}

// Whether every entry of a list is a string. make_short_nametype converts only top-level values, not list entries.
function all_strings(list) {
    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] !== 'string') {
            return false;
        }
    }
    return true;
}

// List attributes whose entries must be strings: ae csz (MIME types), mms osd/asd (SDP), and the Release 3 lists daci, adri, apri, airi (m2m:listOfURIs), scp (MediaType), dcse, hael, hsl (m2m:listOfM2MID).
// nu, poa and mid are addresses and resource IDs: a stored number or object would throw when it is read as an address (url.parse, split), which ends the worker.
// That happens when a subscription is created (nu), whenever a notification is sent to that AE (poa), and when /fopt is called (mid).
var STRING_LIST_ATTRS = ['nu', 'poa', 'mid', 'csz', 'osd', 'asd', 'daci', 'scp', 'dcse', 'adri', 'apri', 'airi', 'hael', 'hsl'];

// Attributes that are a single string: nl (nodeLink) and or (ontologyRef) are URIs, soi is an m2m:ID, mei, egid and aid are m2m:externalID, sub nfu (notificationForwardingURI) is a URI. A list or object bound to SQL would fail on MySQL.
// For the attributes from the second line on, an object such as {"toString":1} throws as soon as it is turned into a string (the duplicate check of rn, the SQL binding of an update),
// and any object in cnf or cnd throws in split or includes; both end the worker. Every attribute that takes a string must be listed here.
// The standard defines lcp lou as a list of durations, but its column holds a single string, so a list is not accepted.
var STRING_ATTRS = ['nl', 'soi', 'or', 'mei', 'egid', 'aid', 'nfu',
                    'rn', 'cnf', 'gpi', 'su', 'gn', 'api', 'apn', 'cb', 'csi', 'tri', 'lou', 'lot', 'lor', 'lon',
                    'ni', 'hcl', 'mgca', 'dcrp', 'dsp', 'soe', 'cnd'];

// Complex (object) attributes, stored as JSON without looking inside: esi m2m:e2eSecInfo, ape m2m:activityPatternElements, spty m2m:specializationType, nar m2m:batchNotify, conr m2m:contentRef.
var OBJECT_ATTRS = ['esi', 'ape', 'spty', 'nar', 'conr'];

function parse_body_format(request, callback) {
    parse_to_json(request, (code) => {
        if (code === '200') {
            var body_Obj = request.pc;
            for (var prop in body_Obj) {
                if (Object.prototype.hasOwnProperty.call(body_Obj, prop)) {
                    // Numeric attributes accept only non-negative integers; an empty string becomes null and follows the null path.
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
                                // In an update, null means "delete this attribute" (oneM2M); resource.js null_on_update decides whether it can be deleted and what it becomes. In a create, null is still 400-8.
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
                                // ae csz is a list of MIME type strings; the osd and asd of mms (46) are lists of SDP strings.
                                else if (STRING_LIST_ATTRS.indexOf(attr) !== -1 && !all_strings(body_Obj[prop][attr])) {
                                    callback('400-77');
                                    return;
                                }
                                // A value that cannot be read as an address ('http://[abc', port 99999) makes url.parse or http.request throw even though it is a string,
                                // which ends the worker in the same places.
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
                            // The branches below look inside an object value. A null value is left to the later stages (400-26 for a mandatory attribute, the default for an optional one on create). The list attributes above and lbl handle null on their own.
                            else if (body_Obj[prop][attr] == null) {
                            }
                            // nl (nodeLink, ae and csr) is a single URI string; objects and arrays are rejected. make_short_nametype has already turned numbers and booleans into strings. The soi of mms and or, mei, egid, aid (STRING_ATTRS) follow the same rule.
                            else if (STRING_ATTRS.indexOf(attr) !== -1 && typeof body_Obj[prop][attr] === 'object') {
                                callback('400-77');
                                return;
                            }
                            // A complex attribute must be an object; a string, list or number would be stored as JSON and returned in a shape the standard does not define.
                            else if (OBJECT_ATTRS.indexOf(attr) !== -1 &&
                                     (typeof body_Obj[prop][attr] !== 'object' || Array.isArray(body_Obj[prop][attr]))) {
                                callback('400-79');
                                return;
                            }
                            // Shape of a subscription enc (mobius/sub_enc.js). A missing net is accepted and means 1 (TS-0004 7.5.1.2.2). Whether chty can be a child of the subscribed resource, and nct, need the target and are checked later (sub.build_sub, resource.update_resource).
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
                                            // A null acr or acco entry is rejected with the reason acp.validate_privileges uses for the same case (400-56).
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
                    // Storage widths, checked after the shape checks above (400-8 and the like).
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
