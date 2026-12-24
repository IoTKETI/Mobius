'use strict';
/**
 * oneM2M HTTP client towards Mobius (the CSE).
 *
 * All console writes pass through this file. The DB is not modified directly because:
 *
 *   - subscription notifications: a delete notifies the subscriptions on the parent (sgn.check 4) and those on the deleted resource and its descendants (sgn.check_deleted); deleting a subscription sends it sud (128).
 *   - subtrees: after the root row is deleted, descendant deletion continues as a background job (delete_descendants_background in resource.js).
 *   - parent counters: deleting a CIN raises the parent CNT's st, and on a server without the counter triggers (026) the application also lowers cni/cbs. CINs outside the limits are deleted before a visible CIN (cin_window.purge).
 *   - input checks and history: the et format and ACP pv/pvs are checked, and ACP and acpi changes are recorded in acp_audit (record_acp_change in resource.js).
 *
 * All of that lives in the application layer and is used as is.
 */

var http = require('http');

var DEFAULT_TIMEOUT_MS = 30000;

/**
 * Response body limit, kept at the same number as the default that read() in the core's mobius/body.js uses without the global, so switching to read() later does not change behaviour (the console does not set global.max_body_bytes).
 *
 * The limit itself bounds buf against a peer that never stops sending.
 */
var MAX_BODY_BYTES = 10 * 1024 * 1024;

// A path that can go into the request line as is: printable ASCII (0x21-0x7e) only, without '#'.
function wire_ok(path) {
    return typeof path === 'string' && /^\/[\x21-\x7e]*$/.test(path) && path.indexOf('#') < 0;
}

// Whether lookup.sri has a unique index; detect_sri_unique decides it once at startup. Unknown (not asked yet, or the query failed) counts as no.
// '/<sri>' on 7579 reaches the first row with that sri, so on a DB where sri can repeat (MySQL without migration 019)
// updating or deleting through that address could change a different resource.
var sri_unique = false;

exports.set_sri_unique = function (v) { sri_unique = (v === true); };

// Called at startup (server.js, test helper). callback(err, decided value); on failure the value is still set to false and only the error is passed up.
exports.detect_sri_unique = function (db, conn, callback) {
    db.uniqueColumn(conn, 'lookup', 'sri', function (err, yes) {
        sri_unique = (!err && yes === true);
        callback(err ? (yes || err) : null, sri_unique);
    });
};

// Words that 7579 does not read as a resource in the sri position of '/<sri>': '-', '~' and '_' are address notation, la, latest, ol and oldest
// are virtual resources as the last segment, and fopt is the fan-out segment (get_target_url in mobius/http/target_url.js).
var NOT_SRI = ['-', '~', '_', 'la', 'latest', 'ol', 'oldest', 'fopt'];

/**
 * Address of a target to send to 7579: the structured path (ri) when it can be used as is, otherwise the unstructured address built from the row's sri ('/<sri>'),
 * and null when neither works. A structured path cannot be used when it has characters outside ASCII (such as Hangul) or '?', '#' or '%':
 * characters outside ASCII make http.request throw, '?' and '#' are cut off as query and fragment and reach another resource, and 7579 does not decode '%', so it is a 404.
 * The sri is used only when lookup.sri is unique (sri_unique), and only when it is printable ASCII without slash, '?', '#' or '%', not in NOT_SRI and not
 * the CSEBase name (get_target_url on 7579 reads the first segment of '/<id>' as an sri).
 */
