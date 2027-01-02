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
var db_sql = require('./sql_action');
var local_ip = require('./local_ip');
var acp_observe = require('./acp_observe');
var schedule_entry = require('./schedule_entry');
var ip_range = require('./ip_range');

var moment = require('moment');

/**
 * Parses the pv / pvs column of an acp row into a privilege object. Never throws.
 *
 * @returns {Object|null} the rule object, or null when it cannot be read; the caller skips that row.
 */
function parse_acp_rule(raw, attr, ri) {
    var obj = raw;
    if (typeof raw === 'string') {
        try {
            obj = JSON.parse(raw);
        }
        catch (e) {
            console.error('[security] ' + attr + ' 를 읽을 수 없어 이 acp 를 건너뛴다 (' + ri + '): ' + e.message);
            return null;
        }
    }
    // JSON.parse('null') returns null without throwing; an array is not a rule object either.
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
        console.error('[security] ' + attr + ' 가 권한 규칙 객체가 아니어서 이 acp 를 건너뛴다 (' + ri + ')');
        return null;
    }
    return obj;
}

// Exported for tests; the public entry point is exports.check.
/**
 * Whether now is inside an accessControlWindow.
 *
 * actw is a list of allowed windows, each an m2m:scheduleEntry (TS-0004 table 7.4.9.1-4: second minute hour day month weekday year, UTC). A field takes '*', a number, a range (a-b), a step (/n) or a comma-separated list, and a window matches only when all seven fields match. A six-field window has no year restriction. The rules are in mobius/schedule_entry.js.
 *
 * @param {string} window  one window, e.g. '0 0 3 * * * *'
 * @param {Array}  now     [sec, min, hour, day, month, weekday, year] in UTC
 * @returns {boolean} true when inside the window; false (with a log line) when the format is wrong
 */
function actw_matches(window, now) {
    if (!schedule_entry.parse(window)) {
        // A window that cannot be evaluated does not allow.
        console.error('[security] actw 형식이 m2m:scheduleEntry 가 아니다: ' + JSON.stringify(window));
        return false;
    }
    return schedule_entry.matches(window, now);
}

exports._parse_acp_rule = parse_acp_rule;
// Exported for tests; the public entry point is exports.check.
exports._actw_matches = actw_matches;
exports._acip_allows = acip_allows;
exports._actw_allows = actw_allows;
/**
 * oneM2M accessControlOperations bits as strings; acop_allows compares with a string `&` and the default policy uses `access_value & '1'`.
 *
 * SUB_CREATE is '3' (CREATE|RETRIEVE).
 */
exports.ACOP = Object.freeze({
    CREATE: '1', RETRIEVE: '2', UPDATE: '4', DELETE: '8', NOTIFY: '16', DISCOVERY: '32',
    SUB_CREATE: '3'
});

exports._acor_allows = acor_allows;
exports._acor_matches = acor_matches;
exports._acop_allows = acop_allows;
exports._evaluate_acr = evaluate_acr;
exports._evaluate_acr_traced = evaluate_acr_traced;
// The simulator (acp_simulate) uses this function directly so there is a single copy of the decision logic.
exports._evaluate_acp_rows = evaluate_acp_rows;

// Privilege evaluation.
//
// The two evaluation paths differ in two things, held in the FIELD table below:
//   field        'pv' for ordinary resources, 'pvs' for access to the ACP itself
//   cr_fallback  whether a rule without acr ends the decision with a creator (cr) comparison
//                (pv only; pvs moves on to the next ACP)
//
// acip looks only at the socket address, for both pv and pvs; no request header (such as remoteaddress) is read.
// If a reverse proxy is put in front, trusting the header it adds only for connections from that proxy is a
// separate change.
//
// FIELD, field_of and INHERITS_ACPI live **only here**; other modules (acp_simulate) read them from this
// module. Do not copy the policy.

var FIELD = Object.freeze({
    pv:  Object.freeze({ cr_fallback: true }),
    pvs: Object.freeze({ cr_fallback: false })
});

// Which field decides: the ACP itself (ty 1) is judged by its own pvs (selfPrivileges), everything else by pv.
function field_of(ty) {
    return (String(ty) === '1') ? 'pvs' : 'pv';
}

// Types that inherit the ancestors' acpi when their own is empty: cnt, cin, sub. select_acp_cnt walks up. Other types go straight to the default policy.
var INHERITS_ACPI = Object.freeze({ '3': true, '4': true, '23': true });

exports.FIELD = FIELD;
exports.field_of = field_of;
exports.INHERITS_ACPI = INHERITS_ACPI;

/**
 * IPv4 address of the requester: the socket address. Request headers are not read (see the comment before FIELD).
 * The binding passes the socket address as request.remote_address (plain_request in mobius/http/routes.js).
 */
