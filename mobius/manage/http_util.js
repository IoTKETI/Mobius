'use strict';
// 관리 프로세스 라우트가 같이 쓰는 응답·커넥션 도구 — 인증·사용자·관리자 라우트가 한 계약을 쓰게 한다.
// 커넥션을 빌리고 반납하는 규약이 바뀌면 여기만 고친다.

function fail(res, status, code, message) {
    res.status(status).json({ error: code, message: message });
}
exports.fail = fail;

// 커넥션을 하나 빌려 fn(conn, done) 에 넘긴다. done 은 한 번만 반납한다. 동기 예외는 반납하고 500.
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

// 예상 밖 오류 — 반납하고 로그를 남기고 500. tag 는 로그 머리말('인증' 등).
exports.internal = function (tag) {
    return function (res, done, err) {
        if (done) { done(); }
        console.error('[manage] ' + tag + ' 처리 중 오류: ' + ((err && err.message) || err));
        fail(res, 500, 'INTERNAL', '처리하지 못했다');
    };
};

// 세션의 계정 행 — 없거나 정지된 계정이면 null 이고 그 계정의 세션을 끊는다.
// 정지·삭제가 세션을 끊는 것이 본 장치이고, 이것은 그 틈(다른 경로로 상태가 바뀐 경우)을 막는 방어선이다.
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
