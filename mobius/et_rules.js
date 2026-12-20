'use strict';
/**
 * Rules of expirationTime (et). Plain values in and out; knows neither the request nor the DB.
 *
 *   format  m2m:timestamp: YYYYMMDDThhmmss, optionally with a comma and 1 to 6 fraction digits. No time zone (UTC)
 *           (TS-0004 V3.11.2 6.3.3). Anything else is 400-80
 *   create  a past time is 400-27. Otherwise the value sent, or the default (20991231T235959) when none is sent
 *   update  a past time is 400-27. Otherwise the value sent, whether it is earlier or later than before
 *
 * The et of a parent and of its children are independent: a later et is not cut to the parent's (7.3.3.3), and an earlier one is not refused because a child expires later (7.3.3.4). Whether expired resources are kept or deleted is decided in the admin console. Extending the et of a container does not extend its cin.
 *
 * Times are compared to the second; fractions are ignored (6.3.3 allows that). This CSE does not delete expired resources by itself.
 */

var moment = require('moment');
var defaults = require('./defaults');

var TS = /^(\d{8}T\d{6})(,\d{1,6})?$/;

// The part up to the seconds, or null when the format is wrong
function seconds(et) {
    if (typeof et !== 'string') { return null; }
    var m = TS.exec(et);
    if (!m) { return null; }
    return moment.utc(m[1], 'YYYYMMDDTHHmmss', true).isValid() ? m[1] : null;
}

exports.valid = function (et) {
    return seconds(et) !== null;
};

// The part up to the seconds ('YYYYMMDDThhmmss'): comparing two of them as strings is comparing times. null when the format is wrong. The time conditions of a subscription enc (mobius/sub_enc.js) use it too.
exports.seconds = seconds;

exports.now = function () {
    return moment().utc().format('YYYYMMDDTHHmmss');
};

function given(et) {
    return et !== undefined && et !== null && et !== '';
}

// Format and past time: the reason code when wrong, null when fine
function check(et, now) {
    var s = seconds(et);
    if (s === null) { return '400-80'; }
    if (s < now) { return '400-27'; }
    return null;
}

/**
 * @param et   et of the body (undefined, null or '' when absent)
 * @param now  the current time (for tests); the current UTC time when absent
 * @returns {{code: string}|{et: string}}
 */
exports.for_create = function (et, now) {
    if (!given(et)) {
        return { et: defaults.DEFAULT_ET };
    }
    var code = check(et, now || exports.now());
    return code ? { code: code } : { et: et };
};

/**
 * @param et   et of the body (the caller has already replaced null with the default)
 * @param now  the current time (for tests); the current UTC time when absent
 * @returns {{code: string}|{et: string}}
 */
exports.for_update = function (et, now) {
    var code = check(et, now || exports.now());
    return code ? { code: code } : { et: et };
};
