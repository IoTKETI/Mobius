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
//  1. No type is excluded. The delete path excludes AE(2) / CNT(3) / CSEBase(5) as a safety measure for automatic deletion; the administrator must still see them.
//  2. Keyset cursor (et, ri): et alone would drop rows sharing the same et at a page boundary.
//
// @param opts.limit   page size
// @param opts.types   ty list to show; empty means all
// @param opts.afterEt / opts.afterRi  last row of the previous page (absent: from the start)
//
// The query has no usable index (the MySQL lookup has no et index), so a time limit is mandatory: the order by requires scanning every qualifying row, and the keyset cursor cannot seek. A proper fix is either a lookup(et) index by migration or dropping the order by in favour of the sibling's cap + capped convention; both are console decisions.
//
// On timeout the facade returns STATEMENT_TIMEOUT; the screen must show 'cannot count now', not an empty list.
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

    // Without an index the worst case is a full scan plus filesort; the time limit keeps it from evicting the buffer pool and stalling discovery.
    qb = facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS);

    if (opts.types && opts.types.length) {
        qb = qb.whereIn('ty', opts.types);
    }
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

// Counts expired resources by type, with a cap: the MySQL lookup has no et index (only SQLite has idx_lookup_et), so an exact count would be a full scan. The screen only needs 'many', so counting stops at limit and reports capped.
//
// Follows count_orphan_lookup's { count, capped } convention.
exports.count_expired_by_type = function (connection, et, limit, callback) {
    if (typeof limit === 'function') { callback = limit; limit = 1000; }
    var cap = limit > 0 ? limit : 1000;

    var qb = facade.k('lookup')
        .select('ty')
        .where('et', '<', et)
        .limit(cap + 1);

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var capped = rows.length > cap;
        if (capped) { rows = rows.slice(0, cap); }

        var by_type = {};
        for (var i = 0; i < rows.length; i++) {
            var ty = String(rows[i].ty);
            by_type[ty] = (by_type[ty] || 0) + 1;
        }
        callback(null, { byType: by_type, count: rows.length, capped: capped });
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
