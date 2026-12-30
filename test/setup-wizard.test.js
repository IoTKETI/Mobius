'use strict';
// 첫 구동 마법사 (W1 W2). 프롬프트는 mobius/setup_prompt.js, 코어 연결은 conf_load, 진입점은 tools/setup.js.
//
// **TTY 대역은 실물처럼 군다.** readline 이 terminal:true 로 열면 input.setRawMode(true) 를
// 부르고 close 때 false 로 되돌린다 — 실물 TTY 가 하는 그대로 isRaw 를 토글한다.
// 이 시험 파일은 백엔드를 sqlite 로도 고르므로 표가 굳는다. 다른 시험과 섞지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');
const { PassThrough } = require('node:stream');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const setup_prompt = require('../mobius/setup_prompt');
const conf_load = require('../mobius/conf_load');
const db = require('../mobius/db');

class FakeTty extends PassThrough {
    constructor() { super(); this.isTTY = true; this.isRaw = false; this.columns = 80; }
    setRawMode(v) { this.isRaw = !!v; return this; }
}
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-')); }
function io() {
    const stdin = new FakeTty(), stdout = new FakeTty();
    let seen = '';
    stdout.on('data', (c) => { seen += String(c); });
    return { stdin, stdout, seen: () => seen };
}
// 프롬프트가 나올 때마다 답을 하나씩 준다. 답이 떨어지면 EOF.
function script(t, answers) {
    let i = 0, last = 0;
    t.stdout.on('data', () => {
        const s = t.seen();
        if (s.indexOf('> ', last) < 0) { return; }
        last = s.length;
        setImmediate(() => {
            if (i < answers.length) { t.stdin.write(answers[i++] + '\n'); }
            else { t.stdin.end(); }
        });
    });
}
// HTTP 포트 다음의 네 답 — 관리자 아이디(Enter 면 admin) · 비밀번호 · 확인 · 같은 네트워크 허용(Enter 면 예)
const TAIL = ['', 'password1', 'password1', ''];
const ask = (answers) => new Promise((resolve) => {
    const t1 = io();
    script(t1, answers);
    setup_prompt.run({ backends: db.backends(), defaultBackend: db.defaultBackend(), onBackend, io: { stdin: t1.stdin, stdout: t1.stdout } },
        (err, answers2, admin) => resolve({ err, answers: answers2, admin, seen: t1.seen(), isRaw: t1.stdin.isRaw }));
});
const SQLITE = ['', '', '', '', '', ''];   // DB · CSE 이름 · CSE ID · SP-ID · 수퍼유저 · 포트를 모두 Enter 로

// 표와 파사드는 require 시점의 global.usedb 로 굳는다(mergeBackendConf · pick 캐시).
// 이 파일은 백엔드를 번갈아 고르므로 고를 때마다 둘의 캐시를 비운다 — conf_load 의
// first_run 도 같은 require 를 지나므로 conf_load 시험 앞에서도 비운다(fresh).
function fresh() {
    delete require.cache[require.resolve('../mobius/db')];
    delete require.cache[require.resolve('../mobius/conf_schema')];
}
function onBackend(name) {
    global.usedb = name;
    fresh();
    const facade = require('../mobius/db');
    return { schema: require('../mobius/conf_schema'), needsDbpass: !!facade.confSchema().dbpass };
}

