/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * @file Main code of Mobius. Role of flow router
 * @copyright KETI Korea 2018, KETI
 * @author Il Yeup Ahn [iyahn@keti.re.kr]
 */

process.env.NODE_ENV = 'production';
//process.env.NODE_ENV = 'development';

var fs = require('fs');
var http = require('http');
var express = require('express');
var morgan = require('morgan');
var local_ip = require('./mobius/local_ip');
var crypto = require('crypto');
var fileStreamRotator = require('file-stream-rotator');
var https = require('https');

const cors = require('cors');

global.NOPRINT = 'true';
global.ONCE = 'true';

var cb = require('./mobius/cb');
var sgn = require('./mobius/sgn');

// 결과 코드와 사유는 카탈로그가 들고 있다.
//   mobius/rsc.js     결과 코드 + 바인딩 매핑(http/coap)
//   mobius/reason.js  사유별 문구
// 에러 응답은 전부 response_error_result(request, response, code, cb) 를 거친다.
// 예전의 { key: [status, rsc, msg] } 표는 읽는 곳이 없어져 걷어냈다.
//
// cluster 마스터의 자체 점검이 이 둘을 쓰므로 위쪽에서 미리 읽어 둔다.
var reason = require('./mobius/reason');

// 잡히지 않은 예외의 마지막 방어선. 마스터는 살리고 워커는 종료한다.
var backstop = require('./mobius/backstop');
var EXIT = require('./mobius/exit_codes');
var manage_child = require('./mobius/manage_child');
var jobs_child = require('./mobius/jobs_child');
var console_notice = require('./mobius/console_notice');
var manage = null;   // 관리 프로세스 핸들(마스터에서만 채워진다) — manage.send(msg, cb)
var port_guard = require('./mobius/port_guard');
var sgn_man = require('./mobius/sgn_man');
// hit 집계 — 워커 메모리에 모았다가 주기마다 쓴다
var hit_counter = require('./mobius/hit_counter');

// DB 파사드. 예전에는 db_action.js 라는 껍데기를 한 겹 거쳤는데, 그것이
// 파사드 위에 아무것도 더하지 않게 되어 지웠다(임대 장부는 파사드로 옮겼다).
var db = require('./mobius/db');
var db_sql = require('./mobius/sql_action');

// 기동 시 즉시 끝나는 마이그레이션만 적용한다 (마스터에서만).
// 새로 설치한 DB 가 지금 배포와 같은 상태로 뜨게 하는 것이 목적이다.
var db_bootstrap = require('./mobius/db_bootstrap');

// db_facade 라는 두 번째 이름이 있었다. 전환 중에는 "구 경로(db)" 와
// "새 파사드(db_facade)" 를 구분할 필요가 있었지만 이제 같은 것이라 합쳤다.
//
// **그 별칭으로 connect 를 한 번 더 부르고 있었다.** 세 블록 전부
// db.connect(...) 안에서 db_facade.connect(...) 를 다시 불렀는데, 둘이 같은
// 객체이므로 같은 함수를 두 번 부른 것이다 — createPool 이 두 번 돌아
// 첫 풀은 만들어지자마자 버려졌다. 무해했던 이유는 createPool 이 소켓도
// 타이머도 만들지 않기 때문이다(드라이버의 Pool 생성자에
// I/O 가 없다). 그래도 죽은 코드라 지웠고, 별칭도 같이 지웠다.

// ������ �����մϴ�.
var app = express();

// cache_resource_url 은 걷어냈다. 다시 넣지 말 것 — 아래를 먼저 읽을 것.
//
// URL 로 찾은 리소스를 워커별 객체에 무한히 쌓아 두던 캐시다. TTL 도 크기
// 제한도 없었고, 무효화는 자기 워커 것만 지웠다(워커 16개, 전파 없음).
//
// ── 왜 없앴나 (1) 낡은 읽기가 구독을 지웠다 ──────────────────────────
// 캐시가 낡은 부모 행을 주면 그 사본의 subl 도 낡는다. 거기에 새 구독을
// 얹어 절대값으로 되쓰면 그 사이 남이 만든 구독이 통째로 사라진다.
// 배포 실측: 유령 9,475건, 중복 1,481묶음, 낡은 nu 194건, 침묵 21건.
//
// (예전 주석은 이것을 "캐시된 객체를 참조로 돌려줘서 request.targetObject 가
//  공유된다" 고 적었는데 틀렸다. get_target_url 이 JSON.parse(JSON.stringify())
//  로 깊은 복사를 한다 — 2.4.30 부터 그렇다. 기구는 별칭이 아니라 낡은
//  읽기였다. 인과는 같지만 근거를 틀리게 적으면 다음 사람이 헛다리를 짚는다.)
//
// ── 왜 없앴나 (2) 캐시 키와 무효화 키가 다르다 ───────────────────────
// 이쪽이 더 무겁다. **지워진 리소스가 200 으로 계속 나간다.**
//
//     캐시 키    request.ri     클라이언트가 보낸 URL 그대로
//     무효화 키  request.url    DB 행의 정규 ri (targetObject[rootnm].ri)
//
// 그리고 responder 의 typeCheckAction 은 모든 응답의 ri 자리에 sri(비구조
// ID)를 넣는다. 즉 **서버가 알려준 주소**로 다시 조회하면 캐시 키가 별칭이
// 되고, 그 별칭은 어떤 무효화로도 지워지지 않는다. TTL 도 없고 상한(5만)이
// 비-CIN 리소스 수(배포 34,243)보다 커서 축출도 안 온다.
//
// origin/lite 를 그대로 띄워 재현했다. 컨테이너를 만들고, 응답이 알려준 ri
// 로 40번 GET 한 뒤, 구조화 경로로 DELETE 하고, 다시 그 주소로 40번:
//
//     캐시 있음   삭제 후 200 이 40/40
//     캐시 없음   삭제 후 404 가 40/40
//
// 같은 논리로 acpi 를 회수해도 낡은 값으로 인가를 판정한다. 성능
// 최적화가 접근 제어의 입력을 낡게 만드는 형태다.
//
// ── 없애는 값 ───────────────────────────────────────────────────────
// 배포 실측: 요청 최대 25.9/초, 캐시 미스 1.5/초. 전부 DB 로 보내면 질의가
// 253.8 -> 302.8/초(+19%), 요청당 0.6~1.2ms. 실행계획은 index_merge 로
// rows=2, 버퍼풀 적중률 99.969% — 포화와 거리가 먼 자원이다.
//
// 그 적중률 94% 도 액면대로 볼 것이 아니다. 미스율 1.5/25.9 = 5.79% 가
// 워커 16개에서 무효화가 자기 것만 지울 때의 기대값 1/16 = 6.25% 와 거의
// 같다. 적중이 높은 이유가 무효화가 고장나 있어서다. 제대로 고치면 그
// 적중은 대부분 사라진다.
//
// ── 다시 넣으려면 ───────────────────────────────────────────────────
// 최소한 이 셋을 먼저 풀 것. 셋 다 안 풀면 위 재현이 그대로 돌아온다.
//   1) 캐시 키와 무효화 키를 같은 것으로 맞출 것 (별칭 포함)
//   2) 워커 간 무효화 전파
//   3) 적중률을 무효화가 고쳐진 상태에서 다시 잴 것
// test/no-resource-cache.test.js 가 이 자리를 지킨다.
//
// cache_security_check 도 같은 이유로 걷어냈다 — 쓰기만 하고 읽는 곳이 없어
// origin·ri 로 키가 무한히 쌓이는 메모리 누수였다.

