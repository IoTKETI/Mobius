'use strict';
// Console auth routes and the /api gate: login, logout, signup, session, credential change.
//
// The install of api.js calls this first. The gate installed here stands before every /api request, so the routes after it
// do not ask about authentication again. **The gate does not read the DB**; it looks only at the session
// register (memory). Account state changes (suspension, role change) are the job of whoever drops the sessions.
//
// ctx: { db, db_sql, sessions, auth: { login_account, login_ip, signup_ip }, lan (whether HTTP from the same network is accepted) }

var moment = require('moment');
var auth = require('./auth');
var accounts = require('./accounts');
var console_log = require('./console_log');
var http_util = require('./http_util');

var fail = http_util.fail;

function duplicate(err) {
    return !!err && (err.code === 'LOGIN_TAKEN' || err.code === 'DUPLICATE_KEY');
}

// Fake stored string compared against when the login does not exist, so it takes the same time (valid format, no password matches)
var DUMMY_STORED = ['scrypt', 16384, 8, 1, Buffer.alloc(16, 1).toString('base64'), Buffer.alloc(64, 2).toString('base64')].join('$');

exports.install = function (app, ctx) {
    var sessions = ctx.sessions;
    var lim = ctx.auth;
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);

    var internal = http_util.internal('인증');

    function start_session(req, res, acct) {
        var kind = auth.kind(req);
        var token = sessions.create({
            aid: acct.aid, login: acct.login, role: acct.role, must_change: !!acct.must_change
        });
        res.setHeader('Set-Cookie', auth.cookie_header(token, kind));
        return token;
    }

    function session_of(req) {
        return sessions.get(auth.parse_cookie(req.headers.cookie)[auth.COOKIE]);
    }

    // ── Gate ──────────────────────────────────────────────────────────────
    var PUBLIC = { '/login': 1, '/logout': 1, '/signup': 1, '/signup/open': 1 };
    var MUST_CHANGE_OK = { '/session': 1, '/account/credentials': 1, '/logout': 1 };
    var ANY_ROLE = { '/session': 1, '/account/credentials': 1 };

    app.use('/api', function (req, res, next) {
        var method = req.method;
        // oneM2M requests (X-M2M-Origin, X-M2M-RI) do not belong to this API; the console screens never send those headers. A subscription notification sent here by nu
        // (a user can set nu to http://127.0.0.1:7580/api/login) would use up the login limit of the loopback IP, so it is cut off before counting.
        if (req.headers['x-m2m-origin'] !== undefined || req.headers['x-m2m-ri'] !== undefined) {
            return fail(res, 400, 'NOT_CONSOLE_REQUEST', '콘솔 API 에 보내는 요청이 아니다');
        }
        if ((method === 'POST' || method === 'PUT' || method === 'DELETE') && !auth.same_origin(req)) {
            return fail(res, 403, 'BAD_ORIGIN', '다른 출처에서 온 요청이다');
        }
        if (!auth.host_ok(req, ctx.lan)) {
            return fail(res, 403, 'BAD_HOST', '이 이름으로는 콘솔을 쓸 수 없다. IP 주소로 접속한다');
        }
        if (PUBLIC[req.path]) { return next(); }
        var s = session_of(req);
        if (!s) { return fail(res, 401, 'NO_SESSION', '로그인이 필요하다'); }
        req.console_session = s;
        if (s.must_change && !MUST_CHANGE_OK[req.path]) {
            return fail(res, 403, 'MUST_CHANGE', '먼저 아이디·비밀번호를 바꿔야 한다');
        }
        if (req.path.indexOf('/me/') === 0 || ANY_ROLE[req.path]) { return next(); }
        if (s.role !== 'admin') { return fail(res, 403, 'ADMIN_ONLY', '관리자만 쓸 수 있다'); }
        next();
    });

    // ── Login ─────────────────────────────────────────────────────────────
    app.post('/api/login', function (req, res) {
        var kind = auth.kind(req, ctx.lan);
        if (kind === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
        var ip = auth.client_ip(req);
        if (lim.login_ip.hit(ip) > lim.login_ip.max) {
            return fail(res, 429, 'TOO_MANY', '시도가 너무 많다. 잠시 뒤에 다시 한다');
        }
        var b = req.body || {};
        var login = (typeof b.login === 'string') ? b.login : '';
        var password = (typeof b.password === 'string') ? b.password : '';
        // Key for the limit counter, cut short so long strings cannot grow the register
        var key = login.slice(0, 64);
        if (lim.login_account.locked(key)) {
            return fail(res, 423, 'LOCKED', '실패가 많아 잠겼다. 잠시 뒤에 다시 한다');
        }
        // The attempt is counted **before** the async work (DB, scrypt); counting after it would let concurrent guesses all pass under the limit.
        // It is cleared below on success.
        var n = lim.login_account.hit(key);
        var became_locked = (n === lim.login_account.max);
        function bad_credentials(row) {
            if (became_locked) {
                console_log.record(ctx, { aid: row ? row.aid : null, login: login, role: row ? row.role : '' },
                    'login_locked', login, 'locked');
            }
            return fail(res, 401, 'BAD_CREDENTIALS', '아이디 또는 비밀번호가 맞지 않다');
        }
        // A login that breaks the rules is not looked up in the DB; no account can break them. MySQL's utf8_bin ignores trailing
        // spaces when comparing ('alice ' matches the alice row), which would only add keys to the limit register and inflate the attempt count.
        if (accounts.check_login(login)) {
            return accounts.verify_password(password, DUMMY_STORED, function () { bad_credentials(null); });
        }
        with_connection(res, function (conn, done) {
            db_sql.select_console_account_by_login(conn, login, function (err, row) {
                if (err) { return internal(res, done, err); }
                accounts.verify_password(password, row ? row.pw_hash : DUMMY_STORED, function (err2, ok) {
                    if (err2) { return internal(res, done, err2); }
                    if (!row || !ok) {
                        done();
                        return bad_credentials(row);
                    }
                    // The password was right: the refusals below (default password, suspension) are not guesses, so the counted attempt is cleared
                    lim.login_account.clear(key);
                    if (password === accounts.DEFAULT_PASSWORD && kind !== 'local') {
                        done();
                        return fail(res, 403, 'DEFAULT_PASSWORD_LOCAL_ONLY',
                            '기본 비밀번호는 서버에서 직접(127.0.0.1 또는 ssh -L)만 쓸 수 있다');
                    }
                    if (row.status !== 'active') {
                        done();
                        return fail(res, 403, 'SUSPENDED', '정지된 계정이다');
                    }
                    db_sql.update_console_account(conn, row.aid,
                        { last_login: moment().utc().format('YYYYMMDDTHHmmss') },
                        function (err3) {
                            done();
                            if (err3) { console.error('[manage] last_login 을 못 남겼다: ' + (err3.message || err3)); }
                            start_session(req, res, row);
                            res.json({ login: row.login, role: row.role, mustChange: !!row.must_change });
                        });
                });
            });
        });
    });

    app.post('/api/logout', function (req, res) {
        var token = auth.parse_cookie(req.headers.cookie)[auth.COOKIE];
        if (token) { sessions.drop(token); }
        res.setHeader('Set-Cookie', auth.clear_cookie_header(auth.kind(req)));
        res.json({ ok: true });
    });

    // ── Signup ────────────────────────────────────────────────────────────
    app.get('/api/signup/open', function (req, res) {
        with_connection(res, function (conn, done) {
            accounts.signup_open(conn, function (err, open) {
                done();
                if (err) { return internal(res, null, err); }
                res.json({ open: !!open });
            });
        });
    });

    app.post('/api/signup', function (req, res) {
        if (auth.kind(req, ctx.lan) === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
        if (lim.signup_ip.hit(auth.client_ip(req)) > lim.signup_ip.max) {
            return fail(res, 429, 'TOO_MANY', '시도가 너무 많다. 잠시 뒤에 다시 한다');
        }
        var b = req.body || {};
        with_connection(res, function (conn, done) {
            accounts.signup_open(conn, function (err, open) {
                if (err) { return internal(res, done, err); }
                if (!open) {
                    done();
                    return fail(res, 403, 'SIGNUP_CLOSED', '가입을 받지 않는다');
                }
                if (b.login === accounts.DEFAULT_LOGIN) {
                    done();
                    return fail(res, 400, 'RESERVED_LOGIN', '쓸 수 없는 아이디다');
                }
                accounts.create_account(conn, { login: b.login, password: b.password, role: 'user' }, function (err2, aid) {
                    done();
                    if (err2) {
                        if (err2.code === 'BAD_LOGIN') { return fail(res, 400, 'BAD_LOGIN', '아이디는 영소문자·숫자·_.- 3~32자다'); }
                        if (err2.code === 'BAD_PASSWORD') { return fail(res, 400, 'BAD_PASSWORD', '비밀번호는 ' + accounts.PASSWORD_MIN + '자 이상이다'); }
                        if (duplicate(err2)) { return fail(res, 409, 'LOGIN_TAKEN', '이미 있는 아이디다'); }
                        return internal(res, null, err2);
                    }
                    start_session(req, res, { aid: aid, login: b.login, role: 'user', must_change: 0 });
                    res.status(201).json({ login: b.login, role: 'user', mustChange: false });
                });
            });
        });
    });

    // ── Credential change ─────────────────────────────────────────────────
    // The session response itself (GET /api/session) is sent by api.js together with the screen settings; login, role and mustChange are added there.

    app.post('/api/account/credentials', function (req, res) {
        if (auth.kind(req, ctx.lan) === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
        var s = req.console_session;
        var b = req.body || {};
        var key = s.login.slice(0, 64);
        if (lim.login_account.locked(key)) {
            return fail(res, 423, 'LOCKED', '실패가 많아 잠겼다. 잠시 뒤에 다시 한다');
        }
        // Count the attempt first (same reason as login). It is cleared below on success.
        lim.login_account.hit(key);
        with_connection(res, function (conn, done) {
            db_sql.select_console_account(conn, s.aid, function (err, row) {
                if (err) { return internal(res, done, err); }
                if (!row) {
                    done();
                    sessions.drop_account(s.aid);
                    return fail(res, 401, 'NO_SESSION', '로그인이 필요하다');
                }
                accounts.verify_password(typeof b.current === 'string' ? b.current : '', row.pw_hash, function (err2, ok) {
                    if (err2) { return internal(res, done, err2); }
                    if (!ok) {
                        done();
                        return fail(res, 401, 'BAD_CREDENTIALS', '현재 비밀번호가 맞지 않다');
                    }
                    lim.login_account.clear(key);
                    if (accounts.check_password(b.password)) {
                        done();
                        return fail(res, 400, 'BAD_PASSWORD', '비밀번호는 ' + accounts.PASSWORD_MIN + '자 이상이다');
                    }
                    var fields = { must_change: 0 };
                    if (b.login !== undefined && b.login !== null) {
                        if (accounts.check_login(b.login)) {
                            done();
                            return fail(res, 400, 'BAD_LOGIN', '아이디는 영소문자·숫자·_.- 3~32자다');
                        }
                        // admin can be kept only by the account whose login is admin now
                        if (b.login === accounts.DEFAULT_LOGIN && row.login !== accounts.DEFAULT_LOGIN) {
                            done();
                            return fail(res, 400, 'RESERVED_LOGIN', '쓸 수 없는 아이디다');
                        }
                        if (b.login !== row.login) { fields.login = b.login; }
                    }
                    accounts.hash_password(b.password, function (err3, stored) {
                        if (err3) { return internal(res, done, err3); }
                        fields.pw_hash = stored;
                        db_sql.update_console_account(conn, row.aid, fields, function (err4) {
                            done();
                            if (err4) {
                                if (duplicate(err4)) { return fail(res, 409, 'LOGIN_TAKEN', '이미 있는 아이디다'); }
                                return internal(res, null, err4);
                            }
                            // Drop every other session of this account and give a new session to this request only
                            sessions.drop_account(row.aid);
                            var login = fields.login || row.login;
                            start_session(req, res, { aid: row.aid, login: login, role: row.role, must_change: 0 });
                            res.json({ login: login, role: row.role, mustChange: false });
                        });
                    });
                });
            });
        });
    });
};
