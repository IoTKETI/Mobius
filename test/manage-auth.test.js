'use strict';
// 콘솔 인증 — 접속 종류 · 로그인 · 가입 · 자격 변경 · 게이트. 실제 SQLite 와 실제 express 앱으로 본다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const ROOT = path.join(__dirname, '..');
const auth = require(path.join(ROOT, 'mobius', 'manage', 'auth.js'));
const accounts = require(path.join(ROOT, 'mobius', 'manage', 'accounts.js'));
const console_log = require(path.join(ROOT, 'mobius', 'manage', 'console_log.js'));

const HTTPS = { 'X-Forwarded-Proto': 'https' };

function fake(addr, headers) {
    return { socket: { remoteAddress: addr }, headers: headers || {} };
}

function logs(h) {
    return new Promise((resolve, reject) => {
        h.db_sql.select_console_log(h.conn, { limit: 200 }, (e, r) => (e ? reject(e instanceof Error ? e : new Error(JSON.stringify(r))) : resolve(r.rows)));
    });
}

// 기록은 요청과 따로 끝난다 — 줄이 생길 때까지 잠깐 기다린다
async function wait_logs(h, n) {
    for (let i = 0; i < 100; i++) {
        const rows = await logs(h);
        if (rows.length >= n) { return rows; }
        await new Promise((r) => setTimeout(r, 20));
    }
    return logs(h);
}

test('kind — 루프백+https 헤더는 https, 루프백+http 헤더는 insecure, 루프백 헤더 없음은 local, 바깥 주소는 insecure', () => {
    assert.strictEqual(auth.kind(fake('127.0.0.1', { 'x-forwarded-proto': 'https' })), 'https');
    assert.strictEqual(auth.kind(fake('::1', { 'x-forwarded-proto': 'https' })), 'https');
    assert.strictEqual(auth.kind(fake('::ffff:127.0.0.1', { 'x-forwarded-proto': 'https' })), 'https');
    assert.strictEqual(auth.kind(fake('127.0.0.1', { 'x-forwarded-proto': 'http' })), 'insecure');
    assert.strictEqual(auth.kind(fake('127.0.0.1')), 'local');
    assert.strictEqual(auth.kind(fake('10.0.0.5')), 'insecure');
    // 바깥 주소가 https 헤더를 붙여도 믿지 않는다
    assert.strictEqual(auth.kind(fake('10.0.0.5', { 'x-forwarded-proto': 'https' })), 'insecure');
});

test('client_ip — X-Forwarded-For 의 마지막 값', () => {
    assert.strictEqual(auth.client_ip(fake('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 2.2.2.2 , 3.3.3.3' })), '3.3.3.3');
    assert.strictEqual(auth.client_ip(fake('127.0.0.1')), '127.0.0.1');
    // 루프백이 아니면 헤더를 무시한다
    assert.strictEqual(auth.client_ip(fake('10.0.0.5', { 'x-forwarded-for': '9.9.9.9' })), '10.0.0.5');
});

test('same_origin — Origin 이 없으면 참, https 로 들어오면 https://<Host>', () => {
    assert.strictEqual(auth.same_origin(fake('127.0.0.1', { host: 'h:1' })), true);
    assert.strictEqual(auth.same_origin(fake('127.0.0.1', { host: 'h:1', origin: 'http://h:1' })), true);
    assert.strictEqual(auth.same_origin(fake('127.0.0.1', { host: 'h:1', origin: 'https://h:1' })), false);
    assert.strictEqual(auth.same_origin(fake('127.0.0.1', { host: 'h', origin: 'https://h', 'x-forwarded-proto': 'https' })), true);
});

test('로그인 — X-Forwarded-Proto: http 면 400 INSECURE', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const r = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' }, { 'X-Forwarded-Proto': 'http' });
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'INSECURE');
    } finally { await h.close(); }
});

