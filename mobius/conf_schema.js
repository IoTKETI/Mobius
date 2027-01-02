'use strict';
// conf.json 의 설정 표. **관리 콘솔의 설정 화면이 이 표를 보고 화면을 그린다.**
//
// 왜 필요한가: mobius.js 가 conf 를 스무 곳 가까이 흩어져 읽는데, 어디에도
// "어떤 키가 있고, 무슨 값이 유효하고, 언제 반영되는가" 가 적혀 있지 않다.
// 그러면 화면을 그리는 쪽은 코드를 읽어 추측하는 수밖에 없고, 추측은 갈라진다.
//
// 이 표는 손으로 적은 목록이다. 손으로 적은 목록은 갈라진다 — 그래서
// test/conf-schema.test.js 가 mobius.js 가 실제로 읽는 키와 이 표를 대조한다.
// mobius.js 에 conf.무엇 이 새로 생기면 그 테스트가 먼저 걸린다.
//
// ── apply: 언제 반영되는가 ───────────────────────────────────────────────
//
//   'runtime'  요청마다 global 을 읽는다. 값만 바꾸면 즉시 먹는다.
//   'reload'   모듈이 값을 자기 안에 캐시한다. 값을 바꾼 뒤 그 모듈의
//              재설정 함수를 불러야 한다. **global 만 바꾸면 아무 일도 안 난다.**
//   'restart'  기동 시 한 번 읽는다. Mobius 를 다시 띄워야 한다.
//
// 이 구분이 화면에서 가장 중요하다. 'reload' 를 '즉시' 로 표시하면 관리자가
// 관찰 모드를 껐다고 믿고 넘어간다.
//
// ── 워커마다 값이 다를 수 있다 ───────────────────────────────────────────
//
// 배포는 워커 25개 클러스터이고 워커마다 이 파일을 따로 읽는다. backstop 이
// 예외에서 워커를 죽이면 cluster 가 다시 띄우는데, 그 워커만 새 conf 를 읽는다.
// 그래서 **"지금 적용된 값" 은 단일 값이 아니라 분포다.** 화면이 하나만
// 보여 주면 거짓말이 된다.

// 값의 유효성. valid 가 배열이면 그중 하나, 함수면 그 함수가 판정한다.
// 유효값이 실행 중에 정해지는 것(db 의 백엔드 목록)은 함수로 둔다.
var latch = require('./latch');

