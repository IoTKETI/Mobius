'use strict';
/**
 * 기동할 때 활성 관리자가 하나는 있게 한다. 듣기 전에 불러야 첫 로그인이 된다.
 *
 *   활성 관리자가 있다     아무것도 만들지 않는다. conf.admin.json 이 남아 있으면 지우고 알린다
 *   conf.admin.json 이 있다 첫 설정에서 정한 그 관리자를 만들고 파일을 지운다
 *   없거나 깨졌다          기본 관리자 admin/admin(첫 로그인에 비밀번호 변경 강제)을 만든다
 *
 * DB 쓰기가 실패하면 파일을 남긴다 — 다음 기동이 다시 만든다.
 */
var accounts = require('./accounts');
var first_admin_file = require('../first_admin_file');

var NAME = 'conf.admin.json';

// cb(err, { created: 'first' | 'default' | null, notes: [한 줄] })
exports.ensure = function (conn, conf_file, callback) {
    var notes = [];

    function drop_file() {
        var e = first_admin_file.remove(conf_file);
        if (e) { notes.push(NAME + ' 을 지우지 못했다(' + (e.message || e) + ') — 다음 기동이 다시 지운다'); }
    }

    accounts.has_admin(conn, function (err, has) {
        if (err) { return callback(err); }
        var r = first_admin_file.read(conf_file);
        if (has) {
            if (!r.missing) {
                notes.push('활성 관리자가 이미 있어 ' + NAME + (r.admin ? ' 의 관리자(' + r.admin.login + ')를 만들지 않고' : ' 을 쓰지 않고') + ' 파일을 지운다');
                drop_file();
            }
            return callback(null, { created: null, notes: notes });
        }
        if (r.admin) {
            return accounts.put_admin(conn, { login: r.admin.login, pw_hash: r.admin.pw_hash, must_change: 0 }, function (err2) {
                if (err2) { return callback(err2); }
                notes.push('첫 설정에서 정한 관리자(' + r.admin.login + ')를 만들었다');
                drop_file();
                callback(null, { created: 'first', notes: notes });
            });
        }
        if (r.reason) { notes.push(NAME + ' 을 쓰지 못해 기본 관리자를 만든다 — ' + r.reason); }
        accounts.ensure_default_admin(conn, function (err3, made) {
            if (err3) { return callback(err3); }
            callback(null, { created: made ? 'default' : null, notes: notes });
        });
    });
};
