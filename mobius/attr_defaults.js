'use strict';
/**
 * Defaults of the optional attributes an update can delete: the value a create fills in when the attribute is not sent.
 *
 * In oneM2M, an UPDATE that sets an attribute to null deletes it. A resource with a deleted attribute must look like one created without it, so the attribute returns to its create default (resource.js null_on_update). The create builders read the same table, so the two cannot drift apart.
 *
 * Only attributes in update_opt_attr_list are listed. Defaults used only at creation (csr cst, grp mt/csy, sub nfu/psn/su, lcp lot and others) stay in the builders, since an update does not touch them. An optional attribute not listed here gets nothing at creation, and an update null stores null.
 *
 * The core reads some of these values directly: notification sending reads sub enc and nct, retention reads cnt mni and mbs. Several of the columns are NOT NULL (et, apn, or, mia, li, gn, lou).
 *
 * For cnt mni and mbs the retention policy (cnt.js retention_default) comes first; the values here apply when there is no policy.
 */

var defaults = require('./defaults');

// Common to every type; filled by build_resource in resource.js
var COMMON = {
    acpi: [],
    et: defaults.DEFAULT_ET,
    lbl: [],
    at: [],
    aa: []
};

var BY_TYPE = {
    ae:  { apn: '', poa: [], or: '', nl: '', csz: '', srv: '' },
    csr: { poa: [], mei: '', tri: '', nl: '', srv: '' },
    cnt: { mni: '3153600000', mbs: '3153600000', mia: '31536000', li: '', or: '' },
    grp: { macp: [], gn: '' },
    lcp: { lou: '0' },
    nod: { mgca: '' },
    smd: { or: '', soe: '', rels: [] },
    // An mms whose sst is deleted returns to OFFLINE, the value an mms created without sst gets.
    mms: { stid: '', osd: '', sst: 'OFFLINE' },
    sub: {
        enc: { net: ['1'] }, exc: '100', gpi: '', bn: {}, rl: '', pn: '',
        nsp: '', ln: '', nct: '2', nec: ''
    },
    fwr: { dc: '', uds: '' },
    bat: { dc: '' },
    dvi: { dc: '' },
    dvc: { dc: '', ena: 'true', dis: 'true' },
    rbo: { dc: '', rbo: 'true', far: 'true' }
};

function lookup(rootnm, attr) {
    var own = Object.prototype.hasOwnProperty;
    if (own.call(BY_TYPE, rootnm) && own.call(BY_TYPE[rootnm], attr)) {
        return { found: true, value: BY_TYPE[rootnm][attr] };
    }
    if (own.call(COMMON, attr)) {
        return { found: true, value: COMMON[attr] };
    }
    return { found: false };
}

/** Whether this attribute of this type has a create default */
exports.has = function (rootnm, attr) {
    return lookup(rootnm, attr).found;
};

/**
 * Create default, or undefined.
 *
 * Returns a new copy, so a list or object default is never shared between resources.
 */
exports.of = function (rootnm, attr) {
    var hit = lookup(rootnm, attr);
    if (!hit.found) {
        return undefined;
    }
    var v = hit.value;
    return (v !== null && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
};

// The whole table, compared with update_opt_attr_list by the tests
exports.COMMON = COMMON;
exports.BY_TYPE = BY_TYPE;