// CORS — 한 곳에서. 예전에는 둘이었다: 여기 cors() 와 아래쪽의 수동 미들웨어(Kevin Lee,
// Unibest 기여). 수동 쪽의 OPTIONS 갈래는 cors() 가 먼저 204 로 답해 도달한 적이 없고,
// 일반 응답에 Allow-Methods / Allow-Headers 를 얹는 것은 브라우저가 preflight 밖에서는
// 읽지 않는다. 브라우저가 실제로 필요로 하는 것은 Expose-Headers(스크립트가 X-M2M-RSC
// 같은 응답 헤더를 읽게) 뿐이라 그것만 옵션으로 옮겼다. preflight 는 그대로 요청 헤더를
// 반영한다 — 고정 목록보다 관대하고, 옛 동작 그대로다. 남은 일 §5.6(CORS 이중 적용).
//
// 값은 **문자열 그대로** 준다 — 배열로 주면 cors 가 ',' 로 이어 붙여 옛 값
// ("Origin, X-Requested-With, …" 공백 포함)과 바이트가 달라진다. 헤더 골든이 그것을
// 잡았다. cors 는 이 헤더를 preflight(204)에도 붙인다 — 브라우저는 거기서 읽지
// 않으므로 무해하고, 프로브로 확인한 유일한 preflight 차이다.
app.use(cors({
    exposedHeaders: 'Origin, X-Requested-With, Content-Type, X-M2M-RI, X-M2M-RVI, X-M2M-RSC, Accept, X-M2M-Origin, Locale'
}));

// usespid 가 여기 있었다. usesuperuser 와 함께 mobius/conf_load.js 가 conf.json 에서
// 읽어 세운다(spId 키). superUser 값을 X-M2M-Origin 에 넣으면 모든 ACP 검사를
// 건너뛰므로 코드에 두면 안 된다.

var logDirectory = __dirname + '/log';

// ensure log directory exists
fs.existsSync(logDirectory) || fs.mkdirSync(logDirectory);

// create a rotating write stream
var accessLogStream = fileStreamRotator.getStream({
    date_format: 'YYYYMMDD',
    filename: logDirectory + '/access-%DATE%.log',
    frequency: 'daily',
    verbose: false,

    // **자정 회전 때 버퍼를 비우고 닫는다.**
    //
    // 이 옵션이 없으면 회전이 rotateStream.destroy() 를 탄다
    // (node_modules/file-stream-rotator/FileStreamRotator.js:465-469).
    // destroy 는 아직 안 쓴 줄을 버린다 — 라이브러리 주석이 직접
    // "data pending to be flushed might be lost" 라고 적어 뒀다(같은 파일 47행).
    //
    // 배포는 워커 25개가 각자 자정을 감지해 각자 회전하므로, 그 순간마다
    // 워커별로 대기 중인 줄이 사라진다. 8b 이후로 요청별 소요시간이 이
    // 파일에만 남으므로 잃으면 안 된다.
    end_stream: true
});

