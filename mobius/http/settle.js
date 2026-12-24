/** Settles one request: sends the response and releases the DB connection, exactly once. A second settlement attempt is logged with its call site and ignored. */

// The body shape comes from the core (responder.body_of), sending from the HTTP writer (reply.respond)
var responder = require('../responder');
var reply = require('./reply');
var RSC = require('../rsc').RSC;


/**
 * Moves the response parameters carried in the operation result (out) to HTTP headers (TS-0009); the core does not know headers.
 *
 *   location       address of the created resource (present only with rt=3)        → Content-Location
 *   cnst · cnot    contentStatus · contentOffset of a truncated discovery result  → X-M2M-CTS · X-M2M-CTO
 *   partial_scope  'ty!=4' when a lbl search without ty left out cin (a header of this CSE) → X-M2M-Partial-Scope
 *
 * null when there is none (no extra headers). With rt=2 these headers become cnst · cnot of the notification (m2m:rsp) (reply.send →
 * request.deliver). test/settle-done.test.js · test/core-binding-boundary.test.js
 */
function out_headers(out) {
    var h = null;
    function put(name, v) {
        if (v === undefined || v === null) { return; }
        h = h || {};
        h[name] = v;
    }
    put('Content-Location', out.location);
    put('X-M2M-CTS', out.cnst);
    put('X-M2M-CTO', out.cnot);
    put('X-M2M-Partial-Scope', out.partial_scope);
    return h;
}
exports.out_headers = out_headers;

/**
 * @param request
 * @param response
 * @param connection  connection from db.getConnection, or null when none was acquired (nothing to
 *                   release, so only the response is sent)
 * @param on_error    function that sends an error response for a reason code
 *                   (response_error_result in mobius/http/routes.js). That function ties the reason catalogue
 *                   to reply.respond, so it is not built here.
 */
exports.make = function (request, response, connection, on_error, release) {
    var settled = false;

    // The release function is injected so this module does not depend on the DB facade. The default duck-types the handle.
    release = release || function (c) {
        if (c && typeof c.release === 'function') { c.release(); }
    };

    function claim(what) {
        if (settled) {
            // Keep a few stack frames so the second call site can be found.
            var where = (new Error().stack || '').split('\n').slice(2, 5).join('\n');
            console.error('[settle] 이미 정산된 요청을 또 정산하려 했다 (' + what + ')\n' + where);
            return false;
        }
        settled = true;
        return true;
    }

    // Released once: releasing again after release_now would return a connection another request may have leased meanwhile.
    var released = false;
    function finish() {
        if (connection && !released) {
            released = true;
            release(connection);
        }
    }

    var api = {
        /**
         * Settles with an operation result; the single entry point for routes.
         *
         *   done(code)        failure: error response for the reason code (same as error)
         *   done(null, out)   success. out = { rsc, shape, rootnm, body }
         *                     rsc is an rsc.js catalogue name ('CREATED'), shape one of the four shape.js shapes; the body comes as an argument.
         *
         * A malformed out (unknown rsc or shape, body assembly throwing) is answered with 500 instead of throwing, so the connection is still released.
         */
        done: function (code, out) {
            if (out) {
                if (!claim('done ' + out.rsc)) { return; }
                var c = Object.prototype.hasOwnProperty.call(RSC, out.rsc) ? RSC[out.rsc] : null;
                var body;
                try {
                    if (!c) { throw new TypeError('unknown rsc ' + JSON.stringify(out.rsc)); }
                    body = responder.body_of(out, request.query.rcn);
                }
                catch (e) {
                    console.error('[settle] done: ' + e.message);
                    on_error(request, response, '500-8', finish);
                    return;
                }
                reply.respond(request, response, { status: c.http, rsc: c.rsc, body: body, headers: out_headers(out) }, finish);
                return;
            }
            api.error(code);
        },

        /** Error response for a reason code; the most common settlement in app.js. */
        error: function (code) {
            if (!claim('error ' + code)) { return; }
            on_error(request, response, code, finish);
        },

        /** Sends a response that does not fit the shapes above (e.g. a forwarded remote CSE result). fn sends the response; the connection is released afterwards. */
        raw: function (what, fn) {
            if (!claim('raw ' + what)) { return; }
            fn();
            finish();
        },

        /**
         * Releases only the connection before the response, for a request that waits long after its DB work (fopt.check waits for the members). The response and settlement still go through done/error.
         *
         * request.db_connection is cleared too: the pool soon gives the connection to another request, and a null shows accidental use at once. Does not use this (it is passed as a function).
         */
        release_now: function () {
            if (!connection || released) { return; }
            finish();
            request.db_connection = null;
        },

        /** Whether the request has been settled; for tests and diagnostics. */
        isSettled: function () { return settled; }
    };
    return api;
};
