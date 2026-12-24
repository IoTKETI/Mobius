/**
 * Per-type write tables: create (create_action) and update (update_action) pick sql_action's write function by ty.
 *
 * **A new type adds one line to each of the two tables here.**
 * test/type-writers.test.js checks the tables against the former if-else chain for every ty 0-100 and for the mgd and moduleclass branches.
 *
 * The key is String(ty): a comparison such as `ty == '1'` matches a string ty character for character and a numeric ty by its integer's
 * digits, which is the same as looking up the table by String(ty) ('01', ' 1' and '3.0' match no branch either way).
 *
 * Write functions are looked up as `db_sql[name]` when called, so a test can swap in `db_sql.<name> = stand-in`.
 */
'use strict';

var db_sql = require('./sql_action');
var db_errors = require('./db/errors');
var shape = require('./shape');
var responder = require('./responder');
var cin_window = require('./cin_window');

// moduleclass short name → write function name. The pair is decided by shape.hd_short (create) and shape.cnd_short (update).
var HD_INSERT = {
    dooLk: 'insert_hd_dooLk', bat: 'insert_hd_bat', tempe: 'insert_hd_tempe', binSh: 'insert_hd_binSh',
    fauDn: 'insert_hd_fauDn', colSn: 'insert_hd_colSn', color: 'insert_hd_color', brigs: 'insert_hd_brigs'
};
var HD_UPDATE = {
    dooLk: 'update_hd_dooLk', bat: 'update_hd_bat', tempe: 'update_hd_tempe', binSh: 'update_hd_binSh',
    fauDn: 'update_hd_fauDn', colSn: 'update_hd_colSn', color: 'update_hd_color', brigs: 'update_hd_brigs'
};

// mgmtObj mgd → write function name. Only five (1001 fwr, 1006 bat, 1007 dvi, 1008 dvc, 1009 rbo).
// Currently unreachable: type_resolver rejects concrete mgmtObj types with 400-3 first (deliberately; see the comment there).
var MGO_INSERT = { 1001: 'insert_fwr', 1006: 'insert_bat', 1007: 'insert_dvi', 1008: 'insert_dvc', 1009: 'insert_rbo' };
var MGO_UPDATE = { 1001: 'update_fwr', 1006: 'update_bat', 1007: 'update_dvi', 1008: 'update_dvc', 1009: 'update_rbo' };

// flexContainer and the eight home device moduleclasses: create and update treat these nine ty as one branch
var FCNT_TY = ['28', '91', '92', '93', '94', '95', '96', '97', '98'];

function own(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
}

// ── Create ──
//
// Table value: function (request, obj, rootnm) → write(conn, done), or a reason code (a string: nothing is written and the request ends with that code).
// write writes only through the conn of the transaction create_action opened, and passes failures up through done (header of create_action).

function insert(name) {
    return function (request, obj) {
        return function (conn, done) { db_sql[name](conn, obj, done); };
    };
}

var CREATE = {
    '1': insert('insert_acp'),
    '2': insert('insert_ae'),

    // A child was created, so the parent's stateTag goes up inside the same transaction. The parent lookup row is locked first (st) and cnt is only read (the EXISTS of update_parent_st), the same order as a container delete (the rule in the header of migrations/029). The response is sent after the update completes.
    '3': function (request, obj) {
        var parent_rootnm = Object.keys(request.targetObject)[0];
        return function (conn, done) {
            db_sql.insert_cnt(conn, obj, function (err, results) {
                if (err) { return done(err, results); }
                db_sql.update_parent_st(conn, request.targetObject[parent_rootnm], done);
            });
        };
    },

    // With the cin insert trigger (MySQL 028 or 029, SQLite 029) the parent's cni, cbs and st are raised by that trigger in the same statement as the cin insert; the application sends only the two inserts, lookup and cin. The parent row lock is taken by the last statement (the cin insert) and released at the commit right after.
    // Without the trigger the application raises the parent counters and st before the two inserts, inside the same transaction (sql_action.create_cin).
    //
    // cin over the limits (mni, mbs) are not deleted here: they are hidden when read (mobius/cin_window.js, TS-0004 7.4.7.2.1) and removed by the periodic sweep (mobius/periodic_jobs.js).
    '4': function (request, obj) {
        var parent_rootnm = Object.keys(request.targetObject)[0];
        obj.st = parseInt(request.targetObject[parent_rootnm].st, 10) + 1;
        request.targetObject[parent_rootnm].st = obj.st;
        return function (conn, done) {
            db_sql.create_cin(conn, obj, request.targetObject[parent_rootnm].ri, done);
        };
    },

    '9': insert('insert_grp'),
    '10': insert('insert_lcp'),

    // An mgd that is none of the five: 400-53, returned as a code like the sibling branches. Currently unreachable (type_resolver
    // rejects concrete mgmtObj types first); it is the first branch that runs once mgmtObj creation is enabled.
    '13': function (request, obj) {
        var name = own(MGO_INSERT, Number(obj.mgd));   // same as a loose comparison obj.mgd == 1001
        return name ? insert(name)(request, obj) : '400-53';
    },

    '14': insert('insert_nod'),
    '16': insert('insert_csr'),

    // Nothing else to do: the sub row just inserted is the delivery list (notification routing reads the sub table).
    '23': insert('insert_sub'),

    '24': insert('insert_smd'),

    // multimediaSession (Release 3).
    '46': insert('insert_mms')
};

