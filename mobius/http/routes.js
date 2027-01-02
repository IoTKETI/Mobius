// HTTP routes and the operation flow.
//
// install(app) sets up the json gate and the four routes (POST, GET, PUT, DELETE). A route runs with_connection (connection and
// settler), then the per-method gates (request_check), then run_operation (target lookup, lookup_*); a fan-out goes to
// run_fanout and a remote CSE to forward_csr. app.js calls install once at boot; in the middleware order it comes after
// the cors and morgan of app.js.

var RSC = require('../rsc').RSC;

// Parent-child type table, asked by lookup_create (403-2). The chty of a subscription enc uses the same table
var child_types = require('../child_types');

// Rejects retrieval and deletion of a cin under a container whose disr is true (405-6); used by lookup_retrieve and lookup_delete
var disable_retrieval = require('../disable_retrieval');

var fanout = require('../fanout');

var fopt = require('../fopt');

// Result notification of rt=2; uses the same sender and nu resolution as subscription notifications
var nonblocking = require('../nonblocking');

var nu_resolve = require('../nu_resolve');

var resource = require('../resource');

// Writing the HTTP response (headers, status, body); the core does not know HTTP
var reply = require('./reply');

var route_gate = require('../route_gate');

var security = require('../security');

// Settles a request: response and connection release, once.
var settle_mod = require('./settle');

var db = require('../db');
var hit_counter = require('../hit_counter');
var reason = require('../reason');
var sgn_man = require('../sgn_man');

var request_body = require('./request_body');
var parse_body_format = request_body.parse_body_format;
var request_check = require('./request_check');
var check_allowed_app_ids = request_check.check_allowed_app_ids;
var check_post_content_type = request_check.check_post_content_type;
var check_request_query_rt = request_check.check_request_query_rt;
var check_resource_supported = request_check.check_resource_supported;
var check_type_delete_resource = request_check.check_type_delete_resource;
var check_type_update_resource = request_check.check_type_update_resource;
var check_xm2m_headers = request_check.check_xm2m_headers;
var forward_csr = require('./forward_csr');
var forward_to_csr = forward_csr.forward_to_csr;
var target_url = require('./target_url');
var get_target_url = target_url.get_target_url;

// Decides only whether the fanOutPoint target is a group with members; it sends no response.
//   '1' -> group with members; the group resource is the second argument
//   '2' -> group with empty mid   -> the caller answers 403-6
//   '0' -> not a group            -> the caller answers 404-4
/**
 * Handles a fanOutPoint (/fopt) request; the four methods share this flow.
 *
 *   access_value  POST '1' / GET '2' ('32' for discovery) / PUT '4' / DELETE '8'
 *   parse_body    whether the body must be read (POST and PUT)
 *
 *   1. check that the target is a group with members (check_grp)
 *   2. check access with the group's macp, or its acpi when there is no macp (fanout.members_acpi)
 *   3. read the body if needed
 *   4. send the request to every member (fopt.check)
 *
 * Access denial is 403-5 here, not 403-3.
 *
 * rt is judged as on the other routes (check_request_query_rt): rt=1 is 501-5 (5206), an unknown value 405-4. An rt=2 request that passed the steps above is acknowledged and the aggregated member responses are notified (TS-0004 7.4.14.2.5); without X-M2M-RTU it is 501-7 (accept_nonblocking). Members are asked in blocking mode: fanout.js drops rt and X-M2M-RTU from the member requests.
 */
