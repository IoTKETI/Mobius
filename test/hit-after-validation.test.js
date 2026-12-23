/**
 * 남은 일 §5.1 — hit 집계는 헤더 검증을 통과한 요청만 센다.
 *
 * 네 라우트 다 count_hit 이 check_xm2m_headers 의 성공 갈래 안에 있어야 한다.
 * 예전에는 검증 앞에서 세어 X-M2M-RI·Origin 이 없어 400 으로 거절될 요청도
 * 들어갔다. GET 은 extra api(/hit 등)를 뺀 뒤이기도 하다.
 *
 * 라우트는 단계 배열이다(mobius/http/routes.js, 2026-12-24). 부른 순서는 test/route-steps.test.js 가
 * 동작으로 본다 — 헤더가 실패하면 hit 없이 끝나고, 통과하면 바로 hit 이다. 여기서는 소스로
 * 두 가지를 더 잠근다: count_hit 을 부르는 곳은 헤더 단계 하나이고, 네 라우트 다 그 단계로 시작한다.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const app_source = require('./lib/app_source');

const src = app_source.read()
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');

test('count_hit 은 헤더 단계 한 곳에서 헤더 검증을 통과한 뒤에만 부른다 — 네 라우트 다 그 단계로 시작한다', () => {
    // 정의 하나와 부르는 곳 하나
    assert.strictEqual((src.match(/count_hit\(/g) || []).length, 2, 'count_hit 을 부르는 곳이 헤더 단계 밖에도 있다');
    const step = app_source.fn('headers_step');
    assert.ok(step, 'headers_step 을 못 찾았다 — 이 시험의 전제가 바뀌었다');
    const check = step.indexOf('check_xm2m_headers(request, (code) => {');
    const reject = step.indexOf("if (code !== '200') { next(code); return; }");
    const hit = step.indexOf('count_hit(');
    assert.ok(check >= 0 && reject > check && hit > reject, '헤더 단계가 검증 → 거절 → 집계 순서가 아니다');
    ['POST', 'GET', 'PUT', 'DELETE'].forEach((m) => {
        assert.match(src, new RegExp('var ' + m + '_STEPS = \\[\\s*headers_step,'), m + ' 라우트가 헤더 단계로 시작하지 않는다');
    });
});

// 2026-12-18 부터 count_hit 은 워커 메모리에만 센다 — 표에는 hit_counter 가 주기마다 쓴다.
// 동작은 test/hit-counter.test.js 가 본다.
test('count_hit 은 메모리에만 센다 — 요청마다 커넥션을 빌리지 않는다', () => {
    const at = src.indexOf('function count_hit(binding)');
    assert.ok(at > 0, 'count_hit 을 못 찾았다');
    const body = src.slice(at, src.indexOf('\n}', at));
    assert.ok(/hit_counter\.add\(binding\)/.test(body), 'count_hit 이 hit_counter.add 를 부르지 않는다');
    assert.doesNotMatch(body, /getConnection|set_hit/, 'count_hit 이 요청마다 DB 에 쓴다');
    assert.strictEqual((src.match(/db_sql\.set_hit\(/g) || []).length, 0, 'app.js 가 set_hit 를 다시 부른다');
});
