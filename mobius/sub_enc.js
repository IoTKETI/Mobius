'use strict';
/**
 * enc (eventNotificationCriteria) and nct (notificationContentType) of a subscription. Values in, values out: no request and no DB.
 *
 * Standard: m2m:eventNotificationCriteria (TS-0004 V3.11.2 6.3.5), subscription create and update (7.4.8.2.1, 7.4.8.2.3), the notification decision (7.5.1.2.2), TS-0001 V3.22 9.6.8.
 *
 *   net   list of notificationEventType. 1 update, 2 delete, 3 child created, 4 child deleted; 5 to 8 are accepted but never happen
 *         (5 retrieve of a container without children, 6 AE trigger, 7 blocking update, 8 missing data: not done by this CSE).
 *         Absent means 1 (7.5.1.2.2 1.0). An update that adds 7 is 400-84 (7.4.8.2.3 Recv-6.4)
 *         6 and 7 are not combined with another net (400-88). The standard says so for 7, and the nct table below leaves no nct that 6 could
 *         share with another net
 *   om, md  operationMonitor and missingData are not accepted (501-8)
 *   crb cra ms us exb exa   m2m:timestamp
 *   sts szb  integer of 1 or more; stb sza  integer of 0 or more
 *   atr   list of attribute names; chty  list of child types, 400-85 when a type cannot be a child of the subscribed resource (Recv-6.5)
 *   fo    1 AND (default), 2 OR
 *   nct   1 all attributes, 2 modified attributes, 3 ResourceID, 4 Trigger Payload. The accepted value depends on net
 *         (TS-0001 V3.22 table 9.6.8-4): only 4 for net 6, only 2 for net 7, anything but 4 for the other net. Otherwise 400-86.
 *         The table allows 2 only for net 1 and 7, but 2 together with net 2 to 5 is accepted too (nCube subscribes with nct 2 and net 3).
 *         When it is not sent, the default of the table applies: 4 for net 6, 2 for net 7, 1 for the others (default_nct)
 *
 * A condition that is null counts as absent, and unknown keys are ignored. The entry (parse_body_format in mobius/http/request_body.js) turns only top-level attributes into strings, so both numbers and numeric strings are accepted here.
 */

var attr_defaults = require('./attr_defaults');
var et_rules = require('./et_rules');
var child_types = require('./child_types');
var modified_attrs = require('./modified_attrs');

var TIMESTAMPS = ['crb', 'cra', 'ms', 'us', 'exb', 'exa'];
var MIN_ONE = ['sts', 'szb'];        // positiveInteger
var MIN_ZERO = ['stb', 'sza'];       // nonNegativeInteger
var UNSUPPORTED = ['om', 'md'];
var NET_MAX = 8;
var NCT_MAX = 4;
// net values that accept a single nct, and that value (table 9.6.8-4); they are not combined with another net
var ONLY_NCT = { 6: 4, 7: 2 };

