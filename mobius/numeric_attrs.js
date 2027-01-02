'use strict';
/**
 * Entry checks for numeric and boolean attributes, called by parse_body_format in app.js.
 *
 * The numeric targets are the attributes the response turns back into numbers (responder.typeCheckAction) that a client can send in a create or update body. The boolean targets (BOOLEAN) follow the same rule: every attribute the response turns into a boolean that a client can send (ae/csr rr, cnt disr, sub ln, the mgmtObj booleans). grp mtv is filled by the CSE and is not a target.
 *
 * Checking at the entry keeps both backends the same: SQLite stores any value, while MySQL rejects a non-numeric value in an integer column with a 500.
 *
 * The entry (make_short_nametype) has already turned numbers and booleans into strings, so the check is "a string that spells a non-negative integer". 1.5, -1, true, "abc", objects and arrays are 400-73.
 *
 * An empty string means "no value" (the same rule as responder.is_no_value) and is replaced by null, so it takes the null path: the default for an optional attribute on create, 400-26 for a mandatory one, and resource.null_on_update on update.
 *
 * The upper bound is what the storage column accepts:
 *   mia            cnt.mia int unsigned
 *   the rest       2^53-1, which fits both bigint unsigned (mni, mbs) and varchar(45)
 * Ranges (enumerations such as mt or nct) are not checked.
 */
var attr_lists = require('./attr_lists');

var MAX_SAFE = 9007199254740991;
var LIMIT = { mia: 4294967295 };

// The hd_* (home domain moduleclass) attributes at the end are turned back with parseInt in the response. Battery level, brightness, colour saturation and RGB cannot be negative, so the same rule applies; ranges such as 0 to 100 are not checked. sst is the sessionState of mms (46): 1 OFFLINE, 2 ONLINE. The Release 3 integers are ae regs, csr trn and mtcc, lcp lit, gec and luec; the range of an enumeration is not checked.
var NUMERIC = ['mni', 'mbs', 'mia', 'mnm', 'mt', 'csy', 'nct', 'exc', 'los', 'cst', 'mgd', 'btl', 'bts',
               'psn', 'pn', 'nsp', 'nec', 'sst',
               'regs', 'trn', 'mtcc', 'lit', 'gec', 'luec',
               'lvl', 'colSn', 'red', 'green', 'blue', 'brigs'];

// Real-valued attributes: hd_tempe curT0 (temperature, which may be negative or fractional), turned back with parseFloat. Only finite numbers and strings that spell one (exponent notation included) are accepted, otherwise 400-78. The string is stored as sent, so its length must fit the column (fcnt.curT0 varchar(45)).
var FLOAT = ['curT0'];
var FLOAT_MAX_LEN = 45;
var FLOAT_TEXT = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

// Boolean attributes: only true, false and the strings "true" and "false" (the entry has already turned booleans into strings). Other values (1, "yes", objects) are 400-76; an empty string becomes null as for numbers. ae rr is mandatory, so an empty string is 400-26 on create and 400-72 on update. trps and tren (ae, csr), rlkl (lcp) and vlde (smd) are from Release 3.
var BOOLEAN = ['rr', 'disr', 'ln', 'ud', 'att', 'cus', 'ena', 'dis', 'rbo', 'far',
               'trps', 'tren', 'rlkl', 'vlde',
               'lock', 'powerSe', 'sus'];

// Only attributes in that type's create or update lists are checked. The same name may not be numeric in another type, and attributes missing from the lists (filled by the CSE, such as cni or ty) are rejected later.
function settable(rootnm, attr) {
    var lists = [attr_lists.create_m_attr_list, attr_lists.create_opt_attr_list,
                 attr_lists.update_m_attr_list, attr_lists.update_opt_attr_list];
    for (var i = 0; i < lists.length; i++) {
        if ((lists[i][rootnm] || []).indexOf(attr) !== -1) {
            return true;
        }
    }
    return false;
}

function within(digits, max) {
    var s = digits.replace(/^0+(?=\d)/, '');
    return s.length <= 16 && Number(s) <= max;
}

function is_count(v, max) {
    if (typeof v === 'number') {
        return Number.isInteger(v) && v >= 0 && v <= max;
    }
    return typeof v === 'string' && /^[0-9]+$/.test(v) && within(v, max);
}

function is_bool(v) {
    return v === true || v === false || v === 'true' || v === 'false';
}

function is_real(v) {
    if (typeof v === 'number') {
        return Number.isFinite(v);
    }
    return typeof v === 'string' && v.length <= FLOAT_MAX_LEN && FLOAT_TEXT.test(v) && Number.isFinite(Number(v));
}

/** body is the inner body without its prefix (request.bodyObj[rootnm]). Empty strings are replaced by null in place. Returns null when valid, '400-73' for a bad integer, '400-76' for a bad boolean, '400-78' for a bad real number. */
function check(rootnm, body) {
    if (body === null || typeof body !== 'object') {
        return null;
    }
    for (var attr in body) {
        if (!Object.prototype.hasOwnProperty.call(body, attr) || !settable(rootnm, attr)) {
            continue;
        }
        var numeric = NUMERIC.indexOf(attr) !== -1;
        var real = FLOAT.indexOf(attr) !== -1;
        if (!numeric && !real && BOOLEAN.indexOf(attr) === -1) {
            continue;
        }
        var v = body[attr];
        if (v === null || v === undefined) {
            continue;
        }
        if (v === '') {
            body[attr] = null;
            continue;
        }
        if (numeric) {
            if (!is_count(v, LIMIT[attr] || MAX_SAFE)) {
                return '400-73';
            }
        }
        else if (real) {
            if (!is_real(v)) {
                return '400-78';
            }
        }
        else if (!is_bool(v)) {
            return '400-76';
        }
    }
    return null;
}

exports.check = check;
exports.NUMERIC = NUMERIC;
exports.BOOLEAN = BOOLEAN;
exports.FLOAT = FLOAT;
exports.FLOAT_MAX_LEN = FLOAT_MAX_LEN;
exports.LIMIT = LIMIT;
exports.MAX_SAFE = MAX_SAFE;