var SCHEMA = {
    // ── 노출: 운영 정책 ──────────────────────────────────────────────
    acpObserveMode: {
        group: '권한',
        type: 'enum', valid: ['off', 'observe'], dflt: 'off',
        apply: 'reload', reloadWith: 'acp_observe.configure',
        label: 'ACP 관찰 모드',
        help: 'observe 로 두면 **ACP 거부가 허용으로 나간다.** 잠그기 전에 무엇이 ' +
              '막힐지 보기 위한 것이고, 켠 채로 두면 ACP 가 무력해진다.'
    },
    acpDenyLog: {
        group: '권한',
        type: 'enum', valid: ['off', 'sample', 'all'], dflt: 'sample',
        apply: 'reload', reloadWith: 'acp_observe.configure',
        label: 'ACP 거부 로그',
        help: 'all 은 거부마다 한 줄이다. 거부가 많으면 로그가 밀린다.'
    },
    acpDenyLogRate: {
        group: '권한',
        type: 'number', min: 0, integer: true, dflt: 5,
        apply: 'reload', reloadWith: 'acp_observe.configure',
        label: 'ACP 거부 로그 초당 상한',
        help: "acpDenyLog 가 'sample' 일 때만 쓴다."
    },
    acpiAttachPolicy: {
        group: '권한',
        type: 'enum', valid: ['open', 'creator'], dflt: 'creator',
        apply: 'runtime',
        label: 'acpi 최초 부착 권한',
        help: 'ACP 가 안 걸린 리소스에 누가 처음 acpi 를 붙일 수 있는가. creator = 생성자와 수퍼유저만. ' +
              'open 이면 아무 Originator 나 남의 리소스에 자기 ACP 를 붙여 생성자를 내보낼 수 있다 — ' +
              'ACP 가 걸리면 생성자도 그 ACP 에 적혀야 통과하므로, 되돌릴 수 있는 것은 수퍼유저뿐이다.'
    },
    acpAudit: {
        group: '권한',
        type: 'enum', valid: ['on', 'off'], dflt: 'on',
        apply: 'runtime',
        label: 'ACP 변경 이력',
        help: 'acp 테이블에 cr 컬럼이 없어 "누가 만들었는가" 를 답할 다른 근거가 없다.'
    },
    acpDiscoveryFilter: {
        group: '권한',
        type: 'enum', valid: ['on', 'off'], dflt: 'on',
        apply: 'runtime',
        label: 'discovery ACP 필터',
        help: '끄면 잠근 컨테이너의 **경로가 상위 탐색 결과에 그대로 나온다** ' +
              '(이름·구조·CIN 개수·생성 시각). 관리자는 잠갔다고 생각하는데 아니다.'
    },
    defaultAccessPolicy: {
        group: '권한',
        type: 'enum', valid: ['disable', 'enable'], dflt: 'disable',
        apply: 'runtime',
        label: 'acpi 없는 리소스의 기본 정책',
        help: "이름과 달리 'ACP 를 쓰느냐' 가 아니다. disable = 생성·조회·탐색은 " +
              '누구나 / 수정·삭제는 생성자만. enable = 전부 생성자만.'
    },
    purgeSweepMs: {
        group: '저장소',
        type: 'number', integer: true, dflt: 10000,
        // 1초 미만은 받지 않는다. 찾는 질의는 넘은 컨테이너만 읽어(027) 부담이 아니지만,
        // 더 짧게 잡을 이유도 없고 오타로 10 을 넣으면 초당 100회가 된다.
        valid: function (v) { return v >= 1000; },
        validHint: '1000 이상 (ms)',
        apply: 'restart',
        label: '보존 정책 스윕 주기(ms)',
        help: '이 값이 곧 **한도를 얼마나 넘겨도 되는가** 다. mni/mbs 를 넘긴 ' +
              '컨테이너를 찾아 오래된 자식을 지우는 주기이고, 주기 작업 프로세스 하나에서만 돈다. ' +
              '찾는 질의는 한도를 넘긴 컨테이너만 읽는다(idx_cnt_over_limit).'
    },
    trashDays: {
        group: '저장소',
        type: 'number', integer: true, dflt: 7,
        valid: function (v) { return v >= 0 && v <= 3650; },
        validHint: '0~3650 (일)',
        apply: 'restart',
        label: '휴지통 보관 기간(일)',
        help: '지운 리소스를 휴지통에 두는 날 수. 그동안 관리자가 콘솔에서 되돌릴 수 있고, 지나면 주기 작업이 실제로 지운다. ' +
              '0 이면 다음 주기 작업이 바로 지운다. 바꾼 값은 그 뒤에 지우는 것부터 쓴다.'
    },
    latchStaleMs: {
        group: '저장소',
        type: 'number', integer: true, dflt: 900000,
        // 0 은 "감시 끔" 이다. 하한은 mobius/latch.js 의 MIN_STALE_MS — 정상 진전 간격보다 짧으면 멀쩡한 프로세스를 끝낸다.
        valid: function (v) { return v === 0 || v >= latch.MIN_STALE_MS; },
        validHint: '0(감시를 끈다) 또는 ' + latch.MIN_STALE_MS + ' 이상 (ms)',
        apply: 'runtime',
        label: '주기 작업 정지 판정 임계(ms)',
        help: '주기 작업 둘(보존 정책 스윕 · 카운터 정합)이 이 시간 동안 ' +
              '**진전이 없으면** 로그로 알리고 그 프로세스를 끝낸다. 마스터가 곧바로 새로 띄우고, 요청 ' +
              '처리에는 영향이 없다. 재는 것은 한 바퀴 길이가 아니라 ' +
              '마지막 진전으로부터의 시간이다 — 한 바퀴는 데이터에 달려 몇 시간이 ' +
              '될 수 있어 임계값을 정할 수 없기 때문이다. 정상 진전 간격은 정합 ' +
              '쪽이 조각 30초 + 마지막 집계 5초 + 대기 60초 = 약 100초, 스윕 쪽은 ' +
              '컨테이너 하나 단위라 그보다 짧다. 기본 15분은 9배 여유다. ' +
              '**읽는 것은 주기 작업 프로세스뿐이다.**'
    },
    outboundTimeoutMs: {
        group: '요청 처리',
        type: 'number', dflt: 0,
        // 0 은 "지정 안 함"(mobius/outbound.js 의 기본 10초를 쓴다) 이다.
        // 그 외에는 하한을 둔다 — 낮추면 **정상 알림이 실패로 기록되기 시작한다.**
        valid: function (v) { return v === 0 || v >= 3000; },
        validHint: '0(기본값 사용) 이거나 3000 이상',
        apply: 'restart',
        label: '나가는 요청 응답 대기 한도(ms)',
        help: '알림·팬아웃·CSR 포워딩이 상대를 기다리는 한도. 이 값이 없으면 ' +
              '느린 상대 하나가 DB 풀 커넥션을 영구 점유한다.'
    },
    maxBodyBytes: {
        group: '요청 처리',
        // 바이트 수라 정수여야 한다. 화면이 MB 로 받아 환산하는데, 소수 MB 를
        // 그대로 곱하면 4194304.5 같은 값이 파일에 남는다.
        type: 'number', integer: true, dflt: 10 * 1024 * 1024,
        // 하한은 감이 아니라 실측이다. 배포 DB 의 cin.con 을 키 공간 양끝에서
        // 400만 행 표본했다:
        //
        //     뒤쪽 200만   평균 1,285 B   최대 4,058,640 B
        //     앞쪽 200만   평균 6,889 B   최대 2,311,121 B
        //
        // **최대 실측치가 4,058,640 바이트**다. 그보다 낮게 잡으면
        // /Mobius/plat4_1/img 같은 컨테이너의 정상 쓰기가 그 순간부터 413 이
        // 된다 — 1MB 넘는 것은 전부 base64 JPEG 이었다.
        //
        // 0 을 받지 않는 이유: mobius.js 가 `> 0` 으로 거르므로 0 을 넣으면
        // 조용히 기본값 10MB 로 간다. 관리자는 "상한을 껐다" 고 믿는데 실제로는
        // 걸려 있는 상태다. 그 착각이 바로 지금까지의 문제였다 —
        // bodyParser 의 5mb 가 8년간 매칭되지 않아 죽어 있었고 아무도 몰랐다.
        //
        // 상한 100MB 는 **실측 근거가 없다.** 배포 메모리 여유를 재 본 적이
        // 없다. 워커 하나가 요청 하나에 쓸 수 있는 메모리이므로 동시 요청수만큼
        // 곱해진다는 것만 근거다. 실측이 나오면 이 숫자를 고칠 것.
        valid: function (v) { return v >= 4 * 1024 * 1024 && v <= 100 * 1024 * 1024; },
        validHint: '4194304(4MB) 이상 104857600(100MB) 이하. ' +
                   '배포 실측 최대 본문이 4,058,640 B 라 그보다 커야 한다',
        apply: 'runtime',
        label: '요청 본문 최대 크기(바이트)',
        help: '넘으면 본문을 다 받기 전에 413 으로 끊는다. cin.con 은 MySQL 에서 ' +
              'longtext 라 DB 는 상한 역할을 못 한다 — 여기가 유일한 방어선이다. ' +
              '값을 내려서 정상 쓰기가 막히면 [body_limit] 로그에 크기가 남는다.'
    },
    retentionPolicies: {
        group: '저장소',
        type: 'array', dflt: [],
        apply: 'restart', readOnly: true,
        label: '컨테이너 보관 정책',
        help: '규칙 배열이라 단순 필드가 아니다. 형식은 mobius/cnt.js 상단 주석 참고. ' +
              '지금은 보여 주기만 한다.'
    },
    db: {
        group: '저장소',
        type: 'enum', dflt: 'sqlite',
        tier: 'user',
        // 유효값을 하드코딩하지 않는다. 어댑터 파일(mobius/db/<이름>.js)을 두면
        // 이 목록이 자동으로 늘어난다 — 화면 선택지도 같이 늘어난다.
        valid: function () { return require('./db').backends(); },
        apply: 'restart',
        label: '데이터베이스',
        help: '어댑터는 mobius/db/<이름>.js 다. 파일을 두면 목록에 나타난다.'
    },

    dbConnectionLimit: {
        group: '저장소',
        type: 'number', integer: true, dflt: 25,
        // 1 미만은 아무 요청도 못 받는다. 상한은 서버의 max_connections 와
        // 프로세스 수로 정해지므로 화면이 계산해서 보여 줘야 한다(아래 help).
        valid: function (v) { return v >= 1 && v <= 500; },
        validHint: '1 ~ 500',
        apply: 'restart',
        label: 'DB 커넥션 풀 크기 (프로세스당)',
        help: '**풀은 프로세스마다 하나씩 생긴다.** 배포는 워커 24 + 마스터 1 = 25 이므로 ' +
              '앱이 요구할 수 있는 총량은 이 값 x 25 다. ' +
              '실측 Max_used_connections 는 59 다 — 실제로는 근처도 안 간다. ' +
              '요청 하나가 최대 2개를 쥘 수 있다(본 처리 + 알림. hit 집계는 워커가 주기마다 한 번 쓴다). ' +
              '**MySQL 의 max_connections 는 이 값에서 따라온다** — 재기동 때 모자라면 ' +
              'Mobius 가 바닥까지 올린다(올리기만 한다. 이미 크면 안 건드린다).',
        // 화면이 입력값에 따라 "-> max_connections 최소 N 필요" 를 같이 그리라고
        // 주는 재료다. 계산식을 화면에 적으면 서버가 실제로 거는 값과 갈린다 —
        // 그래서 숫자만 넘기고 식은 mobius/pool_sizing.js 하나에 둔다.
        //
        // 화면 계산: ceil(v * processes * slack / roundTo) * roundTo
        derived: function () {
            var ps = require('./pool_sizing');
            return {
                of: 'max_connections',
                processes: ps.processCount(),
                slack: 1.2,
                roundTo: 100,
                floorNow: ps.currentFloor()
            };
        }
    },
    dbQueueLimit: {
        group: '저장소',
        type: 'number', integer: true, dflt: 50,
        valid: function (v) { return v >= 0 && v <= 10000; },
        validHint: '0 ~ 10000 (0 은 무제한 — 권장하지 않는다)',
        apply: 'restart',
        label: 'DB 커넥션 대기열 한도 (프로세스당)',
        help: '풀이 가득 찼을 때 몇 개까지 대기시킬 것인가. ' +
              '**0 은 무제한이고 그 큐에는 타임아웃이 없다** — 드라이버가 ' +
              '`if (queueLimit && ...)` 로 검사해 0 이면 한도 분기를 건너뛰고, ' +
              'acquireTimeout 은 큐 대기에 관여하지 않는다. 그래서 풀이 마르면 요청이 ' +
              '응답도 에러도 없이 영원히 매달리고 워커도 죽지 않는다 — ' +
              '이것이 "서버가 자주 멈춘다" 의 정체였다. ' +
              '유한값이면 즉시 500 이 나가 장치가 재시도할 수 있고 로그에 흔적이 남는다.'
    },

    // ── 백엔드 고유 설정은 여기 없다 ─────────────────────────────────
    //
    // sqliteJournalMode / sqliteSynchronous / sqliteBusyTimeoutMs 세 키가
    // 여기 있었다. 코어의 표가 한 백엔드 전용 키를 들고 있는 셈이라,
    // 튜닝 값을 갖는 세 번째 백엔드를 붙이려면 이 파일을 열어야 했다.
    //
    // 부수 효과도 있었다 — 표에 있으면 화면에 뜨므로 MySQL 로 도는 배포의
    // 관리 콘솔이 SQLite 칸 세 개를 보여줬다.
    //
    // 지금은 어댑터가 자기 confSchema 를 내보내고, 아래 SCHEMA 조립부가
    // **지금 고른 백엔드의 것만** 합친다.

    // dbpass 가 여기 있었다. **mobius/db/mysql.js 의 confSchema 로 옮겼다.**
    //
    // 비밀번호는 연결 좌표이고, 연결 좌표는 백엔드의 것이다 — SQLite 에는 그
    // 개념이 아예 없어서, 코어 표에 두면 SQLite 로 도는 배포의 관리 콘솔에
    // 쓰지도 않는 칸이 뜬다(sqlite 저널 모드 세 칸이 MySQL 배포에 떴던 것과
    // 같은 문제다).
    //
    // 키 이름과 정의는 한 글자도 안 바꿨다. 배포된 conf.json 이 이미 이
    // 철자로 갖고 있어서, 소유자만 바뀌고 파일은 그대로 읽힌다.

    // ── 노출 안 함: 비밀 ─────────────────────────────────────────────
    superUser: {
        group: '권한',
        tier: 'user',
        type: 'string', dflt: 'Sponde', secret: true, exposed: false, apply: 'restart',
        label: '수퍼유저 Origin',
        help: '이 값을 X-M2M-Origin 에 넣으면 **모든 ACP 검사를 건너뛴다.** ' +
              '사실상 마스터 키라 화면에 올리지 않는다.'
    },

    // ── 네트워크 (HTTP) ──────────────────────────────────────────────────
    // 예전에는 exposed:false 로 잠가 두었다("바꾸면 깨진다"). 2026-09-05 에 관문
    // 등급으로 열었다 — 첫 설치 마법사가 이 값을 물어야 하고, 바꿔야 할 때 소스를
    // 고치는 것보다 경고를 읽고 바꾸는 편이 낫다.
    csebaseport: {
        group: '네트워크',
        tier: 'user',
        type: 'string', dflt: '7579', apply: 'restart',
        // 로더(conf_load 의 port_of)가 String() 으로 읽으므로 숫자로 적어도 그 포트로 뜬다. checkValue 도 같이 받는다.
        digits: true,
        grade: 'gate',
        gateWarn: '⚠ csebaseport 를 바꾸면 등록된 AE 의 poa 가 전부 어긋난다.\n' +
                  '  · 그 AE 로 가는 알림이 실패한다 — AE 쪽에서 poa 를 다시 등록해야 한다',
        valid: function (v) { return /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535; },
        validHint: '1~65535',
        label: 'CSEBase 포트',
        help: 'HTTP(S) 가 듣는 포트. 마스터가 기동 전에 시험 바인드로 점유 여부를 본다.'
    },
    // pxyWsPort(7577) / pxyMqttPort(7578) 가 여기 있었다 — 프로토콜 프록시와 함께 지웠다.
    // sgnManPort(7599) / hitManPort(7594) 도 있었다 — 전역은 세웠지만 읽는 코드가 0건인
    // 죽은 키였다. 2026-09-05 에 conf_load 의 대입과 원자적으로 지웠다.

    // ── 콘솔 ─────────────────────────────────────────────────────────────
    // 관리 콘솔(mobius/manage/server.js)만 읽는 키. 코어는 전역을 세우지 않으므로 부팅
    // 기록에 안 실리고 CLI 가 "대조 대상 아님" 으로 보인다.
    // 관리 프로세스는 마스터가 늘 띄운다(app.js · mobius/manage_child.js) — 켜고 끄는 키는 없다.
    //
    // adminOrigin 은 **secret:true + exposed:false 를 함께** 붙인다 —
    // validate() 의 관문은 exposed 이지 secret 이 아니다(C6 시험이 전수로 본다).
    adminPort: {
        group: '콘솔',
        type: 'number', integer: true, min: 1, dflt: 7580, apply: 'restart',
        label: '콘솔 포트', help: '관리 콘솔이 듣는 포트.'
    },
    adminHost: {
        group: '콘솔',
        type: 'string', dflt: '127.0.0.1', apply: 'restart',
        valid: function (v) { return v.length > 0; }, validHint: '비울 수 없다',
        label: '콘솔 바인드 주소',
        help: '기본은 루프백이다. 조회만 해도 운영 리소스 트리를 그대로 보여 주므로 기본값이 외부 공개면 안 된다.'
    },
    adminLan: {
        group: '콘솔',
        tier: 'user',
        type: 'enum', valid: ['on', 'off'], dflt: 'off', apply: 'restart',
        grade: 'gate', gateOnly: ['on'],
        gateWarn: '⚠ adminLan 을 켜면 같은 네트워크의 다른 컴퓨터에서 콘솔에 로그인할 수 있다.\n' +
                  '  · 이 접속은 암호화되지 않는다 — 같은 네트워크에서 통신을 엿볼 수 있는 사람은 비밀번호를 볼 수 있다\n' +
                  '  · adminHost 가 없거나 루프백이면 콘솔이 0.0.0.0 에서 듣는다',
        label: '같은 네트워크 접속',
        help: "사설 주소에서 온 HTTP 로그인을 받을지 정한다. 'on' 이 아닌 값은 모두 off 로 본다."
    },
    adminCseHost: {
        group: '콘솔',
        type: 'string', dflt: '127.0.0.1', apply: 'restart',
        valid: function (v) { return v.length > 0; }, validHint: '비울 수 없다',
        label: '콘솔이 쓰기를 보낼 Mobius 주소', help: ''
    },
    adminCsePort: {
        group: '콘솔',
        type: 'number', integer: true, min: 0, dflt: 0, apply: 'restart',
        label: '콘솔이 쓰기를 보낼 Mobius 포트',
        help: '0 이면 csebaseport 를 따른다.'
    },
    adminCsePublicUrl: {
        group: '콘솔',
        type: 'string', dflt: '', apply: 'restart',
        valid: function (v) { return v === '' || /^https?:\/\/[^\s\/]+\/?$/.test(v); },
        validHint: 'http:// 또는 https:// 로 시작하는 주소(경로 없이)이거나 비워 둔다',
        label: '기기가 붙는 Mobius 주소',
        help: '사용자 화면의 기기 연동 안내에만 쓴다. 예: http://203.0.113.10:7579 — 비우면 경로와 헤더만 보인다'
    },
    adminOrigin: {
        group: '콘솔',
        type: 'string', dflt: '', secret: true, exposed: false, apply: 'restart',
        label: '콘솔의 X-M2M-Origin',
        help: '비면 superUser 로 떨어진다 — 그러면 콘솔의 관리자 계정이 곧 마스터 키다. ACP 로 제한하려면 별도 AE-ID 를 넣는다.'
    },
    // adminPm2Name 은 올리지 않는다. 우리 도구는 pm2 를 다루지 않는다 — 그 키를 읽던
    // mobius/manage/server.js 의 한 줄은 이 커밋에서 같이 지웠다.

    // ── CSE 신원 ─────────────────────────────────────────────────────────
    // 예전에는 mobius.js 상단(usecsebase·usecseid·uservi)과 app.js(usespid)에
    // 박혀 있었다. 바꾸려면 소스를 고쳐야 했다. 2026-09-05 에 conf 로 내렸다.
    //
    // 관문 등급(grade:'gate')은 CLI 가 gateWarn 을 그대로 찍고 키 이름을
    // 타이핑해야 통과시킨다. **문구는 여기 둔다** — CLI 에 키별 문구를 적으면
    // 코어의 정책을 화면이 베끼는 것이 된다.
    cseBase: {
        group: 'CSE 신원',
        tier: 'user',
        type: 'string', dflt: 'Mobius', apply: 'restart',
        grade: 'gate',
        gateWarn: '⚠ cseBase 를 바꾸면 다른 CSE 로 뜬다.\n' +
                  '  · 지금 이름으로 만든 리소스는 지워지지 않지만 /새이름/… 경로로는 404 다\n' +
                  '  · 그런데 루트 discovery 와 비구조 주소(/{sri})로는 여전히 나온다 — 절반만 가려진다\n' +
                  '  · 옛 경로를 mid 로 가진 그룹은 그 멤버를 조용히 건너뛴다\n' +
                  '  · 이름을 되돌리면 원래대로 돌아온다',
        // 빈 문자열이면 cb.js 의 ri 가 '/' 가 되고 sql_action 의 root_ri 도 '/' 가
        // 되어 whole_tree 판정이 어긋난다. '/' 가 들어가면 pi='' 인 트리와 깊이가
        // 안 맞는다. 다섯 예약어는 app.js 의 la/ol/fopt 분기와 충돌한다.
        valid: function (v) {
            return /^[A-Za-z0-9_-]{1,64}$/.test(v) &&
                   ['la', 'latest', 'ol', 'oldest', 'fopt'].indexOf(v) < 0;
        },
        validHint: '영문·숫자·_·- 1~64자. la/latest/ol/oldest/fopt 는 쓸 수 없다',
        label: 'CSE 이름',
        help: 'CSEBase 리소스 이름 — 경로의 첫 마디다(/Mobius/...). 기동 시 이 이름의 ' +
              'CSEBase 가 DB 에 있으면 이어받고 없으면 만든다.'
    },
    cseId: {
        group: 'CSE 신원',
        tier: 'user',
        type: 'string', dflt: '/Mobius2', apply: 'restart',
        grade: 'gate',
        gateWarn: '⚠ cseId 를 바꾸면 MQTT 알림 토픽과 acpi 절대 표기 접기가 끊긴다.\n' +
                  '  · 기존 구독자가 옛 CSE-ID 토픽을 듣고 있으면 알림을 못 받는다\n' +
                  '  · //spid/옛ID/... 로 적힌 acpi 는 더 이상 내부 ri 로 접히지 않는다',
        valid: function (v) { return /^\/\S+$/.test(v); },
        validHint: '/ 로 시작하고 공백이 없어야 한다 (예: /Mobius2)',
        label: 'CSE-ID',
        help: 'oneM2M CSE-ID. 절대 표기 //spid/cseid/... 의 두 번째 마디다.'
    },
    spId: {
        group: 'CSE 신원',
        tier: 'user',
        type: 'string', dflt: '//keti.re.kr', apply: 'restart',
        grade: 'gate',
        gateWarn: '⚠ spId 를 바꾸면 절대 표기(//spid/cseid/...) 접기가 안 된다.\n' +
                  '  · 그렇게 적힌 대상(acpi·구독 알림 주소)의 해석이 실패한다',
        valid: function (v) { return /^\/\/\S+$/.test(v); },
        validHint: '// 로 시작하고 공백이 없어야 한다 (예: //keti.re.kr)',
        label: 'SP-ID',
        help: 'oneM2M 서비스 제공자 ID. 예전에는 app.js 에 박혀 있었다.'
    },
    releaseVersion: {
        group: 'CSE 신원',
        type: 'enum', valid: ['1', '2', '2a', '3'], dflt: '3', apply: 'runtime',
        label: '릴리스 버전(rvi)',
        help: '응답과 알림의 X-M2M-RVI — 이 CSE 가 따르는 판. 요청 rvi 를 되돌려 주지 않는다. ' +
              'mobius/cb.js 가 광고하는 srv 목록과 같아야 한다 — test/conf-schema.test.js 가 대조한다.'
    },

    // ── 네트워크 (MQTT·TLS) ───────────────────────────────────────────────
    mqttBroker: {
        group: '네트워크',
        type: 'string', dflt: 'localhost', apply: 'restart',
        valid: function (v) { return v.length > 0; },
        validHint: '비울 수 없다',
        label: 'MQTT 브로커',
        help: '알림 발행에 쓰는 브로커 호스트. 남은 소비처는 알림 발행뿐이다.'
    },
    mqttPort: {
        group: '네트워크',
        type: 'string', dflt: '1883', apply: 'restart',
        digits: true,
        valid: function (v) { return /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535; },
        validHint: '1~65535',
        // CLI 가 "유도됨" 을 낼 근거. 파일 값과 도는 값이 달라도 재기동 대기가 아니다.
        derivedFrom: function (applied) {
            return (applied && applied.useSecure === 'enable') ? 'useSecure=enable' : null;
        },
        label: 'MQTT 포트',
        help: 'useSecure 가 enable 이면 8883 으로 덮인다.'
    },
    useSecure: {
        group: '네트워크',
        type: 'enum', valid: ['disable', 'enable'], dflt: 'disable', apply: 'restart',
        grade: 'gate',
        gateWarn: '⚠ useSecure 를 켜면 HTTP 가 HTTPS 로, MQTT 알림이 mqtts(8883) 로 바뀐다.\n' +
                  '  · server-key.pem / server-crt.pem / ca-crt.pem 이 저장소 루트에 있어야 뜬다\n' +
                  '  · 기존 브로커가 TLS 를 안 받으면 알림이 전부 끊긴다',
        label: 'TLS',
        help: "'enable' 이 아닌 어떤 값도 disable 로 본다 — 오타로 HTTPS 분기에 들어가면 안 된다."
    },

    // ── 접근 제한 ─────────────────────────────────────────────────────────
    allowedAeIds: {
        group: '접근 제한',
        type: 'array', dflt: [], apply: 'runtime',
        grade: 'gate',
        gateWarn: '⚠ allowedAeIds 를 채우면 목록 밖의 X-M2M-Origin 은 전부 403-1 이다.\n' +
                  '  · 비어 있으면 제한하지 않는다',
        label: '허용 AE-ID 목록',
        help: '비어 있으면 전원 허용. CLI 에서는 쉼표로 구분한다.'
    },
    allowedAppIds: {
        group: '접근 제한',
        type: 'array', dflt: [], apply: 'runtime',
        grade: 'gate',
        gateWarn: '⚠ allowedAppIds 를 채우면 AE 생성 시 api 가 목록 밖이면 거절된다.\n' +
                  '  · 비어 있으면 제한하지 않는다',
        label: '허용 App-ID 목록',
        help: 'AE 생성 시 api 화이트리스트. 비어 있으면 전원 허용.'
    }

    // usesqlite 가 여기 "곧 사라진다" 로 있었다. 사라졌다.
    //
    // boolean 이라 백엔드를 둘까지밖에 말할 수 없었고, 'false' 가 'mysql' 을
    // 뜻하도록 되어 있어 세 번째 백엔드에서는 틀린 답을 냈다. db 키가 대신한다.
    //
    // 표에서 지우면 그 키를 쓰는 옛 conf.json 이 "표에 없는 키" 로 걸린다.
    // 그것이 의도다 — mobius.js 가 기동 때 무엇으로 바꾸라고 알려 준다.
};

