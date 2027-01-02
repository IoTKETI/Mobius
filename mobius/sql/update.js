// update: resource updates (lookup and the body tables).
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');

var common = require('./common');
var put_r3 = common.put_r3;
var rl_text = common.rl_text;
var ACP_R3 = common.ACP_R3;
var AE_R3 = common.AE_R3;
var AE_R3_JSON = common.AE_R3_JSON;


exports.update_cb_poa_csi = function (connection, poa, csi, srt, ri, callback) {
    console.time('update_cb_poa_csi ' + ri);
    facade.run(facade.k('cb').update({ poa: poa, csi: csi, srt: srt }).where({ ri: ri }),
        connection, function (err, results) {
            console.timeEnd('update_cb_poa_csi ' + ri);
            callback(err, results);
        });
};

// srv (supportedReleaseVersions) of the CSEBase, rewritten by cb.js at every boot so the cb row of an existing installation follows a change of the list.
exports.update_cb_srv = function (connection, obj, callback) {
    facade.run(facade.k('cb').update({ srv: JSON.stringify(obj.srv) }).where({ ri: obj.ri }), connection, callback);
};

// csz (contentSerialization) of the CSEBase. A column of 024, so separate from update_cb_poa_csi; cb.js calls it at boot only when the switch (global.r3_attr_columns) is on.
exports.update_cb_csz = function (connection, obj, callback) {
    facade.run(facade.k('cb').update({ csz: JSON.stringify(obj.csz) }).where({ ri: obj.ri }), connection, callback);
};


// subl is not written here or anywhere else: notification routing reads the sub table (select_subs_by_pi) and the column was dropped by migration 015.
exports.update_lookup = function (connection, obj, callback) {
    facade.run(facade.k('lookup').update(put_r3({
        lt: obj.lt,
        acpi: JSON.stringify(obj.acpi),
        et: obj.et,
        st: obj.st,
        lbl: JSON.stringify(obj.lbl),
        at: JSON.stringify(obj.at),
        aa: JSON.stringify(obj.aa)
    }, obj, ['daci'], ['daci'])).where({ ri: obj.ri }), connection, function (err, results) {
        callback(err, results);
    });
};


// lookup and acp are updated in one transaction; a half-applied update would leave resource metadata and access policy out of step.
exports.update_acp = function (connection, obj, callback) {
    facade.transaction(connection, function (conn, finish) {
        _this.update_lookup(conn, obj, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('acp').update(put_r3({
                pv: JSON.stringify(obj.pv),
                pvs: JSON.stringify(obj.pvs)
            }, obj, ACP_R3, ACP_R3)).where({ ri: obj.ri }), conn, function (err2, results2) {
                finish(err2, err2 ? results2 : results);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

exports.update_ae = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // Every attribute an update can set (update_opt_attr_list.ae) is written. nl is NOT NULL, so '' when absent.
            facade.run(facade.k('ae').where({ ri: obj.ri }).update(put_r3({
                apn: obj.apn,
                poa: JSON.stringify(obj.poa || []),
                or: obj.or,
                rr: obj.rr,
                nl: (obj.nl === undefined || obj.nl === null) ? '' : obj.nl,
                csz: JSON.stringify(obj.csz || []),
                srv: JSON.stringify(obj.srv || [])
            }, obj, AE_R3, AE_R3_JSON)), connection, function (uerr, ures) {
                callback(uerr, ures);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_cnt = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // cni and cbs are not written: a client cannot change them, and the values here were read at the start of the request, so writing them would overwrite cin that came and went meanwhile. The create and delete paths (or the triggers, 026) count.
            facade.run(facade.k('cnt').where({ ri: obj.ri }).update({
                mni: obj.mni,
                mbs: obj.mbs,
                mia: obj.mia,
                li: obj.li,
                or: obj.or,
                disr: obj.disr
            }), connection, function (uerr, ures) {
                callback(uerr, ures);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_grp = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            // A client cannot change mt, cnm and mtv, but the CSE does in an update: a new mid changes cnm, SET_MIXED sets mt to 0, and the result of the member check goes to mtv (validate_members in mobius/grp.js). Written as strings: the row may hold numbers or booleans after response normalisation, and MySQL stores a bound true as '1'.
            facade.run(facade.k('grp').update(put_r3({
                mt: String(obj.mt),
                cnm: String(obj.cnm),
                mtv: String(obj.mtv),
                mnm: obj.mnm,
                mid: JSON.stringify(obj.mid),
                macp: JSON.stringify(obj.macp),
                gn: obj.gn
            }, obj, ['nar'], ['nar'])).where({ ri: obj.ri }), connection, function (err2, results2) {
                if (!err2) {
                }
                callback(err2, results2);
            });
        }
        else {
            callback(err, results);
        }
    });
};

exports.update_lcp = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (!err) {
            facade.run(facade.k('lcp').update(put_r3({ lou: obj.lou, lon: obj.lon }, obj,
                ['lit', 'gta', 'gec', 'rlkl', 'luec'], ['gta']))
                .where({ ri: obj.ri }), connection, function (err2, results2) {
                if (!err2) {
                }
                callback(err2, results2);
            });
        }
        else {
            callback(err, results);
        }
    });
};

// Updates of moduleclass resources (hd_*) come here too (update_action in resource.js). or and nl are columns of 024 and are written only when there is a value; without one the fcnt statement is not issued, since the builder throws on an empty update.
exports.update_fcnt = function (connection, obj, callback) {
    _this.update_lookup(connection, obj, function (err, results) {
        if (err) {
            callback(err, results);
            return;
        }
        var row = put_r3({}, obj, ['or', 'nl'], []);
        if (Object.keys(row).length === 0) {
            callback(err, results);
            return;
        }
        facade.run(facade.k('fcnt').update(row).where({ ri: obj.ri }), connection, function (err2, results2) {
            callback(err2, err2 ? results2 : results);
        });
    });
};

// Updates for the eight hd_* branches: updates lookup and only that branch's columns of fcnt.
// Unlike BODY_UPDATES, undefined is not turned into an empty string; obj's values are passed as they are
// (the builder drops undefined keys, so attributes that were not sent do not appear in SET).
// The exported names are looked up by name (HD_UPDATE in mobius/type_writers.js).
var HD_UPDATES = {
    update_hd_dooLk: ['lock'],
    update_hd_bat: ['lvl'],
    update_hd_tempe: ['curT0'],
    update_hd_binSh: ['powerSe'],
    update_hd_fauDn: ['sus'],
    update_hd_colSn: ['colSn'],
    update_hd_brigs: ['brigs'],
    update_hd_color: ['red', 'green', 'blue']
};

function make_hd_update(cols) {
    return function (connection, obj, callback) {
        _this.update_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }
            var row = {};
            cols.forEach(function (c) { row[c] = obj[c]; });
            facade.run(facade.k('fcnt').update(row).where({ ri: obj.ri }), connection, function (err2, results2) {
                callback(err2, results2);
            });
        });
    };
}

