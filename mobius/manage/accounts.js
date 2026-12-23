'use strict';
// 콘솔 계정의 규칙과 저장 — 아이디 · 비밀번호 검사, scrypt 해시, 기본 관리자, 마지막 관리자 보호.
// SQL 은 mobius/sql/console.js 에 있고 여기서는 sql_action(모아 내보내기)으로만 부른다.

var crypto = require('crypto');
var moment = require('moment');
var db_sql = require('../sql_action');

var DEFAULT_LOGIN = 'admin';
var DEFAULT_PASSWORD = 'admin';
var LOGIN_RE = /^[a-z0-9_.-]{3,32}$/;
var PASSWORD_MIN = 8;
var DEFAULT_QUOTA = 20;

// scrypt 비용 — 저장 문자열에 같이 적으므로 나중에 올려도 옛 해시를 계속 검증한다.
var SCRYPT_N = 16384, SCRYPT_R = 8, SCRYPT_P = 1, KEYLEN = 64, SALT_BYTES = 16;
// 저장 문자열이 요구하는 비용의 상한 — 깨진·악의적 값이 메모리를 먹지 못하게 한다.
var N_MAX = 65536, R_MAX = 16, P_MAX = 4, MAXMEM = 256 * 1024 * 1024;

exports.DEFAULT_LOGIN = DEFAULT_LOGIN;
exports.DEFAULT_PASSWORD = DEFAULT_PASSWORD;
exports.LOGIN_RE = LOGIN_RE;
exports.PASSWORD_MIN = PASSWORD_MIN;
exports.DEFAULT_QUOTA = DEFAULT_QUOTA;

function now() { return moment().utc().format('YYYYMMDDTHHmmss'); }

function coded(code) {
    var e = new Error(code);
    e.code = code;
    return e;
}

exports.check_login = function (login) {
    return (typeof login === 'string' && LOGIN_RE.test(login)) ? null : 'BAD_LOGIN';
};

exports.check_password = function (pw) {
    return (typeof pw === 'string' && pw.length >= PASSWORD_MIN) ? null : 'BAD_PASSWORD';
};

exports.hash_password = function (pw, callback) {
    var salt = crypto.randomBytes(SALT_BYTES);
    crypto.scrypt(String(pw), salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM }, function (err, key) {
        if (err) { return callback(err); }
        callback(null, ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), key.toString('base64')].join('$'));
    });
};

// 저장 문자열의 비용으로 다시 계산해 timingSafeEqual 로 비교한다. 모양이 틀리면 던지지 않고 false.
exports.verify_password = function (pw, stored, callback) {
    var parts = (typeof stored === 'string') ? stored.split('$') : [];
    if (parts.length !== 6 || parts[0] !== 'scrypt') { return callback(null, false); }
    var N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    var salt = Buffer.from(parts[4], 'base64');
    var want = Buffer.from(parts[5], 'base64');
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) ||
        N < 2 || N > N_MAX || (N & (N - 1)) !== 0 || r < 1 || r > R_MAX || p < 1 || p > P_MAX ||
        salt.length === 0 || want.length === 0 || want.length > 128) {
        return callback(null, false);
    }
    var done = false;
    function finish(ok) { if (!done) { done = true; callback(null, ok); } }
    try {
        crypto.scrypt(String(pw), salt, want.length, { N: N, r: r, p: p, maxmem: MAXMEM }, function (err, key) {
            if (err) { return finish(false); }
            finish(key.length === want.length && crypto.timingSafeEqual(key, want));
        });
    }
    catch (e) { finish(false); }
};

