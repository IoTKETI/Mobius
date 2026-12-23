'use strict';
// M1 — 관리 프로세스의 오류 응답에 스택·내부 메시지가 나가지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e instanceof Error ? e : new Error(JSON.stringify(r))) : res(r))));

function raw(h, method, p_, text, headers) {
    return new Promise((resolve, reject) => {
        const u = new URL(h.url);
        const req = http.request({ host: u.hostname, port: u.port, method: method, path: p_,
            headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }, headers || {}) }, (res) => {
            let s = '';
            res.on('data', (c) => { s += c; });
            res.on('end', () => { let b = s; try { b = JSON.parse(s); } catch (e) { /* 텍스트 */ } resolve({ status: res.statusCode, text: s, body: b }); });
        });
        req.on('error', reject);
        req.write(text);
        req.end();
    });
}
function leaks(text) { return /\bat .*\.js:\d+|node_modules|SyntaxError|TypeError|\\mobius\\|\/mobius\//.test(text); }

test('깨진 JSON 본문은 400 BAD_JSON 이고 스택이 없다 — 로그인 전에도', async () => {
    const h = await boot({ cse: null });
    try {
        for (const [m, u] of [['POST', '/api/login'], ['POST', '/api/signup'], ['POST', '/api/me/resources']]) {
            const r = await raw(h, m, u, '{"login": ');
            assert.strictEqual(r.status, 400, m + ' ' + u + ' ' + r.text);
            assert.strictEqual(r.body.error, 'BAD_JSON');
            assert.ok(!leaks(r.text), r.text);
        }
        const ok = await h.request('GET', '/api/session');
        assert.ok(ok.status === 200 || ok.status === 401);
    } finally { await h.close(); }
});

test("ty 가 '__proto__'·'constructor' 면 400 이고 프로토타입 객체를 집지 않는다", async () => {
    const h = await boot({ cse: { status: 201, rsc: '2001', body: {} } });
    try {
        await new Promise((res) => h.db.execRaw('delete from lookup', h.conn, () => res()));
        await new Promise((res) => h.db.execRaw("delete from ae", h.conn, () => res()));
        const alice = await h.seed('alice', 'password-alice', 'user');
        const o = { pi: '/Mobius', ri: '/Mobius/ae1', ty: 2, ct: T0, st: 0, rn: 'ae1', lt: T0, et: '20990101T000000', acpi: [], lbl: [], at: [], aa: [], sri: 'Cae1', spi: '/Mobius', cr: 'Cae1', or: '', apn: '', api: 'Napp', aei: 'Cae1', poa: [], nl: '', rr: 'true', csz: [], srv: [] };
        await p((cb) => h.db_sql.insert_ae(h.conn, o, cb));
        await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: 'Cae1', aid: alice, via: 'admin', linked_at: T0 }, cb));
        const u = { Cookie: await h.login('alice', 'password-alice') };
        for (const ty of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
            const r = await h.request('POST', '/api/me/resources', { parent: '/Mobius/ae1', ty: ty, attrs: { rn: 'x' } }, u);
            assert.strictEqual(r.status, 400, ty + ' ' + JSON.stringify(r.body));
            assert.strictEqual(r.body.error, 'NOT_ALLOWED');
            assert.ok(!leaks(JSON.stringify(r.body)));
        }
        assert.strictEqual(h.cse.calls.length, 0);
    } finally { await h.close(); }
});

test('본문을 읽지 못한 4xx(모르는 charset · 모르는 Content-Encoding)는 그 상태 그대로 BAD_BODY 이고 오류 로그가 없다', async () => {
    const h = await boot({ cse: null });
    const orig = console.error;
    const logged = [];
    console.error = function () { logged.push(Array.prototype.join.call(arguments, ' ')); };
    try {
        const r1 = await raw(h, 'POST', '/api/login', '{"login":"a","password":"b"}', { 'Content-Type': 'application/json; charset=latin1' });
        assert.strictEqual(r1.status, 415, r1.text);
        assert.strictEqual(r1.body.error, 'BAD_BODY');
        assert.ok(!leaks(r1.text), r1.text);
        const r2 = await raw(h, 'POST', '/api/login', '{"login":"a","password":"b"}', { 'Content-Encoding': 'br' });
        assert.strictEqual(r2.status, 415, r2.text);
        assert.strictEqual(r2.body.error, 'BAD_BODY');
        assert.deepStrictEqual(logged, []);
    } finally { console.error = orig; await h.close(); }
});

test('화면 경로의 오류(빌드에 index.html 이 없음)도 JSON 이고 스택이 없다 — 정적 경로 뒤에 처리기가 있다', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const express = require('express');
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-web-dist-'));
    const app = express();
    require('../mobius/manage/server.js').mount_web(app, dist);
    const srv = await new Promise((r) => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => r(s)); });
    try {
        const r = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: srv.address().port, path: '/users' }, (res) => {
            let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, text: s, type: res.headers['content-type'] }));
        }));
        assert.strictEqual(r.status, 404, r.text);
        assert.match(r.type, /application\/json/);
        assert.strictEqual(JSON.parse(r.text).error, 'NOT_FOUND');
        assert.ok(!leaks(r.text) && r.text.indexOf(dist) < 0, r.text);
    } finally {
        await new Promise((r) => srv.close(r));
        fs.rmSync(dist, { recursive: true, force: true });
    }
});

test('처리기 밖으로 새는 예외는 500 INTERNAL 고정 문구다 — 메시지·스택 없음', async () => {
    const h = await boot({ cse: null });
    try {
        const http_util = require('../mobius/manage/http_util');
        const wc = http_util.with_connection(h.db);
        const express = require('express');
        const app = express();
        app.get('/boom', (req, res) => wc(res, () => { throw new Error('비밀 내부 경로 C:\\secret\\x.js'); }));
        const srv = await new Promise((r) => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => r(s)); });
        try {
            const get = (pth) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: srv.address().port, path: pth }, (res) => {
                let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, text: s }));
            }));
            const r = await get('/boom');
            assert.strictEqual(r.status, 500);
            assert.ok(!/secret/.test(r.text), r.text);
        } finally { await new Promise((r) => srv.close(r)); }
    } finally { await h.close(); }
});