// moduleclass short name. Not a device fcnt and not a known pair (rootnm, cnd): an unknown pair, 405-15.
function create_fcnt(request, obj, rootnm) {
    var hd = shape.hd_short(rootnm, obj.cnd);
    if (rootnm == 'fcnt' && obj.cnd.includes('org.onem2m.home.device.')) {
        return insert('insert_fcnt')(request, obj);
    }
    if (hd !== null) {
        return insert(HD_INSERT[hd])(request, obj);
    }
    return '405-15';
}
FCNT_TY.forEach(function (ty) { CREATE[ty] = create_fcnt; });

/** Write for create. Returns write(conn, done), or a reason code when nothing is written (400-36 for a type not in the table). */
exports.create_write = function (request, obj, rootnm) {
    var make = own(CREATE, String(request.ty));
    return make ? make(request, obj, rootnm) : '400-36';
};

// ── Update ──
//
// Table value: function (request, obj, rootnm, callback). callback('200') on success, callback(reason code) on failure.
// Updates are mostly not wrapped in a transaction; they write through the request's connection (request.db_connection). The exception is the container (3): when the body has mni or mbs,
// update_cnt runs inside the transaction that stores the hiding boundary (cin_window.freeze; '3' below).

function write_failed(ty, results) {
    console.log('[update_action] ty=' + ty + ' error: ' +
                (results.driverCode || results.code) + ' / ' + results.message);
}

function update(name) {
    return function (request, obj, rootnm, callback) {
        db_sql[name](request.db_connection, obj, function (err, results) {
            if (!err) {
                callback('200');
                return;
            }
            write_failed(request.ty, results);
            callback('500-1');
        });
    };
}

var UPDATE = {
    '1': update('update_acp'),
    '2': update('update_ae'),

    // Raising a limit would bring hidden cin (outside the old limits) back within the limits and make them visible again. Hidden cin are not deleted: the boundary in effect at that moment
    // is stored as b and the new limits are written in the same transaction (freeze in mobius/cin_window.js); what is at or below b is hidden whatever the limits.
    // Deleting them inside the request instead would have no time limit: lowering and then raising the limits of a large container could keep the request running for days. Only the periodic sweep deletes.
    // The boundary is computed from the limits now in the DB (the old ones), so it is right for cin that arrived meanwhile too. It is not limited to raising: whenever the body has mni or mbs
    // (also null, back to the retention policy value) the boundary is stored. Storing a boundary does not change the visible cin, so it is safe at any time, and deciding by the values in the DB
    // is simpler. Without either in the body the limits stay as they are and nothing is locked.
    '3': function (request, obj, rootnm, callback) {
        var ty = request.ty;
        var body = request.pc && request.pc[rootnm];
        var limits = !!body && (Object.prototype.hasOwnProperty.call(body, 'mni') ||
                                Object.prototype.hasOwnProperty.call(body, 'mbs'));
        function write(conn, done) {
            db_sql.get_cni_count(conn, obj, function (cni, cbs, st) {
                obj.cni = cni;
                obj.cbs = cbs;
                obj.st = st + 1;
                db_sql.update_cnt(conn, obj, done);
            });
        }
        var run = limits
            ? function (cb) {
                cin_window.freeze(request.db_connection, obj.ri, null, write, function (err, res) {
                    cb(err, err ? res : res.res);
                });
            }
            : function (cb) { write(request.db_connection, cb); };
        run(function (err, results) {
            if (err) {
                console.log('[update_action] ty=' + ty + ' error: ' + db_errors.text(results));
                return callback('500-1');
            }
            // cni and cbs in the response count only visible cin; update_cnt does not write them, so the stored values do not matter. This runs after the commit and sees the b just stored.
            cin_window.present(request.db_connection, obj, function (verr, vres) {
                if (verr) {
                    console.log('[update_action] ty=' + ty + ' 보이는 cin 을 세지 못했다: ' + db_errors.text(vres));
                }
                callback('200');
            });
        });
    },

    '9': update('update_grp'),
    '10': update('update_lcp'),

    // The body root must be the name of that mgd (otherwise 400-51). All five go through update(), so they share one call signature.
    '13': function (request, obj, rootnm, callback) {
        if (responder.mgoType[obj.mgd] != rootnm) {
            callback('400-51');
            return;
        }
        var name = own(MGO_UPDATE, Number(obj.mgd));
        if (!name) {
            callback('400-53');
            return;
        }
        update(name)(request, obj, rootnm, callback);
    },

    '14': update('update_nod'),
    '16': update('update_csr'),

    // Nothing else to do: the updated sub row is the delivery list (notification routing reads the sub table).
    '23': update('update_sub'),

    '24': update('update_smd'),
    '46': update('update_mms')
};

// UPDATE looks only at cnd, not at rootnm. This asymmetry with create (which checks the pair) is kept as is.
function update_fcnt(request, obj, rootnm, callback) {
    var hd = shape.cnd_short(obj.cnd);
    if (obj.cnd.includes('org.onem2m.home.device.')) {
        update('update_fcnt')(request, obj, rootnm, callback);
    }
    else if (hd !== null) {
        update(HD_UPDATE[hd])(request, obj, rootnm, callback);
    }
    else {
        callback('400-53');
    }
}
FCNT_TY.forEach(function (ty) { UPDATE[ty] = update_fcnt; });

/** Write for update. callback('200') or callback(reason code). 400-52 for a type not in the table. */
exports.update_write = function (request, obj, rootnm, callback) {
    var run = own(UPDATE, String(request.ty));
    if (!run) {
        callback('400-52');
        return;
    }
    run(request, obj, rootnm, callback);
};

// Tests check the table keys
exports._CREATE_TYPES = Object.keys(CREATE);
exports._UPDATE_TYPES = Object.keys(UPDATE);
