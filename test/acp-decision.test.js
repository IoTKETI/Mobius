'use strict';
// ACP 판정 — 조용히 틀리면 아무도 모른다.
//
// 크래시도 매달림도 아니라서 로그에 아무것도 안 남는다. 권한을 과하게 내주는
// 쪽으로 틀리면 그대로 보안 구멍이고, 반대로 틀리면 정상 요청이 거부된다.

const test = require('node:test');
const assert = require('node:assert');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius';
global.usecseid = '/Mobius2';
global.uservi = '2a';

const security = require('../mobius/security');

// 로그를 삼키고 남은 줄을 돌려준다.
function quiet(fn) {
    const orig = console.error;
    const lines = [];
    console.error = function (s) { lines.push(String(s)); };
    try { fn(); }
    finally { console.error = orig; }
    return lines;
}

// ── actw (accessControlWindow) ───────────────────────────────────────
//
// m2m:scheduleEntry(초 분 시 일 월 요일 연, UTC — TS-0004 표 7.4.9.1-4)의 허용 시간창이다.
// 창 하나가 성립하려면 자리가 *전부* 맞아야 하고, '*' 는 제한 없음이다. 여섯 자리 창(3.x 가
// 받던 값)은 연을 '*' 로 읽는다. 자리 문법(범위·주기·목록)은 test/schedule-entry.test.js 가 본다.
//
// 예전 코드는 두 가지가 반대였다.
//   - 한 자리라도 맞으면 허용했다 (AND 가 아니라 OR)
//   - '*' 자리는 맞는 것으로 칠 수 없었다

// 2026년 6월 5일 수요일(3) 12:15:30
const NOW = [30, 15, 12, 5, 6, 3, 2026];

test("'* * * * * *' 는 항상 허용이다 — 예전에는 항상 거부였다", function () {
    // actw_arr[d] != '*' 조건 때문에 한 자리도 못 맞춰 거부됐다.
    assert.strictEqual(security._actw_matches('* * * * * *', NOW), true);
});

test('여섯 자리가 전부 맞아야 허용이다', function () {
    assert.strictEqual(security._actw_matches('30 15 12 5 6 3', NOW), true);
});

test('한 자리만 맞으면 허용하지 않는다 — 예전에는 허용했다', function () {
    // '0 0 3 * * *' 는 매일 새벽 3시다. 지금은 12시 15분 30초인데,
    // 예전 코드는 초(30)... 가 아니라 어느 한 자리라도 맞으면 통과시켰다.
    // 아래 창은 분(15)만 맞는다.
    assert.strictEqual(security._actw_matches('0 15 3 1 1 1', NOW), false,
        '분만 맞는 창이 통과하면 권한을 과하게 내주는 것이다');
});

test('새벽 3시 창은 낮 12시에 열리지 않는다', function () {
    assert.strictEqual(security._actw_matches('0 0 3 * * *', NOW), false);
});

test("'*' 자리는 언제나 맞는 것으로 친다", function () {
    assert.strictEqual(security._actw_matches('* * 12 * * *', NOW), true, '매일 12시대');
    assert.strictEqual(security._actw_matches('* * 13 * * *', NOW), false, '매일 13시대');
    assert.strictEqual(security._actw_matches('30 * * * * *', NOW), true, '매분 30초');
});

test('요일과 월도 자리대로 본다', function () {
    // 배열은 [초, 분, 시, 일, 월, 요일, 연] 순이다.
    assert.strictEqual(security._actw_matches('* * * * 6 *', NOW), true, '6월');
    assert.strictEqual(security._actw_matches('* * * * 7 *', NOW), false, '7월');
    assert.strictEqual(security._actw_matches('* * * * * 3', NOW), true, '수요일');
    assert.strictEqual(security._actw_matches('* * * * * 4', NOW), false, '목요일');
});

test('일곱 자리(연 포함)를 읽는다 — ATS SEC_ACP_005·006 의 월 창', function () {
    assert.strictEqual(security._actw_matches('* * * * 6 * *', NOW), true, '이번 달');
    assert.strictEqual(security._actw_matches('* * * * 7 * *', NOW), false, '다음 달');
    assert.strictEqual(security._actw_matches('* * * * * * 2026', NOW), true, '올해');
    assert.strictEqual(security._actw_matches('* * * * * * 2027', NOW), false, '내년');
    assert.strictEqual(security._actw_matches('* * 8-20 * * * *', NOW), true, '규격 예 — 8시~20시');
});

