'use strict';
// AE links and link requests: an account and an AE are bound by aei (= lookup.sri).
//
// An ordinary user cannot link directly. The user files a request and an administrator's approval creates the link (via 'request').
// An AE the user creates is linked at once (via 'create'), and an administrator can also assign it directly (via 'admin').
// An aei has exactly one owning account (PK). Errors carry err.code and err.status.

var moment = require('moment');
var db = require('../db');
var db_sql = require('../sql_action');
var ownership = require('./ownership');
var accounts = require('./accounts');
var cse_mod = require('./cse');

var MEMO_MAX = 500;
exports.MEMO_MAX = MEMO_MAX;

function now() { return moment().utc().format('YYYYMMDDTHHmmss'); }

function coded(code, status) {
    var e = new Error(code);
    e.code = code;
    e.status = status;
    return e;
}
exports.coded = coded;

var is_duplicate = require('../db/errors').isDuplicateKey;

// Turns db.transaction's failure convention (cb(true, error)) into cb(error). An error raised by the body is passed through as is.
function unwrap(err, res) {
    if (err === true) { return (res instanceof Error) ? res : Object.assign(new Error((res && res.message) || 'transaction failed'), res || {}); }
    return err;
}

// An aei equal to superUser or adminOrigin cannot be linked: the Origin of the user path must never become the superuser.
// It blocks as widely as 7579's superuser check (security.js: from == su || from == '/' + su). Header values
// arrive with surrounding whitespace trimmed, so the comparison trims too. The same holds for cseOrigin.
exports.blocked_aei = function (aei, ctx) {
    var c = ctx || {};
    var a = (typeof aei === 'string') ? aei.trim() : aei;
    return [c.superUser, c.cseOrigin].some(function (s) {
        if (!s || typeof s !== 'string') { return false; }
        var t = s.trim();
        return t !== '' && (a === t || a === '/' + t);
    });
};

// Masks superuser and adminOrigin values in user and admin output, as widely as blocked_aei (trim, value, '/' + value).
// A blocked value becomes '(reserved)', anything else is returned as is. A non-string is returned unchanged.
exports.RESERVED_MASK = '(reserved)';
exports.mask_origin = function (v, ctx) {
    return exports.blocked_aei(v, ctx) ? exports.RESERVED_MASK : v;
};

// Decides the address to send to 7579: the structured path, without a query, when it can be used as is; otherwise (characters outside ASCII, '?', '#', '%')
// the unstructured address built from the row's sri. null when there is no row or the sri cannot be used either (the caller rejects with 400).
// callback(err, address|null)
exports.address_of = function (conn, ri, callback) {
    var direct = cse_mod.address(ri, null);
    if (direct) { return callback(null, direct); }
    db_sql.select_lookup(conn, ri, function (err, rows) {
        if (err) { return callback(err); }
        callback(null, cse_mod.address(ri, rows && rows.length ? rows[0].sri : null));
    });
};

// Shape of an aei the user types: printable ASCII only (no spaces or control characters, as it goes into a header value as is),
// and no leading '/', which would clash with SP-relative notation. Length up to 45.
exports.valid_aei_shape = function (aei) {
    return typeof aei === 'string' && aei.length >= 1 && aei.length <= 45 && /^[\x21-\x7e]+$/.test(aei) && aei.charAt(0) !== '/';
};

// The account's AE quota; the default when the column is empty or negative
exports.quota_of = function (account) {
    var quota = Number(account && account.ae_quota);
    return (quota >= 0) ? quota : accounts.DEFAULT_QUOTA;
};

// links + pending requests
exports.usage = function (conn, aid, callback) {
    db_sql.select_console_links_by_aid(conn, aid, function (err, links) {
        if (err) { return callback(err); }
        db_sql.select_console_link_requests_by_aid(conn, aid, { status: 'pending' }, function (err2, reqs) {
            if (err2) { return callback(err2); }
            callback(null, links.length + reqs.length);
        });
    });
};

