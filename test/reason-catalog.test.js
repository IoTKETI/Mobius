'use strict';
// mobius/reason.js 가 app.js 가 쓰던 표를 정확히 재현하는지 검증한다.
//
// 핵심 제약은 (status, rsc) 를 바꾸지 않는 것이다. 문구는 정리 단계에서
// 접두어 제거·오타 수정으로 바뀌었지만 코드 값은 그대로여야 한다.
// 정적 골든(tools/response-golden)이 전수 비교를 담당하고, 여기서는
// 구조적 불변식을 잠근다.

const test = require('node:test');
const assert = require('node:assert');

const fs = require('fs');
const path = require('path');

const reason = require('../mobius/reason');
const rsc = require('../mobius/rsc');
const ROOT = path.join(__dirname, '..');

test('사유 123개가 있다', function () {
    // 501-1 과 400-4 를 걷어내고, 301-5 / 404-8 을 더했다.
    // 400-4("not parse your body")는 check_resource_supported 가 파싱 실패를
    // 전부 이 하나로 뭉개던 코드였다. 파싱이 한 곳으로 모이면서
    // 400-5(XML) / 400-6(CBOR) / 400-7(JSON) 이 그대로 나가게 되어 쓰이지 않는다.
    // ACP 가드레일 8건(400-56 ~ 400-63)과 탐색 타임아웃(500-6)을 더해 103 이 됐다.
    // 트랜잭션 리소스(tm/tr)를 걷어내며 400-37 / 400-50 / 423-1 이
    // 참조를 잃어 함께 빠져 100 이 됐다.
    // ty 관문을 ty_list 기반으로 바꾸며 405-2("req is not supported when post
    // request")가 참조를 잃어 99 가 됐다 — 타입별 사유가 아니라 목록으로 막는다.
    // json 만 지원하기로 하면서 400-64 를 더해 100 이 됐다.
    // 요청 본문 크기 상한(413-1)을 더해 101 이 됐다 — 상한이 선언만 되고
    // 실제로는 걸리지 않던 것을 고치면서 생겼다.
    // ASN/MN-CSE 모드를 포기하며 400-28("ASN CSE can not have child CSE")이
    // 참조를 잃어 다시 100 이 됐다.
    // 시맨틱 브로커를 걷어내며 400-41("BAD REQUEST") 과 404-2 가 참조를
    // 잃어 98 이 됐다 — 둘 다 브로커 응답 상태코드를 옮기던 자리였다.
    // xml/cbor 를 걷어내며 400-5("valid XML 이 아니다")와 400-6(CBOR)도
    // 참조를 잃어 96 이 됐다. 400-7(json 루트 태그 불일치)은 남는다.
    // 상류가 json 이 아닌 것을 돌려줄 때의 500-7 을 더해 97 이 됐다.
    // cty 필터를 지원하지 않기로 하며 400-65 를 더해 98 이 됐다 — 30초를
    // 태우고 500-6 을 내는 대신 처음부터 "그 필터는 없다" 를 알려준다.
    // 정산기가 잘못된 결과 객체를 받았을 때의 500-8 을 더해 99 가 됐다 —
    // 생산자의 프로그래밍 오류를 워커 사망이 아니라 요청 하나의 500 으로 가둔다.
    // AE 알림 중계 경로를 지우며(2026-09-06) 그 사유 일곱(404-6·7·8, 405-10·11·12,
    // 400-47)이 빠지고, forward_http 가 404-7 을 빌려 쓰던 자리에 404-10 을 더해 93.
    // 생성 시 이름·경로·AE-ID 길이 검사(400-68 · 400-69 · 400-70, mobius/name_limits.js)를 더해 96.
    // 목록 속성의 null 원소(400-71, app.js 의 parse_body_format)를 더해 97 — 워커를 죽이던 자리다.
    // 갱신에서 생성 필수 속성을 null 로 지우려는 요청(400-72, resource.js 의 null_on_update)을 더해 98.
    // 숫자 속성에 정수가 아닌 값(400-73, mobius/numeric_attrs.js)을 더해 99 — MySQL 에서 500 이던 자리다.
    // 저장 폭을 넘는 값(400-74, name_limits.check_stored)을 더해 100 — ae nl·csz·srv 를 저장하기 시작하며.
    // 생성자가 cr 컬럼(45)보다 긴 요청(400-75, name_limits.check_creator)을 더해 101 — MySQL 에서 500 이던 자리다.
    // 불리언 속성(sub ln)에 true · false 가 아닌 값(400-76, numeric_attrs.BOOLEAN)을 더해 102 — 응답이 false 로 냈다.
    // ae·csr nl 이 문자열이 아니거나 ae csz 원소가 문자열이 아닌 값(400-77)을 더해 103 — MySQL 생성 500,
    // 갱신은 "[object Object]" 를 저장하던 자리다.
    // hd_tempe curT0 에 유한한 숫자가 아닌 값(400-78, numeric_attrs.FLOAT)을 더해 104 — "warm" 이 201 로 저장되고 null 로 나갔다.
    // Release 3 맞추기 1단계(2026-12-15): 409-6 을 403-7(4117)로 옮기고 rt=1 의 501-5(5206), 내용 기반 탐색의 501-6(5001)을 더해 106.
    // mms 를 Release 3 의 multimediaSession(46)으로 옮기며 ONLINE 세션 갱신 거절 403-8(5215)을 더해 107.
    // Release 3 맞추기 2단계(2026-12-15): 복합형 속성(esi·ape·spty·nar·conr)이 객체가 아닌 값(400-79)과
    // 부모 AE 에 scp 가 없는 mms 생성(403-9, 5214)을 더해 109.
    // Release 3 맞추기 3단계(2026-12-16): 400-64 를 415-1(4015)로 옮기고(개수 그대로), et 형식(400-80)과
    // 앞당긴 et 보다 늦게 만료되는 자식(400-81)을 더해 111. rt=2 를 받게 되며 400-21(rtu 없음)이 참조를 잃어 110.
    // rtu 가 없는 rt=2 를 지원하지 않는 501-7(5001)을 더해 111(2026-12-16).
    // Release 3 맞추기 4단계(2026-12-16): 구독 enc 검사(mobius/sub_enc.js)로 400-82~86 과 501-8(om·md)을 더하고,
    // net 이 없는 enc 를 받게 되어 400-11 이 빠져 116.
    // et 는 부모와 자식을 엮지 않기로 해(사용자 결정 2026-12-17) 400-81 이 빠져 115.
    // 팬아웃 순환(409-7, 4104 — 지나온 그룹 경로에 자기가 있다, 2026-12-18)을 더해 116.
    // ATS 맞추기(2026-12-18): 예약어 rn 400-66 을 405-16(4005)으로 옮기고(개수 그대로), filterCriteria 숫자 조건(400-87)을 더해 117.
    // 그룹의 원격 멤버를 읽을 권한이 없을 때(403-10, 5105 — ATS GMG_CRE_002 · UPD_001, 2026-12-19)를 더해 118.
    // 라우트의 마지막 단계가 응답하지 않고 넘긴 경우(500-9 — 단계 실행기, 2026-12-24)를 더해 119.
    // 구독의 net 6 · 7 을 다른 net 과 묶은 것(400-88 — ATS Release 3 의 SUB_CRE_009 · 010, 2026-12-30)을 더해 120.
    // nu·poa 의 주소로 읽을 수 없는 값(400-89, 2026-12-30)을 더해 121.
    // ACP acip 의 모양(400-90, 2026-12-31)을 더해 122 — 원소가 문자열이 아니면 그 ACP 가 붙은 리소스의 조회가 500 이고,
    // acip 이 객체가 아니거나 이름이 틀리면 IP 제한이 없는 것으로 읽혔다.
    // ACP 규칙과 acco 원소의 규격에 없는 이름(400-91, 2026-12-31)을 더해 123.
    assert.strictEqual(Object.keys(reason.REASON).length, 123);
});

