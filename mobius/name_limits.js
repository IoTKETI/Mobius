'use strict';
// Length limits for rn, structured path and caller-supplied AE-ID at creation time.
//
// oneM2M defines no maximum; these are this CSE's storage widths (lookup.rn / lookup.ri / lookup.sri are varchar(200)). Values over the limit are rejected with 400-68/400-69/400-70; reason.js builds the messages from these constants. An AE-ID is also bound by the creator column (see CREATOR_MAX). The AE-ID format (S/C prefix) is not checked.

var RN_MAX = 200;
var PATH_MAX = 200;

// ── Creator (cr) ──
// Creating a resource stores X-M2M-Origin in cr, which is varchar(45) in every table of the schema. An AE-ID has the same limit, because an AE creates its children under its own AE-ID.
var CREATOR_MAX = 45;
var ID_MAX = CREATOR_MAX;

// Returns a reason code when a limit is exceeded, else null. When both exceed, the name wins.
function check(rn, ri) {
    if (typeof rn === 'string' && rn.length > RN_MAX) { return '400-68'; }
    if (typeof ri === 'string' && ri.length > PATH_MAX) { return '400-69'; }
    return null;
}

// Caller-supplied AE-ID: length only.
function check_id(aei) {
    if (typeof aei === 'string' && aei.length > ID_MAX) { return '400-70'; }
    return null;
}

// Creator: cr of the resource to create. An unregistered originator may create too when an ACP allows it (acor 'all' and the like).
function check_creator(cr) {
    if (typeof cr === 'string' && cr.length > CREATOR_MAX) { return '400-75'; }
    return null;
}

// ── Stored widths ──
// ae nl/csz/srv and csr nl/srv are stored in varchar(45) columns. A longer value would fail in MySQL strict mode, so it is rejected with 400 at the entry. Lists are stored as JSON text, so that length is measured. The values are the widths in mobiusdb.sql. The soi of mms (sessionOriginatorID, m2m:ID) has the width of the identifier columns (200).
var STORED = {
    ae:  { nl: 45, csz: 45, srv: 45 },
    csr: { nl: 45, srv: 45 },
    mms: { soi: 200 }
};
// Attributes stored as plain strings; the others are stored as JSON.stringify output (sql_action insert/update).
var STORED_AS_TEXT = { nl: true, soi: true };

function stored_text(attr, v) {
    return (STORED_AS_TEXT[attr] && typeof v === 'string') ? v : JSON.stringify(v);
}

// Checks one body root (for example body['ae']): '400-74' when a value is too wide, otherwise null. null is an update's "delete" and is not checked.
function check_stored(rootnm, body) {
    var own = Object.prototype.hasOwnProperty;
    if (!own.call(STORED, rootnm) || body === null || typeof body !== 'object') { return null; }
    var widths = STORED[rootnm];
    for (var attr in widths) {
        if (own.call(widths, attr) && own.call(body, attr) && body[attr] !== null && body[attr] !== undefined) {
            if (String(stored_text(attr, body[attr])).length > widths[attr]) { return '400-74'; }
        }
    }
    return null;
}

// For the reason message: "ae.nl 45, ae.csz 45, ..."
function stored_summary() {
    return Object.keys(STORED).map(function (t) {
        return Object.keys(STORED[t]).map(function (a) { return t + '.' + a + ' ' + STORED[t][a]; }).join(', ');
    }).join(', ');
}

module.exports = {
    RN_MAX: RN_MAX,
    PATH_MAX: PATH_MAX,
    ID_MAX: ID_MAX,
    CREATOR_MAX: CREATOR_MAX,
    STORED: STORED,
    check: check,
    check_id: check_id,
    check_creator: check_creator,
    check_stored: check_stored,
    stored_summary: stored_summary
};