test('W2 답을 다 받으면 여덟 키 이하의 answers — sqlite 면 dbpass 를 묻지 않는다', function (t, done) {
    const backends = db.backends();
    const t1 = io();
    // 순서: DB · (dbpass) · CSE 이름 · CSE ID · SP-ID · 수퍼유저 Origin · HTTP 포트 · 관리자 셋 · 같은 네트워크 허용
    script(t1, ['', 'Vita', '', '//example.com', '', ''].concat(TAIL));
    setup_prompt.run({ backends, defaultBackend: db.defaultBackend(), onBackend, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err, answers) {
        assert.ifError(err);
        assert.deepStrictEqual(answers, { db: 'sqlite', cseBase: 'Vita', cseId: '/Mobius2', spId: '//example.com', superUser: 'Sponde', csebaseport: '7579', adminLan: 'on' });
        assert.deepStrictEqual(Object.keys(answers).sort(), require('../mobius/conf_schema').userKeys(), '마법사가 만든 키 집합이 사용자 키와 다르다');
        assert.ok(!('dbpass' in answers));
        // 묻는 순서 — SP-ID 다음이 수퍼유저, 그다음이 포트
        const seen = t1.seen();
        assert.ok(seen.indexOf('SP-ID') < seen.indexOf('수퍼유저 Origin') && seen.indexOf('수퍼유저 Origin') < seen.indexOf('HTTP 포트'), '수퍼유저 질문의 자리가 다르다');
        assert.ok(seen.indexOf('HTTP 포트') < seen.indexOf('콘솔 관리자를 정합니다') && seen.indexOf('콘솔 관리자를 정합니다') < seen.indexOf('접속 허용'), '관리자와 허용 질문의 자리가 다르다');
        assert.ok(seen.indexOf('비우면 Sponde') >= 0, '수퍼유저 기본값 안내가 없다');
        assert.ok(backends.every((n) => t1.seen().indexOf('] ' + n) >= 0), '선택지가 backends() 에서 오지 않았다');
        assert.ok(t1.seen().indexOf('[1] ' + db.defaultBackend()) >= 0, '기본 백엔드가 1번이 아니다 — Enter 가 그것을 고른다');
        assert.strictEqual(t1.stdin.isRaw, false, 'raw 모드가 안 돌아왔다');
        done();
    });
});

test('W2 유효하지 않은 답은 validHint 를 보이고 같은 항목을 다시 묻는다', function (t, done) {
    const backends = db.backends();
    const t1 = io();
    script(t1, ['', 'la', 'Mo/bius', 'Vita', '', '', '', '99999', '7580'].concat(TAIL));
    setup_prompt.run({ backends, defaultBackend: db.defaultBackend(), onBackend, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err, answers) {
        assert.ifError(err);
        assert.strictEqual(answers.cseBase, 'Vita');
        assert.strictEqual(answers.csebaseport, '7580');
        assert.ok(/la\/latest\/ol\/oldest\/fopt/.test(t1.seen()), 'validHint 가 안 보였다');
        done();
    });
});

test('W2 mysql 이면 dbpass 를 묻고 화면에 안 보인다 — superUser 도 안 보인다', function (t, done) {
    const backends = db.backends();
    const t1 = io();
    script(t1, ['mysql', 'hunter2', '', '', '', 'Vader', ''].concat(TAIL));
    setup_prompt.run({ backends, defaultBackend: db.defaultBackend(), onBackend, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err, answers) {
        assert.ifError(err);
        assert.strictEqual(answers.dbpass, 'hunter2');
        assert.ok(t1.seen().indexOf('hunter2') < 0, '비밀번호가 화면에 찍혔다');
        assert.ok(t1.seen().indexOf('DB 비밀번호') >= 0, '프롬프트까지 삼켰다 — 음소거를 question() 앞에 켰다');
        assert.strictEqual(answers.superUser, 'Vader');
        assert.ok(t1.seen().indexOf('Vader') < 0, '수퍼유저 값이 화면에 찍혔다');
        assert.ok(t1.seen().indexOf('수퍼유저 Origin') >= 0, '수퍼유저 프롬프트까지 삼켰다');
        done();
    });
});

test('W1 취소(EOF) — CANCELLED, raw 모드가 돌아온다', function (t, done) {
    const backends = db.backends();
    const t1 = io();
    script(t1, [String(backends.indexOf('sqlite') + 1)]);   // 한 답 뒤 EOF
    setup_prompt.run({ backends, defaultBackend: db.defaultBackend(), onBackend, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ok(err && err.code === 'CANCELLED', '취소가 오류로 오지 않았다');
        assert.strictEqual(t1.stdin.isRaw, false, 'raw 모드가 안 돌아왔다 — 뒤이어 뜬 서버가 Ctrl-C 를 못 받는다');
        done();
    });
});

