'use strict';
// 옛 판이 저장한 ae csz 를 목록으로 읽는다 — 마이그레이션 없이, 로그 없이.
//
// 6a294c2(릴리즈 3.1.3)까지 insert_ae 가 csz 배열을 그대로 바인딩했다(953fe5a 가 고침).
// MySQL 에는 첫 원소만 평문으로('application/json'), SQLite 에는 '[object Object]' 가 남았다.
// 953fe5a 부터 makeObject 가 csz 를 JSON 으로 푸는데, 그 옛 행은 풀리지 않아
//   - 읽을 때마다 파싱 실패 메시지가 로그에 한 줄씩 찍히고
//   - 응답 csz 가 목록이 아니라 문자열로 나가며
//   - 그 AE 를 PUT 하면 update_ae 가 '"application/json"'(JSON 문자열)로 다시 썼다.
// 운영(ae 572행)은 csz 가 전부 비어 해당 행이 없다 — 다른 설치처의 DB 는 손으로 못 고치므로
// 읽는 쪽이 받는다. 다음 PUT 이 정상 모양(JSON 목록)으로 다시 쓴다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

require(M('resource.js'));   // global.makeObject

// makeObject 를 부르는 동안 찍힌 로그를 모은다.
function read(row) {
    const logged = [];
    const keep = { log: console.log, error: console.error };
    console.log = (...a) => logged.push(a.join(' '));
    console.error = (...a) => logged.push(a.join(' '));
    try {
        makeObject(row);
    }
    finally {
        console.log = keep.log;
        console.error = keep.error;
    }
    return logged;
}

const CASES = [
    // [저장값, 읽는 값, 무엇]
    ['["application/json"]', ['application/json'], 'JSON 목록 — 953fe5a 뒤 저장'],
    ['["application/json","text/plain"]', ['application/json', 'text/plain'], '원소 둘'],
    ['', [], '빈 값 — 보내지 않았다'],
    [null, [], 'NULL'],
    ['[]', [], '빈 목록'],
    ['application/json', ['application/json'], '평문 — 옛 판 MySQL 이 첫 원소만 저장'],
    ['"application/json"', ['application/json'], 'JSON 문자열 — 평문 행을 PUT 한 뒤'],
    ['[object Object]', [], '옛 판 SQLite — 원래 값이 없어 되살릴 수 없다'],
    ['"[object Object]"', [], '그 행을 PUT 한 뒤(953fe5a~이 커밋 사이)'],
];

for (const [stored, want, what] of CASES) {
    test(`csz ${JSON.stringify(stored)} → ${JSON.stringify(want)} (${what}) — 로그 없음`, () => {
        const row = { ri: '/Mobius/ae1', csz: stored };
        const logged = read(row);
        assert.deepStrictEqual(row.csz, want);
        assert.deepStrictEqual(logged, []);
    });
}

test('이미 목록이면 그대로 — 갱신 경로가 본문 값을 합친 뒤에도 부른다', () => {
    const row = { csz: ['application/json'] };
    assert.deepStrictEqual(read(row), []);
    assert.deepStrictEqual(row.csz, ['application/json']);
});

test('다른 목록 속성은 그대로 — 처음부터 JSON 으로 저장했으므로 파싱 실패는 깨진 행의 신호다', () => {
    const row = { lbl: 'not-json', poa: '["http://a"]' };
    const logged = read(row);
    assert.strictEqual(row.lbl, 'not-json');
    assert.deepStrictEqual(row.poa, ['http://a']);
    assert.strictEqual(logged.length, 1, JSON.stringify(logged));
});
