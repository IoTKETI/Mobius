// create: resource creation (lookup and the body tables).
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');
var con_value = require('../con_value');   // stored string and type letter (con_type) of cin con

var common = require('./common');
var put_r3 = common.put_r3;
var rl_text = common.rl_text;
var ACP_R3 = common.ACP_R3;
var AE_R3 = common.AE_R3;
var AE_R3_JSON = common.AE_R3_JSON;

// The common entry point every resource creation goes through first (insert_cb / insert_acp /
// insert_ae / insert_cnt / insert_cin / insert_sub / ... about twenty callers).
//
// Values are bound, never spliced into the SQL text, so no manual escaping is needed.
// An undefined obj.acpi is stored as [].

exports.insert_lookup = function (connection, obj, callback) {
    facade.run(facade.k('lookup').insert(put_r3({
        pi: obj.pi,
        ri: obj.ri,
        ty: obj.ty,
        ct: obj.ct,
        st: obj.st,
        rn: obj.rn,
        lt: obj.lt,
        et: obj.et,
        acpi: JSON.stringify(obj.acpi || []),
        // lbl is stored with 4-space indentation; readers JSON.parse it, and the stored form is kept for consistency with existing rows.
        lbl: JSON.stringify(obj.lbl || [], null, 4),
        at: JSON.stringify(obj.at || []),
        aa: JSON.stringify(obj.aa || []),
        sri: obj.sri,
        spi: obj.spi,

        // Copies of the CIN's size and format; discovery's sza / szb / cty read these without joining cin. Null for non-CIN resources (0 would be indistinguishable from an empty body).
        cs: (obj.ty == 4 && obj.cs != null) ? obj.cs : null,
        cnf: (obj.ty == 4 && obj.cnf != null) ? obj.cnf : null
    // daci (dynamicAuthorizationConsultationIDs) belongs to every type with acpi, so it is next to acpi in lookup (024). Types without daci, such as cin, leave the column out and it stays NULL.
    }, obj, ['daci'], ['daci'])), connection, callback);
};

exports.insert_cb = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // csz (contentSerialization) is a column of 024; cb.js sets it only when the switch is on.
            var qb = facade.k('cb').insert(put_r3({
                ri: obj.ri,
                cst: obj.cst,
                csi: obj.csi,
                srt: JSON.stringify(obj.srt),
                poa: JSON.stringify(obj.poa),
                nl: obj.nl,
                ncp: obj.ncp,
                srv: JSON.stringify(obj.srv)
            }, obj, ['csz'], ['csz']));

            facade.run(qb, connection, function (err2, results2) {
                if (!err2) {
                    callback(err2, results2);
                    return;
                }
                // The cb insert failed; remove the lookup row inserted above.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(err2, results2);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.insert_acp = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (err) {
            callback(err, results);
            return;
        }

        // adri, apri and airi (m2m:listOfURIs) are columns of 024, stored and returned only, not evaluated.
        facade.run(facade.k('acp').insert(put_r3({
            ri: obj.ri,
            pv: JSON.stringify(obj.pv),
            pvs: JSON.stringify(obj.pvs)
        }, obj, ACP_R3, ACP_R3)), connection, function (err2, results2) {
            if (!err2) {
                callback(err2, results2);
                return;
            }

            // The body insert failed; remove the lookup row so it does not stay orphaned.
            facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection, function () {
                callback(err2, results2);
            });
        });
    });
};

