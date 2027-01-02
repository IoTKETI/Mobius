// unused: the three queries read by the finder for resources unused for a long time (admin console, mobius/manage/unused_scan.js).
// A part of mobius/sql_action.js: callers always require sql_action (the aggregate export).
// Other functions of the same module are called through _this (see the header of sql_action.js).
//
// None of the three scans cin.

var _this = require('../sql_action');

var facade = require('../db');

var CNT = 3;

// ri of every container. Reads only idx_lookup_ty (the ri of the PK is in the index). callback(err, [ri])
exports.select_container_ris = function (connection, callback) {
    facade.run(facade.k('lookup').select('ri').where('ty', CNT), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        callback(null, (rows || []).map(function (r) { return r.ri; }));
    });
};

/**
 * Rows, counters and the ct of the last cin of several containers. About 500 at a time (the caller splits them).
 * callback(err, [{ ri, pi, ct, lt, cni, cbs, last_cin }]); last_cin is null without cin.
 *
 * The last cin reads one entry of idx_lookup_pi_ty_ct backwards. That needs pi and ty in the order by as well: with ct alone
 * MySQL picks a filesort and reads every cin of the container (the same reason as build_new_cin_parents_sql of discovery).
 */
exports.select_containers_last_cin = function (connection, ris, callback) {
    var last = facade.k('lookup as c').select('c.ct')
        .where('c.pi', facade.raw('p.ri')).where('c.ty', 4)
        .orderBy([{ column: 'c.pi', order: 'desc' }, { column: 'c.ty', order: 'desc' }, { column: 'c.ct', order: 'desc' }])
        .limit(1).as('last_cin');
    facade.run(facade.k('lookup as p').leftJoin('cnt', 'cnt.ri', 'p.ri')
        .select('p.ri', 'p.pi', 'p.ct', 'p.lt', 'cnt.cni', 'cnt.cbs', last)
        .whereIn('p.ri', ris), connection, callback);
};

// Every row that is neither a cin nor a container: CSEBase, AE, subscription, ACP and so on. callback(err, [{ ri, pi, ty, ct, lt }])
exports.select_non_cin_rows = function (connection, callback) {
    var types = _this._non_cin_ty_list().filter(function (t) { return t !== CNT; });
    facade.run(facade.k('lookup').select('ri', 'pi', 'ty', 'ct', 'lt').whereIn('ty', types), connection, callback);
};