test('로그인 — 기본 비밀번호 그대로인 계정은 local 에서만, https 헤더면 403 DEFAULT_PASSWORD_LOCAL_ONLY', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', accounts.DEFAULT_PASSWORD, 'admin', { must_change: 1 });
        const remote = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' }, HTTPS);
        assert.strictEqual(remote.status, 403);
        assert.strictEqual(remote.body.error, 'DEFAULT_PASSWORD_LOCAL_ONLY');
        const local = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' });
        assert.strictEqual(local.status, 200);
        assert.deepStrictEqual(local.body, { login: 'admin', role: 'admin', mustChange: true });
        assert.ok(local.cookie, '쿠키가 안 왔다');
    } finally { await h.close(); }
});

test('로그인 — 맞으면 쿠키 속성(HttpOnly · SameSite=Strict · Max-Age=28800)과 last_login, 틀리면 아이디·비밀번호 같은 401', async () => {
    const h = await boot({ cse: null });
    try {
        const aid = await h.seed('alice', 'password1', 'admin');
        const bad1 = await h.request('POST', '/api/login', { login: 'alice', password: 'nope-nope' });
        const bad2 = await h.request('POST', '/api/login', { login: 'ghost', password: 'nope-nope' });
        assert.strictEqual(bad1.status, 401);
        assert.deepStrictEqual(bad1.body, bad2.body, '아이디가 없는 것과 비밀번호가 틀린 것을 가를 수 있다');
        assert.strictEqual(bad1.body.error, 'BAD_CREDENTIALS');

        const ok = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.setCookie, 'mobius_console=' + ok.cookie.split('=')[1] + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800');
        assert.match(ok.cookie.split('=')[1], /^[0-9a-f]{64}$/);
        const row = await new Promise((r) => h.db_sql.select_console_account(h.conn, aid, (e, x) => r(x)));
        assert.match(row.last_login, /^\d{8}T\d{6}$/);
    } finally { await h.close(); }
});

test('로그인 — 정지된 계정은 403 SUSPENDED', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('sam', 'password1', 'user', { status: 'suspended' });
        const r = await h.request('POST', '/api/login', { login: 'sam', password: 'password1' });
        assert.strictEqual(r.status, 403);
        assert.strictEqual(r.body.error, 'SUSPENDED');
    } finally { await h.close(); }
});

test('https 로 들어온 로그인의 쿠키에만 Secure 가 붙는다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const a = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' }, HTTPS);
        assert.strictEqual(a.status, 200);
        assert.match(a.setCookie, /; Secure$/);
        const b = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.doesNotMatch(b.setCookie, /Secure/);
    } finally { await h.close(); }
});

test('게이트 — 세션 없으면 401 NO_SESSION, 로그아웃하면 같은 쿠키가 무효', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const anon = await h.request('GET', '/api/session');
        assert.strictEqual(anon.status, 401);
        assert.strictEqual(anon.body.error, 'NO_SESSION');
        const cookie = await h.login('alice', 'password1');
        const s = await h.request('GET', '/api/session', undefined, { Cookie: cookie });
        assert.strictEqual(s.status, 200);
        assert.strictEqual(s.body.login, 'alice');
        assert.strictEqual(s.body.role, 'admin');
        assert.strictEqual(s.body.mustChange, false);
        await h.request('POST', '/api/logout', {}, { Cookie: cookie });
        const after = await h.request('GET', '/api/session', undefined, { Cookie: cookie });
        assert.strictEqual(after.status, 401);
    } finally { await h.close(); }
});

test('must_change 계정은 자격 변경·세션·로그아웃 말고 403 MUST_CHANGE', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', 'admin', 'admin', { must_change: 1 });
        const cookie = await h.login('admin', 'admin');
        const c = { Cookie: cookie };
        const jobs = await h.request('GET', '/api/jobs', undefined, c);
        assert.strictEqual(jobs.status, 403);
        assert.strictEqual(jobs.body.error, 'MUST_CHANGE');
        const me = await h.request('GET', '/api/me/ae', undefined, c);
        assert.strictEqual(me.status, 403);
        assert.strictEqual(me.body.error, 'MUST_CHANGE');
        const sess = await h.request('GET', '/api/session', undefined, c);
        assert.strictEqual(sess.status, 200);
        assert.strictEqual(sess.body.mustChange, true);
        assert.ok(!('backend' in sess.body), '자격 변경 전에 서버 설정을 내려보냈다');
        const out = await h.request('POST', '/api/logout', {}, c);
        assert.strictEqual(out.status, 200);
    } finally { await h.close(); }
});

