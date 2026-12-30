'use strict';
// acpi 쓰기 가드레일.
//
// 지금까지 acpi 는 존재·타입·개수 무엇도 검사하지 않고 클라이언트 원문 그대로
// 저장됐다. 없는 ACP 를 가리켜도 200 이고(그러면 잠금이 조용히 풀린다),
// 8개째부터 varchar(200) 을 넘겨 400 이 아니라 HTTP 500 이 났다.
//
// resource.js 는 require 만 해도 sgn_man 이 MQTT 와 포트를 잡아 프로세스가
// 끝나지 않는다. 그래서 로직은 뽑아 놓은 규칙으로, 배선은 소스로 못박고,
// 실제 동작은 tools/discovery-compare 의 서버 실측으로 확인한다.
//
// 실측 (로컬 서버, 2026-08-29):
//   정상 1개                -> 200
//   비우기                   -> 200
//   없는 ACP                -> 400  "acpi refers to an accessControlPolicy that does not exist"
//   원소가 숫자              -> 400  "acpi entries must be strings"
//   배열이 아님              -> 400
//   서로 다른 8개            -> 400  "acpi is too long to store (200 characters when serialized)"
//   같은 것 2개              -> 200  (중복 제거)
//   ri / 구조화 경로         -> 둘 다 같은 내부 ri 로 저장

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app_source = require('./lib/app_source');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'resource.js'), 'utf8');

function fn(name) {
    const m = SRC.match(new RegExp('(?:global\\.' + name + ' = function|function ' + name + ')[\\s\\S]*?\\n\\};?'));
    assert.ok(m, name + ' 를 찾지 못했다');
    return m[0];
}

// exports.create 의 앞부분 — acpi 배선만 잘라 본다.
function createWiring() {
    const m = SRC.match(/exports\.create = function[\s\S]*?function build_and_create\(\)/);
    assert.ok(m, 'create 배선을 찾지 못했다');
    return m[0];
}

test('varchar(200) 한도가 코드에 상수로 있다', function () {
    assert.ok(/ACPI_MAX_JSON = 200/.test(SRC), 'lookup.acpi 는 varchar(200) 이다');
});

test('validate_acpi 가 순서대로 본다 — 값싼 검사가 먼저', function () {
    const f = fn('validate_acpi');
    // 순서가 중요하다.
    //  - 타입 검사가 먼저여야 make_internal_ri 의 .split 이 숫자에 TypeError 를
    //    던져 워커를 죽이는 일이 없다.
    //  - **개수 검사가 get_ri_list_sri 보다 먼저여야 한다.** 그 함수는 원소마다
    //    질의를 한 번씩 내므로, 개수를 안 보면 배열 하나로 질의 수천 건이 나간다.
    // 주석에도 같은 낱말이 나오므로 **호출 형태**로 찾는다.
    const order = ["'400-8'", "'400-61'", 'acpi.length > max_count',
                   'make_internal_ri(given)', 'get_ri_list_sri(request',
                   '.length > maxJson', 'select_acp_in(', "'400-63'"];
    let at = -1;
    for (const token of order) {
        const i = f.indexOf(token);
        assert.ok(i > at, token + ' 이 순서에서 벗어났다 (' + i + ' <= ' + at + ')');
        at = i;
    }
    // 개수 상한과 길이 상한은 둘 다 400-62 다 — 같은 뜻("담을 수 없다")이고
    // 어느 쪽에 걸렸는지는 로그로 구분한다.
    assert.strictEqual((f.match(/'400-62'/g) || []).length, 2);
});

test('원소 수 상한이 sri 해석보다 먼저 걸린다', function () {
    const f = fn('validate_acpi');
    const cap = f.indexOf('acpi.length > max_count');
    const resolve = f.indexOf('get_ri_list_sri(request');
    assert.ok(cap > 0, '개수 상한이 없다');
    assert.ok(resolve > 0, 'sri 해석을 찾지 못했다');
    assert.ok(cap < resolve, '개수 상한이 원소당 질의보다 뒤에 있으면 상한이 무의미하다');
});

test('macp 도 같은 검증을 지난다 — 안 그러면 워커가 죽는다', function () {
    // app.js 의 그룹 팬아웃이 security.check 에 macp 를 그대로 넘긴다.
    // 원소가 숫자면 make_internal_ri 가 던지고 잡을 곳이 없다.
    const grp = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'grp.js'), 'utf8');
    assert.ok(/validate_acpi\(request, body_Obj\[rootnm\]\.macp/.test(grp),
        'grp 생성이 macp 를 검증하지 않는다');
    assert.ok(/validate_acpi\(request, body_Obj\[rootnm\]\.macp/.test(SRC),
        'grp 수정이 macp 를 검증하지 않는다');
    // mediumtext 라 varchar(200) 한도를 쓰면 안 된다.
    assert.ok(/maxJson: (MACP_MAX_JSON|2000)/.test(grp), 'macp 에 acpi 한도를 쓰고 있다');
});

