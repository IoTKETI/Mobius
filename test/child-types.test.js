'use strict';
// 부모·자식 타입 표 — app.js 의 lookup_create 가 if-else 사슬로 들고 있던 것을 mobius/child_types.js 로 옮겼다
// (Release 3 맞추기 4단계, 2026-12-16). 구독 enc 의 chty(childResourceType)가 "구독한 리소스의 자식이 될 수
// 있는 타입인가" 를 같은 표로 물어야 해서다(TS-0004 7.4.8.2.1 Recv-6.5).
//
// 옛 사슬을 글자 그대로 아래에 두고, ty × 부모 ty 를 숫자·문자열로 전수 대조한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app_source = require('./lib/app_source');

const child_types = require('../mobius/child_types');

// app.js lookup_create 의 옛 사슬(2026-12-16 까지) — 참이면 생성 허용, 거짓이면 403-2.
function old_chain(request, parentObj) {
    if ((request.ty == 1) && (parentObj.ty == 5 || parentObj.ty == 16 || parentObj.ty == 2)) { return true; }
    else if ((request.ty == 9) && (parentObj.ty == 5 || parentObj.ty == 16 || parentObj.ty == 2)) { return true; }
    else if ((request.ty == 16) && (parentObj.ty == 5)) { return true; }
    else if ((request.ty == 10) && (parentObj.ty == 5)) { return true; }
    else if ((request.ty == 2) && (parentObj.ty == 5)) { return true; }
    else if ((request.ty == 3) && (parentObj.ty == 5 || parentObj.ty == 2 || parentObj.ty == 3)) { return true; }
    else if ((request.ty == 23) && (parentObj.ty == 5 || parentObj.ty == 16 || parentObj.ty == 2 || parentObj.ty == 3 || parentObj.ty == 24 || parentObj.ty == 9 || parentObj.ty == 1 || parentObj.ty == 46 || parentObj.ty == 28)) { return true; }
    else if ((request.ty == 4) && (parentObj.ty == 3)) { return true; }
    else if ((request.ty == 24) && (parentObj.ty == 2 || parentObj.ty == 3 || parentObj.ty == 4)) { return true; }
    else if ((request.ty == 46) && (parentObj.ty == 2 || parentObj.ty == 16)) { return true; }
    else if ((request.ty == 14) && (parentObj.ty == 5)) { return true; }
    else if ((request.ty == 13) && (parentObj.ty == 14)) { return true; }
    else if ((request.ty == 28) && (parentObj.ty == 5 || parentObj.ty == 2 || parentObj.ty == 3 || parentObj.ty == 28)) { return true; }
    else if ((request.ty == 98 || request.ty == 97 || request.ty == 96 || request.ty == 95 || request.ty == 94 || request.ty == 93 || request.ty == 92 || request.ty == 91) && (parentObj.ty == 28)) { return true; }
    return false;
}

test('옛 사슬과 같다 — ty 0~100 × 부모 ty 0~100, 숫자와 문자열', function () {
    const diff = [];
    for (let c = 0; c <= 100; c++) {
        for (let p = 0; p <= 100; p++) {
            [[c, p], [String(c), String(p)], [String(c), p], [c, String(p)]].forEach(function (pair) {
                const want = old_chain({ ty: pair[0] }, { ty: pair[1] });
                const got = child_types.allowed(pair[0], pair[1]);
                if (want !== got) { diff.push(JSON.stringify(pair) + ' 옛=' + want + ' 새=' + got); }
            });
        }
    }
    assert.deepStrictEqual(diff.slice(0, 10), []);
});

test('값이 아닌 것은 허용하지 않는다', function () {
    [undefined, null, '', 'abc', {}, [], NaN].forEach(function (v) {
        assert.strictEqual(child_types.allowed(v, 5), false, JSON.stringify(v) + ' 를 자식 타입으로 받았다');
        assert.strictEqual(child_types.allowed(4, v), false, JSON.stringify(v) + ' 를 부모 타입으로 받았다');
    });
});

test('lookup_create 가 이 표로 묻는다 — 사슬이 돌아오지 않는다', function () {
    const body = app_source.fn('lookup_create');
    assert.ok(/child_types\.allowed\(request\.ty, parentObj\.ty\)/.test(body), 'lookup_create 가 child_types 로 묻지 않는다');
    assert.ok(!/request\.ty == 23\) && \(parentObj\.ty/.test(body), '옛 사슬이 남아 있다');
    assert.ok(/'403-2'/.test(body), '허용하지 않는 조합의 403-2 가 사라졌다');
});

test('children 은 표를 뒤집은 것이다 — allowed 와 전수로 같고, 값이 아니면 빈 목록이다', function () {
    for (let p = 0; p <= 100; p++) {
        const want = [];
        for (let c = 0; c <= 100; c++) { if (child_types.allowed(c, p)) { want.push(c); } }
        assert.deepStrictEqual(child_types.children(p).sort((a, b) => a - b), want, '부모 ' + p);
    }
    // 휴지통(mobius/sql/trash.js 의 select_subtree)이 cin 아래의 타입을 이것으로 찾는다 — 늘어나면 거기도 같이 찾는다
    assert.deepStrictEqual(child_types.children('4'), [24]);
    [undefined, null, '', 'abc', {}].forEach((v) => assert.deepStrictEqual(child_types.children(v), []));
    child_types.children(4).push(99);
    assert.deepStrictEqual(child_types.children(4), [24], '돌려준 목록을 고쳐도 표는 그대로다');
});
