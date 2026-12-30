'use strict';
/**
 * 첫 구동 마법사의 프롬프트. readline 과 stream 만 쓴다 — 코어에 있고 tools/ 를 모른다.
 * node mobius.js(conf_load)와 npm run setup(tools/setup.js) 둘 다 이것을 부른다.
 *
 * run(deps, cb)
 *   deps.backends   어댑터 이름 목록. require('./db').backends() — **pick() 을 부르지 않는다.**
 *                   conf_schema.choices('db') 로 대체하면 표가 mysql 로 굳는다(§4.5).
 *   deps.defaultBackend  기본 백엔드 이름(require('./db').defaultBackend()). 1번에 두고 Enter 가 고른다.
 *   deps.onBackend  (name) → 호출자가 global.usedb 를 세우고 { schema, needsDbpass } 를 돌려준다.
 *                   표가 백엔드를 따라가므로 db 를 먼저 받아야 나머지를 검사할 수 있다
 *   deps.io         { stdin, stdout }
 *   cb(err, answers, admin)   취소·EOF 면 err.code === 'CANCELLED'. answers 는 conf.json 에 쓸 여덟 키 이하이고,
 *                   admin 은 콘솔 관리자 { login, pw_hash } 다. **비밀번호 원문은 이 모듈 밖으로 나가지 않는다** —
 *                   호출자가 admin 을 conf.admin.json 으로 적고(first_admin_file) 관리 프로세스가 계정으로 만든다
 *
 * **각 입력은 schema.checkValue() 를 그대로 지난다** — 손으로 만든 별도 검사를 두지 않는다.
 * 통과하지 못하면 validHint 를 보이고 같은 항목을 다시 묻는다. dbpass 는 그 백엔드가
 * 그 키를 쓸 때만 묻는다. superUser 는 늘 묻되 화면에 안 보이게 받고, 비우면 표의
 * 기본값(Sponde)이다 — 마스터 키라 첫 설치에서 정하게 한다(2026-09-05 사용자 요청).
 *
 * **비밀번호 마스킹.** readline 에는 에코를 끄는 공개 API 가 없다. stream.Writable 로
 * 출력 프록시를 만들어 output 으로 주고 terminal:true 로 연 뒤, rl.question() 을 부른
 * **직후에** 음소거를 켠다 — 프롬프트가 먼저 나가야 한다. 거꾸로 하면 프롬프트까지
 * 삼켜 사용자가 빈 화면 앞에 앉는다. 답을 받으면 음소거를 끄고 개행을 직접 쓴다 —
 * 에코가 꺼져 있으면 Enter 도 안 찍힌다. 비공개 API(rl._writeToOutput)는 덮지 않는다.
 *
 * **어느 경로에서도 rl.close() 를 지난다.** terminal:true 는 TTY stdin 을 raw 모드에
 * 넣는다. 마법사는 종료하지 않고 같은 프로세스에서 require('./app') 으로 이어지므로,
 * close 를 못 지나면 뒤이어 뜬 서버가 raw 상태의 stdin 을 물려받아 Ctrl-C 가 안 먹는다.
 */
var readline = require('readline');
var stream = require('stream');
var rules = require('./account_rules');

var DEFAULT_ADMIN = 'admin';

function pad(s, n) { s = String(s); while (s.length < n) { s += ' '; } return s; }

function cancelled() {
    var e = new Error('취소했다 — conf.json 을 만들지 않았다');
    e.code = 'CANCELLED';
    return e;
}

// 출력 프록시. muted 면 삼킨다.
function make_output(stdout) {
    var out = new stream.Writable({
        write: function (chunk, enc, next) {
            if (!out.muted) { stdout.write(chunk, enc); }
            next();
        }
    });
    out.muted = false;
    return out;
}

function Prompter(io) {
    this.stdin = io.stdin;
    this.stdout = io.stdout;
    this.out = make_output(io.stdout);
    this.rl = null;
    this.closed = false;
    this.pending = null;
}

