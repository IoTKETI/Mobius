'use strict';
// 관리자 라우트 — /api/admin/*. 게이트(routes_auth.js)가 관리자가 아니면 403 ADMIN_ONLY 로 막는다.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');

var fail = http_util.fail;


exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/admin');

    // 대기 요청을 aei 로 묶는다 — 같은 aei 를 두 사람이 요청했으면 한 묶음에 둘이 보인다.
    app.get('/api/admin/link-requests', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_console_link_requests(conn, { status: 'pending' }, function (err, reqs) {
                if (err) { return internal(res, done, err); }
                var order = [];
                var groups = Object.create(null);
                reqs.forEach(function (r) {
                    if (!groups[r.aei]) { groups[r.aei] = []; order.push(r.aei); }
                    groups[r.aei].push({ rid: r.rid, login: r.login, memo: r.memo, requested_at: r.requested_at });
                });
                db_sql.select_ae_rows_by_aei(conn, order, function (err2, rows) {
                    done();
                    if (err2) { return internal(res, null, err2); }
                    var by_aei = Object.create(null);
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
