/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * @file
 * @copyright KETI Korea 2018, KETI
 * @author Il Yeup Ahn [iyahn@keti.re.kr]
 */

var url = require('url');
var http = require('http');
var util = require('util');
var moment = require('moment');

var body = require('./body');
var responder = require('./responder');
var attr_defaults = require('./attr_defaults');

var db_sql = require('./sql_action');
var outbound = require('./outbound');
var once = require('./once');

var poa_util = require('./poa');

// ── Member type check ──
//
// TS-0001 10.2.7.2 (create) and 10.2.7.4 (update): when mt is not mixed, the resource type of every member must equal mt. A member ending in '/fopt' is a sub-group and the mt of that group is compared; a group member without '/fopt' is the group itself (type 9). When a member does not match, csy decides: 1 ABANDON_MEMBER (default) drops the member, 2 ABANDON_GROUP refuses with 4110 (400-34), 3 SET_MIXED sets mt to mixed (0). After the check mtv is true, with SET_MIXED as well.
//
// When the CSE that holds a member cannot be reached (no response, a failure other than 404, a CSE without a csr) the member is kept without a verdict and mtv is false: the "temporarily unreachable Hosting CSE" of the standard. It is not validated again later.
//
// When the CSE that holds a member answers that access is denied, the request is refused with 5105 (403-10) whatever csy is (TS-0004 7.4.13.2.1, 7.4.13.2.3). Members of this CSE are read from the DB directly and access is not asked.

var MIXED = '0';

function split_fopt(id) {
    var s = String(id);
    return /\/fopt$/.test(s) ? { base: s.slice(0, -5), fopt: true } : { base: s, fopt: false };
}

// row: { ty, mt } of the member resource, or null when it does not exist
function member_verdict(mt, fopt, row) {
    if (!row) {
        return 'bad';
    }
    if (fopt) {
        return (String(row.ty) === '9' && String(row.mt) === String(mt)) ? 'ok' : 'bad';
    }
    return String(row.ty) === String(mt) ? 'ok' : 'bad';
}

// Whether the resolved address belongs to this CSE. A value that is not a structured path (an unresolved sri) was also looked up here and not found.
function is_local(ri) {
    return ri.charAt(0) !== '/' || ri.split('/')[1] === usecsebase;
}

// verdicts holds 'ok', 'bad' or 'unknown' in the order of group.mid. Changes group in place.
function apply_consistency(group, verdicts) {
    if (verdicts.indexOf('bad') >= 0) {
        var csy = String(group.csy);
        if (csy === '2') { // ABANDON_GROUP
            return '400-34';
        }
        if (csy === '3') { // SET_MIXED
            group.mt = MIXED;
            group.mtv = 'true';
            return '200';
        }
        // ABANDON_MEMBER
        group.mid = group.mid.filter(function (m, i) { return verdicts[i] !== 'bad'; });
        group.cnm = group.mid.length.toString();
    }
    group.mtv = (verdicts.indexOf('unknown') >= 0) ? 'false' : 'true';
    return '200';
}

// Whether a remote CSE answered that access is denied: X-M2M-RSC 4103 (ORIGINATOR_HAS_NO_PRIVILEGE), or HTTP 403 when that header is missing. Another rsc with 403 (4107 and others) is not about access and gives no verdict.
function is_denied(res) {
    var rsc = res.headers['x-m2m-rsc'];
    return rsc ? String(rsc) === '4103' : res.statusCode == 403;
}