test('scheduleEntry 가 아니면 허용하지 않고 이유를 남긴다', function () {
    // 판단할 수 없는 창을 통과시키면 안 된다.
    const lines = quiet(function () {
        assert.strictEqual(security._actw_matches('0 0 3 * *', NOW), false, '5자리');
        assert.strictEqual(security._actw_matches('', NOW), false, '빈 문자열');
        assert.strictEqual(security._actw_matches('0 0 0 0 0 0 0', NOW), false, '일 0 은 범위 밖');
        assert.strictEqual(security._actw_matches('* * * * 13 * *', NOW), false, '월 13 은 범위 밖');
    });
    assert.strictEqual(lines.length, 4, '네 건 모두 로그가 남아야 한다');
});

test('자리 사이 공백이 여러 개여도 읽는다', function () {
    assert.strictEqual(security._actw_matches('  *   *  12 *  * *  ', NOW), true);
});

// ── acip 의 "목록이 비면 허용" 기본값 ────────────────────────────────
//
// security_check_action_pv 안에 있어 직접 부를 수 없다. 여기서는 그 판정이
// 무엇이었는지를 고정해 둔다 — ipv4 분기가 ipv6_idx 를 보고 있었고,
// var 호이스팅 때문에 첫 평가에서 undefined 라 기본 허용이 죽어 있었다.

test('빈 목록을 for-in 하면 인덱스 변수가 그대로 남는다', function () {
    // 이것이 "목록이 비면 허용" 을 판정하는 방식이다.
    var idx = 99;
    for (idx in []) { /* 돌지 않는다 */ }
    assert.strictEqual(idx, 99);

    var idx2 = 99;
    for (idx2 in ['10.0.0.1']) { /* 돈다 */ }
    assert.notStrictEqual(idx2, 99);
    assert.strictEqual(idx2, '0', 'for-in 은 문자열 인덱스를 준다');
});

test('선언 전 var 참조는 undefined 다 — 기본 허용이 죽어 있던 이유', function () {
    // 예전 코드는 ipv4 분기에서 ipv6_idx 를 봤는데, 그 선언은 아래 분기에 있다.
    // 호이스팅으로 참조는 되지만 값이 없어 undefined == 99 가 거짓이었다.
    assert.strictEqual(undefined == 99, false);
});

// ── 옛 판정식을 그대로 재현해 무엇이 틀렸는지 고정한다 ───────────────
//
// _actw_matches 는 이번에 뺀 함수라, 수정 전 코드로는 테스트가
// "함수가 없다" 로 실패한다. 그것만으로는 무엇이 어떻게 틀렸는지 남지 않는다.
// 그래서 옛 식을 여기에 그대로 옮겨 두고 결과를 대조한다.

function actw_matches_old(window, now) {
    const parts = String(window).split(' ');
    for (let d = 0; d < 6; d++) {
        if (parts[d] != '*' && parts[d] == now[d].toString()) {
            return true;              // 한 자리만 맞아도 곧바로 허용
        }
    }
    return false;
}

test('옛 식은 항상-허용 창을 거부했다', function () {
    assert.strictEqual(actw_matches_old('* * * * * *', NOW), false, '이것이 옛 동작이다');
    assert.strictEqual(security._actw_matches('* * * * * *', NOW), true, '고친 뒤');
});

test('옛 식은 한 자리만 맞아도 허용했다 — 권한 과다 부여', function () {
    // 분(15)만 맞고 나머지는 전부 어긋나는 창.
    const window = '0 15 3 1 1 1';
    assert.strictEqual(actw_matches_old(window, NOW), true, '이것이 옛 동작이다 — 통과시켰다');
    assert.strictEqual(security._actw_matches(window, NOW), false, '고친 뒤 — 거부한다');
});

