'use strict';
// 콘솔 기록 — 누가 무엇을 했는지 한 줄씩 console_log 에 남긴다.
// 기록은 부가 기능이다: 커넥션을 못 빌리거나 삽입이 실패해도 하던 일을 막지 않고 로그만 남긴다.

var TARGET_MAX = 400;

// 표 문자셋이 utf8(3바이트)이라 BMP 밖 문자(이모지 등)는 저장에서 거부된다 — 하나씩 ? 로 바꾼다.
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
 * @param done   (선택) 기록이 끝난 뒤 — 시험이 기다리는 용도. 실패해도 오류 없이 부른다.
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
                try { ctx.db.release(conn); } catch (e) { /* 이미 반납 */ }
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