function client_ipv4_of(request) {
    if (request.remote_address == '::1') {
        return local_ip.address();
    }
    return request.remote_address.replace('::ffff:', '');
}

/** Whether the acip (allowed IP) condition passes. An entry is an address or a range (10.0.0.0/8); the comparison rules are in mobius/ip_range.js. An empty list means unrestricted. */
function acip_allows(acip, request) {
    if (acip == null) {
        return true;                    // no acip at all: no IP restriction
    }
    if (Object.prototype.hasOwnProperty.call(acip, 'ipv4')) {
        var list4 = acip['ipv4'] || [];
        var keys4 = Object.keys(list4);
        if (keys4.length === 0) {
            return true;                // empty list = unrestricted
        }
        if (!request.remote_address) {
            return false;               // a connection the peer has already closed has no socket address
        }
        var mine = client_ipv4_of(request);
        for (var i = 0; i < keys4.length; i++) {
            if (ip_range.matches(list4[keys4[i]], mine, 4)) { return true; }
        }
        return false;
    }
    if (Object.prototype.hasOwnProperty.call(acip, 'ipv6')) {
        var list6 = acip['ipv6'] || [];
        var keys6 = Object.keys(list6);
        if (keys6.length === 0) {
            return true;
        }
        for (var j = 0; j < keys6.length; j++) {
            if (ip_range.matches(list6[keys6[j]], request.remote_address, 6)) { return true; }
        }
        return false;
    }
    return true;                        // neither ipv4 nor ipv6: unrestricted
}

/** Whether the actw (allowed time window) condition passes. An empty list means unrestricted. */
function actw_allows(actw) {
    var keys = Object.keys(actw || {});
    if (keys.length === 0) {
        return true;
    }
    var t = moment().utc();
    var now = [t.second(), t.minute(), t.hour(), t.date(), t.month() + 1, t.day(), t.year()];

    for (var i = 0; i < keys.length; i++) {
        if (actw_matches(actw[keys[i]], now)) { return true; }
    }
    return false;
}

/**
 * Whether the acor (allowed originators) and acop (allowed operations) conditions pass.
 *
 * Without acor there is no originator restriction. With acor the originator must equal an entry or the entry must be 'all' / '*'; on top of that the acop bits must include the requested operation.
 */
function acor_allows(rule, from, access_value) {
    // A missing acor means no originator restriction, not no operation restriction; the acop bits are still checked. Evaluation order is kept: when acor does not match, acop is not touched.
    return acor_matches(rule, from) && acop_allows(rule, access_value);
}

/** Originator (acor) only. A missing acor key means no originator restriction. */
function acor_matches(rule, from) {
    if (!Object.prototype.hasOwnProperty.call(rule, 'acor')) {
        return true;
    }

    // The originator is compared as a plain string, never as a regular expression. To allow several originators use 'all' or '*'.
    var keys = Object.keys(rule.acor || {});
    for (var i = 0; i < keys.length; i++) {
        var who = rule.acor[keys[i]];
        if (String(who) === String(from) || who === 'all' || who === '*') {
            return true;
        }
    }
    return false;
}

/** Operation bits (acop) only. A rule without acop throws a TypeError here, which becomes HTTP 500 rather than 403; acp_lint finds such ACPs and acp.validate_privileges rejects new ones. */
function acop_allows(rule, access_value) {
    return (rule.acop.toString() & access_value) == access_value;
}

/** Evaluates one privilege rule (acr entry). With several acco (context constraints) it is enough that one of them satisfies acip and actw together; no acco or an empty one means no context constraint. */
function evaluate_acr(rule, request, from, access_value) {
    return evaluate_acr_traced(rule, request, from, access_value).allow;
}

/** Same decision as evaluate_acr, plus which condition failed. The three gates are checked in order: a failure at acco or acor leaves acop untouched. Gates not reached are null, not false. */
function evaluate_acr_traced(rule, request, from, access_value) {
    var acco_ok = true;

    if (Object.prototype.hasOwnProperty.call(rule, 'acco')) {
        var acco = rule.acco;
        var keys = Object.keys(acco || {});
        if (keys.length === 0) {
            acco_ok = true;             // empty acco = no constraint
        }
        else {
            acco_ok = false;
            for (var i = 0; i < keys.length; i++) {
                var one = acco[keys[i]];
                if (acip_allows(one.acip, request) && actw_allows(one.actw)) {
                    acco_ok = true;
                    break;
                }
            }
        }
    }

    if (!acco_ok) {
        return { allow: false, acco_ok: false, acor_ok: null, acop_ok: null };
    }

    var acor_ok = acor_matches(rule, from);
    if (!acor_ok) {
        return { allow: false, acco_ok: true, acor_ok: false, acop_ok: null };
    }

    var acop_ok = acop_allows(rule, access_value);
    return { allow: acop_ok, acco_ok: true, acor_ok: true, acop_ok: acop_ok };
}

