'use strict';
/**
 * Attributes to keep in the response for rcn 9 (modified attributes). Plain values in and out; knows neither the request nor the DB.
 *
 * TS-0001 V3.22.0 8.1.2 Result Content: only attributes that were not in the request content and were added, changed or deleted, and attributes that got a value other than the requested one. Valid for create and update only (route_gate accepts it only there).
 *
 *   create  every attribute that was not requested was added by the CSE (ri, ct, et and others). A requested one only when its value differs (an acpi turned into its ri form)
 *   update  an attribute that was not requested only when it differs from before (lt, st). A requested one only when its value differs (et: null became the default)
 *
 * Values are compared in their internal form. The entry turns numbers and booleans into strings before storing, so primitives are compared as strings: 10 and "10" are the same value. Lists and objects are compared as JSON. Deleted attributes are not returned, because a response cannot express them as a value.
 *
 * @param final      the resource after the operation (with 'no value' markers removed as in a response)
 * @param requested  the resource part of the request content, copied before the operation changes it
 * @param before     copy of the resource before the update, or null for a create
 * @returns {string[]}  names of the attributes to keep
 */
function same(a, b) {
    var pa = a === null || typeof a !== 'object';
    var pb = b === null || typeof b !== 'object';
    if (pa && pb) {
        if (a === null || a === undefined || b === null || b === undefined) { return a === b; }
        return String(a) === String(b);
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

// The updated attributes of a notification (updated_attrs in mobius/sub_enc.js) use the same comparison
exports.same = same;

exports.keys = function (final, requested, before) {
    var has = Object.prototype.hasOwnProperty;
    requested = requested || {};
    return Object.keys(final || {}).filter(function (k) {
        if (has.call(requested, k)) {
            return !same(final[k], requested[k]);
        }
        if (!before) {
            return true;
        }
        // An update always changes lt. Its resolution is one second, so an update within the same second has the same value
        if (k === 'lt') {
            return true;
        }
        return !has.call(before, k) || !same(final[k], before[k]);
    });
};

// A copy taken before the operation changes the body. The entry parsed the body as JSON, so it holds nothing JSON cannot carry.
exports.snapshot = function (obj) {
    return obj ? JSON.parse(JSON.stringify(obj)) : obj;
};
