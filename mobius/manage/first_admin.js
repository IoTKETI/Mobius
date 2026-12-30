'use strict';
/**
 * 기동할 때 활성 관리자가 하나는 있게 한다. 듣기 전에 불러야 첫 로그인이 된다.
 *
 *   비밀번호를 정한 관리자가 있다   아무것도 만들지 않는다. conf.admin.json 이 남아 있으면 지우고 알린다
 *   conf.admin.json 이 있다        첫 설정에서 정한 그 관리자를 만들고 파일을 지운다. 비밀번호를 아직 바꾸지 않은 관리자
 *                                  (admin/admin 등)는 그대로 둔다 — 방금 정한 계정으로 로그인되는 것이 먼저다
 *   conf.admin.json 을 못 연다      실패로 올린다. 기본 관리자를 만들면 다음 기동이 그 파일을 지워 정한 계정이 사라진다
 *   없거나 깨졌다                   관리자가 하나도 없으면 기본 관리자 admin/admin(첫 로그인에 비밀번호 변경 강제)을 만든다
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
                // 계정은 이미 만들었으므로 알림을 못 세도 성공이다
                if (!err2 && n > 0) {
                    notes.push('비밀번호를 바꾸지 않은 관리자 ' + n + '개가 그대로 있다 — 쓰지 않으면 콘솔의 사용자 화면에서 정지하거나 지운다');
                }
                callback(null, { created: 'first', notes: notes });
            });
        });
    }
};
