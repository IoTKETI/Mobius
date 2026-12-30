'use strict';
// 콘솔 계정의 저장 — 계정 만들기, 첫 관리자, 마지막 관리자 보호. 아이디 · 비밀번호 규칙과 해시는 mobius/account_rules.js 다.
// SQL 은 mobius/sql/console.js 에 있고 여기서는 sql_action(모아 내보내기)으로만 부른다.

var moment = require('moment');
var db_sql = require('../sql_action');
var rules = require('../account_rules');

var DEFAULT_LOGIN = 'admin';
var DEFAULT_PASSWORD = 'admin';
var DEFAULT_QUOTA = 20;

exports.DEFAULT_LOGIN = DEFAULT_LOGIN;
exports.DEFAULT_PASSWORD = DEFAULT_PASSWORD;
exports.DEFAULT_QUOTA = DEFAULT_QUOTA;

function now() { return moment().utc().format('YYYYMMDDTHHmmss'); }

function coded(code) {
    var e = new Error(code);
    e.code = code;
    return e;
}

// 규칙과 해시는 첫 설정도 쓰므로 SQL 이 없는 파일에 있다 — 여기서는 같은 이름으로 다시 내보낸다
exports.LOGIN_RE = rules.LOGIN_RE;
exports.PASSWORD_MIN = rules.PASSWORD_MIN;
exports.check_login = rules.check_login;
exports.check_password = rules.check_password;
exports.hash_password = rules.hash_password;
exports.verify_password = rules.verify_password;

// 활성 관리자가 하나라도 있는가
exports.has_admin = function (conn, callback) {
    db_sql.count_console_admins(conn, {}, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};

// 비밀번호를 정한 활성 관리자가 있는가 — 기본 비밀번호나 임시 비밀번호(must_change)인 관리자는 세지 않는다.
exports.has_settled_admin = function (conn, callback) {
    db_sql.count_console_admins(conn, { settled: true }, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};

// 비밀번호를 아직 바꾸지 않은 활성 관리자의 수.
exports.count_unsettled_admins = function (conn, callback) {
    db_sql.count_console_admins(conn, {}, function (err, all) {
        if (err) { return callback(err); }
        db_sql.count_console_admins(conn, { settled: true }, function (err2, settled) {
            if (err2) { return callback(err2); }
            callback(null, all - settled);
        });
    });
};

// 관리자를 세운다 — admin: { login, pw_hash, must_change }. 그 아이디가 이미 있으면 관리자 · 활성으로 바꾸고 해시를 넣는다.
exports.put_admin = function (conn, admin, callback) {
    db_sql.select_console_account_by_login(conn, admin.login, function (err, row) {
        if (err) { return callback(err); }
        if (row) {
            return db_sql.update_console_account(conn, row.aid,
                { role: 'admin', status: 'active', pw_hash: admin.pw_hash, must_change: admin.must_change },
                function (err2) { callback(err2 || null); });
        }
        db_sql.insert_console_account(conn, {
            login: admin.login, pw_hash: admin.pw_hash, role: 'admin', status: 'active', must_change: admin.must_change,
            ae_quota: DEFAULT_QUOTA, created_at: now(), last_login: null
        }, function (err2) { callback(err2 || null); });
    });
};

// 활성 관리자가 없으면 기본 관리자(admin/admin, 첫 로그인에 비밀번호 변경 강제)를 세운다.
// 아이디 admin 이 이미 있으면 그 계정을 관리자·활성·기본 비밀번호로 되살린다. 만들거나 되살렸으면 true.
exports.ensure_default_admin = function (conn, callback) {
    exports.has_admin(conn, function (err, has) {
        if (err) { return callback(err); }
        if (has) { return callback(null, false); }
        exports.hash_password(DEFAULT_PASSWORD, function (err2, stored) {
            if (err2) { return callback(err2); }
            exports.put_admin(conn, { login: DEFAULT_LOGIN, pw_hash: stored, must_change: 1 }, function (err3) {
                callback(err3 || null, err3 ? undefined : true);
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
    exports.has_settled_admin(conn, callback);
};