test('두 식이 갈리는 지점을 표로 남긴다', function () {
    const CASES = [
        // [창, 옛 결과, 새 결과]
        ['* * * * * *',    false, true ],   // 항상 허용 -> 옛 식은 거부
        ['30 15 12 5 6 3', true,  true ],   // 전부 일치 -> 둘 다 허용
        ['0 15 3 1 1 1',   true,  false],   // 분만 일치 -> 옛 식만 허용
        ['0 0 3 1 1 1',    false, false],   // 아무것도 안 맞음
        ['* * 12 * * *',   true,  true ],   // 시만 지정
        ['* * 13 * * *',   false, false]    // 다른 시간대
    ];
    CASES.forEach(function (c) {
        assert.strictEqual(actw_matches_old(c[0], NOW), c[1], '옛 식: ' + c[0]);
        assert.strictEqual(security._actw_matches(c[0], NOW), c[2], '새 식: ' + c[0]);
    });
});

// ── 통합 평가기 (§9.4) ───────────────────────────────────────────────
//
// pv 와 pvs 는 거의 같은 200줄을 두 벌 들고 있었다. 그 중복이 실제로 사고를
// 냈다 — ipv4 오참조와 actw 반전을 pv 쪽만 고치고 pvs 를 놓쳐, 한동안
// 절반만 고쳐진 채로 있었다. 이제 판정은 evaluate_acr 한 곳에서만 한다.

function req(opts) {
    opts = opts || {};
    return {
        headers: opts.headers || {},
        connection: { remoteAddress: opts.addr || '127.0.0.1' }
    };
}

// ── acip ─────────────────────────────────────────────────────────────

test('acip 이 없으면 IP 제한이 없다', function () {
    assert.strictEqual(security._acip_allows(undefined, req(), false), true);
    assert.strictEqual(security._acip_allows(null, req(), false), true);
});

test('ipv4 목록이 비면 허용한다 — 예전에 죽어 있던 기본 분기', function () {
    assert.strictEqual(security._acip_allows({ ipv4: [] }, req(), false), true);
});

test('ipv4 가 일치하면 허용, 아니면 거부', function () {
    const r = req({ addr: '::ffff:10.0.0.5' });
    assert.strictEqual(security._acip_allows({ ipv4: ['10.0.0.5'] }, r, false), true);
    assert.strictEqual(security._acip_allows({ ipv4: ['10.0.0.9'] }, r, false), false);
});

test('use_ra 면 remoteaddress 헤더를 먼저 본다 — pv 만 그렇다', function () {
    // 이 헤더는 CoAP 프록시가 넣는다. pvs 는 보지 않는 것이 현재 동작이다.
    const r = req({ addr: '::ffff:1.1.1.1', headers: { remoteaddress: '10.0.0.5' } });
    assert.strictEqual(security._acip_allows({ ipv4: ['10.0.0.5'] }, r, true), true);
    assert.strictEqual(security._acip_allows({ ipv4: ['10.0.0.5'] }, r, false), false,
        'use_ra 가 false 면 소켓 주소를 본다');
});

test('ipv6 목록이 비면 허용한다', function () {
    assert.strictEqual(security._acip_allows({ ipv6: [] }, req(), false), true);
});

test('ipv4 도 ipv6 도 없는 acip 은 제한이 없다', function () {
    assert.strictEqual(security._acip_allows({}, req(), false), true);
});

// ── actw ─────────────────────────────────────────────────────────────

test('actw 목록이 비면 시간 제한이 없다', function () {
    assert.strictEqual(security._actw_allows([]), true);
    assert.strictEqual(security._actw_allows(undefined), true);
});

test("actw 에 '* * * * * *' 가 있으면 언제나 허용", function () {
    assert.strictEqual(security._actw_allows(['* * * * * *']), true);
});

test('맞는 창이 하나도 없으면 거부', function () {
    const lines = quiet(function () {
        assert.strictEqual(security._actw_allows(['0 0 0 1 1 1']), false);
    });
    assert.strictEqual(lines.length, 0, '형식이 맞으면 로그는 없다');
});

// ── acor / acop ──────────────────────────────────────────────────────

test('acor 이 없으면 발신자 제한이 없다', function () {
    assert.strictEqual(security._acor_allows({ acop: 63 }, 'anyone', '2'), true);
});