test('기본 관리자를 바꾸기 전에는 가입이 403 SIGNUP_CLOSED, 바꾼 뒤에는 201 과 세션', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', 'admin', 'admin', { must_change: 1 });
        const open0 = await h.request('GET', '/api/signup/open');
        assert.deepStrictEqual(open0.body, { open: false });
        const closed = await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' });
        assert.strictEqual(closed.status, 403);
        assert.strictEqual(closed.body.error, 'SIGNUP_CLOSED');

        const cookie = await h.login('admin', 'admin');
        const ch = await h.request('POST', '/api/account/credentials', { current: 'admin', password: 'new-password' }, { Cookie: cookie });
        assert.strictEqual(ch.status, 200);

        const open1 = await h.request('GET', '/api/signup/open');
        assert.deepStrictEqual(open1.body, { open: true });
        const made = await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' });
        assert.strictEqual(made.status, 201);
        assert.deepStrictEqual(made.body, { login: 'newbie', role: 'user', mustChange: false });
        const s = await h.request('GET', '/api/session', undefined, { Cookie: made.cookie });
        assert.strictEqual(s.status, 200);
        assert.strictEqual(s.body.role, 'user');
        const row = await new Promise((r) => h.db_sql.select_console_account_by_login(h.conn, 'newbie', (e, x) => r(x)));
        assert.strictEqual(row.role, 'user');
        assert.strictEqual(row.status, 'active');
        assert.ok(!row.must_change);
        // 같은 아이디 → 409, 규칙 위반 → 400
        const dup = await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' });
        assert.strictEqual(dup.status, 409);
        assert.strictEqual(dup.body.error, 'LOGIN_TAKEN');
        const shortpw = await h.request('POST', '/api/signup', { login: 'other1', password: 'short' });
        assert.strictEqual(shortpw.status, 400);
        assert.strictEqual(shortpw.body.error, 'BAD_PASSWORD');
        const badlogin = await h.request('POST', '/api/signup', { login: 'Bad Login', password: 'password1' });
        assert.strictEqual(badlogin.status, 400);
        assert.strictEqual(badlogin.body.error, 'BAD_LOGIN');
    } finally { await h.close(); }
});

test('가입 아이디 admin 은 400 RESERVED_LOGIN', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('boss', 'password1', 'admin');
        const r = await h.request('POST', '/api/signup', { login: 'admin', password: 'password1' });
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'RESERVED_LOGIN');
    } finally { await h.close(); }
});

test('가입도 http 로 오면 400 INSECURE', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('boss', 'password1', 'admin');
        const r = await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' }, { 'X-Forwarded-Proto': 'http' });
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'INSECURE');
    } finally { await h.close(); }
});

test('로그인 5번 실패면 그 계정이 423 LOCKED, 맞는 비밀번호도 15분 동안 423, console_log 에 login_locked 한 줄', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        for (let i = 0; i < 5; i++) {
            const r = await h.request('POST', '/api/login', { login: 'alice', password: 'wrong-wrong' });
            assert.strictEqual(r.status, 401, (i + 1) + '번째');
        }
        const right = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(right.status, 423);
        assert.strictEqual(right.body.error, 'LOCKED');
        assert.ok(auth.LOGIN_ACCOUNT.lockMs === 15 * 60e3);
        const rows = await wait_logs(h, 1);
        const locked = rows.filter((r) => r.action === 'login_locked');
        assert.strictEqual(locked.length, 1);
        assert.strictEqual(locked[0].login, 'alice');
        assert.strictEqual(locked[0].role, 'admin');
        // 없는 아이디도 같은 모양으로 잠긴다 — 아이디가 있는지 가를 수 없다
        for (let i = 0; i < 5; i++) { await h.request('POST', '/api/login', { login: 'ghost', password: 'wrong-wrong' }); }
        const ghost = await h.request('POST', '/api/login', { login: 'ghost', password: 'x' });
        assert.strictEqual(ghost.status, 423);
    } finally { await h.close(); }
});

