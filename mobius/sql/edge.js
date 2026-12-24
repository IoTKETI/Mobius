// edge: la and ol (the two ends of a parent's children in creation order).
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

var common = require('./common');
var keyset = common.keyset;

// Selects one child under a parent, filtered by type, at either end of creation order. Used by la / ol.
//
// The sort key is (ct, ri): ct has second resolution, so ri breaks ties (auto-generated rn are fixed width, so lexical order is creation order; mobius/rid.js). The (pi, ty, ct) index on both backends serves this order from the end of the index, so one entry is read.
//
// With after, only rows whose (ct, ri) is later are looked at: the oldest one after the hidden cin (ol in mobius/cin_window.js).
function select_edge_resource(connection, parent_ri, child_ty, direction, outObj, callback, after) {
    var table = responder.typeRsrc[child_ty];
    if (!table) {
        // Unknown type: no table to query; treated as an empty result.
        callback('200');
        return;
    }

    // ty is int on MySQL and INTEGER on SQLite; it is passed as a string and converted by the column type on both.
    var inner = keyset(facade.k('lookup')
        .select('*')
        .where({ pi: parent_ri, ty: String(child_ty) }), direction, after)
        .orderBy([{ column: 'ct', order: direction }, { column: 'ri', order: direction }])
        .limit(1);

    var qb = facade.k(inner.as('b'))
        .select('*')
        .join(table + ' as a', 'b.ri', 'a.ri');

    facade.run(qb, connection, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        if (rows && rows.length > 0) {
            outObj.push(rows[0]);
        }
        callback('200');
    });
}

// loop_count is unused; the argument stays because the caller (app.js) still passes 0.
exports.select_latest_resource = function (connection, parentObj, loop_count, latestObj, callback) {
    var child_ty = parseInt(parentObj.ty, 10) + 1;
    select_edge_resource(connection, parentObj.ri, child_ty, 'desc', latestObj,
        function (code) {
            callback(code);
        });
};

// Twin of select_latest_resource with the opposite sort direction.
exports.select_oldest_resource = function (connection, ty, ri, oldestObj, callback) {
    select_edge_resource(connection, ri, parseInt(ty, 10), 'asc', oldestObj,
        function (code) {
            callback(code);
        });
};

// The oldest child after the boundary w: ol of a container over its limits (mobius/cin_window.js).
exports.select_oldest_after = function (connection, parent_ri, child_ty, w, outObj, callback) {
    select_edge_resource(connection, parent_ri, parseInt(child_ty, 10), 'asc', outObj,
        function (code) { callback(code); }, { ct: w.ct, ri: w.ri });
};