// **지금 고른 백엔드가 쓰는 설정을 표에 합친다.**
//
// 어댑터가 자기 키를 confSchema 로 내보내고, 여기가 그것을 받는다. 그래서
// 이 표는 어떤 백엔드가 어떤 키를 쓰는지 몰라도 된다 — 튜닝 값을 갖는 새
// 백엔드를 붙일 때 이 파일을 안 열어도 된다.
//
// **지금 고른 것만** 합친다. 전부 합치면 MySQL 로 도는 배포의 관리 콘솔에
// SQLite 칸이 뜬다 — 실제로 그랬다(sqliteJournalMode 등 세 개).
//
// 코어 키를 덮어쓰지 않는다. 어댑터가 실수로 dbpass 같은 이름을 쓰면
// 조용히 가려지는 대신 여기서 걸린다.
(function mergeBackendConf() {
    var own;
    try { own = require('./db').confSchema(); }
    catch (e) {
        // 파사드를 못 읽어도 설정 표는 떠야 한다. 백엔드 고유 키만 빠진다.
        console.error('[conf_schema] 백엔드 설정을 못 읽었다: ' + ((e && e.message) || e));
        return;
    }
    Object.keys(own || {}).forEach(function (k) {
        if (SCHEMA[k]) {
            console.error('[conf_schema] 어댑터가 코어 키 ' + k + ' 를 덮으려 한다 — 무시한다');
            return;
        }
        SCHEMA[k] = own[k];
    });
})();

