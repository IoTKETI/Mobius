'use strict';
// 같은 네트워크(사설 주소)에서 온 콘솔 요청 — adminLan 이 켜져 있을 때만 로그인 · 가입 · 자격 변경을 받는다.
// 실제 SQLite 와 실제 express 앱으로 보고, 보낸 쪽 주소만 헬퍼(opts.remote)가 바꾼다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const auth = require(path.join(__dirname, '..', 'mobius', 'manage', 'auth.js'));

function fake(addr, headers) {
    return { socket: { remoteAddress: addr }, headers: headers || {} };
}

test('kind — 설계 5.1 의 표', () => {
    const P = { 'x-forwarded-proto': 'https' }, H = { 'x-forwarded-proto': 'http' }, F = { 'x-forwarded-for': '1.1.1.1' };
    // [주소, 헤더, adminLan on, adminLan off]
    [['127.0.0.1', {}, 'local', 'local'], ['127.0.0.1', P, 'https', 'https'], ['127.0.0.1', H, 'insecure', 'insecure'],
     ['127.0.0.1', F, 'insecure', 'insecure'], ['192.168.0.5', {}, 'lan', 'insecure'], ['::ffff:10.0.0.5', {}, 'lan', 'insecure'],
     ['192.168.0.5', P, 'insecure', 'insecure'], ['192.168.0.5', F, 'insecure', 'insecure'], ['8.8.8.8', {}, 'insecure', 'insecure'],
     ['8.8.8.8', P, 'insecure', 'insecure']].forEach((c) => {
        assert.strictEqual(auth.kind(fake(c[0], c[1]), true), c[2], JSON.stringify(c));
        assert.strictEqual(auth.kind(fake(c[0], c[1]), false), c[3], JSON.stringify(c));
        assert.strictEqual(auth.kind(fake(c[0], c[1])), c[3], JSON.stringify(c));
    });
});

// 브라우저처럼 Origin 을 보낸다 — 같은 네트워크의 접속은 http 다
function browser(h, extra) {
    return Object.assign({ Origin: h.url }, extra || {});
}

function session_cookie(h, aid, login) {
    return auth.COOKIE + '=' + h.ctx.sessions.create({ aid: aid, login: login, role: 'admin', must_change: false });
}

test('lan — 로그인 · 가입 · 자격 변경이 된다', async () => {
    const h = await boot({ cse: null, lan: true, remote: '192.168.0.5' });
    try {
        await h.seed('owner', 'password1', 'admin');
        const ok = await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, browser(h));
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        assert.ok(ok.cookie, '쿠키가 안 왔다');
        assert.doesNotMatch(ok.setCookie, /Secure/, '평문 접속에서 Secure 쿠키는 저장되지 않는다');

        const made = await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' }, browser(h));
        assert.strictEqual(made.status, 201, JSON.stringify(made.body));
        assert.doesNotMatch(made.setCookie, /Secure/);

        const ch = await h.request('POST', '/api/account/credentials', { current: 'password1', password: 'password2' },
            browser(h, { Cookie: ok.cookie }));
        assert.strictEqual(ch.status, 200, JSON.stringify(ch.body));
    } finally { await h.close(); }
});

test('lan — 기본 비밀번호는 403', async () => {
    const h = await boot({ cse: null, lan: true, remote: '192.168.0.5' });
    try {
        await h.seed('admin', 'admin', 'admin', { must_change: 1 });
        const r = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' }, browser(h));
        assert.strictEqual(r.status, 403);
        assert.strictEqual(r.body.error, 'DEFAULT_PASSWORD_LOCAL_ONLY');
        assert.strictEqual(r.cookie, null);
    } finally { await h.close(); }
});

test('adminLan 이 꺼져 있으면 사설 주소의 로그인 · 가입 · 자격 변경이 400 INSECURE', async () => {
    const h = await boot({ cse: null, remote: '192.168.0.5' });
    try {
        const aid = await h.seed('owner', 'password1', 'admin');
        const tries = [
            await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, browser(h)),
            await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' }, browser(h)),
            await h.request('POST', '/api/account/credentials', { current: 'password1', password: 'password2' },
                browser(h, { Cookie: session_cookie(h, aid, 'owner') }))
        ];
        tries.forEach((r, i) => {
            assert.strictEqual(r.status, 400, i + ' ' + JSON.stringify(r.body));
            assert.strictEqual(r.body.error, 'INSECURE');
            assert.strictEqual(r.cookie, null);
        });
    } finally { await h.close(); }
});

test('adminLan 이 켜져 있어도 공인 주소는 400 INSECURE', async () => {
    const h = await boot({ cse: null, lan: true, remote: '8.8.8.8' });
    try {
        await h.seed('owner', 'password1', 'admin');
        const r = await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, browser(h));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.error, 'INSECURE');
    } finally { await h.close(); }
});
