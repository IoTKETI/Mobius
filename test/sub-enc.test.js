'use strict';
// 구독 enc(eventNotificationCriteria)·nct 의 입구 검사 — mobius/sub_enc.js (Release 3 맞추기 4단계, 2026-12-16).
//
//   TS-0004 6.3.5.x(m2m:eventNotificationCriteria) · 7.4.8.2.1 Recv-6.5(생성) · 7.4.8.2.3 Recv-6.4·6.5(갱신)
//   TS-0001 V3.22 표 9.6.8-4 (net 마다 받는 nct 와 기본값) · 표 9.6.8-3 (net 7 은 다른 net 과 묶지 않는다)
//
// 사용자 결정(2026-12-16): om(operationMonitor)은 받지 않는다(501). md(missingData)는 timeSeries 용이라 이 CSE 에
// timeSeries 가 없어 같은 501 이다.
const test = require('node:test');
const assert = require('node:assert');

const sub_enc = require('../mobius/sub_enc');
const reason = require('../mobius/reason');

const ok = (enc, opts) => sub_enc.check_enc(enc, opts);

test('사유는 카탈로그에 있다', function () {
    ['400-82', '400-83', '400-84', '400-85', '400-86', '400-88', '501-8'].forEach(function (k) {
        assert.ok(reason.get(k), k + ' 가 reason.js 에 없다');
    });
    assert.strictEqual(reason.REASON['501-8'].code.http, 501);
});

test('정상 — net 만, net 없이, 조건 섞어서', function () {
    [
        { net: [1, 2, 3, 4] }, { net: ['3'] }, {}, { net: [] },
        { net: [3], chty: [4] }, { chty: ['4', '23'] },
        { cra: '20261216T000000', crb: '20261217T000000,123', ms: '20261216T000000', us: '20261216T000000',
          exa: '20261216T000000', exb: '20291216T000000' },
        { sts: 1, stb: 0, sza: '0', szb: '1' }, { atr: ['lbl', 'et'] }, { fo: 1 }, { fo: '2' },
        { net: [5, 8] }, { net: [6] }, { net: ['7'] }, { net: [6, '6'] },
        // null 인 조건은 없는 것과 같다
        { net: null, chty: null, om: null, md: null, fo: null, cra: null },
        // 모르는 키는 보지 않는다(이 CSE 가 모르는 Release 4 이후의 조건)
        { net: [3], zzz: 'x' }
    ].forEach(function (enc) {
        assert.strictEqual(ok(enc), null, JSON.stringify(enc) + ' 를 거절했다: ' + ok(enc));
    });
});

test('enc 가 객체가 아니면 400-82', function () {
    ['abc', 3, true, [], [1]].forEach(function (enc) {
        assert.strictEqual(ok(enc), '400-82', JSON.stringify(enc));
    });
});

test('om · md 는 501-8 — 받지 않는다(사용자 결정)', function () {
    assert.strictEqual(ok({ om: { ops: 1 } }), '501-8');
    assert.strictEqual(ok({ net: [1], om: { ops: 1 } }), '501-8', 'net 과 om 을 함께 주면 원문은 400 이지만 om 자체를 받지 않는다');
    assert.strictEqual(ok({ md: { num: 1, dur: 'PT1S' } }), '501-8');
});

test('net — 배열이 아니면 400-10, null 원소는 400-71, 1~8 이 아니면 400-83', function () {
    assert.strictEqual(ok({ net: 3 }), '400-10');
    assert.strictEqual(ok({ net: '3' }), '400-10');
    assert.strictEqual(ok({ net: [null] }), '400-71');
    [[0], [9], ['x'], [1.5], [-1], [{}], ['']].forEach(function (net) {
        assert.strictEqual(ok({ net: net }), '400-83', JSON.stringify(net));
    });
});

test('갱신에서 net 7(Blocking_Update)은 400-84 — 생성에서는 받는다', function () {
    assert.strictEqual(ok({ net: [1, 7] }, { update: true }), '400-84');
    assert.strictEqual(ok({ net: ['7'] }, { update: true }), '400-84');
    assert.strictEqual(ok({ net: [7] }), null);
    assert.strictEqual(ok({ net: [1, 3] }, { update: true }), null);
});

