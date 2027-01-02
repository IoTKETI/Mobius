'use strict';
// 휴지통 이름 규칙 — 지운 리소스의 경로(ri)와 sri 를 `~번호` 로 바꾸고 되돌리는 값 함수(mobius/trash_path.js).
const test = require('node:test');
const assert = require('node:assert');
const tp = require('../mobius/trash_path');

test('경로와 sri 가 갔다가 그대로 돌아온다', () => {
    const R = '/Mobius/ae1';
    assert.strictEqual(tp.to(7, R, R), '~7');
    assert.strictEqual(tp.to(7, R, R + '/c1/한글'), '~7/c1/한글');
    assert.strictEqual(tp.from(7, R, '~7'), R);
    assert.strictEqual(tp.from(7, R, '~7/c1/한글'), R + '/c1/한글');
    assert.strictEqual(tp.sri_to(7, 'CAE1'), '~7~CAE1');
    assert.strictEqual(tp.sri_from(7, '~7~CAE1'), 'CAE1');
});

test('번호가 접두가 겹치는 항목을 섞지 않는다 — ~7 과 ~70', () => {
    assert.strictEqual(tp.root(7), '~7');
    assert.strictEqual(tp.from(70, '/Mobius/b', '~70/c'), '/Mobius/b/c');
    assert.throws(() => tp.from(7, '/Mobius/b', '~70/c'), /~70\/c/);
    assert.throws(() => tp.to(7, '/Mobius/a', '/Mobius/ab'), /\/Mobius\/ab/);
    assert.throws(() => tp.sri_from(7, '~70~x'), /~70~x/);
});

test('is — ~ 로 시작하는 문자열만', () => {
    assert.deepStrictEqual(['~7', '~7/c', '/Mobius/~7', '', null, undefined].map(tp.is), [true, true, false, false, false, false]);
});

test('ROOT_PI 는 휴지통에 든 리소스의 부모 칸이다 — 어떤 경로와도 같지 않다', () => {
    assert.strictEqual(tp.ROOT_PI, '~');
    assert.ok(tp.is(tp.ROOT_PI));
});