function run_fanout(request, response, settle, access_value, parse_body) {
    check_request_query_rt(request, (rt_code) => {
        if (rt_code !== '200') { settle.error(rt_code); return; }

        check_grp(request, (rsc, result_grp) => {
            if (rsc !== '1') {
                // '2' means a group with an empty mid; anything else is not a group.
                settle.error(rsc === '2' ? '403-6' : '404-4');
                return;
            }

            var body_Obj = {};
            var target_ty = request.targetObject[Object.keys(request.targetObject)[0]].ty;

            // Without macp the group's acpi decides (TS-0004 7.4.14.2.1 to 4, fanout.members_acpi).
            security.check(request, target_ty, fanout.members_acpi(result_grp), access_value, result_grp.cr, (code) => {
                if (code === '0') { settle.error('403-5'); return; }
                if (code !== '1') { settle.error(code); return; }

                // Fan-out cycle: stop when this group is already on the path of groups the request came through (PATH_HEADER in fanout.js). An entry is the CSE-ID plus the structured path. This comes after the access check, so a request without access is 403-5 whatever its path, and before the rt=2 acknowledgement.
                var self_id = usecseid + result_grp.ri;
                var seen = fanout.read_path(request.headers);
                if (seen.indexOf(self_id) >= 0) { settle.error('409-7'); return; }
                request.fopt_path = seen.concat([self_id]);

                function fan_out() {
                    if (request.query.rt == 2) {
                        accept_nonblocking(request, response, settle, run);
                        return;
                    }
                    run();
                }

                // The result goes out as the response when blocking and as a notification when rt=2 (request.deliver). Settlement happens only here.
                // The connection is released before the member requests: fopt.check finishes its two queries and calls settle.release_now.
                function run() {
                    fopt.check(request, result_grp, body_Obj, (code, out) => {
                        settle.done(code, out);
                    }, settle.release_now);
                }

                if (!parse_body) { fan_out(); return; }

                parse_body_format(request, (code) => {
                    if (code !== '200') { settle.error(code); return; }
                    fan_out();
                });
            });
        });
    });
}

function check_grp(request, callback) {
    var result_Obj = request.targetObject;
    var rootnm = Object.keys(result_Obj)[0];

    if (result_Obj[rootnm].ty == 9) {
        if (result_Obj[rootnm].mid.length == 0) {
            callback('2');
            return '0';
        }
        else {
            callback('1', result_Obj[rootnm]);
            return '1';
        }
    }
    else {
        callback('0');
        return '0';
    }
}

/** Leases a connection for one request and builds its settler. When no connection can be leased, a settler without a connection answers with the reason. fn receives only the settler; the connection goes to request.db_connection and the settler releases it. */
function with_connection(request, response, fn) {
    db.getConnection((code, connection) => {
        if (code !== '200') {
            // no connection was leased; nothing to release, so null
            make_settler(request, response, null).error(code);
            return;
        }
        request.db_connection = connection;
        fn(make_settler(request, response, connection));
    });
}

/**
 * Common tail once the target is known: the target ri becomes request.url, the (fu, rcn) gate is applied,
 * lookup_* runs and the result is settled. The four routes share it.
 *
 * request.url is set before the gate (only the response log of the binding reads it; the core reads request.to, set by
 * target_step). DELETE also sets request.pi (resource.delete finds the parent by it). The allowed combinations
 * of the gate are the table in mobius/route_gate.js; test/route-gate.test.js checks every combination.
 */
// method is the name the route knows, not request.method: Express 4 routes HEAD through app.get('*') with request.method 'HEAD', which the gate table does not know. HEAD is treated as GET; Node discards the body.
function run_operation(request, response, settle, method, lookup) {
    var rootnm = Object.keys(request.targetObject)[0];
    request.url = request.targetObject[rootnm].ri;
    if (method === 'DELETE') { request.pi = request.targetObject[rootnm].pi; }

    var reject = route_gate.reject(method, request.query);
    if (reject) { settle.error(reject); return; }

    // rt=2 (nonBlockingRequestAsynch): a request that got this far can be accepted. The acknowledgement (1002/202) goes out first, then the operation runs against a stand-in response and its result is notified as m2m:rsp (mobius/nonblocking.js, TS-0004 7.3.2.2, 7.5.1.2.5). The settlement is the same: the response outlet hands the result to request.deliver and the connection is released in the same place.
    if (request.query.rt == 2) {
        accept_nonblocking(request, response, settle, run);
        return;
    }
    run();

    // The operation: the result goes out as the response when blocking and as a notification when rt=2 (request.deliver). Settlement happens only here.
    function run() {
        lookup(request, (code, out) => { settle.done(code, out); });
    }
}

