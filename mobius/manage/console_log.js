'use strict';
// Console log: who did what, one line each in console_log.
// Logging is an extra: when no connection can be borrowed or the insert fails, the work goes on and the failure is only logged.

var TARGET_MAX = 400;

// The table charset is utf8 (3 bytes), so characters outside the BMP (emoji etc.) are rejected on insert; each one is replaced with ?.
function clean(s, max) {
    var t = String(s === undefined || s === null ? '' : s)
        .replace(/[\ud800-\udbff][\udc00-\udfff]/g, '?')
        .replace(/[\ud800-\udfff]/g, '?');
    return t.length > max ? t.slice(0, max) : t;
}

exports.clean = clean;
exports.TARGET_MAX = TARGET_MAX;

/**
 * @param ctx    { db, db_sql }
 * @param actor  { aid, login, role }
 * @param done   (optional) called after recording, for tests to wait on. Called without an error even on failure.
 */
exports.record = function (ctx, actor, action, target, result, done) {
    var fin = (typeof done === 'function') ? done : function () {};
    var a = actor || {};
    var entry = {
        aid: (a.aid === undefined || a.aid === null) ? null : a.aid,
        login: clean(a.login, 32),
        role: clean(a.role, 8),
        action: clean(action, 40),
        target: clean(target, TARGET_MAX),
        result: clean(result, 20)
    };
    try {
        ctx.db.getConnection(function (code, conn) {
            if (code !== '200') {
                console.error('[console_log] 커넥션을 못 빌려 기록을 건너뛴다 (' + entry.action + ')');
                return fin();
            }
            var released = false;
            function release() {
                if (released) { return; }
                released = true;
                try { ctx.db.release(conn); } catch (e) { /* already released */ }
            }
            try {
                ctx.db_sql.insert_console_log(conn, entry, function () {
                    release();
                    fin();
                });
            } catch (e) {
                release();
                console.error('[console_log] 기록 실패 (' + entry.action + '): ' + (e.message || e));
                fin();
            }
        });
    } catch (e) {
        console.error('[console_log] 기록 실패 (' + entry.action + '): ' + (e.message || e));
        fin();
    }
};
