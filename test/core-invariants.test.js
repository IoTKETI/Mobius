'use strict';
// 코어 전체를 훑는 부재 불변식 (요청 흐름 남은 일 §7.3).
//
// 이 저장소의 소스 감시 시험 대부분은 파일 목록을 손으로 적는다. 그 시험들은 "그 자리"
// 를 정확히 지키지만, 같은 코드가 목록 밖 파일로 옮겨 가면 조용히 통과한다 — 예컨대
// cache_resource_url 이 mobius/cnt.js 에서 되살아나면 test/no-resource-cache 는 모른다.
//
// 여기서는 그 시험들이 지키는 것 중 **어느 파일에서든 있어서는 안 되는** 것만 골라,
// 추적되는 실행 파일 전체(test/lib/sources.js)를 훑는다. 원래 시험은 그대로 둔다 —
// 자리와 근거는 거기에 있고, 여기는 목록 밖을 막는 그물이다. 새 불변식은 아래 표에
// 한 줄 더한다. `allow` 는 그 패턴이 정당하게 있는 파일이다 — 다른 파일에 나타나면
// 검토 대상이다.
//
// 변이로 증명한다(scratchpad mutate-invariants): 패턴을 원래 목록 **밖** 파일에 심으면
// 원래 시험은 통과하고 이 시험이 잡는다.

const test = require('node:test');
const assert = require('node:assert');
const sources = require('./lib/sources');

