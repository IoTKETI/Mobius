// console: queries on the console tables (console_account and the others), used by the management process.
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Callbacks are callback(err, result); err is the adapter's normalised error (code DUPLICATE_KEY and so on).

// Other functions of the same module are called through _this (see the header of sql_action.js).
var _this = require('../sql_action');

var facade = require('../db');

// Columns update_console_account may change; aid and the creation time never change (renaming an account changes only login)
var UPDATABLE = ['login', 'pw_hash', 'role', 'status', 'must_change', 'ae_quota', 'last_login'];

// Unwraps facade.run's failure convention (cb(true, error)) into cb(error).
function wrap(callback, pick) {
    return function (err, res) {
        if (err) { return callback(res && typeof res === 'object' ? res : new Error(String(res))); }
        callback(null, pick ? pick(res) : undefined);
    };
}

exports.insert_console_account = function (connection, row, callback) {
    facade.run(facade.k('console_account').insert(row), connection, wrap(callback, function (res) {
        return res && res.insertId !== undefined ? Number(res.insertId) : undefined;
    }));
};

exports.select_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.select_console_account_by_login = function (connection, login, callback) {
    facade.run(facade.k('console_account').where({ login: login }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.update_console_account = function (connection, aid, fields, callback) {
    var set = {};
    var bad = null;
    Object.keys(fields || {}).forEach(function (k) {
        if (UPDATABLE.indexOf(k) < 0) { bad = k; return; }
        set[k] = fields[k];
    });
    if (bad !== null) { return callback(new Error('update_console_account: 바꿀 수 없는 컬럼 ' + bad)); }
    if (Object.keys(set).length === 0) { return callback(null); }
    facade.run(facade.k('console_account').where({ aid: aid }).update(set), connection, wrap(callback));
};

// Deletes only the account row; the caller decides about its links (console_ae_link) and requests.
exports.delete_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).del(), connection, wrap(callback));
};

// Number of active administrators. With opts.settled, counts only administrators who have changed their password at least once (must_change = 0).
exports.count_console_admins = function (connection, opts, callback) {
    var qb = facade.k('console_account').where({ role: 'admin', status: 'active' });
    if (opts && opts.settled) { qb = qb.where({ must_change: 0 }); }
    facade.run(qb.count({ n: '*' }), connection, wrap(callback, function (rows) {
        return rows && rows.length ? Number(rows[0].n) : 0;
    }));
};

var moment = require('moment');
var LOG_LIST_MAX = 200;

// One console log line. A failure is only logged and not reported to the caller (as with insert_acp_audit):
// a missing log line must not block login or signup.
exports.insert_console_log = function (connection, entry, callback) {
    var cb = callback || function () {};
    var e = entry || {};
    var row = {
        at: moment().utc().format('YYYYMMDDTHHmmss'),
        aid: (e.aid === undefined || e.aid === null) ? null : e.aid,
        login: String(e.login === undefined ? '' : e.login),
        role: String(e.role === undefined ? '' : e.role),
        action: String(e.action === undefined ? '' : e.action),
        target: String(e.target === undefined ? '' : e.target),
        result: String(e.result === undefined ? '' : e.result)
    };
    facade.run(facade.k('console_log').insert(row), connection, function (err, res) {
        if (err) {
            console.error('[console_log] 기록을 남기지 못했다 (' + row.action + '): ' + ((res && res.message) || ''));
        }
        cb(null);
    });
};

/**
 * @param opts { beforeId=null, limit=50 (max 200) }
 * @returns callback(null, { rows, more, nextId })
 */
exports.select_console_log = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 50, 1), LOG_LIST_MAX);
    var qb = facade.k('console_log').orderBy('lid', 'desc').limit(limit + 1);
    // Newest first, so the cursor means 'lid smaller than this'.
    if (o.beforeId) { qb = qb.where('lid', '<', o.beforeId); }
    facade.run(qb, connection, wrap(callback, function (rows) {
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        return { rows: rows, more: more, nextId: rows.length ? rows[rows.length - 1].lid : null };
    }));
};

