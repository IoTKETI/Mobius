'use strict';
// 콘솔 인증 라우트와 /api 게이트 — 로그인 · 로그아웃 · 가입 · 세션 · 자격 변경.
//
// api.js 의 install 이 가장 먼저 부른다. 여기서 건 게이트가 /api 의 모든 요청 앞에 서므로
// 뒤에 오는 라우트는 인증 여부를 다시 묻지 않는다. **게이트는 DB 를 읽지 않는다** — 세션
// 장부(메모리)만 본다. 계정 상태(정지 · 역할 변경)는 세션을 끊는 쪽이 책임진다.
//
// ctx: { db, db_sql, sessions, auth: { login_account, login_ip, signup_ip } }

var moment = require('moment');
var auth = require('./auth');
var accounts = require('./accounts');
var console_log = require('./console_log');

function fail(res, status, code, message) {
    res.status(status).json({ error: code, message: message });
}

function duplicate(err) {
    return !!err && (err.code === 'LOGIN_TAKEN' || err.code === 'DUPLICATE_KEY');
}

// 아이디가 없을 때도 같은 시간을 쓰도록 비교할 가짜 저장 문자열(형식만 맞고 맞는 비밀번호는 없다)
var DUMMY_STORED = ['scrypt', 16384, 8, 1, Buffer.alloc(16, 1).toString('base64'), Buffer.alloc(64, 2).toString('base64')].join('$');

exports.install = function (app, ctx) {
    var sessions = ctx.sessions;
    var lim = ctx.auth;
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
        console.error('[manage] 인증 처리 중 오류: ' + ((err && err.message) || err));
        fail(res, 500, 'INTERNAL', '처리하지 못했다');
    }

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

    // ── 게이트 ────────────────────────────────────────────────────────────
    var PUBLIC = { '/login': 1, '/logout': 1, '/signup': 1, '/signup/open': 1 };
    var MUST_CHANGE_OK = { '/session': 1, '/account/credentials': 1, '/logout': 1 };
    var ANY_ROLE = { '/session': 1, '/account/credentials': 1 };

    app.use('/api', function (req, res, next) {
        var method = req.method;
        if ((method === 'POST' || method === 'PUT' || method === 'DELETE') && !auth.same_origin(req)) {
            return fail(res, 403, 'BAD_ORIGIN', '다른 출처에서 온 요청이다');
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

    // ── 로그인 ────────────────────────────────────────────────────────────
    app.post('/api/login', function (req, res) {
        var kind = auth.kind(req);
        if (kind === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
        var ip = auth.client_ip(req);
        if (lim.login_ip.hit(ip) > lim.login_ip.max) {
            return fail(res, 429, 'TOO_MANY', '시도가 너무 많다. 잠시 뒤에 다시 한다');
        }
        var b = req.body || {};
        var login = (typeof b.login === 'string') ? b.login : '';
        var password = (typeof b.password === 'string') ? b.password : '';
        // 한도 계산용 키 — 긴 문자열이 장부를 키우지 못하게 자른다
        var key = login.slice(0, 64);
        if (lim.login_account.locked(key)) {
            return fail(res, 423, 'LOCKED', '실패가 많아 잠겼다. 잠시 뒤에 다시 한다');
        }
        // 시도를 비동기 일(DB · scrypt) **앞에서** 센다 — 뒤에서 세면 동시에 보낸 추측이 모두 한도 앞을 통과한다.
        // 맞으면 아래에서 clear 한다.
        var n = lim.login_account.hit(key);
        var became_locked = (n === lim.login_account.max);
        function bad_credentials(row) {
            if (became_locked) {
                console_log.record(ctx, { aid: row ? row.aid : null, login: login, role: row ? row.role : '' },
                    'login_locked', login, 'locked');
            }
            return fail(res, 401, 'BAD_CREDENTIALS', '아이디 또는 비밀번호가 맞지 않다');
        }
        // 규칙에 맞지 않는 아이디는 DB 에 묻지 않는다 — 어떤 계정도 이 규칙을 못 넘는다. MySQL 의 utf8_bin 은
        // 끝 공백을 무시하고 비교해('alice ' 가 alice 행에 맞는다) 한도 장부의 키만 늘려 시도 수를 부풀리게 된다.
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
                    // 비밀번호가 맞았다 — 아래의 거절(기본 비밀번호 · 정지)은 추측이 아니므로 센 몫을 지운다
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

    // ── 가입 ──────────────────────────────────────────────────────────────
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
        if (auth.kind(req) === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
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

    // ── 자격 변경 ─────────────────────────────────────────────────────────
    // 세션 자체 응답(GET /api/session)은 api.js 가 화면용 설정과 함께 낸다 — login · role · mustChange 를 거기서 붙인다.

    app.post('/api/account/credentials', function (req, res) {
        if (auth.kind(req) === 'insecure') { return fail(res, 400, 'INSECURE', 'HTTPS 로 접속해야 한다'); }
        var s = req.console_session;
        var b = req.body || {};
        var key = s.login.slice(0, 64);
        if (lim.login_account.locked(key)) {
            return fail(res, 423, 'LOCKED', '실패가 많아 잠겼다. 잠시 뒤에 다시 한다');
        }
        // 시도를 먼저 센다(로그인과 같은 까닭). 맞으면 아래에서 clear 한다.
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
                        // admin 은 지금 아이디가 admin 인 계정만 그대로 쓸 수 있다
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
                            // 이 계정의 다른 세션은 모두 끊고, 이 요청에만 새 세션을 준다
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