test('W2 conf_load 가 마법사를 돌려 파일을 만들고 그대로 읽는다', function (t, done) {
    const backends = db.backends();
    const file = path.join(tmpDir(), 'conf.json');
    const t1 = io();
    script(t1, ['', 'Vita', '', '', 'Vader', ''].concat(TAIL));
    fresh();
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err, applied) {
        assert.ifError(err);
        assert.ok(fs.existsSync(file), '파일이 안 생겼다');
        assert.ok(fs.existsSync(require('../mobius/conf_seal').sealPath(file)), '봉인이 안 생겼다');
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.strictEqual(saved.db, 'sqlite');
        assert.strictEqual(saved.cseBase, 'Vita');
        assert.strictEqual(saved.superUser, 'Vader', '수퍼유저 답이 파일에 안 실렸다');
        assert.ok(!('dbpass' in saved));
        assert.strictEqual(global.usecsebase, 'Vita');
        assert.strictEqual(global.usesuperuser, 'Vader', '수퍼유저 답이 전역에 안 실렸다');
        assert.ok(!('superUser' in applied) || applied.superUser === 'Vader');
        assert.strictEqual(applied.cseBase, 'Vita');
        assert.ok(/conf\.json 을 만들었습니다/.test(t1.seen()));
        // 두 번째 기동은 묻지 않는다
        conf_load({ file, wizard: true, seal: true, isPrimary: true, io: { stdin: new FakeTty(), stdout: new FakeTty() } }, function (err2) {
            assert.ifError(err2);
            done();
        });
    });
});

test('S1 마법사가 봉인을 만들고, dbpass 를 손으로 고치면 다음 기동이 BAD_SEAL 이다', function (t, done) {
    const backends = db.backends();
    const file = path.join(tmpDir(), 'conf.json');
    const t1 = io();
    script(t1, ['mysql', 'hunter2', '', '', '', 'Vader', ''].concat(TAIL));
    fresh();
    conf_load({ file, wizard: true, seal: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ifError(err);
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        saved.dbpass = 'hacked';
        fs.writeFileSync(file, JSON.stringify(saved), 'utf8');
        fresh();
        conf_load({ file, wizard: true, seal: true, isPrimary: true, io: { stdin: new FakeTty(), stdout: new FakeTty() } }, function (err2) {
            assert.ok(err2 && err2.code === 'BAD_SEAL', String(err2 && err2.message));
            done();
        });
    });
});

test('W2 취소하면 파일이 안 생긴다 — 부분 저장 금지', function (t, done) {
    const backends = db.backends();
    const file = path.join(tmpDir(), 'conf.json');
    const t1 = io();
    script(t1, ['', 'Vita']);
    fresh();
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ok(err && err.code === 'CANCELLED');
        assert.strictEqual(fs.existsSync(file), false);
        done();
    });
});

// ── 콘솔 관리자와 같은 네트워크 허용 ────────────────────────────────────
test('관리자 — Enter 면 admin, 해시만 나온다', async function () {
    const r = await ask(SQLITE.concat(TAIL));
    assert.ifError(r.err);
    assert.deepStrictEqual(Object.keys(r.admin), ['login', 'pw_hash']);
    assert.strictEqual(r.admin.login, 'admin');
    const ok = await new Promise((res) => require('../mobius/account_rules').verify_password('password1', r.admin.pw_hash, (e, v) => res(v)));
    assert.strictEqual(ok, true, '입력한 비밀번호의 해시가 아니다');
    assert.ok(r.seen.indexOf('password1') < 0, '비밀번호가 화면에 찍혔다');
    assert.ok(!/password1|pw_hash|login/.test(JSON.stringify(r.answers)), '관리자가 conf.json 의 답에 섞였다');
    assert.strictEqual(r.isRaw, false);
});