function is_object(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// A number when v is an integer (or its text), otherwise null
function int_of(v) {
    if (typeof v === 'number') { return Number.isSafeInteger(v) ? v : null; }
    if (typeof v === 'string' && /^\d+$/.test(v)) {
        var n = Number(v);
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}

function int_at_least(v, min) {
    var n = int_of(v);
    return n !== null && n >= min;
}

// A stored enc is JSON text. null when it is not an object
function parse(enc) {
    if (typeof enc === 'string') {
        try { enc = JSON.parse(enc); } catch (e) { return null; }
    }
    return is_object(enc) ? enc : null;
}

function has(enc, k) {
    return Object.prototype.hasOwnProperty.call(enc, k) && enc[k] != null;
}

// List shape: '400-83' when it is not an array, '400-71' for a null entry, '400-83' for a wrong entry
function check_list(v, each) {
    if (!Array.isArray(v)) { return '400-83'; }
    for (var i = 0; i < v.length; i++) {
        if (v[i] == null) { return '400-71'; }
        if (!each(v[i])) { return '400-83'; }
    }
    return null;
}

// Whether 6 or 7 is together with another net
function mixes_alone(net) {
    return net.some(function (n) { return ONLY_NCT[n] && net.some(function (m) { return m !== n; }); });
}

/** Shape check at the entry. null when it passes, otherwise the reason key. opts.update means an update. */
exports.check_enc = function (enc, opts) {
    if (!is_object(enc)) { return '400-82'; }

    for (var u = 0; u < UNSUPPORTED.length; u++) {
        if (has(enc, UNSUPPORTED[u])) { return '501-8'; }
    }

    if (has(enc, 'net')) {
        if (!Array.isArray(enc.net)) { return '400-10'; }
        for (var i = 0; i < enc.net.length; i++) {
            if (enc.net[i] == null) { return '400-71'; }
            var n = int_of(enc.net[i]);
            if (n === null || n < 1 || n > NET_MAX) { return '400-83'; }
            if (n === 7 && opts && opts.update) { return '400-84'; }
        }
        if (mixes_alone(enc.net.map(int_of))) { return '400-88'; }
    }

    for (var t = 0; t < TIMESTAMPS.length; t++) {
        if (has(enc, TIMESTAMPS[t]) && !et_rules.valid(enc[TIMESTAMPS[t]])) { return '400-83'; }
    }
    for (var a = 0; a < MIN_ONE.length; a++) {
        if (has(enc, MIN_ONE[a]) && !int_at_least(enc[MIN_ONE[a]], 1)) { return '400-83'; }
    }
    for (var b = 0; b < MIN_ZERO.length; b++) {
        if (has(enc, MIN_ZERO[b]) && !int_at_least(enc[MIN_ZERO[b]], 0)) { return '400-83'; }
    }

    var code;
    if (has(enc, 'atr')) {
        code = check_list(enc.atr, function (x) { return typeof x === 'string' && x !== ''; });
        if (code) { return code; }
    }
    if (has(enc, 'chty')) {
        code = check_list(enc.chty, function (x) { return int_at_least(x, 1); });
        if (code) { return code; }
    }
    if (has(enc, 'fo')) {
        var fo = int_of(enc.fo);
        if (fo !== 1 && fo !== 2) { return '400-83'; }
    }
    return null;
};

/** Whether every type in chty can be a child of the subscribed resource (parent_ty). Not checked when absent or empty. check_enc has already checked the shape; only the table is consulted here. */
exports.check_chty = function (enc, parent_ty) {
    var e = parse(enc);
    if (!e || !Array.isArray(e.chty)) { return null; }
    for (var i = 0; i < e.chty.length; i++) {
        if (!child_types.allowed(e.chty[i], parent_ty)) { return '400-85'; }
    }
    return null;
};

/** The net list as numbers: [1] when net is absent, null when it is not an array (unreadable). */
exports.net_of = function (enc) {
    if (enc == null) { return [1]; }
    var e = parse(enc);
    if (!e) { return null; }
    if (e.net == null) { return [1]; }
    if (!Array.isArray(e.net)) { return null; }
    return e.net.map(function (x) { return int_of(x); });
};

/**
 * Whether nct is 1 to 4 and allowed for the net: only 4 for 6, only 2 for 7, anything but 4 for the others. Absent or empty is not checked, because
 * the default (default_nct) fills it. With an enc that cannot be read, only 4 is refused.
 */
exports.check_nct = function (nct, enc) {
    if (nct == null || nct === '') { return null; }
    var n = int_of(nct);
    if (n === null || n < 1 || n > NCT_MAX) { return '400-86'; }
    var net = exports.net_of(enc) || [];
    if (n === 4 && !net.length) { return '400-86'; }
    var fits = net.every(function (e) { return ONLY_NCT[e] ? n === ONLY_NCT[e] : n !== 4; });
    return fits ? null : '400-86';
};

/**
 * Value for a subscription sent without nct: '4' for net 6, '2' for net 7, the value of attr_defaults ('1') for the others. Filling 1 for 6 or 7 would be
 * a combination made by the CSE that check_nct refuses at the next update.
 */
exports.default_nct = function (enc) {
    var only = ONLY_NCT[(exports.net_of(enc) || [])[0]];
    return only ? String(only) : attr_defaults.of('sub', 'nct');
};

// ── Notification decision (TS-0004 7.5.1.2.2 Step 1.0) ──
//
// The conditions and the resource attribute each one looks at. Times are compared to the second; the size is the cs of a cin (TS-0001 table 9.6.8-3).
var CONDITIONS = {
    crb: { attr: 'ct', ts: true, hit: function (r, v) { return r < v; } },
    cra: { attr: 'ct', ts: true, hit: function (r, v) { return r > v; } },
    ms:  { attr: 'lt', ts: true, hit: function (r, v) { return r > v; } },
    us:  { attr: 'lt', ts: true, hit: function (r, v) { return r < v; } },
    exb: { attr: 'et', ts: true, hit: function (r, v) { return r < v; } },
    exa: { attr: 'et', ts: true, hit: function (r, v) { return r > v; } },
    sts: { attr: 'st', hit: function (r, v) { return r < v; } },
    stb: { attr: 'st', hit: function (r, v) { return r > v; } },
    sza: { attr: 'cs', hit: function (r, v) { return r >= v; } },
    szb: { attr: 'cs', hit: function (r, v) { return r < v; } }
};

function value_of(spec, v) {
    return spec.ts ? et_rules.seconds(v) : int_of(v);
}

function int_list(v) {
    if (!Array.isArray(v)) { return null; }
    return v.map(int_of).filter(function (x) { return x !== null; });
}

/**
 * Whether an event matches the enc of a subscription.
 *
 * @param enc  the stored enc (JSON text or object). Absent is the same as net 1 only
 * @param ev   { net: the kind of event (1 to 4), res: the resource the conditions look at (the subscribed resource for net 1 and 2, the child for 3 and 4),
 *               updated: names of the updated attributes for net 1, null when unknown }
 *
 * An unreadable condition in a stored row counts as absent. When the resource has no value for a condition, or not in the right format, the condition is false (the size conditions match cin only).
 */
exports.matches = function (enc, ev) {
    var e = (enc == null) ? {} : parse(enc);
    if (!e) { return false; }
    var nets = exports.net_of(e);
    if (!nets || nets.indexOf(ev.net) === -1) { return false; }

    var res = ev.res || {};

    // chty: the type of the child, for child create and delete (3, 4)
    if (ev.net === 3 || ev.net === 4) {
        var chty = int_list(e.chty);
        if (chty && chty.length && chty.indexOf(int_of(res.ty)) === -1) { return false; }
    }

    // atr: the updated attributes, for an update (1). Not blocked when it is unknown what was updated
    if (ev.net === 1 && Array.isArray(e.atr) && e.atr.length && Array.isArray(ev.updated)) {
        var hit = e.atr.some(function (a) { return ev.updated.indexOf(a) !== -1; });
        if (!hit) { return false; }
    }

    // crb to szb: different conditions are combined by fo (1 AND, the default, or 2 OR). net, chty and atr are not part of that
    var results = [];
    Object.keys(CONDITIONS).forEach(function (k) {
        if (e[k] == null) { return; }
        var spec = CONDITIONS[k];
        var want = value_of(spec, e[k]);
        if (want === null) { return; }
        var got = value_of(spec, res[spec.attr]);
        results.push(got !== null && spec.hit(got, want));
    });
    if (!results.length) { return true; }
    return int_of(e.fo) === 2 ? results.indexOf(true) !== -1 : results.indexOf(false) === -1;
};

/**
 * What nct puts in the notification: 'all' (the whole resource), 'modified' (only the updated attributes), 'uri' (the resource URI), null (nothing is sent).
 *
 * nct 2 (modified attributes) belongs to an update (1) in the standard (TS-0001 table 9.6.8-4); other events carry the whole resource, because nCube subscribes with nct 2 and net 3 and reads nev.rep['m2m:cin']. nct 4 (Trigger Payload) belongs to net 6, which this CSE never raises.
 */
exports.content_of = function (nct, net) {
    var n = (nct == null || nct === '') ? 1 : int_of(nct);
    if (n === 1) { return 'all'; }
    if (n === 2) { return net === 1 ? 'modified' : 'all'; }
    if (n === 3) { return 'uri'; }
    return null;
};

/** The updated attributes: those in the update request (even with the same value), and those whose value changed or that are new (lt, st and so on). Attributes that are gone after the update are not listed, since a notification cannot express them as values. Values are compared as in modified_attrs. */
exports.updated_attrs = function (final, requested, before) {
    var has = Object.prototype.hasOwnProperty;
    var req = requested || {};
    var old = before || {};
    return Object.keys(final || {}).filter(function (k) {
        // An update always changes lt; with second resolution the value can be the same within one second (the same rule as modified_attrs.keys)
        return k === 'lt' || has.call(req, k) || !has.call(old, k) || !modified_attrs.same(final[k], old[k]);
    });
};

exports.int_of = int_of;
exports.parse = parse;
