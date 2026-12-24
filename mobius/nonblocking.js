'use strict';
/**
 * rt=2 (nonBlockingRequestAsynch): acknowledges the request and notifies the result once it has been handled.
 *
 *   acknowledgement  a CSE without <request> (17) answers an acceptable request without a reference (TS-0004 V3.11.2 7.3.2.2):
 *                    1002 ACCEPTED_NONBLOCKING_ASYNC, HTTP 202, no body
 *   result           when the operation ends an m2m:rsp (responsePrimitive) is notified (7.5.1.2.5). From is this CSE. One per rtu entry; none when rtu is empty
 *   rtu              over HTTP the X-M2M-RTU header, a list of notification URIs joined with '&' (TS-0009 V3.5.0 6.4.11)
 *
 * An rt=2 without rtu is not supported: accept_nonblocking in mobius/http/routes.js ends it with 501-7 instead of an acknowledgement.
 * The standard sends the result to the Originator, but that address is a poa never verified at registration, and for an rt=2
 * AE registration the AE does not exist yet. So nothing in this file sends to the Originator.
 *
 * Acceptable requests are those that reached run_operation in mobius/http/routes.js (headers, body format, target and the (fu, rcn) gate
 * are fine) and those that passed the group, access and body checks of run_fanout. A request stopped earlier gets its error at once,
 * as when blocking. A request for a remote CSE is forwarded as is without passing through this CSE (forward_to_csr); acknowledging and
 * notifying are up to that CSE.
 *
 * ID entries of rtu (an AE-ID, for example) are resolved to the poa of that resource (nu_resolve, as for a subscription nu). This happens before the acknowledgement, while the connection of the request is still held.
 *
 * This file does not know the response object: the acknowledgement is sent by deps.ack, given by the binding (accept_nonblocking in mobius/http/routes.js).
 * The response outlet (send in mobius/http/reply.js) hands the operation result to request.deliver together with the extra headers
 * (X-M2M-CTS and X-M2M-CTO of a discovery), which become cnst and cnot of m2m:rsp. Settlement and connection release follow the same path as when blocking.
 *
 * Delivery is fire-and-forget like a subscription notification (sgn_man.post): no retry and no record of failures. The log line is "[noti]" with sub=rt2:<original rqi>.
 */

var short_ri = require('./short_ri');

/**
 * @param rtu  value of the X-M2M-RTU header
 * @returns {string[]|null}  null means there is no rtu (the binding answers 501-7), [] means nothing is sent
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
 * @param headers  extra headers handed over by the response outlet; only X-M2M-CTS and X-M2M-CTO are read
 */
exports.primitive = function (request, rsc, body, headers) {
    var rsp = { rsc: parseInt(rsc, 10), rqi: request.rqi };
    if (body !== null && body !== undefined) { rsp.pc = body; }
    rsp.fr = global.usecseid;
    if (global.uservi) { rsp.rvi = global.uservi; }
    if (headers && headers['X-M2M-CTS'] !== undefined) { rsp.cnst = parseInt(headers['X-M2M-CTS'], 10); }
    if (headers && headers['X-M2M-CTO'] !== undefined) { rsp.cnot = parseInt(headers['X-M2M-CTO'], 10); }
    return { 'm2m:rsp': rsp };
};

/**
 * @param request   the rt=2 request (past the target lookup and the gate, with X-M2M-RTU; without it the binding ended it with 501-7)
 * @param run       run() runs the operation; the outlet hands the result to request.deliver
 * @param deps      { resolve, ack, post }: nu_resolve.resolve, the function that sends the acknowledgement (1002/202), sgn_man.post
 *                  (replaced in tests)
 */
exports.accept = function (request, run, deps) {
    var rqi = request.rqi;
    var tag = 'rt2:' + rqi;
    // Without rtu there is nowhere to send to; nothing goes to the Originator (see the header). The binding refuses such a request
    // earlier, so it does not get here; if one did, it would only be acknowledged and sent nowhere.
    var list = exports.targets(request.rtu) || [];

    if (list.length === 0) { go([]); return; }
    deps.resolve(request.db_connection, list, tag, go);

    function go(urls) {
        deps.ack();

        request.deliver = function (rsc, body, headers) {
            var s = JSON.stringify(exports.primitive(request, rsc, body, headers));
            urls.forEach(function (u) {
                deps.post(u, short_ri.generate('rsp-'), s, tag);
            });
        };
        run();
    }
};
