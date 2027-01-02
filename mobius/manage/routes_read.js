'use strict';
// 리소스 조회 라우트 — tree · resource · cin. 사용자(/api/me)와 관리자(/api/admin)가 같은 코드를 쓰고
// 다른 것은 authorize 하나다: 사용자는 대상의 소유 AE 가 자기 연결에 있어야 하고(links.owner_check),
// 관리자는 소유 확인 없이 통과한다. 어느 쪽이든 읽는 것은 DB 이고 7579 를 지나지 않는다.
//
// authorize(req, ri, cb(err, { aei, ae })) — err 는 { code, status } 를 가진 오류(404 NOT_FOUND 등)거나 DB 오류.
// aei 는 소유 AE 가 있으면 그 값이다(관리자 경로의 소유 AE 는 없을 수도 있다 — 부모 없는 행).

var links = require('./links');
var ownership = require('./ownership');
var present = require('./present');
var http_util = require('./http_util');

var fail = http_util.fail;

function not_found() { return links.coded('NOT_FOUND', 404); }

// 사용자용 authorize — 세션의 계정이 소유 AE 를 연결로 가졌는지 본다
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

// 관리자용 authorize — 소유 확인은 없다. 행이 없으면 404, 소유 AE 가 있으면 aei 를 알려 준다.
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

// 단일 문자열 쿼리 값(배열·객체로 오면 빈 문자열)
function one(v) { return (typeof v === 'string') ? v : ''; }

/**
 * @param opts { prefix, authorize } — authorize 는 user_authorize(ctx) 나 admin_authorize(ctx) 의 결과
 */
exports.install = function (app, ctx, opts) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;
    var prefix = opts.prefix;
    var authorize = opts.authorize;
    var mask = (prefix === '/api/me');   // 사용자 경로만 가린다 — 관리자는 원본을 본다

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal(prefix);

    // 권한 오류(404)와 DB 오류를 가려 응답한다. 반납은 부르는 쪽이 한다.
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
                        // 사용자 출력에서는 수퍼유저·adminOrigin 값을 가린다(R12) — 그 값을 보면 모든 ACP 를 건너뛰는 열쇠가 된다
                        if (mask) {
                            var main = out.body && out.body[Object.keys(out.body)[0]];
                            if (main && typeof main === 'object' && typeof main.cr === 'string') { main.cr = links.mask_origin(main.cr, ctx); }
                        }
                        if (out.ty !== 2) { done(); return res.json(out); }
                        // AE — 다른 원본이 그 아래에 만든 리소스의 개수. 자기 aei 는 뺀다
                        var own = (who && who.aei) || rows[0].aei || rows[0].sri;
                        db_sql.select_creators_under(conn, ri, function (err4, creators) {
                            done();
                            if (err4) { return internal(res, null, err4); }
                            var others = (creators || []).filter(function (c) { return c.cr !== own; })
                                .map(function (c) { return { cr: mask ? links.mask_origin(c.cr, ctx) : c.cr, n: Number(c.n) }; });
                            if (mask) {
                                // 가려서 같아진 항목은 개수를 합친다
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
                    // 숨는 경계를 한 번 구한다 — 넘지 않았으면 질의 없이 null
                    require('../cin_window').window(conn, pi, function (err3, w) {
                        if (err3) { return internal(res, done, err3); }
                        if (w && w.gone) { done(); return fail(res, 404, 'NOT_FOUND', '컨테이너가 아니다'); }      // 그 사이 지워졌다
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
