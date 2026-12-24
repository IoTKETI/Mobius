// Forwarding to a remote CSE.
//
// When the first segment of the target address is the rn of a csr, forward_to_csr sends the request as is to the poa of that CSE and
// returns its response. relay_headers picks the outgoing headers and outbound_headers pins Accept to json.

// Lets a callback that sends the response and releases the connection run only once.
var once = require('../once');

// Outbound request timeouts.
var outbound = require('../outbound');

var util = require('util');

var body = require('../body');
var db_sql = require('../sql_action');
var http = require('http');
var poa_util = require('../poa');
var url = require('url');

exports.forward_to_csr = forward_to_csr;

/**
 * The target is not under this CSE (get_target_url gives 301-1): pass the request on to the remoteCSE.
 *
 * check_csr sends the request to the poa of the csr, puts the answer in response.body / response.statusCode and returns '301-2'.
 * That answer is sent as it is through settle.raw: its body comes from upstream and is not in the responder's shape, which makes
 * this the only sanctioned bypass of the settlement.
 */
function forward_to_csr(request, response, settle) {
    check_csr(request, response, (code) => {
        if (code === '301-2') {
            settle.raw('csr forward', function () {
                response.status(response.statusCode).end(response.body);
            });
        }
        else {
            settle.error(code);
        }
    });
}

/** Headers for requests sent upstream (remote CSE). check_csr -> forward_http would otherwise pass the client's headers, including its Accept, to the upstream; this CSE only handles JSON, so Accept is forced to application/json (mobius/outbound_headers.js). */
var outbound_headers = require('../outbound_headers');

/**
 * Copies the upstream response headers into our response.
 *
 * Content-Type is treated specially: this path (csr forward) uses settle.raw and bypasses apply_headers (mobius/http/reply.js), so a non-JSON upstream body would go out as our response. A non-JSON Content-Type is therefore not relayed; the request fails and the upstream's behaviour is logged. Outbound requests send Accept: application/json, so a compliant upstream never triggers this.
 *
 * @returns true when relayed; false when the caller must fail the request.
 */
var RELAY_JSON_OK = /^(application|text)\/(.*\+)?json\b/;

function relay_headers(response, res, label) {
    var ct = res.headers['content-type'];

    if (ct) {
        var mime = String(ct).split(';')[0].trim().toLowerCase();
        if (!RELAY_JSON_OK.test(mime)) {
            console.error('[' + label + '] 상류가 json 이 아닌 것을 보냈다: ' + mime +
                          ' — 흘려보내지 않는다');
            return false;
        }
        response.header('Content-Type', ct);
    }
    // No Content-Type means no body; proceed. Only a present but non-JSON type fails.

    // Incoming names are lower-case (Node), outgoing names keep their canonical spelling; the table keeps the names stable for logs and golden files.
    var RELAY = {
        'x-m2m-ri':         'X-M2M-RI',
        'x-m2m-rvi':        'X-M2M-RVI',
        'x-m2m-rsc':        'X-M2M-RSC',
        'content-location': 'Content-Location'
    };
    Object.keys(RELAY).forEach(function (k) {
        if (res.headers[k]) { response.header(RELAY[k], res.headers[k]); }
    });
    return true;
}