exports.insert_ae = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, (err, results) => {
        if (!err) {
            facade.run(facade.k('ae').insert(put_r3({
                ri: obj.ri,
                apn: obj.apn,
                api: obj.api,
                aei: obj.aei,
                poa: JSON.stringify(obj.poa || []),
                or: obj.or,
                nl: obj.nl,
                rr: obj.rr,
                // csz is a list. Drivers bind an array differently, so it is stored as JSON like srv and makeObject parses it.
                csz: JSON.stringify(obj.csz || []),
                srv: JSON.stringify(obj.srv || [])
            }, obj, AE_R3, AE_R3_JSON)), connection, function (aerr, ares) {
                if (!aerr) {
                    callback(aerr, ares);
                    return;
                }
                // The ae insert failed; remove the lookup row inserted above.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(aerr, ares);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.insert_cnt = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            facade.run(facade.k('cnt').insert({
                ri: obj.ri,
                cr: obj.cr,
                mni: obj.mni,
                mbs: obj.mbs,
                mia: obj.mia,
                cni: obj.cni,
                cbs: obj.cbs,
                li: obj.li,
                or: obj.or,
                disr: obj.disr
            }), connection, function (cerr, cres) {
                if (!cerr) {
                    callback(cerr, cres);
                    return;
                }
                // The cnt insert failed; remove the lookup row inserted above.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(cerr, cres);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

global.getType = function (p) {
    var type = 'string';
    if (Array.isArray(p)) {
        type = 'array';
    }
    else if (typeof p === 'string') {
        try {
            var _p = JSON.parse(p);
            if (typeof _p === 'object') {
                type = 'string_object';
            }
            else {
                type = 'string';
            }
        } catch (e) {
            type = 'string';
            return type;
        }
    }
    else if (p != null && typeof p === 'object') {
        type = 'object';
    }
    else {
        type = 'other';
    }

    return type;
};

exports.insert_cin = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            // build_cin has already normalized it; done again for other callers (unchanged when equal).
            obj.con = con_value.normalize(obj.con);
            var stored = con_value.encode(obj.con);

            var row = {
                ri: obj.ri,
                pi: obj.pi,
                cr: obj.cr,
                cnf: obj.cnf,
                cs: obj.cs,
                or: obj.or,
                con: stored.text
            };
            // The con_type column comes from migration 020. Without it (switch false) the column is not written, so cin writes keep working on a DB without the column (mobius/db_bootstrap.js).
            if (global.cin_has_con_type) {
                row.con_type = stored.type;
            }
            // conr (m2m:contentRef) is a column of 024, written only when sent (put_r3).
            put_r3(row, obj, ['conr'], ['conr']);
            facade.run(facade.k('cin').insert(row), connection, function (ierr, ires) {
                if (!ierr) {
                    callback(ierr, ires);
                    return;
                }
                // The cin insert failed; remove the lookup row inserted above.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(ierr, ires);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

// ---------------------------------------------------------------------------
// Creation of resources whose body lives in a single table.
//
// Every entry has the same shape: insert into lookup -> insert into the body table -> roll back lookup if the body insert fails. Only the table name and the column list differ, and each column name is the key of the same name in obj. A new resource type is one more row in this table.
//
//   [table, columns (space separated), columns stored as JSON, columns of 024 (written only when there is a value, put_r3)]
var BODY_TABLES = {
    insert_grp:      ['grp',  'ri cr mt cnm mnm mid macp mtv csy gn', 'mid macp spty nar', 'spty nar'],
    // lcp.cr is NOT NULL without a default, so cr is part of the column list.
    insert_lcp:      ['lcp',  'ri los lou lot lor loi lon lost cr', 'gta', 'lit gta gec aid rlkl luec'],
    insert_fcnt:     ['fcnt', 'ri cnd cr', '', 'or nl'],

    // The eight hd_* entries all use the fcnt table and differ in one middle column. The key is the export name; the caller (resource.js) uses the same spelling.
    insert_hd_dooLk: ['fcnt', 'ri cnd lock cr', '', 'or nl'],
    insert_hd_bat:   ['fcnt', 'ri cnd lvl cr', '', 'or nl'],
    insert_hd_tempe: ['fcnt', 'ri cnd curT0 cr', '', 'or nl'],
    insert_hd_binSh: ['fcnt', 'ri cnd powerSe cr', '', 'or nl'],
    insert_hd_fauDn: ['fcnt', 'ri cnd sus cr', '', 'or nl'],
    insert_hd_colSn: ['fcnt', 'ri cnd colSn cr', '', 'or nl'],
    insert_hd_brigs: ['fcnt', 'ri cnd brigs cr', '', 'or nl'],
    insert_hd_color: ['fcnt', 'ri cnd red green blue cr', '', 'or nl'],

    // mgmtObj family.
    insert_fwr:      ['mgo',  'ri mgd objs obps dc vr fwnnam url ud uds', 'uds'],
    insert_bat:      ['mgo',  'ri mgd objs obps dc btl bts'],
    insert_dvi:      ['mgo',  'ri mgd objs obps dc dlb man mod dty fwv swv hwv'],
    insert_dvc:      ['mgo',  'ri mgd objs obps dc can att cas cus ena dis', 'cas'],
    insert_rbo:      ['mgo',  'ri mgd objs obps dc rbo far'],

    insert_nod:      ['nod',  'ri ni hcl mgca cr', 'hael hsl', 'hael hsl'],
    insert_csr:      ['csr',  'ri cst poa cb csi mei tri rr nl srv', 'poa srv esi csz dcse ape',
                      'esi trn csz dcse mtcc egid tren ape'],
    insert_smd:      ['smd',  'ri cr dsp dcrp soe rels or', 'rels', 'vlde'],
    // multimediaSession of Release 3 (46): osd and asd are lists of SDP strings, stored as JSON (migrations/023).
    insert_mms:      ['mms',  'ri soi asd osd sst cr', 'asd osd']
};

function make_body_insert(name, table, cols, json_cols, r3_cols) {
    return function (connection, obj, callback) {

        _this.insert_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }

            var row = {};
            cols.forEach(function (c) {
                // JSON columns default to [] as in insert_ae / insert_cnt, so an undefined attribute cannot crash the worker.
                if (json_cols.indexOf(c) >= 0) {
                    row[c] = JSON.stringify(obj[c] || []);
                    return;
                }
                // undefined and null are stored as an empty string. The builder would send them as NULL and most columns of these tables are NOT NULL; an attribute the client did not send (or sent as null) is stored as 'not filled'. Filling type-specific defaults belongs to each build_* function.
                row[c] = (obj[c] === undefined || obj[c] === null) ? '' : obj[c];
            });
            put_r3(row, obj, r3_cols, json_cols);

            facade.run(facade.k(table).insert(row), connection, function (err2, results2) {
                if (!err2) {
                    callback(err2, results2);
                    return;
                }

                // The body insert failed; remove the lookup row so it does not stay orphaned (an orphan row breaks discovery).
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(err2, results2);
                    });
            });
        });
    };
}

