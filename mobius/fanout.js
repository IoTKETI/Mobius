'use strict';
/**
 * fanOutPoint member requests with bounded parallelism.
 *
 * fopt.check resolves the member list; this module knows nothing about the DB or globals (it uses body, outbound_headers, outbound and once), so tests run it against real HTTP member servers. At most MAX_INFLIGHT requests are outstanding at once; results are collected in member order so the aggregated body (agr) keeps the mid order. A member that times out, returns non-JSON or fails to connect is dropped from the result; remote CSE members without a known route are skipped without a request.
 */
var url = require('url');
var http = require('http');

var body = require('./body');
var outbound_headers = require('./outbound_headers');
var outbound = require('./outbound');
var once = require('./once');

// Upper bound on concurrent member requests. Members are usually this CSE itself, so N concurrent requests occupy N workers and N DB connections. Not a conf key.
var MAX_INFLIGHT = 8;

/**
 * Resolves an ri list into targets.
 *
 *   resource of this CSE   -> { ri, hostname: 'localhost', port: self.port }
 *   known remote CSE       -> hostname and port from the csr's poa (cse_poa)
 *   unknown remote CSE     -> { ri, hostname: null, port: null }; run() skips it without a request
 *
 * @param {string[]} ri_list   list after folding to internal form and resolving sri
 * @param {object}   cse_poa   { cseName: poa URL } filled by update_route
 * @param {object}   self      { cb: usecsebase, port: usecsebaseport }
 */
exports.route = function (ri_list, cse_poa, self) {
    return ri_list.map(function (ri) {
        var target_cb = ri.split('/')[1];
        if (target_cb == self.cb) {
            return { ri: ri, hostname: 'localhost', port: self.port };
        }
        if (cse_poa[target_cb]) {
            var u = url.parse(cse_poa[target_cb]);
            return { ri: ri, hostname: u.hostname, port: u.port };
        }
        return { ri: ri, hostname: null, port: null };
    });
};

function check_body(res, res_body, callback) {
    var retrieve_Obj = {};

    // The member's response body may not be JSON (proxy error page, truncated body). This runs inside res.on('end'), so a throw would be uncaught.
    //
    // An empty body means no content, not a failure: the default rcn of a delete is 0 (TS-0004 7.3.3.12), so a member answers 2002 without a body. It is aggregated without pc.
    var result;
    var empty = (String(res_body).trim() === '');
    try {
        result = empty ? undefined : JSON.parse(res_body);
    }
    catch (e) {
        console.error('[fopt check_body] 멤버 응답이 JSON 이 아니다 (' + res.req.path + '): ' + e.message);
        callback('0');
        return '0';
    }

    if(res.req.path.charAt(0) == '/') {
        retrieve_Obj.fr = res.req.path.replace('/', '');
    }
    else {
        retrieve_Obj.fr = res.req.path;
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-rsc')) {
        // The rsc of m2m:rsp is an integer (m2m:responseStatusCode)
        var rsc_num = parseInt(res.headers['x-m2m-rsc'], 10);
        retrieve_Obj.rsc = isNaN(rsc_num) ? res.headers['x-m2m-rsc'] : rsc_num;
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-ri')) {
        retrieve_Obj.rqi = res.headers['x-m2m-ri'];
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-rvi')) {
        retrieve_Obj.rvi = res.headers['x-m2m-rvi'];
    }

    if (!empty) {
        retrieve_Obj.pc = result;
    }
    callback('1', retrieve_Obj);
    return '1';
}

/**
 * Suffix appended to a member path: what follows '/fopt' in the original URL (relative path and query) without the rt of the query.
 *
 * Members are asked in blocking mode. rt is handled by this CSE, which owns the group: with rt=2 it collects the member responses and notifies them (TS-0004 7.4.14.2.5, run_fanout in app.js). The rest of the query is kept as is, not re-encoded.
 *
 * '/fopt' is matched as a segment (followed by '/', '?' or the end), the same rule as get_target_url in app.js, so a group whose name starts with fopt is not cut.
 */
var FOPT_SEGMENT = /\/fopt(?=[\/?]|$)/;
exports.member_suffix = function (request_url) {
    var s = String(request_url);
    var m = FOPT_SEGMENT.exec(s);
    var suffix = m ? s.slice(m.index + m[0].length) : '';
    var q = suffix.indexOf('?');
    if (q < 0) { return suffix; }
    var kept = suffix.slice(q + 1).split('&').filter(function (p) {
        return p !== '' && p.split('=')[0] !== 'rt';
    });
    return suffix.slice(0, q) + (kept.length ? '?' + kept.join('&') : '');
};

/**
 * The path of groups a request came through; it breaks cycles.
 *
 * The mid of a group may hold the fanOutPoint of another group (TS-0001 10.2.7.2), and creating or updating A with B/fopt and B with A/fopt is not refused. Without this a fan-out over them would never end.
 *
 * The group that fans out puts the path up to itself on the member requests, and a group that finds itself on the path stops with 409-7 (run_fanout in app.js). An entry is the CSE-ID plus the structured path of the group, so the same group has the same value in every worker and through a remote CSE, and no state is stored. Reaching one group along two branches is not refused, because the paths differ.
 *
 * This is not a oneM2M header; a remote CSE ignores it (TS-0009). A cycle through a remote CSE that does not carry the header on its own member requests is not detected.
 *
 * Entries are sent with encodeURIComponent: Node refuses non-ASCII header values, and a comma in a name would split the entry.
 */
var PATH_HEADER = 'x-mobius-fopt-path';