// 활성 관리자가 없으면 기본 관리자(admin/admin, 첫 로그인에 비밀번호 변경 강제)를 세운다.
// 아이디 admin 이 이미 있으면 그 계정을 관리자·활성·기본 비밀번호로 되살린다. 만들거나 되살렸으면 true.
exports.ensure_default_admin = function (conn, callback) {
    db_sql.count_console_admins(conn, {}, function (err, n) {
        if (err) { return callback(err); }
        if (n > 0) { return callback(null, false); }
        exports.hash_password(DEFAULT_PASSWORD, function (err2, stored) {
            if (err2) { return callback(err2); }
            db_sql.select_console_account_by_login(conn, DEFAULT_LOGIN, function (err3, row) {
                if (err3) { return callback(err3); }
                if (row) {
                    return db_sql.update_console_account(conn, row.aid,
                        { role: 'admin', status: 'active', pw_hash: stored, must_change: 1 },
                        function (err4) { callback(err4 || null, err4 ? undefined : true); });
                }
                db_sql.insert_console_account(conn, {
                    login: DEFAULT_LOGIN, pw_hash: stored, role: 'admin', status: 'active', must_change: 1,
                    ae_quota: DEFAULT_QUOTA, created_at: now(), last_login: null
                }, function (err4) { callback(err4 || null, err4 ? undefined : true); });
            });
        });
    });
};

// 규칙 검사 → 해시 → 삽입. 같은 아이디면 err.code = 'LOGIN_TAKEN'.
exports.create_account = function (conn, spec, callback) {
    var bad = exports.check_login(spec.login) || exports.check_password(spec.password);
    if (bad) { return callback(coded(bad)); }
    exports.hash_password(spec.password, function (err, stored) {
        if (err) { return callback(err); }
        db_sql.insert_console_account(conn, {
            login: spec.login, pw_hash: stored, role: spec.role === 'admin' ? 'admin' : 'user', status: 'active',
            must_change: 0, ae_quota: DEFAULT_QUOTA, created_at: now(), last_login: null
        }, function (err2, aid) {
            if (err2) {
                // 어댑터마다 제약 이름이 달라 중복 키 여부만 본다 — 이 표의 유일 제약은 login 하나다
                if (err2.code === 'DUPLICATE_KEY') { return callback(coded('LOGIN_TAKEN')); }
                return callback(err2);
            }
            callback(null, aid);
        });
    });
};

// 계정 행(row)의 비밀번호를 바꾼다 — 규칙 검사 → 해시 저장, 첫 로그인에 바꾸게(must_change=1).
// 서버 CLI 는 정지도 풀고(기본), 관리자 화면은 정지를 그대로 둔다(opts.keep_status). 역할은 건드리지 않는다.
// 규칙에 안 맞으면 err.code = 'BAD_PASSWORD'.
exports.store_password = function (conn, row, password, opts, callback) {
    var bad = exports.check_password(password);
    if (bad) { return callback(coded(bad)); }
    exports.hash_password(password, function (err, stored) {
        if (err) { return callback(err); }
        var fields = { pw_hash: stored, must_change: 1 };
        if (!(opts && opts.keep_status)) { fields.status = 'active'; }
        db_sql.update_console_account(conn, row.aid, fields, function (err2) { callback(err2 || null); });
    });
};

// 서버 CLI 의 재설정 — 규칙 검사 → 해시 저장, 첫 로그인에 바꾸게(must_change=1), 정지는 푼다. 역할은 건드리지 않는다.
// 없는 아이디면 err.code = 'NO_ACCOUNT', 규칙에 안 맞으면 'BAD_PASSWORD'.
exports.reset_password = function (conn, login, password, callback) {
    var bad = exports.check_password(password);
    if (bad) { return callback(coded(bad)); }
    db_sql.select_console_account_by_login(conn, login, function (err, row) {
        if (err) { return callback(err); }
        if (!row) { return callback(coded('NO_ACCOUNT')); }
        exports.store_password(conn, row, password, null, callback);
    });
};

// change: 'demote' | 'suspend' | 'delete'. 마지막 활성 관리자면 err.code = 'LAST_ADMIN'.
exports.guard_last_admin = function (conn, aid, change, callback) {
    db_sql.select_console_account(conn, aid, function (err, row) {
        if (err) { return callback(err); }
        if (!row || row.role !== 'admin' || row.status !== 'active') { return callback(null); }
        db_sql.count_console_admins(conn, {}, function (err2, n) {
            if (err2) { return callback(err2); }
            if (n <= 1) { return callback(coded('LAST_ADMIN')); }
            callback(null);
        });
    });
};

// 가입은 비밀번호를 바꾼 활성 관리자가 하나라도 있어야 열린다 — 기본 비밀번호 상태로는 닫혀 있다.
exports.signup_open = function (conn, callback) {
    db_sql.count_console_admins(conn, { settled: true }, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};