test('관리자 — 규칙에 안 맞거나 확인이 다르면 다시 묻는다', async function () {
    const r = await ask(SQLITE.concat(['Admin', 'owner', 'short', 'password1', 'password2', 'password1', 'password1', 'n']));
    assert.ifError(r.err);
    assert.strictEqual(r.admin.login, 'owner');
    assert.strictEqual(r.answers.adminLan, 'off');
    const count = (s) => r.seen.split(s).length - 1;
    assert.strictEqual(count('영소문자 · 숫자 · _ . - 로 3~32자여야 합니다'), 1);
    assert.strictEqual(count('    8자 이상이어야 합니다'), 1);
    assert.strictEqual(count('두 비밀번호가 다릅니다'), 1);
    ['short', 'password1', 'password2'].forEach((s) => assert.ok(r.seen.indexOf(s) < 0, s + ' 가 화면에 찍혔다'));
});

test('비밀 — 뒤의 질문에서 위쪽 화살표를 눌러도 앞에 친 비밀이 화면에 나오지 않는다', async function () {
    // 수퍼유저 Origin 다음은 HTTP 포트, 비밀번호 확인 다음은 접속 허용 — 둘 다 글자가 보이는 질문이다.
    const UP = '\x1b[A';
    const r = await ask(['', '', '', '', 'Ssecretorigin', UP + UP, '', 'password1', 'password1', UP + UP, 'y', 'y']);
    assert.ok(!/password1/.test(r.seen), '비밀번호가 화면에 나왔다');
    assert.ok(!/Ssecretorigin/.test(r.seen), '수퍼유저 Origin 이 화면에 나왔다');
    assert.ifError(r.err);
    assert.strictEqual(r.answers.superUser, 'Ssecretorigin');
});

test('비밀 — Ctrl-U 로 지운 비밀을 뒤의 질문에서 Ctrl-Y 로 붙일 수 없다', async function () {
    const CTRL_U = '\x15', CTRL_Y = '\x19';
    const r = await ask(['', '', '', '', 'Ssecretorigin' + CTRL_U + 'Vader', CTRL_Y, '', 'password1' + CTRL_U + 'password2', 'password2', CTRL_Y + 'y', 'y']);
    assert.ok(!/password1|password2/.test(r.seen), '비밀번호가 화면에 나왔다');
    assert.ok(!/Ssecretorigin/.test(r.seen), '수퍼유저 Origin 이 화면에 나왔다');
    assert.ifError(r.err);
    assert.strictEqual(r.answers.superUser, 'Vader');
    assert.strictEqual(r.answers.csebaseport, '7579', '지운 비밀이 포트 답으로 들어갔다');
    assert.strictEqual(r.answers.adminLan, 'on');
    assert.strictEqual(r.isRaw, false, 'raw 모드가 안 돌아왔다');
});

test('비밀 뒤에 이어 붙인 답도 잃지 않는다 — 여러 줄을 한 번에 붙여 넣어도 된다', async function () {
    const r = await ask([['', 'Vita', '', '', 'Vader', '7580', 'owner', 'password1', 'password1', 'n'].join('\n')]);
    assert.ifError(r.err);
    assert.strictEqual(r.answers.superUser, 'Vader');
    assert.strictEqual(r.answers.csebaseport, '7580');
    assert.strictEqual(r.admin.login, 'owner');
    assert.strictEqual(r.answers.adminLan, 'off');
});

test('허용 — y · n 이 아니면 다시 묻는다. 허용으로 읽지 않는다', async function () {
    const HEAD = SQLITE.concat(['', 'password1', 'password1']);
    const r = await ask(HEAD.concat(['ㅛ', 'ㅜ', 'x', 'N']));
    assert.ifError(r.err);
    assert.strictEqual(r.answers.adminLan, 'off');
    assert.strictEqual(r.seen.split('y 나 n 으로 답합니다').length - 1, 3);
    for (const [a, want] of [['Y', 'on'], ['yes', 'on'], [' y ', 'on'], ['', 'on'], ['no', 'off'], ['n', 'off']]) {
        const one = await ask(HEAD.concat([a]));
        assert.ifError(one.err);
        assert.strictEqual(one.answers.adminLan, want, JSON.stringify(a));
    }
});