// **에러 리스너가 없었다. 그래서 이 스트림이 워커를 죽일 수 있었다.**
//
// 라이브러리가 내부 파일 스트림의 error 를 이 스트림으로 그대로 올린다
// (FileStreamRotator.js:537 의 BubbleEvents). 그런데 Node 는 'error' 에
// 리스너가 하나도 없으면 그 자리에서 throw 한다 — 디스크가 차거나(ENOSPC)
// 권한이 사라지면 액세스 로그를 못 쓰는 것으로 끝나지 않고 워커가 죽는다.
//
// **액세스 로그를 못 쓰는 것이 요청을 못 받을 이유는 아니다.** 그래서 여기서
// 삼키고 계속 돈다. 대신 조용히 넘기지는 않는다 — 그러면 소요시간 기록이
// 사라진 것을 아무도 모른다.
//
// 억제가 필요한 이유: 디스크가 찬 상태는 지속된다. 요청마다 한 줄씩 찍으면
// 이번엔 error.log 가 그 속도로 불어난다. 이 저장소가 이미 그 사고를 겪었다
// (09477df 'stop log flooding'). 첫 줄은 즉시, 그 뒤는 1분에 한 줄만 내고
// 그 사이에 삼킨 건수를 같이 적는다.
// **워커가 죽을 때 이 스트림을 비우고 나서 죽게 한다.**
//
// backstop 이 proc.exit(1) 로 워커를 끝내는데, exit 는 대기 중인 비동기
// I/O 를 안 기다린다. 그래서 마지막 요청의 액세스 로그 한 줄이 버퍼에만
// 있다가 사라진다 — 실측 10회 중 10회. 하필 그 줄이 크래시 직전 요청의
// 기록이라, 사고를 설명할 가장 중요한 줄을 사고마다 잃고 있었다.
//
// 여기서 등록하는 이유: backstop 은 이 스트림이 무엇인지 모른다. 알면
// 코어가 app.js 의 사정을 아는 것이고, 다음에 비울 것이 생기면 또 고쳐야 한다.
backstop.flushOnExit(function (done) {
    // end() 는 버퍼를 다 내보낸 뒤 콜백한다. 안 오면 backstop 의 상한이 끊는다.
    try { accessLogStream.end(done); }
    catch (e) { done(); }
});

/* ─── 기동 실패는 조용하면 안 된다 ────────────────────────────────────────
 *
 * DB 커넥션을 못 얻으면 예전에는 `[db.connect] No Connection` 한 줄만 찍고
 * 끝났다. 그런데 그 뒤에 있어야 할 것이 이것들이다:
 *
 *   마스터  cluster.fork()  — 성공 분기 **안**에 있다. 워커가 0개가 된다
 *   워커    listen()        — 마찬가지. 포트가 안 열린다
 *
 * 두 경우 다 **프로세스는 살아 있다.** pm2 는 online 으로 보고, 프로세스만
 * 보는 헬스체크도 통과한다. 그런데 요청은 전부 연결 거부다.
 * 워커는 더 나쁘다 — 죽지 않으니 아래 cluster.on('exit') 이 발화하지 않아
 * **재포크도 안 걸린다.** 재기동 전까지 영구 결원이고, 다른 워커가 정상이라
 * 겉으로는 '조금 느림' 으로만 보인다.
 *
 * MySQL 어댑터의 connect 는 createPool 만 하고 언제나 '1' 을 준다 — 실제
 * 접속은 첫 getConnection 에서 일어난다. 그래서 기동 순간 MySQL 이 몇 초
 * 늦거나 비밀번호가 틀리면 정확히 이 상태가 된다.
 *
 * ── 왜 곧바로 안 나가는가 ────────────────────────────────────────────────
 * pm2 는 min_uptime(기본 1초)보다 오래 산 프로세스만 '정상 기동' 으로 세고,
 * 그보다 빨리 죽으면 max_restarts(기본 15)를 세다가 **errored 로 두고
 * 포기한다.** DB 가 부팅 때 몇 초 늦는 흔한 경우에 그러면 MySQL 이 돌아와도
 * 서비스가 영영 안 뜬다.
 *
 * 그래서 잠깐 쉬고 나간다. 그 사이 감독은 이 프로세스를 '살았다' 로 세어
 * 재시작 카운터를 되돌리고, 결과적으로 이 지연이 **재시도 주기**가 된다.
 * 감독이 pm2 든 systemd 든 docker 든 같은 방식으로 동작한다.
 */
var START_FAIL_EXIT_MS = 3000;

function fail_start(role, why) {
    console.error('[기동 실패] ' + role + ' — ' + why);
    console.error('[기동 실패] 포트를 열지 못했다. ' + START_FAIL_EXIT_MS +
                  'ms 뒤 종료한다 — 감독 프로세스가 다시 띄운다.');
    setTimeout(function () {
        backstop.exitAfterFlush(1);
    }, START_FAIL_EXIT_MS);
}

var access_log_err = { at: 0, skipped: 0 };
accessLogStream.on('error', function (err) {
    var now = Date.now();
    if (access_log_err.at && (now - access_log_err.at) < 60000) {
        access_log_err.skipped++;
        return;
    }
    console.error('[access_log] 못 쓴다: ' + ((err && err.message) || err) +
                  (access_log_err.skipped ? ' (지난 1분간 ' + access_log_err.skipped + '건 더)' : '') +
                  ' — 요청은 계속 받는다. 요청별 소요시간이 그동안 안 남는다.');
    access_log_err.at = now;
    access_log_err.skipped = 0;
});

