'use strict';
/**
 * rt=2 (nonBlockingRequestAsynch): acknowledges the request and notifies the result once it has been handled.
 *
 *   acknowledgement  a CSE without <request> (17) answers an acceptable request without a reference (TS-0004 V3.11.2 7.3.2.2):
 *                    1002 ACCEPTED_NONBLOCKING_ASYNC, HTTP 202, no body
 *   result           when the operation ends an m2m:rsp (responsePrimitive) is notified (7.5.1.2.5). From is this CSE. One per rtu entry; none when rtu is empty
 *   rtu              over HTTP the X-M2M-RTU header, a list of notification URIs joined with '&' (TS-0009 V3.5.0 6.4.11)
 *
 * An rt=2 without rtu is not supported: accept_nonblocking in app.js ends it with 501-7 instead of an acknowledgement, and nothing here sends to the Originator.
 *
 * Acceptable requests are those that reached run_operation in app.js (headers, body format, target and the (fu, rcn) gate are fine) and those that passed the group, access and body checks of run_fanout. A request stopped earlier gets its error at once, as when blocking. A request for a remote CSE is forwarded as is (forward_to_csr); acknowledging and notifying are up to that CSE.
 *
 * ID entries of rtu (an AE-ID, for example) are resolved to the poa of that resource (nu_resolve, as for a subscription nu). This happens before the acknowledgement, while the connection of the request is still held.
 *
 * The operation writes to a stand-in response (sink), because setting a header on the real one after the acknowledgement would throw. X-M2M-CTS and X-M2M-CTO of a discovery are moved to cnst and cnot of m2m:rsp. The response outlet (responder.send) hands the result body to request.deliver; settlement and connection release follow the same path as when blocking.
 *
 * Delivery is fire-and-forget like a subscription notification (sgn_man.post): no retry and no record of failures. The log line is "[noti]" with sub=rt2:<original rqi>.
 */

var short_ri = require('./short_ri');

/**
 * @param rtu  value of the X-M2M-RTU header
 * @returns {string[]|null}  null means there is no rtu (app.js answers 501-7), [] means nothing is sent
 */
exports.targets = function (rtu) {
    if (rtu === undefined || rtu === null) { return null; }
    return String(rtu).split('&').map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
};

/**
 * The result as m2m:rsp. to (the Originator) is left out: it is optional, and it could carry the superuser value to the notification target.
 *
 * @param rsc      four-digit response status code (string)
 * @param body     response body, or null
 * @param headers  headers set on the stand-in response; only X-M2M-CTS and X-M2M-CTO are read
 */
exports.primitive = function (request, rsc, body, headers) {
    var rsp = { rsc: parseInt(rsc, 10), rqi: request.headers['x-m2m-ri'] };
    if (body !== null && body !== undefined) { rsp.pc = body; }
    rsp.fr = global.usecseid;
    if (global.uservi) { rsp.rvi = global.uservi; }
    if (headers && headers['X-M2M-CTS'] !== undefined) { rsp.cnst = parseInt(headers['X-M2M-CTS'], 10); }
    if (headers && headers['X-M2M-CTO'] !== undefined) { rsp.cnot = parseInt(headers['X-M2M-CTO'], 10); }
    return { 'm2m:rsp': rsp };
};

/**
 * @param request   the rt=2 request (past the target lookup and the gate, with X-M2M-RTU)
 * @param response  the real response; only the acknowledgement goes there
 * @param run       run(sink) runs the operation against the stand-in response; the outlet hands the result to request.deliver
 * @param deps      { resolve, respond, post }: nu_resolve.resolve, responder.respond, sgn_man.post (replaced in tests)
 */
exports.accept = function (request, response, run, deps) {
    var rqi = request.headers['x-m2m-ri'];
    var tag = 'rt2:' + rqi;
    // Without rtu there is nowhere to send to. app.js refuses such a request earlier; if one got here it would only be acknowledged.
    var list = exports.targets(request.headers['x-m2m-rtu']) || [];

    if (list.length === 0) { go([]); return; }
    deps.resolve(request.db_connection, list, tag, go);

    function go(urls) {
        deps.respond(request, response, { status: 202, rsc: '1002', body: null }, function () {});

        var captured = {};
        var sink = {
            header: function (k, v) { captured[k] = v; return sink; },
            setHeader: function (k, v) { captured[k] = v; return sink; },
            status: function () { return sink; },
            end: function () { return sink; }
        };
        request.deliver = function (rsc, body) {
            var s = JSON.stringify(exports.primitive(request, rsc, body, captured));
            urls.forEach(function (u) {
                deps.post(u, short_ri.generate('rsp-'), s, tag);
            });
        };
        run(sink);
    }
};