test('모든 사유의 code 가 RSC 카탈로그의 실제 항목이다', function () {
    const catalog = new Set(Object.keys(rsc.RSC).map(function (k) { return rsc.RSC[k]; }));
    const bad = [];
    Object.keys(reason.REASON).forEach(function (k) {
        const r = reason.REASON[k];
        if (!r.code || !catalog.has(r.code)) { bad.push(k); }
        if (typeof r.msg !== 'string') { bad.push(k + ' (msg 가 문자열이 아니다)'); }
    });
    assert.deepStrictEqual(bad, []);
});

test('toLegacyTable 이 app.js 가 쓰던 형태를 만든다', function () {
    const t = reason.toLegacyTable();
    assert.strictEqual(Object.keys(t).length, 123);

    Object.keys(t).forEach(function (k) {
        const row = t[k];
        assert.ok(Array.isArray(row), k + ' 가 배열이 아니다');
        assert.strictEqual(row.length, 3, k + ' 의 길이');
        // 기존 표는 status 를 문자열로 담았다. 호출부가 그대로 쓰므로 유지해야 한다.
        assert.strictEqual(typeof row[0], 'string', k + ' 의 status 는 문자열이어야 한다');
        assert.strictEqual(typeof row[1], 'string', k + ' 의 rsc 는 문자열이어야 한다');
        assert.strictEqual(typeof row[2], 'string', k + ' 의 msg 는 문자열이어야 한다');
        assert.ok(/^\d{3}$/.test(row[0]), k + ' 의 status 형식: ' + row[0]);
        assert.ok(/^\d{4}$/.test(row[1]), k + ' 의 rsc 형식: ' + row[1]);
    });
});

