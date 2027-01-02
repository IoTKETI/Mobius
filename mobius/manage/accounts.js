'use strict';
// Storage of console accounts: creating accounts, the first administrator, protection of the last administrator. The login and password rules and the hash are in mobius/account_rules.js.
// The SQL is in mobius/sql/console.js and is called here only through sql_action (the aggregate export).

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

// The rules and the hash are in a file without SQL because the first-run setup uses them too; they are exported again here under the same names
exports.LOGIN_RE = rules.LOGIN_RE;
exports.PASSWORD_MIN = rules.PASSWORD_MIN;
exports.check_login = rules.check_login;
exports.check_password = rules.check_password;
exports.hash_password = rules.hash_password;
exports.verify_password = rules.verify_password;

// Whether there is any active administrator
exports.has_admin = function (conn, callback) {
    db_sql.count_console_admins(conn, {}, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};

// Whether there is an active administrator who has chosen a password. Administrators with the default or a temporary password (must_change) do not count.
exports.has_settled_admin = function (conn, callback) {
    db_sql.count_console_admins(conn, { settled: true }, function (err, n) {
        if (err) { return callback(err); }
        callback(null, n > 0);
    });
};

// Number of active administrators who have not changed their password yet.
exports.count_unsettled_admins = function (conn, callback) {
    db_sql.count_console_admins(conn, {}, function (err, all) {
        if (err) { return callback(err); }
        db_sql.count_console_admins(conn, { settled: true }, function (err2, settled) {
            if (err2) { return callback(err2); }
            callback(null, all - settled);
        });
    });
};

// Sets up an administrator, admin: { login, pw_hash, must_change }. When the login already exists, it becomes an active administrator with this hash.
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

// With no active admin, sets up the default admin (admin/admin, password change forced at first login).
// If the login admin already exists, that account is restored as an active admin with the default password. true when one was created or restored.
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
    exports.has_settled_admin(conn, callback);
};