// 질문할 때 readline 이 없으면 연다 — 처음과, 비밀을 받은 뒤(ask 가 놓는다)다.
Prompter.prototype.open = function () {
    var self = this;
    // historySize 0 — 이력을 두면 비밀도 이력에 들어가, 글자가 보이는 다음 질문에서 위쪽 화살표로 화면에 나온다
    var rl = readline.createInterface({ input: this.stdin, output: this.out, terminal: true, historySize: 0 });
    this.rl = rl;
    // EOF(Ctrl-D)·입력 끝. 답을 기다리는 중이었으면 취소다. 우리가 놓은 것(self.rl 이 이미 다르다)은 취소가 아니다.
    rl.on('close', function () {
        if (self.rl !== rl) { return; }
        self.closed = true;
        var cb = self.pending;
        self.pending = null;
        if (cb) { self.out.muted = false; self.stdout.write('\n'); cb(cancelled()); }
    });
    // Ctrl-C. 리스너가 없으면 readline 은 pause 만 하고 매달린다.
    rl.on('SIGINT', function () { rl.close(); });
};

// readline 을 놓는다 — raw 모드가 돌아온다
Prompter.prototype.drop = function () {
    var rl = this.rl;
    this.rl = null;
    if (rl) { rl.close(); }
};

// hint 를 주면 안내 칸에 그대로 적는다
Prompter.prototype.ask = function (label, dflt, secret, cb, hint) {
    if (this.closed) { return cb(cancelled()); }
    var self = this;
    if (hint === undefined) {
        // 비밀 키도 기본값이 있으면 알려 준다(superUser 의 Sponde) — 값은 소스에 적힌 것이라 비밀이 아니다.
        hint = secret ? ('(화면에 안 보입니다' + (dflt ? ' · 비우면 ' + dflt : '') + ')')
                      : (dflt === undefined ? '' : String(dflt));
    }
    this.pending = cb;
    if (!this.rl) { this.open(); }
    this.rl.question('  ' + pad(label, 14) + ' ' + pad(hint, 30) + ' > ', function (ans) {
        var done = self.pending;
        self.pending = null;
        if (secret) {
            self.out.muted = false;
            self.stdout.write('\n');
            // readline 은 Ctrl-U · Ctrl-W 로 지운 글자를 들고 있다가 Ctrl-Y 로 붙인다. 비밀을 받은 것은 버리고 다음 질문이 새로 연다.
            self.drop();
        }
        if (done) { done(null, ans); }
    });
    if (secret) { this.out.muted = true; }   // question() 이 프롬프트를 쓴 **뒤에**
};

Prompter.prototype.close = function () {
    if (this.closed) { return; }
    this.closed = true;
    this.drop();
};

/**
 * 마법사 본체. conf.json 의 사용자 키 여덟과 콘솔 관리자를 묻는다 — 바꾸기 어려운 것(관문 넷)을 처음에 묻고,
 * 수퍼유저 Origin 은 SP-ID 다음에(사용자가 정한 자리), 콘솔의 둘(관리자 · 같은 네트워크 허용)은 맨 끝에 묻는다.
 */
