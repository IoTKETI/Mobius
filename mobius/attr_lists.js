'use strict';
/**
 * Attribute lists per resource type, split out of resource.js.
 *
 * Kept apart so the admin console can read them (through mobius/expiry_policy.js) without requiring resource.js, which pulls in sgn, responder and every type handler. The lists are plain data.
 *
 * The globals (create_m_attr_list and the rest) are still set here; resource.js and the type handlers read them by those names.
 *
 * Every attribute in these lists has a column to be stored in. cmlk has no column and is not listed, so a request carrying it gets 400-25 (attribute is not defined). The columns of the Release 3 attributes come from migration 024 (R3_COLUMNS below).
 */

// ── Attribute lists ──
global.create_m_attr_list = {};
create_m_attr_list.acp = ['pv', 'pvs'];
create_m_attr_list.csr = ['cb', 'csi', 'rr'];
create_m_attr_list.ae = ['api', 'rr'];
create_m_attr_list.cnt = [];
create_m_attr_list.cin = ['con'];
create_m_attr_list.sub = ['nu'];
create_m_attr_list.lcp = ['los'];
create_m_attr_list.grp = ['mnm', 'mid'];
create_m_attr_list.nod = ['ni'];
create_m_attr_list.smd = ['dcrp', 'dsp'];
// mms is the multimediaSession of Release 3 (46, TS-0004 7.4.56): soi and osd are mandatory, asd and sst cannot be sent at creation (create_np_attr_list in resource.js), soi cannot be updated.
create_m_attr_list.mms =['soi', 'osd'];

create_m_attr_list.fwr = ['mgd', 'vr', 'fwnnam', 'url', 'ud'];
create_m_attr_list.bat = ['mgd', 'btl', 'bts'];
create_m_attr_list.dvi = ['mgd', 'dlb', 'man', 'mod', 'dty', 'fwv', 'swv', 'hwv'];
create_m_attr_list.dvc = ['mgd', 'can', 'att', 'cas', 'cus'];
create_m_attr_list.rbo = ['mgd'];

create_m_attr_list.fcnt = ['cnd'];
create_m_attr_list['hd_dooLk'] = ['cnd', 'lock'];
create_m_attr_list['hd_bat'] = ['cnd', 'lvl'];
create_m_attr_list['hd_tempe'] = ['cnd', 'curT0'];
create_m_attr_list['hd_binSh'] = ['cnd', 'powerSe'];
create_m_attr_list['hd_fauDn'] = ['cnd', 'sus'];
create_m_attr_list['hd_colSn'] = ['cnd', 'colSn'];
create_m_attr_list['hd_color'] = ['cnd', 'red', 'green', 'blue'];
create_m_attr_list['hd_brigs'] = ['cnd', 'brigs'];

// ── Release 3 attributes ──
// Follows the create/update columns (O, M, NP) of the attribute tables in TS-0004 V3.11.2. The new attributes are stored and returned only; they have no behaviour (no dynamic authorization for daci, no member check for grp spty, no evaluation of acp adri/apri/airi). Their columns come from migration 024 (R3_COLUMNS); on a DB without it (global.r3_attr_columns off) resource.js answers 400-25.
//
// Attributes the CSE would fill in (nod rms/nid, grp ssi, smd svd, fcnt cs) are not accepted.
//
// New attributes shared by flexContainer (28) and its hd_* specialisations
var FCNT_R3 = ['daci', 'or', 'nl'];

global.create_opt_attr_list = {};
create_opt_attr_list.acp = ['rn', 'et', 'lbl', 'aa', 'at', 'adri', 'apri', 'airi'];
create_opt_attr_list.csr = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cst', 'poa', 'mei', 'tri', 'nl', 'srv',
                            'daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'];
create_opt_attr_list.ae = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'apn', 'poa', 'or', 'nl', 'csz', 'srv',
                           'daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
