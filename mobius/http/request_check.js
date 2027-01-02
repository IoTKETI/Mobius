// Header, query and target-type checks of a request.
//
// The gates a route calls before the operation: X-M2M-* headers and filterCriteria (check_xm2m_headers), rt
// (check_request_query_rt), Content-Type and ty of a POST (check_post_content_type), allowed App-IDs,
// types the backend supports, and types that can be updated or deleted. The result is passed up as a reason code ('200' means pass).

// Numeric conditions of filterCriteria (sts, szb, lvl, stb, sza, lim, ofst); check_xm2m_headers rejects bad ones with 400-87
var filter_criteria = require('../filter_criteria');

// Single source of truth for deciding ty.
var type_resolver = require('../type_resolver');

var responder = require('../responder');
var url = require('url');

var request_body = require('./request_body');
var parse_to_json = request_body.parse_to_json;

exports.check_allowed_app_ids = check_allowed_app_ids;
exports.check_post_content_type = check_post_content_type;
exports.check_request_query_rt = check_request_query_rt;
exports.check_resource_supported = check_resource_supported;
exports.check_type_delete_resource = check_type_delete_resource;
exports.check_type_update_resource = check_type_update_resource;
exports.check_xm2m_headers = check_xm2m_headers;

function check_request_query_rt(request, callback) {
    //var ri = url.parse(request.url).pathname;

    //var url_arr = ri.split('/');
    //var last_url = url_arr[url_arr.length-1];
    //var op = 'direct';

    if (request.query.rt == 3) { // default, blocking
        callback('200');
    }
    // Non-blocking synchronous requests are not supported; there is no <request> resource.
    else if (request.query.rt == 1) { // nonBlockingRequestSynch
        // The standard's answer of a CSE without <request>: 5206/501 (TS-0004 7.3.2.2).
        console.log('[check_request_query_rt] 논블로킹(rt=1)은 지원하지 않는다');
        callback('501-5');
    }
    else if (request.query.rt == 2) { // nonBlockingRequestAsynch
        // Accepted: run_operation has already sent the acknowledgement and is now running the operation against a stand-in response (mobius/nonblocking.js). An rt=2 without X-M2M-RTU ended with 501-7 in accept_nonblocking and does not get here.
        callback('200');
    }
    else {
        callback('405-4');
    }
}

function check_xm2m_headers(request, callback) {
    // Check X-M2M-RI Header
    if (Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-ri')) {
        if (request.headers['x-m2m-ri'] === '') {
            callback('400-1');
            return;
        }
    }
    else {
        callback('400-1');
        return;
    }

    // X-M2M-RVI: the receiving CSE fills in 1 when it is missing (TS-0004 7.3.2.1). The value is not checked. The rvi of a response is the version of this CSE whatever was requested (apply_headers in mobius/http/reply.js). The filled value is carried on requests forwarded to a remote CSE and on group member requests.
    if (!Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-rvi')) {
        request.headers['x-m2m-rvi'] = '1';
    }

    // request.ty: the type of the resource this request creates or updates; null when not given.
    //
    // Decided in this order and never overturned:
    //   1. ty=N in Content-Type (right below)
    //   2. the body root name (type_resolver.resolve)
    // A mismatch is rejected with 400-42; a match only refines (ty=28 + hd:dooLk -> 98).
    //
    // null means 'not given' and collides with no type value. GET and DELETE have no body and keep null; they read the type from the target row.
    request.ty = null;

    if (Object.prototype.hasOwnProperty.call(request.headers, 'content-type')) {
        var content_type = request.headers['content-type'].split(';');
        for (var i in content_type) {
            if (Object.prototype.hasOwnProperty.call(content_type, i)) {
                var ty_arr = content_type[i].replace(/ /g, '').split('=');
                if (ty_arr[0].replace(/ /g, '') == 'ty') {
                    // 'ty' without a value (Content-Type: application/json;ty): ty_arr[1] is undefined; rejected with 400-55.
                    if (ty_arr[1] == null || ty_arr[1] === '') {
                        console.log('[check_xm2m_headers] Content-Type 의 ty 에 값이 없다: ' +
                                    request.headers['content-type']);
                        content_type = null;
                        callback('400-55');
                        return;
                    }
                    request.ty = ty_arr[1].replace(' ', '');
                    content_type = null;
                    break;
                }
            }
        }

        // ty=5 (CSEBase) is in the list but cannot be created by clients; a different reason from 'unsupported'.
        if (request.ty == '5') {
            callback('405-1');
            return;
        }

        // An explicit ty must be a type this CSE handles; ty_list is the single criterion. null (no ty in the header) is not filtered here; the body decides later (resolve).
        if (request.ty != null && !ty_list.includes(String(request.ty))) {
            console.log('[check_xm2m_headers] 지원하지 않는 ty: ' + request.ty);
            callback('400-3');
            return;
        }
    }


    // Check X-M2M-Origin Header
    if (Object.prototype.hasOwnProperty.call(request.headers, 'x-m2m-origin')) {
        if (request.headers['x-m2m-origin'] === '') {
            // The body has not been read yet; the decision uses only what the header declared.
            if (request.ty == '2' || request.ty == '16') {
                request.headers['x-m2m-origin'] = 'S';
            }
            else {
                callback('400-2');
                return;
            }
        }
    }
    // Without a From header only an AE create is accepted (TS-0004 7.3.2.1): an AE without a preferred AE-ID sends no From (TS-0001 10.1.2), and the CSE assigns one as for an empty From, 'S'. A remoteCSE registration needs From. The body has not been read yet, so only the ty of the header is used.
    else if (request.method === 'POST' && request.ty == '2') {
        request.headers['x-m2m-origin'] = 'S';
    }
    else {
        callback('400-2');
        return;
    }

    if (!Object.prototype.hasOwnProperty.call(request.query, 'fu')) {
        request.query.fu = 2;
    }

    // Numeric conditions of filterCriteria: a bad value is rejected, not dropped (TS-0004 6.3.5.8)
    var fc_code = filter_criteria.check(request.query);
    if (fc_code) {
        callback(fc_code);
        return;
    }

    // Without rcn, create, retrieve and update use 1 (attributes) and delete uses 0 (nothing) (TS-0004 7.3.3.12). rcn=1 returns the deleted resource.
    if (!Object.prototype.hasOwnProperty.call(request.query, 'rcn')) {
        request.query.rcn = (request.method === 'DELETE') ? 0 : 1;
    }

    if (!Object.prototype.hasOwnProperty.call(request.query, 'rt')) {
        request.query.rt = 3;
    }

    var allow = 1;
    if (allowed_ae_ids.length > 0) {
        allow = 0;
        for (var idx in allowed_ae_ids) {
            if (Object.prototype.hasOwnProperty.call(allowed_ae_ids, idx)) {
                if (usecseid == request.headers['x-m2m-origin']) {
                    allow = 1;
                    break;
                }
                else if (allowed_ae_ids[idx] == request.headers['x-m2m-origin']) {
                    allow = 1;
                    break;
                }
            }
        }

        if (allow == 0) {
            callback('403-1');
            return;
        }
    }


    // The primitive names the core reads, with the defaults filled above (From 'S').
    // The core does not read headers (test/core-binding-boundary.test.js); remote CSE forwarding and fan-out member requests relay the headers as they are.
    request.fr = request.headers['x-m2m-origin'];
    request.rqi = request.headers['x-m2m-ri'];
    request.rtu = request.headers['x-m2m-rtu'];     // where the rt=2 result is sent (nu of rt)
    request.nm = request.headers['x-m2m-nm'];       // name of the resource to create (a body rn takes precedence)
    callback('200');
}

