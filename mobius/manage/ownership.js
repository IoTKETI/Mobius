'use strict';
// Pure part of the ownership check: decides from a row list which AE a resource belongs to. Knows nothing about the DB.
//
// Prefixes of a structured path (`/Mobius/a`, `/Mobius/a/b` …) are cut at every `/`, so with a sibling AE whose name contains a slash (`a/b`)
// the prefix order differs from the `pi` chain. The owner is therefore found **by following `pi`**, not by prefix order.

// '/Mobius/a/b/c' → ['/Mobius', '/Mobius/a', '/Mobius/a/b', '/Mobius/a/b/c']
exports.ancestor_paths = function (ri) {
    var s = String(ri === undefined || ri === null ? '' : ri);
    var out = [];
    var i = s.indexOf('/', 1);
    while (i > 0) {
        out.push(s.slice(0, i));
        i = s.indexOf('/', i + 1);
    }
    if (s.length > 0) { out.push(s); }
    return out;
};

// rows: result of select_ancestor_rows (columns ri, pi, ty, sri). Starting from the ri row and following pi upward, the first row with ty 2.
// null when there is no row, a parent row is missing, or the steps exceed the row count (a cycle).
exports.owning_ae = function (rows, ri) {
    var by_ri = {};
    (rows || []).forEach(function (r) { by_ri[r.ri] = r; });
    var limit = (rows || []).length;
    var cur = Object.prototype.hasOwnProperty.call(by_ri, ri) ? by_ri[ri] : null;
    var steps = 0;
    while (cur) {
        if (Number(cur.ty) === 2) { return cur; }
        if (steps++ >= limit) { return null; }
        cur = Object.prototype.hasOwnProperty.call(by_ri, cur.pi) ? by_ri[cur.pi] : null;
    }
    return null;
};
