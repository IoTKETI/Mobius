/** Reads the poa column stored in the database as an array. poa is a JSON string in the database; missing or null values mean an empty list. */
var url = require('url');

/**
 * Reads the poa column stored in the database as an array. poa is a JSON string in the database; missing or null values mean an empty list.
 * @param {*} raw        poa value read from the database
 * @param {string} where location for the log line
 * @returns {Array|null} the usable values (readable); null when the value cannot be read (the caller treats it as an error)
 */
exports.parse = function (raw, where) {
    if (Array.isArray(raw)) {
        return usable(raw, where);   // some backends already return an array
    }
    if (raw == null || raw === '') {
        return [];                // unset: same as an empty list
    }

    var parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (e) {
        console.error('[poa] poa 를 읽을 수 없다 (' + where + '): ' + e.message);
        return null;
    }

    if (parsed === null) {
        return [];                // the string "null" was stored
    }
    if (!Array.isArray(parsed)) {
        console.error('[poa] poa 가 배열이 아니다 (' + where + ')');
        return null;
    }
    return usable(parsed, where);
};

/**
 * Parses an address; null when it cannot be read. url.parse throws on values that are not strings and on some strings ('http://[abc', a host with NUL).
 * Most callers run inside a DB callback, where a throw ends the worker.
 */
exports.parse_url = function (s) {
    if (typeof s !== 'string') { return null; }
    try { return url.parse(s); }
    catch (e) { return null; }
};

// Whether a request can be sent to this value: it can be read and its port is not above 65535 (http.request throws on that). Values without a scheme
// (resource IDs) pass too. The entry (mobius/http/request_body.js) checks nu and poa with this (400-89).
exports.readable = function (s) {
    var u = exports.parse_url(s);
    return u !== null && !(Number(u.port) > 65535);
};

// Drops entries that cannot be used: the entry check refuses them, but rows stored before it may still hold one.
function usable(list, where) {
    var out = list.filter(exports.readable);
    if (out.length === list.length) { return list; }
    console.error('[poa] 주소로 읽을 수 없는 poa ' + (list.length - out.length) + '개를 건너뛴다 (' + where + ')');
    return out;
}
