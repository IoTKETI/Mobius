'use strict';
/**
 * Prompts of the first-run wizard. Uses readline and stream only; lives in the core and knows nothing about tools/. Called by node mobius.js (conf_load) and npm run setup (tools/setup.js).
 *
 * run(deps, cb)
 *   deps.backends        adapter names, require('./db').backends()
 *   deps.defaultBackend  name of the default backend, require('./db').defaultBackend(); listed first, and Enter picks it
 *   deps.onBackend       (name) -> the caller sets global.usedb and returns { schema, needsDbpass }; the key table depends on the backend, so db is asked first
 *   deps.io              { stdin, stdout }
 *   cb(err, answers, admin)   err.code === 'CANCELLED' on cancel or EOF. answers holds up to eight keys for conf.json, and
 *                        admin is the console administrator { login, pw_hash }. **The plain password never leaves this module**:
 *                        the caller writes admin to conf.admin.json (first_admin_file) and the admin process creates the account
 *
 * Every input goes through schema.checkValue(); on failure validHint is shown and the item is asked again. dbpass is asked only when the backend uses it. superUser is always asked, hidden, and defaults to the table's value when left empty.
 *
 * Password masking: readline has no public API to turn echo off, so a stream.Writable proxy is used as output with terminal:true, and muting is turned on right after rl.question() so the prompt itself is still printed. The newline is written by hand after the answer.
 *
 * rl.close() is reached on every path: terminal:true puts a TTY stdin into raw mode, and the server started afterwards in the same process must not inherit that state.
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

// Output proxy; swallows output while muted.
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

// Opens readline when a question finds none: at the start, and after a secret was read (ask drops it).
Prompter.prototype.open = function () {
    var self = this;
    // historySize 0: with a history, a secret would be in it, and the up arrow at the next, visible question would show it
    var rl = readline.createInterface({ input: this.stdin, output: this.out, terminal: true, historySize: 0 });
    this.rl = rl;
    // EOF (Ctrl-D) or end of input. If an answer was pending, that is a cancel. One we dropped ourselves (self.rl is already another) is not a cancel.
    rl.on('close', function () {
        if (self.rl !== rl) { return; }
        self.closed = true;
        var cb = self.pending;
        self.pending = null;
        if (cb) { self.out.muted = false; self.stdout.write('\n'); cb(cancelled()); }
    });
    // Ctrl-C. Without a listener readline only pauses and hangs.
    rl.on('SIGINT', function () { rl.close(); });
};

// Drops readline; raw mode is restored
Prompter.prototype.drop = function () {
    var rl = this.rl;
    this.rl = null;
    if (rl) { rl.close(); }
};

// hint, when given, is written as is where the guidance goes
Prompter.prototype.ask = function (label, dflt, secret, cb, hint) {
    if (this.closed) { return cb(cancelled()); }
    var self = this;
    if (hint === undefined) {
        // A secret with a default (superUser) shows the default; the value is in the source, so it is not secret.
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
            // readline keeps the characters deleted with Ctrl-U or Ctrl-W and pastes them with Ctrl-Y. The one that read a secret is thrown away and the next question opens a new one.
            self.drop();
        }
        if (done) { done(null, ans); }
    });
    if (secret) { this.out.muted = true; }   // after question() has written the prompt
};

Prompter.prototype.close = function () {
    if (this.closed) { return; }
    this.closed = true;
    this.drop();
};

/**
 * The wizard itself. Asks for the eight user keys of conf.json and the console administrator: the four gate keys first, the superuser origin after SP-ID,
 * and the two console items (the administrator, access from the same network) at the end.
 */
exports.run = function (deps, cb) {
    var io = deps.io;
    var p = new Prompter(io);
    var answers = {};
    var login = '', password = '';
    var finished = false;

    // Release the terminal first, then hash. With it open, a Ctrl-C during the hash would be lost and the files would be created.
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
        var ctx = deps.onBackend(answers.db);   // the caller sets the usedb global
        var steps = [];
        if (ctx.needsDbpass) { steps.push(['dbpass', 'DB 비밀번호', true]); }
        steps.push(['cseBase', 'CSE 이름', false]);
        steps.push(['cseId', 'CSE ID', false]);
        steps.push(['spId', 'SP-ID', false]);
        // Master key: this value in X-M2M-Origin bypasses every ACP check; asked hidden.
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
        // The default backend is listed first so Enter picks it; the rest keep name order.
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

    // Enter means yes. An answer that is neither y nor n (such as the letters typed with the Korean input mode on) is not taken as permission; it is asked again.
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
                // Empty input means the default. A secret with an empty default (dbpass) stays empty.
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

/** Used by `npm run setup -- --dbpass`: reads one masked value. */
exports.askSecret = function (io, label, cb) {
    var p = new Prompter(io);
    p.ask(label, undefined, true, function (err, ans) {
        p.close();
        cb(err, ans);
    });
};