test('같은 IP 의 로그인 21번째는 429, 가입 6번째는 429', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        for (let i = 1; i <= 20; i++) {
            const r = await h.request('POST', '/api/login', { login: 'user' + i + 'xx', password: 'wrong-wrong' });
            assert.strictEqual(r.status, 401, i + '번째');
        }
        const r21 = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(r21.status, 429);
        assert.strictEqual(r21.body.error, 'TOO_MANY');
        // 다른 IP(프록시가 알린 값)는 따로 센다
        const other = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' }, Object.assign({ 'X-Forwarded-For': '8.8.8.8' }, HTTPS));
        assert.strictEqual(other.status, 200);

        for (let i = 1; i <= 5; i++) {
            const r = await h.request('POST', '/api/signup', { login: 'new' + i + 'xx', password: 'password1' });
            assert.strictEqual(r.status, 201, '가입 ' + i);
        }
        const s6 = await h.request('POST', '/api/signup', { login: 'new6xx', password: 'password1' });
        assert.strictEqual(s6.status, 429);
    } finally { await h.close(); }
});

test('X-Forwarded-Proto https 면 https://<Host> 를 같은 출처로 본다 — 다른 Origin 의 POST 는 403 BAD_ORIGIN', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const host = 'console.example.com';
        const good = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' },
            Object.assign({ Host: host, Origin: 'https://' + host }, HTTPS));
        assert.strictEqual(good.status, 200);
        const evil = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' },
            Object.assign({ Host: host, Origin: 'https://evil.example.com' }, HTTPS));
        assert.strictEqual(evil.status, 403);
        assert.strictEqual(evil.body.error, 'BAD_ORIGIN');
        // http 로 알려 놓고 https Origin 을 보내도 어긋난다
        const mismatch = await h.request('POST', '/api/logout', {}, { Host: host, Origin: 'https://' + host });
        assert.strictEqual(mismatch.status, 403);
        // GET 은 Origin 을 보지 않는다
        const get = await h.request('GET', '/api/signup/open', undefined,
            Object.assign({ Host: host, Origin: 'https://evil.example.com' }, HTTPS));
        assert.strictEqual(get.status, 200);
    } finally { await h.close(); }
});

test('자격 변경 — 그 계정의 다른 세션이 끊기고 이 요청은 새 쿠키로 계속된다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const c1 = await h.login('alice', 'password1');
        const c2 = await h.login('alice', 'password1');
        const wrong = await h.request('POST', '/api/account/credentials', { current: 'nope-nope', password: 'brand-new-pw' }, { Cookie: c1 });
        assert.strictEqual(wrong.status, 401);
        assert.strictEqual(wrong.body.error, 'BAD_CREDENTIALS');
        const weak = await h.request('POST', '/api/account/credentials', { current: 'password1', password: 'short' }, { Cookie: c1 });
        assert.strictEqual(weak.status, 400);
        assert.strictEqual(weak.body.error, 'BAD_PASSWORD');

        const r = await h.request('POST', '/api/account/credentials', { current: 'password1', login: 'alice2', password: 'brand-new-pw' }, { Cookie: c1 });
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body, { login: 'alice2', role: 'admin', mustChange: false });
        assert.ok(r.cookie && r.cookie !== c1);
        assert.strictEqual((await h.request('GET', '/api/session', undefined, { Cookie: c1 })).status, 401);
        assert.strictEqual((await h.request('GET', '/api/session', undefined, { Cookie: c2 })).status, 401);
        const s = await h.request('GET', '/api/session', undefined, { Cookie: r.cookie });
        assert.strictEqual(s.status, 200);
        assert.strictEqual(s.body.login, 'alice2');
        // 새 자격으로 로그인
        assert.ok(await h.login('alice2', 'brand-new-pw'));
        assert.strictEqual((await h.request('POST', '/api/login', { login: 'alice', password: 'password1' })).status, 401);
    } finally { await h.close(); }
});