/** ACP list that decides access to a fan-out: the macp of the group, or its acpi when macp is absent or empty (TS-0004 7.4.14.2.1 to 4: "In the case the membersAccessControlPolicyIDs is not provided, the accessControlPolicyIDs of the parent <group> resource shall be used"). When both are empty the list is empty and the default policy decides. */
exports.members_acpi = function (grp) {
    if (Array.isArray(grp.macp) && grp.macp.length > 0) { return grp.macp; }
    return Array.isArray(grp.acpi) ? grp.acpi : [];
};

exports.format_path = function (ids) {
    return ids.map(encodeURIComponent).join(',');
};

// Empty entries and entries with broken % encoding are skipped.
exports.read_path = function (headers) {
    var v = headers[PATH_HEADER];
    if (Array.isArray(v)) { v = v.join(','); }
    if (typeof v !== 'string' || v === '') { return []; }
    var out = [];
    v.split(',').forEach(function (p) {
        p = p.trim();
        if (p === '') { return; }
        try { out.push(decodeURIComponent(p)); }
        catch (e) { /* broken entry */ }
    });
    return out;
};

// Sends the request to one member. The callback receives the result object ({fr, rsc, rqi, rvi, pc}) or null when the member is excluded.
function request_to_member(request, target, callback) {
    // The callback can be reached from both the response path (body.read) and the error path (req.on('error')); it must run once or the inflight count drifts.
    callback = once(callback, 'fanout request_to_member ' + target.ri);

    var options = {
        hostname: target.hostname,
        port: target.port,
        path: target.ri + exports.member_suffix(request.url),
        method: request.method,
        // The client's Accept is not forwarded; Accept is forced to application/json so a standards-compliant member does not answer with XML.
        headers: outbound_headers(request.headers)
    };
    // X-M2M-RTU names where the result of the original request goes; member requests are blocking and do not carry it (member_suffix). The path header is not passed on as received but replaced with the value run_fanout set (request.fopt_path).
    Object.keys(options.headers).forEach(function (k) {
        var lk = k.toLowerCase();
        if (lk === 'x-m2m-rtu' || lk === PATH_HEADER) { delete options.headers[k]; }
    });
    if (Array.isArray(request.fopt_path) && request.fopt_path.length > 0) {
        options.headers[PATH_HEADER] = exports.format_path(request.fopt_path);
    }

    var req = http.request(options, function (res) {
        // body.read decodes the whole body as UTF-8 so multi-byte characters are not split across chunks.
        body.read(res, function (err, responseBody) {
            if (err) {
                // Size limit exceeded, connection cut or stream error: only this member is dropped.
                console.error('[fopt_member] 멤버 응답을 받지 못해 결과에서 제외한다: ' +
                              target.ri + ' — ' + err.message);
                callback(null);
                return;
            }
            check_body(res, responseBody, function (rsc, retrieve_Obj) {
                if (rsc == '1') {
                    callback(retrieve_Obj);
                    return;
                }
                // Unparseable member response: drop this member and continue, like the error handler.
                console.error('[fopt_member] 멤버 응답을 읽지 못해 결과에서 제외한다: ' + target.ri);
                callback(null);
            });
        });
    });

    // Cut the request when no response arrives; destroying it triggers the error handler below.
    outbound.arm(req, 'fopt member');
    req.on('error', function (e) {
        if (e.message != 'read ECONNRESET') {
            console.log('[fopt_member] problem with request: ' + e.message);
        }

        callback(null);
    });

    req.write(request.body);
    req.end();
}

/**
 * Sends the request to every member and returns the aggregate.
 *
 * @param {object}   request   the original request; url (suffix after /fopt), method, headers and body are used
 * @param {object[]} targets   result of route(); order is the key order of the response
 * @param {function} callback  callback(agr): { [fr]: {fr, rsc, rqi, rvi, pc} }, failed members omitted
 */
exports.run = function (request, targets, callback) {
    callback = once(callback, 'fanout.run');

    var results = new Array(targets.length);   // in member order; excluded members are null
    var next = 0;                               // next member to launch
    var inflight = 0;                           // requests currently outstanding

    function finish() {
        var agr = {};
        for (var i = 0; i < results.length; i++) {
            if (results[i]) {
                agr[results[i].fr] = results[i];
            }
        }
        callback(agr);
    }

    function settle(i) {
        return function (retrieve_Obj) {
            results[i] = retrieve_Obj || null;
            inflight--;
            launch();
        };
    }

    function launch() {
        while (next < targets.length && inflight < MAX_INFLIGHT) {
            var i = next++;
            var target = targets[i];
            if (!target.hostname) {
                console.log('[fanout] 경로를 모르는 원격 CSE 멤버라 건너뛴다: ' + target.ri);
                results[i] = null;
                continue;
            }
            inflight++;
            var done = settle(i);
            try { request_to_member(request, target, done); }
            catch (e) {
                // Node throws on the spot for a request it cannot send, such as a member with an unencoded Korean name. This runs inside a DB callback, so the throw
                // would end the worker. Only that member is left out, as with other failures. Calling it directly would make launch run again inside itself.
                console.error('[fopt_member] 요청을 보낼 수 없어 결과에서 제외한다: ' + target.ri + ' — ' + e.message);
                setImmediate(done, null);
            }
        }
        if (inflight === 0 && next >= targets.length) {
            finish();
        }
    }

    launch();
};

exports.MAX_INFLIGHT = MAX_INFLIGHT;
exports.PATH_HEADER = PATH_HEADER;