test('make_internal_ri 는 문자열이 아닌 원소에 던지지 않는다', function () {
    // 크래시 지점 자체를 막는다. 호출부가 전부 DB 콜백 안이거나
    // security.check 안이라 여기서 던지면 워커가 죽는다.
    const m = SRC.match(/global\.make_internal_ri = function[\s\S]*?\n\};/);
    assert.ok(m, 'make_internal_ri 를 찾지 못했다');
    assert.ok(/typeof resource_Obj\[index\] !== 'string'[\s\S]{0,40}continue/.test(m[0]),
        '문자열이 아닌 원소를 건너뛰지 않는다');
});

test('중복은 거부하지 않고 없앤다', function () {
    const f = fn('validate_acpi');
    assert.ok(/indexOf\(ri_list\[j\]\) === -1/.test(f), '중복 제거가 없다');
    // 중복을 거부하는 사유 코드를 새로 만들면 안 된다 — mid 와 같은 취급이다.
    const codes = (f.match(/'\d{3}-\d+'/g) || []).map((c) => c.slice(1, -1));
    assert.deepStrictEqual(
        codes.filter((c) => !['400-8', '400-61', '400-62', '400-63', '500-1'].includes(c)), [],
        '예상 밖의 사유 코드가 있다: ' + codes.join(', '));
});

test('acpi 를 안 보낸 요청에는 질의가 나가지 않는다', function () {
    // 배포 34,313 비-CIN 행 중 acpi 가 채워진 것은 2건이다. 검사 때문에
    // 모든 CREATE 에 질의가 늘면 안 된다.
    const f = fn('validate_acpi');
    assert.ok(/acpi\.length === 0[\s\S]{0,80}callback\(null, \[\]\)/.test(f),
        '빈 배열이면 질의 없이 끝나야 한다');
    assert.ok(/hasOwnProperty\.call\(body, 'acpi'\)[\s\S]{0,120}build_and_create\(\)/.test(createWiring()),
        'body 에 acpi 가 없으면 검증을 건너뛰어야 한다');
});

test('CREATE 가 정규화한 값을 저장한다', function () {
    assert.ok(/body\.acpi = normalized/.test(createWiring()),
        '정규화 결과를 되쓰지 않으면 클라이언트 원문이 그대로 저장된다');
});

test('UPDATE 가 check_acp_update_acpi 앞에서 검증한다', function () {
    const u = SRC.match(/if \(!Object\.prototype\.hasOwnProperty\.call\(body_Obj\[rootnm\], 'acpi'\)\)[\s\S]*?function run_acp_check/);
    assert.ok(u, 'UPDATE 배선을 찾지 못했다');
    assert.ok(/validate_acpi\(request, body_Obj\[rootnm\]\.acpi/.test(u[0]));
    assert.ok(/body_Obj\[rootnm\]\.acpi = normalized/.test(u[0]));
});

test('권한은 **지금 걸려 있는** acpi 로 본다', function () {
    // 새로 걸 ACP 의 pvs 로 보면 "내가 만든 ACP 를 붙이겠다" 가 언제나
    // 통과한다. resource_Obj 는 아직 DB 에서 읽은 그대로여야 한다.
    const u = SRC.match(/if \(!Object\.prototype\.hasOwnProperty\.call\(body_Obj\[rootnm\], 'acpi'\)\)[\s\S]*?function run_acp_check/);
    assert.ok(/var existingAcpi = resource_Obj\[rootnm\]\.acpi/.test(u[0]),
        '기존 acpi 를 먼저 붙잡아야 한다');
    assert.ok(/run_acp_check\(existingAcpi, normalized\)/.test(u[0]),
        '권한 검사에 기존 acpi 를 넘겨야 한다');
    assert.ok(!/resource_Obj\[rootnm\]\.acpi = normalized/.test(u[0]),
        '검사 전에 resource_Obj 를 덮어쓰면 기존 값이 사라진다');
});

test('acpi 만 바꾸는 PUT 도 이 검증을 지난다', function () {
    // app.js 가 건너뛰는 것은 authorize_and_run(대상 리소스 권한)이지
    // update_resource 가 아니다. 그 사실이 바뀌면 검증이 통째로 새므로 못박는다.
    const app = app_source.read();
    const m = app.match(/if \(!updates_beyond_acpi\(request\.pc\)\)[\s\S]*?\n            \}/);
    assert.ok(m, 'acpi 전용 분기를 찾지 못했다');
    assert.ok(/resource\.update\(/.test(m[0]),
        'acpi 전용 PUT 이 resource.update 를 지나지 않으면 검증이 새어 나간다');
});

test('없는 ACP 목록은 로그에만 남는다 — 응답 msg 는 정적이다', function () {
    const f = fn('validate_acpi');
    assert.ok(/console\.log\([^)]*400-63/.test(f), '어느 것이 없는지 로그에 남겨야 한다');
});