test('키 형식이 옛 규칙 그대로다 (개명은 나중 단계)', function () {
    const bad = Object.keys(reason.REASON).filter(function (k) { return !/^\d{3}-\d+$/.test(k); });
    assert.deepStrictEqual(bad, []);
});

test('알려진 항목의 (status, rsc) 는 원본 그대로다', function () {
    const t = reason.toLegacyTable();

    // 문구는 접두어를 걷어내며 바뀌었지만 (status, rsc) 는 그대로여야 한다.
    assert.deepStrictEqual(t['400-1'].slice(0, 2), ['400', '4000']);
    assert.strictEqual(t['400-1'][2], 'X-M2M-RI is none');

    // 이스케이프 잔재가 있던 항목 — 소스에는 \' 였고 런타임 값은 ' 이다
    assert.strictEqual(t['400-22'][2], "'Not Present' attribute");

    assert.strictEqual(reason.REASON['405-1'].code.name, 'OPERATION_NOT_ALLOWED');
});

// ── 2026-09-06 rsc↔HTTP 불일치 교정 (남은 일 §5.6) ────────────────────────
//
// 규칙 둘을 세웠다. (1) 한 rsc 는 한 HTTP — oneM2M TS-0009 의 매핑대로. 4005
// OPERATION_NOT_ALLOWED 는 405 이지 409 가 아니다. (2) 사유 키의 접두는 곧 HTTP 상태다.
// 옛 값을 "보존" 하던 위 시험 두 줄(301-3 = 405, 409-1 = 409/4005)은 그 교정으로 없앴다.
// 배포 실측(최근 3일): 405 0 · 501 0 · 409 68(전부 4105 "이미 있음") — 여덟 사유는 한 번도
// 나가지 않았다.

test('사유 키의 접두는 곧 HTTP 상태다', function () {
    const bad = Object.keys(reason.REASON).filter(function (k) {
        return k.split('-')[0] !== String(reason.REASON[k].code.http);
    });
    assert.deepStrictEqual(bad, [], '키 접두와 HTTP 가 다른 사유: ' + bad.join(', '));
});

