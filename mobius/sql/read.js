// read: target reads, subscription reads, remote CSEs, reads of the parent container's counters.
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Other functions of the module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

// Source of notification routing: sgn.check reads the subscriptions attached to a resource by its ri on every write. Only the six fields the sender (sub_entry.read) needs are selected, ordered by ri. nu and enc are returned as the JSON strings insert_sub stored; the reader parses them.
exports.select_subs_by_pi = function (connection, pi, callback) {
    facade.run(facade.k('sub').select('ri', 'nu', 'enc', 'nct', 'nec', 'cr')
                     .where({ pi: pi }).orderBy('ri', 'asc'), connection, callback);
};

// net 2 (Delete_of_Resource): subscriptions on the resource being deleted and on its descendants (deleted_subs in resource.js). Read before the delete, because the sub rows go with the CASCADE of lookup. Descendants are rows whose pi starts with '<ri>/'; a range is used instead of LIKE ('0' follows '/', so '<ri>/' < pi < '<ri>0' is exactly that prefix), because LIKE would read '_' and '%' in ri as wildcards. It uses the sub.pi index (013).
exports.select_subs_under = function (connection, ri, callback) {
    facade.run(facade.k('sub').select('ri', 'pi', 'nu', 'enc', 'nct', 'nec', 'cr')
                     .where('pi', ri)
                     .orWhere(function () { this.where('pi', '>', ri + '/').andWhere('pi', '<', ri + '0'); })
                     .orderBy('pi', 'asc').orderBy('ri', 'asc'), connection, callback);
};

// Who created resources under a resource (an AE): the check before attaching an ACP (acp_simulate.attach_check) uses it to find origins that would be blocked. The creator (cr) is in the type tables, not in lookup. The list covers every type that can be under an AE and has cr, except cin (too many rows). Each table is one ri range on PRIMARY; a range and not LIKE for the same reason as in select_subs_under.
// @return [{cr, n}], by n descending, then cr. Rows with an empty cr are left out.
var CREATOR_TABLES = ['cnt', 'sub', 'grp', 'fcnt', 'smd', 'mms'];
exports.CREATOR_TABLES = CREATOR_TABLES;
// A sibling with a slash in its name (AE `a/b` inside the range of AE `a`) cannot be told apart by range alone: a row in the range may be not a descendant of ri
// but an intruder whose parent is a leading path of ri. Intruder root = a lookup row whose pi is a proper leading path of ri and whose ri is in the range
// (PRIMARY (pi, ri) range, usually 0 rows). Each table's count excludes the roots and their descendants' ranges.
// **Known limit**: when slash names are on both sides and a true descendant of ri also falls in an intruder's range, that descendant is not counted.
// It only undercounts; it never shows another resource's creators.
function proper_prefixes(ri) {
    var out = [];
    var i = String(ri).indexOf('/', 1);
    while (i > 0) {
        out.push(String(ri).slice(0, i));
        i = String(ri).indexOf('/', i + 1);
    }
    return out;
}

exports.select_creators_under = function (connection, ri, callback) {
    var n = Object.create(null);
    var lo = ri + '/', hi = ri + '0';
    var prefixes = proper_prefixes(ri);

    function count(roots) {
        (function next(i) {
            if (i >= CREATOR_TABLES.length) {
                return callback(null, Object.keys(n).map(function (cr) { return { cr: cr, n: n[cr] }; })
                    .sort(function (a, b) { return b.n - a.n || (a.cr < b.cr ? -1 : 1); }));
            }
            var qb = facade.k(CREATOR_TABLES[i]).select('cr').count('* as n').where('ri', '>', lo).andWhere('ri', '<', hi);
            roots.forEach(function (r) {
                qb = qb.whereNot(function () {
                    this.where('ri', r).orWhere(function () { this.where('ri', '>', r + '/').andWhere('ri', '<', r + '0'); });
                });
            });
            facade.run(qb.groupBy('cr'), connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                rows.forEach(function (r) { if (r.cr) { n[r.cr] = (n[r.cr] || 0) + Number(r.n); } });
                next(i + 1);
            });
        }(0));
    }

    if (prefixes.length === 0) { return count([]); }
    facade.run(facade.k('lookup').select('ri').whereIn('pi', prefixes).andWhere('ri', '>', lo).andWhere('ri', '<', hi),
        connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            count((rows || []).map(function (r) { return r.ri; }));
        });
};

