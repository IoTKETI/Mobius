'use strict';
// Presents one resource in the same shape as a GET (rcn 1) on 7579, from a row the management process read directly from the DB.
//
// Follows the order in which 7579 builds the response: target lookup (a cin outside the limits does not exist) → disr check after the access check →
// makeObject → cni and cbs of a container set to the visible ones → remove_no_value → shape.single.
// The code that builds the response is the core's, called rather than copied, so it changes along with the core.
//
// Core modules (resource, responder) read globals (usecsebase and so on) when required. The management process calls this function
// after conf_load has finished, so they are required **at call time** (not at the top).
// Errors are told apart by err.code: NOT_VISIBLE (cin outside the limits), RETRIEVAL_DISABLED (cin whose parent cnt has disr true),
// UNSUPPORTED_TYPE (row of a type this CSE does not handle).

var cin_window = require('../cin_window');
var db_sql = require('../sql_action');

function coded(code) {
    var e = new Error(code);
    e.code = code;
    return e;
}

// row is the row select_resource_from_url gave (lookup + type table). A copy is used so it is not changed in place.
// callback(err, { ty, ri, body })
//
// **Never throws.** This function is called inside DB callbacks, where a synchronous exception ends the management process: whatever throws,
// at the start or inside an async callback, ends in callback(e) (once). If callback itself throws, that is only logged and callback is not called again.
exports.present = function (conn, row, callback) {
    var finished = false;
    function end(err, result) {
        if (finished) { return; }
        finished = true;
        callback(err, result);
    }
    // Wraps an async callback: a throw inside becomes end(e)
    function guard(fn) {
        return function () {
            try {
                return fn.apply(null, arguments);
            } catch (e) {
                if (finished) { console.error('[present] callback 이 던졌다: ' + ((e && e.message) || e)); return; }
                end(e);
            }
        };
    }

    try {
        var resource = require('../resource');   // also sets global.makeObject
        var responder = require('../responder');

        var ty = Number(row.ty);
        var rootnm = responder.typeRsrc[ty];
        if (!rootnm) { return end(coded('UNSUPPORTED_TYPE')); }
        var copy = JSON.parse(JSON.stringify(row));
        var ri = copy.ri;   // body_of turns ri into sri in place, so the structured path is kept beforehand

        var render = function () {
            global.makeObject(copy);
            var obj = {};
            obj[rootnm] = copy;
            var fake = { headers: { rootnm: rootnm }, query: {} };
            // A container counts only the visible cin; no query when it is within the limits
            var shown = (ty === 3) ? cin_window.present : function (c, r, cb) { cb(null); };
            shown(conn, copy, guard(function (perr) {
                if (perr) { return end(perr); }
                resource.remove_no_value(fake, obj);
                var body = responder.body_of({ shape: 'single', rootnm: rootnm, body: obj }, 1);
                end(null, { ty: ty, ri: ri, body: body });
            }));
        };

        if (ty !== 4) { return render(); }

        // A cin outside the limits comes first: 7579 answers a hidden cin with 404 at target lookup and checks disr after that
        cin_window.target_hidden(conn, copy, guard(function (herr, is_hidden) {
            if (herr) { return end(herr); }
            if (is_hidden) { return end(coded('NOT_VISIBLE')); }
            db_sql.select_cnt_disr(conn, copy.pi, guard(function (derr, rows) {
                if (derr) { return end(derr); }
                if (rows && rows.length > 0 && responder.as_bool(rows[0].disr)) { return end(coded('RETRIEVAL_DISABLED')); }
                render();
            }));
        }));
    } catch (e) {
        end(e);
    }
};