test('교정된 여덟 사유 — la/ol 에 POST·PUT 과 예약어 rn 은 405, 포워딩 불가는 501/404, 탐색 상한은 400 키로', function () {
    const t = reason.toLegacyTable();
    ['301-3', '301-4', '301-5', '409-1', '409-2', '409-3', '409-4', '500-6'].forEach(function (old) {
        assert.strictEqual(t[old], undefined, old + ' 이 아직 있다');
    });
    assert.deepStrictEqual(t['405-13'], ['405', '4005', 'can not use post, put method at latest resource']);
    assert.deepStrictEqual(t['405-14'], ['405', '4005', 'can not use post, put method at oldest resource']);
    assert.deepStrictEqual(t['405-15'], ['405', '4005', 'requested resource is not supported']);
    // 예약어 rn(la·ol·latest·oldest)은 4005/405 다 — ATS DMR_CRE_010·011(2026-12-18). 2026-09-06 에 400-66(4000)으로
    // 보냈던 것을 되돌렸다. 키 번호는 405 가족의 다음 번호다.
    assert.strictEqual(t['400-66'], undefined, '예약어 rn 은 400 이 아니다');
    assert.deepStrictEqual(t['405-16'], ['405', '4005', 'resource name can not use that is keyword']);
    assert.deepStrictEqual(t['501-3'], ['501', '5001', 'forwarding with mqtt is not supported']);
    assert.deepStrictEqual(t['501-4'], ['501', '5001', 'protocol in poa of csr is not supported']);
    assert.deepStrictEqual(t['404-9'], ['404', '5103', 'remoteCSE has no point of access']);
    assert.strictEqual(reason.REASON['404-9'].code.name, 'TARGET_NOT_REACHABLE');
    assert.deepStrictEqual(t['400-67'].slice(0, 2), ['400', '4000']);
    assert.match(t['400-67'][2], /^discovery scope too large/);
    assert.strictEqual(rsc.RSC.CONFLICT_OPERATION, undefined, '4005 를 409 로 내던 항목이 되살아났다');
});

test('get 은 없는 키에 null 을 준다', function () {
    assert.ok(reason.get('400-1'));
    assert.strictEqual(reason.get('999-99'), null);
});

test('같은 문구를 쓰는 사유가 없다', function () {
    // 400-36(create_action) 과 400-52(update_action) 가 둘 다
    // "ty does not supported" 였다. 조건이 다르므로 문구도 달라야 한다.
    const byMsg = {};
    Object.keys(reason.REASON).forEach(function (k) {
        const m = reason.REASON[k].msg;
        if (!byMsg[m]) { byMsg[m] = []; }
        byMsg[m].push(k);
    });
    const dup = Object.keys(byMsg).filter(function (m) { return byMsg[m].length > 1; })
        .map(function (m) { return byMsg[m].join(',') + ' -> "' + m + '"'; });
    assert.deepStrictEqual(dup, []);
});

test('문구에 결과 코드 접두어가 붙어 있지 않다', function () {
    // rsc 가 이미 코드를 나른다. 문구에 되풀이할 이유가 없고, 실제로 47건은
    // 'BAD REQUEST: ' 를 달고 25건은 아무것도 없어 일관성이 없었다.
    const withPrefix = Object.keys(reason.REASON)
        .filter(function (k) { return /^[A-Z_ ]{3,}:/.test(reason.REASON[k].msg); });
    assert.deepStrictEqual(withPrefix, [], '접두어가 남아 있다: ' + withPrefix.join(', '));
});

