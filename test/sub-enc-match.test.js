'use strict';
// 알림 판정 — 사건이 구독의 enc 에 맞는가, 무엇을 담아 보내는가 (mobius/sub_enc.js, Release 3 맞추기 4단계, 2026-12-16)
//
//   TS-0004 7.5.1.2.2 Step 1.0 · TS-0001 표 9.6.8-3 · 9.6.8-4 · TS-0004 표 6.3.5.62-1
//
//   net    사건의 종류가 목록에 있어야 한다(목록 안은 OR). 없으면 1
//   조건   crb·cra(ct) · ms·us(lt) · sts·stb(st) · exb·exa(et) · sza·szb(cin 의 cs) — 판정 대상은 net 1·2 면 구독한
//          리소스, net 3·4 면 그 자식이다("other conditions apply within the scope of the selected notificationEventType").
//          서로 다른 조건은 fo(1 AND 기본 · 2 OR)로 묶는다
//   chty   net 3·4 에서 자식의 타입이 목록에 있어야 한다
//   atr    net 1 에서 갱신된 속성 중 하나가 목록에 있어야 한다
//   nct    1 전체 · 2 net 1 이면 갱신된 속성만, 그 밖의 사건은 전체(사용자 결정) · 3 리소스 URI · 없으면 1
const test = require('node:test');
const assert = require('node:assert');

const sub_enc = require('../mobius/sub_enc');

const CIN = { ri: '/M/p/c', ty: '4', ct: '20261216T100000', lt: '20261216T110000', et: '20291216T000000', st: '3', cs: '10' };
const m = (enc, ev) => sub_enc.matches(enc, Object.assign({ net: 3, res: CIN, updated: null }, ev));

test('net — 사건의 종류가 목록에 있어야 한다. 없으면 1 이다', function () {
    assert.strictEqual(m({ net: [3] }), true);
    assert.strictEqual(m({ net: ['1', '3'] }), true);
    assert.strictEqual(m({ net: [1] }), false);
    assert.strictEqual(m({}), false, 'net 이 없으면 1 — 자식 생성(3)에는 안 간다');
    assert.strictEqual(m({}, { net: 1 }), true);
    assert.strictEqual(m(null, { net: 1 }), true, 'enc 가 없으면 1');
    assert.strictEqual(m('{"net":[3]}'), true, '저장된 JSON 문자열');
    assert.strictEqual(m({ net: [] }), false, '빈 목록은 아무 사건에도 맞지 않는다');
    assert.strictEqual(m({ net: '3' }), false, '읽을 수 없는 net');
    assert.strictEqual(m('net=3'), false);
});

test('chty — net 3·4 에서 자식의 타입이 목록에 있어야 한다', function () {
    assert.strictEqual(m({ net: [3], chty: [4] }), true);
    assert.strictEqual(m({ net: [3], chty: ['23', '4'] }), true);
    assert.strictEqual(m({ net: [3], chty: [3] }), false);
    assert.strictEqual(m({ net: [4], chty: [3] }, { net: 4 }), false);
    assert.strictEqual(m({ net: [3], chty: [] }), true, '빈 목록은 없는 것과 같다');
    assert.strictEqual(m({ net: [1], chty: [3] }, { net: 1, updated: ['lbl'] }), true, 'net 1 에는 chty 를 대지 않는다');
});

test('atr — net 1 에서 갱신된 속성 중 하나가 목록에 있어야 한다', function () {
    assert.strictEqual(m({ net: [1], atr: ['lbl'] }, { net: 1, updated: ['lbl', 'lt', 'st'] }), true);
    assert.strictEqual(m({ net: [1], atr: ['et', 'lbl'] }, { net: 1, updated: ['lbl'] }), true);
    assert.strictEqual(m({ net: [1], atr: ['et'] }, { net: 1, updated: ['lbl', 'lt', 'st'] }), false);
    assert.strictEqual(m({ net: [3], atr: ['et'] }), true, 'net 3 에는 atr 를 대지 않는다');
    assert.strictEqual(m({ net: [1], atr: ['et'] }, { net: 1, updated: null }), true, '갱신된 속성을 모르면 막지 않는다');
});

test('시각 조건 — ct·lt·et 를 초까지 견준다', function () {
    assert.strictEqual(m({ net: [3], cra: '20261216T095959' }), true);
    assert.strictEqual(m({ net: [3], cra: '20261216T100000' }), false, '같은 시각은 뒤가 아니다');
    assert.strictEqual(m({ net: [3], crb: '20261216T100001' }), true);
    assert.strictEqual(m({ net: [3], crb: '20261216T100000,999' }), false, '소수 초는 보지 않는다');
    assert.strictEqual(m({ net: [3], ms: '20261216T105959' }), true);
    assert.strictEqual(m({ net: [3], ms: '20261216T110000' }), false);
    assert.strictEqual(m({ net: [3], us: '20261216T110001' }), true);
    assert.strictEqual(m({ net: [3], us: '20261216T110000' }), false);
    assert.strictEqual(m({ net: [3], exb: '20300101T000000' }), true);
    assert.strictEqual(m({ net: [3], exb: '20291216T000000' }), false);
    assert.strictEqual(m({ net: [3], exa: '20291215T000000' }), true);
    assert.strictEqual(m({ net: [3], exa: '20300101T000000' }), false);
});