// The container's own creator: select_creators_under counts only below ri, so the target's own cr is read separately.
// select_cnt_disr (below): before a cin is retrieved or deleted, reads the parent container's disableRetrieval (mobius/disable_retrieval.js).
// One cnt primary key lookup, made only when the target is a cin.
exports.select_cnt_cr = function (connection, ri, callback) {
    facade.run(facade.k('cnt').select('cr').where({ ri: ri }), connection, callback);
};

exports.select_cnt_disr = function (connection, ri, callback) {
    facade.run(facade.k('cnt').select('disr').where({ ri: ri }), connection, callback);
};

exports.select_resource_from_url = function (connection, ri, sri, callback) {
    _this.select_target(connection, ri, sri, null, callback);
};

// Target lookup. Like select_resource_from_url, and with sub_col it also tells in the same query whether there is a subscription.
//
// sub_col  'ri': on this row (create, update: the target's own subscriptions are notified)
//          'pi': on the parent of this row (delete: the parent's subscriptions are notified)
//          absent: not asked (retrieve, /la, /ol, /fopt, where the notified row can be another one)
// callback(err, rows, has_sub): has_sub is true or false, undefined when not asked. The column is removed from the row, because the row becomes the response body. sgn.check leases no connection for a write without subscriptions. The correlated subquery uses idx_sub_pi.
var SUB_COLS = { ri: 'ri', pi: 'pi' };

exports.select_target = function (connection, ri, sri, sub_col, callback) {
    // A structured address is looked up by ri (the primary key) alone; the caller (app.js get_target_url) sends an empty sri. Only unstructured addresses (/~/<cseid>/<id>, /<id>) look at both columns.
    var qb = facade.k('lookup').select('*');
    var col = sub_col ? SUB_COLS[sub_col] : null;
    if (col) {
        qb.select(facade.raw('exists (select 1 from ?? where ?? = ??) as ??',
            ['sub', 'sub.pi', 'lookup.' + col, 'has_sub']));
    }
    if (ri && sri) { qb.where({ ri: ri }).orWhere({ sri: sri }); }
    else if (ri) { qb.where({ ri: ri }); }
    else { qb.where({ sri: sri }); }

    facade.run(qb, connection, function (err, comm_Obj) {
        if (err) {
            callback(err, comm_Obj);
            return;
        }

        if (comm_Obj.length === 0) {
            callback(err, comm_Obj);
            return;
        }

        var has_sub;
        if (col) {
            has_sub = Number(comm_Obj[0].has_sub) === 1;
            delete comm_Obj[0].has_sub;
        }

        var table = responder.typeRsrc[comm_Obj[0].ty];
        if (!table) {
            // A type this CSE does not handle (an old row of a removed type left in lookup). Only the lookup row is returned, so the caller can see the ty and answer 'unsupported type' instead of a plain 404.
            console.error('[select_resource_from_url] 지원하지 않는 타입의 행: ty=' +
                          comm_Obj[0].ty + ' ' + comm_Obj[0].ri);
            callback(null, [comm_Obj[0]]);
            return;
        }

        facade.run(facade.k(table).select('*').where({ ri: comm_Obj[0].ri }), connection,
            function (err2, spec_Obj) {
                if (err2) {
                    callback(err2, spec_Obj);
                    return;
                }
                var resource_Obj = [];
                resource_Obj.push(spec_Obj.length > 0
                    ? Object.assign(comm_Obj[0], spec_Obj[0])
                    : comm_Obj[0]);
                callback(null, resource_Obj, has_sub);
            });
    });
};

