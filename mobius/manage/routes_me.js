'use strict';
// 사용자 라우트 — /api/me/*. 게이트(routes_auth.js)가 로그인한 모든 역할을 통과시킨다.
// 여기서는 언제나 세션의 계정 것만 다룬다 — 남의 aid 를 받는 자리가 없다.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');

var fail = http_util.fail;


exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/me');

    // 세션의 계정 행 — 정지 · 삭제된 계정이면 null (세션도 끊는다)
    var load_account = http_util.load_active_account(ctx);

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
                            var quota = links.quota_of(acct);
                            res.json({ aes: aes, requests: mine, quota: quota, used: lks.length + pending });
                        });
                    });
                });
            });
        });
    });

    // 기기 연동 안내 — 이 AE 로 기기가 Mobius 에 붙는 법. 연결 없음·남의 것·AE 없음·막힌 aei 는 모두 같은 404.
    // path 는 리소스 경로 그대로다(퍼센트 인코딩은 기기 라이브러리 몫).
    app.get('/api/me/aes/guide', function (req, res) {
        var aei = (typeof req.query.aei === 'string') ? req.query.aei : '';
        with_connection(res, function (conn, done) {
            load_account(conn, req, function (err, acct) {
                if (err) { return internal(res, done, err); }
                if (!acct) { done(); return fail(res, 401, 'NO_SESSION', '계정이 없다'); }
                var not_found = function () { done(); return fail(res, 404, 'NOT_FOUND', '없다'); };
                if (aei === '' || links.blocked_aei(aei, ctx)) { return not_found(); }
                db_sql.select_console_link(conn, aei, function (err2, lk) {
                    if (err2) { return internal(res, done, err2); }
                    if (!lk || lk.aid !== acct.aid) { return not_found(); }
                    db_sql.select_ae_rows_by_aei(conn, [aei], function (err3, rows) {
                        if (err3) { return internal(res, done, err3); }
                        var ae = (rows || []).filter(function (r) { return r.sri === aei; })[0];
                        if (!ae) { return not_found(); }
                        done();
                        var base = (typeof ctx.publicCseUrl === 'string' && ctx.publicCseUrl !== '')
                            ? ctx.publicCseUrl.replace(/\/+$/, '') : null;
                        res.json({ base: base, path: '/' + global.usecsebase + '/' + ae.rn, origin: aei });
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
                            console_log.record(ctx, s, 'link_request', err2.code === 'RESERVED_AEI' ? links.mask_origin(aei, ctx) : aei, err2.code);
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
