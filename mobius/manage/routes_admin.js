'use strict';
// 관리자 라우트 — /api/admin/*. 게이트(routes_auth.js)가 관리자가 아니면 403 ADMIN_ONLY 로 막는다.

var links = require('./links');
var console_log = require('./console_log');

function fail(res, status, code, message) {
    res.status(status).json({ error: code, message: message });
}

exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    function with_connection(res, fn) {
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
                fail(res, 500, 'INTERNAL', String(e.message || e));
            }
        });
    }

    function internal(res, done, err) {
        if (done) { done(); }
        console.error('[manage] /api/admin 처리 중 오류: ' + ((err && err.message) || err));
        fail(res, 500, 'INTERNAL', '처리하지 못했다');
    }

    // 대기 요청을 aei 로 묶는다 — 같은 aei 를 두 사람이 요청했으면 한 묶음에 둘이 보인다.
    app.get('/api/admin/link-requests', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_console_link_requests(conn, { status: 'pending' }, function (err, reqs) {
                if (err) { return internal(res, done, err); }
                var order = [];
                var groups = {};
                reqs.forEach(function (r) {
                    if (!groups[r.aei]) { groups[r.aei] = []; order.push(r.aei); }
                    groups[r.aei].push({ rid: r.rid, login: r.login, memo: r.memo, requested_at: r.requested_at });
                });
                db_sql.select_ae_rows_by_aei(conn, order, function (err2, rows) {
                    done();
                    if (err2) { return internal(res, null, err2); }
                    var by_aei = {};
                    rows.forEach(function (r) { by_aei[r.sri] = r; });
                    res.json(order.map(function (aei) {
                        return { aei: aei, ae: by_aei[aei] ? { rn: by_aei[aei].rn } : null, requests: groups[aei] };
                    }));
                });
            });
        });
    });

    function decide(action, fn) {
        app.post('/api/admin/link-requests/:rid/' + action, function (req, res) {
            var rid = Number(req.params.rid);
            if (!(rid > 0) || Math.floor(rid) !== rid) { return fail(res, 404, 'NO_REQUEST', '그런 요청이 없다'); }
            with_connection(res, function (conn, done) {
                fn(conn, rid, req.console_session, function (err, aei) {
                    done();
                    var s = req.console_session;
                    var target = String(aei || rid);
                    if (err) {
                        if (err.status) {
                            console_log.record(ctx, s, 'link_' + action, target, err.code);
                            return fail(res, err.status, err.code, err.message);
                        }
                        return internal(res, null, err);
                    }
                    console_log.record(ctx, s, 'link_' + action, target, 'ok');
                    res.json({ ok: true, aei: aei });
                });
            });
        });
    }

    decide('approve', links.approve);
    decide('reject', links.reject);
};