// Asks for the { ty, mt } of one remote member; callback(verdict) with 'ok', 'bad', 'unknown' or 'denied'
function fetch_member_type(origin, ri, poa, mt, fopt, callback) {
    // The callback can be reached from both the response path and the error path, and both move on to the next member; it must run once.
    callback = once(callback, 'grp member check ' + ri);
    var target = url.parse(poa);
    var options = {
        hostname: target.hostname,
        port: target.port,
        path: ri,
        method: 'get',
        headers: {
            'X-M2M-RI': require('shortid').generate(),
            // This CSE reads JSON only
            'Accept': 'application/json',
            'X-M2M-Origin': origin,
            'X-M2M-RVI': uservi
        }
    };

    var req = http.request(options, function (res) {
        body.read(res, function (err, responseBody) {
            if (err) {
                console.error('[grp member check] 멤버 응답을 받지 못했다: ' + ri + ' — ' + err.message);
                callback('unknown');
                return;
            }
            if (res.statusCode == 404) {
                callback('bad');
                return;
            }
            if (is_denied(res)) {
                callback('denied');
                return;
            }
            if (res.statusCode != 200) {
                callback('unknown');
                return;
            }
            // The body came from a remote CSE and may not be JSON. This runs inside the response callback, so a throw would be uncaught.
            var result;
            try {
                result = JSON.parse(responseBody);
            }
            catch (e) {
                console.error('[grp member check] 멤버 응답이 JSON 이 아니다: ' + ri + ' — ' + e.message);
                callback('unknown');
                return;
            }
            var root = (result && typeof result === 'object') ? result[Object.keys(result)[0]] : null;
            callback((root && typeof root === 'object') ? member_verdict(mt, fopt, root) : 'unknown');
        });
    });

    // Cut the request when no response arrives; destroying it triggers the error handler below.
    outbound.arm(req, 'grp member check');
    req.on('error', function (e) {
        if (e.message != 'read ECONNRESET') {
            console.log('[grp member check] problem with request: ' + e.message);
        }
        callback('unknown');
    });

    req.end();
}

// The poa of the remote CSEs from the csr rows, keyed by the rn of the csr (the third segment of the structured path), as in update_route of app.js.
function remote_poas(connection, callback) {
    db_sql.select_csr_like(connection, usecsebase, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        var poa = {};
        for (var i = 0; i < rows.length; i++) {
            var poa_arr = poa_util.parse(rows[i].poa, '[grp member check] ' + rows[i].ri);
            if (poa_arr === null) {
                continue;
            }
            for (var j = 0; j < poa_arr.length; j++) {
                var protocol = url.parse(poa_arr[j]).protocol;
                if (protocol == 'http:' || protocol == 'https:') {
                    poa[rows[i].ri.split('/')[2]] = poa_arr[j];
                }
            }
        }
        callback(null, poa);
    });
}

/**
 * Checks the member types of a group (group = { mt, csy, mid }) and changes group (mid, cnm, mt, mtv) as csy says. callback('200') means group can be used as it is; anything else is a reason code (400-34, 403-10, 500-1). Not called when mt is mixed (the caller leaves mtv false).
 *
 * Member addresses are resolved as in fanOutPoint (mobius/fopt.js): the ri of the value when it is an sri, otherwise the ri of the folded value (make_internal_ri) when that is an sri, otherwise the folded value. Members of this CSE are read with one query, remote members with one GET each.
 */
