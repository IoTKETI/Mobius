// ids: conversion between sri and ri, and the types of group members.
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');

// exports.get_sri_sri = function (connection, ri, callback) {
//     var sql = util.format('select sri from lookup where ri = \'%s\'', ri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// };

// Resolves several sri at once. Rows are (ri, sri) pairs; the caller matches them up.
exports.get_ri_sri_in = function (connection, sri_list, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', sri_list || []), connection, callback);
};

// Types of group members: (ri, ty, mt). mt is set only when the member is a group (sub-group check, validate_members in mobius/grp.js). No query for an empty list.
exports.select_member_types = function (connection, ri_list, callback) {
    if (!ri_list || ri_list.length === 0) {
        callback(null, []);
        return;
    }
    facade.run(facade.k('lookup').select('lookup.ri', 'lookup.ty', 'grp.mt')
        .leftJoin('grp', 'grp.ri', 'lookup.ri').whereIn('lookup.ri', ri_list), connection, callback);
};

exports.get_ri_sri = function (connection, sri, callback) {
    facade.run(facade.k('lookup').select('ri').where({ sri: sri }), connection, function (err, results) {
        callback(err, results);
    });
};

// function set_sri_sri(connection, ri, sri, callback) {
//     var sql = util.format('insert into sri (ri, sri) value (\'%s\', \'%s\')', ri, sri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// }