// 화면에 그릴 것만. 비밀·잠금 위험·폐기 예정은 뺀다.
exports.exposed = function () {
    return Object.keys(SCHEMA).filter(function (k) {
        return SCHEMA[k].exposed !== false;
    }).sort();
};

exports.all = function () {
    return Object.keys(SCHEMA).sort();
};

// 사용자 키 — 첫 실행이 묻고 CLI 가 기본으로 보이는 여덟. 나머지는 고급(소스 기본값으로
// 두면 되는 것; 아는 사람이 conf.json 을 직접 고치거나 --all 로 만진다). **tier 를 안 적으면
// 고급이다** — 새 키가 실수로 노출되는 방향이 아니라 숨는 방향이 안전하다(스펙 §13.1).
exports.userKeys = function () {
    return exports.all().filter(function (k) { return SCHEMA[k].tier === 'user'; });
};

exports.get = function (key) {
    return SCHEMA[key] || null;
};

// 유효값 목록. 실행 중에 정해지는 것(db)도 여기서 풀어 준다.
// 목록형이 아니면 null.
exports.choices = function (key) {
    var s = SCHEMA[key];
    if (!s) { return null; }
    if (typeof s.valid === 'function' && s.type === 'enum') {
        try { return s.valid(); } catch (e) { return null; }
    }
    return Array.isArray(s.valid) ? s.valid.slice() : null;
};

