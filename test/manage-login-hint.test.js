'use strict';
// 기본 관리자(admin/admin)를 만든 뒤 찍는 안내의 주소 — adminHost·adminPort 를 따른다.
// 기본 비밀번호는 루프백 소켓에서 온 요청(auth.kind 'local')만 받으므로, 루프백이 아닌 주소에 묶였으면 그 주소를 안내하지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const server = require('../mobius/manage/server.js');

test('루프백에 묶였으면 그 주소와 포트를 그대로 안내한다', () => {
    assert.strictEqual(server.local_login_url('127.0.0.1', 7580), 'http://127.0.0.1:7580');
    assert.strictEqual(server.local_login_url('127.0.0.1', 17580), 'http://127.0.0.1:17580');
    assert.strictEqual(server.local_login_url('localhost', 7600), 'http://localhost:7600');
    assert.strictEqual(server.local_login_url('::1', 7580), 'http://[::1]:7580');
});

test('모든 주소(0.0.0.0 · ::)에 묶였으면 서버 안에서 들어갈 루프백 주소를 안내한다', () => {
    assert.strictEqual(server.local_login_url('0.0.0.0', 7581), 'http://127.0.0.1:7581');
    assert.strictEqual(server.local_login_url('::', 7581), 'http://127.0.0.1:7581');
});

test('루프백이 아닌 한 주소에 묶였으면 null — 그 주소로 온 요청은 로그인할 수 없다', () => {
    assert.strictEqual(server.local_login_url('192.168.0.10', 7580), null);
    assert.strictEqual(server.local_login_url('10.0.0.5', 7580), null);
});

test('기본 관리자 안내 줄에 포트를 박아 두지 않는다', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'manage', 'server.js'), 'utf8');
    const line = src.split('\n').filter((l) => l.includes('기본 관리자 admin/admin'));
    assert.ok(line.length > 0, '안내 줄이 있어야 한다');
    for (const l of line) { assert.ok(!/7580/.test(l), '포트를 글자로 적지 않는다: ' + l.trim()); }
});
