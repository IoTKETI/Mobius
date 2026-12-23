'use strict';
// 컨테이너의 disableRetrieval(disr) — 켜져 있으면 그 아래 cin 의 조회·삭제를 405-6 으로
// (mobius/disable_retrieval.js, TS-0004 7.4.7.2.2 · 7.4.7.2.4 · 7.4.27 · 7.4.28).
// 옛 검사는 cin **생성** 자리에서 저장값 "true" 를 `== true` 로 비교해 한 번도 맞지 않았다 —
// disr:true 컨테이너 아래에서 cin 생성 201, la 조회 200 이었다(2026-12-10 두 백엔드 실측).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const db_sql = require(M('sql_action.js'));
const responder = require(M('responder.js'));
const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));
const dr = require(M('disable_retrieval.js'));

// select_cnt_disr 을 갈아 끼운다 — 모듈이 호출 때 db_sql 객체에서 읽는다
function with_disr(rows_or_err, fn) {
    const orig = db_sql.select_cnt_disr;
    const asked = [];
    db_sql.select_cnt_disr = function (connection, ri, cb) {
        asked.push(ri);
        if (rows_or_err instanceof Error) { cb(rows_or_err); }
        else { cb(null, rows_or_err); }
    };
    try { return fn(asked); }
    finally { db_sql.select_cnt_disr = orig; }
}

function check(target) {
    let got = '콜백 없음';
    let calls = 0;
    dr.check({}, target, function (code) { got = code; calls++; });
    assert.strictEqual(calls, 1, '콜백이 ' + calls + '번 불렸다');
    return got;
}

const CIN = { ty: 4, ri: '/Mobius/ae/c/ci1', pi: '/Mobius/ae/c' };

test('부모 컨테이너의 disr 이 true 면 cin 은 405-6', function () {
    ['true', true].forEach(function (v) {
        with_disr([{ disr: v }], function (asked) {
            assert.strictEqual(check(CIN), '405-6', 'disr=' + JSON.stringify(v));
            assert.deepStrictEqual(asked, ['/Mobius/ae/c'], '부모(pi)의 cnt 행을 읽는다');
        });
    });
});

test('disr 이 false · 빈 값 · null 이거나 부모 행이 없으면 통과', function () {
    [[{ disr: 'false' }], [{ disr: '' }], [{ disr: null }], []].forEach(function (rows) {
        with_disr(rows, function () {
            assert.strictEqual(check(CIN), null, JSON.stringify(rows));
        });
    });
});

test('응답이 true 로 내는 값과 같은 판정이다 — responder.as_bool', function () {
    // 옛 행에 남았을 수 있는 "1" 은 응답이 disr:true 로 낸다 — 동작도 그래야 한다
    with_disr([{ disr: '1' }], function () {
        assert.strictEqual(responder.as_bool('1'), true);
        assert.strictEqual(check(CIN), '405-6');
    });
    with_disr([{ disr: 'yes' }], function () {
        assert.strictEqual(responder.as_bool('yes'), false);
        assert.strictEqual(check(CIN), null);
    });
});

test('cin 이 아니면 DB 를 읽지 않는다', function () {
    with_disr([{ disr: 'true' }], function (asked) {
        [{ ty: 3, ri: '/Mobius/ae/c', pi: '/Mobius/ae' }, { ty: 2, ri: '/Mobius/ae', pi: '/Mobius' },
         { ty: '3', pi: '/Mobius/ae' }, null].forEach(function (t) {
            assert.strictEqual(check(t), null, JSON.stringify(t));
        });
        assert.deepStrictEqual(asked, []);
    });
    with_disr([{ disr: 'true' }], function () {
        assert.strictEqual(check({ ty: '4', pi: '/Mobius/ae/c' }), '405-6', 'ty 가 문자열로 와도 cin 이다');
    });
});

test('DB 실패는 500-1', function () {
    with_disr(new Error('boom'), function () {
        assert.strictEqual(check(CIN), '500-1');
    });
});

test('guard — 막히면 연산을 부르지 않고, 통과하면 같은 콜백을 그대로 넘긴다', function () {
    const request = { db_connection: {}, targetObject: { cin: CIN } };
    with_disr([{ disr: 'true' }], function () {
        let ran = 0, code = null;
        dr.guard(function () { ran++; })(request, {}, function (c) { code = c; });
        assert.strictEqual(ran, 0);
        assert.strictEqual(code, '405-6');
    });
    with_disr([{ disr: 'false' }], function () {
        const cb = function () {};
        let seen = null;
        dr.guard(function (req, res, callback) { seen = callback; })(request, {}, cb);
        assert.strictEqual(seen, cb, '콜백을 감싸지 않는다 — (null, out) 이 그대로 올라가야 한다');
    });
});

test('405-6 은 OPERATION_NOT_ALLOWED 다', function () {
    assert.strictEqual(reason.REASON['405-6'].code, rsc.RSC.OPERATION_NOT_ALLOWED);
});

test('select_cnt_disr 은 cnt 의 PK 한 건이다', function () {
    const src = require('./lib/sql_source').read();
    const s = src.indexOf('exports.select_cnt_disr = function');
    assert.ok(s > 0);
    const body = src.slice(s, src.indexOf('};', s));
    assert.ok(/facade\.k\('cnt'\)\.select\('disr'\)\.where\(\{ ri: ri \}\)/.test(body), body);
});

// app.js — 조회(discovery 제외)와 삭제가 guard 를 지나고, 생성 자리에는 disr 검사가 없다
const APP = app_source.read()
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');
const strip = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');
function fn_body(name) {
    return app_source.fn(name, strip);
}

test('app.js: lookup_retrieve 는 discovery 가 아닐 때 guard 를 지난다', function () {
    const b = fn_body('lookup_retrieve');
    assert.ok(b.includes("(request.query.fu == 1) ? resource.retrieve : disable_retrieval.guard(resource.retrieve)"), b);
    assert.ok(b.includes('authorize_and_run(request, response, resultObj, access_value, run, callback)'), b);
});

test('app.js: lookup_delete 는 guard 를 지난다', function () {
    assert.ok(fn_body('lookup_delete').includes('disable_retrieval.guard(resource.delete)'));
});

test('app.js: 생성 자리에는 disr 검사가 없다 — 규격은 생성을 막지 않는다', function () {
    assert.ok(!/disr/.test(fn_body('lookup_create')));
    assert.ok(!/parentObj\.disr/.test(APP));
});