/**
 * 값 하나의 **타입·유효값**만 본다. 노출·읽기 전용 관문은 보지 않는다.
 *
 * 첫 구동 마법사가 쓴다 — dbpass 와 csebaseport 를 반드시 써야 하는데
 * validate() 는 exposed:false 를 막는다. 저장 경로의 관문은 validate() 다.
 */
exports.checkValue = function (key, value) {
    var s = SCHEMA[key];
    if (!s) { return { ok: false, reason: '모르는 키다' }; }

    if (s.type === 'number') {
        if (typeof value !== 'number' || !isFinite(value)) {
            return { ok: false, reason: '수가 아니다' };
        }
        if (s.integer && Math.floor(value) !== value) {
            return { ok: false, reason: '정수여야 한다' };
        }
        if (typeof s.min === 'number' && value < s.min) {
            return { ok: false, reason: s.min + ' 이상이어야 한다' };
        }
    }
    else if (s.type === 'array') {
        if (!Array.isArray(value)) { return { ok: false, reason: '배열이 아니다' }; }
    }
    else {
        // digits 키는 로더가 String() 으로 읽는다 — 파일에 숫자로 적힌 값을 같은 문자열로 보고 아래 valid 를 거친다.
        if (s.digits === true && typeof value === 'number' && isFinite(value)) { value = String(value); }
        if (typeof value !== 'string') {
            return { ok: false, reason: '문자열이 아니다' };
        }
    }

    if (typeof s.valid === 'function') {
        var r = s.valid(value);
        if (Array.isArray(r)) {
            if (r.indexOf(value) < 0) {
                return { ok: false, reason: r.join(' / ') + ' 중 하나여야 한다' };
            }
        }
        else if (!r) {
            return { ok: false, reason: s.validHint || '허용되지 않는 값이다' };
        }
    }
    else if (Array.isArray(s.valid) && s.valid.indexOf(value) < 0) {
        return { ok: false, reason: s.valid.join(' / ') + ' 중 하나여야 한다' };
    }

    return { ok: true, reason: '' };
};

