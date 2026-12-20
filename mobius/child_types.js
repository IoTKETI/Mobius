'use strict';
/**
 * Which type may be created under which: the single source of the parent-child type table. Plain values in and out.
 *
 * Read by lookup_create in app.js and by the chty (childResourceType) check of a subscription enc, which asks whether the type can be a child of the subscribed resource (TS-0004 7.4.8.2.1, 7.4.8.2.3 Recv-6.5).
 *
 * The table lists what this CSE can create. Types it does not have (timeSeries, request and others) are not listed even where the standard allows them.
 */

// child ty to the list of parent ty
var PARENTS = {
    1:  [5, 16, 2],                          // accessControlPolicy
    9:  [5, 16, 2],                          // group
    16: [5],                                 // remoteCSE
    10: [5],                                 // locationPolicy
    2:  [5],                                 // AE
    3:  [5, 2, 3],                           // container
    23: [5, 16, 2, 3, 24, 9, 1, 46, 28],     // subscription
    4:  [3],                                 // contentInstance
    24: [2, 3, 4],                           // semanticDescriptor
    46: [2, 16],                             // multimediaSession (46 in Release 3)
    14: [5],                                 // node
    13: [14],                                // mgmtObj
    28: [5, 2, 3, 28]                        // flexContainer
};
// Specialisations (moduleclass) of flexContainer, only under a flexContainer
[91, 92, 93, 94, 95, 96, 97, 98].forEach(function (t) { PARENTS[t] = [28]; });

// A number and a numeric string ("3") are the same type; anything else (empty string, null, object) is not a type.
function as_ty(v) {
    if (typeof v === 'number') { return Number.isInteger(v) ? v : null; }
    if (typeof v === 'string' && /^\d+$/.test(v)) { return Number(v); }
    return null;
}

exports.allowed = function (child_ty, parent_ty) {
    var c = as_ty(child_ty);
    var p = as_ty(parent_ty);
    if (c === null || p === null || !Object.prototype.hasOwnProperty.call(PARENTS, c)) { return false; }
    return PARENTS[c].indexOf(p) !== -1;
};

// parent ty to the list of child ty (PARENTS reversed)
var CHILDREN = {};
Object.keys(PARENTS).forEach(function (c) {
    PARENTS[c].forEach(function (p) {
        (CHILDREN[p] = CHILDREN[p] || []).push(Number(c));
    });
});

/** Whether anything can be created under this type; decides whether a delete schedules the cleanup of descendants (delete_resource_row in resource.js). Anything that is not a type gives true, so the cleanup is not skipped when in doubt. */
exports.has_children = function (ty) {
    var t = as_ty(ty);
    if (t === null) { return true; }
    return Object.prototype.hasOwnProperty.call(CHILDREN, t);
};

/** Whether desc_ty can appear anywhere below ty. Asked by the net 2 subscription query of a delete, so subtrees that cannot hold a subscription (cin, sub and others) are not read. Anything that is not a type gives true. */
exports.may_contain = function (desc_ty, ty) {
    var d = as_ty(desc_ty);
    var t = as_ty(ty);
    if (d === null || t === null) { return true; }
    var seen = {};
    var queue = (CHILDREN[t] || []).slice();
    while (queue.length) {
        var c = queue.shift();
        if (c === d) { return true; }
        if (seen[c]) { continue; }
        seen[c] = true;
        queue = queue.concat(CHILDREN[c] || []);
    }
    return false;
};