function check_csr(request, response, callback) {
    // This callback sends the response and releases the connection; it must run once.
    callback = once(callback, 'check_csr');

    var ri = util.format('/%s/%s', usecsebase, url.parse(request.absolute_url).pathname.split('/')[1]);
    console.log('[check_csr] : ' + ri);
    db_sql.select_csr(request.db_connection, ri, (err, result_csr) => {
        if (!err) {
            if (result_csr.length == 1) {
                var point = {};
                point.forwardcbname = result_csr[0].cb.replace('/', '');

                // poa is stored in the DB and may be broken; a throw here would kill the worker.
                var poa_arr = poa_util.parse(result_csr[0].poa, '[check_csr] ' + ri);
                if (poa_arr === null) {
                    result_csr = null;
                    callback('500-1');
                    return;
                }

                // poa is a list of candidate points of access; the first usable http one is chosen. Iterating all of them called the callback once per entry.
                var chosen = null;
                var saw_mqtt = false;
                for (var i = 0; i < poa_arr.length; i++) {
                    var poa = url.parse(poa_arr[i]);
                    if (poa.protocol == 'http:') {
                        chosen = poa;
                        break;
                    }
                    else if (poa.protocol == 'mqtt:') {
                        saw_mqtt = true;
                    }
                }

                if (chosen === null) {
                    // An empty poa is not rare (the default is []); without this branch the loop ran zero times and the callback was never called.
                    var why;
                    if (poa_arr.length === 0) {
                        console.log('[check_csr] poa 가 비어 있어 포워딩할 곳이 없다: ' + ri);
                        why = '404-9';    // TARGET_NOT_REACHABLE
                    }
                    else if (saw_mqtt) {
                        console.log('forwarding with mqtt is not supported');
                        why = '501-3';    // NOT_IMPLEMENTED
                    }
                    else {
                        console.log('protocol in poa of csr is not supported');
                        why = '501-4';    // NOT_IMPLEMENTED
                    }
                    result_csr = null;
                    callback(why);
                    return;
                }

                point.forwardcbhost = chosen.hostname;
                point.forwardcbport = chosen.port;
                result_csr = null;

                console.log('csebase forwarding to ' + point.forwardcbname);

                // Accept is forced to json; see outbound_headers.
                forward_http(point.forwardcbhost, point.forwardcbport, request.url, request.method, outbound_headers(request.headers), request.body, (code, _res) => {
                    if (code === '200') {
                        // _res is an http.IncomingMessage with circular references (socket -> _httpMessage -> agent), so it cannot be serialised; only the headers, body and status code are copied.
                        var res = {
                            headers: _res.headers || {},
                            body: _res.body,
                            statusCode: _res.statusCode
                        };
                        _res = null;

                        // A non-JSON upstream body is not relayed. This path answers through settle.raw and bypasses apply_headers (mobius/http/reply.js).
                        if (!relay_headers(response, res, 'csr forward')) {
                            callback('500-7');
                            return;
                        }

                        response.body = res.body;
                        response.statusCode = res.statusCode;

                        callback('301-2');
                    }
                    else {
                        callback(code);
                    }
                });
            }
            else {
                result_csr = null;
                callback('404-3');
            }
        }
        else {
            // On error the facade calls callback(true, err), so the error object is the second argument.
            console.log('[check_csr] query error: ' + result_csr.message);
            callback('404-3');
        }
    });
}

function forward_http(forwardcbhost, forwardcbport, f_url, f_method, f_headers, f_body, callback) {
    var options = {
        hostname: forwardcbhost,
        port: forwardcbport,
        path: f_url,
        method: f_method,
        headers: f_headers
    };

    var req = http.request(options, (res) => {
        body.read(res, (err, fullBody) => {
            if (err) {
                console.error('[forward_http] 원격 응답을 받지 못했다: ' + err.message);
                callback('404-10');   // upstream did not answer: TARGET_NOT_REACHABLE
                return;
            }
            res.body = fullBody;

            // Only what diagnosis needs is logged: status, body length and URL. The headers are not dumped because X-M2M-Origin may be the superuser value.
            console.log('[forward_http] ' + res.statusCode + '  ' + fullBody.length + '자  ' + f_url);

            callback('200', res);
        });
    });

    // Cut the request when no response arrives; destroying it triggers the error handler below.
    outbound.arm(req, 'csr forward');
    req.on('error', (e) => {
        console.log('[forward_http] problem with request: ' + e.message);

        callback('404-3');
    });

    // Only method, URL and body length are logged; the outgoing headers carry X-M2M-Origin, which may be the superuser value.
    console.log('[forward_http] -----> ' + f_method + ' ' + f_url +
                '  ' + (f_body ? f_body.length : 0) + '자');

    // write data to request body
    if ((f_method.toLowerCase() == 'get') || (f_method.toLowerCase() == 'delete')) {
        req.write('');
    }
    else {
        req.write(f_body);
    }
    req.end();
}