exports.run = function (deps, cb) {
    var io = deps.io;
    var p = new Prompter(io);
    var answers = {};
    var login = '', password = '';
    var finished = false;

    // 터미널을 먼저 놓고 해시한다. 열어 둔 채 해시하면 그 사이의 Ctrl-C 가 버려지고 파일이 만들어진다.
    function finish(err) {
        if (finished) { return; }
        finished = true;
        p.close();
        if (err) { return cb(err); }
        rules.hash_password(password, function (err2, stored) {
            if (err2) { return cb(err2); }
            cb(null, answers, { login: login, pw_hash: stored });
        });
    }

    io.stdout.write('\nMobius 첫 설정입니다.\n\n');

    step_db(function (err) {
        if (err) { return finish(err); }
        var ctx = deps.onBackend(answers.db);   // usedb 전역은 호출자가 세운다
        var steps = [];
        if (ctx.needsDbpass) { steps.push(['dbpass', 'DB 비밀번호', true]); }
        steps.push(['cseBase', 'CSE 이름', false]);
        steps.push(['cseId', 'CSE ID', false]);
        steps.push(['spId', 'SP-ID', false]);
        // 마스터 키. 이 값을 X-M2M-Origin 에 넣으면 모든 ACP 검사를 건너뛴다 — 화면에 안 보이게.
        steps.push(['superUser', '수퍼유저 Origin', true]);
        steps.push(['csebaseport', 'HTTP 포트', false]);
        (function next(i) {
            if (i >= steps.length) { return step_console(finish); }
            ask_valid(ctx.schema, steps[i][0], steps[i][1], steps[i][2], function (err2) {
                if (err2) { return finish(err2); }
                next(i + 1);
            });
        })(0);
    });

    function step_db(done) {
        // 기본 백엔드를 1번에 둔다 — Enter 가 그것을 고른다. 나머지는 이름순 그대로.
        var dflt = deps.defaultBackend;
        var list = (dflt && deps.backends.indexOf(dflt) >= 0)
            ? [dflt].concat(deps.backends.filter(function (n) { return n !== dflt; }))
            : deps.backends;
        var menu = list.map(function (n, i) { return '[' + (i + 1) + '] ' + n; }).join('  ');
        (function again() {
            p.ask('DB', menu, false, function (err, ans) {
                if (err) { return done(err); }
                var t = ans.trim();
                var idx = (t === '') ? 0 : (/^\d+$/.test(t) ? Number(t) - 1 : list.indexOf(t));
                if (idx < 0 || idx >= list.length) {
                    io.stdout.write('    번호나 이름으로 고른다: ' + menu + '\n');
                    return again();
                }
                answers.db = list[idx];
                done(null);
            });
        })();
    }

    function step_console(done) {
        io.stdout.write('\n  콘솔 관리자를 정합니다. 이미 비밀번호를 정한 관리자가 있는 DB 면 이 값은 쓰지 않습니다.\n');
        ask_login(function (err) {
            if (err) { return done(err); }
            ask_password(function (err2) {
                if (err2) { return done(err2); }
                io.stdout.write('\n  같은 네트워크의 다른 컴퓨터에서 콘솔에 접속하게 할까요?\n' +
                                '  이 접속은 암호화되지 않습니다. n 이면 이 컴퓨터에서만 접속합니다.\n');
                ask_lan(done);
            });
        });
    }

    function ask_login(done) {
        p.ask('아이디', DEFAULT_ADMIN, false, function (err, ans) {
            if (err) { return done(err); }
            var v = ans.trim() || DEFAULT_ADMIN;
            if (rules.check_login(v)) {
                io.stdout.write('    영소문자 · 숫자 · _ . - 로 3~32자여야 합니다\n');
                return ask_login(done);
            }
            login = v;
            done(null);
        });
    }

    function ask_password(done) {
        p.ask('비밀번호', undefined, true, function (err, first) {
            if (err) { return done(err); }
            if (rules.check_password(first)) {
                io.stdout.write('    ' + rules.PASSWORD_MIN + '자 이상이어야 합니다\n');
                return ask_password(done);
            }
            p.ask('비밀번호 확인', undefined, true, function (err2, second) {
                if (err2) { return done(err2); }
                if (first !== second) {
                    io.stdout.write('    두 비밀번호가 다릅니다\n');
                    return ask_password(done);
                }
                password = first;
                done(null);
            });
        }, '(' + rules.PASSWORD_MIN + '자 이상 · 화면에 안 보입니다)');
    }

    // Enter 는 예다. y · n 으로 읽히지 않는 답(한글 입력 상태의 ㅛ · ㅜ 등)은 허용으로 보지 않고 다시 묻는다.
    function ask_lan(done) {
        p.ask('접속 허용', undefined, false, function (err, ans) {
            if (err) { return done(err); }
            var v = ans.trim().toLowerCase();
            if (v === '' || v === 'y' || v === 'yes') { answers.adminLan = 'on'; return done(null); }
            if (v === 'n' || v === 'no') { answers.adminLan = 'off'; return done(null); }
            io.stdout.write('    y 나 n 으로 답합니다\n');
            ask_lan(done);
        }, '[Y/n]');
    }

    function ask_valid(schema, key, label, secret, done) {
        var s = schema.get(key);
        var dflt = s.dflt;
        (function again() {
            p.ask(label, dflt, secret, function (err, ans) {
                if (err) { return done(err); }
                // 빈 입력은 기본값. 기본값이 비어 있는 비밀(dbpass)은 빈 값 그대로다.
                var v = (ans.trim() === '' && dflt !== undefined && dflt !== '') ? String(dflt) : ans;
                var r = schema.checkValue(key, v);
                if (!r.ok) {
                    io.stdout.write('    ' + (s.validHint || r.reason) + '\n');
                    return again();
                }
                answers[key] = v;
                done(null);
            });
        })();
    }
};

/** `npm run setup -- --dbpass` 가 쓴다. 값 하나를 마스킹해서 받는다. */
exports.askSecret = function (io, label, cb) {
    var p = new Prompter(io);
    p.ask(label, undefined, true, function (err, ans) {
        p.close();
        cb(err, ans);
    });
};