/**
 * Decides from a list of ACP rows; a pure function without DB or callbacks, so the simulator can use the same code. The trace records why the decision was made: which ACP and rule decided, and which ACPs were not evaluated.
 *
 * The simulator ('what happens if this is attached') depends on this function staying apart from the DB:
 * it has to answer with the same code without actually sending a request.
 *
 * @param rows         [{ri, pv, pvs}] as returned by select_acp_in
 * @param field        'pv' or 'pvs'
 * @param cr_fallback  whether a rule without acr ends the decision with a creator comparison
 * @returns { code: '1'|'0'|'500-1', trace: {...} }
 */
function evaluate_acp_rows(rows, request, cr, access_value, field, cr_fallback) {
    var from = request.fr;
    var trace = {
        decided_by: null,
        field: field,
        acp_ri: null,
        acr_index: null,
        cr: cr,
        from: from,
        access_value: access_value,
        order: (rows || []).map(function (r) { return r.ri; }),
        evaluated: [],
        stopped_early: false,
        not_evaluated: [],
        error: null
    };

    function rest_of(i) {
        return trace.order.slice(i + 1);
    }

    if (!rows || rows.length === 0) {
        // None of the referenced ACPs was found; only the creator passes.
        trace.decided_by = 'no_acp_row';
        return { code: (from == cr ? '1' : '0'), trace: trace };
    }

    for (var i = 0; i < rows.length; i++) {
        var ruleObj = parse_acp_rule(rows[i][field], field, rows[i].ri);
        if (ruleObj === null) {
            // One broken acp row must not fail every request that references that ACP.
            trace.evaluated.push({ ri: rows[i].ri, skipped: true, reason: 'parse_error', rules: [] });
            continue;
        }

        if (!Object.prototype.hasOwnProperty.call(ruleObj, 'acr')) {
            trace.evaluated.push({ ri: rows[i].ri, skipped: true, reason: 'no_acr', rules: [] });
            // pv ends here with a creator comparison; pvs moves on to the next ACP.
            if (cr_fallback) {
                trace.decided_by = 'no_acr_cr';
                trace.acp_ri = rows[i].ri;
                trace.stopped_early = true;
                trace.not_evaluated = rest_of(i);
                return { code: (from == cr ? '1' : '0'), trace: trace };
            }
            continue;
        }

        var seen = { ri: rows[i].ri, skipped: false, reason: null, rules: [] };
        trace.evaluated.push(seen);

        var acr_keys = Object.keys(ruleObj.acr || {});
        for (var j = 0; j < acr_keys.length; j++) {
            var rule = ruleObj.acr[acr_keys[j]];
            try {
                var detail = evaluate_acr_traced(rule, request, from, access_value);
                seen.rules.push({
                    i: j,
                    acor_ok: detail.acor_ok,
                    acop_ok: detail.acop_ok,
                    acco_ok: detail.acco_ok,
                    allow: detail.allow
                });
                if (detail.allow) {
                    trace.decided_by = 'acr';
                    trace.acp_ri = rows[i].ri;
                    trace.acr_index = j;
                    trace.stopped_early = i < rows.length - 1;
                    trace.not_evaluated = rest_of(i);
                    return { code: '1', trace: trace };
                }
            }
            catch (e) {
                // A rule without acop lands here; the result is 500, not 403.
                console.log('[security_check_action ' + field + '] ' + e);
                trace.decided_by = 'eval_error';
                trace.acp_ri = rows[i].ri;
                trace.acr_index = j;
                trace.error = e && e.message ? e.message : String(e);
                trace.stopped_early = true;
                trace.not_evaluated = rest_of(i);
                return { code: '500-1', trace: trace };
            }
        }
    }

    trace.decided_by = 'exhausted';
    return { code: '0', trace: trace };
}

/**
 * Decides access through the ACPs listed in acpiList, using field (pv|pvs).
 *
 * cr_fallback comes from FIELD[field].
 *
 * @param field  'pv' or 'pvs', from field_of(ty)
 */