// Batch form of select_resource_from_url, used by nu resolution (mobius/nu_resolve.js) to resolve all ID-form nu of a subscription at once. Reads lookup by a list of ri or sri, then reads each type table once and merges. Rows of a type this CSE does not handle are returned as the lookup row only (no poa, so the caller drops them); entries without a match are absent from the result.
exports.select_resources_in = function (connection, ri_list, sri_list, callback) {
    var ris = ri_list || [];
    var sris = sri_list || [];
    if (ris.length === 0 && sris.length === 0) {
        callback(null, []);
        return;
    }
    var qb = facade.k('lookup').select('*').where(function () {
        this.whereIn('ri', ris).orWhereIn('sri', sris);
    });
    facade.run(qb, connection, function (err, comm) {
        if (err) {
            callback(err, comm);
            return;
        }
        var byTable = {};
        (comm || []).forEach(function (row) {
            var table = responder.typeRsrc[row.ty];
            if (!table) {
                console.error('[select_resources_in] 지원하지 않는 타입의 행: ty=' + row.ty + ' ' + row.ri);
                return;
            }
            (byTable[table] = byTable[table] || []).push(row.ri);
        });
        var tables = Object.keys(byTable);
        var spec = {};
        (function next(i) {
            if (i >= tables.length) {
                callback(null, (comm || []).map(function (row) {
                    return spec[row.ri] ? Object.assign(row, spec[row.ri]) : row;
                }));
                return;
            }
            facade.run(facade.k(tables[i]).select('*').whereIn('ri', byTable[tables[i]]), connection,
                function (err2, rows) {
                    if (err2) {
                        callback(err2, rows);
                        return;
                    }
                    (rows || []).forEach(function (r) { spec[r.ri] = r; });
                    next(i + 1);
                });
        })(0);
    });
};

// Registered remote CSEs; update_route (app.js) calls this for fanOutPoint and group creation. The wildcard lives in the bound value.
exports.select_csr_like = function (connection, cb, callback) {
    facade.run(facade.k('csr').select('*').where('ri', 'like', '/' + cb + '/%'),
        connection, callback);
};

exports.select_csr = function (connection, ri, callback) {
    facade.run(facade.k('csr').select('*').where({ ri: ri }), connection, callback);
};

exports.select_ae = function (connection, ri, callback) {
    facade.run(facade.k('ae').select('*').where({ ri: ri }), connection, callback);
};

exports.select_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('*').where({ ri: ri }), connection, callback);
};

exports.select_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').where({ ri: ri }), connection,
        function (err, results) {
            callback(err, results);
        });
};


// Reads the parent container's counters and limits in one query: cnt(cni, cbs, mni, mbs) and lookup(st), both a single primary-key row.
//
// The hiding boundary (cnt_hide, migrations/031) comes in the same query: hct and hri (ct and ri of the boundary cin), hn and hb, all null without a boundary
// (LEFT JOIN; an inner join would lose the counters of containers without a boundary). cnt_hide is also one primary-key row, so the number of queries does not grow.
// This row is a counter row read by cin_window, not a resource row; it is not a way to send the boundary values in a response.
exports.select_cni_parent = function (connection, ri, callback) {
    var qb = facade.k('cnt')
        .join('lookup', 'lookup.ri', 'cnt.ri')
        .leftJoin('cnt_hide', 'cnt_hide.ri', 'cnt.ri')
        .select('cnt.cni', 'cnt.cbs', 'cnt.mni', 'cnt.mbs', 'lookup.st',
                'cnt_hide.ct as hct', 'cnt_hide.cri as hri', 'cnt_hide.hn', 'cnt_hide.hb')
        .where('cnt.ri', ri);

    facade.run(qb, connection, callback);
};
