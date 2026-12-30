/**
 * 경로가 없는 요청 주소 — 워커를 죽이지 않고 404-3(CSEBase was not found)으로 끝난다.
 *
 * 라우트는 app.get('*') 라 HTTP 파서가 받은 주소가 모두 여기까지 온다. 'GET * HTTP/1.1'(RFC 9110 의 asterisk-form)에는
 * 빗금이 없어 첫 조각이 없고, 'http://%23'(%23 은 # 로 바뀐다) · '//a@b' 는 url.parse 가 호스트로만 읽어 pathname 이 null
 * 이며, '//a@[abc' 는 url.parse 가 던진다. get_target_url 은 DB 콜백 안에서 도니 던지면 워커가 죽는다 — 인증 없는 요청
 * 하나로 그렇게 됐다(2026-12-30 실측).
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 첫 조각을 있는지 보지 않고 읽음             → '*' 에서 TypeError
 *   - 404 갈래에서 pathname 을 그대로 split 함    → 'http://%23' · '//a@b' 에서 TypeError
 *   - 주소를 url.parse 로 바로 읽음               → '//a@[abc' 에서 ERR_INVALID_URL
 *   - 경로가 있는 주소까지 막음                   → 아래 「경로가 있으면」
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

process.env.MOBIUS_SQLITE_PATH = path.join(os.tmpdir(), 'mobius-address-no-path-' + process.pid + '.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const db_sql = require('../mobius/sql_action');
const { get_target_url } = require('../mobius/http/target_url.js');

// 리소스가 하나도 없는 DB. 물은 주소를 적는다
const asked = [];
db_sql.select_target = (conn, ri, sri, sub_col, cb) => { asked.push(ri); cb(null, [], false); };

function run(method, u) {
    asked.length = 0;
    const codes = [];
    const request = { method: method, url: u, headers: {}, query: {} };
    get_target_url(request, (code) => { codes.push(code); });
    return { codes: codes, asked: asked.slice(), request: request };
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'];

test("빗금이 없는 주소('*')는 404-3 이고 DB 에 묻지 않는다", function () {
    // '*?x=/Ab12' — 쿼리 속 빗금 뒤를 리소스 id 로 읽지 않는다
    ['*', '*abc', '*?rcn=1', '*#a', '*?x=/Ab12'].forEach((u) => METHODS.forEach((m) => {
        const r = run(m, u);
        assert.deepStrictEqual(r.codes, ['404-3'], m + ' ' + u);
        assert.deepStrictEqual(r.asked, [], m + ' ' + u);
    }));
});

test('호스트만 있거나 읽을 수 없는 주소도 404-3 이다', function () {
    ['http://%23', 'http://', '//a@b', '//a@b?rcn=1', '//a@[abc', '/_/a@b', '/_/a@[abc'].forEach((u) => METHODS.forEach((m) => {
        const r = run(m, u);
        assert.deepStrictEqual(r.codes, ['404-3'], m + ' ' + u);
        assert.deepStrictEqual(r.asked, [], m + ' ' + u);
    }));
});

test('경로가 있으면 지금까지처럼 찾아보고, CSEBase 밖이면 원격 CSE 를 본다(301-1)', function () {
    [
        ['/Mobius/nosuch', '/Mobius/nosuch', '404-1'],
        ['/Mobius/ae/a@b', '/Mobius/ae/a@b', '404-1'],
        ['/~/Mobius2/Mobius/nosuch', '/Mobius/nosuch', '404-1'],
        ['/_/sp.test/Mobius2/Mobius/nosuch', '/Mobius/nosuch', '404-1'],
        ['/', '/', '301-1'],
        ['/nosuch', '/nosuch', '301-1'],
        ['/csr1/cb/ae', '/csr1/cb/ae', '301-1'],
        ['http://x/csr1/cb', 'http://x/csr1/cb', '301-1']
    ].forEach((c) => {
        const r = run('GET', c[0]);
        assert.deepStrictEqual(r.codes, [c[2]], c[0]);
        assert.deepStrictEqual(r.asked, [c[1]], c[0]);
    });
});

test("주소의 '#속성' 은 그대로 request.hash 다", function () {
    assert.strictEqual(run('GET', '/Mobius/nosuch#lbl').request.hash, '#lbl');
    assert.strictEqual(run('GET', '/Mobius/nosuch%23lbl').request.hash, '#lbl');
    assert.strictEqual(run('GET', '/Mobius/nosuch').request.hash, null);
});
