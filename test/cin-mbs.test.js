'use strict';
// cin 한 건의 크기(cs)가 컨테이너 mbs 를 넘으면 406-3 — con 의 타입과 상관없이.
//
// TS-0004 7.4.7.2.1(R3): 새 cin 의 content size 가 부모 mbs 보다 크면 NOT_ACCEPTABLE.
// 비교가 문자열 갈래 안에만 있어서 숫자·불리언·객체 con 은 mbs 를 넘어도 만들어졌다
// (2026-12-10). 020 뒤에는 숫자·불리언이 그 타입 그대로 오고, 020 전에도 객체 con 과
// JSON 모양 문자열(normalize 가 객체로 푼다)은 그 갈래를 비켜 갔다.
//
// cs 는 그대로다 — 문자열은 그 바이트 수, 그 밖은 JSON 바이트 수(12345 → 5, false → 5).

const test = require('node:test');
const assert = require('node:assert');

global.NOPRINT = 'true';
const cin = require('../mobius/cin');

function build(con, mbs) {
    return new Promise((resolve) => {
        const request = { rootnm: 'cin', fr: 'C' };
        if (mbs !== undefined) {
            request.parent_mbs = mbs;     // 바인딩(lookup_create)이 부모 컨테이너의 mbs 를 싣는 자리
        }
        const resource_Obj = { cin: {} };
        cin.build_cin(request, resource_Obj, { cin: { con } }, (code) => resolve({
            code,
            cs: request.resourceObj && request.resourceObj.cin.cs,
        }));
    });
}

const CASES = [
    // [이름, con, cs]
    ['문자열', '12345', 5],
    ['숫자', 12345, 5],
    ['불리언', false, 5],
    ['객체', { a: 'xxxx' }, 12],
    ['JSON 모양 문자열', '{"a":"xxxx"}', 12],
    ['배열', [1, 2, 3], 7],
];

for (const [name, con, cs] of CASES) {
    test(`${name} con — cs ${cs} 가 mbs ${cs - 1} 를 넘으면 406-3`, async () => {
        const r = await build(con, String(cs - 1));
        assert.strictEqual(r.code, '406-3');
    });

    test(`${name} con — cs ${cs} 와 mbs 가 같으면 만든다`, async () => {
        const r = await build(con, String(cs));
        assert.strictEqual(r.code, '200');
        assert.strictEqual(r.cs, String(cs));
    });
}

test('mbs 가 숫자로 와도 같다 — 저장소가 정수 컬럼을 숫자로 돌려준다', async () => {
    assert.strictEqual((await build(12345, 4)).code, '406-3');
    assert.strictEqual((await build(12345, 5)).code, '200');
});

test('mbs 가 없으면 보지 않는다 — 부모가 컨테이너가 아닌 경로', async () => {
    assert.strictEqual((await build({ a: 'xxxx' })).code, '200');
});

test('멀티바이트 문자열은 바이트로 센다', async () => {
    assert.strictEqual((await build('가나', '5')).code, '406-3');
    assert.strictEqual((await build('가나', '6')).code, '200');
});