test('자격 변경 — 아이디 규칙 · admin 예약 · 중복 · insecure', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        await h.seed('bob', 'password1', 'user');
        const c = { Cookie: await h.login('alice', 'password1') };
        const bad = await h.request('POST', '/api/account/credentials', { current: 'password1', login: 'A B', password: 'brand-new-pw' }, c);
        assert.strictEqual(bad.status, 400);
        assert.strictEqual(bad.body.error, 'BAD_LOGIN');
        const res = await h.request('POST', '/api/account/credentials', { current: 'password1', login: 'admin', password: 'brand-new-pw' }, c);
        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.error, 'RESERVED_LOGIN');
        const dup = await h.request('POST', '/api/account/credentials', { current: 'password1', login: 'bob', password: 'brand-new-pw' }, c);
        assert.strictEqual(dup.status, 409);
        assert.strictEqual(dup.body.error, 'LOGIN_TAKEN');
        const ins = await h.request('POST', '/api/account/credentials', { current: 'password1', password: 'brand-new-pw' },
            { Cookie: c.Cookie, 'X-Forwarded-Proto': 'http' });
        assert.strictEqual(ins.status, 400);
        assert.strictEqual(ins.body.error, 'INSECURE');
        // 아이디를 안 주면 아이디는 그대로, 비밀번호만 바뀐다
        const only = await h.request('POST', '/api/account/credentials', { current: 'password1', password: 'brand-new-pw' }, c);
        assert.strictEqual(only.status, 200);
        assert.strictEqual(only.body.login, 'alice');
    } finally { await h.close(); }
});

test('자격 변경 — 지금 아이디가 admin 이면 admin 그대로 쓸 수 있다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', 'admin', 'admin', { must_change: 1 });
        const cookie = await h.login('admin', 'admin');
        const r = await h.request('POST', '/api/account/credentials', { current: 'admin', login: 'admin', password: 'brand-new-pw' }, { Cookie: cookie });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.mustChange, false);
        // 같은 계정이 이제 모든 관리자 라우트를 쓴다
        assert.strictEqual((await h.request('GET', '/api/jobs', undefined, { Cookie: r.cookie })).status, 200);
    } finally { await h.close(); }
});

test('사용자 역할은 /api/acp 등 관리자 라우트가 403 ADMIN_ONLY, /api/me/* 는 통과', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('sam', 'password1', 'user');
        const c = { Cookie: await h.login('sam', 'password1') };
        const acp = await h.request('GET', '/api/acp/list', undefined, c);
        assert.strictEqual(acp.status, 403);
        assert.strictEqual(acp.body.error, 'ADMIN_ONLY');
        assert.strictEqual((await h.request('GET', '/api/jobs', undefined, c)).body.error, 'ADMIN_ONLY');
        assert.strictEqual((await h.request('GET', '/api/admin/accounts', undefined, c)).body.error, 'ADMIN_ONLY');
        const s = await h.request('GET', '/api/session', undefined, c);
        assert.strictEqual(s.status, 200);
        assert.ok(!('backend' in s.body), '사용자에게 서버 설정을 내려보냈다');
        // /me/* 는 역할을 묻지 않는다 — 게이트를 지나 라우트(아직 없음)가 404 를 낸다
        const me = await h.request('GET', '/api/me/ae', undefined, c);
        assert.notStrictEqual(me.status, 401);
        assert.notStrictEqual(me.status, 403);
    } finally { await h.close(); }
});

test('기록 쓰기 실패는 작업을 막지 않는다 — console_log 표가 없어도 잠금이 동작한다', async () => {
    const h = await boot({ cse: null });
    const orig_err = console.error;
    const quiet = [];
    try {
        await h.seed('alice', 'password1', 'admin');
        await new Promise((resolve, reject) => h.db.execRaw('drop table console_log', h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve())));
        console.error = function (m) { quiet.push(String(m)); };
        for (let i = 0; i < 5; i++) { await h.request('POST', '/api/login', { login: 'alice', password: 'wrong-wrong' }); }
        const locked = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(locked.status, 423);
        await new Promise((r) => setTimeout(r, 50));
        assert.ok(quiet.some((m) => /console_log/.test(m)), '실패가 로그에 안 남았다');
    } finally { console.error = orig_err; await h.close(); }
});

