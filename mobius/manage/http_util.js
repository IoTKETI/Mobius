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

// 마지막 오류 처리기 — api.js 가 /api 라우트 뒤에, server.js 가 화면(정적) 경로 뒤에 건다. Express 는 오류를
// 등록 순서상 **뒤에** 있는 처리기로만 넘기므로 한 곳만 걸면 다른 쪽 오류가 기본 처리기로 간다 — 그것은
// NODE_ENV 가 없으면 err.stack 을 본문에 낸다. 스택은 로그로만 간다.
//   - 깨진 JSON → 400 BAD_JSON, 큰 본문 → 413 TOO_LARGE
//   - 그 밖의 4xx(body-parser 의 모르는 charset · Content-Encoding 415, send 의 404 등) → 그 상태 그대로, 문구는 고정.
//     본문 오류(err.type 이 있다)는 BAD_BODY, 404 는 NOT_FOUND, 나머지는 BAD_REQUEST. 요청자 쪽 오류라 로그를 남기지 않는다.
//     err.expose 는 보지 않는다 — 메시지를 싣지 않으므로 상관없고, send 의 ENOENT 404 는 expose 가 false 로 온다
//   - 그 밖은 500 INTERNAL 고정 문구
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