function address(ri, sri) {
    function plain(s) { return typeof s === 'string' && /^[\x21-\x7e]+$/.test(s) && !/[?#%]/.test(s); }
    if (plain(ri) && ri.charAt(0) === '/') { return ri; }
    if (sri_unique && plain(sri) && sri.indexOf('/') < 0 && NOT_SRI.indexOf(sri) < 0 && sri !== (global.usecsebase || 'Mobius')) {
        return '/' + sri;
    }
    return null;
}

/**
 * @param opts.host / opts.port  Mobius address
 * @param opts.origin            X-M2M-Origin; must pass ACP.
 * @param opts.rvi               X-M2M-RVI (default '2a')
 * @param opts.timeoutMs
 */
function Client(opts) {
    this.host = opts.host || 'localhost';
    this.port = opts.port;
    this.origin = opts.origin;
    this.rvi = opts.rvi || '2a';
    this.timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    this.seq = 0;
}

Client.prototype._ri = function () {
    this.seq++;
    return 'adm-' + Date.now().toString(36) + '-' + this.seq;
};

/**
 * Sends one request. Never throws: a failure is one kind of result, and in a batch job one failure must not stop the rest.
 *
 * @param opts.origin   sends X-M2M-Origin with this value for this request only (default: the constructor's origin).
 *                      Used when a user path sends as the owning AE's aei; only routes_me_write.as_owner sets it.
 * @param opts.headers  overrides the default headers. The comprehensive test changes X-M2M-Origin per case, and
 *                      a missing-header case removes it with undefined rather than an empty string
 *                      (a key whose value is undefined is removed from the headers).
 * @returns callback({ ok, status, rsc, body, error, elapsedMs })
 *   rsc is the string Mobius returns ('2002', '4004' ...), not reinterpreted, so it can be matched against the server console log.
 *   elapsedMs runs from sending the request until the result is settled, timeouts included.
 */
Client.prototype.request = function (method, path, body, callback, opts) {
    var self = this;
    var payload = body ? JSON.stringify(body.content) : null;
    var extra = (opts && opts.headers) || {};

    var headers = {
        'X-M2M-RI': this._ri(),
        'X-M2M-Origin': (opts && opts.origin) || this.origin,
        'X-M2M-RVI': this.rvi,
        'Accept': 'application/json'
    };
    if (payload) {
        headers['Content-Type'] = 'application/json' + (body.ty ? ';ty=' + body.ty : '');
        headers['Content-Length'] = Buffer.byteLength(payload);
    }
    Object.keys(extra).forEach(function (k) {
        if (extra[k] === undefined) { delete headers[k]; }
        else { headers[k] = extra[k]; }
    });

    var t0 = process.hrtime.bigint();
    var settled = false;
    function settle(result) {
        if (settled) { return; }
        settled = true;
        result.elapsedMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
        callback(result);
    }

    // A path that cannot be sent ends before the request is built: characters outside printable ASCII make http.request throw synchronously,
    // and this function is called inside a DB callback, so that exception would end the management process. Converting the path to an sri is the caller's job (address).
    if (!wire_ok(path)) {
        return settle({ ok: false, status: 0, rsc: null, error: '보낼 수 없는 경로다(주소에 쓸 수 없는 글자)' });
    }
    var req;
    try {
        req = open();
    } catch (e) {
        return settle({ ok: false, status: 0, rsc: null, error: (e && e.message) || String(e) });
    }
    try {
        if (payload) { req.write(payload); }
        req.end();
    } catch (e2) {
        try { req.destroy(); } catch (e3) { /* may already be closed */ }
        settle({ ok: false, status: 0, rsc: null, error: (e2 && e2.message) || String(e2) });
    }

    // Builds the http.request and attaches response, timeout and error handling. A throw while building is caught above.
    function open() {
    var req = http.request({
        host: self.host, port: self.port, method: method,
        path: path, headers: headers
    }, function (res) {
        var buf = '';
        var size = 0;
        res.setEncoding('utf8');
        res.on('data', function (c) {
            if (settled) { return; }
            size += Buffer.byteLength(c);
            if (size > MAX_BODY_BYTES) {
                buf = '';
                // The result is settled first, then the stream is cut: res.destroy() emits 'aborted' synchronously, and cutting first would let cut() below win with 'truncated' and hide the limit overrun. The two need different actions (network problem vs our own limit).
                settle({
                    ok: false, status: res.statusCode,
                    rsc: res.headers['x-m2m-rsc'] || null,
                    error: '응답 본문이 상한을 넘었다 (' + MAX_BODY_BYTES + ' 바이트)'
                });
                // This is the answer to our own request and there is no response to relay, so the stream may be cut.
                try { res.destroy(); } catch (e) { /* may already be closed */ }
                return;
            }
            buf += c;
        });
        res.on('end', function () {
            var parsed = null;
            if (buf) { try { parsed = JSON.parse(buf); } catch (e) { parsed = buf; } }
            settle({
                ok: res.statusCode >= 200 && res.statusCode < 300,
                status: res.statusCode,
                rsc: res.headers['x-m2m-rsc'] || null,
                body: parsed
            });
        });

        // A body truncated mid-way never emits 'end', and that error arrives on res, not req; without this handler the callback would never be called. req.setTimeout does not help either: the socket is already destroyed and the timer never fires.
        //
        // This matters because of jobs.js: the job engine guards against a callback arriving twice but not against one never arriving. running would not decrease, pump() would not run again and the job would stay 'running' forever. One job runs at a time, so every later batch job would get 409.
        function cut(reason) {
            // Same nature as a timeout: not 'failed' but unknown. Whether the server finished the delete cannot be known here; the status line already received is returned with it.
            var rsc = res.headers['x-m2m-rsc'] || null;
            settle({
                ok: false,
                status: res.statusCode,
                rsc: rsc,
                error: '응답 본문이 중간에 끊겼다 (' + reason + '). 서버는 ' +
                       res.statusCode + (rsc ? '/' + rsc : '') +
                       ' 까지 답했으나 처리가 끝났는지는 알 수 없다'
            });
        }
        res.on('aborted', function () { cut('aborted'); });
        res.on('error', function (e) { cut(e.message || String(e)); });
    });

    req.setTimeout(self.timeoutMs, function () {
        // Cut, but keep the result. A timeout is 'unknown', not 'failed': whether the server finished the delete cannot be known here.
        req.destroy();
        settle({ ok: false, status: 0, rsc: null, error: 'timeout after ' + self.timeoutMs + 'ms' });
    });

    req.on('error', function (e) {
        settle({ ok: false, status: 0, rsc: null, error: e.message || String(e) });
    });
    return req;
    }
};

/** Deletes one resource. */
Client.prototype.remove = function (ri, callback, opts) {
    this.request('DELETE', ri, null, callback, opts);
};

/** Reads one resource; used for the preflight right before execution. */
Client.prototype.retrieve = function (ri, callback, opts) {
    this.request('GET', ri, null, callback, opts);
};

/**
 * Changes a few attributes. The root name differs per resource type, so the caller passes it (e.g. 'm2m:ae', 'm2m:cnt', 'm2m:acp').
 *
 * oneM2M UPDATE changes only the attributes sent; sending pv alone leaves pvs as it is.
 */
Client.prototype.update = function (ri, rootName, attrs, callback, opts) {
    var content = {};
    content[rootName] = attrs;
    this.request('PUT', ri, { content: content }, callback, opts);
};

/** Changes et. */
Client.prototype.setExpiry = function (ri, rootName, et, callback, opts) {
    this.update(ri, rootName, { et: et }, callback, opts);
};

/** Creates a child resource. ty goes out as ;ty= in the Content-Type, which is how Mobius picks the type (mobius/type_resolver.js). */
Client.prototype.create = function (parentPath, ty, rootName, attrs, callback, opts) {
    var content = {};
    content[rootName] = attrs;
    this.request('POST', parentPath, { content: content, ty: ty }, callback, opts);
};

exports.Client = Client;
exports.address = address;
exports.wire_ok = wire_ok;