/**
 * 저장 경로의 관문. **던지지 않는다.**
 *
 * 노출 대상이 아니면 여기서 끊는다 — validate 만 믿고 위임한 호출부에서 dbpass /
 * superUser 가 그냥 써지면 콘솔이 곧 마스터 키다. 관문이 하나뿐이라고 말했으면
 * 그 하나가 전부 막아야 한다. 그 뒤는 checkValue 와 같다.
 */
exports.validate = function (key, value) {
    var s = SCHEMA[key];
    if (!s) { return { ok: false, reason: '모르는 키다' }; }
    if (s.exposed === false) { return { ok: false, reason: '노출 대상이 아니다' }; }
    if (s.readOnly) { return { ok: false, reason: '읽기 전용이다' }; }
    return exports.checkValue(key, value);
};

// 분류 이름을 표의 선언 순서로. CLI 가 목록을 이 순서로 그린다.
exports.groups = function () {
    var seen = [];
    Object.keys(SCHEMA).forEach(function (k) {
        var g = SCHEMA[k].group;
        if (seen.indexOf(g) < 0) { seen.push(g); }
    });
    return seen;
};

// 관리 프로세스만 읽는 키. 마스터의 부팅 기록에는 없고 관리 프로세스가 자기 기록에 남긴다(boot_record.write_console).
exports.console_keys = function () {
    return exports.all().filter(function (k) { return SCHEMA[k].group === '콘솔'; });
};

