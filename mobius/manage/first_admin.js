'use strict';
/**
 * Makes sure at start-up that there is an active administrator. It has to run before listening so that the first login works.
 *
 *   an administrator with a chosen password exists   creates nothing. If conf.admin.json is still there, deletes it and says so
 *   conf.admin.json exists                           creates the administrator chosen in the first-run setup and deletes the file. An administrator
 *                                                    who has not changed the password (such as admin/admin) is left as is: logging in with the chosen account comes first
 *   conf.admin.json cannot be opened                 fails. If the default administrator were created, the next start would delete that file and the chosen account would be lost
 *   missing or broken                                creates the default administrator admin/admin (password change forced at first login) when there is no administrator at all
 *
 * When the DB write fails the file is kept, and the next start tries again.
 */
var accounts = require('./accounts');
var first_admin_file = require('../first_admin_file');

var NAME = 'conf.admin.json';

// cb(err, { created: 'first' | 'default' | null, notes: [one line each] })
exports.ensure = function (conn, conf_file, callback) {
    var notes = [];

    function drop_file() {
        var e = first_admin_file.remove(conf_file);
        if (e) { notes.push(NAME + ' 을 지우지 못했다(' + (e.message || e) + ') — 다음 기동이 다시 지운다'); }
    }

    accounts.has_settled_admin(conn, function (err, settled) {
        if (err) { return callback(err); }
        var r = first_admin_file.read(conf_file);
        if (settled) {
            if (!r.missing) {
                notes.push('활성 관리자가 이미 있어 ' + NAME + (r.admin ? ' 의 관리자(' + r.admin.login + ')를 만들지 않고' : ' 을 쓰지 않고') + ' 파일을 지운다');
                drop_file();
            }
            return callback(null, { created: null, notes: notes });
        }
        if (r.unreadable) {
            return callback(new Error('첫 설정에서 정한 관리자 파일을 읽지 못했다(' + r.unreadable + '): ' + first_admin_file.path_of(conf_file) +
                ' — Mobius 를 띄우는 계정이 읽을 수 있게 파일의 주인을 바꾼다. 파일을 지우면 기본 관리자 admin/admin 으로 뜬다'));
        }
        if (r.admin) { return make_first(r.admin); }
        accounts.has_admin(conn, function (err2, has) {
            if (err2) { return callback(err2); }
            if (has) {
                if (r.reason) {
                    notes.push(NAME + ' 을 쓰지 못해 파일을 지운다 — ' + r.reason);
                    drop_file();
                }
                return callback(null, { created: null, notes: notes });
            }
            if (r.reason) { notes.push(NAME + ' 을 쓰지 못해 기본 관리자를 만든다 — ' + r.reason); }
            accounts.ensure_default_admin(conn, function (err3, made) {
                if (err3) { return callback(err3); }
                callback(null, { created: made ? 'default' : null, notes: notes });
            });
        });
    });

    function make_first(admin) {
        accounts.put_admin(conn, { login: admin.login, pw_hash: admin.pw_hash, must_change: 0 }, function (err) {
            if (err) { return callback(err); }
            notes.push('첫 설정에서 정한 관리자(' + admin.login + ')를 만들었다');
            drop_file();
            accounts.count_unsettled_admins(conn, function (err2, n) {
                // The account already exists at this point, so failing to count for the notice is still a success
                if (!err2 && n > 0) {
                    notes.push('비밀번호를 바꾸지 않은 관리자 ' + n + '개가 그대로 있다 — 쓰지 않으면 콘솔의 사용자 화면에서 정지하거나 지운다');
                }
                callback(null, { created: 'first', notes: notes });
            });
        });
    }
};
