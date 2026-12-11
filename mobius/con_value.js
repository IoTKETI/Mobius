'use strict';
/**
 * Type of a cin con: recorded when stored, restored when read.
 *
 * A oneM2M con can hold any type, but the cin.con column is a string, so without a record of the type 0 and "0", or true and "true", cannot be told apart. cin.con_type holds one letter:
 *
 *   s  string           as is
 *   n  number           JSON number
 *   b  boolean          "true" / "false"
 *   j  object, array    JSON
 *   (none)              row stored before cin.con_type existed; read as before (JSON-shaped text becomes an object, anything else a string)
 *
 * Old rows are not rewritten: a "0" sent as a string and a 0 sent as a number were stored the same way.
 *
 * A JSON-shaped string ('{"a":1}') is taken as an object, except "null", which stays a string so the mandatory con does not disappear from the response.
 *
 * Until the cin.con_type column exists, global.cin_has_con_type is false (a data switch set by db_bootstrap): the entry converts numbers and booleans to strings and insert_cin does not write con_type, so the code also runs on a DB without the column.
 */

// A JSON-shaped string becomes an object or array; anything else is returned as is. Strings that parse to something other than an object or array ("null", "1") stay strings.
function normalize(v) {
    if (typeof v !== 'string') {
        return v;
    }
    var parsed;
    try {
        parsed = JSON.parse(v);
    }
    catch (e) {
        return v;
    }
    return (parsed !== null && typeof parsed === 'object') ? parsed : v;
}

// The string to store and its type letter.
function encode(v) {
    if (typeof v === 'string') {
        return { text: v, type: 's' };
    }
    if (typeof v === 'number') {
        return { text: JSON.stringify(v), type: 'n' };
    }
    if (typeof v === 'boolean') {
        return { text: String(v), type: 'b' };
    }
    return { text: JSON.stringify(v), type: 'j' };
}

// Restores a stored string according to its type letter. A value that is not a string is returned as is, so calling it twice on a row changes nothing.
function decode(text, type) {
    if (typeof text !== 'string') {
        return text;
    }
    if (type === 's') {
        return text;
    }
    if (type === 'n') {
        var n = Number(text);
        return (text !== '' && isFinite(n)) ? n : text;
    }
    if (type === 'b') {
        return (text === 'true') ? true : ((text === 'false') ? false : text);
    }
    if (type === 'j') {
        try {
            return JSON.parse(text);
        }
        catch (e) {
            return text;
        }
    }
    return normalize(text);
}

exports.normalize = normalize;
exports.encode = encode;
exports.decode = decode;
