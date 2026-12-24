'use strict';
// Resource read routes: tree, resource, cin. The user (/api/me) and admin (/api/admin) paths share the code,
// and only authorize differs: for a user the target's owning AE must be among the user's links (links.owner_check),
// an administrator passes without an ownership check. Either way the data is read from the DB and does not go through 7579.
//
// authorize(req, ri, conn, cb(err, { aei, ae })): err is an error with { code, status } (404 NOT_FOUND etc.) or a DB error.
// aei is the owning AE's value when there is one (on the admin path there may be no owning AE: a row without a parent).

var links = require('./links');
var ownership = require('./ownership');
var present = require('./present');
var http_util = require('./http_util');

var fail = http_util.fail;

function not_found() { return links.coded('NOT_FOUND', 404); }

// authorize for users: checks that the session's account has the owning AE among its links
exports.user_authorize = function (ctx) {
    var load_account = http_util.load_active_account(ctx);
    return function (req, ri, conn, cb) {
        load_account(conn, req, function (err, acct) {
            if (err) { return cb(err); }
            if (!acct) { return cb(links.coded('NO_SESSION', 401)); }
            links.owner_check(conn, { aid: acct.aid }, ri, ctx, cb);
        });
    };
};

// authorize for administrators: no ownership check. 404 when there is no row; reports the aei when there is an owning AE.
exports.admin_authorize = function (ctx) {
    return function (req, ri, conn, cb) {
        ctx.db_sql.select_ancestor_rows(conn, ri, function (err, rows) {
            if (err) { return cb(err); }
            var found = (rows || []).some(function (r) { return r.ri === ri; });
            if (!found) { return cb(not_found()); }
            var ae = ownership.owning_ae(rows, ri);
            cb(null, { ae: ae, aei: ae ? ae.sri : null });
        });
    };
};

