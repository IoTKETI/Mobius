#!/usr/bin/env node
'use strict';
/**
 * 콘솔 계정 재설정 — 관리자가 모두 비밀번호를 잊었을 때 서버에서 한다.
 *
 *   node tools/console-account.js reset <아이디>
 *
 * 새 비밀번호는 프롬프트로만 두 번 받는다(인자로 받지 않는다 — 셸 히스토리에 안 남는다).
 * 저장하면 첫 로그인에 바꾸게 하고(must_change) 정지도 푼다. 종료 코드 0 성공 · 1 실패 · 2 사용법.
 * 관리 프로세스에는 닿지 않는다 — 이미 로그인된 세션은 그 프로세스가 다시 뜰 때까지 남는다.
 */
var path = require('path');

var ROOT = path.join(__dirname, '..');

function usage() {
    console.error('사용법: node tools/console-account.js reset <아이디>');
    process.exit(2);
}

var args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== 'reset' || !args[1]) { usage(); }
var login = args[1];

// 설정을 읽거나 묻기 전에 터미널부터 본다 — 파이프로는 비밀번호를 받지 않는다.
if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error('대화형 터미널에서 실행할 것 — 파이프로는 비밀번호를 받을 수 없다.');
    process.exit(1);
}

var setup_prompt = require(path.join(ROOT, 'mobius', 'setup_prompt'));
var io = { stdin: process.stdin, stdout: process.stdout };

function fail(msg) { console.error(msg); process.exit(1); }

// 비밀번호를 먼저 받고(규칙 검사는 reset_password 가 한다), 그 뒤에 설정과 DB 로 간다.
setup_prompt.askSecret(io, '새 비밀번호', function (err, pw) {
    if (err) { return fail(err.message); }
    setup_prompt.askSecret(io, '새 비밀번호 확인', function (err2, again) {
        if (err2) { return fail(err2.message); }
        if (pw !== again) { return fail('두 번 입력한 비밀번호가 다르다. 바꾸지 않았다.'); }

        // 순서가 계약이다 — conf_load 가 global.usedb 를 세운 뒤에야 db · sql_action 을 require 한다.
        require(path.join(ROOT, 'mobius', 'conf_load'))({ wizard: false, strict: true }, function (e) {
            if (e) { return fail(e.message); }
            var accounts = require(path.join(ROOT, 'mobius', 'manage', 'accounts'));
            var db = require(path.join(ROOT, 'mobius', 'db'));
            db.connect(function (rsc) {
                if (rsc !== '1') { return fail('DB 연결 실패 (' + rsc + ')'); }
                db.getConnection(function (code, conn) {
                    if (code !== '200') { return fail('DB 커넥션을 빌리지 못했다 (' + code + ')'); }
                    accounts.reset_password(conn, login, pw, function (e2) {
                        if (e2) {
                            if (e2.code === 'NO_ACCOUNT') { return fail('그런 아이디가 없다: ' + login); }
                            if (e2.code === 'BAD_PASSWORD') { return fail('비밀번호는 ' + accounts.PASSWORD_MIN + '자 이상이어야 한다.'); }
                            return fail('재설정 실패: ' + e2.message);
                        }
                        console.log(login + ' 의 비밀번호를 바꿨다. 첫 로그인에 다시 바꾸게 하고, 정지는 풀었다.');
                        console.log('이미 로그인된 세션은 관리 프로세스가 다시 뜰 때까지 남는다.');
                        process.exit(0);
                    });
                });
            });
        });
    });
});
