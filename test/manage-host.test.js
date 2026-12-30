'use strict';
// 콘솔에 직접 접속한 요청의 Host — 바깥 웹 페이지가 자기 이름의 주소를 이 컴퓨터로 바꿔치기해(DNS 리바인딩) 브라우저를 거쳐
// 콘솔에 요청하는 것을 막는다. 그 요청은 소켓 주소도 Origin 도 정상으로 보이고, Host 만 바깥 이름이다.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const auth = require(path.join(__dirname, '..', 'mobius', 'manage', 'auth.js'));

const EVIL = { Host: 'evil.example:7580', Origin: 'http://evil.example:7580' };

function req(addr, host, extra) {
    return { socket: { remoteAddress: addr }, headers: Object.assign(host === undefined ? {} : { host: host }, extra || {}) };
}

test('host_ok — 직접 접속이면 IP 주소 · localhost · 이 컴퓨터 이름만 받는다', () => {
    const me = os.hostname();
    ['127.0.0.1:7580', '127.0.0.1', 'localhost:7580', 'LOCALHOST', '[::1]:7580', '[::1]', '192.168.0.10:7580',
     me + ':7580', me.toUpperCase(), me + '.local:7580'].forEach((h) => {
        assert.strictEqual(auth.host_ok(req('127.0.0.1', h), false), true, h);
        assert.strictEqual(auth.host_ok(req('192.168.0.5', h), true), true, h);
    });
    ['evil.example:7580', 'evil.example', '127.0.0.1.evil.example:7580', 'localhost.evil.example', me + '.evil.example',
     '', ':7580', '[evil]:7580', undefined].forEach((h) => {
        assert.strictEqual(auth.host_ok(req('127.0.0.1', h), false), false, String(h));
        assert.strictEqual(auth.host_ok(req('192.168.0.5', h), true), false, String(h));
    });
});

test('host_ok — nginx 를 거친 요청의 Host 는 보지 않는다', () => {
    assert.strictEqual(auth.host_ok(req('127.0.0.1', 'console.example.com', { 'x-forwarded-proto': 'https' }), false), true);
    assert.strictEqual(auth.host_ok(req('127.0.0.1', 'console.example.com', { 'x-forwarded-proto': 'http' }), false), true);
});

test('기본 관리자가 그대로여도 바깥 이름으로 온 로그인은 403 BAD_HOST 이고 세션이 없다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('admin', 'admin', 'admin', { must_change: 1 });
        const r = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' }, EVIL);
        assert.strictEqual(r.status, 403, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'BAD_HOST');
        assert.strictEqual(r.cookie, null);
        // 같은 요청이 서버의 브라우저(127.0.0.1)에서 오면 된다
        const ok = await h.request('POST', '/api/login', { login: 'admin', password: 'admin' }, { Origin: h.url });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    } finally { await h.close(); }
});

test('같은 네트워크 접속도 바깥 이름이면 가입 · 조회 · 로그인이 모두 403 BAD_HOST', async () => {
    const h = await boot({ cse: null, lan: true, remote: '192.168.0.5' });
    try {
        await h.seed('owner', 'password1', 'admin');
        const tries = [
            await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, EVIL),
            await h.request('POST', '/api/signup', { login: 'newbie', password: 'password1' }, EVIL),
            await h.request('GET', '/api/signup/open', undefined, EVIL),
            await h.request('GET', '/api/session', undefined, EVIL)
        ];
        tries.forEach((r, i) => {
            assert.strictEqual(r.status, 403, i + ' ' + JSON.stringify(r.body));
            assert.strictEqual(r.body.error, 'BAD_HOST', String(i));
        });
        const ok = await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, { Origin: h.url });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    } finally { await h.close(); }
});

test('바깥 페이지가 X-Forwarded-Proto 를 스스로 붙여도 로그인되지 않는다 — Origin 이 http 라 어긋난다', async () => {
    const h = await boot({ cse: null });
    try {
        await h.seed('owner', 'password1', 'admin');
        const r = await h.request('POST', '/api/login', { login: 'owner', password: 'password1' }, Object.assign({ 'X-Forwarded-Proto': 'https' }, EVIL));
        assert.strictEqual(r.status, 403);
        assert.strictEqual(r.body.error, 'BAD_ORIGIN');
        assert.strictEqual(r.cookie, null);
    } finally { await h.close(); }
});
