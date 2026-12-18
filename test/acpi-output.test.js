'use strict';
// acpi · macp 의 응답 모양 — 저장된 내부 ri('/Mobius/acp1')를 CSE 상대 구조 주소('Mobius/acp1')로 접는다.
//
// validate_acpi 가 받은 모양(구조 · 비구조 × CSE 상대 · SP 상대 · 절대)을 모두 내부 ri 로 바꿔 저장하고
// (ACP 판정 질의가 그 모양으로 찾는다), 응답이 그것을 그대로 냈다. '/Mobius/acp1' 은 oneM2M 주소로 읽으면
// SP 상대라 "CSE-ID 가 /Mobius 인 CSE 의 acp1" 이다 — 이 CSE 의 ID(/Mobius2)가 아니다
// (ATS DMR_UPD_014_CNT_ACPI · SEC_ACP_UPD_001, 2026-12-18). 접는 규칙은 grp mid 와 같다(test/grp-mid-output).
//
// 받은 모양을 기억해 그대로 돌려주지는 않는다 — 비구조(ri)로 보낸 acpi 도 구조 주소로 나간다
// (ATS DMR_UPD_015 5건, tools/ats/decisions.js).
//
// 이 시험이 잡는 것:
//   - acpi · macp 를 접지 않음(내부 ri 가 그대로 나감)
//   - 다른 CSE 의 SP 상대 주소에서 앞 '/' 를 뗌
//   - 알림 본문(m2m:sgn 의 rep)에서 접지 않음

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const M = (n) => path.join(__dirname, '..', 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'mysql';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const responder = require(M('responder.js'));
require(M('resource.js'));   // global.getType 을 세운다

function out(root, res) {
    const o = {}; o[root] = JSON.parse(JSON.stringify(res));
    responder.typeCheckforJson(o);
    return o[root];
}

test('저장된 내부 ri 를 CSE 상대 구조 주소로 낸다 — ae · cnt · sub · grp 의 acpi', function () {
    assert.deepStrictEqual(out('m2m:ae', { rn: 'a', ty: 2, acpi: ['/Mobius/acp1'] }).acpi, ['Mobius/acp1']);
    assert.deepStrictEqual(out('m2m:cnt', { rn: 'c', ty: 3, acpi: ['/Mobius/ae/acp1', '/Mobius/acp2'] }).acpi,
        ['Mobius/ae/acp1', 'Mobius/acp2']);
    assert.deepStrictEqual(out('m2m:sub', { rn: 's', ty: 23, acpi: ['/Mobius/acp1'] }).acpi, ['Mobius/acp1']);
    assert.deepStrictEqual(out('m2m:grp', { rn: 'g', ty: 9, mnm: 3, cnm: 0, mid: [], acpi: ['/Mobius/acp1'] }).acpi,
        ['Mobius/acp1']);
});

test('그룹의 macp 도 같이 접는다', function () {
    assert.deepStrictEqual(out('m2m:grp', { rn: 'g', ty: 9, mnm: 3, cnm: 0, mid: [], macp: ['/Mobius/acp9'] }).macp,
        ['Mobius/acp9']);
});

test('이 CSE 의 절대 · SP 상대 주소도 접고, CSE 상대 · 비구조 주소는 그대로 둔다 — 옛 행', function () {
    assert.deepStrictEqual(out('m2m:cnt', { rn: 'c', ty: 3, acpi: [
        '//sp.test/Mobius2/Mobius/acp1',   // 절대
        '/Mobius2/Mobius/acp2',            // SP 상대
        'Mobius/acp3',                     // CSE 상대
        '1-20261218',                      // 비구조
        '/Mobius2/1-20261218'              // SP 상대 비구조
    ] }).acpi, ['Mobius/acp1', 'Mobius/acp2', 'Mobius/acp3', '1-20261218', '1-20261218']);
});

test('다른 CSE 의 SP 상대 주소는 앞 / 를 그대로 둔다', function () {
    assert.deepStrictEqual(out('m2m:cnt', { rn: 'c', ty: 3, acpi: ['/csr2/acp1'] }).acpi, ['/csr2/acp1']);
});

// CSE-ID 가 '/' + CSEBase 이름이면(cseId '/Mobius' · cseBase 'Mobius') 내부 ri '/Mobius/acp1' 과 SP 상대 비구조
// '/Mobius/acp1' 이 같은 글자다. acpi · macp 는 언제나 내부 ri 로 저장되므로(validate_acpi) 내부 ri 로 읽어야 한다 —
// SP 상대로 먼저 읽으면 'acp1'(비구조 id)이 나가 없는 리소스를 가리킨다.
function with_cse_id(id, fn) {
    const old = global.usecseid;
    global.usecseid = id;
    try { fn(); } finally { global.usecseid = old; }
}

test('CSE-ID 가 / + CSEBase 이름이어도 acpi · macp 를 내부 ri 로 읽는다', function () {
    with_cse_id('/Mobius', function () {
        assert.deepStrictEqual(out('m2m:cnt', { rn: 'c', ty: 3, acpi: ['/Mobius/acp1', '/Mobius/ae/acp2'] }).acpi,
            ['Mobius/acp1', 'Mobius/ae/acp2']);
        assert.deepStrictEqual(out('m2m:grp', { rn: 'g', ty: 9, mnm: 3, cnm: 0, mid: [], macp: ['/Mobius/acp9'] }).macp,
            ['Mobius/acp9']);
        // 절대 주소는 내부 ri 와 겹치지 않는다
        assert.deepStrictEqual(out('m2m:cnt', { rn: 'c', ty: 3, acpi: ['//sp.test/Mobius/Mobius/acp3'] }).acpi,
            ['Mobius/acp3']);
    });
});

test('알림 본문의 리소스도 같은 모양이다', function () {
    const rep = { 'm2m:cnt': { rn: 'c', ty: 3, acpi: ['/Mobius/acp1'] } };
    responder.typeCheckforJson(rep);
    assert.deepStrictEqual(rep['m2m:cnt'].acpi, ['Mobius/acp1']);
});
