'use strict';
// User routes: /api/me/*. The gate (routes_auth.js) lets every signed-in role through.
// They always handle only the session's own account: no route takes another account's aid.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');

var fail = http_util.fail;


exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/me');

    // The session's account row; null for a suspended or deleted account (the session is dropped too)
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
                            // Only the user's own requests, without the memo (other users' memos are never read)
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

    // Device guide: how a device connects to Mobius with this AE. No link, another user's link, no AE and a blocked aei all give the same 404.
    // path is the resource path as is (percent-encoding is left to the device library).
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