function security_check_action(request, acpiList, cr, access_value, field, callback) {
    var cr_fallback = FIELD[field].cr_fallback;
    make_internal_ri(acpiList);
    // Stored acpi entries are already in ri form (validate_acpi normalises them at write time) and make_internal_ri folds absolute and SP-relative notations, so the list is used as is. An sri-form entry finds no row and is denied.
    var ri_list = acpiList.slice();
    db_sql.select_acp_in(request.db_connection, ri_list, function (err, results_acp) {
        if (err) {
            console.log('query error: ' + results_acp.message);
            callback('500-1', { decided_by: 'db_error', field: field, acpi: ri_list });
            return;
        }
        var verdict = evaluate_acp_rows(results_acp, request, cr, access_value,
                                        field, cr_fallback);
        verdict.trace.acpi = ri_list;
        results_acp = null;
        callback(verdict.code, verdict.trace);
    });
}

function security_default_check_action(request, cr, access_value, callback) {
    // Default policy for resources without any acpi. useaccesscontrolpolicy decides what happens when no ACP applies, not whether ACP is used.
    var trace = {
        decided_by: 'default_policy',
        source: 'none',
        policy: useaccesscontrolpolicy,
        cr: cr,
        from: request.fr,
        cr_match: request.fr == cr,
        access_value: access_value
    };

    if(useaccesscontrolpolicy == 'enable') {
        if (request.fr == cr) {
            callback('1', trace);
        }
        else {
            callback('0', trace);
        }
    }
    else {
        if (request.fr == cr) {
            callback('1', trace);
        }
        else {
            if (access_value & '1' || access_value & '2' || access_value & '32') {
                callback('1', trace);
            }
            else {
                callback('0', trace);
            }
        }
    }
}
// The simulator calls this directly so the two cannot drift apart.
exports._default_check = security_default_check_action;

/**
 * Decides access.
 *
 * callback(code, trace): the trace carries the reasoning (which ACP, which rule, what was skipped).
 *
 * ty is the target resource's type and decides two things: the field (field_of: only ty 1 uses pvs) and ancestor lookup for an empty acpi (INHERITS_ACPI).
 *
 * The creator gets no separate pass: once an ACP applies, its own or inherited, the creator must be listed in its acor, as oneM2M defines. The creator (cr) is looked at in three places only: the default policy when there is no ACP, a referenced ACP that does not exist (no_acp_row), and a pv without acr (no_acr_cr). The console simulator (acp_simulate) and the discovery filter (acp_filter) decide the same way.
 */
exports.check = function(request, ty, acpiList, access_value, cr, callback) {
    var from = request.fr;
    var field = field_of(ty);

    function done(code, trace) {
        var t = trace || {};
        t.ty = ty;
        t.op_value = access_value;
        // In observe mode '0' becomes '1' here; the decision itself and the trace are unchanged.
        callback(acp_observe.record_decision(request, code, t), t);
    }

    if(from == usesuperuser || from == ('/'+usesuperuser)) {
        // The superuser sees no ACP at all; this pass is not a policy check.
        done('1', { decided_by: 'superuser', from: from, cr: cr });
    }
    else {
        if (field === 'pvs') { // the ACP itself: selfPrivileges
            var self_acp = false;
            if (acpiList.length == 0) {
                acpiList = [url.parse(request.to).pathname.split('?')[0]];
                self_acp = true;
            }
            security_check_action(request, acpiList, cr, access_value, field, function (code, trace) {
                var t = trace || {};
                t.path = 'pvs';
                t.self = self_acp;
                done(code, t);
            });
        }
        else if (INHERITS_ACPI[ty]) { // cnt, cin, sub: an empty acpi uses the ancestors' acpi (up to the AE)
            if (acpiList.length == 0) {
                var targetUri = request.to.split('?')[0];
                var targetUri_arr = targetUri.split('/');

                var loop_cnt = 0;
                db_sql.select_acp_cnt(request.db_connection, loop_cnt, targetUri_arr, function (err, results_acpi, found_ri) {
                    if (!err) {
                        if (results_acpi.length == 0) {
                            security_default_check_action(request, cr, access_value, done);
                        }
                        else {
                            security_check_action(request, results_acpi, cr, access_value, field, function (code, trace) {
                                var t = trace || {};
                                // Record that the decision came from an ancestor's acpi, and from which one.
                                t.source = 'inherited';
                                t.inherited_from = found_ri || null;
                                done(code, t);
                            });
                        }
                    }
                    else {
                        done('500-1', { decided_by: 'db_error', source: 'inherited' });
                    }
                });
            }
            else {
                security_check_action(request, acpiList, cr, access_value, field, function (code, trace) {
                    var t = trace || {};
                    t.source = 'own';
                    done(code, t);
                });
            }
        }
        else {
            if (acpiList.length == 0) {
                security_default_check_action(request, cr, access_value, done);
            }
            else {
                security_check_action(request, acpiList, cr, access_value, field, function (code, trace) {
                    var t = trace || {};
                    t.source = 'own';
                    done(code, t);
                });
            }
        }
    }
};