create_opt_attr_list.cnt = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr', 'mni', 'mbs', 'mia', 'or', 'disr', 'daci'];
create_opt_attr_list.cin = ['rn', 'et', 'lbl', 'aa', 'at', 'cr', 'cnf', 'or', 'conr'];
create_opt_attr_list.sub = ['rn', 'acpi', 'et', 'lbl', 'cr', 'enc', 'exc', 'gpi', 'nfu', 'bn', 'rl', 'psn', 'pn', 'nsp', 'ln', 'nct', 'nec', 'su', 'daci'];
create_opt_attr_list.lcp = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'lou', 'lot', 'lor', 'lon',
                            'daci', 'lit', 'gta', 'gec', 'aid', 'rlkl', 'luec'];
create_opt_attr_list.grp = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'mt', 'macp', 'csy', 'gn', 'cr', 'daci', 'spty', 'nar'];
create_opt_attr_list.nod = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'hcl', 'mgca', 'daci', 'hael', 'hsl'];
create_opt_attr_list.smd = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr', 'or', 'rels', 'daci', 'vlde'];
create_opt_attr_list.mms =['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'daci'];

create_opt_attr_list.fwr = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.bat = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.dvi = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.dvc = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc', 'ena', 'dis'];
create_opt_attr_list.rbo = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc', 'rbo', 'far'];

create_opt_attr_list.fcnt = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_dooLk'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_bat'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_tempe'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_binSh'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_fauDn'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_colSn'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_color'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_brigs'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);

global.update_np_attr_list = {};
update_np_attr_list.acp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt'];
update_np_attr_list.csr = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cst', 'cb', 'csi'];
update_np_attr_list.ae = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'api', 'aei'];
update_np_attr_list.cnt = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'cni', 'cbs', 'li'];
update_np_attr_list.sub = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'psn', 'su'];
update_np_attr_list.lcp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'los', 'lot', 'lor', 'loi', 'lon', 'lost', 'aid'];
update_np_attr_list.grp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'mt', 'cnm', 'mtv', 'csy', 'ssi', 'spty'];
update_np_attr_list.nod = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'hsl'];
update_np_attr_list.smd = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr'];
update_np_attr_list.mms =['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'soi'];

update_np_attr_list.fwr = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.bat = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.dvi = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.dvc = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.rbo = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];

update_np_attr_list.fcnt = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_dooLk'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_bat'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_tempe'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_binSh'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_fauDn'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_colSn'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_color'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_brigs'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];

global.update_m_attr_list = {};
update_m_attr_list.acp = [];
update_m_attr_list.csr = [];
update_m_attr_list.ae = [];
update_m_attr_list.cnt = [];
update_m_attr_list.sub = [];
update_m_attr_list.lcp = [];
update_m_attr_list.grp = [];
update_m_attr_list.nod = [];
update_m_attr_list.smd = [];
update_m_attr_list.mms = [];

update_m_attr_list.fwr = [];
update_m_attr_list.bat = [];
update_m_attr_list.dvi = [];
update_m_attr_list.dvc = [];
update_m_attr_list.rbo = [];

update_m_attr_list.fcnt = [];
update_m_attr_list['hd_dooLk'] = [];
update_m_attr_list['hd_bat'] = [];
update_m_attr_list['hd_tempe'] = [];
update_m_attr_list['hd_binSh'] = [];
update_m_attr_list['hd_fauDn'] = [];
update_m_attr_list['hd_colSn'] = [];
update_m_attr_list['hd_color'] = [];
update_m_attr_list['hd_brigs'] = [];

global.update_opt_attr_list = {};
update_opt_attr_list.acp = ['et', 'lbl', 'aa', 'at', 'pv', 'pvs', 'adri', 'apri', 'airi'];
update_opt_attr_list.csr = ['acpi', 'et', 'lbl', 'aa', 'at', 'poa', 'mei', 'rr', 'nl', 'tri', 'srv',
                            'daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'];
