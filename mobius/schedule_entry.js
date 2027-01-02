'use strict';
/**
 * m2m:scheduleEntry, TS-0004 V3.11.2 7.4.9.1 table 7.4.9.1-4; used by the accessControlWindow (actw) of an ACP.
 *
 *   second (0-59) minute (0-59) hour (0-23) day (1-31) month (1-12) weekday (0-6, 0 is Sunday) year (2000-9999): 7 fields, compared in UTC.
 *   A field is '*', an element, or a comma-separated list of elements. An element is a number, a range (a-b), or a range with a step (a-b/n).
 *   A step after '*' also works: every n from the lowest value of the field.
 *
 * Six fields (no year) are read too, because ACPs stored by 3.x have that form; the year is then unrestricted. The check (acp.validate_privileges) and the evaluation (security.actw_matches) use the same parse.
 */
var MIN = [0, 0, 0, 1, 1, 0, 2000];
var MAX = [59, 59, 23, 31, 12, 6, 9999];

// One field to a list of [lo, hi, step], or null when it is wrong
function parse_field(text, d) {
    var out = [];
    var items = text.split(',');
    for (var i = 0; i < items.length; i++) {
        var m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(items[i]);
        if (!m) { return null; }
        var lo, hi;
        if (m[1] === '*') { lo = MIN[d]; hi = MAX[d]; }
        else {
            lo = Number(m[2]);
            hi = m[3] !== undefined ? Number(m[3]) : (m[4] !== undefined ? MAX[d] : lo);
        }
        var step = m[4] !== undefined ? Number(m[4]) : 1;
        if (lo < MIN[d] || hi > MAX[d] || lo > hi || step < 1) { return null; }
        out.push([lo, hi, step]);
    }
    return out;
}

/** @returns the [lo, hi, step] lists of the 7 fields, or null when the format is wrong */
exports.parse = function (entry) {
    // Only a string is a window: String() throws on {"toString":1}
    if (typeof entry !== 'string') { return null; }
    var parts = entry.trim().split(/\s+/);
    if (parts.length === 6) { parts.push('*'); }
    if (parts.length !== 7) { return null; }
    var fields = [];
    for (var d = 0; d < 7; d++) {
        var f = parse_field(parts[d], d);
        if (!f) { return null; }
        fields.push(f);
    }
    return fields;
};

/** @param now  [second, minute, hour, day, month, weekday, year] in UTC */
exports.matches = function (entry, now) {
    var fields = exports.parse(entry);
    if (!fields) { return false; }
    for (var d = 0; d < 7; d++) {
        var v = Number(now[d]);
        var hit = fields[d].some(function (r) { return v >= r[0] && v <= r[1] && (v - r[0]) % r[2] === 0; });
        if (!hit) { return false; }
    }
    return true;
};
