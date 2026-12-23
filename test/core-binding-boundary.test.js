'use strict';
// 코어와 HTTP 바인딩의 경계 — 코어는 응답 객체를 모른다(3단계 구조 개편 4번, 2026-12-24).
//
// 코어(resource · 타입 빌더 · security · fopt · nonblocking · responder 의 본문 모양 …)는 연산 결과(out)와
// 사유 코드만 올린다. 그것을 HTTP 로 내는 것(헤더 · 상태 · 본문)은 mobius/http/ 의 정산기(settle.js)와
// 배출구(reply.js)다. 생성의 Content-Location 과 discovery 의 X-M2M-CTS · CTO · Partial-Scope 도 코어가
// 응답에 직접 걸지 않고 결과 필드(location · cnst · cnot · partial_scope)로 올린다 — 정산기의 out_headers 가
// 헤더로 바꾸고(test/settle-done), rt=2 면 배출구가 request.deliver 로 넘겨 m2m:rsp 의 cnst · cnot 가 된다
// (test/release3-common).
//
// 예전에는 코어 함수가 모두 (request, response, …) 를 받아 그대로 아래로 넘겼다 — 응답에 쓰는 자리는 셋뿐이었는데
// 마흔 곳이 넘는 시그니처가 Express 응답 객체를 들고 다녔다. 다른 바인딩(MQTT 로 CRUD 받기 같은)을 붙이려면
// 가짜 응답 객체를 만들어 넘겨야 했다 — rt=2 가 실제로 그렇게 했다(대역 응답 sink).
//
// 범위는 mobius/ 아래 추적 파일 중 mobius/http/(바인딩)와 mobius/manage/(관리 프로세스 — 따로 띄우는 웹
// 서버다)를 뺀 전부다. 목록이 아니라 트리로 훑는다(test/lib/sources.js) — 코어 코드가 목록 밖 파일로 옮겨 가도
// 잡힌다.

const test = require('node:test');
const assert = require('node:assert');
const sources = require('./lib/sources');

// mobius/body.js 하나는 예외다. collect() 는 Express 미들웨어(요청 본문 상한을 넘으면 413 을 직접 낸다)라
// 바인딩이지만, read() 는 나가는 요청의 응답 본문을 모으는 데도 쓰여(sgn_man · fanout · forward_csr) 코어 자리에
// 남겼다. 이 목록은 늘리지 않는다.
const ALLOW = ['mobius/body.js'];

function core_files() {
    return sources.files('core').filter((f) => f.startsWith('mobius/') &&
        !f.startsWith('mobius/http/') && !f.startsWith('mobius/manage/'));
}

// 문자열 리터럴은 걷어낸다 — 사유 문구("response did not come from fanOutPoint")나 나가는 요청의
// req.on('response', …) 처럼 낱말로만 나오는 것은 응답 객체가 아니다.
function strip_strings(line) {
    return line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
}

function hits(re) {
    const out = [];
    core_files().forEach((f) => {
        if (ALLOW.indexOf(f) >= 0) { return; }
        sources.code(f).split('\n').forEach((l, i) => {
            if (re.test(strip_strings(l))) { out.push(f + ':' + (i + 1) + '  ' + l.trim().slice(0, 120)); }
        });
    });
    return out;
}

test('범위가 비어 있지 않다 — 코어 파일을 실제로 훑는다', function () {
    const files = core_files();
    ['mobius/resource.js', 'mobius/security.js', 'mobius/fopt.js', 'mobius/nonblocking.js',
     'mobius/responder.js', 'mobius/ae.js', 'mobius/disable_retrieval.js'].forEach((f) => {
        assert.ok(files.indexOf(f) >= 0, f + ' 가 범위에 없다 — 이 시험의 전제가 바뀌었다');
    });
    assert.strictEqual(files.indexOf('mobius/http/settle.js'), -1);
    assert.strictEqual(files.indexOf('mobius/http/reply.js'), -1);
    ALLOW.forEach((f) => assert.ok(files.indexOf(f) >= 0, '예외 ' + f + ' 가 추적되는 코어 파일이 아니다 — 목록에서 지울 것'));
});

test('코어는 응답 객체를 받지도 넘기지도 않는다 — response 라는 이름이 없다', function () {
    const bad = hits(/\bresponse\b/);
    assert.deepStrictEqual(bad, [],
        '코어가 응답 객체를 다시 다룬다:\n  ' + bad.join('\n  ') +
        '\n  응답에 걸 것은 결과(out)의 필드로 올리고 mobius/http/settle.js 의 out_headers 에서 헤더로 바꿀 것');
});