test('아무도 참조하지 않는 사유가 없다', function () {
    // 501-1 이 그랬다. 코드 리터럴을 전수 조사해 대조한다.
    //
    // **하위 디렉터리도 본다.** mobius/ 최상위만 훑고 있었는데, 커넥션 취득이
    // db_action.js 에서 mobius/db/index.js 로 옮겨가면서 500-5 를 내는 곳이
    // 스캔 범위 밖으로 나갔다. 그러면 살아 있는 사유가 "고아" 로 잡힌다.
    const files = ['app.js'];
    (function walk(rel) {
        for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
            const r = rel + '/' + e.name;
            if (e.isDirectory()) { walk(r); }
            else if (e.name.endsWith('.js') && e.name !== 'reason.js') { files.push(r); }
        }
    })('mobius');
    const used = new Set();
    files.forEach(function (f) {
        let s;
        try { s = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return; }
        (s.match(/'\d{3}-\d+'/g) || []).forEach(function (x) { used.add(x.slice(1, -1)); });
    });
    const orphan = Object.keys(reason.REASON).filter(function (k) { return !used.has(k); });
    assert.deepStrictEqual(orphan, [], '참조되지 않는 사유: ' + orphan.join(', '));
});

// ── dbg / detail 분리 ────────────────────────────────────────────────────

const reply = require('../mobius/http/reply');   // 응답 배출구 — 3단계 구조 개편 4번에 responder 에서 옮겼다

function mockPair() {
    const sent = { headers: {}, status: null, body: null };
    const request = {
        method: 'POST',
        url: '/Mobius',
        query: {},
        // usebodytype 은 넣지 않는다 — 그 필드는 없어졌다(2026-09-03).
        // 대역이 실물에 없는 필드를 들고 있으면, 그것이 쓰이는 것처럼 보인다.
        headers: { 'x-m2m-ri': 'unit', 'accept': 'application/json' }
    };
    const response = {
        header: function (k, v) { sent.headers[k] = v; },
        status: function (s) { sent.status = s; return { end: function (b) { sent.body = b; } }; }
    };
    return { request: request, response: response, sent: sent };
}

test('respond 는 dbg 만 응답 본문에 싣는다', function () {
    const m = mockPair();
    let done = false;
    reply.respond(m.request, m.response, {
        code: rsc.RSC.BAD_REQUEST,
        dbg: '클라이언트에게 보일 문구',
        detail: 'internal_function: 내부 상세'
    }, function () { done = true; });

    assert.ok(done, '콜백이 불려야 한다');
    assert.strictEqual(m.sent.status, 400, 'http 는 카탈로그의 number 를 쓴다');
    assert.strictEqual(m.sent.headers['X-M2M-RSC'], '4000');

    const body = JSON.parse(m.sent.body);
    assert.strictEqual(body['m2m:dbg'], '클라이언트에게 보일 문구');
    assert.ok(m.sent.body.indexOf('internal_function') < 0,
        'detail 이 응답 본문에 새어 나갔다: ' + m.sent.body);
});

test('detail 은 로그로 나간다', function () {
    const m = mockPair();
    const orig = console.error;
    const logged = [];
    console.error = function () { logged.push(Array.prototype.join.call(arguments, ' ')); };
    try {
        reply.respond(m.request, m.response, {
            code: rsc.RSC.INTERNAL_SERVER_ERROR,
            dbg: 'resource could not be created',
            detail: 'create_action: insert failed'
        }, function () {});
    } finally {
        console.error = orig;
    }
    assert.ok(logged.some(function (l) { return l.indexOf('create_action: insert failed') >= 0; }),
        'detail 이 로그에 없다: ' + JSON.stringify(logged));
    assert.ok(logged.some(function (l) { return l.indexOf('INTERNAL_SERVER_ERROR') >= 0; }),
        '로그에 코드 이름이 있어야 한다');
});

test('detail 이 없으면 로그도 남기지 않는다', function () {
    const m = mockPair();
    const orig = console.error;
    const logged = [];
    console.error = function () { logged.push(Array.prototype.join.call(arguments, ' ')); };
    try {
        reply.respond(m.request, m.response,
            { code: rsc.RSC.NOT_FOUND, dbg: 'resource does not exist' }, function () {});
    } finally {
        console.error = orig;
    }
    assert.deepStrictEqual(logged, []);
    assert.strictEqual(m.sent.status, 404);
});