// Full list with the number of linked AEs (ae_count)
exports.select_console_accounts = function (connection, callback) {
    var qb = facade.k('console_account as a')
        .select('a.*', facade.raw('(select count(*) from console_ae_link l where l.aid = a.aid) as ae_count'))
        .orderBy('a.aid', 'asc');
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

// ── Ownership checks (used by ownership.js) ──────────────────────────────────────

// Reads every prefix of ri cut at each `/` (itself included) in one query. Columns: ri, pi, ty, sri.
exports.select_ancestor_rows = function (connection, ri, callback) {
    var paths = require('../manage/ownership').ancestor_paths(ri);
    if (paths.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'pi', 'ty', 'sri').whereIn('ri', paths), connection,
        wrap(callback, function (rows) { return rows || []; }));
};

// Reads AE rows by aei (= lookup.sri).
exports.select_ae_rows_by_aei = function (connection, aeis, callback) {
    if (!aeis || aeis.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'rn', 'sri', 'lbl', 'ct', 'lt', 'et', 'acpi').where({ ty: 2 }).whereIn('sri', aeis),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// Every AE row, for the administrator's AE list. The admin process filters and sorts in memory.
// lookup ty = 2 is read through idx_lookup_ty.
exports.select_all_ae_rows = function (connection, callback) {
    facade.run(facade.k('lookup').select('ri', 'rn', 'sri', 'lbl', 'ct', 'lt', 'et').where({ ty: 2 }),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// ── AE links (console_ae_link) ──

exports.select_console_links_by_aid = function (connection, aid, callback) {
    facade.run(facade.k('console_ae_link').where({ aid: aid }).orderBy('linked_at', 'asc').orderBy('aei', 'asc'),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// All links with the owner's login; the administrator's AE list uses it to show the owner.
exports.select_console_links_all = function (connection, callback) {
    var qb = facade.k('console_ae_link as l').join('console_account as a', 'a.aid', 'l.aid')
        .select('l.aei', 'l.aid', 'l.via', 'l.linked_at', 'a.login');
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.select_console_link = function (connection, aei, callback) {
    facade.run(facade.k('console_ae_link').where({ aei: aei }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

// An aei that already exists is a duplicate key error (code DUPLICATE_KEY).
exports.insert_console_link = function (connection, row, callback) {
    facade.run(facade.k('console_ae_link').insert(row), connection, wrap(callback));
};

exports.delete_console_link = function (connection, aei, callback) {
    facade.run(facade.k('console_ae_link').where({ aei: aei }).del(), connection, wrap(callback));
};

exports.delete_console_links_by_aid = function (connection, aid, callback) {
    facade.run(facade.k('console_ae_link').where({ aid: aid }).del(), connection, wrap(callback));
};

// ── Link requests (console_link_request) ──

var REQUEST_UPDATABLE = ['status', 'decided_at', 'decided_by'];

exports.insert_console_link_request = function (connection, row, callback) {
    facade.run(facade.k('console_link_request').insert(row), connection, wrap(callback, function (res) {
        return res && res.insertId !== undefined ? Number(res.insertId) : undefined;
    }));
};

exports.select_console_link_request = function (connection, rid, callback) {
    facade.run(facade.k('console_link_request').where({ rid: rid }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

// Administrator list, with the requester's login. With opts.status, only that status.
exports.select_console_link_requests = function (connection, opts, callback) {
    var qb = facade.k('console_link_request as r')
        .join('console_account as a', 'a.aid', 'r.aid')
        .select('r.rid', 'r.aid', 'r.aei', 'r.memo', 'r.status', 'r.requested_at', 'r.decided_at', 'r.decided_by', 'a.login')
        .orderBy('r.rid', 'asc');
    if (opts && opts.status) { qb = qb.where('r.status', opts.status); }
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.select_console_link_requests_by_aid = function (connection, aid, opts, callback) {
    var qb = facade.k('console_link_request').where({ aid: aid }).orderBy('rid', 'asc');
    if (opts && opts.status) { qb = qb.where({ status: opts.status }); }
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.update_console_link_request = function (connection, rid, fields, callback) {
    var set = {};
    var bad = null;
    Object.keys(fields || {}).forEach(function (k) {
        if (REQUEST_UPDATABLE.indexOf(k) < 0) { bad = k; return; }
        set[k] = fields[k];
    });
    if (bad !== null) { return callback(new Error('update_console_link_request: 바꿀 수 없는 컬럼 ' + bad)); }
    if (Object.keys(set).length === 0) { return callback(null); }
    facade.run(facade.k('console_link_request').where({ rid: rid }).update(set), connection, wrap(callback));
};

// Rejects every other pending request for the same aei.
exports.reject_other_link_requests = function (connection, aei, except_rid, decided_by, at, callback) {
    facade.run(facade.k('console_link_request').where({ aei: aei, status: 'pending' }).whereNot({ rid: except_rid })
        .update({ status: 'rejected', decided_at: at, decided_by: decided_by }), connection, wrap(callback));
};

// With opts.status, deletes only requests in that status.
exports.delete_console_link_requests_by_aid = function (connection, aid, opts, callback) {
    var qb = facade.k('console_link_request').where({ aid: aid });
    if (opts && opts.status) { qb = qb.where({ status: opts.status }); }
    facade.run(qb.del(), connection, wrap(callback));
};

// ── Reads of the user screens (mobius/manage/routes_read.js) ──
// Both page by key, not by offset: one container may hold millions of cins.
// They read a range of the (pi, ty, ct) index; the index carries the PK ri, so (ct, ri) order is the index order.

var PAGE_DEFAULT = 50;
var PAGE_MAX = 200;

function page_limit(n) {
    var x = parseInt(n, 10);
    if (!(x >= 1)) { return PAGE_DEFAULT; }
    return Math.min(x, PAGE_MAX);
}

// Reads one extra row to know whether there is a next page. next is the key of the last row returned.
function paged(rows, limit, key_of) {
    var more = rows.length > limit;
    var out = more ? rows.slice(0, limit) : rows;
    return { rows: out, more: more, next: more ? key_of(out[out.length - 1]) : null };
}

// Non-cin children of one parent, ordered ty, ct, ri. after = [ty, ct, ri]: starts after it.
// callback(err, { rows, more, next }); rows have ri, rn, ty, ct, lt, et, sri.
exports.select_children_page = function (connection, pi, opts, callback) {
    var o = opts || {};
    var limit = page_limit(o.limit);
    var qb = facade.k('lookup').select('ri', 'rn', 'ty', 'ct', 'lt', 'et', 'sri').where('pi', pi).andWhere('ty', '<>', 4);
    if (o.after) {
        var a = o.after;
        qb = qb.andWhere(function () {
            this.where('ty', '>', a[0]).orWhere(function () {
                this.where('ty', a[0]).andWhere(function () {
                    this.where('ct', '>', a[1]).orWhere(function () {
                        this.where('ct', a[1]).andWhere('ri', '>', a[2]);
                    });
                });
            });
        });
    }
    qb = qb.orderBy([{ column: 'ty', order: 'asc' }, { column: 'ct', order: 'asc' }, { column: 'ri', order: 'asc' }]).limit(limit + 1);
    facade.run(qb, connection, wrap(callback, function (rows) {
        return paged(rows || [], limit, function (r) { return [Number(r.ty), r.ct, r.ri]; });
    }));
};

// cins of one container, ordered ct desc, ri desc (newest first). before = [ct, ri]: only older ones (the next page);
// upto = [ct, ri] (the hiding boundary, w of cin_window): only later (newer) ones. callback(err, { rows, more, next }); rows have ri, rn, ct, cs.
exports.select_cin_page = function (connection, pi, opts, callback) {
    var o = opts || {};
    var limit = page_limit(o.limit);
    var qb = facade.k('lookup').select('ri', 'rn', 'ct', 'cs').where('pi', pi).andWhere('ty', 4);
    if (o.before) {
        var b = o.before;
        qb = qb.andWhere(function () {
            this.where('ct', '<', b[0]).orWhere(function () { this.where('ct', b[0]).andWhere('ri', '<', b[1]); });
        });
    }
    if (o.upto) {
        var u = o.upto;
        qb = qb.andWhere(function () {
            this.where('ct', '>', u[0]).orWhere(function () { this.where('ct', u[0]).andWhere('ri', '>', u[1]); });
        });
    }
    qb = qb.orderBy([{ column: 'ct', order: 'desc' }, { column: 'ri', order: 'desc' }]).limit(limit + 1);
    facade.run(qb, connection, wrap(callback, function (rows) {
        return paged(rows || [], limit, function (r) { return [r.ct, r.ri]; });
    }));
};