// setup the logger
//
// **'combined' 에 소요시간 한 필드를 끝에 붙였다.**
//
// 이 서버는 요청별 소요시간을 어디에도 안 남기고 있었다. stdout 에
// `get_resource_from_url ... : N ms` 를 요청마다 찍긴 했는데, 배포 표본
// 44,126건을 재 보니 p99.9 가 10ms 이고 최대가 19ms 였다 — 그 타이머는
// URL 해석 구간만 재고, 느린 쪽(discovery)은 그 콜백 **뒤에** 돈다.
// 즉 30초 타임아웃이 나는 경로를 아무도 재고 있지 않았다.
//
// 끝에 붙이는 이유: 중간에 끼우면 위치로 파싱하던 것이 전부 어긋난다.
// 단위(ms)를 안 붙이므로 마지막 필드가 순수한 수다.
//
// ── 느린 요청을 셀 때 반드시 두 번 세라 ─────────────────────────────────
//
// **중단된 요청은 이 필드가 '-' 다.** morgan 의 response-time 은
// res._startAt 을 onHeaders 로 채우는데(node_modules/morgan/index.js:164),
// 응답 헤더를 한 번도 안 쓰면 그 값이 없다. 클라이언트가 끊거나 서버가
// 응답을 못 만든 경우가 그렇다 — 하필 가장 알고 싶은 경우다.
//
// 그래서 `$NF+0 > N` 하나만 쓰면 **그 요청들이 조용히 빠진다.** awk 에서
// '-' 는 0 으로 읽히기 때문이다. 느린 것을 찾는데 가장 나쁜 것이 안 나온다.
//
//   # 느린 것 — 응답을 마친 요청 중에서
//   awk '$NF != "-" && $NF+0 > 1000' log/access-*.log
//
//   # 중단된 것 — 소요시간이 아예 없는 요청. 위와 **따로** 세야 한다
//   awk '$NF == "-"' log/access-*.log
//
// 이 구멍을 로그 한 줄로 메우는 것([slow])은 지금 안 한다. 오늘 겪은 30초
// 타임아웃들은 서버가 400 으로 **응답**했으므로 실제 시간이 남고, 응답을
// 아예 못 만드는 경우는 [search_lookup] statement timeout 이 따로 찍힌다.
// 그 구멍이 실제로 아플 때 넣는다.
var ACCESS_FORMAT =
    ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" ' +
    ':status :res[content-length] ":referrer" ":user-agent" :response-time';

app.use(morgan(ACCESS_FORMAT, {stream: accessLogStream}));

//ts_app.use(morgan('short', {stream: accessLogStream}));

// del_req_resource 는 걷어냈다.
//
// req(ty=17) 행을 24시간마다 지우던 주기 작업인데, 논블로킹을 지원하지 않게
// 되면서 새 행이 생기지 않는다. 기존 배포에 남은 행과 테이블은
// migrations/003-drop-req-table.js 가 한 번에 정리한다 — 영구 주기 작업으로
// 둘 일이 아니다.

// 만료 리소스는 **자동으로 지우지 않는다.**
//
// 예전에는 del_expired_resource 를 24시간마다 돌렸는데, 그 구현이 만료된 ri 를
// pi 자리에 넣어 "만료 리소스의 자식"을 지우고 정작 대상은 남기는 no-op 이었다.
// 고쳐서 제대로 지우게 만드는 순간, 지금까지 한 번도 안 지워진 만료 리소스가
// 한꺼번에 사라진다. 그건 관리자가 확인하고 결정할 일이다.
//
// 그래서 기능만 남기고 주기 실행은 걸지 않는다. 관리자 UI 가 쓸 함수:
//   db_sql.select_expired_resources(conn, et, limit, cb)  목록 조회 (읽기 전용)
//   db_sql.delete_lookup_et(conn, et, limit, cb)          선택 후 삭제
// et 를 늘리는 것은 일반 oneM2M UPDATE 로 하면 된다.

/**
 * 마스터 기동 사슬 — 마이그레이션(bootstrap) → 커넥션 → 워커 포크(fork) → CSEBase(create_cb) → 반납.
 *
 * **커넥션을 쥔 채 마이그레이션을 부르지 않는다.** db_bootstrap.run 은 자기 커넥션을 빌린다. 마스터가 먼저
 * 빌려 쥐고 있으면 풀이 1개(dbConnectionLimit 1, conf_schema 가 허용한다)일 때 그 두 번째 대여가 영원히
 * 기다려 워커를 하나도 포크하지 못했다 — 포트는 안 열리는데 마스터가 살아 있어 pm2 는 online 이고, 로그는
 * 90초 뒤 [lease] 한 줄뿐이었다(2026-12-18 로컬 MySQL 실측: 풀 1 은 100초 동안 안 뜸, 풀 2 는 3.6초).
 *
 * 마이그레이션이 세우는 데이터 스위치(024 의 r3_attr_columns 등)는 cb.create 가 읽으므로 마이그레이션이
 * 먼저다. 마이그레이션은 커넥션을 못 빌리면 건너뛰고 지나가고, 그 뒤 마스터가 못 빌리면 fail 이다.
 *
 * 의존성을 받는 것은 시험 때문이다 — test/master-boot.test.js 가 크기 1인 가짜 풀로,
 * test/mysql/master-boot.test.js 가 진짜 mysql2 풀(1개)과 진짜 db_bootstrap.run 으로 돌린다.
 *
 * @param d { db, bootstrap(cb), fork(), create_cb(connection, release), fail() }
 */
function boot_master(d) {
    d.bootstrap(function () {
        d.db.getConnection(function (code, connection) {
            if (code !== '200') {
                d.fail();
                return;
            }
            d.fork();
            d.create_cb(connection, function () {
                d.db.release(connection);
            });
        });
    });
}