const INVARIANTS = [
    // ── 되살아나면 안 되는 것 (지운 결정) ─────────────────────────────────
    { name: '워커별 리소스 캐시 (cache_resource_url · invalidate(request.url)) — test/no-resource-cache',
      re: /cache_resource_url|invalidate\(request\.url\)/ },
    { name: 'security.check 결과 캐시 (cache_security_check) — test/settle-helper',
      re: /cache_security_check/ },
    { name: 'AE 알림 중계 (check_ae_notify · notify_http · settle.raw(\'ae notify\')) — test/removed-paths',
      re: /check_ae_notify|notify_http|settle\.raw\('ae notify'/ },
    { name: 'WS 알림 (request_noti_ws · websocket 라이브러리) — test/removed-paths',
      re: /request_noti_ws|require\(['"]websocket['"]\)|WebSocketClient/ },
    { name: '옛 sri 생성기 (시각 + Math.random 세 자리) — test/short-ri',
      re: /YYYYMMDDHHmmssSSS'\)\s*\+\s*\(Math\.random\(\)/ },
    { name: '보조 포트 전역 (use_sgn_man_port · use_hit_man_port) — test/remaining-56',
      re: /use_sgn_man_port|use_hit_man_port/ },
    { name: '옛 MySQL 드라이버 require(\'mysql\') — test/db-mysql2-contract',
      re: /require\(['"]mysql['"]\)/, scope: 'all' },
    { name: '만료 삭제를 워커에서 스케줄 (setInterval(del_expired_resource) — test/expiry',
      re: /setInterval\s*\(\s*del_expired_resource/ },
    { name: 'morgan(\'combined\') 접근 로그 형식 — test/request-log-volume',
      re: /morgan\(\s*'combined'/ },
    { name: '요청마다 도는 계측 console.time(\'select_latest — test/request-log-volume',
      re: /console\.time\(\s*'select_latest/ },
    { name: 'MQTT 끊긴 동안 쌓기 (queueQoSZero: true) — test/sgn-connection',
      re: /queueQoSZero\s*:\s*true/ },
    { name: '서버가 실행 인자를 읽음 (process.argv) — 백엔드도 conf.json 의 db 하나로 고른다 (사용자 결정 2026-11-30, test/conf-load)',
      re: /process\.argv/, scope: 'runtime' },
    { name: '콘솔 비밀번호 키(adminPassword) — 계정이 대신한다', re: /adminPassword/, scope: 'runtime' },
    { name: 'npm ip · merge (Dependabot CVE-2024-29415 · CVE-2020-28499, 2026-11-30 에 뺐다) — test/removed-paths',
      re: /require\(['"](ip|merge)['"]\)/, scope: 'all' },
    { name: '부모-자식 et 엮기 (select_child_et_later · 400-81) — et 는 관리 콘솔 정책 (사용자 결정 2026-12-17, test/release3-common)',
      re: /select_child_et_later|'400-81'/ },
    { name: '생성자 ACP 통과 (creator_bypasses · decided_by: \'creator\') — ACP 가 걸리면 ACP 만 본다 (사용자 결정 2026-12-18, test/acp-field-policy)',
      re: /creator_bypasses|decided_by\s*:\s*'creator'/, scope: 'runtime' },
    { name: '콘솔 자동 기동 스위치(adminAutoStart) — 관리 프로세스는 늘 뜬다',
      re: /admin_child|admin_auto_start|adminAutoStart/, scope: 'runtime' },
    { name: '클라이언트 IP 를 요청 헤더 remoteaddress 에서 읽음 (use_ra) — 아무나 IP 를 적어 acip 를 통과한다 (2026-12-23, test/acp-field-policy)',
      re: /remoteaddress|use_ra/, scope: 'runtime' },
    { name: '숨은 cin 정리(cin_window.purge)를 요청 경로에서 부름 — 주기 스윕만 지운다 (2026-12-24, test/cin-hide)',
      re: /cin_window['"]?\)?\.purge\(/, scope: 'runtime', allow: ['mobius/sql/counters.js'] },
    { name: '경로로 자손을 지우는 배경 정리 (delete_descendants · delete_lookup(conn, pi_list) · search_parents_lookup_all) — 같은 이름으로 다시 만든 것까지 지웠다 (2027-01-02, test/trash-delete)',
      re: /delete_descendants|\bdelete_lookup\(|delete_lookup_action|search_parents_lookup_all/, scope: 'runtime' },
    { name: '객체의 hasOwnProperty 를 바로 부름 — 보낸 값에 그 이름이 있으면 워커가 죽는다. Object.prototype.hasOwnProperty.call 로 (2026-12-30, test/shadowed-names)',
      re: /\.hasOwnProperty\(/, scope: 'runtime' },

    // ── 값이 오면 안 되는 곳 (보안·계약) ─────────────────────────────────
    { name: '생성자(cr)를 요청 본문에서 받음 — test/creator-assignment · body-insert-table',
      re: /\.cr\s*=\s*body_Obj|body_Obj\[rootnm\]\.cr\b/ },
    { name: 'acpi 에 LIKE (5,740만 행 풀스캔) — test/acp-refs',
      re: /acpi'?\s*,\s*'like|like.{0,10}%.{0,10}acpi/i, scope: 'runtime' },
    { name: '상대에게 클라이언트 헤더를 통째로 넘김 (headers: request.headers) — test/relay-headers',
      re: /^\s*headers:\s*request\.headers\s*,?\s*$/ },
    { name: '상류 Content-Type 을 그대로 흘림 — test/relay-headers',
      re: /response\.(setHeader|header)\('Content-Type',\s*res\.headers/ },
    { name: '알림 모듈이 요청 커넥션을 씀 (request.db_connection) — test/sgn-connection',
      re: /request\.db_connection/, only: /^mobius\/(sgn|sgn_man|sub_source|nu_resolve|sub_entry)\.js$/ },

    // ── 한 곳에만 있어야 하는 것 (단일 진실원) ───────────────────────────
    { name: '리소스 타입 표 본체 (var typeRsrc = {) 는 shape.js 에만 — test/shape',
      re: /var typeRsrc\s*=\s*\{/, allow: ['mobius/shape.js'] },
    { name: 'moduleclass 접두 문자열은 shape.js 에만 — test/shape',
      re: /org\.onem2m\.home\.moduleclass/, allow: ['mobius/shape.js'] },
    { name: 'typeRsrc 순회로 ty 를 정하는 것은 type_resolver 에만 — test/type-resolver',
      re: /for \(var key in responder\.typeRsrc\)/, allow: ['mobius/type_resolver.js'] },
    // reply.js 는 rt=2 의 확인 응답(1002/202, reply.ack) 하나다 — 정산 전에 따로 나가는 두 번째 응답이라 settle 을
    // 거칠 수 없다(정산기는 한 번만 보내고 그 자리에서 커넥션을 반납한다). 결과는 settle 을 거친다(Release 3 3단계).
    // 둘 다 HTTP 바인딩(mobius/http/)이다 — 확인 응답은 3단계 구조 개편 4번에 nonblocking.js 에서 옮겼다(코어는 응답 객체를 모른다)
    { name: '성공 응답의 배출구 respond({status:) 는 settle.js 에만(rt=2 확인 응답은 reply.js 의 ack) — test/responder-exit',
      re: /respond\([^)]*\{\s*status:/, allow: ['mobius/http/settle.js', 'mobius/http/reply.js'] },
    { name: 'global.usedb / global.usespid 를 세우는 것은 conf_load 에만 — test/conf-load',
      re: /global\.(usedb|usespid)\s*=/, allow: ['mobius/conf_load.js'] },
    { name: 'shortid 는 요청 id(rqi · lease id) 용으로만 — 리소스 id 는 short_ri (test/short-ri)',
      re: /shortid'\)\.generate\(\)/, allow: ['mobius/grp.js', 'mobius/sgn.js', 'mobius/sql/counters.js', 'mobius/sql/expiry.js'] },
    { name: 'MQTT 연결(mqtt.connect)은 sgn_man.js 의 start_mqtt 에만 — 마스터가 브로커에 붙지 않게 (test/sgn-mqtt-worker-only)',
      re: /mqtt\.connect\(/, allow: ['mobius/sgn_man.js'] },
    { name: 'process.exit 는 진입점(app.js · mobius.js · 자식 프로세스의 jobs_process.js · manage/server.js)에만 — 모듈이 exit 하면 시험 러너가 죽는다 (test/conf-load)',
      re: /process\.exit\(/, allow: ['app.js', 'mobius.js', 'mobius/jobs_process.js', 'mobius/manage/server.js'] },
    { name: 'ACP 평가기를 따로 뺀 파일 (acp_eval) 없음 — test/acp-field-policy',
      re: /acp_eval/, scope: 'runtime' },
    // sql_action.js 가 읽기 전에 하위 파일 캐시를 지운다 — 하위 파일을 직접 require 하면 같은 파일이 두 벌 뜬다
    { name: 'mobius/sql/<영역> 을 직접 require — 언제나 sql_action 을 거친다 (test/sql-split)',
      re: /require\(\s*['"][^'"]*\bsql\/[a-z_]+(\.js)?['"]\s*\)/, scope: 'runtime' }
];

INVARIANTS.forEach(function (inv) {
    test(inv.name, function () {
        const hits = sources.grep(inv.re, { scope: inv.scope, allow: inv.allow })
            .filter((h) => !inv.only || inv.only.test(h.file));
        assert.deepStrictEqual(hits.map((h) => h.file + ':' + h.line + '  ' + h.text), [],
            '목록 밖에서 되살아났다 — 원래 시험은 이 파일을 모른다');
    });
});

test('불변식 표 자체의 건강 — 범위마다 파일이 있고, allow 는 실재하는 파일이다', function () {
    assert.ok(sources.files('core').length >= 40, 'core 파일이 ' + sources.files('core').length + '개뿐이다');
    assert.ok(sources.files('runtime').length > sources.files('core').length);
    assert.ok(sources.files('all').length > sources.files('runtime').length);
    const known = new Set(sources.files('all'));
    INVARIANTS.forEach((inv) => (inv.allow || []).forEach((f) => {
        assert.ok(known.has(f), inv.name + ' 의 allow "' + f + '" 가 추적되는 파일이 아니다 — 옮겨졌거나 지워졌다');
    }));
    // allow 에 적은 파일에는 그 패턴이 실제로 있어야 한다 — 없으면 allow 가 낡은 것이다
    INVARIANTS.forEach((inv) => (inv.allow || []).forEach((f) => {
        if (!known.has(f)) { return; }
        assert.ok(inv.re.test(sources.code(f)), inv.name + ' — allow 의 ' + f + ' 에 패턴이 없다. allow 를 지워라');
    }));
});
