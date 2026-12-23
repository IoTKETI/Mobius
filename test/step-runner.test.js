'use strict';
// 라우트의 단계 실행기(mobius/http/step_runner.js) — next 의 세 가지 뜻과 잘못 부른 경우.

const test = require('node:test');
const assert = require('node:assert');
const runner = require('../mobius/http/step_runner');
const reason = require('../mobius/reason');

function settler(log) {
    return { error: (c) => { log.push('error:' + c); } };
}
function step(name, log, fn) {
    // 이름이 로그에 나가는지 보려고 함수 이름을 붙인다
    const f = { [name]: function (request, response, settle, next) { log.push(name); fn(next, settle); } }[name];
    return f;
}

test('next() 와 next(\'200\') 은 다음 단계로 간다', () => {
    const log = [];
    runner.run([
        step('a', log, (next) => next()),
        step('b', log, (next) => next('200')),
        step('c', log, () => {})
    ], {}, {}, settler(log));
    assert.deepStrictEqual(log, ['a', 'b', 'c']);
});

test('next(code) 는 문자열 200 이 아니면 settle.error(code) 로 끝낸다 — 숫자 200 · undefined · null 도', () => {
    [['400-1', 'error:400-1'], [200, 'error:200'], [undefined, 'error:undefined'], [null, 'error:null'], ['', 'error:']].forEach(([code, want]) => {
        const log = [];
        runner.run([step('a', log, (next) => next(code)), step('b', log, () => {})], {}, {}, settler(log));
        assert.deepStrictEqual(log, ['a', want], String(code));
    });
});

test('next 를 부르지 않는 단계에서 멈춘다 — 응답은 그 단계가 맡는다', () => {
    const log = [];
    runner.run([step('a', log, () => {}), step('b', log, () => {})], {}, {}, settler(log));
    assert.deepStrictEqual(log, ['a']);
});

test('단계에 request · response · settle 을 그대로 넘긴다', () => {
    const request = {}, response = {}, settle = settler([]);
    let got = null;
    runner.run([function (q, r, s) { got = [q, r, s]; }], request, response, settle);
    assert.strictEqual(got[0], request);
    assert.strictEqual(got[1], response);
    assert.strictEqual(got[2], settle);
});

test('비동기 콜백 안에서 부른 next 도 다음 단계로 간다', async () => {
    const log = [];
    await new Promise((resolve) => {
        runner.run([
            step('a', log, (next) => setImmediate(() => next('200'))),
            step('b', log, () => resolve())
        ], {}, {}, settler(log));
    });
    assert.deepStrictEqual(log, ['a', 'b']);
});

test('한 단계가 next 를 두 번 부르면 두 번째는 버리고 로그를 남긴다 — 뒤 단계가 두 번 돌지 않는다', (t) => {
    const errs = [];
    t.mock.method(console, 'error', (m) => { errs.push(String(m)); });
    const log = [];
    runner.run([
        step('twice', log, (next) => { next(); next(); next('400-1'); }),
        step('b', log, () => {})
    ], {}, {}, settler(log));
    assert.deepStrictEqual(log, ['twice', 'b']);
    assert.strictEqual(errs.length, 2);
    assert.match(errs[0], /twice/);
});

test('마지막 단계가 next 를 부르면 500-9 로 끝낸다 — 응답할 단계가 없다', (t) => {
    const errs = [];
    t.mock.method(console, 'error', (m) => { errs.push(String(m)); });
    const log = [];
    runner.run([step('only', log, (next) => next())], {}, {}, settler(log));
    assert.deepStrictEqual(log, ['only', 'error:500-9']);
    assert.match(errs[0], /only/);
    // 마지막 단계의 next(code) 는 그 사유 그대로다
    const log2 = [];
    runner.run([step('only', log2, (next) => next('404-1'))], {}, {}, settler(log2));
    assert.deepStrictEqual(log2, ['only', 'error:404-1']);
});

test('500-9 는 카탈로그에 있고 HTTP 500 이다', () => {
    const r = reason.get('500-9');
    assert.ok(r, '500-9 가 없다');
    assert.strictEqual(r.code.http, 500);
});
