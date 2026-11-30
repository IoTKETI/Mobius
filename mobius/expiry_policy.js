'use strict';
/**
 * Single source of truth for the expiry (et) policy.
 *
 * The admin console's expiry screen shows which types can have their et extended and which are deleted automatically when they expire. It takes both from the two functions here instead of keeping constants of its own.
 */
var attr = require('./attr_lists');
var shape = require('./shape');

/** Resource name -> ty, the reverse of shape.typeRsrc. null when there is none (fwr/bat/... are sub-names of mgo). */
function ty_of(name) {
    var keys = Object.keys(shape.typeRsrc);
    for (var i = 0; i < keys.length; i++) {
        if (shape.typeRsrc[keys[i]] === name) { return Number(keys[i]); }
    }
    return null;
}

/** Types that accept et in an UPDATE, computed from update_opt_attr_list (mobius/attr_lists.js). hd_* (91-98) are aliases of fcnt (28) and fold into 28. */
exports.etExtendableTypes = function () {
    var out = [];
    Object.keys(attr.update_opt_attr_list).forEach(function (name) {
        if (attr.update_opt_attr_list[name].indexOf('et') < 0) { return; }
        var ty = ty_of(name);
        if (ty === null) { return; }
        if (ty >= 91 && ty <= 98) { ty = 28; }
        if (out.indexOf(ty) < 0) { out.push(ty); }
    });
    return out.sort(function (a, b) { return a - b; });
};

/** Types the expiry sweep deletes. None at present: app.js does not run del_expired_resource periodically. If the sweep comes back, return its type list here. */
exports.autoDeletedTypes = function () {
    return [];
};
