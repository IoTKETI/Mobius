'use strict';
// Rules of console accounts and password hashing, shared by the first-run setup (setup_prompt) and the admin process (manage/accounts).
// The first-run setup runs before the DB is connected, so this file calls no SQL.

var crypto = require('crypto');

var LOGIN_RE = /^[a-z0-9_.-]{3,32}$/;
var PASSWORD_MIN = 8;

// scrypt cost. It is written into the stored string, so raising it later still verifies old hashes.
var SCRYPT_N = 16384, SCRYPT_R = 8, SCRYPT_P = 1, KEYLEN = 64, SALT_BYTES = 16;
// Upper bound on the cost a stored string may demand, so a broken or malicious value cannot eat memory.
var N_MAX = 65536, R_MAX = 16, P_MAX = 4, MAXMEM = 256 * 1024 * 1024;

exports.LOGIN_RE = LOGIN_RE;
exports.PASSWORD_MIN = PASSWORD_MIN;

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

// Parses a stored string. null when the shape or the cost is wrong.
function parse_stored(stored) {
    var parts = (typeof stored === 'string') ? stored.split('$') : [];
    if (parts.length !== 6 || parts[0] !== 'scrypt') { return null; }
    var N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    var salt = Buffer.from(parts[4], 'base64');
    var want = Buffer.from(parts[5], 'base64');
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) ||
        N < 2 || N > N_MAX || (N & (N - 1)) !== 0 || r < 1 || r > R_MAX || p < 1 || p > P_MAX ||
        salt.length === 0 || want.length === 0 || want.length > 128) {
        return null;
    }
    return { N: N, r: r, p: p, salt: salt, want: want };
}

// Whether verify_password can compare against this stored string; if not, no password can log in.
exports.is_stored = function (stored) {
    return parse_stored(stored) !== null;
};

// Recomputes with the cost in the stored string and compares with timingSafeEqual. A malformed string gives false, not an exception.
exports.verify_password = function (pw, stored, callback) {
    var s = parse_stored(stored);
    if (!s) { return callback(null, false); }
    var done = false;
    function finish(ok) { if (!done) { done = true; callback(null, ok); } }
    try {
        crypto.scrypt(String(pw), s.salt, s.want.length, { N: s.N, r: s.r, p: s.p, maxmem: MAXMEM }, function (err, key) {
            if (err) { return finish(false); }
            finish(key.length === s.want.length && crypto.timingSafeEqual(key, s.want));
        });
    }
    catch (e) { finish(false); }
};
