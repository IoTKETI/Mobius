'use strict';
// grp mid 의 응답 모양 — 이 CSE 의 주소는 CSE 상대로 접고, 다른 CSE 의 SP 상대 주소는 그대로 둔다.
//
// responder 의 정규화가 mid 원소마다 앞 '/' 를 떼었다. 이 CSE 의 내부 ri('/Mobius/ae/cnt')를 CSE 상대
// 'Mobius/ae/cnt' 로 접으려던 것인데, 원격 CSE 의 SP 상대 주소('/csr1/grp/fopt')도 떼어 'csr1/grp/fopt' 가
// 되었다 — 이 CSE 아래의 경로로 읽히는 다른 주소다(ATS GMG_UPD_009, 2026-12-18).
//
// 이 시험이 잡는 것:
//   - 다른 CSE 의 SP 상대 주소에서 앞 '/' 를 뗌
//   - 이 CSE 의 절대 · SP 상대 · 내부 ri 를 CSE 상대로 접지 않음
//   - CSE 상대 · 비구조 주소를 바꿈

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

function mid_out(mid) {
    const o = { 'm2m:grp': { rn: 'g', ty: 9, mnm: 3, cnm: mid.length, mid: mid.slice() } };
    responder.typeCheckforJson(o);
    return o['m2m:grp'].mid;
}

test('이 CSE 의 주소는 CSE 상대로 접는다', function () {
    assert.deepStrictEqual(mid_out([
        '//sp.test/Mobius2/Mobius/ae/c1',   // 절대
        '/Mobius2/Mobius/ae/c2',            // SP 상대
        '/Mobius/ae/c3',                    // 내부 ri
        'Mobius/ae/c4',                     // CSE 상대
        '3-20261218',                       // 비구조
        '/Mobius2/3-20261218'               // SP 상대 비구조
    ]), ['Mobius/ae/c1', 'Mobius/ae/c2', 'Mobius/ae/c3', 'Mobius/ae/c4', '3-20261218', '3-20261218']);
});

// mid 는 acpi 와 달리 받은 글자 그대로 저장된다(grp.build_grp). 그래서 CSE-ID 가 '/' + CSEBase 이름일 때도
// '/Mobius/…' 를 SP 상대로 읽는다 — acpi · macp 만 내부 ri 로 먼저 읽는다(test/acpi-output).
test('CSE-ID 가 / + CSEBase 이름이면 mid 의 /<CSE-ID>/… 는 SP 상대로 읽는다', function () {
    const old = global.usecseid;
    global.usecseid = '/Mobius';
    try {
        assert.deepStrictEqual(mid_out(['/Mobius/Mobius/ae/c1', '/Mobius/3-20261218']),
            ['Mobius/ae/c1', '3-20261218']);
    } finally { global.usecseid = old; }
});

test('다른 CSE 의 SP 상대 주소는 앞 / 를 그대로 둔다 — ATS GMG_UPD_009', function () {
    assert.deepStrictEqual(mid_out(['Mobius/ae/c', '/atscse1/atsgrp1/fopt', '/csr2/4-xyz']),
        ['Mobius/ae/c', '/atscse1/atsgrp1/fopt', '/csr2/4-xyz']);
});
