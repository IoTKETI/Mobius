'use strict';
// Response and connection helpers shared by the management process routes, so the auth, user and admin routes follow one contract.
// If the rule for leasing and releasing connections changes, only this file changes.

function fail(res, status, code, message) {
    res.status(status).json({ error: code, message: message });
}
exports.fail = fail;

// Leases a connection and passes it to fn(conn, done). done releases only once. A synchronous exception releases and answers 500.
exports.with_connection = function (db) {
    return function (res, fn) {
        db.getConnection(function (code, conn) {
            if (code !== '200') { return fail(res, 503, 'DB_UNAVAILABLE', '데이터베이스에 연결할 수 없다'); }
            var released = false;
            function done() {
                if (released) { return; }
                released = true;
                db.release(conn);
            }
            try { fn(conn, done); }
            catch (e) {
                done();
                console.error('[manage] 처리 중 예외: ' + ((e && e.stack) || e));
                fail(res, 500, 'INTERNAL', '처리하지 못했다');
            }
        });
    };
};

// Unexpected error: release, log and answer 500. tag is the log prefix (such as '/api/me').
exports.internal = function (tag) {
    return function (res, done, err) {
        if (done) { done(); }
        console.error('[manage] ' + tag + ' 처리 중 오류: ' + ((err && err.message) || err));
        fail(res, 500, 'INTERNAL', '처리하지 못했다');
    };
};

// Final error handler: api.js installs it after the /api routes and server.js after the screen (static) paths. Express passes an error
// only to handlers registered **after** the failing one, so with a single installation the other side's errors reach the default handler,
// which puts err.stack in the body when NODE_ENV is unset. Stacks go only to the log.
//   - broken JSON → 400 BAD_JSON, too large a body → 413 TOO_LARGE
//   - other 4xx (unknown charset or Content-Encoding 415 from body-parser, 404 from send, …) → that status with a fixed message.
//     Body errors (err.type is set) are BAD_BODY, 404 is NOT_FOUND, the rest BAD_REQUEST. These are requester errors, so nothing is logged.
//     err.expose is not looked at: no message is passed through anyway, and the ENOENT 404 from send arrives with expose false
//   - anything else → 500 INTERNAL with a fixed message
exports.error_handler = function (err, req, res, next) {
    if (res.headersSent) { return next(err); }
    if (err && err.type === 'entity.parse.failed') {
        return fail(res, 400, 'BAD_JSON', '본문이 올바른 JSON 이 아니다');
    }
    if (err && err.type === 'entity.too.large') {
        return fail(res, 413, 'TOO_LARGE', '본문이 너무 크다');
    }
    var status = err && (err.status || err.statusCode);
    if (status >= 400 && status < 500) {
        if (err.type) { return fail(res, status, 'BAD_BODY', '본문을 읽을 수 없다'); }
        if (status === 404) { return fail(res, 404, 'NOT_FOUND', '없다'); }
        return fail(res, status, 'BAD_REQUEST', '처리할 수 없는 요청이다');
    }
    console.error('[manage] 처리 중 오류: ' + ((err && err.stack) || err));
    fail(res, 500, 'INTERNAL', '처리하지 못했다');
};

// Account row of the session: null for a missing or suspended account, and that account's sessions are dropped.
// Suspension and deletion dropping the sessions is the main mechanism; this is the safety net for the gap (state changed by another path).
exports.load_active_account = function (ctx) {
    return function (conn, req, cb) {
        var aid = req.console_session.aid;
        ctx.db_sql.select_console_account(conn, aid, function (err, row) {
            if (err) { return cb(err); }
            if (!row || row.status !== 'active') {
                ctx.sessions.drop_account(aid);
                return cb(null, null);
            }
            cb(null, row);
        });
    };
};