// 비밀번호 확인 앞에서 · 허용 질문에서 끝난다. '\x03' 은 Ctrl-C 다
for (const [name, tail] of [['EOF', ['', 'password1']], ['Ctrl-C', ['', 'password1', '\x03']],
    ['허용 질문의 EOF', ['', 'password1', 'password1']], ['허용 질문의 Ctrl-C', ['', 'password1', 'password1', '\x03']]]) {
    test('관리자를 묻는 중에 취소하면 아무 파일도 안 생긴다 — ' + name, function (t, done) {
        const dir = tmpDir();
        const t1 = io();
        script(t1, SQLITE.concat(tail));
        fresh();
        conf_load({ file: path.join(dir, 'conf.json'), wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
            assert.ok(err && err.code === 'CANCELLED', String(err));
            assert.deepStrictEqual(fs.readdirSync(dir), []);
            assert.strictEqual(t1.stdin.isRaw, false);
            done();
        });
    });
}

test('conf_load — conf.admin.json 이 생기고 conf.json 에는 adminLan 만 있다', function (t, done) {
    const dir = tmpDir();
    const file = path.join(dir, 'conf.json');
    const t1 = io();
    script(t1, SQLITE.concat(['owner', 'password1', 'password1', 'y']));
    fresh();
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ifError(err);
        const conf_text = fs.readFileSync(file, 'utf8');
        const admin_text = fs.readFileSync(path.join(dir, 'conf.admin.json'), 'utf8');
        assert.strictEqual(JSON.parse(conf_text).adminLan, 'on');
        assert.strictEqual(JSON.parse(admin_text).login, 'owner');
        assert.deepStrictEqual(Object.keys(require('../mobius/first_admin_file').read(file)), ['admin'], '관리 프로세스가 못 읽는 모양이다');
        [conf_text, admin_text, t1.seen()].forEach((s) => assert.ok(s.indexOf('password1') < 0, '비밀번호 원문이 남았다'));
        const keys = Object.keys(JSON.parse(conf_text));
        assert.ok(!keys.includes('login') && !keys.includes('pw_hash'), keys.join(', '));
        done();
    });
});

test('conf.admin.json 을 못 쓰면 conf.json 도 안 만든다 — 관리자를 다시 물을 수 있게', function (t, done) {
    const dir = tmpDir();
    const file = path.join(dir, 'conf.json');
    fs.mkdirSync(path.join(dir, 'conf.admin.json'));   // 자리를 디렉터리가 차지하면 rename 이 실패한다
    const t1 = io();
    script(t1, SQLITE.concat(TAIL));
    fresh();
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ok(err, '오류가 안 올라왔다');
        assert.strictEqual(fs.existsSync(file), false);
        done();
    });
});

test('W1 (가) 대화형 터미널이 아니면 파일을 만들지 않는다 — stdin·stdout 둘 다 본다', function (t, done) {
    const file = path.join(tmpDir(), 'conf.json');
    const stdinTty = new FakeTty(), stdoutPipe = new PassThrough();   // npm start > log
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: stdinTty, stdout: stdoutPipe } }, function (err) {
        assert.ok(err && err.code === 'NO_CONF');
        assert.match(err.message, /npm run setup/);
        assert.strictEqual(fs.existsSync(file), false);
        done();
    });
});

test('C10 (나) 워커는 묻지 않는다 — conf.json 이 없으면 NO_CONF', function (t, done) {
    const file = path.join(tmpDir(), 'conf.json');
    const t1 = io();
    conf_load({ file, wizard: true, isPrimary: false, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err) {
        assert.ok(err && err.code === 'NO_CONF');
        assert.strictEqual(t1.seen(), '', '워커가 프롬프트를 냈다');
        assert.strictEqual(fs.existsSync(file), false);
        done();
    });
});