function decode_cursor(raw, len) {
    if (raw === undefined || raw === null || raw === '') { return { value: null }; }
    var v = null;
    try { v = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8')); } catch (e) { return { bad: true }; }
    if (!Array.isArray(v) || v.length !== len) { return { bad: true }; }
    for (var i = 0; i < len; i++) {
        if (typeof v[i] !== 'string' && !(i === 0 && len === 3 && typeof v[i] === 'number')) { return { bad: true }; }
    }
    return { value: v };
}

function encode_cursor(v) {
    return v ? Buffer.from(JSON.stringify(v), 'utf8').toString('base64url') : null;
}

// A single string query value (an empty string when it comes as an array or object)
function one(v) { return (typeof v === 'string') ? v : ''; }

/** @param opts { prefix, authorize }: authorize is the result of user_authorize(ctx) or admin_authorize(ctx) */
exports.install = function (app, ctx, opts) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;
    var prefix = opts.prefix;
    var authorize = opts.authorize;
    var mask = (prefix === '/api/me');   // masks only on the user path; administrators see the original

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal(prefix);

    // Responds to an authorization error (404) or a DB error. The connection is released through the caller's done.
    function denied(res, done, err) {
        if (err && err.status) { done(); return fail(res, err.status, err.code, err.message); }
        return internal(res, done, err);
    }

    app.get(prefix + '/tree', function (req, res) {
        var ri = one(req.query.ri);
        if (ri === '') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        var cur = decode_cursor(req.query.cursor, 3);
        if (cur.bad) { return fail(res, 400, 'BAD_CURSOR', '잘못된 cursor 다'); }
        with_connection(res, function (conn, done) {
            authorize(req, ri, conn, function (err) {
                if (err) { return denied(res, done, err); }
                db_sql.select_children_page(conn, ri, { after: cur.value, limit: req.query.limit }, function (err2, page) {
                    done();
                    if (err2) { return internal(res, null, err2); }
                    res.json({ rows: page.rows, next: encode_cursor(page.next) });
                });
            });
        });
    });

    app.get(prefix + '/resource', function (req, res) {
        var ri = one(req.query.ri);
        if (ri === '') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        with_connection(res, function (conn, done) {
            authorize(req, ri, conn, function (err, who) {
                if (err) { return denied(res, done, err); }
                db_sql.select_resource_from_url(conn, ri, null, function (err2, rows) {
                    if (err2) { return internal(res, done, err2); }
                    if (!rows || rows.length === 0) { done(); return fail(res, 404, 'NOT_FOUND', '없다'); }
                    present.present(conn, rows[0], function (err3, out) {
                        if (err3) {
                            done();
                            if (err3.code === 'NOT_VISIBLE') { return fail(res, 404, 'NOT_VISIBLE', '한도 밖이라 보이지 않는다'); }
                            if (err3.code === 'RETRIEVAL_DISABLED') { return fail(res, 405, 'RETRIEVAL_DISABLED', '컨테이너가 조회를 막았다'); }
                            if (err3.code === 'UNSUPPORTED_TYPE') { return fail(res, 501, 'UNSUPPORTED_TYPE', '다루지 않는 타입이다'); }
                            return internal(res, null, err3);
                        }
                        // User output masks the superuser and adminOrigin values: seeing them would give the key that skips every ACP
                        if (mask) {
                            var main = out.body && out.body[Object.keys(out.body)[0]];
                            if (main && typeof main === 'object' && typeof main.cr === 'string') { main.cr = links.mask_origin(main.cr, ctx); }
                        }
                        if (out.ty !== 2) { done(); return res.json(out); }
                        // AE: the number of resources other originators created under it, excluding its own aei
                        var own = (who && who.aei) || rows[0].aei || rows[0].sri;
                        db_sql.select_creators_under(conn, ri, function (err4, creators) {
                            done();
                            if (err4) { return internal(res, null, err4); }
                            var others = (creators || []).filter(function (c) { return c.cr !== own; })
                                .map(function (c) { return { cr: mask ? links.mask_origin(c.cr, ctx) : c.cr, n: Number(c.n) }; });
                            if (mask) {
                                // Entries that became equal after masking have their counts merged
                                var merged = [];
                                others.forEach(function (o) {
                                    var same = merged.filter(function (m) { return m.cr === o.cr; })[0];
                                    if (same) { same.n += o.n; } else { merged.push(o); }
                                });
                                others = merged;
                            }
                            out.otherCreators = others;
                            res.json(out);
                        });
                    });
                });
            });
        });
    });

    app.get(prefix + '/cin', function (req, res) {
        var pi = one(req.query.pi);
        if (pi === '') { return fail(res, 400, 'BAD_REQUEST', 'pi 가 필요하다'); }
        var cur = decode_cursor(req.query.cursor, 2);
        if (cur.bad) { return fail(res, 400, 'BAD_CURSOR', '잘못된 cursor 다'); }
        with_connection(res, function (conn, done) {
            authorize(req, pi, conn, function (err) {
                if (err) { return denied(res, done, err); }
                db_sql.select_cnt_disr(conn, pi, function (err2, rows) {
                    if (err2) { return internal(res, done, err2); }
                    if (!rows || rows.length === 0) { done(); return fail(res, 404, 'NOT_FOUND', '컨테이너가 아니다'); }
                    if (require('../responder').as_bool(rows[0].disr)) { done(); return res.json({ disabled: true, rows: [] }); }
                    // Computes the hiding boundary once; null without a query when the limits are not exceeded
                    require('../cin_window').window(conn, pi, function (err3, w) {
                        if (err3) { return internal(res, done, err3); }
                        db_sql.select_cin_page(conn, pi, {
                            before: cur.value, upto: w ? [w.ct, w.ri] : null, limit: req.query.limit
                        }, function (err4, page) {
                            done();
                            if (err4) { return internal(res, null, err4); }
                            res.json({ rows: page.rows, next: encode_cursor(page.next) });
                        });
                    });
                });
            });
        });
    });
};