// ATS Release 3 의 SUB_CRE_009 · 010. net 6 은 nct 4 만, 다른 net 은 nct 4 를 뺀 값만 받아 둘 다에 맞는 nct 가 없다
test('net 6(AE 트리거) · 7(Blocking_Update)은 다른 net 과 묶지 않는다 — 400-88', function () {
    [1, 2, 3, 4, 5, 7, 8].forEach(function (n) {
        assert.strictEqual(ok({ net: [6, n] }), '400-88', '6 과 ' + n);
        assert.strictEqual(ok({ net: [String(n), '6'] }), '400-88', n + ' 와 6 (문자열 · 거꾸로)');
    });
    [1, 2, 3, 4, 5, 6, 8].forEach(function (n) {
        assert.strictEqual(ok({ net: [7, n] }), '400-88', '7 과 ' + n);
    });
    assert.strictEqual(ok({ net: [6, 1] }, { update: true }), '400-88', '갱신도 같다');
    assert.strictEqual(ok({ net: [6, 9] }), '400-83', '모르는 값이 먼저다');
});

test('시각 조건은 m2m:timestamp 여야 한다 — 아니면 400-83', function () {
    ['crb', 'cra', 'ms', 'us', 'exb', 'exa'].forEach(function (k) {
        ['2026-12-16', '20261316T000000', 20261216, '', {}, '20261216T000000Z'].forEach(function (v) {
            const enc = {}; enc[k] = v;
            assert.strictEqual(ok(enc), '400-83', k + '=' + JSON.stringify(v));
        });
    });
});

test('sts·szb 는 1 이상, stb·sza 는 0 이상의 정수 — 아니면 400-83', function () {
    assert.strictEqual(ok({ sts: 0 }), '400-83');
    assert.strictEqual(ok({ szb: '0' }), '400-83');
    assert.strictEqual(ok({ stb: -1 }), '400-83');
    assert.strictEqual(ok({ sza: 1.5 }), '400-83');
    assert.strictEqual(ok({ sza: 'abc' }), '400-83');
    assert.strictEqual(ok({ stb: '' }), '400-83');
    assert.strictEqual(ok({ sts: 1, szb: '2', stb: 0, sza: '0' }), null);
});

test('atr 는 문자열 목록, chty 는 1 이상의 정수 목록, fo 는 1·2 — 아니면 400-83', function () {
    assert.strictEqual(ok({ atr: 'lbl' }), '400-83');
    assert.strictEqual(ok({ atr: [1] }), '400-83');
    assert.strictEqual(ok({ atr: [''] }), '400-83');
    assert.strictEqual(ok({ atr: [null] }), '400-71');
    assert.strictEqual(ok({ chty: 4 }), '400-83');
    assert.strictEqual(ok({ chty: ['x'] }), '400-83');
    assert.strictEqual(ok({ chty: [0] }), '400-83');
    assert.strictEqual(ok({ chty: [null] }), '400-71');
    assert.strictEqual(ok({ fo: 3 }), '400-83');
    assert.strictEqual(ok({ fo: 0 }), '400-83');
    assert.strictEqual(ok({ fo: 'and' }), '400-83');
});

test('chty — 구독한 리소스의 자식이 될 수 없는 타입이면 400-85 (Recv-6.5)', function () {
    assert.strictEqual(sub_enc.check_chty({ chty: [4] }, 3), null, '컨테이너 아래 cin');
    assert.strictEqual(sub_enc.check_chty({ chty: ['4', '23', 3] }, '3'), null);
    assert.strictEqual(sub_enc.check_chty({ chty: [4] }, 2), '400-85', 'AE 아래 cin 은 없다');
    assert.strictEqual(sub_enc.check_chty({ chty: [3, 4] }, 2), '400-85', '하나라도 안 되면 거절');
    assert.strictEqual(sub_enc.check_chty({ chty: [2] }, 5), null, 'CSEBase 아래 AE');
    assert.strictEqual(sub_enc.check_chty({ net: [3] }, 2), null, 'chty 가 없으면 보지 않는다');
    assert.strictEqual(sub_enc.check_chty({ chty: null }, 2), null);
    assert.strictEqual(sub_enc.check_chty({ chty: [] }, 2), null);
    assert.strictEqual(sub_enc.check_chty(null, 2), null);
    assert.strictEqual(sub_enc.check_chty('{"chty":[4]}', 3), null, '저장된 JSON 문자열도 읽는다');
    assert.strictEqual(sub_enc.check_chty('{"chty":[4]}', 2), '400-85');
});