// acor 이 없다는 건 "발신자 제한이 없다" 는 뜻이지 "연산 제한이 없다" 는 뜻이
// 아니다. 예전에는 여기서 곧바로 true 를 돌려줘 acop 을 아예 보지 않았다 —
// acop:0(아무 권한도 주지 않겠다는 규칙)이 DELETE 를 통과시켰다.
test('acor 이 없어도 acop 비트는 지켜진다', function () {
    // RETRIEVE 만 준 규칙에 DELETE 를 요청하면 거부여야 한다
    assert.strictEqual(security._acor_allows({ acop: 2 }, 'anyone', '8'), false);
    assert.strictEqual(security._acor_allows({ acop: 2 }, 'anyone', '2'), true);
    // 아무 권한도 주지 않은 규칙은 아무것도 통과시키면 안 된다
    assert.strictEqual(security._acor_allows({ acop: 0 }, 'anyone', '8'), false);
    assert.strictEqual(security._acor_allows({ acop: 0 }, 'anyone', '2'), false);
});

test('acor 이 일치하고 acop 비트가 맞아야 허용', function () {
    const rule = { acor: ['Reader'], acop: 63 };
    assert.strictEqual(security._acor_allows(rule, 'Reader', '2'), true);
    assert.strictEqual(security._acor_allows(rule, 'Other', '2'), false);
});

test('acop 비트가 요청한 연산을 포함하지 않으면 거부', function () {
    // acop 1 = CREATE 만. RETRIEVE(2) 를 요청하면 거부다.
    assert.strictEqual(security._acor_allows({ acor: ['Reader'], acop: 1 }, 'Reader', '2'), false);
});

test("acor 의 'all' 과 '*' 는 누구나 통과시킨다", function () {
    assert.strictEqual(security._acor_allows({ acor: ['all'], acop: 63 }, 'anyone', '2'), true);
    assert.strictEqual(security._acor_allows({ acor: ['*'], acop: 63 }, 'anyone', '2'), true);
});

// ── 발신자를 정규식으로 만들면 안 된다 ────────────────────────────────
//
// 예전에는 new RegExp('^' + from + '$') 로 **요청자가 보낸 헤더**를 정규식으로
// 만들어 정책 쪽 항목을 검사했다. 방향이 반대라 헤더 한 줄로 ACP 가 통째로
// 우회됐다. 배포 서버 실측(2026-08-29, acor=["S","SjOu6u0QHNF"] 로 보호된 리소스):
//   X-M2M-Origin: Cstranger -> 403 (정상)
//   X-M2M-Origin: .*        -> 200 (우회)
// 되살아나면 안 되는 동작이라 여기서 못박는다.

test('발신자에 정규식을 넣어도 우회되지 않는다', function () {
    const rule = { acor: ['SAE1'], acop: 63 };
    for (const evil of ['.*', '.+', 'S.*', '.', '[sS]AE1', 'SAE.', '^SAE1$', 'SAE1|x']) {
        assert.strictEqual(security._acor_allows(rule, evil, '2'), false,
            'X-M2M-Origin: ' + evil + ' 이 통과했다 — 정규식으로 해석되고 있다');
    }
});

test('정규식 주입으로 DELETE 까지 얻을 수 없다', function () {
    // 수퍼유저에게만 전권을 준 ACP 라도 마찬가지다.
    assert.strictEqual(security._acor_allows({ acor: ['Sponde'], acop: 63 }, '.*', '8'), false);
    assert.strictEqual(security._acor_allows({ acor: ['Owner'], acop: 63 }, '.+', '8'), false);
});

test('깨진 정규식 문자를 보내도 던지지 않는다', function () {
    // 예전에는 RegExp 생성자가 던져 500 "database error" 가 나갔다.
    const rule = { acor: ['Reader'], acop: 63 };
    for (const s of ['[', '(', '\\', '*', '+', '?', '{2,']) {
        // '*' 는 acor 쪽 와일드카드라 발신자 자리에서는 의미가 없다
        assert.doesNotThrow(function () { security._acor_allows(rule, s, '2'); },
            'from=' + JSON.stringify(s) + ' 에서 던졌다');
        assert.strictEqual(security._acor_allows(rule, s, '2'), false);
    }
});

test('acor 쪽 패턴은 원래도 동작하지 않았고 지금도 안 한다', function () {
    // 방향이 반대였을 때도 acor:['S.*'] 는 from='SAE1' 을 못 잡았다.
    // 여러 발신자를 허용하려면 'all' / '*' 를 쓴다.
    assert.strictEqual(security._acor_allows({ acor: ['S.*'], acop: 63 }, 'SAE1', '2'), false);
    assert.strictEqual(security._acor_allows({ acor: ['S.*'], acop: 63 }, 'S.*', '2'), true,
        '리터럴로는 자기 자신과 일치해야 한다');
});