// 고아 행 정리는 **자동으로 돌리지 않는다.**
//
// 2027-01-02 까지는 삭제가 루트 행만 지우고 자손을 응답 뒤에 따로 지워서,
// 도중에 끊기면 부모를 잃은 lookup 행이 남았다(지금은 자손까지 트랜잭션 하나로
// 휴지통에 옮긴다 — mobius/trash.js). 그때 쌓인 것을 치우는 기능은 필요하지만,
// 주기 실행으로 둘 일은 아니다.
//
// 이유는 비용이다. delete_orphan_lookup 은 lookup 전체를 5,000행 배치로 훑고,
// 배치마다 질의가 두 번(스캔 + 부모 존재 확인) 나간다. 게다가 아무것도 안
// 지울 때까지 여러 패스를 돈다. 배포의 lookup 은 5,740만 행이라 한 패스에만
// 배치가 11,000회를 넘는다. 그동안 풀 커넥션 하나를 계속 붙잡는다.
//
// 고아가 얼마나 쌓였는지는 배포마다 다르다 — 옛 비동기 삭제가 끊긴 횟수에
// 달렸으므로, 매일 전수를 훑는 것이 맞는지는 실제 수를 보고 정할 일이다.
// 그래서 기동 시 실행과 24시간 주기를 모두 뺐다. 만료 스윕과 같은 방침이다.
//
// 관리 콘솔은 db_sql.select_orphan_page 로 후보를 읽고, 지울 때는 그 DB 를
// 직접 지우지 않고 CSE 로 DELETE 요청을 보낸다. db_sql.count_orphan_lookup 과
// db_sql.delete_orphan_lookup(lookup 을 직접 DELETE 한다) 은 콘솔이 쓰지 않는다.
//
// 자세한 배경은 docs/superpowers/specs/2026-08-29-admin-ui-handoff.md 참고.

var cluster = require('cluster');
var os = require('os');
//var cpuCount = (os.cpus().length / 2);
var cpuCount = os.cpus().length;

