'use strict';
// 콘솔 계정의 규칙과 비밀번호 해시 — 첫 설정(setup_prompt)과 관리 프로세스(manage/accounts)가 같이 쓴다.
// 첫 설정은 DB 에 붙기 전에 돌므로 이 파일은 SQL 을 부르지 않는다.

var crypto = require('crypto');

var LOGIN_RE = /^[a-z0-9_.-]{3,32}$/;
var PASSWORD_MIN = 8;

// scrypt 비용 — 저장 문자열에 같이 적으므로 나중에 올려도 옛 해시를 계속 검증한다.
var SCRYPT_N = 16384, SCRYPT_R = 8, SCRYPT_P = 1, KEYLEN = 64, SALT_BYTES = 16;
// 저장 문자열이 요구하는 비용의 상한 — 깨진·악의적 값이 메모리를 먹지 못하게 한다.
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

// 저장 문자열을 푼다. 모양이나 비용이 틀리면 null.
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

// verify_password 가 견줄 수 있는 저장 문자열인가 — 아니면 어떤 비밀번호로도 로그인할 수 없다.
exports.is_stored = function (stored) {
    return parse_stored(stored) !== null;
};

// 저장 문자열의 비용으로 다시 계산해 timingSafeEqual 로 비교한다. 모양이 틀리면 던지지 않고 false.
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