test('내부 식별자가 든 사유가 하나도 없다 (D20)', function () {
    // [parse_to_json] [check_notification] [create_action] [app.use] 같은 것이
    // m2m:dbg 로 클라이언트에 나가고 있었다. detail 로 옮겼다.
    const leaked = Object.keys(reason.REASON)
        .filter(function (k) { return /\[[A-Za-z_.]+\]/.test(reason.REASON[k].msg); });
    assert.deepStrictEqual(leaked, [], '응답 문구에 내부 식별자가 남아 있다: ' + leaked.join(', '));
});

test('detail 은 21건에 붙어 있고 전부 문자열이다', function () {
    const withDetail = Object.keys(reason.REASON).filter(function (k) { return reason.REASON[k].detail; });
    // 404-1 에서 걷어내 8건이 됐고, ACP 가드레일 8건을 더해 16건이다.
    // json 전용 관문(400-64)을 더해 18건이다 — 그 detail 로그가 곧 계측이다.
    // 본문 크기 상한(413-1)을 더해 19건이다 — 이쪽도 계측이다.
    // xml/cbor 를 걷어내며 400-5 / 400-6 이 빠져 17건이 됐다.
    // 상류 형식 불일치(500-7)를 더해 18건이다 — 어느 상대가 규격을
    // 안 지키는지 알아야 하므로 detail 에 실제 형식이 남는다.
    // 지원하지 않는 cty 필터(400-65)를 더해 19건이다 — 누가 아직 그것을
    // 쓰는지 알아야 나중에 되살릴지 판단할 수 있다.
    // 정산기가 받은 결과 객체가 잘못된 500-8 을 더해 20건이다 — 생산자의
    // 프로그래밍 오류라 나면 안 되는 것이고, 났다면 로그로 드러나야 한다.
    // 라우트의 마지막 단계가 넘긴 500-9 를 더해 21건이다 — 같은 까닭이다.
    assert.strictEqual(withDetail.length, 21);
    withDetail.forEach(function (k) {
        assert.strictEqual(typeof reason.REASON[k].detail, 'string', k);
    });
});

test('toLegacyTable 은 detail 을 내보내지 않는다', function () {
    // 옛 형태는 [status, rsc, msg] 3원소다. detail 이 섞이면 안 된다.
    const t = reason.toLegacyTable();
    Object.keys(t).forEach(function (k) { assert.strictEqual(t[k].length, 3, k); });
    assert.strictEqual(t['500-4'][2], 'resource could not be created');
});

// ── 기동 자체 점검 ───────────────────────────────────────────────────────

test('현재 카탈로그는 자체 점검을 통과한다', function () {
    const problems = reason.selfCheck();
    assert.deepStrictEqual(problems, [], problems.join('\n'));
});

test('selfCheck 가 실제로 문제를 잡는다', function () {
    // 점검이 통과만 하고 아무것도 못 잡으면 있으나 마나다. 결함을 넣어 확인한다.
    // 전역 객체를 건드리므로 매번 원복한다.

    // 1) CoAP 매핑 누락
    const savedCoap = rsc.RSC.BAD_REQUEST.coap;
    delete rsc.RSC.BAD_REQUEST.coap;
    assert.ok(reason.selfCheck().some(function (p) { return /coap/.test(p); }),
        'CoAP 매핑 누락을 못 잡는다');
    rsc.RSC.BAD_REQUEST.coap = savedCoap;

    // 2) 중복 문구
    const savedMsg = reason.REASON['400-40'].msg;
    reason.REASON['400-40'].msg = reason.REASON['400-1'].msg;
    assert.ok(reason.selfCheck().some(function (p) { return /같은 문구/.test(p); }),
        '중복 문구를 못 잡는다');
    reason.REASON['400-40'].msg = savedMsg;

    // 3) 접두어 재유입
    const saved1 = reason.REASON['400-1'].msg;
    reason.REASON['400-1'].msg = 'BAD REQUEST: ' + saved1;
    assert.ok(reason.selfCheck().some(function (p) { return /접두어/.test(p); }),
        '접두어를 못 잡는다');
    reason.REASON['400-1'].msg = saved1;

    // 4) 내부 식별자 재유입 (대괄호·괄호 두 형태)
    const saved404 = reason.REASON['404-1'].msg;
    reason.REASON['404-1'].msg = 'resource does not exist (get_target_url)';
    assert.ok(reason.selfCheck().some(function (p) { return /내부 식별자/.test(p); }),
        '괄호 형태 내부 식별자를 못 잡는다');
    reason.REASON['404-1'].msg = '[get_target_url] resource does not exist';
    assert.ok(reason.selfCheck().some(function (p) { return /내부 식별자/.test(p); }),
        '대괄호 형태 내부 식별자를 못 잡는다');
    reason.REASON['404-1'].msg = saved404;

    // 원복 확인 — 뒤 테스트에 오염을 남기면 안 된다
    assert.deepStrictEqual(reason.selfCheck(), []);
});

