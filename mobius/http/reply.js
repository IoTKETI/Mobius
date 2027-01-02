'use strict';
/**
 * Writes HTTP responses: the only place where headers, status and body are put on the Express response (binding).
 *
 * The core (resource, type builders, security, the body shape in responder) receives no response object: it only raises the operation result (out)
 * and a reason code, and turning that into HTTP is done by this file and the settler (mobius/http/settle.js).
 * test/core-binding-boundary.test.js
 */

/** Sets the response headers. The response is always application/json regardless of Accept; Content-Type and X-M2M-RSC are always set, and X-M2M-RI, X-M2M-RVI and Locale are echoed from the request when present. */
function apply_headers(request, response, rsc) {
    var h = request.headers || {};

    if (Object.prototype.hasOwnProperty.call(h, 'x-m2m-ri'))  { response.header('X-M2M-RI',  h['x-m2m-ri']); }
    // rvi is the release version this response follows (TS-0001 8.1.3): the version of this CSE, not the one of the request. The guard is for callers that did not set it (tests): a throw while building a response would also lose the connection release.
    if (global.uservi) { response.header('X-M2M-RVI', global.uservi); }
    if (Object.prototype.hasOwnProperty.call(h, 'locale'))    { response.header('Locale',    h['locale']); }

    response.header('Content-Type', 'application/json');
    response.header('X-M2M-RSC', rsc);
}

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

    // rt=2: the acknowledgement has already gone out. The result goes as a Notify, not as a response (mobius/nonblocking.js).
    // Extra headers are passed too: discovery's X-M2M-CTS and CTO become cnst and cnot of m2m:rsp.
    // Release (done) is called as for a blocking request.
    if (typeof request.deliver === 'function') {
        request.deliver(rsc, body, headers);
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

/**
 * Acknowledgement of rt=2 (1002, HTTP 202, no body; TS-0004 7.3.2.2).
 *
 * It goes out before settlement, so it cannot go through the settler (settle.done): the settler sends once and releases the connection
 * at that point. The operation result goes through the settler to request.deliver in send (mobius/nonblocking.js).
 * It lives here so routes do not write a success spec directly (test/core-invariants, test/responder-exit).
 * The only caller is deps.ack, which accept_nonblocking in mobius/http/routes.js passes to nonblocking.accept.
 */
exports.ack = function (request, response) {
    exports.respond(request, response, { status: 202, rsc: '1002', body: null }, function () {});
};