test('stateTag · 크기 조건 — st 와 cin 의 cs', function () {
    assert.strictEqual(m({ net: [3], sts: 4 }), true);
    assert.strictEqual(m({ net: [3], sts: '3' }), false);
    assert.strictEqual(m({ net: [3], stb: 2 }), true);
    assert.strictEqual(m({ net: [3], stb: 3 }), false);
    assert.strictEqual(m({ net: [3], sza: 10 }), true, 'sizeAbove 는 같거나 크다');
    assert.strictEqual(m({ net: [3], sza: 11 }), false);
    assert.strictEqual(m({ net: [3], szb: 11 }), true);
    assert.strictEqual(m({ net: [3], szb: 10 }), false, 'sizeBelow 는 작다');
    const CNT = { ri: '/M/p/x', ty: '3', ct: '20261216T100000', lt: '20261216T100000', st: '0' };
    assert.strictEqual(m({ net: [3], sza: 0 }, { res: CNT }), false, 'cs 가 없는 리소스는 크기 조건에 맞지 않는다');
});

test('fo — 서로 다른 조건은 AND(기본·1), 2 면 OR', function () {
    const both = { net: [3], cra: '20261216T095959', sza: 11 };      // 앞은 참, 뒤는 거짓
    assert.strictEqual(m(both), false);
    assert.strictEqual(m(Object.assign({ fo: 1 }, both)), false);
    assert.strictEqual(m(Object.assign({ fo: '2' }, both)), true);
    assert.strictEqual(m({ net: [3], fo: 2, cra: '20300101T000000', sza: 11 }), false, '둘 다 거짓이면 OR 도 거짓');
    assert.strictEqual(m({ net: [3], fo: 2 }), true, '조건이 없으면 OR 이어도 맞는다');
    assert.strictEqual(m({ net: [1], fo: 2, cra: '20261216T095959' }), false, 'fo 는 net 을 묶지 않는다');
    assert.strictEqual(m({ net: [3], fo: 2, chty: [3], cra: '20261216T095959' }), false, 'fo 는 chty 를 묶지 않는다');
});

test('읽을 수 없는 조건(입구 검사 전에 저장된 행)은 없는 것으로 본다 — 알림을 끊지 않는다', function () {
    assert.strictEqual(m({ net: [3], cra: '2026-12-16' }), true);
    assert.strictEqual(m({ net: [3], sza: 'big' }), true);
    assert.strictEqual(m({ net: [3], chty: 'cin' }), true);
    assert.strictEqual(m({ net: [3], fo: 'or', cra: '20300101T000000' }), false, '읽을 수 없는 fo 는 AND');
});

test('조건을 볼 리소스 값이 없거나 형식이 아니면 그 조건은 거짓이다', function () {
    assert.strictEqual(m({ net: [3], cra: '20261216T000000' }, { res: { ty: '4' } }), false);
    assert.strictEqual(m({ net: [3], sts: 4 }, { res: { ty: '4', st: 'x' } }), false);
    assert.strictEqual(m({ net: [3], cra: '20261216T000000' }, { res: null }), false);
});

test('content_of — nct 로 무엇을 담을지 정한다', function () {
    assert.strictEqual(sub_enc.content_of('1', 1), 'all');
    assert.strictEqual(sub_enc.content_of(1, 3), 'all');
    assert.strictEqual(sub_enc.content_of('2', 1), 'modified', 'nct 2 의 갱신은 갱신된 속성만');
    assert.strictEqual(sub_enc.content_of('2', 3), 'all', 'nct 2 의 자식 생성은 자식 전체(사용자 결정)');
    assert.strictEqual(sub_enc.content_of('2', 4), 'all');
    assert.strictEqual(sub_enc.content_of('2', 2), 'all');
    assert.strictEqual(sub_enc.content_of('3', 3), 'uri');
    assert.strictEqual(sub_enc.content_of(null, 1), 'all', '없으면 1 이다(TS-0001 9.6.8)');
    assert.strictEqual(sub_enc.content_of('', 3), 'all');
    assert.strictEqual(sub_enc.content_of('4', 1), null, 'Trigger Payload 는 net 6 의 것이다 — 이 CSE 는 net 6 을 일으키지 않는다');
    assert.strictEqual(sub_enc.content_of('abc', 1), null);
    assert.strictEqual(sub_enc.content_of('0', 1), null);
});

test('updated_attrs — 갱신 요청에 있던 속성과 갱신 전과 값이 달라진 속성', function () {
    const before = { ri: '/M/c', lbl: ['a'], et: '20290101T000000', lt: '20261216T100000', st: '1', mni: '10' };
    const final = { ri: '/M/c', lbl: ['a'], et: '20300101T000000', lt: '20261216T110000', st: '2', mni: '10', acpi: ['/M/acp'] };
    const requested = { lbl: ['a'], et: '20300101T000000' };
    assert.deepStrictEqual(sub_enc.updated_attrs(final, requested, before).sort(), ['acpi', 'et', 'lbl', 'lt', 'st']);
    assert.deepStrictEqual(sub_enc.updated_attrs(final, null, before).sort(), ['acpi', 'et', 'lt', 'st']);
});

// 갱신은 언제나 lt 를 고친다 — 초 단위라 같은 초의 갱신은 값이 같아도 lt 를 담는다(ATS SUB_UPD_002, nct=2 알림의 lbl · lt).
// rcn=9 의 modified_attrs.keys 와 같은 규칙이다.
test('updated_attrs — lt 는 값이 같아도(같은 초) 고른다', function () {
    const before = { ri: '/M/ae', lbl: ['a'], lt: '20261218T071748' };
    const final = { ri: '/M/ae', lbl: ['VALUE_1'], lt: '20261218T071748' };
    assert.deepStrictEqual(sub_enc.updated_attrs(final, { lbl: ['VALUE_1'] }, before).sort(), ['lbl', 'lt']);
});