exports.request_link = function (conn, account, aei, memo, ctx, callback) {
    if (typeof aei !== 'string' || aei === '' || aei.length > 45) { return callback(coded('NO_AE', 404)); }
    if (exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    var m = (memo === undefined || memo === null) ? '' : memo;
    if (typeof m !== 'string') { return callback(coded('MEMO_TOO_LONG', 400)); }
    if (m.length > MEMO_MAX) { return callback(coded('MEMO_TOO_LONG', 400)); }
    if (/[\u{10000}-\u{10FFFF}]/u.test(m)) { return callback(coded('MEMO_CHARSET', 400)); }
    db_sql.select_ae_rows_by_aei(conn, [aei], function (err, rows) {
        if (err) { return callback(err); }
        if (!rows.length) { return callback(coded('NO_AE', 404)); }
        db_sql.select_console_link(conn, aei, function (err2, link) {
            if (err2) { return callback(err2); }
            if (link) { return callback(coded('ALREADY_LINKED', 409)); }
            db_sql.select_console_link_requests_by_aid(conn, account.aid, { status: 'pending' }, function (err3, mine) {
                if (err3) { return callback(err3); }
                if (mine.some(function (r) { return r.aei === aei; })) { return callback(coded('ALREADY_REQUESTED', 409)); }
                db_sql.select_console_links_by_aid(conn, account.aid, function (err4, links) {
                    if (err4) { return callback(err4); }
                    if (links.length + mine.length >= exports.quota_of(account)) { return callback(coded('QUOTA', 409)); }
                    db_sql.insert_console_link_request(conn, {
                        aid: account.aid, aei: aei, memo: m, status: 'pending', requested_at: now(), decided_at: null, decided_by: null
                    }, callback);
                });
            });
        });
    });
};

// Approval: inserting the link, marking the request approved and rejecting other pending requests for the same aei are one transaction.
// If the aei is already linked, it is 409 ALREADY_LINKED and the request stays pending (the administrator decides whether to reject it).
exports.approve = function (conn, rid, admin, callback) {
    var aei = null;
    db.transaction(conn, function (c, finish) {
        db_sql.select_console_link_request(c, rid, function (err, req) {
            if (err) { return finish(err); }
            if (!req) { return finish(coded('NO_REQUEST', 404)); }
            if (req.status !== 'pending') { return finish(coded('NOT_PENDING', 409)); }
            aei = req.aei;
            var at = now();
            db_sql.insert_console_link(c, { aei: req.aei, aid: req.aid, via: 'request', linked_at: at }, function (err2) {
                if (err2) { return finish(is_duplicate(err2) ? coded('ALREADY_LINKED', 409) : err2); }
                db_sql.update_console_link_request(c, rid, { status: 'approved', decided_at: at, decided_by: admin.aid }, function (err3) {
                    if (err3) { return finish(err3); }
                    db_sql.reject_other_link_requests(c, req.aei, rid, admin.aid, at, function (err4) {
                        finish(err4 || null);
                    });
                });
            });
        });
    }, function (err, res) {
        if (err) { return callback(unwrap(err, res)); }
        callback(null, aei);
    });
};

exports.reject = function (conn, rid, admin, callback) {
    db_sql.select_console_link_request(conn, rid, function (err, req) {
        if (err) { return callback(err); }
        if (!req) { return callback(coded('NO_REQUEST', 404)); }
        if (req.status !== 'pending') { return callback(coded('NOT_PENDING', 409)); }
        db_sql.update_console_link_request(conn, rid, { status: 'rejected', decided_at: now(), decided_by: admin.aid }, function (err2) {
            callback(err2 || null, req.aei);
        });
    });
};

// Right after the user creates an AE: link it at once (via 'create'). 409 ALREADY_LINKED if it is already linked.
exports.link_created = function (conn, aid, aei, ctx, callback) {
    if (exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    db_sql.insert_console_link(conn, { aei: aei, aid: aid, via: 'create', linked_at: now() }, function (err) {
        if (err) { return callback(is_duplicate(err) ? coded('ALREADY_LINKED', 409) : err); }
        callback(null);
    });
};

// Assigned directly by an administrator (via 'admin'). A null aid removes the link. If another account owns it, it moves.
exports.set_owner = function (conn, aei, aid, ctx, callback) {
    if (aid !== null && aid !== undefined && exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    db.transaction(conn, function (c, finish) {
        db_sql.delete_console_link(c, aei, function (err) {
            if (err) { return finish(err); }
            if (aid === null || aid === undefined) { return finish(null); }
            db_sql.insert_console_link(c, { aei: aei, aid: aid, via: 'admin', linked_at: now() }, function (err2) {
                finish(err2 ? (is_duplicate(err2) ? coded('ALREADY_LINKED', 409) : err2) : null);
            });
        });
    }, function (err, res) {
        if (err) { return callback(unwrap(err, res)); }
        callback(null);
    });
};

// Ownership check in front of every read and write of the user path. The owning AE of the target ri must be among the account's links.
// It does not distinguish someone else's resource from a missing one: both are 404 NOT_FOUND.
exports.owner_check = function (conn, account, ri, ctx, callback) {
    db_sql.select_ancestor_rows(conn, ri, function (err, rows) {
        if (err) { return callback(err); }
        var ae = ownership.owning_ae(rows, ri);
        if (!ae || !ae.sri || exports.blocked_aei(ae.sri, ctx)) { return callback(coded('NOT_FOUND', 404)); }
        db_sql.select_console_link(conn, ae.sri, function (err2, link) {
            if (err2) { return callback(err2); }
            if (!link || Number(link.aid) !== Number(account.aid)) { return callback(coded('NOT_FOUND', 404)); }
            callback(null, { ae: ae, aei: ae.sri });
        });
    });
};
