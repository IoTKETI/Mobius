'use strict';
// filterCriteria 의 숫자 조건 — 잘못된 값이면 400-87(4000 BAD_REQUEST)이다.
//
// TS-0004 V3.11.2 6.3.5.8 표 6.3.5.8-1(m2m:filterCriteria) 의 형: stateTagSmaller(sts) · sizeBelow(szb) · level(lvl) ·
// offset(ofst) 은 positiveInteger, stateTagBigger(stb) · sizeAbove(sza) · limit(lim) 은 nonNegativeInteger 다.
// **ofst 는 0 도 받는다** — 배포 접근 로그 32일치(2026-11-17~12-18)에 ofst=0 이 351만 건이다.
// ATS DIS_007 이 fu 없이 szb=-1 을 보내고 4000 을 기대한다. Mobius 는 그 값을 조용히 버리고(sql_action 의
// sanitize_discovery_query) 2000 을 냈다(2026-12-18). 같은 로그에 정수가 아니거나 음수인 값은 0건이다.
//
// 이 시험이 잡는 것:
//   - 음수 · 0(positiveInteger 자리) · 소수 · 글자 · 목록을 받음
//   - 정상 값(0 이상의 정수 문자열)을 거절함
//   - app.js 의 헤더 검사가 이 검사를 부르지 않음

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const app_source = require('./lib/app_source');

const fc = require('../mobius/filter_criteria');

test('정상 값과 없는 값은 통과한다', function () {
    assert.strictEqual(fc.check({}), null);
    assert.strictEqual(fc.check({ fu: 2, rcn: 1 }), null);
    assert.strictEqual(fc.check({ szb: '1', sts: '3', sza: '0', stb: '0', lim: '0', lvl: '2', ofst: '10' }), null);
    assert.strictEqual(fc.check({ szb: 5 }), null, '숫자로 와도 된다');
    assert.strictEqual(fc.check({ ofst: '0', lim: '100' }), null, '배포 클라이언트가 보내는 ofst=0');
});

test('positiveInteger 자리(sts · szb · lvl)는 1 이상이다', function () {
    assert.strictEqual(fc.check({ szb: '-1' }), '400-87', 'ATS DIS_007');
    assert.strictEqual(fc.check({ szb: '0' }), '400-87');
    assert.strictEqual(fc.check({ sts: '0' }), '400-87');
    assert.strictEqual(fc.check({ lvl: '0' }), '400-87');
});

test('nonNegativeInteger 자리(stb · sza · lim)와 ofst 는 0 이상이다', function () {
    ['stb', 'sza', 'lim', 'ofst'].forEach(function (k) {
        var q = {};
        q[k] = '-1';
        assert.strictEqual(fc.check(q), '400-87', k + '=-1');
    });
});

test('정수가 아니면 거절한다 — 소수 · 글자 · 빈 값 · 목록', function () {
    assert.strictEqual(fc.check({ lim: '1.5' }), '400-87');
    assert.strictEqual(fc.check({ szb: 'abc' }), '400-87');
    assert.strictEqual(fc.check({ lvl: '' }), '400-87');
    assert.strictEqual(fc.check({ sza: ['1', '2'] }), '400-87', 'sza=1&sza=2');
    assert.strictEqual(fc.check({ ofst: { x: '1' } }), '400-87', 'ofst[x]=1');
});

test('app.js 의 헤더 검사가 부른다', function () {
    const src = app_source.read();
    assert.match(src, /filter_criteria\.check\(request\.query\)/);
});
