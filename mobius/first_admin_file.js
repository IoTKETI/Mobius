'use strict';
/**
 * 첫 설정이 정한 콘솔 관리자를 관리 프로세스에 넘기는 파일 — conf.json 옆의 conf.admin.json.
 *
 * 첫 설정은 DB 에 붙기 전에 돌아 계정을 바로 만들 수 없다. 그래서 아이디와 scrypt 해시만 적어 두고,
 * 관리 프로세스가 기동할 때 계정으로 만든 뒤 지운다(manage/first_admin.js). 비밀번호 원문은 적지 않는다.
 */
var fs = require('fs');
var path = require('path');
var conf_write = require('./conf_write');
var rules = require('./account_rules');

exports.path_of = function (conf_file) {
    return path.join(path.dirname(conf_file), 'conf.admin.json');
};

// 소유자만 읽고 쓴다(0600). 있으면 덮는다. 쓰지 못하면 던진다.
exports.save = function (conf_file, admin) {
    conf_write.writeAtomic(exports.path_of(conf_file), { login: admin.login, pw_hash: admin.pw_hash }, 0o600);
};

/**
 * { admin: { login, pw_hash } } · { missing: true } · { reason } · { unreadable } 중 하나.
 * reason 은 읽었지만 쓸 수 없는 내용이고, unreadable 은 파일을 열지 못한 오류 코드다 — 내용은 멀쩡할 수 있다(남의 0600 파일).
 * 해시 모양까지 본다 — 틀린 해시로 관리자를 만들면 아무도 로그인할 수 없는 관리자가 생기고, 활성 관리자가
 * 있으므로 기본 관리자도 다시 만들어지지 않는다. reason 에 파일 내용은 싣지 않는다(JSON.parse 의 오류 문구는 원문 조각을 담는다).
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

// 지웠거나 원래 없으면 null, 못 지웠으면 그 오류.
exports.remove = function (conf_file) {
    try { fs.unlinkSync(exports.path_of(conf_file)); }
    catch (e) { if (!e || e.code !== 'ENOENT') { return e; } }
    return null;
};