/**
 * rt=2: sends the acknowledgement (1002/202), runs the operation with run() and notifies the result as m2m:rsp.
 * Shared by run_operation and run_fanout (for a group the aggregate is notified, TS-0004 7.4.14.2.5).
 *
 * Without X-M2M-RTU the answer is 501-7 (5001 NOT_IMPLEMENTED) and no acknowledgement. The standard sends the result
 * to the Originator (7.5.1.2.5), but that address is a poa that was never verified at registration, and for an rt=2 AE
 * registration the AE does not exist yet. The result goes only to the addresses the requester put in X-M2M-RTU; an empty one sends it nowhere.
 * This is the only path to the acknowledgement, so the check lives only here.
 */
function accept_nonblocking(request, response, settle, run) {
    if (nonblocking.targets(request.headers['x-m2m-rtu']) === null) { settle.error('501-7'); return; }
    nonblocking.accept(request, run, {
        resolve: nu_resolve.resolve,
        ack: function () { reply.ack(request, response); },
        post: sgn_man.post
    });
}

/** Counts one request in the hit statistics: worker memory only, written by the hit_counter timer, no connection leased. Called after check_xm2m_headers passed and, for GET, after the extra API paths were excluded, so rejected requests are not counted. */
function count_hit(binding) {
    hit_counter.add(binding);
}

// Error responses go through one path: pass only the code key ('400-8') and the catalogue fills in the rest.
// The settler lives in mobius/http/settle.js; this only hands it response_error_result, which ties the reason catalogue
// to reply.respond.
function make_settler(request, response, connection) {
    // The release function is injected so settle.js does not depend on the DB facade.
    return settle_mod.make(request, response, connection, response_error_result, db.release);
}

function response_error_result(request, response, code, callback) {
    var r = reason.get(code);
    if (!r) {
        // A code that is not in the catalogue is answered with 500 and logged.
        console.error('[response_error_result] 정의되지 않은 코드: ' + code);
        reply.respond(request, response, {
            code: RSC.INTERNAL_SERVER_ERROR,
            dbg: 'internal error',
            detail: 'unknown result code: ' + code
        }, callback);
        return;
    }
    // dbg goes to the client body (m2m:dbg); detail goes to the log only.
    reply.respond(request, response, { code: r.code, dbg: r.msg, detail: r.detail }, callback);
}

/** Decides the cr (creator) of the resource being checked: aei for an AE, csi for a remoteCSE. Resources without any ACP are judged by 'requester == cr', so this value decides the outcome. create does not use it: a remoteCSE parent keeps its cr. */
function resolve_cr(target) {
    if (target.ty == 2) {
        target.cr = target.aei;
    }
    else if (target.ty == 16) {
        target.cr = target.csi;
    }
}

/**
 * Common tail of the four lookup_* functions: check access, then run the operation.
 *
 *   1. security.check
 *   2. '1' runs the operation, '0' is 403-3, anything else is passed up as is.
 *
 * cr is prepared by the caller because create and the others differ.
 *
 * @param target        the resource checked: the parent for create, the resource itself otherwise
 * @param access_value  oneM2M acop bit: create '1' (sub '3') / retrieve '2' (discovery '32') / update '4' / delete '8'
 * @param run           the operation to run when access is granted (resource.create etc.)
 */
function authorize_and_run(request, target, access_value, run, callback) {
    security.check(request, target.ty, target.acpi, access_value, target.cr, (code) => {
        if (code === '1') {
            // The callback is passed through unchanged so the (null, out) result of resource.* reaches the settler.
            run(request, callback);
        }
        else if (code === '0') {
            callback('403-3');
        }
        else {
            callback(code);
        }
    });
}

