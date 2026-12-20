'use strict';
/**
 * Checks the numeric conditions of filterCriteria; a bad value is 400-87 (4000 BAD_REQUEST).
 *
 * The types are from TS-0004 V3.11.2 table 6.3.5.8-1: sts, szb and lvl are positiveInteger (1 or more), stb, sza and lim nonNegativeInteger (0 or more). ofst is positiveInteger in the standard, but 0 is accepted because clients send ofst=0.
 *
 * check_xm2m_headers in app.js calls it whatever fu is. A value that passes is used as before (discovery goes through sanitize_discovery_query in sql_action). Other conditions such as dates, names and labels are not checked here.
 */

var MIN = { sts: 1, szb: 1, lvl: 1, stb: 0, sza: 0, lim: 0, ofst: 0 };

/**
 * @param {Object} query  request.query
 * @returns {string|null} the reason key ('400-87') or null
 */
function check(query) {
    if (!query || typeof query !== 'object') {
        return null;
    }
    var keys = Object.keys(MIN);
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!Object.prototype.hasOwnProperty.call(query, k)) {
            continue;
        }
        var v = query[k];
        if ((typeof v !== 'string' && typeof v !== 'number') || !/^[0-9]+$/.test(String(v))) {
            return '400-87';
        }
        if (Number(v) < MIN[k]) {
            return '400-87';
        }
    }
    return null;
}

exports.check = check;
exports.MIN = MIN;