Object.keys(BODY_TABLES).forEach(function (name) {
    var t = BODY_TABLES[name];
    exports[name] = make_body_insert(
        name, t[0], t[1].split(' '), (t[2] || '').split(' ').filter(Boolean), (t[3] || '').split(' ').filter(Boolean));
});
// ---------------------------------------------------------------------------

exports.insert_sub = function (connection, obj, callback) {
    _this.insert_lookup(connection, obj, function (err, results) {
        if (!err) {
            facade.run(facade.k('sub').insert({
                ri: obj.ri,
                pi: obj.pi,
                enc: JSON.stringify(obj.enc || {}),
                exc: obj.exc,
                nu: JSON.stringify(obj.nu || []),
                gpi: obj.gpi,
                nfu: obj.nfu,
                bn: JSON.stringify(obj.bn || {}),
                rl: rl_text(obj.rl),
                psn: obj.psn,
                pn: obj.pn,
                nsp: obj.nsp,
                ln: obj.ln,
                nct: obj.nct,
                nec: obj.nec,
                cr: obj.cr,
                su: obj.su
            }), connection, function (serr, sres) {
                if (!serr) {
                    callback(serr, sres);
                    return;
                }
                // The sub insert failed; remove the lookup row inserted above.
                facade.run(facade.k('lookup').where({ ri: obj.ri }).del(), connection,
                    function () {
                        callback(serr, sres);
                    });
            });
        }
        else {
            callback(err, results);
        }
    });
};

// The writes of a cin create. create_action in resource.js calls it inside one transaction (connection belongs to that transaction).
// With the cin insert trigger (MySQL 028 or 029, SQLite 029) only the two inserts, lookup and cin, are sent; the trigger raises the parent's cni, cbs and st in the same statement as the cin insert.
// Without it the application raises the parent counters and st before the two inserts (update_parent_counters, parent lookup and then cnt). On a server with only the insert trigger of 026 (MySQL without 028 and 029) the lookup insert locks the parent cnt, so locking the parent lookup after the inserts would reverse the order of a container delete (lookup, then cnt by FK) and deadlock. It is one transaction, so a failed insert also undoes what was raised first.
exports.create_cin = function (connection, obj, pi, callback) {
    if (global.cin_insert_trigger) { return _this.insert_cin(connection, obj, callback); }
    _this.update_parent_counters(connection, pi, parseInt(obj.cs, 10), function (err, results) {
        if (err) { return callback(err, results); }
        _this.insert_cin(connection, obj, callback);
    });
};