function lookup_create(request, callback) {
    check_request_query_rt(request, (code) => {
        if (code === '200') {
            var parentObj = request.targetObject[Object.keys(request.targetObject)[0]];

                // Which type may be created under which is decided by mobius/child_types.js.
                if (!child_types.allowed(request.ty, parentObj.ty)) {
                    callback('403-2');
                    return;
                }

                if ((request.ty == 4) && (parentObj.ty == 3)) { // contentInstance
                    if (parseInt(parentObj.mni) == 0) {
                        callback('406-1');
                        return;
                    }
                    else if (parseInt(parentObj.mbs) == 0) {
                        callback('406-2');
                        return;
                    }

                    // mbs of the parent container; a single cin larger than it is 406-3 (cin.build_cin). It is kept on the request, not in
                    // the request headers, which hold only what the client sent.
                    request.parent_mbs = parentObj.mbs;
                }

                if (parentObj.length == 0) {
                    parentObj = {};
                    parentObj.cr = '';
                    console.log('no creator');
                }
                else {
                    if (parentObj.ty == 2) {
                        parentObj.cr = parentObj.aei;
                    }
                }

                // Subscription creation checks '3' (CREATE|RETRIEVE), not CREATE alone.
                var access_value = (request.ty == 23) ? security.ACOP.SUB_CREATE : security.ACOP.CREATE;

                authorize_and_run(request, parentObj, access_value, resource.create, callback);
        }
        else {
            callback(code);
        }
    });
}

function lookup_retrieve(request, callback) {
    check_request_query_rt(request, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        if(!Object.prototype.hasOwnProperty.call(resultObj, 'acpi')) {
            resultObj.acpi = [];
        }

        // discovery (fu=1) checks DISCOVERY (32), an ordinary retrieve RETRIEVE (2).
        var access_value = (request.query.fu == 1) ? security.ACOP.DISCOVERY : security.ACOP.RETRIEVE;
        // discovery returns addresses only; disr guards cin retrieval
        var run = (request.query.fu == 1) ? resource.retrieve : disable_retrieval.guard(resource.retrieve);
        resolve_cr(resultObj);
        authorize_and_run(request, resultObj, access_value, run, callback);
    });
}

/** Whether the body changes anything besides acpi. An UPDATE that only changes acpi skips the access check: which ACP applies to the resource is governed by the ACP's selfPrivileges (pvs). */
function updates_beyond_acpi(bodyObj) {
    for (var rootnm in bodyObj) {
        if (!Object.prototype.hasOwnProperty.call(bodyObj, rootnm)) { continue; }
        for (var attr in bodyObj[rootnm]) {
            if (Object.prototype.hasOwnProperty.call(bodyObj[rootnm], attr) && attr !== 'acpi') {
                return true;
            }
        }
    }
    return false;
}

function lookup_update(request, callback) {
    check_request_query_rt(request, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        if (!updates_beyond_acpi(request.pc)) {
            // Only acpi changes: proceed without the access check. The callback is passed through unchanged.
            resource.update(request, callback);
            return;
        }

        resolve_cr(resultObj);
        authorize_and_run(request, resultObj, security.ACOP.UPDATE, resource.update, callback);
    });
}

function lookup_delete(request, callback) {
    check_request_query_rt(request, (code) => {
        if (code !== '200') { callback(code); return; }

        var resultObj = request.targetObject[Object.keys(request.targetObject)[0]];

        resolve_cr(resultObj);
        authorize_and_run(request, resultObj, security.ACOP.DELETE, disable_retrieval.guard(resource.delete), callback);
    });
}

// Request body collector; see mobius/body.js.
var body = require('../body');
var log_safe = require('../log_safe');
var onem2mParser = body.collect;


/**
 * This CSE handles JSON only; a request body in xml/cbor is rejected here, before any DB connection is leased.
 *
 * Accept is not checked: responses are always JSON (apply_headers in mobius/http/reply.js), and a browser's default Accept includes application/xml.
 *
 * Only the MIME type before the semicolon is compared, so parameters such as ;ty=2;note=xmlish cannot cause a false match. The detail of 415-1 is logged with console.error, so the log shows how much xml/cbor arrives.
 */
var JSON_ONLY_DENY = /^(application|text)\/(.*\+)?(xml|cbor)$/;

/**
 * The steps the four routes pass through. Each step is one gate, and the arrays below set the order; the runner is step_runner.js.
 * A gate's callback code is passed to next as is: only the string '200' moves on to the next step, anything else (undefined too)
 * ends the request with that code. test/route-steps.test.js locks the order and the stopping points per method.
 */
var step_runner = require('./step_runner');

// Count only requests that passed header validation.
function headers_step(request, response, settle, next) {
    check_xm2m_headers(request, (code) => {
        if (code !== '200') { next(code); return; }
        count_hit(request.headers['binding'] || 'H');
        next();
    });
}

