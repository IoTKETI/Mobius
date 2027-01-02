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
var util = require('util');
var responder = require('./responder');
var schedule_entry = require('./schedule_entry');
var ip_range = require('./ip_range');


// acop is a 6-bit mask: 1 CREATE / 2 RETRIEVE / 4 UPDATE / 8 DELETE / 16 NOTIFY / 32 DISCOVERY
var ACOP_MAX = 63;

// Names allowed in a rule (accessControlRule), an acco entry and acip (TS-0004 table 6.3.5.27-1). The evaluation (security.evaluate_acr)
// does not look at unknown names, so storing one means that the condition does not exist: writing acro for acor opens the rule to everyone.
// acod, acaf and aclr are in the standard and are accepted, but they are only stored, not evaluated.
var RULE_NAMES = ['acor', 'acop', 'acco', 'acod', 'acaf'];
var CONTEXT_NAMES = ['actw', 'acip', 'aclr'];
var ACIP_NAMES = ['ipv4', 'ipv6'];

function only_names(obj, names) {
    return Object.keys(obj).every(function (name) { return names.indexOf(name) !== -1; });
}

/**
 * Validates a pv or pvs value. Does not touch the database and never throws. Only values being written are checked; stored ACPs are not validated on read or evaluation (acp_lint scans those separately).
 *
 * Rejections are conditions that would later surface as 403 or 500; warnings flag values that are probably not intended.
 *
 * @param obj   the pv or pvs value
 * @param attr  'pv' | 'pvs'
 * @returns { code: null, warnings: [...] }            accepted
 *          { code: '400-57', path: 'pv.acr[1].acop', warnings: [...] }  rejected
 */
