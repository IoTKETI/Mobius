'use strict';
/**
 * The file that hands the console administrator chosen in the first-run setup to the admin process: conf.admin.json next to conf.json.
 *
 * The first-run setup runs before the DB is connected, so it cannot create the account itself. It writes only the login and the scrypt hash,
 * and the admin process creates the account at start-up and deletes the file (manage/first_admin.js). The plain password is never written.
 */
var fs = require('fs');
var path = require('path');
var conf_write = require('./conf_write');
var rules = require('./account_rules');

exports.path_of = function (conf_file) {
    return path.join(path.dirname(conf_file), 'conf.admin.json');
};

// Readable and writable by the owner only (0600). Overwrites an existing file. Throws when it cannot write.
exports.save = function (conf_file, admin) {
    conf_write.writeAtomic(exports.path_of(conf_file), { login: admin.login, pw_hash: admin.pw_hash }, 0o600);
};

/**
 * One of { admin: { login, pw_hash } }, { missing: true }, { reason }, { unreadable }.
 * reason means that the content was read but cannot be used; unreadable is the error code when the file could not be opened, so its content may be fine (a 0600 file of another user).
 * The shape of the hash is checked too: an administrator created with a wrong hash could never log in, and since an active administrator
 * then exists, the default administrator would not be created either. reason never carries file content (the error text of JSON.parse quotes it).
 */
exports.read = function (conf_file) {
    var text;
    try { text = fs.readFileSync(exports.path_of(conf_file), 'utf8'); }
    catch (e) {
        if (e && e.code === 'ENOENT') { return { missing: true }; }
        return { unreadable: (e && e.code) || '알 수 없는 오류' };
    }
    var obj;
    try { obj = JSON.parse(text); }
    catch (e) { return { reason: 'JSON 이 아니다' }; }
    if (!obj || typeof obj !== 'object') { return { reason: '모양이 다르다' }; }
    if (rules.check_login(obj.login)) { return { reason: '아이디가 규칙에 맞지 않는다' }; }
    if (!rules.is_stored(obj.pw_hash)) { return { reason: '비밀번호 해시의 모양이 다르다' }; }
    return { admin: { login: obj.login, pw_hash: obj.pw_hash } };
};

// null when it was deleted or did not exist, otherwise the error.
exports.remove = function (conf_file) {
    try { fs.unlinkSync(exports.path_of(conf_file)); }
    catch (e) { if (!e || e.code !== 'ENOENT') { return e; } }
    return null;
};