// 화면이 그대로 쓸 수 있는 형태. 비밀은 값을 담지 않는다.
exports.describe = function () {
    var out = {};
    exports.exposed().forEach(function (k) {
        var s = SCHEMA[k];
        out[k] = {
            type: s.type,
            dflt: s.dflt,
            choices: exports.choices(k),
            validHint: s.validHint || null,
            integer: s.integer === true,
            // 화면이 항목을 묶는 기준. 분류를 화면 쪽에 적으면 표를 두 벌 드는
            // 셈이라 결국 갈라진다 — 라벨·도움말과 같은 곳에서 온다.
            group: s.group,
            apply: s.apply,
            // apply === 'reload' 일 때 무엇을 다시 불러야 하는지. 이게 없으면
            // 화면이 "재기동 없이 반영된다" 까지만 말하고 그 방법은 못 말한다.
            reloadWith: s.reloadWith || null,
            readOnly: s.readOnly === true,
            label: s.label,
            help: s.help || '',
            // 사용자 / 고급 등급. 안 적으면 고급이다 — 실수로 노출되는 방향이 아니라
            // 실수로 숨는 방향이 안전하다(스펙 §13.1).
            tier: s.tier === 'user' ? 'user' : 'advanced',
            // 관문 등급과 그 문구. CLI 가 저장 전에 찍는다. 문구를 여기서 주므로
            // CLI 에 키별 문구가 없다.
            grade: s.grade === 'gate' ? 'gate' : 'edit',
            gateWarn: s.gateWarn || null,
            // 이 값으로 바꿀 때만 묻는다. null 이면 어떤 값이든 묻는다.
            gateOnly: s.gateOnly || null,
            // 이 값이 서버 쪽 다른 값을 끌고 갈 때 그 관계를 숫자로 넘긴다.
            // 던지면 설정 화면 전체가 안 뜨므로 삼킨다 — 항목 하나의 부가
            // 정보가 없다고 나머지 16개를 못 그리게 할 이유가 없다.
            derived: (function () {
                if (typeof s.derived !== 'function') { return null; }
                try { return s.derived(); } catch (e) { return null; }
            })()
        };
    });
    return out;
};

exports._SCHEMA = SCHEMA;
