'use strict';
// 로그인 아이디의 끝 공백 — 실제 MySQL. utf8_bin 은 PAD SPACE 라 WHERE login = 'alice ' 가 alice 행에 맞는다.
// 규칙에 맞지 않는 아이디는 DB 에 묻지 않으므로 그 상태에서도 인증이 되면 안 된다 (test/manage-auth.test.js 의 짝).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const http = require('node:http');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

let f = null, srv = null, port = 0;

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    const sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    const accounts = require(path.join(lane.ROOT, 'mobius', 'manage', 'accounts'));
    const auth = require(path.join(lane.ROOT, 'mobius', 'manage', 'auth'));
    await new Promise((res, rej) => accounts.create_account(f.conn, { login: 'alice', password: 'password-1', role: 'user' }, (e) => (e ? rej(e) : res())));
    const express = require('express');
    const app = express();
    app.use(express.json());
    require(path.join(lane.ROOT, 'mobius', 'manage', 'routes_auth')).install(app, {
        db: f.db, db_sql: sql, sessions: new auth.Sessions({}), auth: auth.make_limiters()
    });
    srv = http.createServer(app);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    port = srv.address().port;
});
test.after(async () => {
    if (srv) { await new Promise((r) => srv.close(r)); }
    if (f) { await f.close(); }
});

function login(l, pw) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ login: l, password: pw });
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/login', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
            let s = '';
            res.on('data', (c) => { s += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(s), cookie: res.headers['set-cookie'] }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

test("끝 공백이 붙은 아이디는 맞는 비밀번호로도 인증되지 않는다 — 정확한 아이디는 된다", async () => {
    const padded = await login('alice ', 'password-1');
    assert.strictEqual(padded.status, 401);
    assert.strictEqual(padded.body.error, 'BAD_CREDENTIALS');
    assert.ok(!padded.cookie, '쿠키가 나갔다');
    const exact = await login('alice', 'password-1');
    assert.strictEqual(exact.status, 200);
});