var worker = [];
var use_clustering = 1;
var worker_init_count = 0;
if (use_clustering) {
    if (cluster.isMaster) {
        // 마지막 방어선. 프록시 3종이 이 블록에서 require 되므로, 그 메시지
        // 핸들러가 던지면 마스터가 죽고 아래 워커 재기동 로직까지 함께
        // 사라진다 — 리스닝 포트가 전부 없어진다. 마스터는 요청 상태를
        // 들고 있지 않으므로 살아남는 쪽이 낫다. 자세한 근거는 backstop.js.
        backstop.install('master');

        // Windows 에서 워커마다 콘솔 창이 뜨는 것을 막는다. 창은 cluster.fork() 가 만든다 —
        // spawn 쪽 windowsHide 는 무효다(실측). 터미널에서 직접 띄우면 워커가 부모 콘솔을
        // 상속해 애초에 안 뜨고, pm2 처럼 콘솔 없는 부모가 띄울 때만 생긴다. Linux 는 무시한다.
        cluster.setupPrimary({ windowsHide: true });

        // 결과 코드·사유 카탈로그 자체 점검. 마스터에서 한 번만 돈다.
        // 문제가 있어도 기동을 막지 않는다 — 운영 배포에서 서버가 안 뜨는 쪽이
        // 카탈로그 흠결보다 위험하다. 배포 시점 로그에서 눈에 띄게 하는 것이 목적이다.
        reason.reportSelfCheck();

        // 워커가 죽으면 다시 띄운다.
        //
        // 예전에는 'death' 를 듣고 있었다. Node 0.x 시절 이름이라 지금은
        // 아무 때도 발화하지 않는다 (cluster 가 내는 것은 fork / online /
        // listening / disconnect / exit / setup 뿐이다). 그래서 워커가 죽으면
        // 그대로 사라졌고, 용량이 재시작 전까지 영구히 줄었다.
        //
        // 실측 (2026-08-28, 로컬): D22 이전 코드에 GET /Mobius/fopt 를 3번
        // 보내니 워커가 17 -> 14 로 줄고 10초가 지나도 돌아오지 않았다.
        // 요청 25번이면 배포 서버의 워커 25개가 전부 죽는 셈이었다.
        //
        // 죽는 원인 자체는 그때그때 고쳐야 하지만, 여기서 다시 띄우는 것은
        // 원인과 무관하게 용량을 지키는 마지막 방어선이다.
        var RESPAWN_DELAY_MS = 1000;
        cluster.on('exit', (dead, code, signal) => {
            // 종료를 의도한 경우(부모가 kill/disconnect)는 다시 띄우지 않는다.
            if (dead.exitedAfterDisconnect) {
                console.log('worker ' + dead.process.pid + ' 정상 종료');
                return;
            }
            // 포트 충돌·conf 소실은 다시 띄워도 같은 이유로 죽는다. 재포크 루프가 곧
            // 좀비다 — 마스터가 살아 있어 pm2 는 online 으로 본다. 마스터도 같은 코드로
            // 즉시 종료해 감독자가 실패를 보게 한다.
            if (code === EXIT.PORT_TAKEN || code === EXIT.NO_CONF || code === EXIT.BAD_SEAL) {
                console.error('worker ' + dead.process.pid + ' 가 code=' + code + ' 로 죽었다 — ' +
                    (code === EXIT.PORT_TAKEN ? '포트를 남이 쥐고 있다' : code === EXIT.NO_CONF ? 'conf.json 이 없다' : '비밀 봉인이 어긋났다(손편집)') +
                    '. 다시 띄우지 않고 마스터도 종료한다.');
                process.exit(code);
                return;
            }
            console.error('worker ' + dead.process.pid + ' 죽음 (code=' + code +
                          ', signal=' + signal + ') --> 다시 띄운다');
            // 기동 직후 연속으로 죽는 상황에서 포크 폭주를 막으려고 조금 쉰다.
            setTimeout(() => { cluster.fork(); }, RESPAWN_DELAY_MS);
        });

        // 콘솔 주소를 기동 로그의 끝에 한 번 더 찍는다 — 관리 프로세스가 찍은 줄은 워커 로그에 밀려 지나간다
        var notice = console_notice.create({ workers: cpuCount });
        cluster.on('listening', function () { notice.worker_up(); });

        // 워커가 보낸 hit 몫을 모아 주기마다 관리 프로세스에 넘긴다. 관리 프로세스가 아직 없거나
        // 다시 뜨는 중이면 보내기가 실패해 몫이 마스터 메모리에 남고 다음 주기에 다시 간다.
        // 포크 전에 건다 — 워커의 첫 메시지를 놓치지 않는다.
        cluster.on('message', function (w, msg) {
            if (msg && msg.type === hit_counter.HIT_MSG) {
                hit_counter.add_rows(msg.rows);
            }
        });
        hit_counter.start_relay(function (rows, cb) {
            if (!manage) { return cb(new Error('관리 프로세스 없음')); }
            manage.send({ type: hit_counter.HIT_MSG, rows: rows }, cb);
        });

        db.connect((rsc) => {
            if (rsc == '1') {
                // set_tuning 이 여기 있었다. 기동할 때마다 MySQL 인스턴스의
                // **전역** 설정 네 개를 바꿨다:
                //
                //   max_connections = 2000
                //   innodb_flush_log_at_trx_commit = 0   커밋 유실 1초 허용
                //   sync_binlog = 0                      binlog fsync 안 함
                //   transaction_isolation = READ-UNCOMMITTED
                //
                // 애플리케이션이 할 일이 아니다. 배포 서버의 my.cnf 는
                // innodb_flush_log_at_trx_commit = 1 / max_connections = 300
                // 이라고 적어 두었는데 이 코드가 부팅마다 뒤집고 있었다 —
                // DBA 가 보는 설정과 도는 설정이 달랐다.
                //
                // 값은 그대로 두고 자리만 옮겼다. 2026-09-01 배포 서버에서
                // SET PERSIST 로 MySQL 자신의 설정에 기록했다
                // (/var/lib/mysql/mysqld-auto.cnf, 재시작 후에도 유지).
                // 확인: select * from performance_schema.persisted_variables
                //
                // **새 서버는 이제 알아서 같은 값이 된다.**
                // 값마다 주인이 다르다:
                //
                //   flush_log / transaction_isolation
                //       migrations/010 이 SET PERSIST 로 **한 번** 넣는다.
                //       set_tuning 과 갈리는 지점이 "한 번" 이다 —
                //       schema_migrations 에 기록돼 다시 돌지 않으므로,
                //       그 뒤 운영자가 값을 바꾸면 덮어쓰지 않는다.
                //       유실돼도 MySQL 기본값이 곧 원하는 값이라 안전하다.
                //
                //   max_connections
                //       db_bootstrap 이 **기동마다** 바닥을 확인해
                //       모자랄 때만 올린다. 이것만 기본값(151)이 위험해서
                //       유실되면 앱이 즉시 고갈되는데, 마이그레이션은
                //       한 번 돌고 기록돼 그 유실을 못 고친다.
                //       바닥은 dbConnectionLimit x 프로세스 수에서
                //       계산한다(mobius/pool_sizing.js). 올리기만 한다.
                //
                // 즉시 끝나는 것만 자동으로 돈다(autoApply). 001 은 배포에서
                // 20.6분 걸렸다 — 그런 것이 기동 경로에 있으면 안 된다.
                //
                // **순서: 마이그레이션 → 커넥션 → 포크 → cb.create** — boot_master 주석 참고.
                boot_master({
                    db: db,
                    bootstrap: db_bootstrap.run,
                    fork: function () {
                        console.log('CPU Count:', cpuCount);
                        for (var i = 0; i < cpuCount; i++) {
                            worker[i] = cluster.fork();
                        }

                        // 관리 프로세스는 **늘** 띄운다 — 마스터가 mobius/manage/server.js 를 **자식 프로세스**로
                        // 띄운다(같은 프로세스가 아니다 — 마스터는 accept 루프라 느린 요청이 새 연결 수락을 막는다).
                        // 주기 작업 프로세스와 같은 정책이다: 죽으면 기동 직후라도 언제나 다시 띄우고(간격을 늘려 가며),
                        // 뜨지 못해도 Mobius 는 계속 돈다. 마스터가 사라지면 IPC 채널이 닫혀 따라 죽는다
                        // (mobius/manage/server.js 의 disconnect). 백엔드는 넘기지 않는다 — 같은 conf.json 의 db 로 고른다.
                        // 정책과 근거는 mobius/keep_child.js. `manage.send(msg, cb)` 로 IPC 를 보낸다.
                        manage = manage_child.start({
                            script: require('path').join(__dirname, 'mobius', 'manage', 'server.js'),
                            on_message: notice.on_message
                        });

                        // 주기 작업 둘(보존 정책 스윕 · 카운터 정합)은 **자식 프로세스 하나**가 한다 —
                        // 마스터도 워커도 돌리지 않는다. 굳으면 그 프로세스가 스스로 끝나고 여기서 새로
                        // 띄운다. 마스터에서 돌릴 때는 멈춘 작업을 살리려면 Mobius 를 통째로 재기동해야 했다.
                        // CSEBase 생성(create_cb)을 기다리지 않는다 — 주기 작업은 그것을 쓰지 않고,
                        // 그 콜백이 안 오면 아예 시작되지 않는다. 정책과 근거는 mobius/jobs_child.js.
                        jobs_child.start({
                            script: require('path').join(__dirname, 'mobius', 'jobs_process.js')
                        });
                    },
                    create_cb: function (connection, release) {
                        cb.create(connection, (rsp) => {
                            console.log(JSON.stringify(rsp));

                            // 만료 스윕(del_expired_resource)과 고아 정리
                            // (delete_orphan_lookup)의 주기 실행은 뺐다.
                            // 이유는 위 주석 참고 — 관리자 UI 가 확인 후 호출한다.

                            // 프로토콜 프록시 3종(pxy_mqtt · pxy_coap · pxy_ws)을 여기서 require 했다.
                            // **2026-09-04 에 지웠다. 다시 넣지 말 것 — 아래를 먼저 읽을 것.**
                            //
                            // 3년치 실측이 근거다. hit 테이블 1,092일 누적으로
                            //     http 124,988,941 / mqtt 32 / coap 0 / ws 0
                            // http 외가 기록된 날은 3일뿐이고(20240320 mqtt=30, 20240322 mqtt=1,
                            // 20241123 mqtt=1) CoAP·WebSocket 은 단 한 건도 없다.
                            //
                            // 그리고 이 셋이 알려진 결함의 근원이었다 — 크기 상한 없는 원시
                            // += chunk 10곳이 전부 여기였고, pxy_mqtt 의 메시지 캐시는 ttl 필드가
                            // 없어 영구히 샜다. 마스터에서 돌아 자동 복구가 없는 자리다.
                            //
                            // **알림은 이것과 별개다.** mobius/sgn_man.js 가 자기 mqtt/coap
                            // 클라이언트를 따로 연다. 구독 3,463개의 99.85% 가 mqtt:// 로 받는데
                            // 그 경로는 그대로 산다. npm 의존성 mqtt·coap 도 그래서 남겼다
                            // (websocket 은 2026-09-06 에 WS 알림과 함께 지웠다 — ws nu 0건).
                            //
                            // 재도입 조건: 위 수치가 유의미하게 바뀌거나, 규격 인증·상호운용
                            // 시험이 이 바인딩을 요구할 때. 그때는 **되살리지 말고 새로 만든다** —
                            // 왜 revert 로 안 되는지와 필요한 접점 목록은
                            // docs/superpowers/reports/2026-09-04-protocol-proxy-removal.md 에 있다.

                            release();
                        });
                    },
                    fail: function () {
                        console.log('[db.connect] No Connection');
                        fail_start('마스터', '커넥션을 못 얻어 워커를 하나도 못 띄운다');
                    }
                });
            }
            else {
                // **연결 실패를 조용히 넘기지 않는다.**
                //
                // 예전에는 if (rsc == '1') 만 있고 else 가 없었다. 실패하면 이 블록이
                // 통째로 안 돌고, 기동 로그에는 아무 말도 안 남았다 — 증상이
                // '요청마다 500' 으로만 나타나 원인을 짚기 어려웠다.
                //
                // 좌표가 코어의 인자에서 사라진 뒤로는 더 중요하다. 무엇이 틀렸는지
                // 보려면 어댑터가 찍는 [db/mysql] pool ... 줄과 이 줄을 같이 봐야 한다.
                console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
                fail_start('마스터', 'DB 연결 자체가 실패했다');
            }
        });
    }
    else {
        // 워커는 마스터와 반대로 종료를 택한다. 살려 두면 던진 요청이 응답
        // 없이 매달리고 그 요청이 빌린 커넥션이 풀(워커당 100)에서 영구히
        // 빠진다. 죽으면 소켓이 닫혀 커넥션이 회수되고 위의 cluster.on('exit')
        // 가 다시 띄운다 — 오늘과 같은 회복에 진단만 더한다.
        backstop.install('worker');

        // 알림 MQTT 연결은 워커만 연다. 마스터는 요청을 처리하지 않아 알림을 보내지
        // 않는다 — sgn_man.js 의 start_mqtt 설명 참고.
        sgn_man.start_mqtt();

        // hit 집계는 워커가 세어 주기마다 마스터에 **보내기만** 한다 — 쓰는 곳은 관리 프로세스다
        // (mobius/hit_counter.js 머리말). 보내기가 실패하면 몫을 되돌려 다음 주기에 다시 보낸다.
        hit_counter.start_relay(function (rows, cb) {
            try {
                process.send({ type: hit_counter.HIT_MSG, rows: rows }, cb);
            } catch (e) {
                cb(e);
            }
        });

        db.connect((rsc) => {
            if (rsc === '1') {
                // 데이터 상태 스위치를 읽는다. **워커도 읽어야 한다.**
                //
                // db_bootstrap.run 은 마스터 전용이다(마이그레이션 적용이 들어
                // 있어 워커 24개가 동시에 들어오면 안 된다). 그런데 그 스위치를
                // 실제로 쓰는 곳은 워커의 discovery 다 — 마스터에만 세우면
                // 정작 쓰는 쪽이 못 받는다.
                //
                // 여기는 select 하나뿐이라 경합이 없고, 실패해도 기동을 막지
                // 않는다. 못 읽으면 예전 경로로 돈다 — 느리지만 답이 맞다.
                db_bootstrap.readDataSwitches(() => {
                db.getConnection((code, connection) => {
                    if (code === '200') {
                        if (use_secure === 'disable') {
                            // http/https.globalAgent.maxSockets = 1000000 이 여기와 아래 세 자리에
                            // 있었다. **2026-09-04 에 지웠다.** Node 기본값이 Infinity 라 값을
                            // 올리는 것이 아니라 낮추고 있었고, 1,000,000 은 어떤 부하에서도
                            // 안 걸린다 — 튜닝처럼 보이지만 아무 일도 안 하는 줄이었다.
                            // 진짜 역압이 필요하면 실측으로 값을 정한다(test/outbound-timeout.test.js).
                            http.createServer(app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                cb.create(connection, (rsp) => {
                                    console.log(JSON.stringify(rsp));
                                    //noti_mqtt_begin();

                                    db.release(connection);
                                });
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                        else {
                            var options = {
                                key: fs.readFileSync('server-key.pem'),
                                cert: fs.readFileSync('server-crt.pem'),
                                ca: fs.readFileSync('ca-crt.pem')
                            };
                            https.createServer(options, app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                cb.create(connection, (rsp) => {
                                    console.log(JSON.stringify(rsp));
                                    //noti_mqtt_begin();

                                    db.release(connection);
                                });
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                    }
                    else {
                        console.log('[db.connect] No Connection');
                        fail_start('워커', '커넥션을 못 얻어 listen 을 못 한다');
                    }
                });
                });   // db_bootstrap.readDataSwitches
            }
            else {
                // **연결 실패를 조용히 넘기지 않는다.**
                //
                // 예전에는 if (rsc == '1') 만 있고 else 가 없었다. 실패하면 이 블록이
                // 통째로 안 돌고, 기동 로그에는 아무 말도 안 남았다 — 증상이
                // '요청마다 500' 으로만 나타나 원인을 짚기 어려웠다.
                //
                // 좌표가 코어의 인자에서 사라진 뒤로는 더 중요하다. 무엇이 틀렸는지
                // 보려면 어댑터가 찍는 [db/mysql] pool ... 줄과 이 줄을 같이 봐야 한다.
                console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
                fail_start('워커', 'DB 연결 자체가 실패했다');
            }
        });
    }
}
else {
    // 클러스터를 끄면 이 프로세스가 요청을 처리한다 — 알림 연결과 hit 쓰기도 여기서.
    sgn_man.start_mqtt();
    hit_counter.start(hit_deps());

    db.connect((rsc) => {
        if (rsc == '1') {
            db.getConnection((code, connection) => {
                if (code === '200') {
                    cb.create(connection, (rsp) => {
                        console.log(JSON.stringify(rsp));

                        if (use_secure === 'disable') {
                            http.createServer(app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                //noti_mqtt_begin();
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                        else {
                            var options = {
                                key: fs.readFileSync('server-key.pem'),
                                cert: fs.readFileSync('server-crt.pem'),
                                ca: fs.readFileSync('ca-crt.pem')
                            };
                            https.createServer(options, app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                //noti_mqtt_begin();
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }

                        db.release(connection);
                    });
                }
                else {
                    console.log('[db.connect] No Connection');
                    fail_start('단일 프로세스', '커넥션을 못 얻어 listen 을 못 한다');
                }
            });
        }
        else {
            // **연결 실패를 조용히 넘기지 않는다.**
            //
            // 예전에는 if (rsc == '1') 만 있고 else 가 없었다. 실패하면 이 블록이
            // 통째로 안 돌고, 기동 로그에는 아무 말도 안 남았다 — 증상이
            // '요청마다 500' 으로만 나타나 원인을 짚기 어려웠다.
            //
            // 좌표가 코어의 인자에서 사라진 뒤로는 더 중요하다. 무엇이 틀렸는지
            // 보려면 어댑터가 찍는 [db/mysql] pool ... 줄과 이 줄을 같이 봐야 한다.
            console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
            fail_start('단일 프로세스', 'DB 연결 자체가 실패했다');
        }
    });
}

// 요청 처리(json 관문 · 네 라우트 · 헤더 검사 · 본문 형식 · 대상 주소 · 원격 CSE 전달)는 mobius/http/ 에 있다
// (2026-12-24 에 이 파일에서 옮겼다). 이 자리에서 건다 — 위의 cors · morgan 이 먼저다. require 하는 때에
// target_url.js 가 global.get_ri_list_sri · update_route 를 건다.
require('./mobius/http/routes').install(app);

// hit_counter.flush 가 쓰는 DB 접점 — 시험은 대역을 넘긴다.
// **함수 선언이어야 한다.** 클러스터 갈래(파일 위쪽)가 모듈을 읽는 도중에 부르므로
// var 로 두면 그 시점에 아직 undefined 다.
function hit_deps() {
    return {
        getConnection: function (cb) { db.getConnection(cb); },
        release: function (connection) { db.release(connection); },
        write: db_sql.set_hit_n
    };
}

if (process.env.NODE_ENV == 'production') {
    console.log("Production Mode");
}
else if (process.env.NODE_ENV == 'development') {
    console.log("Development Mode");
}

function scheduleGc() {
    if (!global.gc) {
        console.log('Garbage collection is not exposed');
        return;
    }

    // schedule next gc within a random interval (e.g. 15-45 minutes)
    // tweak this based on your app's memory usage
    var nextMinutes = Math.random() * 30 + 15;

    setTimeout(() => {
        global.gc();
        console.log('Manual gc', process.memoryUsage());
        scheduleGc();
    }, nextMinutes * 60 * 1000);
}

// call this in the startup script of your app (once per process)
scheduleGc();