test('nct — 1~4, net 마다 받는 값만 — 아니면 400-86 (TS-0001 V3.22 표 9.6.8-4)', function () {
    assert.strictEqual(sub_enc.check_nct('1', { net: [1] }), null);
    assert.strictEqual(sub_enc.check_nct(2, { net: [3] }), null, 'nct 2 와 net 3 은 받는다 — 공개 nCube 가 이렇게 만든다');
    assert.strictEqual(sub_enc.check_nct('3', {}), null);
    assert.strictEqual(sub_enc.check_nct('4', { net: [6] }), null);
    assert.strictEqual(sub_enc.check_nct('4', { net: ['1', '6'] }), '400-86', '4 는 net 6 하나와만');
    assert.strictEqual(sub_enc.check_nct('4', { net: [1] }), '400-86');
    assert.strictEqual(sub_enc.check_nct('4', {}), '400-86', 'net 이 없으면 1 이다');
    assert.strictEqual(sub_enc.check_nct('0', {}), '400-86');
    assert.strictEqual(sub_enc.check_nct('5', {}), '400-86');
    assert.strictEqual(sub_enc.check_nct(null, {}), null, '없으면 기본값이 채운다');
    assert.strictEqual(sub_enc.check_nct('', {}), null);
    assert.strictEqual(sub_enc.check_nct('4', '{"net":[6]}'), null, '저장된 JSON 문자열도 읽는다');
    // 6 은 4 만, 7 은 2 만 (ATS Release 3 의 SUB_CRE_011 · 012 · 014_NET_6)
    [1, 2, 3].forEach(function (n) {
        assert.strictEqual(sub_enc.check_nct(n, { net: [6] }), '400-86', 'net 6 과 nct ' + n);
    });
    [1, 3, 4].forEach(function (n) {
        assert.strictEqual(sub_enc.check_nct(String(n), { net: ['7'] }), '400-86', 'net 7 과 nct ' + n);
    });
    assert.strictEqual(sub_enc.check_nct('2', { net: [7] }), null);
    // 표는 nct 2 를 net 1 · 7 에만 두지만 2~5 와 묶은 것도 받는다(사용자 결정 2026-12-16 — 공개 nCube)
    [1, 2, 3, 4, 5].forEach(function (n) {
        assert.strictEqual(sub_enc.check_nct(2, { net: [n] }), null, 'nct 2 와 net ' + n);
    });
});

test('default_nct — nct 를 안 주면 net 6 은 4, net 7 은 2, 그 밖은 1 (표 9.6.8-4 의 default)', function () {
    assert.strictEqual(sub_enc.default_nct({ net: [6] }), '4');
    assert.strictEqual(sub_enc.default_nct({ net: ['7'] }), '2');
    assert.strictEqual(sub_enc.default_nct('{"net":[6]}'), '4', '저장된 JSON 문자열도 읽는다');
    [{ net: [1] }, { net: [3, 4] }, { net: [] }, {}, null, '깨진 값'].forEach(function (enc) {
        assert.strictEqual(sub_enc.default_nct(enc), '1', JSON.stringify(enc));
    });
    // 기본값은 언제나 check_nct 를 지난다 — 아니면 CSE 가 채운 구독을 다음 갱신이 거절한다
    [1, 2, 3, 4, 5, 6, 7, 8].forEach(function (n) {
        assert.strictEqual(sub_enc.check_nct(sub_enc.default_nct({ net: [n] }), { net: [n] }), null, 'net ' + n);
    });
});

test('net_of — net 이 없으면 1(Update_of_Resource) 이다 (TS-0004 7.5.1.2.2 1.0)', function () {
    assert.deepStrictEqual(sub_enc.net_of({}), [1]);
    assert.deepStrictEqual(sub_enc.net_of({ net: null }), [1]);
    assert.deepStrictEqual(sub_enc.net_of(null), [1]);
    assert.deepStrictEqual(sub_enc.net_of({ net: ['3', 4] }), [3, 4]);
    assert.deepStrictEqual(sub_enc.net_of({ net: [] }), []);
    assert.deepStrictEqual(sub_enc.net_of('{"net":[2]}'), [2]);
    assert.strictEqual(sub_enc.net_of({ net: '3' }), null, '배열이 아니면 읽을 수 없다');
    assert.strictEqual(sub_enc.net_of('net=3'), null);
});
