'use strict';
// Rules and storage of console accounts: login and password checks, scrypt hashes, the default admin, protection of the last admin.
// The SQL is in mobius/sql/console.js and is called here only through sql_action (the aggregate export).

var crypto = require('crypto');
var moment = require('moment');
var db_sql = require('../sql_action');

var DEFAULT_LOGIN = 'admin';
var DEFAULT_PASSWORD = 'admin';
var LOGIN_RE = /^[a-z0-9_.-]{3,32}$/;
var PASSWORD_MIN = 8;
var DEFAULT_QUOTA = 20;

// scrypt cost. It is written into the stored string, so raising it later still verifies old hashes.
var SCRYPT_N = 16384, SCRYPT_R = 8, SCRYPT_P = 1, KEYLEN = 64, SALT_BYTES = 16;
// Upper bound on the cost a stored string may demand, so a broken or malicious value cannot eat memory.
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

// Recomputes with the cost in the stored string and compares with timingSafeEqual. A malformed string gives false, not an exception.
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

// With no active admin, sets up the default admin (admin/admin, password change forced at first login).
// If the login admin already exists, that account is restored as an active admin with the default password. true when one was created or restored.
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

// Rule check → hash → insert. A taken login gives err.code = 'LOGIN_TAKEN'.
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
                // Constraint names differ per adapter, so only the duplicate-key case is checked; login is the only unique constraint of this table
                if (err2.code === 'DUPLICATE_KEY') { return callback(coded('LOGIN_TAKEN')); }
                return callback(err2);
            }
            callback(null, aid);
        });
    });
};

// Changes the password of an account row: rule check → hash stored, change required at first login (must_change=1).
// The server CLI also lifts a suspension (the default); the admin screen keeps it (opts.keep_status). The role is left alone.
// A password that breaks the rules gives err.code = 'BAD_PASSWORD'.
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

// Reset from the server CLI: rule check → hash stored, change required at first login (must_change=1), suspension lifted. The role is left alone.
// An unknown login gives err.code = 'NO_ACCOUNT', a password that breaks the rules 'BAD_PASSWORD'.
exports.reset_password = function (conn, login, password, callback) {
    var bad = exports.check_password(password);
    if (bad) { return callback(coded(bad)); }
    db_sql.select_console_account_by_login(conn, login, function (err, row) {
        if (err) { return callback(err); }
        if (!row) { return callback(coded('NO_ACCOUNT')); }
        exports.store_password(conn, row, password, null, callback);
    });
};

// change: 'demote' | 'suspend' | 'delete'. err.code = 'LAST_ADMIN' for the last active admin.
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

// Signup opens only when at least one active admin has changed the password; it stays closed while the default password is in place.
exports.signup_open = function (conn, callback) {
    db_sql.count_console_admins(conn, { settled: true }, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};