test('reportSelfCheck 는 문제가 있어도 던지지 않는다', function () {
    // 기동을 막으면 안 된다. 운영 배포에서 서버가 안 뜨는 쪽이 더 위험하다.
    const savedMsg = reason.REASON['400-40'].msg;
    reason.REASON['400-40'].msg = reason.REASON['400-1'].msg;

    const origErr = console.error, origLog = console.log;
    const lines = [];
    console.error = function () { lines.push(Array.prototype.join.call(arguments, ' ')); };
    console.log = function () { lines.push(Array.prototype.join.call(arguments, ' ')); };
    let count;
    try {
        count = reason.reportSelfCheck();          // 던지면 여기서 실패한다
    } finally {
        console.error = origErr;
        console.log = origLog;
        reason.REASON['400-40'].msg = savedMsg;
    }

    assert.ok(count > 0, '문제 건수를 돌려줘야 한다');
    assert.ok(lines.some(function (l) { return /기동은 계속한다/.test(l); }),
        '기동을 계속한다는 것이 로그에 드러나야 한다');
});

// ── detail 은 흔한 사유에 붙이면 안 된다 ─────────────────────────────
//
// reply.respond 는 detail 이 있으면 console.error 를 찍는다(응답 본문에는
// 안 나간다). 정상 운영에서 흔히 나는 사유에 붙이면 평범한 트래픽이 에러
// 로그를 채운다. 404-1("resource does not exist")이 실제로 그랬다 —
// 존재하지 않는 리소스를 조회할 때마다 [NOT_FOUND] get_target_url 이 쌓였다.

test('404-1 에는 detail 이 없다 — 가장 흔한 404 다', function () {
    const r = reason.get('404-1');
    assert.ok(r, '404-1 이 있어야 한다');
    assert.strictEqual(r.detail, undefined,
        '흔한 404 에 detail 을 붙이면 정상 트래픽이 에러 로그를 채운다');
});

