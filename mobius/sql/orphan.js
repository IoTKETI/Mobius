// orphan: finding and removing lookup rows without a parent ("unconnected resources" on the screen).
// One part of mobius/sql_action.js: callers always require sql_action, which gathers the exports.
// Other functions of the module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');

// Orphan rows are rows whose parent (pi) is not in lookup, left by a crash during an asynchronous subtree delete.
// The scans go by ri keyset in batches of 5000 and check parent existence per batch with a PK IN query, so every statement is an index range read,
// and the event loop is released between batches so live traffic is not blocked.
// Multi-level orphans: a child whose parent was deleted in the same pass is caught by the next pass.
// Passes repeat only while deletions occur (normally one pass).
//
// ri and pi hold client-chosen rn, so values go through query bindings, never into the SQL text.

/**
 * Counts orphan rows. Changes nothing.
 *
 * delete_orphan_lookup scans the whole lookup over several passes; this lets the administrator see whether there is anything to delete first, like select_expired_resources for the expiry sweep. Counting is a full scan as well, but a single pass.
 *
 * @param {number} limit  stop counting above this number and return it; 0 or absent counts to the end.
 * @returns callback(err, { count, capped }); capped means there are more
 */
exports.count_orphan_lookup = function (connection, limit, callback) {
    if (typeof limit === 'function') { callback = limit; limit = 0; }
    var BATCH = 5000;
    var total = 0;

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // the CSEBase has an empty pi and is excluded
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) { return callback(null, { count: total, capped: false }); }

            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }

            facade.run(facade.k('lookup').select('ri').whereIn('ri', Object.keys(pi_set)), connection,
                function (err2, prows) {
                    if (err2) { return callback(err2, prows); }
                    var exists = {};
                    prows = prows || [];
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }
                    for (var k = 0; k < rows.length; k++) {
                        if (!exists[rows[k].pi]) { total++; }
                    }
                    if (limit > 0 && total >= limit) {
                        return callback(null, { count: total, capped: true });
                    }
                    setImmediate(scan, next_ri);
                });
        });
    }

    scan('');
};

/**
 * Returns orphan rows as a list. Changes nothing.
 *
 * count_orphan_lookup answers only 'how many'; the list shows what the orphans are (remains of an interrupted subtree delete, old accumulation, concentration under one AE).
 *
 * No join: as in count_orphan_lookup the scan advances by ri keyset and checks parent existence per batch with a literal whereIn.
 *
 * @param opts.limit    maximum rows to return
 * @param opts.afterRi  last ri of the previous page (absent: from the start)
 * @param opts.scanCap  maximum rows to scan; with few orphans a page could otherwise run to the end of the table. When reached, scanCapped=true.
 * @returns callback(err, { rows, more, nextRi, scanned, scanCapped })
 */
exports.select_orphan_page = function (connection, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;
    var scan_cap = opts.scanCap > 0 ? opts.scanCap : 200000;
    var BATCH = 5000;

    var found = [];
    var scanned = 0;
    var last_seen = opts.afterRi || '';

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'ty', 'rn', 'ct', 'lt', 'et')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // the CSEBase has an empty pi and is excluded
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) {
                return callback(null, {
                    rows: found, more: false, nextRi: null,
                    scanned: scanned, scanCapped: false
                });
            }

            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }

            facade.run(facade.k('lookup').select('ri').whereIn('ri', Object.keys(pi_set)), connection,
                function (err2, prows) {
                    if (err2) { return callback(err2, prows); }
                    var exists = {};
                    prows = prows || [];
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }

                    for (var k = 0; k < rows.length; k++) {
                        scanned++;
                        last_seen = rows[k].ri;
                        if (exists[rows[k].pi]) { continue; }
                        found.push(rows[k]);
                        if (found.length > limit) {
                            // The limit+1th row was found, so a next page exists; this row is discarded, not returned.
                            found.pop();
                            // The cursor is the last row returned, not the discarded one: last_seen holds the discarded row's ri, and a cursor there would make the next page start after it and skip it forever.
                            return callback(null, {
                                rows: found, more: true,
                                nextRi: found[found.length - 1].ri,
                                scanned: scanned, scanCapped: false
                            });
                        }
                    }

                    if (scanned >= scan_cap) {
                        return callback(null, {
                            rows: found, more: found.length >= limit, nextRi: last_seen,
                            scanned: scanned, scanCapped: true
                        });
                    }
                    setImmediate(scan, next_ri);
                });
        });
    }

    scan(last_seen);
};

// Deletes orphan rows (rows whose pi is not in lookup, left by a crash during an asynchronous subtree delete). Not run automatically (no periodic registration in app.js); the administrator checks with count_orphan_lookup first.
//
// Scans by ri keyset in batches of 5000 and checks parent existence per batch with a PK IN query; every statement is an index range read and the event loop is released between batches. Multi-level orphans (a child whose parent was deleted in the same pass) are caught by the next pass; passes repeat while deletions occur.
exports.delete_orphan_lookup = function (connection, callback) {
    var BATCH = 5000;
    var grand_total = 0;

    function run_pass(pass_deleted, last_ri, pass_done) {
        // The CSEBase has an empty pi; it is not an orphan and is excluded.
        var scan = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(scan, connection, function (err, rows) {
            if (err) {
                console.error('[delete_orphan_lookup] scan error:', rows);
                callback(rows);
                return;
            }
            rows = rows || [];
            if (!rows.length) {
                pass_done(pass_deleted);
                return;
            }
            var next_ri = rows[rows.length - 1].ri;
            var pi_set = {};
            for (var i = 0; i < rows.length; i++) { pi_set[rows[i].pi] = 1; }
            var pi_list = Object.keys(pi_set);

            facade.run(facade.k('lookup').select('ri').whereIn('ri', pi_list), connection,
                function (err2, prows) {
                    if (err2) {
                        console.error('[delete_orphan_lookup] parent check error:', prows);
                        callback(prows);
                        return;
                    }
                    prows = prows || [];
                    var exists = {};
                    for (var j = 0; j < prows.length; j++) { exists[prows[j].ri] = 1; }
                    var orphans = rows.filter(function (r) { return !exists[r.pi]; })
                        .map(function (r) { return r.ri; });
                    if (!orphans.length) {
                        setImmediate(run_pass, pass_deleted, next_ri, pass_done);
                        return;
                    }
                    facade.run(facade.k('lookup').whereIn('ri', orphans).del(), connection,
                        function (err3, dres) {
                            if (err3) {
                                console.error('[delete_orphan_lookup] delete error:', dres);
                                callback(dres);
                                return;
                            }
                            // The facade normalises both backends to affectedRows.
                            var n = (dres && dres.affectedRows) || 0;
                            grand_total += n;
                            console.log('[delete_orphan_lookup] deleted ' + n + ' orphan row(s)');
                            setImmediate(run_pass, pass_deleted + n, next_ri, pass_done);
                        });
                });
        });
    }

    (function next_pass() {
        run_pass(0, '', function (deleted_in_pass) {
            if (deleted_in_pass > 0) {
                next_pass();
            }
            else {
                if (grand_total > 0) console.log('[delete_orphan_lookup] done, total ' + grand_total + ' row(s)');
                callback(null);
            }
        });
    })();
};
