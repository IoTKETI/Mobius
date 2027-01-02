// expiry: reading and deleting expired (et) resources (admin console).
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Other functions of the module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');

// Lists resources whose et has passed. Read-only: the admin UI shows the list and chooses what to delete or extend.
//
// AE(2), CNT(3) and CSEBase(5) are excluded, because deleting them automatically would remove everything below them.
exports.select_expired_resources = function (connection, et, limit, callback) {
    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et')
        .where('et', '<', et)
        .whereNotIn('ty', [2, 3, 5])
        .orderBy('et', 'asc')
        .limit(limit);

    facade.run(qb, connection, callback);
};

// Expiry query for the admin console. Differs from select_expired_resources in two ways:
//
//  1. AE(2) / CNT(3) / CSEBase(5) are included. The delete path excludes them as a safety measure for automatic deletion; the administrator must still see them.
//  2. Keyset cursor (et, ri): et alone would drop rows sharing the same et at a page boundary.
//
// @param opts.limit   page size
// @param opts.types   ty list to show; empty means everything but cin
// @param opts.afterEt / opts.afterRi  last row of the previous page (absent: from the start)
//
// **Without types, cin are left out.** The MySQL lookup has no et index, so without a type condition the whole table is read and sorted, and on a large
// table the list would hit the time limit. With only the other types selected, idx_lookup_ty reads just those rows. cin are deleted together with
// their container, so they are not picked one by one.
//
// With 4 in types, cin are listed too. That still reads the whole table, so a time limit applies. On timeout the facade returns
// STATEMENT_TIMEOUT; the screen must show an error, not an empty list.
var EXPIRED_PAGE_TIMEOUT_MS = 10000;

exports.select_expired_page = function (connection, et, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;

    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et', 'ct', 'lt')
        .where('et', '<', et)
        .orderBy('et', 'asc')
        .orderBy('ri', 'asc')
        .limit(limit + 1);          // +1 only to know whether a next page exists

    qb = facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS);
    qb = qb.whereIn('ty', opts.types && opts.types.length ? opts.types : _this._non_cin_ty_list());
    if (opts.afterEt) {
        // (et, ri) lexicographic comparison, spelled out because knex has no row-value comparison.
        qb = qb.andWhere(function () {
            this.where('et', '>', opts.afterEt)
                .orWhere(function () {
                    this.where('et', opts.afterEt).andWhere('ri', '>', opts.afterRi || '');
                });
        });
    }

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        var last = rows.length ? rows[rows.length - 1] : null;
        callback(null, {
            rows: rows,
            more: more,
            nextEt: last ? last.et : null,
            nextRi: last ? last.ri : null
        });
    });
};

// Counts expired resources by type. cin are left out (for the same reason as in select_expired_page above) and the rest is counted to the end.
// callback(err, { byType: { '<ty>': count }, count })
exports.count_expired_by_type = function (connection, et, callback) {
    var qb = facade.k('lookup').select('ty').count('* as n')
        .whereIn('ty', _this._non_cin_ty_list()).where('et', '<', et).groupBy('ty');

    facade.run(facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        var out = { byType: {}, count: 0 };
        (rows || []).forEach(function (r) {
            out.byType[String(r.ty)] = Number(r.n);
            out.count += Number(r.n);
        });
        callback(null, out);
    });
};

// Deletes expired resources. Not run automatically (no periodic registration in app.js); the administrator checks with select_expired_resources first and then calls this.
//
// Deleting a lookup row removes the type table row (ae/cnt/cin ...) through FK ON DELETE CASCADE; remaining descendants are collected by delete_orphan_lookup.
exports.delete_lookup_et = function (connection, et, limit, callback) {
    var del_id = 'delete_lookup_et - ' + require('shortid').generate();
    console.time(del_id);

    _this.select_expired_resources(connection, et, limit, function (err, rows) {
        if (err) {
            console.timeEnd(del_id);
            callback(err, rows);
            return;
        }

        rows = rows || [];
        if (rows.length === 0) {
            console.timeEnd(del_id);
            callback(null, { deleted: 0, rows: [] });
            return;
        }

        var ri_list = rows.map(function (r) { return r.ri; });

        facade.run(facade.k('lookup').whereIn('ri', ri_list).del(), connection,
            function (derr, dres) {
                console.timeEnd(del_id);
                if (derr) {
                    callback(derr, dres);
                    return;
                }
                console.log('[delete_lookup_et] ' + rows.length + '건 삭제');
                callback(null, { deleted: rows.length, rows: rows });
            });
    });
};
