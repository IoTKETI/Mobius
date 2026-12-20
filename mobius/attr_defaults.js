'use strict';
/**
 * Defaults of the optional attributes an update can delete: the value a create fills in when the attribute is not sent.
 *
 * In oneM2M, an UPDATE that sets an attribute to null deletes it. A resource with a deleted attribute must look like one created without it, so the attribute returns to its create default (resource.js null_on_update). The create builders read the same table, so the two cannot drift apart.
 *
 * Only attributes in update_opt_attr_list are listed. Defaults used only at creation (csr cst, grp mt/csy, sub psn/su, lcp lot and others) and stored values of attributes a client cannot send (cnt li) stay in the builders, since an update does not touch them. An optional attribute that is not listed gets no default at creation, and an update null is stored as null.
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
    // cnt disr, sub nfu and nod hcl can be updated since Release 3: deleting one must equal not sending it, and the SQLite cnt.disr is NOT NULL.
    cnt: { mni: '3153600000', mbs: '3153600000', mia: '31536000', or: '', disr: '' },
    grp: { macp: [], gn: '' },
    lcp: { lou: '0' },
    nod: { mgca: '', hcl: '' },
    smd: { or: '', soe: '', rels: [] },
    // An mms whose sst is deleted returns to 1 (OFFLINE), the value an mms created without sst gets (TS-0004 6.3.4.2.59: 1 OFFLINE, 2 ONLINE). asd cannot be sent at creation and starts as an empty list. osd is mandatory at creation, so it is not listed (an update null is 400-72).
    mms: { asd: [], sst: '1' },
    // Without nct a notification carries all attributes (1), TS-0004 7.4.8.2.1 and TS-0001 table 9.6.8-4. 2 is modified attributes.
    sub: {
        enc: { net: ['1'] }, exc: '', gpi: '', nfu: '', bn: {}, rl: '', pn: '',
        nsp: '', ln: '', nct: '1', nec: ''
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