// Create and update need a body. Checked before the supported types.
function body_present_step(request, response, settle, next) {
    next(request.body !== "" ? '200' : '400-40');
}

function resource_supported_step(request, response, settle, next) {
    check_resource_supported(request, (code) => { next(code); });
}

/**
 * Target lookup. A remote CSE target (301-1) is forwarded, a fanOutPoint (/fopt) is answered by the fan-out, anything else moves on.
 * /fopt skips the later steps; run_fanout checks the body after the access check.
 *   access      (request) → access bits for the fan-out, read at request time
 *   parse_body  whether the body must be read; true for POST and PUT only
 */
function target_step(access, parse_body) {
    return function target(request, response, settle, next) {
        get_target_url(request, (code) => {
            if (code === '301-1') { forward_to_csr(request, response, settle); return; }
            if (code !== '200') { next(code); return; }
            // to: the target the core reads (primitive name). For a fan-out it is the group
            request.to = request.targetObject[Object.keys(request.targetObject)[0]].ri;
            if (request.option === '/fopt') { run_fanout(request, response, settle, access(request), parse_body); return; }
            next();
        });
    };
}

function body_format_step(request, response, settle, next) {
    parse_body_format(request, (code) => { next(code); });
}

function allowed_app_ids_step(request, response, settle, next) {
    check_allowed_app_ids(request, (code) => { next(code); });
}

function post_content_type_step(request, response, settle, next) {
    check_post_content_type(request, (code) => { next(code); });
}

function type_update_step(request, response, settle, next) {
    check_type_update_resource(request, (code) => { next(code); });
}

function type_delete_step(request, response, settle, next) {
    check_type_delete_resource(request, (code) => { next(code); });
}

// Last step: the operation answers. method is the literal name the route knows, not request.method (route_gate throws on a method outside its table, and Express runs HEAD on the GET route).
function operation_step(method, lookup) {
    return function operation(request, response, settle) {
        run_operation(request, response, settle, method, lookup);
    };
}

var POST_STEPS = [
    headers_step,
    body_present_step,
    resource_supported_step,
    target_step(() => security.ACOP.CREATE, true),
    body_format_step,
    allowed_app_ids_step,
    post_content_type_step,
    operation_step('POST', lookup_create)
];

var GET_STEPS = [
    headers_step,
    target_step((request) => (request.query.fu == 1) ? security.ACOP.DISCOVERY : security.ACOP.RETRIEVE, false),
    operation_step('GET', lookup_retrieve)
];

var PUT_STEPS = [
    headers_step,
    body_present_step,
    resource_supported_step,
    target_step(() => security.ACOP.UPDATE, true),
    body_format_step,
    type_update_step,
    operation_step('PUT', lookup_update)
];

var DELETE_STEPS = [
    headers_step,
    target_step(() => security.ACOP.DELETE, false),
    type_delete_step,
    operation_step('DELETE', lookup_delete)
];

/**
 * Copy of the query without the names found on Object.prototype (toString, hasOwnProperty, …), at any depth. No query this CSE knows
 * has such a name.
 *
 * The parser of Express turns rcn[toString]=1 into { rcn: { toString: '1' } }. Comparing that value (rcn == 0) or turning it into a string
 * throws (Cannot convert object to primitive value), and inside a DB callback that ends the worker; this applies to rcn, fu, rt, drt, ty and la.
 * With the name removed it is { rcn: {} }, an ordinary wrong value that each gate refuses or ignores. Lists (ty=2&ty=3, ty[]=2) are kept.
 * The parser limits the depth (5 levels).
 */
function plain_query(v) {
    if (v === null || typeof v !== 'object') { return v; }
    if (Array.isArray(v)) { return v.map(plain_query); }
    var out = {};
    Object.keys(v).forEach(function (k) {
        if (!(k in Object.prototype)) { out[k] = plain_query(v[k]); }
    });
    return out;
}

