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
var attr_defaults = require('./attr_defaults');

// Default retention policy per container path (ri). Optional; off unless conf.json defines "retentionPolicies". mni/mbs given in the CREATE body always win; the policy only changes the defaults.
//
//   "retentionPolicies": [
//     {"match": "contains", "value": "/Simul_", "mni": "10000"},
//     {"match": "regex", "value": "/\\d{4}_\\d{2}_\\d{2}_T_\\d{2}_\\d{2}$",
//      "mni": "3153600000", "mbs": "1099511627776"},
//     {"match": "suffix", "value": "/archive", "mni": "100000"}
//   ]
//
//   match : "contains" (default) | "prefix" | "suffix" | "regex"
//   value : the string to compare; regex is JS regex source (escape backslashes in JSON)
//   mni   : Mobius default when omitted
//   mbs   : Mobius default when omitted
//
// Array order is priority; only the first matching rule applies.
var RETENTION_RULES = null;

function build_matcher(match, value) {
    if (match === 'regex') {
        var re = new RegExp(value);
        return function (ri) { return re.test(ri); };
    }
    if (match === 'prefix') {
        return function (ri) { return ri.indexOf(value) === 0; };
    }
    if (match === 'suffix') {
        return function (ri) { return ri.length >= value.length && ri.slice(-value.length) === value; };
    }
    return function (ri) { return ri.indexOf(value) >= 0; };
}

// A bad rule must not block container creation; invalid entries are logged and skipped.
function compile_retention_rules() {
    var raw = global.retention_policies;
    var rules = [];

    if (!Array.isArray(raw)) {
        return rules;
    }

    for (var i = 0; i < raw.length; i++) {
        var rule = raw[i];

        if (!rule || typeof rule.value !== 'string' || rule.value === '') {
            console.error('[retention_policy] rule ' + i + ' skipped: "value" is required');
            continue;
        }

        var match = rule.match || 'contains';
        if (['contains', 'prefix', 'suffix', 'regex'].indexOf(match) < 0) {
            console.error('[retention_policy] rule ' + i + ' skipped: unknown match "' + match + '"');
            continue;
        }

        try {
            rules.push({
                test: build_matcher(match, rule.value),
                mni: (rule.mni == null) ? null : String(rule.mni),
                mbs: (rule.mbs == null) ? null : String(rule.mbs)
            });
        }
        catch (e) {
            console.error('[retention_policy] rule ' + i + ' skipped: ' + e.message);
        }
    }

    return rules;
}

function retention_policy(ri) {
    if (RETENTION_RULES === null) {
        RETENTION_RULES = compile_retention_rules();
        if (RETENTION_RULES.length > 0) {
            console.log('[retention_policy] ' + RETENTION_RULES.length + ' rule(s) loaded');
        }
    }

    for (var i = 0; i < RETENTION_RULES.length; i++) {
        if (RETENTION_RULES[i].test(ri)) {
            return {mni: RETENTION_RULES[i].mni, mbs: RETENTION_RULES[i].mbs};
        }
    }

    return null;
}

exports.retention_policy = retention_policy;

// Value of mni or mbs when it is not sent: the retention policy first, otherwise the attr_defaults table. Used by build_cnt and by an update null (resource.js null_on_update).
function retention_default(ri, attr) {
    var policy = retention_policy(ri || '') || {};
    return policy[attr] || attr_defaults.of('cnt', attr);
}

exports.retention_default = retention_default;

exports.build_cnt = function(request, response, resource_Obj, body_Obj, callback) {
    var rootnm = request.headers.rootnm;

    // body
    resource_Obj[rootnm].disr = (body_Obj[rootnm].disr) ? body_Obj[rootnm].disr : attr_defaults.of('cnt', 'disr');

    resource_Obj[rootnm].mni = (body_Obj[rootnm].mni) ? body_Obj[rootnm].mni : retention_default(resource_Obj[rootnm].ri, 'mni');
    if(parseInt(resource_Obj[rootnm].mni) >= 3153600000) {
        resource_Obj[rootnm].mni = '3153600000';
    }

    resource_Obj[rootnm].mbs = (body_Obj[rootnm].mbs) ? body_Obj[rootnm].mbs : retention_default(resource_Obj[rootnm].ri, 'mbs');
    resource_Obj[rootnm].mia = (body_Obj[rootnm].mia) ? body_Obj[rootnm].mia : attr_defaults.of('cnt', 'mia');

    if(parseInt(resource_Obj[rootnm].mni) < 0) { // clause 7.4.6.2.1 TS-0004
        callback('400-29');
        return;
    }

    if(parseInt(resource_Obj[rootnm].mbs) < 0) { // clause 7.4.6.2.1 TS-0004
        callback('400-30');
        return;
    }

    if(parseInt(resource_Obj[rootnm].mia) < 0) { // clause 7.4.6.2.1 TS-0004
        callback('400-31');
        return;
    }

    // li (locationID) is NP for create and update in Release 3, so a body carrying it has already been rejected (create_np_attr_list in resource.js). The column is NOT NULL, hence the empty string, which is left out of responses.
    resource_Obj[rootnm].li = '';
    resource_Obj[rootnm].or = (body_Obj[rootnm].or) ? body_Obj[rootnm].or : attr_defaults.of('cnt', 'or');
    // cr is set by the server from the origin header. A cr in the body is ignored (oneM2M allows sending it), never trusted.
    resource_Obj[rootnm].cr = request.headers['x-m2m-origin'];

    resource_Obj[rootnm].cni = 0;
    resource_Obj[rootnm].cbs = 0;

    request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
    resource_Obj = null;

    callback('200');
};