// ── 규칙 전체 ────────────────────────────────────────────────────────

test('acco 가 없으면 컨텍스트 제약이 없다', function () {
    const rule = { acor: ['Reader'], acop: 63 };
    assert.strictEqual(security._evaluate_acr(rule, req(), 'Reader', '2', false), true);
});

test('acco 가 빈 배열이어도 제약이 없다', function () {
    const rule = { acor: ['Reader'], acop: 63, acco: [] };
    assert.strictEqual(security._evaluate_acr(rule, req(), 'Reader', '2', false), true);
});

test('acco 는 하나라도 만족하면 통과 (OR)', function () {
    const rule = { acor: ['Reader'], acop: 63, acco: [
        { acip: { ipv4: ['10.9.9.9'] } },     // 안 맞음
        { actw: ['* * * * * *'] }             // 맞음
    ]};
    assert.strictEqual(security._evaluate_acr(rule, req(), 'Reader', '2', false), true);
});

test('acco 안에서는 acip 과 actw 를 함께 만족해야 한다 (AND)', function () {
    const rule = { acor: ['Reader'], acop: 63, acco: [
        { acip: { ipv4: ['10.9.9.9'] }, actw: ['* * * * * *'] }   // ip 가 안 맞음
    ]};
    assert.strictEqual(security._evaluate_acr(rule, req(), 'Reader', '2', false), false);
});

test('컨텍스트를 통과해도 acor 이 막으면 거부', function () {
    const rule = { acor: ['Other'], acop: 63, acco: [{ actw: ['* * * * * *'] }] };
    assert.strictEqual(security._evaluate_acr(rule, req(), 'Reader', '2', false), false);
});

// ── 생성자 우회 (creator_bypasses) ────────────────────────────────────
//
// ACP 는 권한을 **더하는** 것이지 생성자를 몰아내는 것이 아니다.
// 예전에는 정상 ACP 가 걸리는 순간 생성자가 자기 리소스에서 밀려났고,
// 그래서 장치가 자기가 만든 리소스를 못 읽고 잠금을 스스로 못 풀었다.

test('생성자는 통과한다', function () {
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', 'Cowner'), true);
});

test('생성자가 아니면 통과하지 않는다', function () {
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', 'Cother'), false);
});

test('ty=1(ACP 자신)은 생성자 우회에서 빠진다 — pvs 가 정한다', function () {
    // check_acp_update_acpi 는 **대상 리소스의** cr 을 넘긴다. 빼지 않으면
    // 대상의 생성자가 아무 ACP 나 그 pvs 와 무관하게 갖다 붙일 수 있다.
    assert.strictEqual(security._creator_bypasses('1', 'Cowner', 'Cowner'), false);
    assert.strictEqual(security._creator_bypasses(1, 'Cowner', 'Cowner'), false);
});

test('cr 이 없는 리소스는 우회가 없다 — acp 와 ae 에는 cr 컬럼이 없다', function () {
    assert.strictEqual(security._creator_bypasses('3', undefined, 'Cowner'), false);
    assert.strictEqual(security._creator_bypasses('3', '', ''), false);
    assert.strictEqual(security._creator_bypasses('3', null, null), false);
});

test('빈 원본이 빈 cr 과 맞아떨어지지 않는다', function () {
    // 둘 다 빈 값이면 == 는 참이 된다. 그 구멍으로 아무나 통과하면 안 된다.
    assert.strictEqual(security._creator_bypasses('3', '', 'anything'), false);
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', ''), false);
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', undefined), false);
});

test('생성자 비교는 문자열 등치다 — 접두사나 정규식이 아니다', function () {
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', 'Cowner2'), false);
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', 'Cown'), false);
    assert.strictEqual(security._creator_bypasses('3', 'C.*', 'Cowner'), false);
});

test('ty 는 숫자로 와도 문자열로 와도 같게 판정한다', function () {
    assert.strictEqual(security._creator_bypasses(3, 'Cowner', 'Cowner'), true);
    assert.strictEqual(security._creator_bypasses('3', 'Cowner', 'Cowner'), true);
});