exports.validate_members = function (connection, origin, group, callback) {
    callback = once(callback, 'grp validate_members');
    var parts = group.mid.map(split_fopt);
    if (parts.length === 0) {
        callback(apply_consistency(group, []));
        return;
    }

    var raw = parts.map(function (x) { return x.base; });
    var folded = raw.slice();
    make_internal_ri(folded);
    db_sql.get_ri_sri_in(connection, raw.concat(folded), function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        var by_sri = Object.create(null);
        rows.forEach(function (r) { if (!(r.sri in by_sri)) { by_sri[r.sri] = r.ri; } });
        var ris = raw.map(function (r, i) {
            return (r in by_sri) ? by_sri[r] : ((folded[i] in by_sri) ? by_sri[folded[i]] : folded[i]);
        });

        var local = ris.filter(is_local);
        db_sql.select_member_types(connection, local, function (err2, typed) {
            if (err2) {
                callback('500-1');
                return;
            }
            var by_ri = Object.create(null);
            typed.forEach(function (r) { by_ri[r.ri] = r; });

            var verdicts = [];
            var remote = [];
            ris.forEach(function (ri, i) {
                if (is_local(ri)) {
                    verdicts[i] = member_verdict(group.mt, parts[i].fopt, by_ri[ri] || null);
                }
                else {
                    remote.push(i);
                }
            });
            if (remote.length === 0) {
                callback(apply_consistency(group, verdicts));
                return;
            }

            remote_poas(connection, function (code, poa) {
                if (code) {
                    callback(code);
                    return;
                }
                (function next(k) {
                    if (k >= remote.length) {
                        callback(apply_consistency(group, verdicts));
                        return;
                    }
                    var i = remote[k];
                    var cb_name = ris[i].split('/')[1];
                    if (!poa[cb_name]) {
                        verdicts[i] = 'unknown';
                        next(k + 1);
                        return;
                    }
                    try {
                        fetch_member_type(origin, ris[i], poa[cb_name], group.mt, parts[i].fopt, function (v) {
                            if (v === 'denied') {
                                callback('403-10');
                                return;
                            }
                            verdicts[i] = v;
                            next(k + 1);
                        });
                    }
                    catch (e) {
                        // Node throws for a request it cannot send (an unencoded Korean name). The member could not be asked.
                        console.error('[grp member check] 요청을 보낼 수 없다: ' + ris[i] + ' — ' + e.message);
                        verdicts[i] = 'unknown';
                        next(k + 1);
                    }
                })(0);
            });
        });
    });
};

global.remove_duplicated_mid = function(mid) {
    var temp_mid = {};
    for(var id in mid) {
        if (Object.prototype.hasOwnProperty.call(mid, id)) {
            temp_mid[mid[id]] = mid[id];
        }
    }

    mid = [];
    for(id in temp_mid) {
        if (Object.prototype.hasOwnProperty.call(temp_mid, id)) {
            mid.push(temp_mid[id]);
        }
    }

    return mid;
};

// macp is mediumtext, so the varchar(200) limit of acpi does not apply; a cap is still needed because the element count check derives from it.
var MACP_MAX_JSON = 2000;

exports.build_grp = function(request, resource_Obj, body_Obj, callback) {
    var rootnm = request.rootnm;

    // macp goes through the same access check path as acpi (the group fan-out in app.js passes it to security.check), so it is validated like acpi.
    if (!Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'macp')) {
        return build_rest();
    }
    validate_acpi(request, body_Obj[rootnm].macp, { maxJson: MACP_MAX_JSON },
        function (code, normalized) {
            if (code) { return callback(code); }
            body_Obj[rootnm].macp = normalized;
            build_rest();
        });

    function build_rest() {
    // body
    resource_Obj[rootnm].mnm = body_Obj[rootnm].mnm;
    resource_Obj[rootnm].mid = remove_duplicated_mid(body_Obj[rootnm].mid);

    // cr is set by the server from the origin header.
    resource_Obj[rootnm].cr = request.fr;
    resource_Obj[rootnm].macp = (body_Obj[rootnm].macp) ? body_Obj[rootnm].macp : attr_defaults.of('grp', 'macp');
    resource_Obj[rootnm].mt = (body_Obj[rootnm].mt) ? body_Obj[rootnm].mt : '0';
    resource_Obj[rootnm].csy = (body_Obj[rootnm].csy) ? body_Obj[rootnm].csy : '1'; // default : ABANDON_MEMBER
    resource_Obj[rootnm].cnm = resource_Obj[rootnm].mid.length.toString();
    resource_Obj[rootnm].gn = (body_Obj[rootnm].gn) ? body_Obj[rootnm].gn : attr_defaults.of('grp', 'gn');

    if(parseInt(resource_Obj[rootnm].mnm, 10) < parseInt(resource_Obj[rootnm].cnm)) {
        callback('400-33');
        return;
    }

    if(resource_Obj[rootnm].mt != MIXED) {
        exports.validate_members(request.db_connection, request.fr, resource_Obj[rootnm], function (code) {
            if(code === '200') {
                request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
                resource_Obj = null;

                callback(code);
            }
            else {
                callback(code);
            }
        });
    }
    else {
        resource_Obj[rootnm].mtv = 'false';

        request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));

        callback('200');
    }
    }
};