test('기록의 target 은 BMP 밖 문자를 ? 로 바꾸고 400자로 자른다', async () => {
    const h = await boot({ cse: null });
    try {
        assert.strictEqual(console_log.clean('a😀b', 400), 'a?b');
        assert.strictEqual(console_log.clean('x'.repeat(500), 400).length, 400);
        await new Promise((resolve) => console_log.record(h.ctx, { aid: 1, login: 'alice', role: 'admin' },
            'probe', '😀'.repeat(500) + 'end', 'ok', resolve));
        const rows = await logs(h);
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(rows[0].target.length, 400);
        assert.ok(/^\?+$/.test(rows[0].target), '이모지가 ? 로 안 바뀌었다');
        assert.strictEqual(rows[0].action, 'probe');
    } finally { await h.close(); }
});

test('select_console_log — 최신순, 커서, 상한 200', async () => {
    const h = await boot({ cse: null });
    try {
        for (let i = 0; i < 7; i++) {
            await new Promise((resolve) => console_log.record(h.ctx, { aid: null, login: 'u', role: 'user' }, 'a' + i, 't', 'ok', resolve));
        }
        const p1 = await new Promise((r) => h.db_sql.select_console_log(h.conn, { limit: 3 }, (e, x) => r(x)));
        assert.deepStrictEqual(p1.rows.map((x) => x.action), ['a6', 'a5', 'a4']);
        assert.strictEqual(p1.more, true);
        const p2 = await new Promise((r) => h.db_sql.select_console_log(h.conn, { limit: 3, beforeId: p1.nextId }, (e, x) => r(x)));
        assert.deepStrictEqual(p2.rows.map((x) => x.action), ['a3', 'a2', 'a1']);
        const p3 = await new Promise((r) => h.db_sql.select_console_log(h.conn, { limit: 3, beforeId: p2.nextId }, (e, x) => r(x)));
        assert.deepStrictEqual(p3.rows.map((x) => x.action), ['a0']);
        assert.strictEqual(p3.more, false);
    } finally { await h.close(); }
});

test('Sessions · Limiter — 만료와 잠금', () => {
    const s = new auth.Sessions({ ttlMs: 20 });
    const t = s.create({ aid: 1, login: 'a', role: 'user', must_change: false });
    assert.match(t, /^[0-9a-f]{64}$/);
    assert.strictEqual(s.get(t).login, 'a');
    s.update_account(1, { must_change: true, login: 'b' });
    assert.strictEqual(s.get(t).must_change, true);
    assert.strictEqual(s.get(t).login, 'b');
    s.drop_account(1);
    assert.strictEqual(s.get(t), null);
    const t2 = s.create({ aid: 2, login: 'c', role: 'user' });
    const until = Date.now() + 40;
    while (Date.now() < until) { /* 만료를 기다린다 */ }
    assert.strictEqual(s.get(t2), null);

    const l = new auth.Limiter({ windowMs: 1000, max: 2, lockMs: 1000 });
    assert.strictEqual(l.hit('k'), 1);
    assert.strictEqual(l.over('k'), false);
    assert.strictEqual(l.locked('k'), false);
    l.hit('k');
    assert.strictEqual(l.locked('k'), true);
    assert.strictEqual(l.hit('k'), 3);
    assert.strictEqual(l.over('k'), true);
    l.clear('k');
    assert.strictEqual(l.locked('k'), false);
});

test('기동 — 활성 관리자가 없으면 ensure_default_admin 이 admin/admin(must_change) 을 만든다', async () => {
    const h = await boot({ cse: null });
    try {
        const created = await new Promise((r, j) => accounts.ensure_default_admin(h.conn, (e, c) => (e ? j(e) : r(c))));
        assert.strictEqual(created, true);
        const r = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.mustChange, true);
    } finally { await h.close(); }
});