// Decides the resource type from the body: the ty decision point for CREATE and UPDATE. Parsing happens in parse_to_json, the decision in type_resolver.
function check_resource_supported(request, callback) {
    parse_to_json(request, (code) => {
        if (code !== '200') {
            callback(code);
            return;
        }

        // The raw root key before normalisation is used. request.ty holds the header value (or null); resolve compares it with the body and returns the final value, or 400-42 on mismatch.
        var resolved = type_resolver.resolve(request.rawRootKey, request.ty);
        if (resolved.rsc !== '200') {
            callback(resolved.rsc);
            return;
        }

        request.ty = resolved.ty;
        callback('200');
    });
}

function check_allowed_app_ids(request, callback) {
    // request.ty was fixed from the body root by check_resource_supported, so this cannot mismatch; kept as a guard.
    if (responder.typeRsrc[request.ty] != Object.keys(request.pc)[0]) {
        callback('400-42');
        return;
    }

    if (request.ty == '2') {
        var allow = 1;
        if (allowed_app_ids.length > 0) {
            allow = 0;
            for (var idx in allowed_app_ids) {
                if (Object.prototype.hasOwnProperty.call(allowed_app_ids, idx)) {
                    if (allowed_app_ids[idx] == request.pc.ae.api) {
                        allow = 1;
                        break;
                    }
                }
            }
            if (allow == 0) {
                callback('403-4');
                return;
            }
        }
    }

    callback('200');
}

function check_type_update_resource(request, callback) {
    // Both CREATE and UPDATE decide ty through type_resolver.
    var body_root = Object.keys(request.pc)[0];
    var resolved = type_resolver.resolve(body_root, null);

    if (resolved.rsc === '200') {
        if (resolved.ty === '4') {
            callback('405-7');      // contentInstance cannot be updated
            return;
        }
        if (resolved.ty === '17') {
            // Unreachable since 17 (req) left typeRsrc; kept in case the req resource returns.
            callback('405-8');
            return;
        }
        request.ty = resolved.ty;
    }

    // Body root and ty must agree. POST checks this in check_allowed_app_ids; PUT checks it here so an unprefixed body ({"cnt":...}) or a type without an attribute table ({"m2m:cb":...}) does not reach resource.update.
    if (responder.typeRsrc[request.ty] != body_root) {
        callback('400-42');
        return;
    }

    if (url.parse(request.targetObject[Object.keys(request.targetObject)[0]].ri).pathname == ('/' + usecsebase)) {
        callback('405-9');
        return;
    }

    callback('200');
}

function check_type_delete_resource(request, callback) {
    if (url.parse(request.targetObject[Object.keys(request.targetObject)[0]].ri).pathname == ('/' + usecsebase)) {
        callback('405-9');
    }
    else {
        callback('200');
    }
}

// POST must carry ty in Content-Type (oneM2M HTTP binding CREATE).
function check_post_content_type(request, callback) {
    if (!Object.prototype.hasOwnProperty.call(request.headers, 'content-type')) {
        callback('400-20');
        return;
    }
    if (!request.headers['content-type'].includes('ty')) {
        callback('400-19');
        return;
    }
    callback('200');
}
