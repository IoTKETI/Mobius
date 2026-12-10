'use strict';
// sub 의 psn · pn · nsp · nec 는 숫자로, ln 은 불리언으로 나간다 (2026-12-10).
//
// 규격 타입: psn · nsp 는 positiveInteger, pn 은 열거(정수), nec 는 m2m:eventCat(정수),
// ln 은 boolean 이다. 저장은 다섯 다 varchar(45) 라 저장한 문자열이 그대로 나가고 있었다 —
// pn:"1" · ln:"true". 응답과 알림(m2m:sgn 의 nec)에서 규격 타입으로 되돌린다.
//
// 입구 검사(0 이상의 정수 · true/false)는 test/numeric-attrs.test.js 가 본다.
// smd dcrp 는 대상이 아니다 — Release 2 계열에서 문자열(application/rdf+xml)이다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심고 발송 본문을 기록한다
const posts = [];
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true,
    exports: { post: (nu, xm2mri, body) => posts.push(JSON.parse(body)) } };

const db = require(M('db'));
db.getConnection = (cb) => cb('200', { fake: true });
db.release = () => {};
const db_sql = require(M('sql_action'));
let SUBS = [];
db_sql.select_subs_by_pi = (c, pi, cb) => setImmediate(() => cb(null, SUBS));

const responder = require(M('responder.js'));
const sgn = require(M('sgn.js'));

function normalize(root, attrs) {
    const o = { [root]: JSON.parse(JSON.stringify(attrs)) };
    responder.typeCheckforJson(o);
    return o[root];
}

test('응답 — 저장된 문자열이 숫자 · 불리언으로 나간다', function () {
    const r = normalize('m2m:sub', { rn: 's', ty: '23', psn: '5', pn: '1', nsp: '3', nec: '2', ln: 'true', nct: '2' });
    assert.strictEqual(r.psn, 5);
    assert.strictEqual(r.pn, 1);
    assert.strictEqual(r.nsp, 3);
    assert.strictEqual(r.nec, 2);
    assert.strictEqual(r.ln, true);
    assert.strictEqual(normalize('m2m:sub', { ln: 'false' }).ln, false);
});

test('응답 — 값 없음(\'\')은 null · false 로 나가지 않고 빠진다', function () {
    // 배포 sub 3,024행이 전부 이 모양이다(2026-12-10) — 응답이 달라지지 않는다
    const r = normalize('m2m:sub', { rn: 's', psn: '', pn: '', nsp: '', nec: '', ln: '' });
    for (const a of ['psn', 'pn', 'nsp', 'nec', 'ln']) {
        assert.ok(!(a in r), a + ' 가 남았다: ' + JSON.stringify(r[a]));
    }
});

test('응답 — smd dcrp 는 문자열 그대로 나간다', function () {
    assert.strictEqual(normalize('m2m:smd', { dcrp: 'application/rdf+xml' }).dcrp, 'application/rdf+xml');
});

function fire() {
    return new Promise((resolve) => {
        const request = { headers: { rootnm: 'cin' }, method: 'post', targetObject: { cnt: { ri: '/M/p', ty: '3' } } };
        const l = console.log, e = console.error; console.log = () => {}; console.error = () => {};
        sgn.check(request, { ri: '/M/p/c', sri: '4-c', pi: '/M/p', spi: '3-p', ty: '4', con: 'v', st: 1 }, 3, () => {
            console.log = l; console.error = e; resolve();
        });
    });
}

function sub(ri, nec) {
    return { ri: ri, nu: '["http://h/' + ri.split('/').pop() + '"]', enc: '{"net":[3]}', nct: '2', nec: nec, cr: 'C' };
}

test('알림 — m2m:sgn 의 nec 는 숫자다', async function () {
    posts.length = 0;
    SUBS = [sub('/M/p/s1', '2'), sub('/M/p/s2', '100')];
    await fire();
    assert.deepStrictEqual(posts.map((p) => p['m2m:sgn'].nec), [2, 100]);
});

test('알림 — nec 가 없으면(\'\' · null) 싣지 않는다', async function () {
    posts.length = 0;
    SUBS = [sub('/M/p/s1', ''), sub('/M/p/s2', null)];
    await fire();
    assert.strictEqual(posts.length, 2);
    posts.forEach((p) => assert.ok(!('nec' in p['m2m:sgn']), JSON.stringify(p['m2m:sgn'].nec)));
});

test('알림 — 입구 검사 전에 저장된 숫자 아닌 nec 는 문자열 그대로 보낸다', async function () {
    posts.length = 0;
    SUBS = [sub('/M/p/s1', 'immediate')];
    await fire();
    assert.strictEqual(posts[0]['m2m:sgn'].nec, 'immediate');
});