test('동시에 보낸 틀린 로그인도 5번까지만 판정한다 — 나머지는 423, login_locked 는 한 줄', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const rs = await Promise.all(Array.from({ length: 10 }, () =>
            h.request('POST', '/api/login', { login: 'alice', password: 'wrong-wrong' })));
        const n401 = rs.filter((r) => r.status === 401).length;
        const n423 = rs.filter((r) => r.status === 423).length;
        assert.ok(n401 <= 5, '401 이 ' + n401 + '번이다');
        assert.strictEqual(n401 + n423, 10);
        const right = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(right.status, 423);
        const rows = await wait_logs(h, 1);
        await new Promise((r) => setTimeout(r, 100));
        assert.strictEqual((await logs(h)).filter((r) => r.action === 'login_locked').length, 1);
    } finally { await h.close(); }
});

test('자격 변경의 현재 비밀번호 추측도 동시에 보내도 5번까지만 판정한다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const c = { Cookie: await h.login('alice', 'password1') };
        const rs = await Promise.all(Array.from({ length: 10 }, () =>
            h.request('POST', '/api/account/credentials', { current: 'wrong-wrong', password: 'brand-new-pw' }, c)));
        assert.ok(rs.filter((r) => r.status === 401).length <= 5);
        assert.strictEqual(rs.filter((r) => r.status === 401 || r.status === 423).length, 10);
    } finally { await h.close(); }
});

test('끝 공백이 붙은 아이디는 맞는 비밀번호여도 401 — DB 에 묻지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        const r = await h.request('POST', '/api/login', { login: 'alice ', password: 'password1' });
        assert.strictEqual(r.status, 401);
        assert.strictEqual(r.body.error, 'BAD_CREDENTIALS');
        assert.ok(!r.cookie);
        assert.strictEqual((await h.request('POST', '/api/login', { login: 'Alice', password: 'password1' })).status, 401);
    } finally { await h.close(); }
});

// ── M2 — 'local' 은 프록시 헤더가 둘 다 없을 때만이다 ────────────────────────────
test("루프백이라도 X-Forwarded-For 만 있으면 local 이 아니다", () => {
    assert.strictEqual(auth.kind(fake('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), 'insecure');
    assert.strictEqual(auth.kind(fake('::1', { 'x-forwarded-for': '203.0.113.9' })), 'insecure');
    assert.strictEqual(auth.kind(fake('127.0.0.1', { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' })), 'https');
    assert.strictEqual(auth.kind(fake('127.0.0.1')), 'local');
});

test('Proto 줄이 빠진 프록시 뒤에서는 기본 비밀번호 로그인이 받아지지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', accounts.DEFAULT_PASSWORD, 'admin', { must_change: 1 });
        const r = await h.request('POST', '/api/login', { login: 'admin', password: accounts.DEFAULT_PASSWORD }, { 'X-Forwarded-For': '203.0.113.9' });
        assert.strictEqual(r.status, 400, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'INSECURE');
        assert.strictEqual(r.cookie, null);
    } finally { await h.close(); }
});

// ── M3 — 7579 알림(oneM2M 헤더)은 로그인 IP 한도를 깎지 못한다 ───────────────────
test('X-M2M-Origin · X-M2M-RI 가 든 요청은 세기 전에 400 이고 서버 안 로그인은 429 가 되지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('alice', 'password1', 'admin');
        for (let i = 0; i < 21; i++) {
            const hd = (i % 2) ? { 'X-M2M-Origin': 'Cnotifier' } : { 'X-M2M-RI': 'ri' + i };
            const r = await h.request('POST', '/api/login', { login: 'nobody', password: 'x' }, hd);
            assert.strictEqual(r.status, 400, i + ' ' + JSON.stringify(r.body));
            assert.strictEqual(r.body.error, 'NOT_CONSOLE_REQUEST');
        }
        const ok = await h.request('POST', '/api/login', { login: 'alice', password: 'password1' });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    } finally { await h.close(); }
});
