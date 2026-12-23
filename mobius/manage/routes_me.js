'use strict';
// 사용자 라우트 — /api/me/*. 게이트(routes_auth.js)가 로그인한 모든 역할을 통과시킨다.
// 여기서는 언제나 세션의 계정 것만 다룬다 — 남의 aid 를 받는 자리가 없다.

var accounts = require('./accounts');
var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');

var fail = http_util.fail;


exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/me');

    // 세션의 계정 행 — 정지 · 삭제된 계정이면 null
    function load_account(conn, req, cb) {
        db_sql.select_console_account(conn, req.console_session.aid, cb);
    }

    app.get('/api/me/aes', function (req, res) {
        with_connection(res, function (conn, done) {
            load_account(conn, req, function (err, acct) {
                if (err) { return internal(res, done, err); }
                if (!acct) { done(); return fail(res, 401, 'NO_SESSION', '계정이 없다'); }
                db_sql.select_console_links_by_aid(conn, acct.aid, function (err2, lks) {
                    if (err2) { return internal(res, done, err2); }
                    db_sql.select_ae_rows_by_aei(conn, lks.map(function (l) { return l.aei; }), function (err3, rows) {
                        if (err3) { return internal(res, done, err3); }
                        db_sql.select_console_link_requests_by_aid(conn, acct.aid, {}, function (err4, reqs) {
                            done();
                            if (err4) { return internal(res, null, err4); }
                            var by_aei = Object.create(null);
                            rows.forEach(function (r) { by_aei[r.sri] = r; });
                            var aes = lks.map(function (l) {
                                var r = by_aei[l.aei];
                                if (!r) { return { aei: l.aei, exists: false, ri: null, rn: null, lbl: null, ct: null, lt: null, et: null }; }
                                return { aei: l.aei, exists: true, ri: r.ri, rn: r.rn, lbl: r.lbl, ct: r.ct, lt: r.lt, et: r.et };
                            });
                            // 본인의 요청만 — 메모는 싣지 않는다(남의 메모는 애초에 읽지 않는다)
                            var mine = reqs.filter(function (r) { return r.status !== 'approved'; }).map(function (r) {
                                return { rid: r.rid, aei: r.aei, status: r.status, requested_at: r.requested_at };
                            });
                            var pending = reqs.filter(function (r) { return r.status === 'pending'; }).length;
                            var quota = Number(acct.ae_quota);
                            if (!(quota >= 0)) { quota = accounts.DEFAULT_QUOTA; }
                            res.json({ aes: aes, requests: mine, quota: quota, used: lks.length + pending });
                        });
                    });
                });
            });
        });
    });

    app.post('/api/me/link-requests', function (req, res) {
        var b = req.body || {};
        var aei = (typeof b.aei === 'string') ? b.aei : '';
        with_connection(res, function (conn, done) {
            load_account(conn, req, function (err, acct) {
                if (err) { return internal(res, done, err); }
                if (!acct) { done(); return fail(res, 401, 'NO_SESSION', '계정이 없다'); }
                links.request_link(conn, acct, aei, b.memo, ctx, function (err2, rid) {
                    done();
                    var s = req.console_session;
                    if (err2) {
                        if (err2.status) {
                            console_log.record(ctx, s, 'link_request', aei, err2.code);
                            return fail(res, err2.status, err2.code, err2.message);
                        }
                        return internal(res, null, err2);
                    }
                    console_log.record(ctx, s, 'link_request', aei, 'ok');
                    res.status(201).json({ rid: rid });
                });
            });
        });
    });
};