Object.keys(HD_UPDATES).forEach(function (name) {
    exports[name] = make_hd_update(HD_UPDATES[name]);
});

// ---------------------------------------------------------------------------
// Update of resources whose body lives in a single table.
//
// Counterpart of BODY_TABLES: update lookup -> update the body table. There is no rollback: a failed body UPDATE leaves lookup's lt/st changed.
//
// The column list differs from creation: creation writes all columns, update only the mutable ones (mgo's mgd/objs/obps are written at creation only), hence a separate table.
//
//   [table, columns to set (space separated), columns stored as JSON, columns of 024 (written only when there is a value, put_r3)]
var BODY_UPDATES = {
    update_fwr: ['mgo', 'dc vr fwnnam url ud uds', 'uds'],
    update_bat: ['mgo', 'dc btl bts'],
    update_dvi: ['mgo', 'dc dlb man mod dty fwv swv hwv'],
    update_dvc: ['mgo', 'dc can att cas cus ena dis', 'cas'],
    update_rbo: ['mgo', 'dc rbo far'],
    // hcl can be updated since Release 3; hsl cannot, so it is not written.
    update_nod: ['nod', 'ni mgca hcl', 'hael', 'hael'],
    update_csr: ['csr', 'poa mei tri rr nl srv', 'poa srv esi csz dcse ape', 'esi trn csz dcse mtcc egid tren ape'],
    update_smd: ['smd', 'dsp dcrp soe rels or', 'rels', 'vlde'],
    update_mms: ['mms', 'asd osd sst', 'asd osd']
};

function make_body_update(name, table, cols, json_cols, r3_cols) {
    return function (connection, obj, callback) {

        _this.update_lookup(connection, obj, function (err, results) {
            if (err) {
                callback(err, results);
                return;
            }

            var row = {};
            cols.forEach(function (c) {
                // Unlike creation, no || [] default: an attribute that was not sent must not be overwritten with an empty array.
                if (json_cols.indexOf(c) >= 0) {
                    row[c] = JSON.stringify(obj[c]);
                    return;
                }
                // undefined / null are stored as an empty string as at creation; the builder would send NULL and fail on NOT NULL columns.
                row[c] = (obj[c] === undefined || obj[c] === null) ? '' : obj[c];
            });
            put_r3(row, obj, r3_cols, json_cols);

            facade.run(facade.k(table).update(row).where({ ri: obj.ri }), connection,
                function (err2, results2) {
                    callback(err2, results2);
                });
        });
    };
}

Object.keys(BODY_UPDATES).forEach(function (name) {
    var t = BODY_UPDATES[name];
    exports[name] = make_body_update(
        name, t[0], t[1].split(' '), (t[2] || '').split(' ').filter(Boolean), (t[3] || '').split(' ').filter(Boolean));
});
// ---------------------------------------------------------------------------

exports.update_sub = function (connection, obj, callback) {
    facade.transaction(connection, function (conn, finish) {
        _this.update_lookup(conn, obj, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('sub').update({
                enc: JSON.stringify(obj.enc),
                exc: obj.exc,
                nu: JSON.stringify(obj.nu),
                gpi: obj.gpi,
                nfu: obj.nfu,
                bn: JSON.stringify(obj.bn),
                rl: rl_text(obj.rl),
                pn: obj.pn,
                nsp: obj.nsp,
                ln: obj.ln,
                nct: obj.nct,
                nec: obj.nec
            }).where({ ri: obj.ri }), conn, function (err2, results2) {
                finish(err2, err2 ? results2 : results);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};