test('C10/S6 mobius.js 는 워커의 NO_CONF·BAD_SEAL 을 전용 코드로 내고, app.js 마스터가 그것을 보면 재포크하지 않는다', function () {
    const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const m = strip(fs.readFileSync(path.join(ROOT, 'mobius.js'), 'utf8'));
    // 워커 전용 종료 코드는 표(WORKER_EXIT)로 — NO_CONF(13)·BAD_SEAL(14). 리터럴 비교를 나열하면 셋째 코드에서 갈라진다.
    assert.match(m, /WORKER_EXIT\s*=\s*\{[^}]*NO_CONF:\s*EXIT\.NO_CONF/);
    assert.match(m, /WORKER_EXIT\s*=\s*\{[^}]*BAD_SEAL:\s*EXIT\.BAD_SEAL/);
    assert.match(m, /WORKER_EXIT\[err\.code\]/);
    assert.match(m, /EXIT\.NO_CONF/);
    const a = strip(app_source.read());
    const handler = /cluster\.on\(\s*'exit'[\s\S]{0,2000}?\n\s{8}\}\);/.exec(a)[0];
    assert.match(handler, /EXIT\.NO_CONF/);
    assert.match(handler, /EXIT\.BAD_SEAL/);
});

test('W1 프로세스 수준 — 파이프로 띄우면 매달리지 않고 파일 없이 1 로 끝난다', function () {
    const file = path.join(tmpDir(), 'conf.json');
    const code = 'require(' + JSON.stringify(path.join(ROOT, 'mobius', 'conf_load.js')) + ')({file:' + JSON.stringify(file) +
                 ', wizard:true}, function (err) { if (err) { console.error(err.message); } process.exit(err ? 1 : 0); });';
    const r = spawnSync(process.execPath, ['-e', code], { input: '', encoding: 'utf8', timeout: 10000 });
    assert.strictEqual(r.status, 1, 'stdout=' + r.stdout + ' stderr=' + r.stderr);
    assert.strictEqual(fs.existsSync(file), false);
    assert.match(r.stderr + r.stdout, /npm run setup|conf\.json 이 없/);
});

test('tools/setup.js 는 대화형이 아니면 1 로 끝난다', function () {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'setup.js')], { input: '', encoding: 'utf8', timeout: 10000 });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /대화형/);
});

test('npm 스크립트 — setup', function () {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.scripts.setup, 'node tools/setup.js');
});

// 실행 인자로 백엔드를 고르는 길은 없다(사용자 결정 2026-11-30). 첫 기동에 인자가 붙어 있어도
// 마법사는 DB 를 묻고, 고른 답이 파일에도 전역에도 그대로 간다.
test('실행 인자가 있어도 첫 기동 마법사는 DB 를 묻고 그 답대로 뜬다', function (t, done) {
    const backends = db.backends();
    const saved = process.argv.slice();
    process.argv[2] = 'mysql';
    const file = path.join(tmpDir(), 'conf.json');
    const t1 = io();
    script(t1, SQLITE.concat(TAIL));
    fresh();
    conf_load({ file, wizard: true, isPrimary: true, io: { stdin: t1.stdin, stdout: t1.stdout } }, function (err, applied) {
        process.argv = saved;
        assert.ifError(err);
        assert.ok(t1.seen().indexOf('[1] ' + db.defaultBackend()) >= 0, 'DB 를 묻지 않았다 — 실행 인자를 답으로 썼다 (기본 백엔드가 1번이어야 한다)');
        assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).db, 'sqlite');
        assert.strictEqual(applied.db, 'sqlite', '실행 인자가 마법사의 답을 이겼다');
        assert.strictEqual(global.usedb, 'sqlite');
        done();
    });
});

test('마법사가 백엔드 이름 리터럴을 들지 않는다 — 선택지는 backends() 가 준다', function () {
    for (const f of ['mobius/setup_prompt.js', 'tools/setup.js']) {
        const src = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')
            .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
        assert.ok(!/['"](mysql|sqlite)['"]/.test(src), f + ' 가 백엔드 이름을 안다');
    }
});
