'use strict';
/**
 * Container disableRetrieval (disr): when true, retrieving or deleting a contentInstance under it is rejected with OPERATION_NOT_ALLOWED (405-6). TS-0004 7.4.7.2.2 (retrieve), 7.4.7.2.4 (delete), 7.4.27.2.2/7.4.27.2.4 (latest), 7.4.28.2.2/7.4.28.2.4 (oldest); Release 2 (V2.7.1) and Release 3 (V3.11.2) agree.
 *
 * la and ol pass the same check, since get_resource_from_url turns the target into that cin.
 *
 * Not blocked, because the specification does not cover them:
 *   - cin creation
 *   - discovery (fu=1), which returns addresses only
 *   - responses that carry children, such as container retrieval with rcn=4, and notification bodies
 *
 * Checked after authorization (authorize_and_run), so a requester without access learns nothing about disr. The superuser is blocked too: disr is a state of the resource, not a permission.
 */
var db_sql = require('./sql_action');
var responder = require('./responder');

var CIN = 4;

/** When the target is a cin, reads the parent container's disr and returns '405-6' if it is true; null when allowed, '500-1' on a DB failure. */
function check(connection, target, callback) {
    if (!target || target.ty != CIN || !target.pi) {
        callback(null);
        return;
    }
    db_sql.select_cnt_disr(connection, target.pi, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        if (rows && rows.length > 0 && responder.as_bool(rows[0].disr)) {
            callback('405-6');
            return;
        }
        callback(null);
    });
}

/** Wraps resource.retrieve or resource.delete for the run slot of authorize_and_run. The callback is passed through unchanged. */
function guard(run) {
    return function (request, response, callback) {
        var target = request.targetObject[Object.keys(request.targetObject)[0]];
        check(request.db_connection, target, function (code) {
            if (code) {
                callback(code);
                return;
            }
            run(request, response, callback);
        });
    };
}

exports.check = check;
exports.guard = guard;