test('detail 을 가진 사유는 드물게 나는 것들뿐이다', function () {
    // 새로 detail 을 붙일 때 "이게 흔한 사유인가"를 한 번 더 생각하게 한다.
    // 늘리려면 이 목록에 근거와 함께 추가한다.
    const ALLOWED = [
        '400-7',   // 루트 태그 불일치 — 클라이언트 결함
        '400-19',  // ty 없는 POST 에 알림 본문이 없음
        '400-20',  // Content-Type 누락
        '403-5',   // fanOutPoint 접근 거부
        '403-7',   // aei 중복 등록 (옛 409-6)
        '500-4',   // 리소스 생성 실패 — 드물고 진단이 필요하다
        // ACP 가드레일. msg 가 정적이라 어느 값이 문제인지 응답에 담지 못한다.
        // ACP 를 손대는 요청 자체가 드물어(배포에 ACP 1개) 로그를 채우지 않는다.
        '400-56',  // pv/pvs 가 객체가 아님
        '400-57',  // acop 이 없거나 0~63 밖
        '400-58',  // acor 원소가 문자열이 아님
        '400-59',  // actw 가 scheduleEntry 가 아님
        '400-60',  // acip 에 ipv4 와 ipv6 가 동시에
        '400-61',  // acpi 원소가 문자열이 아님
        '400-62',  // acpi 가 varchar(200) 을 넘김
        '400-63',  // acpi 가 없는 ACP 를 가리킴
        '400-67',  // 탐색이 문장 상한에 걸림 — 드물고 진단이 필요하다 (옛 500-6, 키 접두 교정)
        // json 전용 관문. 여기 detail 이 붙은 이유는 진단이 아니라 **계측**이다 —
        // 요청 경로에 xml/cbor 가 얼마나 오는지 기록이 없어서, 이 로그가
        // 비어 있는 것이 곧 xml/cbor 코드를 지워도 된다는 근거가 된다.
        // 배포의 구독은 이미 ct=xml 이 0건이라 흔하게 날 사유가 아니다.
        '415-1',   // 요청 본문이 xml/cbor (옛 400-64 — 4015/415 로 옮겼다, 2026-12-16)
        // 본문 크기 상한. 여기 detail 이 붙은 이유도 계측이다 — 상한이 지금까지
        // 선언만 되고 한 번도 걸린 적이 없어서, 실제로 얼마나 큰 본문이 오는지
        // 아무도 모른다. 이 로그에 크기가 남는다.
        //
        // 응답 본문(msg)에는 상한값을 적지 않는다. 적으면 "얼마까지 되는지" 를
        // 물어보지 않고 알아낼 수 있게 된다. 로그에만 남긴다.
        '413-1',   // 요청 본문이 상한을 넘음
        // 상류(원격 CSE·AE)가 json 이 아닌 것을 돌려준 경우. 나가는 요청에
        // Accept: application/json 을 붙이므로 규격을 지키는 상대에게는 안 난다.
        '500-7',   // 상류가 흘려보낼 수 없는 본문을 줌
        // 지원하지 않는 cty 필터. 여기 detail 이 붙은 이유도 계측이다 —
        // 배포 access 로그 전체에서 cty 요청이 21건뿐이고 전부 조사용 curl 이라
        // 진짜 클라이언트가 없다고 판단해 뺐다. 그 판단이 맞는지는 이 로그가
        // 계속 비어 있는지로 확인된다. 차면 되살릴 근거가 된다.
        '400-65',  // cty 필터를 씀
        // 정산기(settle.done)가 잘못된 결과 객체를 받았다 — 모르는 rsc 이름이나
        // shape, 또는 본문 조립이 던짐. 클라이언트가 만들 수 있는 사유가 아니라
        // **생산자(resource.js 등)의 프로그래밍 오류**라 정상 운영에서는 0건이어야
        // 한다. 던지면 커넥션 반납을 못 하고 backstop 이 워커를 죽이므로 500 으로
        // 가두되, 무엇이 틀렸는지는 [settle] 로그와 이 detail 로 남긴다.
        '500-8',   // settle.done 이 받은 out 이 잘못됨
        // 라우트의 단계 배열을 잘못 짰다(mobius/http/step_runner.js) — 500-8 과 같은 프로그래밍 오류다.
        '500-9'    // 마지막 단계가 응답하지 않고 넘김
    ];
    const withDetail = Object.keys(reason.REASON)
        .filter(function (k) { return reason.REASON[k].detail != null; });
    assert.deepStrictEqual(withDetail.sort(), ALLOWED.slice().sort());
});

test('detail 은 응답 본문에 나가지 않는다', function () {
    // 내부 함수명이 클라이언트로 새면 안 된다. 로그 전용이다.
    const t = reason.toLegacyTable();
    Object.keys(reason.REASON).forEach(function (k) {
        const r = reason.REASON[k];
        if (r.detail == null) { return; }
        assert.ok(t[k][2].indexOf(r.detail) < 0,
            k + ' 의 detail 이 응답 문구에 섞였다: ' + t[k][2]);
    });
});