exports.validate_privileges = function (obj, attr) {
    var warnings = [];
    var deny = function (code, path) {
        return { code: code, path: path, warnings: warnings };
    };

    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
        return deny('400-56', attr);
    }
    if (!Object.prototype.hasOwnProperty.call(obj, 'acr')) {
        // pv:{} is rejected here; during evaluation it would end the decision at this point and hide the ACPs after it.
        return deny('400-23', attr + '.acr');
    }
    if (!Array.isArray(obj.acr)) {
        return deny('400-12', attr + '.acr');
    }
    // TS-0004 6.3.5.26: accessControlRule is 0..n, so an empty acr in pv is accepted (no rules, evaluation moves on to the next ACP). An empty acr in pvs is rejected because nobody could change that ACP any more.
    if (obj.acr.length === 0 && attr !== 'pv') {
        return deny('400-23', attr + '.acr');
    }

    var admin_seen = false;

    for (var i = 0; i < obj.acr.length; i++) {
        var rule = obj.acr[i];
        var at = attr + '.acr[' + i + ']';

        if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
            return deny('400-56', at);
        }
        if (!only_names(rule, RULE_NAMES)) {
            return deny('400-91', at);
        }

        // A rule without acop would throw during evaluation (HTTP 500 instead of 403).
        if (!Object.prototype.hasOwnProperty.call(rule, 'acop')) {
            return deny('400-57', at + '.acop');
        }
        // Number() reads null, '', false and [] as 0 and true as 1, so acop must be a number or a string of digits.
        if (typeof rule.acop !== 'number' && !(typeof rule.acop === 'string' && /^\d+$/.test(rule.acop))) {
            return deny('400-57', at + '.acop');
        }
        var acop = Number(rule.acop);
        if (!isFinite(acop) || Math.floor(acop) !== acop || acop < 0 || acop > ACOP_MAX) {
            return deny('400-57', at + '.acop');
        }
        if (acop === 0) {
            warnings.push({ rule: 'acop_zero', path: at + '.acop',
                message: '아무 권한도 주지 않는 규칙이다' });
        }

        if (Object.prototype.hasOwnProperty.call(rule, 'acor')) {
            if (!Array.isArray(rule.acor)) {
                return deny('400-13', at + '.acor');
            }
            for (var j = 0; j < rule.acor.length; j++) {
                var who = rule.acor[j];
                if (typeof who !== 'string') {
                    return deny('400-58', at + '.acor[' + j + ']');
                }
                if (who === global.usesuperuser) { admin_seen = true; }
                if (who !== 'all' && who !== '*' && /[.*^$\[\]+?()|\\]/.test(who)) {
                    // Originator comparison is string equality, so a regex-looking value such as 'S.*' matches nobody.
                    warnings.push({ rule: 'acor_looks_like_regex', path: at + '.acor[' + j + ']',
                        message: '정규식처럼 보인다 — 발신자 비교는 문자열 등치라 맞지 않는다' });
                }
                if (who.charAt(0) === '/') {
                    warnings.push({ rule: 'acor_not_normalized', path: at + '.acor[' + j + ']',
                        message: "'/' 로 시작한다 — '/X' 와 'X' 는 서로 다른 주체로 본다" });
                }
            }
        }

        if (Object.prototype.hasOwnProperty.call(rule, 'acco')) {
            if (!Array.isArray(rule.acco)) {
                return deny('400-14', at + '.acco');
            }
            for (var k = 0; k < rule.acco.length; k++) {
                var one = rule.acco[k];
                var ck = at + '.acco[' + k + ']';
                if (one === null || typeof one !== 'object' || Array.isArray(one)) {
                    return deny('400-56', ck);
                }
                if (!only_names(one, CONTEXT_NAMES)) {
                    return deny('400-91', ck);
                }
                if (Object.prototype.hasOwnProperty.call(one, 'actw')) {
                    if (!Array.isArray(one.actw)) {
                        return deny('400-59', ck + '.actw');
                    }
                    for (var w = 0; w < one.actw.length; w++) {
                        if (!schedule_entry.parse(one.actw[w])) {
                            // Anything that is not an m2m:scheduleEntry would be refused, with a log line, at every evaluation.
                            return deny('400-59', ck + '.actw[' + w + ']');
                        }
                        var fields = one.actw[w].trim().split(/\s+/);
                        if (/^\d+$/.test(fields[0]) || /^\d+$/.test(fields[1])) {
                            warnings.push({ rule: 'actw_second_pinned', path: ck + '.actw[' + w + ']',
                                message: '초 또는 분이 한 값이다 — 그 순간에만 열린다' });
                        }
                    }
                }
                if (Object.prototype.hasOwnProperty.call(one, 'acip')) {
                    // When acip is not an object or a name in it is wrong ({"ip": […]}), the evaluation (security.acip_allows) finds neither ipv4 nor ipv6 and
                    // reads it as no IP limit, so an ACP meant to lock opens to every address. For no limit, leave acip out or send {}.
                    if (one.acip === null || typeof one.acip !== 'object' || Array.isArray(one.acip) || !only_names(one.acip, ACIP_NAMES)) {
                        return deny('400-90', ck + '.acip');
                    }
                    if (Object.prototype.hasOwnProperty.call(one.acip, 'ipv4') && Object.prototype.hasOwnProperty.call(one.acip, 'ipv6')) {
                        // acip_allows stops at ipv4, so ipv6 would be dead configuration.
                        return deny('400-60', ck + '.acip');
                    }
                    var family = Object.keys(one.acip)[0];
                    if (family !== undefined) {
                        // The evaluation reads null, '', false and 0 as an empty list (no limit), which opens the ACP to every address. The entry check
                        // (400-15 and 400-16 in request_body) looks only at truthy values.
                        var ips = one.acip[family];
                        if (!Array.isArray(ips)) {
                            return deny('400-90', ck + '.acip.' + family);
                        }
                        // Addresses are compared as strings: a stored object would throw in that comparison, and retrieving a resource with this ACP would be 500.
                        for (var p = 0; p < ips.length; p++) {
                            // A range (10.0.0.0/8) must be readable. Text without '/' is not checked for being an address: if it is not one,
                            // it matches no connection (it errs on the blocking side).
                            if (typeof ips[p] !== 'string' ||
                                (ips[p].indexOf('/') !== -1 && !ip_range.parse(ips[p], family === 'ipv4' ? 4 : 6))) {
                                return deny('400-90', ck + '.acip.' + family + '[' + p + ']');
                            }
                        }
                    }
                }
            }
        }
    }

    if (attr === 'pvs' && !admin_seen) {
        // pvs says who may modify this ACP itself; without the administrator only the superuser can change it.
        warnings.push({ rule: 'pvs_no_admin', path: attr + '.acr',
            message: '관리자(' + global.usesuperuser + ')가 없다 — 수퍼유저 말고는 이 ACP 를 못 고친다' });
    }

    return { code: null, path: null, warnings: warnings };
};

exports.build_acp = function(request, resource_Obj, body_Obj, callback) {
    var rootnm = request.rootnm;

    // Invalid pv/pvs would otherwise be stored silently and show up later as 403 or 500; reject at write time.
    var checked = ['pv', 'pvs'];
    for (var c = 0; c < checked.length; c++) {
        var attr = checked[c];
        if (!Object.prototype.hasOwnProperty.call(body_Obj[rootnm], attr)) { continue; }
        var v = exports.validate_privileges(body_Obj[rootnm][attr], attr);
        for (var w = 0; w < v.warnings.length; w++) {
            console.log('[acp] warn ' + v.warnings[w].rule + ' at ' + v.warnings[w].path +
                ' — ' + v.warnings[w].message);
        }
        if (v.code !== null) {
            console.log('[acp] reject ' + v.code + ' at ' + v.path);
            callback(v.code);
            return;
        }
    }

    // body
    resource_Obj[rootnm].pv = body_Obj[rootnm].pv;
    resource_Obj[rootnm].pvs = body_Obj[rootnm].pvs;

    request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
    resource_Obj = null;

    callback('200');
};

