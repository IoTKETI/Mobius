'use strict';
// m2m:scheduleEntry — TS-0004 V3.11.2 7.4.9.1 표 7.4.9.1-4. ACP 의 accessControlWindow(actw)가 쓴다.
//
//   초(0-59) 분(0-59) 시(0-23) 일(1-31) 월(1-12) 요일(0-6, 0 이 일요일) 연도(2000-9999) — 7자리, UTC
//   한 자리는 '*', 원소, 또는 쉼표로 이은 원소 목록. 원소는 숫자 · 범위(a-b) · 범위 뒤 간격(a-b/n). '*/n' 도 된다.
//
// Mobius 는 6자리(연도 없음)에 정확히 일치만 보았다 — ATS SEC_ACP_005·006 의 '* * * * 12 * *' 를 400 으로 거절했다
// (2026-12-18). 3.x 가 받은 6자리는 연도 제한 없음으로 계속 읽는다(배포 ACP 1개, actw 0개).
//
// 무엇이 이 시험을 깨뜨리나:
//   - 7자리를 거절함 · 연도를 안 봄 · 범위·목록·간격을 글자로 비교함 · 범위 밖 값(일 0 · 월 13)을 받음
//   - 6자리 옛 값을 거절함(이미 저장된 ACP 가 언제나 거부로 바뀐다)

const test = require('node:test');
const assert = require('node:assert');

const se = require('../mobius/schedule_entry');

// 2026-06-05 12:15:30 UTC, 금요일(5)
const NOW = [30, 15, 12, 5, 6, 5, 2026];

test('7자리 — 모두 맞아야 하고 * 는 제한 없음', function () {
    assert.strictEqual(se.matches('* * * * * * *', NOW), true);
    assert.strictEqual(se.matches('* * * * 6 * *', NOW), true, '6월');
    assert.strictEqual(se.matches('* * * * 12 * *', NOW), false, '12월');
    assert.strictEqual(se.matches('* * * * * * 2026', NOW), true, '연도');
    assert.strictEqual(se.matches('* * * * * * 2027', NOW), false, '다른 연도');
    assert.strictEqual(se.matches('30 15 12 5 6 5 2026', NOW), true);
    assert.strictEqual(se.matches('30 15 12 5 6 4 2026', NOW), false, '요일 하나만 다름');
});

test('범위 · 목록 · 간격 — 규격의 예 그대로', function () {
    // EXAMPLE 1: 2:00-2:05, 6:00-6:05, 10:00-10:05 매일
    assert.strictEqual(se.matches('* 0-5 2,6,10 * * * *', [0, 3, 6, 1, 1, 0, 2026]), true);
    assert.strictEqual(se.matches('* 0-5 2,6,10 * * * *', [0, 6, 6, 1, 1, 0, 2026]), false, '6분');
    assert.strictEqual(se.matches('* 0-5 2,6,10 * * * *', [0, 3, 7, 1, 1, 0, 2026]), false, '7시');
    // EXAMPLE 2: 8~20시
    assert.strictEqual(se.matches('* * 8-20 * * * *', NOW), true);
    assert.strictEqual(se.matches('* * 13-20 * * * *', NOW), false);
    // 0-23/2 는 짝수 시, */2 도 같다
    assert.strictEqual(se.matches('* * 0-23/2 * * * *', NOW), true, '12시');
    assert.strictEqual(se.matches('* * */5 * * * *', NOW), false, '12 는 5 의 배수가 아니다');
    assert.strictEqual(se.matches('* * 10-20/2 * * * *', NOW), true);
    assert.strictEqual(se.matches('* * 11-20/2 * * * *', NOW), false, '11,13,… 에 12 없음');
    // 일·월처럼 1 에서 시작하는 자리의 */n 은 1 부터 센다
    assert.strictEqual(se.matches('* * * */2 * * *', NOW), true, '1,3,5 일');
    assert.strictEqual(se.matches('* * * * 1,6,12 * *', NOW), true);
});

test('6자리(연도 없음)는 3.x 가 받던 옛 값 — 연도 제한 없음으로 읽는다', function () {
    assert.strictEqual(se.matches('* * 12 * * *', NOW), true);
    assert.strictEqual(se.matches('* * 13 * * *', NOW), false);
    assert.deepStrictEqual(se.parse('* * 12 * * *').length, 7);
});

test('형식이 틀리면 parse 는 null · matches 는 false', function () {
    ['', '* * * * *', '* * * * * * * *', '* * * 0 * * *', '* * * * 13 * *', '* * * * * 7 *', '* * * * * * 1999',
     '60 * * * * * *', 'a * * * * * *', '* * 5-2 * * * *', '* * */0 * * * *', '* * 1-2/x * * * *', '* * 1,,2 * * * *',
     '* * -1 * * * *', '* * 1.5 * * * *'].forEach(function (s) {
        assert.strictEqual(se.parse(s), null, JSON.stringify(s));
        assert.strictEqual(se.matches(s, NOW), false, JSON.stringify(s));
    });
});

test('자리 사이 공백이 여러 개여도 읽는다', function () {
    assert.strictEqual(se.matches('  *   *  12 *  * *  *', NOW), true);
});