update_opt_attr_list.ae = ['acpi', 'et', 'lbl', 'aa', 'at', 'apn', 'poa', 'or', 'nl', 'rr', 'csz', 'srv',
                           'daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
update_opt_attr_list.cnt = ['acpi', 'et', 'lbl', 'aa', 'at', 'mni', 'mbs', 'mia', 'or', 'disr', 'daci'];
update_opt_attr_list.sub = ['acpi', 'et', 'lbl', 'enc', 'exc', 'nu', 'gpi', 'nfu', 'bn', 'rl', 'pn', 'nsp', 'ln', 'nct', 'nec', 'daci'];
update_opt_attr_list.lcp = ['acpi', 'et', 'lbl', 'aa', 'at', 'lou', 'daci', 'lit', 'gta', 'gec', 'rlkl', 'luec'];
update_opt_attr_list.grp = ['acpi', 'et', 'lbl', 'aa', 'at', 'mnm', 'mid', 'macp', 'gn', 'daci', 'nar'];
update_opt_attr_list.nod = ['acpi', 'et', 'lbl', 'aa', 'at', 'ni', 'mgca', 'hcl', 'daci', 'hael'];
update_opt_attr_list.smd = ['acpi', 'et', 'lbl', 'aa', 'at', 'dcrp', 'soe', 'dsp', 'or', 'rels', 'daci', 'vlde'];
update_opt_attr_list.mms =['acpi', 'et', 'lbl', 'aa', 'at', 'asd', 'osd', 'sst', 'daci'];
// cr is not updatable: update_body copies every body attribute as is, and the default policy (only the creator may update or delete a resource without an ACP) decides by cr.

update_opt_attr_list.fwr = ['acpi', 'et', 'lbl', 'dc', 'vr', 'fwnnam', 'url', 'ud', 'uds'];
update_opt_attr_list.bat = ['acpi', 'et', 'lbl', 'dc', 'btl', 'bts'];
update_opt_attr_list.dvi = ['acpi', 'et', 'lbl', 'dc', 'dlb', 'man', 'mod', 'dty', 'fwv', 'swv', 'hwv'];
update_opt_attr_list.dvc = ['acpi', 'et', 'lbl', 'dc', 'can', 'att', 'cas', 'cus', 'ena', 'dis'];
update_opt_attr_list.rbo = ['acpi', 'et', 'lbl', 'dc', 'rbo', 'far'];

update_opt_attr_list.fcnt = ['acpi', 'et', 'lbl', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_dooLk'] = ['acpi', 'et', 'lbl', 'lock', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_bat'] = ['acpi', 'et', 'lbl', 'lvl', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_tempe'] = ['acpi', 'et', 'lbl', 'curT0', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_binSh'] = ['acpi', 'et', 'lbl', 'powerSe', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_fauDn'] = ['acpi', 'et', 'lbl', 'sus', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_colSn'] = ['acpi', 'et', 'lbl', 'colSn', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_color'] = ['acpi', 'et', 'lbl', 'red', 'green', 'blue', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_brigs'] = ['acpi', 'et', 'lbl', 'brigs', 'aa', 'at'].concat(FCNT_R3);
// ── End of attribute lists ──

// Attributes stored in the columns migration 024 adds, per type. Without that migration they are not accepted: the create and update checks of resource.js answer 400-25 (r3_unavailable). daci is in lookup, the others in the table of their type.
var R3_COLUMNS = {
    acp: ['adri', 'apri', 'airi'],
    ae: ['daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'],
    csr: ['daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'],
    cnt: ['daci'],
    cin: ['conr'],
    sub: ['daci'],
    lcp: ['daci', 'lit', 'gta', 'gec', 'aid', 'rlkl', 'luec'],
    grp: ['daci', 'spty', 'nar'],
    nod: ['daci', 'hael', 'hsl'],
    smd: ['daci', 'vlde'],
    mms: ['daci'],
    fcnt: FCNT_R3
};
['hd_dooLk', 'hd_bat', 'hd_tempe', 'hd_binSh', 'hd_fauDn', 'hd_colSn', 'hd_color', 'hd_brigs'].forEach(function (t) {
    R3_COLUMNS[t] = FCNT_R3;
});

// Whether the attribute has no column yet because migration 024 is not recorded
function r3_unavailable(rootnm, attr) {
    return !global.r3_attr_columns && (R3_COLUMNS[rootnm] || []).indexOf(attr) !== -1;
}

exports.R3_COLUMNS = R3_COLUMNS;
exports.r3_unavailable = r3_unavailable;
exports.create_m_attr_list = global.create_m_attr_list;
exports.create_opt_attr_list = global.create_opt_attr_list;
exports.update_np_attr_list = global.update_np_attr_list;
exports.update_m_attr_list = global.update_m_attr_list;
exports.update_opt_attr_list = global.update_opt_attr_list;