test('코어는 HTTP 바인딩(mobius/http/)을 require 하지 않는다', function () {
    // 경로는 문자열이라 hits() 의 strip_strings 가 걷어낸다 — 여기서는 원문 줄을 본다
    const bad = [];
    core_files().forEach((f) => {
        if (ALLOW.indexOf(f) >= 0) { return; }
        sources.code(f).split('\n').forEach((l, i) => {
            if (/require\(\s*['"`](\.\.?\/)+http\//.test(l)) { bad.push(f + ':' + (i + 1) + '  ' + l.trim()); }
        });
    });
    assert.deepStrictEqual(bad, [],
        '코어가 바인딩을 부른다 — 의존은 바인딩 → 코어 한 방향이다:\n  ' + bad.join('\n  '));
});

// 4번 2단계(2026-12-24) — 요청도 바인딩이 만든 일반 객체다(mobius/http/routes.js 의 plain_request). 코어가 Express
// 요청에서 읽던 것은 소켓 주소 하나(security.js 의 acip — request.connection.remoteAddress)였고, 이제 바인딩이
// remote_address 로 넘긴다. 단계 · 정산기가 일반 객체를 받는지는 test/route-steps 가 동작으로 본다.
test('코어는 요청의 소켓 · 스트림 · Express 도움 함수를 보지 않는다', function () {
    const bad = hits(/\brequest\.(connection|socket|ip|ips|originalUrl|baseUrl|params|path|protocol|hostname|secure|get|header|is|accepts|on|once|removeListener|pipe|destroy|resume|pause|httpVersion|rawHeaders)\b/);
    assert.deepStrictEqual(bad, [],
        '코어가 Express 요청에만 있는 것을 읽는다:\n  ' + bad.join('\n  ') +
        '\n  필요한 값은 바인딩(mobius/http/routes.js 의 plain_request)이 일반 객체에 옮겨 넘길 것');
});

// 4번 3단계(2026-12-24) — 코어는 요청의 뜻을 프리미티브 이름으로 읽는다: op(1 생성 · 2 조회 · 3 갱신 · 4 삭제) · to(대상 ri) ·
// fr(From) · rqi · ty · pc(본문) 와 rtu(X-M2M-RTU) · nm(X-M2M-NM). 그 값은 바인딩이 세운다 — op 는 plain_request, fr · rqi · rtu · nm 은
// 헤더 검사(check_xm2m_headers)가 기본값(From 'S')을 채운 뒤, to 는 대상 조회 뒤(target_step), pc 는 본문 해석(parse_body_format).
// 코어끼리 넘기던 값(rootnm · 부모 mbs)도 요청 헤더가 아니라 요청 객체에 둔다 — 헤더에 두면 팬아웃이 멤버 요청에 그대로 실었고,
// 클라이언트가 같은 이름의 헤더를 보내 끼어들 수 있었다.
//
// 예외는 팬아웃의 멤버 요청 하나(fanout.js 의 request_to_member)다 — 받은 HTTP 요청을 멤버에게 그대로 옮긴다(원래 헤더 ·
// /fopt 뒤의 주소와 쿼리 · 메서드, HEAD 도 HEAD 로). 다른 바인딩을 붙이면 이 자리가 프리미티브로 멤버 요청을 만들어야 한다.
// 쿼리 파라미터(rcn · fu · lim · drt · rt …)는 request.query 에 그대로 둔다 — oneM2M 의 짧은 이름이 곧 키다.
test('코어는 HTTP 모양의 요청 필드(headers · url · method · bodyObj)를 읽지 않는다 — 프리미티브 이름으로 읽는다', function () {
    const relay = sources.code('mobius/fanout.js');
    const start = relay.indexOf('function request_to_member(');
    const end = relay.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, 'fanout.js 의 request_to_member 를 못 찾았다 — 예외의 자리가 바뀌었다');
    const in_relay = relay.slice(start, end).split('\n').length;
    const relay_from = relay.slice(0, start).split('\n').length;   // request_to_member 가 시작하는 줄

    const bad = [];
    const relay_hits = [];
    core_files().forEach((f) => {
        if (ALLOW.indexOf(f) >= 0) { return; }
        sources.code(f).split('\n').forEach((l, i) => {
            const s = strip_strings(l);
            const re = /\brequest\.(headers|url|method|bodyObj)\b/g;
            let m;
            while ((m = re.exec(s))) {
                const line = i + 1;
                if (f === 'mobius/fanout.js' && line >= relay_from && line < relay_from + in_relay) { relay_hits.push(m[1]); continue; }
                bad.push(f + ':' + line + '  ' + l.trim().slice(0, 120));
            }
        });
    });
    assert.deepStrictEqual(bad, [],
        '코어가 HTTP 모양의 요청 필드를 읽는다:\n  ' + bad.join('\n  ') +
        '\n  op · to · fr · rqi · ty · pc · rtu · nm 으로 읽고, 코어끼리 넘기는 값은 요청 객체에 둘 것(request.rootnm 처럼)');
    assert.deepStrictEqual(relay_hits.sort(), ['headers', 'method', 'url'], '팬아웃의 멤버 요청이 옮기는 것이 바뀌었다');
});

test('rt=2 의 대역 응답(sink)이 되살아나지 않는다', function () {
    // 코어가 응답 객체를 들고 다니던 때, rt=2 는 연산에 가짜 응답을 넘겨 discovery 가 거는 헤더를 받아 냈다.
    // 이제 결과 필드로 올라오므로 대역이 필요 없다 — 되살아나면 코어가 다시 응답 객체를 기대하는 것이다.
    const src = sources.code('mobius/nonblocking.js');
    assert.strictEqual(/\bsink\b/.test(src), false, 'nonblocking.js 에 대역 응답이 되살아났다');
    assert.ok(/exports\.accept = function \(request, run, deps\)/.test(src), 'accept 의 시그니처가 바뀌었다');
});