/**
 * Copies the Express request into the plain object that the steps, the settler and the core receive.
 * Sockets, streams and Express helpers are not carried over; the only thing the core needed from them is the socket address (acip).
 *
 *   method · url · body   as they are. body is the string body.collect gathered
 *   headers · query       copies, changed by the pipeline (X-M2M-RVI filled with 1, the rcn default). The access log (morgan)
 *                         reads the Express request (originalUrl, user-agent …), so the changes do not affect it. The names
 *                         in the query are filtered on the way (plain_query)
 *   remote_address        socket address, used by the acip check in security.js. It is never taken from a request header
 *
 * The primitive names the core reads are set where their values are decided: fr, rqi, rtu and nm after the header check
 * (check_xm2m_headers in request_check.js) fills the defaults, to after the target lookup (target_step), pc by the body
 * parsing (parse_body_format in request_body.js). Only the binding reads method, url and headers (remote CSE forwarding,
 * response, log). There is no op: the route picks the operation by calling one of resource.create, retrieve, update
 * or delete, and the core never branches on the method.
 *
 * Other fields such as ty, pc, rootnm, targetObject, db_connection and deliver are added by the pipeline.
 * test/route-steps.test.js locks the fields the binding copies.
 */
function plain_request(req) {
    return {
        method: req.method,
        url: req.url,
        headers: Object.assign({}, req.headers),
        query: plain_query(req.query),
        body: req.body,
        remote_address: req.socket.remoteAddress
    };
}

/**
 * Sets up the json gate and the four routes on app. app.js calls it once at boot.
 * A route copies the Express request (req) with plain_request and passes only that further down.
 */
exports.install = function (app) {
    app.use((req, res, next) => {
        var ct = req.headers['content-type'];
        if (typeof ct !== 'string' || ct === '') { return next(); }

        // Only the MIME type before the semicolon is compared; the regex is anchored so parameters cannot match.
        var mime = ct.split(';')[0].trim().toLowerCase();
        if (!JSON_ONLY_DENY.test(mime)) { return next(); }

        console.error('[json_only] ' + req.method + ' ' + req.url +
                      '  Content-Type: ' + mime +
                      '  origin=' + log_safe.origin(req.headers['x-m2m-origin']));

        // The response goes through the same outlet as every other error: reason entries carry the rsc.js catalogue object, and respond() sets RI/RVI/Locale, Content-Type, RSC and the body. detail is not passed because the line above already logs more. 4015 UNSUPPORTED_MEDIA_TYPE (HTTP 415), TS-0004 7.3.2.1.
        var r = reason.get('415-1');
        reply.respond(req, res, { code: r.code, dbg: r.msg }, function () {});
    });

    // var heapdump = require('heapdump');
    // app.use('/heapdump',function(req,res,next){
    //     var filename = Date.now() + '.heapsnapshot';
    //     heapdump.writeSnapshot(filename);
    //     res.send('Heapdump has been generated in '+filename);
    // });

    // var graphqlHTTP = require('express-graphql');
    // var { buildSchema } = require('graphql');
    //
    // var schema = buildSchema(`
    //     type Query {
    //         hello: String
    //     }
    // `);
    //
    // var root = { hello: () => 'Hello world!' };
    //
    // app.use('/' + usecsebase + '/discovery', graphqlHTTP({
    //     schema: schema,
    //     rootValue: root,
    //     graphiql: true,
    // }));

    // remoteCSE, ae, cnt
    app.post('*', onem2mParser, (req, response) => {
        var request = plain_request(req);
        with_connection(request, response, (settle) => { step_runner.run(POST_STEPS, request, response, settle); });
    });

    // /hit, /total_ae and /total_cbs are not served by the core. The admin console provides them as /api/stats/hit, /api/stats/total-ae and /api/stats/total-cbs behind its session; the three URLs fall through to ordinary resource retrieval (404).
    app.get('*', onem2mParser, (req, response) => {
        var request = plain_request(req);
        with_connection(request, response, (settle) => { step_runner.run(GET_STEPS, request, response, settle); });
    });

    app.put('*', onem2mParser, (req, response) => {
        var request = plain_request(req);
        with_connection(request, response, (settle) => { step_runner.run(PUT_STEPS, request, response, settle); });
    });

    app.delete('*', onem2mParser, (req, response) => {
        var request = plain_request(req);
        with_connection(request, response, (settle) => { step_runner.run(DELETE_STEPS, request, response, settle); });
    });
};
