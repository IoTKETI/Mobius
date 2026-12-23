# 관리 콘솔 포털 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관리 콘솔을 계정·역할이 있는 웹 포털로 만든다. 콘솔 웹은 Mobius 의 관리 프로세스(127.0.0.1:7580)가 내는 관리 API 만 부르고, 사용자는 가입 즉시 자기 AE 아래를 관리하며, 관리자는 지금 관리 화면 전체와 AE·사용자 관리를 쓴다. hit 을 DB 에 쓰는 일도 관리 프로세스로 옮긴다.

**Architecture:** 지금 콘솔 서버(`admin/*.js`)를 `mobius/manage/` 로 옮겨 관리 프로세스로 만들고, 마스터가 주기 작업 프로세스와 같은 정책(언제나 다시 띄움)으로 띄운다. 계정·연결·연결 요청·콘솔 기록은 마이그레이션 030 의 새 표 넷에 두고 질의는 `sql_action.js` 에 knex 빌더로 쓴다. 사용자 화면의 조회는 소유를 확인한 뒤 DB 에서 읽어 7579 와 같은 모양으로 내고, 쓰기는 7579 로 그 AE 의 aei 를 Origin 으로 보낸다. hit 은 워커가 세어 IPC 로 마스터에, 마스터가 관리 프로세스에 넘기고 관리 프로세스가 `set_hit_n` 으로 쓴다.

**Tech Stack:** Node.js(내장 `crypto.scrypt` · `child_process` IPC) · Express(이미 의존성) · knex 빌더 + `mobius/db` 파사드(MySQL `mysql2` · SQLite) · Vue 3 + vue-router + Vite(`admin/web`) · Node 내장 test runner.

**Spec:** `docs/superpowers/specs/2026-12-22-console-portal-design.md` (2026-12-22 승인). 절 번호(§6.2 등)는 이 문서의 것이다.

## Global Constraints

- 7579 의 요청 판정과 응답은 바뀌지 않는다. `app.js` 의 라우트 · `resource.js` · `security.js` · `responder.js` 의 응답 경로를 고치지 않는다. 끝에 헤더 골든(`tools/response-golden/headers.js`)과 `npm test` 전체로 확인한다(§6.12).
- 7579 에 oneM2M 이 아닌 경로를 넣지 않는다. 관리 API 는 관리 프로세스의 `/api/*` 에만 있다(§2).
- 사용자 경로에서 7579 로 가는 요청의 `X-M2M-Origin` 은 언제나 대상의 소유 AE 의 aei 다. 수퍼유저·`adminOrigin` 이 가면 실패다(§2, §6.4). Origin 은 서버가 소유 AE 에서 구하고, 클라이언트가 보낸 값으로 정하지 않는다.
- 관리 프로세스가 죽거나 뜨지 못해도 7579 와 Mobius 기동은 계속된다(§2, §6.1).
- 새 npm 의존성 없음. 비밀번호 해시는 `crypto.scrypt`(솔트 16바이트) · 비교는 `crypto.timingSafeEqual`(§3, §6.2).
- 새 SQL 은 `facade.k(...)` · `facade.run(qb, conn, cb)` 로. 새 함수의 콜백은 `select_acp_audit` 와 같이 `callback(err, result)` 다. Task 4b 가 `sql_action.js` 를 `mobius/sql/*.js` 로 나눈 뒤이므로, Task 5 이후 작업이 "`mobius/sql_action.js` 에 더한다" 고 적은 콘솔 질의는 모두 `mobius/sql/console.js`(Task 5 가 만든다)에 둔다. 호출하는 쪽은 언제나 `require('<경로>/sql_action')`(모아 내보내기)로 부르고 하위 파일을 직접 require 하지 않는다.
- 식별자 컬럼(aei · 아이디)은 MySQL 에서 `COLLATE utf8_bin`, aei 폭 45(§6.11).
- 시각 값은 저장소의 다른 표와 같은 `YYYYMMDDTHHmmss`(UTC, `moment().utc().format('YYYYMMDDTHHmmss')`).
- 코드 스타일: 서버 코드는 `var`·세미콜론·콜백 `(err, result)`. 주석·문서·커밋 메시지는 한국어.
- 커밋 메시지에 공동작성자 트레일러·도구 표시를 넣지 않는다. `docs/` 는 gitignore 라 문서는 `git add -f`. `CLAUDE.md` 는 gitignore 라 디스크만 고친다. 푸시하지 않는다.
- 결과 파일 자리는 `admin/data/` 그대로(§9).
- 시도 제한 기본값: 로그인 실패 계정별 15분에 5번 → 그 계정 15분 잠금, IP 별 15분에 20번. 가입 IP 별 1시간에 5번. AE 상한 계정별 기본 20(연결 + 대기 요청). 세션 8시간. 메모 500자(§6.2, §6.3).
- 기본 관리자: 아이디 `admin` · 비밀번호 `admin` · `must_change`(§6.2).
- 아이디 `^[a-z0-9_.-]{3,32}$`, 비밀번호 8자 이상, 가입 아이디로 `admin` 금지(§6.2).

## Review Focus

1. 관리자가 사용자에게 AE 를 만들어 줄 때도 Origin 은 입력한 aei 또는 `S` 다. AE 생성의 Origin 이 곧 aei 라서, 관리자 경로라고 `adminOrigin`(수퍼유저)을 실으면 aei 가 수퍼유저 문자열인 AE 가 생긴다. 막는 aei 규칙(수퍼유저 · `adminOrigin` · 다른 계정에 연결된 aei)도 사용자와 같이 거친다. → Task 11 시험 `관리자 AE 만들기도 aei 또는 S 를 Origin 으로 보낸다`.
2. 메모에 4바이트 문자(이모지)가 오면 400 으로 거절한다. MySQL 스키마가 utf8(3바이트)라 그대로 넣으면 STRICT 오류로 500 이 된다. 콘솔 기록의 `target` 은 BMP 밖 문자를 `?` 로 바꿔 쓰고, 기록 실패는 작업을 막지 않는다. → Task 8 시험 `메모에 BMP 밖 문자가 있으면 400`, Task 6 시험 `기록의 target 은 BMP 밖 문자를 ? 로 바꾸고 400자로 자른다` · `기록 쓰기 실패는 작업을 막지 않는다`.
3. 관리자 둘이 같은 aei 의 두 요청을 거의 동시에 승인해도 연결은 하나다. 연결 표의 PK(aei)가 막고, 두 번째 승인은 409 `ALREADY_LINKED` 로 끝나며 그 요청은 대기로 남는다. → Task 8 시험 `이미 연결된 aei 의 요청을 승인하면 409 이고 요청은 그대로다`.
4. nginx 가 `Host` 를 바꿔 넘기면 모든 쓰기가 403 이 된다. Origin 헤더 검사가 `Host` 와 비교하기 때문이다. nginx 예시에 `proxy_set_header Host $host` 를 넣는다. → Task 14 의 README 예시, Task 6 시험 `X-Forwarded-Proto https 면 https://<Host> 를 같은 출처로 본다`.
5. 정지·강등·삭제·비밀번호 변경 때 그 계정의 세션을 바로 끊는다. 게이트는 DB 를 읽지 않고 세션만 보므로, 끊지 않으면 그 사람이 8시간 동안 계속 쓴다. → Task 11 시험 `정지하면 그 계정의 세션 요청이 바로 401 이고 연결은 남는다`. CLI 재설정(Task 7)은 관리 프로세스 메모리에 닿지 않으므로 출력에 "이미 로그인된 세션은 관리 프로세스가 다시 뜰 때까지 남는다" 를 찍는다.

---

## 파일 구조

| 파일 | 상태 | 책임 |
|---|---|---|
| `mobius/manage/server.js` | 옮김(1)·수정(2,3,6,12) | 관리 프로세스 진입점. `conf_load` → DB → 기본 관리자 → listen. IPC disconnect 면 끝남. hit 수신 |
| `mobius/manage/api.js` | 옮김(1)·수정(6,11) | `install(app, ctx)` — 인증 게이트와 라우트 묶음을 건다. 지금 관리자 라우트 |
| `mobius/manage/cse.js` | 옮김(1)·수정(10) | 7579 클라이언트. 요청마다 `opts.origin` |
| `mobius/manage/jobs.js` · `orphan_scan.js` · `data_dir.js` | 옮김(1) | 그대로(jobs 는 11 에서 `by` 추가) |
| `mobius/keep_child.js` | 신설(2) | 자식 프로세스를 언제나 다시 띄우는 감독(옛 `jobs_child` 본체) |
| `mobius/jobs_child.js` | 수정(2) | `keep_child` 에 `[jobs]` 를 붙인 얇은 감싸개 |
| `mobius/manage_child.js` | 신설(2) | `keep_child` 에 `[manage]` · `send()` |
| `mobius/admin_child.js` | 삭제(2) | |
| `mobius/hit_counter.js` | 수정(3) | `add_rows` · `relay` · `start_relay` · `HIT_MSG` |
| `mobius/manage/hit_sink.js` | 신설(3) | 관리 프로세스에서 hit 메시지를 받아 바로 쓴다 |
| `mobius/pool_sizing.js` | 수정(2) | 프로세스 수 cpus + 3 |
| `migrations/030-console-accounts.js` | 신설(4) | 표 넷(MySQL, autoApply) |
| `mobius/db/mobiusdb.sql` · `mobiusdb_sqlite.sql` | 수정(4) | 표 넷 · MySQL 이력 행 |
| `mobius/manage/accounts.js` | 신설(5) | 아이디·비밀번호 규칙, scrypt, 기본 관리자, 마지막 관리자 보호 |
| `mobius/manage/auth.js` | 신설(6) | 세션 · 시도 제한 · 요청 종류(local/https/insecure) · 출처 검사 |
| `mobius/manage/routes_auth.js` | 신설(6) | 로그인·로그아웃·세션·가입·자격 변경, `/api` 게이트 |
| `mobius/manage/console_log.js` | 신설(6) | 콘솔 기록 한 줄 쓰기(실패해도 계속) |
| `tools/console-account.js` | 신설(7) | `reset <아이디>` |
| `mobius/manage/ownership.js` | 신설(8) | 조상 경로 · `pi` 따라 소유 AE 찾기(순수) |
| `mobius/manage/links.js` | 신설(8) | 연결·연결 요청·승인·거절·막는 aei·상한 |
| `mobius/manage/present.js` | 신설(9) | DB 행 → 7579 응답과 같은 본문, 숨김·disr 판정 |
| `mobius/manage/routes_read.js` | 신설(9) | 트리·상세·cin 조회 라우트(사용자는 소유 확인, 관리자는 없이) |
| `mobius/manage/routes_me.js` | 신설(8,9,10,12) | `/api/me/*` — 내 AE · 연결 요청 · 쓰기 · 기기 안내 |
| `mobius/manage/routes_admin.js` | 신설(8,11) | `/api/admin/*` — 연결 요청 처리 · 사용자 · AE 관리 · 콘솔 기록 |
| `mobius/sql_action.js` | 정리(4a)·모아 내보내기(4b) | `mobius/sql/*.js` 의 함수를 모아 그대로 내보낸다 |
| `mobius/sql/*.js` | 신설(4b) | 영역별 SQL 조립 — 옛 `sql_action.js` 본문 |
| `mobius/sql/console.js` | 신설(5)·수정(6,8,9,11) | 콘솔 표 질의 · 콘솔 조회 질의 |
| `mobius/conf_schema.js` · `conf_load.js` | 수정(2,6,12) | `adminAutoStart` · `adminPassword` 삭제, `adminCsePublicUrl` 추가 |
| `admin/web/src/**` | 수정(13) | 로그인·가입·자격 변경, 사용자 화면, 관리자 화면, 역할별 메뉴 |
| `admin/README.md` · `README.md` · `CLAUDE.md` | 수정(14) | 실행·nginx·기기 안내·키·모듈 표 |
| 시험 | 신설·수정(각 작업) | 아래 각 작업 |

---

### Task 1: 콘솔 서버 코드를 `mobius/manage/` 로 옮긴다 — 동작 그대로

**Files:**
- Move (`git mv`): `admin/{server,api,cse,jobs,orphan_scan,data_dir}.js` → `mobius/manage/`
- Modify: `mobius/manage/server.js`(설정 읽기·경로), `app.js:538-540`(script 경로), `test/core-invariants.test.js:83-84`
- Modify tests: `test/admin_app_helper.js` · `admin-cse.test.js` · `admin-cse-truncated.test.js` · `admin-data-dir.test.js` · `admin-jobs.test.js` · `admin-jobs-cancel-escape.test.js` · `admin-orphan-scan.test.js` · `admin-api-acp-write.test.js:151` · `conf-schema.test.js:69-73,526-530` · `conf-web-removed.test.js` · `admin-autostart.test.js:86-91,178-179` · `shape.test.js:151`(주석)
- Modify: `admin/README.md`(실행 명령)

**Interfaces:**
- Produces: `mobius/manage/server.js` 가 `exports.run(opts)` 를 내고 `require.main === module` 이면 `run({})`. `opts.file` 은 시험용 conf 경로.
- Produces: 콘솔 키(`adminPort` 등)를 읽는 파일은 `mobius/manage/server.js` 하나(`test/conf-schema` 의 콘솔 리더).

- [ ] **Step 1: 옮긴 경로로 시험을 먼저 고친다** — 위 시험 파일의 `admin/<이름>.js` 경로를 `mobius/manage/<이름>.js` 로 바꾸고, `conf-web-removed` 를 이렇게 고친다.
  - A1: `mobius/manage/*.js` 를 훑는다(child_process · conf_store · conf.json 쓰기 금지 그대로). `admin/` 아래에 `.js` 가 없음을 단정한다.
  - C2: `mobius/manage/server.js` 가 `conf_load` 를 require 하고 `global.usedb =` 대입이 없음을 단정한다(CSE 신원 리터럴 금지는 그대로).
- [ ] **Step 2: 실패 확인** — `node --test test/conf-web-removed.test.js test/admin-cse.test.js` → 경로가 없어 FAIL.
- [ ] **Step 3: 옮기고 진입점을 코어 규칙에 맞춘다**
  - `git mv` 여섯 개. 상대 require(`./jobs` · `./cse` · `./api`)는 그대로, `path.join(ROOT, 'mobius', …)` 는 `require('../<이름>')` 로.
  - `server.js` 는 손으로 세우던 전역(`global.usedb` · `usecsebase` · `usecseid` · `usespid` · `usesuperuser` · `useaccesscontrolpolicy`)을 지우고 `require('../conf_load')({ wizard: false, strict: true, file: opts.file }, cb)` 로 세운다(`mobius/jobs_process.js:36-40` 과 같은 모양). 콘솔 키는 같은 파일을 `fs` 로 한 번 더 읽어 `conf.<키>` 로 읽는다(경로 `conf_load.DEFAULT_FILE` 또는 `opts.file`). `db.applyConf` 는 `conf_load` 가 부르므로 지운다.
  - 웹 파일은 `path.join(ROOT, 'admin', 'web', 'dist')`, 결과 파일은 `path.join(ROOT, 'admin', 'data')`(`data_dir.js` 의 기준 경로도 확인).
  - `test/core-invariants.test.js` 의 `process.exit` 허용 목록에 `'mobius/manage/server.js'` 를 더하고 이름 줄에 "자식 프로세스의 진입점" 으로 적는다.
  - `app.js:539` 의 script 를 `path.join(__dirname, 'mobius', 'manage', 'server.js')` 로.
  - 저장소에서 `admin/server` · `admin/api` · `admin/cse` · `admin/jobs` · `admin/orphan_scan` · `admin/data_dir` 를 grep 해(`docs/`·`node_modules` 제외) 남은 참조를 고친다.
- [ ] **Step 4: 통과 확인** — `npm test` 전부 PASS. `node mobius/manage/server.js` 를 개발 conf 로 띄워 `[admin] 관리 콘솔 127.0.0.1:7580` 이 찍히고 `curl -s 127.0.0.1:7580/api/session` 이 401 인지 본다.
- [ ] **Step 5: Commit** — `git add -A mobius/manage admin app.js test && git commit -m "관리 콘솔 서버 코드를 mobius/manage 로 옮긴다 — 동작 그대로, 설정은 conf_load 로 읽는다"`

### Task 2: 관리 프로세스를 마스터가 늘 띄운다

**Files:**
- Create: `mobius/keep_child.js`, `mobius/manage_child.js`, `test/manage-process.test.js`
- Modify: `mobius/jobs_child.js`, `app.js:60,529-541`, `mobius/conf_schema.js:287-335`(`adminAutoStart` 삭제), `mobius/conf_load.js:198-203`, `mobius/pool_sizing.js`, `mobius/conf_load.js:124-125`(주석 수), `test/db-bootstrap.test.js:308`, `test/conf-web-removed.test.js:56-62`(콘솔 키 7 → 6), `test/jobs-process.test.js:14`(주석), `test/core-invariants.test.js`(새 줄)
- Delete: `mobius/admin_child.js`, `test/admin-autostart.test.js`

**Interfaces:**
- Produces: `keep_child.start(opts) → { stop(), current() }` — `opts { script, tag, what, fork?, log?, minDelayMs?, maxDelayMs?, healthyMs? }`. `current()` 는 살아 있는 자식(`ChildProcess`) 또는 `null`. `keep_child._next_delay` 는 옛 `jobs_child._next_delay` 와 같다.
- Produces: `jobs_child.start(opts)` = `keep_child.start` + `{ tag: '[jobs]', what: '주기 작업 프로세스' }`. `jobs_child._next_delay` 는 그대로 낸다.
- Produces: `manage_child.start(opts) → { stop(), send(msg, cb) }` — tag `'[manage]'`, what `'관리 프로세스'`. `send` 는 자식이 없거나 `child.connected` 가 거짓이면 `cb(new Error('관리 프로세스가 없다'))`, 아니면 `child.send(msg, cb)`(던지면 `cb(err)`).

- [ ] **Step 1: 실패하는 시험** — `test/manage-process.test.js`
  - `manage_child — 기동 직후 죽어도 언제나 다시 띄운다`: 가짜 fork 가 띄우자마자 `exit(1)`, `minDelayMs:5, maxDelayMs:20` 으로 100ms 안에 fork 3번 이상.
  - `manage_child — 로그 앞머리가 [manage] 다`: 띄울 때와 끝날 때 로그가 `[manage]` 로 시작.
  - `manage_child.send — 자식이 없거나 끊겼으면 오류를 콜백으로`: 자식 없음 · `connected:false` 둘 다 `cb(err)`, `connected:true` 면 가짜 자식의 `send` 가 같은 메시지를 받는다.
  - `app.js — 마스터의 fork 안에서 manage_child.start 를 조건 없이 한 번 부른다`: 코드(주석 제외)에서 `manage_child.start(` 가 한 번, `fork: function () {` 와 `create_cb:` 사이, 앞 줄에 `if (` 가 없고 script 가 `'mobius', 'manage', 'server.js'`.
  - `admin_child · admin_auto_start · adminAutoStart 는 어디에도 없다`: `test/core-invariants.test.js` 표에 `{ name: '콘솔 자동 기동 스위치(adminAutoStart) — 관리 프로세스는 늘 뜬다', re: /admin_child|admin_auto_start|adminAutoStart/, scope: 'runtime' }` 를 더한다.
  - `conf_schema 에 adminAutoStart 가 없다`: `schema.get('adminAutoStart') === null`.
  - `test/db-bootstrap.test.js:308` 를 `processCount() === os.cpus().length + 3` 로.
- [ ] **Step 2: 실패 확인** — `node --test test/manage-process.test.js test/core-invariants.test.js test/db-bootstrap.test.js` → FAIL.
- [ ] **Step 3: 구현**
  - `jobs_child.js` 본체를 `keep_child.js` 로 옮기고 로그 문구의 `[jobs]`·"주기 작업 프로세스" 를 `opts.tag`·`opts.what` 으로. `state.child` 를 `current()` 로 낸다.
  - `app.js`: `admin_child` require 와 `if (global.admin_auto_start === 'on')` 블록을 지우고, 그 자리에 `manage = manage_child.start({ script: … 'mobius', 'manage', 'server.js' })`(모듈 변수 `manage` — Task 3 이 쓴다). 주석은 §6.1 의 정책(언제나 다시 띄움, Mobius 는 계속 돈다)으로 바꾼다.
  - `conf_schema` 에서 `adminAutoStart` 항목과 287-288 주석을, `conf_load` 에서 198-203 을 지운다. `pool_sizing.processCount()` 를 cpus + 3 으로, 주석을 "워커 + 마스터 + 주기 작업 + 관리 프로세스" 로.
  - `mobius/manage/server.js` 의 disconnect 처리는 그대로 둔다.
- [ ] **Step 4: 통과 확인** — `npm test` 전부 PASS(`master-only-jobs` 포함 — `jobs_child.start(` 는 app.js 에 한 번, `jobs_child` 를 require 하는 파일은 app.js 하나).
- [ ] **Step 5: Commit** — `git commit -m "관리 프로세스를 마스터가 늘 띄운다 — 주기 작업과 같은 다시 띄우기 정책, adminAutoStart 를 지운다"`

### Task 3: hit — 워커 → 마스터 → 관리 프로세스

**Files:**
- Modify: `mobius/hit_counter.js`, `app.js:617`(워커), 마스터 블록(`boot_master` 를 부르는 자리 앞), `mobius/manage/server.js`
- Create: `mobius/manage/hit_sink.js`, `test/hit-relay.test.js`
- Modify: `test/hit-counter.test.js:116-135`

**Interfaces:**
- Consumes: `manage_child.start(...).send(msg, cb)` (Task 2).
- Produces: `hit_counter.HIT_MSG = 'mobius:hit'`; `hit_counter.add_rows(rows)` — `rows: [{ct:'YYYYMMDD', http, mqtt, coap, ws}]` 를 메모리에 더한다. ct 가 8자리 숫자가 아니거나 수가 0 이상 정수가 아닌 행은 버린다. `hit_counter.relay(send, done)` — 모인 것을 떼어 `send(rows, cb(err))` 에 넘기고 `err` 면 되돌린다. 셀 것이 없으면 `send` 를 부르지 않는다. `done(sentRows, putBackRows)`. `hit_counter.start_relay(send) → timer`(60초, unref).
- Produces: `hit_sink.install(proc, deps)` — `proc.on('message')` 로 `{type: HIT_MSG, rows}` 를 받아 `add_rows` 후 바로 `hit_counter.flush(deps)`. `deps` 는 `flush` 와 같은 `{ getConnection, release, write }`.

- [ ] **Step 1: 실패하는 시험** — `test/hit-relay.test.js`
  - `relay — 보낸 몫은 메모리에서 빠지고, 보내기가 실패하면 되돌린다`
  - `relay — 셀 것이 없으면 send 를 부르지 않는다`
  - `add_rows — 같은 날짜는 합치고 모양이 틀린 행은 버린다`(`ct:'2026-12-18'`, `http:-1`, `http:1.5` 버림)
  - `마스터 — 관리 프로세스가 없는 동안 모은 몫을 다시 뜬 뒤에 넘긴다`: 가짜 fork 로 `manage_child` 를 띄우고 자식 `connected=false` 인 동안 `relay` 두 번 → 아무것도 안 감, `connected=true` 뒤 `relay` → 두 번 몫의 합이 한 메시지로 간다.
  - `hit_sink — 받자마자 set_hit_n 으로 쓴다`: `fakeDb`(hit-counter 시험의 대역과 같은 모양)로 메시지 하나 → `write` 가 그 날짜 행으로 한 번.
  - `test/hit-counter.test.js` 의 app.js 시험을 바꾼다: 워커 블록(`backstop.install('worker')` 뒤)에 `hit_counter.start_relay(` 가 있고 `hit_deps` 를 부르지 않는다. `hit_counter.start(` 는 한 곳 — 클러스터를 끈 갈래. 마스터 블록에 `cluster.on('message'` 와 `HIT_MSG` 와 `hit_counter.start_relay(` 가 있다. `write: db_sql.set_hit_n` 단정은 그대로.
- [ ] **Step 2: 실패 확인** — `node --test test/hit-relay.test.js test/hit-counter.test.js` → FAIL.
- [ ] **Step 3: 구현**
  - `hit_counter.js`: `take`/`put_back` 을 쓰는 `relay` · `start_relay`, `put_back` 위에 검사를 얹은 `add_rows`. 머리말 "경계" 문단을 §6.7 로 고친다(워커는 세고 보내기만, 쓰는 곳은 관리 프로세스).
  - 워커: `hit_counter.start_relay(function (rows, cb) { try { process.send({ type: hit_counter.HIT_MSG, rows: rows }, cb); } catch (e) { cb(e); } })`.
  - 마스터: `cluster.on('message', function (w, msg) { if (msg && msg.type === hit_counter.HIT_MSG) { hit_counter.add_rows(msg.rows); } })` 와 `hit_counter.start_relay(function (rows, cb) { if (!manage) { return cb(new Error('관리 프로세스 없음')); } manage.send({ type: hit_counter.HIT_MSG, rows: rows }, cb); })`. 마스터 블록 안, 포크 전에 건다.
  - 관리 프로세스(`server.js`): DB 연결 뒤 `hit_sink.install(process, { getConnection: db.getConnection, release: db.release, write: db_sql.set_hit_n })`.
  - 클러스터를 끈 갈래(`app.js:691`)는 `hit_counter.start(hit_deps())` 그대로.
- [ ] **Step 4: 통과 확인** — `npm test` PASS. 로컬에서 `node mobius.js` 로 띄우고 요청 몇 건 뒤 70초 기다려 `hit` 표의 오늘 행이 늘었는지 본다.
- [ ] **Step 5: Commit** — `git commit -m "hit 쓰기를 관리 프로세스로 — 워커는 세어 마스터에 보내고, 마스터가 관리 프로세스에 넘긴다"`

### Task 4: 마이그레이션 030 — 계정 표 넷

**Files:**
- Create: `migrations/030-console-accounts.js`, `test/console-tables.test.js`, `test/mysql/console-tables.test.js`
- Modify: `mobius/db/mobiusdb.sql`(표 넷 + 이력 행), `mobius/db/mobiusdb_sqlite.sql`(표 넷, 끝의 UNIQUE 절 **앞**), `test/db-bootstrap.test.js:47-118`

**Interfaces:**
- Produces: 표와 컬럼(두 백엔드 같은 이름). MySQL 표 옵션은 `acp_audit` 와 같게.

| 표 | 컬럼 | 키 |
|---|---|---|
| `console_account` | `aid` int unsigned auto · `login` varchar(32) utf8_bin · `pw_hash` varchar(200) · `role` varchar(8)(`user`/`admin`) · `status` varchar(12)(`active`/`suspended`) · `must_change` tinyint 0/1 · `ae_quota` int unsigned 기본 20 · `created_at` varchar(15) · `last_login` varchar(15) NULL | PK aid · UNIQUE login · (role, status) |
| `console_ae_link` | `aei` varchar(45) utf8_bin · `aid` int unsigned · `via` varchar(8)(`create`/`approve`/`admin`) · `linked_at` varchar(15) | PK aei · (aid) |
| `console_link_request` | `rid` int unsigned auto · `aid` · `aei` varchar(45) utf8_bin · `memo` varchar(500) 기본 '' · `status` varchar(10)(`pending`/`approved`/`rejected`) · `requested_at` · `decided_at` NULL · `decided_by` int unsigned NULL | PK rid · (status, rid) · (aei, status) · (aid, status) |
| `console_log` | `lid` bigint unsigned auto · `at` varchar(15) · `aid` int unsigned NULL · `login` varchar(32) utf8_bin · `role` varchar(8) · `action` varchar(40) · `target` varchar(400) 기본 '' · `result` varchar(20) | PK lid |

  외래키는 두지 않는다(계정을 지워도 기록은 남는다 — `login` 을 그때 값으로 적는다). 콘솔 기록은 `lid` 내림차순으로 쪽을 넘긴다(auto increment 라 시각 순서와 같다 — 시각 인덱스를 따로 두지 않는다, §6.11 을 이것으로 정한다).
- Produces: `030-console-accounts` — `backends: ['mysql']`, `autoApply: true`. `inspect` 는 `information_schema.tables` 에서 넷이 다 있으면 적용된 것으로. `up` 은 `CREATE TABLE IF NOT EXISTS` 넷만 낸다(인덱스는 표 정의 안). SQLite 는 스키마 파일이 기동마다 만든다(027 과 같은 방식) — SQLite 이력 행은 없다.

- [ ] **Step 1: 실패하는 시험**
  - `test/db-bootstrap.test.js`: 자동 적용 목록에 `'030-console-accounts'` 를 더한다. DDL 가드에 좁은 예외를 단다 — `NEW_TABLES_ONLY = ['030-console-accounts']` 에 든 것은 소스 정규식 대신 `up()` 을 가짜 ctx 로 돌려, `information_schema` 조회가 아닌 문장이 모두 `/^\s*create table if not exists\b/i` 이고 `alter`·`drop`·`create index` 가 없음을 단정한다. 그 밖의 마이그레이션 가드는 그대로.
  - `test/console-tables.test.js`: `MOBIUS_SQLITE_PATH` 임시 파일로 SQLite 를 열어 표 넷과 컬럼이 위 표대로 있다. 두 스키마 파일을 파싱해 표 넷의 컬럼 이름 집합이 같다. 기동을 두 번 해도 오류가 없다.
  - `test/mysql/console-tables.test.js`: 레인 DB 에서 표 넷을 지우고 030 `up` → 표가 생기고 `inspect` 가 적용됨, 한 번 더 `up` → 오류 없음. `console_ae_link.aei` · `console_account.login` 의 콜레이션이 `utf8mb3_bin`(또는 `utf8_bin`).
- [ ] **Step 2: 실패 확인** — `node --test test/db-bootstrap.test.js test/console-tables.test.js` → FAIL.
- [ ] **Step 3: 구현** — 마이그레이션 파일(머리말에 "새 빈 표라 데이터 양과 무관하게 즉시 끝난다 — autoApply 의 예외" 를 적는다), 두 스키마 파일, `mobiusdb.sql` 이력 마지막 줄 `('029-…', …, NULL);` 를 `,` 로 바꾸고 `('030-console-accounts', '20261223T000000', NULL);` 를 더한다.
- [ ] **Step 4: 통과 확인** — `npm test` PASS(`schema-drift` · `sqlite-fresh-ledger` · `usesqlite-single-reader` 의 두 스키마 대조 포함). `npm run test:mysql` PASS(`schema-fresh` 의 "남은 것 010 뿐" 포함).
- [ ] **Step 5: Commit** — `git commit -m "마이그레이션 030 — 콘솔 계정·연결·연결 요청·기록 표 넷"`

### Task 4a: `sql_action.js` 파일 안 정리 — 동작 그대로

사용자 요청(2026-12-23): 콘솔 작업을 하면서 `sql_action.js` 도 정리한다. 이 작업은 파일을 나누기 전에 쓰지 않는 코드와 같은 모양의 반복만 걷는다. 7579 의 동작과 내는 SQL 은 바뀌지 않는다.

**Files:**
- Modify: `mobius/sql_action.js`, `test/discovery-cte.test.js`, `test/converted-queries.test.js`, `test/hd-dispatch.test.js`(또는 새 `test/hd-update-sql.test.js`)

**Interfaces:**
- Produces: 내보내는 이름에서 `build_descendant_sql` · `select_cb` · `_has_size_filter` · `_make_scan_cursor` 가 빠진다. 그 밖의 이름과 시그니처는 그대로다(`update_hd_*` 여덟 개 포함 — `resource.js` 가 이름으로 부른다).

- [ ] **Step 1: 실패하는 시험**
  - `update_hd_* 여덟 개가 내는 문장이 정리 전과 같다` — 고치기 **전에** 지금 코드로 여덟 함수의 문장(`sql` · `bindings`, lookup 갱신과 fcnt 갱신 둘)을 대역 커넥션으로 받아 시험에 글자 그대로 적는다(`dooLk`: `lock` · `bat`: `lvl` · `tempe`: `curT0` · `binSh`: `powerSe` · `fauDn`: `sus` · `colSn`: `colSn` · `brigs`: `brigs` · `color`: `red green blue`). 값이 `undefined` 인 속성 하나도 같이 적는다 — 지금 코드는 `obj[c]` 를 그대로 넘긴다(빈 문자열로 바꾸지 않는다).
  - `test/discovery-cte.test.js` 의 `build_descendant_sql` 호출부 0 단정과 그 함수를 부르는 시험을 지우고, 대신 `sql_action 이 build_descendant_sql 을 내보내지 않는다` 를 둔다.
  - `test/converted-queries.test.js` 의 `select_cb` 시험 둘을 지우고 `select_cb 를 내보내지 않는다` 를 둔다.
- [ ] **Step 2: 실패 확인** — `node --test test/discovery-cte.test.js test/converted-queries.test.js` → 새 단정이 FAIL(`hd` 시험은 지금 코드에서 PASS 여야 한다 — 기준이다).
- [ ] **Step 3: 정리**
  - `build_descendant_sql` 과 그 앞 주석 덩이를 지운다. 그 주석의 이유 셋(조인으로 쓰면 590만 건 컨테이너에서 filesort 30초 · ofst 페이지마다 경로가 달라 2,806건 중 248건 유실 · 그래서 한 질의 모양은 언제나 배치 경로)은 `search_lookup` 의 "경로는 하나다" 주석에 세 줄로 옮긴다.
  - `select_cb` 를 지운다(mn·asn CSE 전용이었고 호출부 0).
  - `exports._has_size_filter` · `exports._make_scan_cursor` 줄만 지운다(시험도 안 쓴다. 함수는 안에서 쓴다).
  - `update_hd_*` 여덟 개를 `BODY_UPDATES` 옆의 표 하나(이름 → fcnt 컬럼 목록)와 만드는 함수 하나로 접는다. 행은 `row[c] = obj[c]` 로 만든다(바꾸지 않는다). 내보내는 이름은 그대로.
  - `if (!err) { callback(err, results); } else { callback(err, results); }` 처럼 **두 갈래가 글자까지 같은** 곳만 한 줄로 줄인다. 한 글자라도 다르면 두지 않고 그대로 둔다.
  - 주석은 지우는 코드에 붙은 것만 고친다. 그 밖의 "예전에는 …" 주석은 그대로 둔다.
- [ ] **Step 4: 통과 확인** — `npm test` PASS · `npm run test:mysql` PASS. `node tools/classify-sql.js` 가 여전히 100% 다.
- [ ] **Step 5: Commit** — `git commit -m "sql_action 정리 — 쓰지 않는 옛 discovery 경로·select_cb·시험 훅을 지우고, hd 갱신 여덟 개를 표로 접는다"`

### Task 4b: `sql_action.js` 를 영역별 파일로 나눈다 — 순수 이동

**Files:**
- Create: `mobius/sql/<영역>.js` 여럿, `mobius/sql/common.js`(여러 영역이 쓰는 내보내지 않는 함수·상수), `test/lib/sql_source.js`, `test/sql-split.test.js`
- Modify: `mobius/sql_action.js`(모아 내보내기만), 소스 글자를 읽는 시험 12개(`periodic-loop-sync-callback` · `discovery-cte` · `body-insert-table` · `sqli-regression` · `sub-entry` · `disable-retrieval` · `no-extra-api` · `merged-branches` · `sub-audit` · `counter-read` · `acp-refs` · `rid`), `test/core-invariants.test.js`(허용 목록의 `mobius/sql_action.js` 를 그 코드가 옮겨 간 파일로), `tools/classify-sql.js`(파일을 읽으면)

**Interfaces:**
- Produces: `require('./sql_action')`(또는 `../sql_action`)가 내는 이름의 집합이 Task 4a 끝과 같다. 하위 파일의 내보내기는 서로 겹치지 않는다.
- Produces: `test/lib/sql_source.js` — `read() → string`(`mobius/sql_action.js` 와 `mobius/sql/*.js` 를 이름 순으로 이은 글자, 주석 그대로), `file_of(name) → string`(그 이름을 `exports.<name> =` 으로 정의한 파일의 저장소 상대 경로).
- Produces: 콘솔 질의 자리 `mobius/sql/console.js` 는 이 작업에서 만들지 않는다(Task 5).

나누는 단위(영역 이름이 곧 파일 이름이다. 경계의 함수 몇 개는 구현자가 정하고 보고에 적는다): `hit` · `ids`(`get_ri_sri*` · `select_member_types`) · `create`(`insert_*` · `BODY_TABLES` · `create_cin`) · `read`(대상 조회 · `select_resources_in` · `select_csr*` · `select_ae` · `select_lookup` · `select_ri_lookup` · `select_cni_parent` · `select_cnt_disr` · 구독 조회 · `select_creators_under`) · `discovery`(`sanitize_discovery_query` 부터 `search_lookup` · `select_spec_ri` · `search_parents_lookup_all` · `select_in_ri_list`) · `edge`(la · ol) · `acp`(요청 경로의 ACP 조회와 콘솔 ACP 조회 · 감사) · `update`(`update_*` · `BODY_UPDATES` · hd 표 · `update_sub`) · `counters`(cni · cbs · 정합 · 스윕 · 한도 밖 cin · 부모 st · `delete_oldest`) · `delete` · `expiry` · `orphan` · `audit`(합계 · 구독 끝점 · cin 쪽 · `audit_subscriptions`). 한 파일이 1,600줄을 넘으면 보고에 적는다.

- [ ] **Step 1: 실패하는 시험** — `test/sql-split.test.js`
  - `모아 내보낸 이름이 정리 뒤 목록과 같다` — 4a 끝의 이름 목록(정렬)을 시험에 글자로 적는다.
  - `하위 파일끼리 내보내는 이름이 겹치지 않는다`, `sql_action.js 에는 함수 정의가 없다`(모아 내보내기와 `global.max_lim` 만).
  - `하위 파일은 module.exports 를 바꿔 끼우지 않는다` — 서로 require 가 돌아서 나중에 채워지는 `exports` 객체를 써야 한다.
  - `모아 내보낸 함수를 바꿔 끼우면 안쪽 호출도 그것을 쓴다` — `sql_action.update_lookup` 을 대역으로 바꾸고 `sql_action.update_cnt` 를 부르면 대역이 불린다. `sql_action.insert_lookup` 을 바꾸고 `insert_cnt` 도 같다(지금 시험들이 `db_sql.<이름> = …` 으로 바꿔 끼운다 — 7종 이상).
- [ ] **Step 2: 실패 확인** — `node --test test/sql-split.test.js` → FAIL.
- [ ] **Step 3: 나눈다**
  - 함수와 상수를 **글자 그대로** 옮긴다. 바꾸는 것은 셋뿐이다: ① 각 하위 파일 머리에 `var _this = require('../sql_action');` — 그래서 `_this.<이름>(` 호출이 부르는 순간 모아 내보낸 객체를 거친다(바꿔 끼운 대역이 지금처럼 먹힌다) ② 안쪽의 `exports.<이름>(` 호출 넷(`select_resource_from_url` · `create_cin`)을 `_this.<이름>(` 으로 ③ 여러 파일이 쓰는 내보내지 않는 함수·상수(`put_r3` 등)는 `common.js` 로 옮겨 이름으로 require 한다. require 하는 모듈(`facade` · `moment` · `db_errors` · `url` · `poa_util` · `con_value` · `responder`)은 쓰는 파일만 가져간다.
  - `sql_action.js` 는 머리말 저작권 주석 + `global.max_lim = 2000;`(지금처럼 하위 파일보다 먼저) + 하위 파일을 정한 순서로 require 해 `Object.keys(m).forEach` 로 `exports` 에 옮겨 담는다(같은 이름이 두 번 오면 던진다).
  - 옮긴 뒤 검사 스크립트로 확인한다: 옛 파일(4a 커밋)의 최상위 문장(함수 정의 · `exports.x =` · `var` · 주석 덩이)이 새 파일들 중 정확히 한 곳에 글자 그대로 있다(위 ①②③ 자리만 예외). 스크립트는 저장소에 두지 않고 결과를 보고에 붙인다.
  - 소스 글자를 읽는 시험은 `readFileSync('…/sql_action.js')` 를 `sql_source.read()` 로 바꾼다. 특정 함수의 파일을 봐야 하면 `file_of`.
  - `node tools/classify-sql.js` 가 새 파일들을 읽게 한다(지금 sql_action 하나만 읽으면).
- [ ] **Step 4: 통과 확인** — `npm test` PASS · `npm run test:mysql` PASS · `node tools/classify-sql.js` 100% · `node tools/explain-check.js` 는 운영 DB 용이라 돌리지 않는다(로컬 MySQL 에 돌릴 수 있으면 돌려 결과를 적는다).
- [ ] **Step 5: Commit** — `git commit -m "sql_action 을 영역별 파일로 나눈다 — mobius/sql/*.js 로 옮기고 sql_action.js 는 모아 내보내기만, 함수 본문은 그대로"`

### Task 5: 계정 규칙과 저장

**Files:**
- Create: `mobius/manage/accounts.js`, `test/manage_app_helper.js`, `test/manage-accounts.test.js`
- Modify: `mobius/sql_action.js`(계정 질의)

**Interfaces:**
- Produces (sql_action, 모두 `callback(err, result)`):
  - `insert_console_account(conn, row, cb(err, aid))` — row 는 표의 컬럼
  - `select_console_account(conn, aid, cb(err, row|null))` · `select_console_account_by_login(conn, login, cb(err, row|null))`
  - `update_console_account(conn, aid, fields, cb(err))` — fields 는 `login · pw_hash · role · status · must_change · ae_quota · last_login` 중 일부
  - `delete_console_account(conn, aid, cb(err))` — 계정 행만
  - `count_console_admins(conn, opts{ settled }, cb(err, n))` — 활성 관리자 수, `settled` 면 `must_change = 0` 인 것만
  - `select_console_accounts(conn, cb(err, rows))` — 전체 목록 + 연결 AE 수(`console_ae_link` 집계)
- Produces (`accounts.js`):
  - `DEFAULT_LOGIN = 'admin'`, `DEFAULT_PASSWORD = 'admin'`, `LOGIN_RE = /^[a-z0-9_.-]{3,32}$/`, `PASSWORD_MIN = 8`, `DEFAULT_QUOTA = 20`
  - `check_login(login) → null | 'BAD_LOGIN'`, `check_password(pw) → null | 'BAD_PASSWORD'`
  - `hash_password(pw, cb(err, stored))` — `stored = 'scrypt$16384$8$1$<salt b64>$<hash b64>'`(keylen 64, salt 16바이트)
  - `verify_password(pw, stored, cb(err, ok))` — 저장 문자열의 파라미터로 다시 계산해 `timingSafeEqual`. 모양이 틀리면 `ok=false`.
  - `ensure_default_admin(conn, cb(err, created))` — 활성 관리자가 없으면: 아이디 `admin` 인 계정이 있으면 그 계정을 관리자·활성·비밀번호 `admin`·`must_change=1` 로, 없으면 새로 만든다.
  - `create_account(conn, { login, password, role }, cb(err, aid))` — 규칙 검사 후 해시·삽입. 중복이면 `err.code = 'LOGIN_TAKEN'`.
  - `guard_last_admin(conn, aid, change, cb(err))` — `change` 가 `'demote' | 'suspend' | 'delete'` 이고 그 계정이 마지막 활성 관리자면 `err.code = 'LAST_ADMIN'`.
  - `signup_open(conn, cb(err, open))` — `count_console_admins({ settled: true }) > 0`.
- Produces (`test/manage_app_helper.js`): `boot(opts) → { url, db, conn?, cse, login(login, pw) → cookie, seed(login, pw, role, extra) → aid, close() }` — SQLite 임시 DB(`MOBIUS_SQLITE_PATH`)에 실제 어댑터로 붙고 `mobius/manage/api.js` 의 `install` 을 임시 포트에 띄운다. 가짜 CSE 는 `test/admin_app_helper.js` 의 엄격한 대역을 export 해서 같이 쓴다(Origin · RI · RVI · `;ty=` 검사 그대로).

- [ ] **Step 1: 실패하는 시험** — `test/manage-accounts.test.js`(실제 SQLite)
  - `check_login — 소문자·숫자·_.- 3~32자만`: `'ab'`·`'A1b'`·`'a b'`·33자 → `BAD_LOGIN`, `'a.b-c_1'` → null
  - `check_password — 8자 미만은 BAD_PASSWORD`
  - `hash_password — 같은 비밀번호도 솔트가 달라 저장값이 다르고 verify 는 둘 다 참`
  - `verify_password — 틀린 비밀번호·깨진 저장값은 거짓`
  - `ensure_default_admin — 빈 표에 admin/admin 관리자를 must_change 로 만들고, 두 번째는 만들지 않는다`
  - `ensure_default_admin — 활성 관리자가 없고 아이디 admin 이 있으면 그 계정을 되살린다`
  - `guard_last_admin — 마지막 활성 관리자는 내리기·정지·삭제 모두 LAST_ADMIN, 관리자가 둘이면 된다`
  - `signup_open — must_change 인 관리자만 있으면 닫힘, 바꾼 관리자가 하나라도 있으면 열림`
  - `create_account — 같은 아이디는 LOGIN_TAKEN`
- [ ] **Step 2: 실패 확인** — `node --test test/manage-accounts.test.js` → FAIL.
- [ ] **Step 3: 구현** — sql_action 질의(knex 빌더), `accounts.js`.
- [ ] **Step 4: 통과 확인** — `npm test` PASS.
- [ ] **Step 5: Commit** — `git commit -m "콘솔 계정 — 아이디·비밀번호 규칙, scrypt 해시, 기본 관리자, 마지막 관리자 보호"`

### Task 6: 로그인 · 가입 · 자격 변경 · 게이트 — `adminPassword` 를 없앤다

**Files:**
- Create: `mobius/manage/auth.js`, `mobius/manage/routes_auth.js`, `mobius/manage/console_log.js`, `test/manage-auth.test.js`
- Modify: `mobius/manage/api.js`(옛 비밀번호 로그인·게이트 삭제, `routes_auth.install` 을 맨 앞에), `mobius/manage/server.js`(`adminPassword` 읽기·종료 삭제, 기동 때 `ensure_default_admin`, `ctx.sessions` 생성), `mobius/sql_action.js`(`insert_console_log` · `select_console_log`), `mobius/conf_schema.js`(`adminPassword` 삭제), `test/admin_app_helper.js`(`login()`), `test/conf-schema.test.js:526-530`, `test/conf-web-removed.test.js`(콘솔 키 6 → 5), `test/core-invariants.test.js`(새 줄), `test/admin-api-session.test.js`

**Interfaces:**
- Consumes: Task 5 의 `accounts.*`.
- Produces (`auth.js`):
  - `kind(req) → 'local' | 'https' | 'insecure'` — 원격 주소가 루프백(`127.0.0.1` · `::1` · `::ffff:127.0.0.1`)이고 `X-Forwarded-Proto` 가 있으면 그 값이 `https` 일 때 `'https'` 아니면 `'insecure'`, 루프백이고 헤더가 없으면 `'local'`, 루프백이 아니면 `'insecure'`.
  - `client_ip(req)` — 루프백이고 `X-Forwarded-For` 가 있으면 쉼표로 나눈 마지막 값(공백 제거), 아니면 원격 주소.
  - `same_origin(req) → boolean` — `Origin` 헤더가 없으면 참. 있으면 `(kind==='https' ? 'https' : 'http') + '://' + req.headers.host` 와 같아야 참.
  - `Sessions({ ttlMs })` — `create({ aid, login, role, must_change }) → token`(32바이트 hex), `get(token) → session|null`(만료면 지우고 null), `drop(token)`, `drop_account(aid)`, `update_account(aid, fields)`(로그인한 사람 자신의 must_change·login 갱신용).
  - `Limiter({ windowMs, max })` — `hit(key) → count`, `over(key) → boolean`, `clear(key)`. 계정 잠금은 `Limiter({ windowMs: 15분, max: 5 })` 가 넘은 뒤 `lockMs`(15분) 동안 `locked(key)` 가 참.
  - 상수 `SESSION_TTL_MS = 8h`, `COOKIE = 'mobius_console'`, `LOGIN_ACCOUNT = { max: 5, windowMs: 15*60e3, lockMs: 15*60e3 }`, `LOGIN_IP = { max: 20, windowMs: 15*60e3 }`, `SIGNUP_IP = { max: 5, windowMs: 60*60e3 }`.
- Produces (`console_log.js`): `record(ctx, actor, action, target, result)` — `actor = { aid, login, role }`. 커넥션을 빌려 `insert_console_log` 하고 반납, 실패는 로그만 남긴다. `target` 의 BMP 밖 문자는 `?` 로 바꾸고 400자로 자른다.
- Produces (sql_action): `insert_console_log(conn, entry, cb(null))`(실패는 로그만, `insert_acp_audit` 처럼), `select_console_log(conn, { beforeId, limit=50(상한 200) }, cb(null, { rows, more, nextId }))`.
- Produces (라우트, 본문은 JSON, 오류는 `{ error: '<코드>', message }`):

| 메서드 · 경로 | 세션 | 동작 |
|---|---|---|
| `POST /api/login {login, password}` | 없음 | `kind==='insecure'` → 400 `INSECURE`. IP 초과 → 429 `TOO_MANY`. 계정 잠금 → 423 `LOCKED`. 아이디 없음·비밀번호 틀림 → 401 `BAD_CREDENTIALS`(같은 문구, 실패를 센다 — 5번째에 잠그고 `console_log` `login_locked`). 맞았는데 `password === DEFAULT_PASSWORD` 이고 `kind !== 'local'` → 403 `DEFAULT_PASSWORD_LOCAL_ONLY`. 정지 → 403 `SUSPENDED`. 성공 → 쿠키 `mobius_console=<token>; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`(+ `kind==='https'` 면 `; Secure`), `last_login` 갱신, `{ login, role, mustChange }` |
| `POST /api/logout` | 있으면 | 세션을 지우고 쿠키를 비운다 |
| `GET /api/signup/open` | 없음 | `{ open }` |
| `POST /api/signup {login, password}` | 없음 | insecure → 400 `INSECURE`. 닫힘 → 403 `SIGNUP_CLOSED`. IP 초과 → 429. `login === 'admin'` → 400 `RESERVED_LOGIN`. 규칙 → 400. 중복 → 409 `LOGIN_TAKEN`. 성공 → `user` · `active` · `must_change=0` 으로 만들고 바로 세션 쿠키(201) |
| `GET /api/session` | 필요 | `{ login, role, mustChange }` |
| `POST /api/account/credentials {current, login?, password}` | 필요(must_change 여도) | insecure → 400. `current` 틀림 → 401 `BAD_CREDENTIALS`. 새 비밀번호 규칙 → 400. `login` 을 주면 규칙 검사, `admin` 은 지금 아이디가 `admin` 인 계정만 그대로 쓸 수 있다, 중복 409. 저장 → `must_change=0`, 그 계정의 세션을 모두 끊고 이 요청에 새 세션 쿠키 |

  게이트(`/api` 의 모든 요청 앞): POST·PUT·DELETE 는 `same_origin` 이 거짓이면 403 `BAD_ORIGIN`(로그인·가입 포함). `/login` · `/logout` · `/signup` · `/signup/open` 은 세션 없이 통과. 그 밖은 세션 없으면 401 `NO_SESSION`. `must_change` 면 `/session` · `/account/credentials` · `/logout` 만, 나머지는 403 `MUST_CHANGE`. `/me/*` 는 역할 무관. 그 밖(지금 관리자 라우트 전부와 `/admin/*`)은 `role === 'admin'` 만, 아니면 403 `ADMIN_ONLY`. 게이트는 DB 를 읽지 않는다.
- Produces: `install(app, ctx)` 의 `ctx` 에 `sessions`(server.js 가 만든다)와 `auth`(limiter 들)를 담는다. `test/admin_app_helper.js` 의 `login()` 은 `ctx.sessions.create({ aid: 1, login: 'root', role: 'admin', must_change: false })` 로 쿠키를 만든다 — 옛 관리자 라우트 시험은 인증이 아니라 라우트를 본다. 인증 자체는 아래 시험이 실제 SQLite 로 본다.

- [ ] **Step 1: 실패하는 시험** — `test/manage-auth.test.js`(`manage_app_helper`, 실제 SQLite)
  - `kind — 루프백+https 헤더는 https, 루프백+http 헤더는 insecure, 루프백 헤더 없음은 local, 바깥 주소는 insecure`(가짜 req 객체)
  - `client_ip — X-Forwarded-For 의 마지막 값`
  - `로그인 — X-Forwarded-Proto: http 면 400 INSECURE`
  - `로그인 — 기본 비밀번호 그대로인 계정은 local 에서만, https 헤더면 403 DEFAULT_PASSWORD_LOCAL_ONLY`
  - `must_change 계정은 자격 변경·세션·로그아웃 말고 403 MUST_CHANGE`
  - `기본 관리자를 바꾸기 전에는 가입이 403 SIGNUP_CLOSED, 바꾼 뒤에는 201 과 세션`
  - `가입 아이디 admin 은 400 RESERVED_LOGIN`
  - `로그인 5번 실패면 그 계정이 423 LOCKED, 맞는 비밀번호도 15분 동안 423, console_log 에 login_locked 한 줄`
  - `같은 IP 의 로그인 21번째는 429`, `같은 IP 의 가입 6번째는 429`
  - `X-Forwarded-Proto https 면 https://<Host> 를 같은 출처로 본다 — 다른 Origin 의 POST 는 403 BAD_ORIGIN`
  - `https 로 들어온 로그인의 쿠키에만 Secure 가 붙는다`
  - `자격 변경 — 그 계정의 다른 세션이 끊기고 이 요청은 새 쿠키로 계속된다`
  - `사용자 역할은 /api/acp 등 관리자 라우트가 403 ADMIN_ONLY, /api/me/* 는 통과`
  - `기록 쓰기 실패는 작업을 막지 않는다`(console_log 표를 지운 DB 에서 잠금이 여전히 동작)
  - `기록의 target 은 BMP 밖 문자를 ? 로 바꾸고 400자로 자른다`
  - `adminPassword 는 표에도 코드에도 없다` — `test/core-invariants.test.js` 에 `{ name: '콘솔 비밀번호 키(adminPassword) — 계정이 대신한다', re: /adminPassword/, scope: 'runtime' }`.
- [ ] **Step 2: 실패 확인** — `node --test test/manage-auth.test.js` → FAIL.
- [ ] **Step 3: 구현** — `auth.js` · `routes_auth.js` · `console_log.js` · sql_action 기록 질의. `api.js` 에서 `SESSION_TTL_MS` · `password_matches` · 옛 `/api/login` · 옛 게이트를 지우고 `routes_auth.install(app, ctx)` 를 맨 앞에 건다. `server.js` 는 DB 연결 뒤 `ensure_default_admin` → listen, 만들었으면 `[manage] 기본 관리자 admin/admin 을 만들었다 — 서버에서(127.0.0.1:7580 또는 ssh -L) 로그인해 바꾼다` 를 찍는다. `conf_schema` 에서 `adminPassword` 를 지우고 `test/conf-schema.test.js:526-530` 은 "콘솔 리더가 adminOrigin 을 읽는다" 로 바꾼다.
- [ ] **Step 4: 통과 확인** — `npm test` PASS(옛 `admin-*` 시험은 새 `login()` 으로).
- [ ] **Step 5: Commit** — `git commit -m "콘솔 계정 로그인·가입·자격 변경과 역할 게이트 — adminPassword 를 지운다"`

### Task 7: 서버 CLI 재설정 — `tools/console-account.js reset <아이디>`

**Files:**
- Create: `tools/console-account.js`, `test/console-account-cli.test.js`
- Modify: `mobius/manage/accounts.js`(`reset_password`), `package.json`(스크립트는 더하지 않는다 — `node tools/console-account.js` 로 부른다)

**Interfaces:**
- Produces: `accounts.reset_password(conn, login, password, cb(err))` — 규칙 검사, 해시 저장, `must_change=1`, `status='active'`. 계정이 없으면 `err.code = 'NO_ACCOUNT'`.
- Produces: CLI — 진입 순서는 다른 도구와 같다(`conf_load({ wizard: false, strict: true })` → `db.connect`). 새 비밀번호는 프롬프트로만 두 번 받는다(`mobius/setup_prompt.js` 의 마스킹), 인자로 받지 않는다. 비-TTY 면 거절. 끝나면 "이미 로그인된 세션은 관리 프로세스가 다시 뜰 때까지 남는다" 를 찍는다. 종료 코드 0 성공 · 1 실패 · 2 사용법.

- [ ] **Step 1: 실패하는 시험**
  - `reset_password — must_change 가 켜지고 정지가 풀리며 새 비밀번호로만 verify 된다`
  - `reset_password — 없는 아이디는 NO_ACCOUNT, 8자 미만은 BAD_PASSWORD`
  - `CLI — 인자가 없으면 2, 비-TTY 면 1 이고 비밀번호를 묻지 않는다`(자식 프로세스로, stdin 파이프)
- [ ] **Step 2: 실패 확인** — `node --test test/console-account-cli.test.js` → FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm test` PASS. 로컬 터미널에서 `node tools/console-account.js reset admin` 을 한 번 손으로 돌려 본다.
- [ ] **Step 5: Commit** — `git commit -m "콘솔 계정 재설정 CLI — 관리자가 모두 비밀번호를 잊었을 때 서버에서"`

### Task 8: AE 연결 · 연결 요청 · 소유 확인

**Files:**
- Create: `mobius/manage/ownership.js`, `mobius/manage/links.js`, `mobius/manage/routes_me.js`, `mobius/manage/routes_admin.js`, `test/manage-ownership.test.js`, `test/manage-links.test.js`
- Modify: `mobius/sql_action.js`, `mobius/manage/api.js`(두 묶음 설치)

**Interfaces:**
- Produces (sql_action):
  - `select_ancestor_rows(conn, ri, cb(err, rows))` — `ri` 를 `/` 마다 자른 접두 전부(자기 포함)를 `lookup where ri in (…)` 한 번으로, 컬럼 `ri, pi, ty, sri`
  - `select_ae_rows_by_aei(conn, aeis, cb(err, rows))` — `lookup where ty = 2 and sri in (…)`, 컬럼 `ri, rn, sri, lbl, ct, lt, et, acpi`
  - `select_console_links_by_aid(conn, aid, cb)` · `select_console_link(conn, aei, cb(err, row|null))` · `insert_console_link(conn, row, cb(err))`(중복이면 `db/errors` 의 중복 술어가 참인 오류) · `delete_console_link(conn, aei, cb)` · `delete_console_links_by_aid(conn, aid, cb)`
  - `insert_console_link_request(conn, row, cb(err, rid))` · `select_console_link_request(conn, rid, cb)` · `select_console_link_requests(conn, { status }, cb)`(요청자 `login` 을 붙여) · `select_console_link_requests_by_aid(conn, aid, { status }, cb)` · `update_console_link_request(conn, rid, fields, cb)` · `reject_other_link_requests(conn, aei, except_rid, decided_by, at, cb)` · `delete_console_link_requests_by_aid(conn, aid, { status }, cb)`
- Produces (`ownership.js`, 순수): `ancestor_paths(ri) → string[]`, `owning_ae(rows, ri) → row|null` — `ri` 행에서 시작해 `ty == 2` 를 만나면 그 행, 부모 행(`pi` 와 같은 `ri`)이 없으면 null, 단계 수가 행 수를 넘으면 null.
- Produces (`links.js`): `MEMO_MAX = 500`
  - `blocked_aei(aei, ctx) → boolean` — `ctx.superUser` · `ctx.cseOrigin`(`adminOrigin`) 과 같으면 참
  - `usage(conn, aid, cb(err, n))` — 연결 수 + 대기 요청 수
  - `request_link(conn, account, aei, memo, ctx, cb(err, rid))` — 순서: 막는 aei → 400 `RESERVED_AEI` · 메모 500자 초과 → 400 `MEMO_TOO_LONG` · BMP 밖 문자(`/[\u{10000}-\u{10FFFF}]/u`) → 400 `MEMO_CHARSET` · AE 없음 → 404 `NO_AE` · 이미 연결(누구든) → 409 `ALREADY_LINKED`(소유자를 담지 않는다) · 같은 계정의 같은 aei 대기 요청 → 409 `ALREADY_REQUESTED` · 상한 → 409 `QUOTA`
  - `approve(conn, rid, admin, cb(err, aei))` — 트랜잭션(`db.transaction`) 하나: 연결 삽입(중복이면 409 `ALREADY_LINKED`, 요청은 대기 그대로) → 요청 `approved` → 같은 aei 의 다른 대기 요청 `rejected`. 대기가 아니면 409 `NOT_PENDING`
  - `reject(conn, rid, admin, cb)` · `link_created(conn, aid, aei, cb)`(via `create`) · `set_owner(conn, aei, aid|null, cb)`(via `admin`, null 이면 해제)
  - `owner_check(conn, account, ri, cb(err, { ae, aei }))` — `select_ancestor_rows` → `owning_ae` → 그 AE 의 `sri` 가 계정의 연결에 있어야 한다. 아니면 404 `NOT_FOUND`(남의 것인지 없는 것인지 가르지 않는다)
- Produces (라우트):
  - `GET /api/me/aes` → `{ aes: [{ aei, exists, ri, rn, lbl, ct, lt, et }], requests: [{ rid, aei, status, requested_at }] , quota, used }`
  - `POST /api/me/link-requests {aei, memo}` → 201 `{ rid }` · 기록 `link_request`
  - `GET /api/admin/link-requests` → 대기 요청을 aei 로 묶어 `[{ aei, ae: { rn } | null, requests: [{ rid, login, memo, requested_at }] }]`
  - `POST /api/admin/link-requests/:rid/approve` · `/reject` → 기록 `link_approve` · `link_reject`

- [ ] **Step 1: 실패하는 시험**
  - `test/manage-ownership.test.js`(순수 + 실제 SQLite): `ancestor_paths('/Mobius/a/b/c')` 가 넷. `이름에 빗금이 든 형제 AE 의 자손은 그 형제가 주인이다`(AE `a` 와 AE `a/b` 를 같은 CSEBase 아래 두고 `/Mobius/a/b/cnt` 의 주인이 `a/b`). `부모 없는 행은 주인이 없다`(lookup 에 pi 가 없는 행). `AE 자신의 주인은 자신`.
  - `test/manage-links.test.js`(실제 SQLite, `manage_app_helper`): `없는 AE 는 404 NO_AE` · `superUser · adminOrigin 과 같은 aei 는 400 RESERVED_AEI` · `메모 501자는 400` · `메모에 BMP 밖 문자가 있으면 400` · `이미 연결된 aei 는 409 이고 응답에 소유자가 없다` · `상한 20 을 넘으면 409 QUOTA` · `같은 aei 에 두 사람이 요청하고 하나를 승인하면 나머지가 rejected` · `이미 연결된 aei 의 요청을 승인하면 409 이고 요청은 그대로다` · `사용자는 연결 요청 목록(관리자 라우트)을 못 본다` · `다른 요청자의 메모는 /api/me 응답에 없다`
- [ ] **Step 2: 실패 확인** — `node --test test/manage-ownership.test.js test/manage-links.test.js` → FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm test` PASS.
- [ ] **Step 5: Commit** — `git commit -m "AE 연결과 연결 요청 — aei 로 묶고, 소유는 pi 를 따라 확인한다"`

### Task 9: 사용자 조회 API — 트리 · 상세 · cin

**Files:**
- Create: `mobius/manage/present.js`, `mobius/manage/routes_read.js`, `test/manage-read.test.js`, `test/mysql/manage-queries.test.js`
- Modify: `mobius/sql_action.js`, `mobius/manage/api.js`, `tools/explain-check.js`(새 질의 둘 EXPLAIN)

**Interfaces:**
- Consumes: `links.owner_check`(Task 8), `sql_action.select_resource_from_url(conn, ri, null, cb(err, rows))`(lookup + 타입 표 행), `cin_window.window(conn, pi, cb(err, w))` · `cin_window.hidden(w, row)` · `cin_window.target_hidden` · `cin_window.present`, `sql_action.select_cnt_disr`, `responder.as_bool`, `responder.body_of`, `resource.remove_no_value`, `global.makeObject`.
- Produces (sql_action):
  - `select_children_page(conn, pi, { after, limit }, cb(err, { rows, more, next }))` — `lookup where pi = ? and ty <> 4`, 순서 `ty, ct, ri`, 열쇠 `after = [ty, ct, ri]` 를 `ty > ? or (ty = ? and (ct > ? or (ct = ? and ri > ?)))` 로. 컬럼 `ri, rn, ty, ct, lt, et, sri`. `limit` 기본 50, 상한 200.
  - `select_cin_page(conn, pi, { before, upto, limit }, cb(err, { rows, more, next }))` — `lookup where pi = ? and ty = 4`, 순서 `ct desc, ri desc`, `before = [ct, ri]` 보다 앞, `upto = [ct, ri]`(숨는 경계) 보다 뒤만. 컬럼 `ri, rn, ct, cs`.
- Produces (`present.js`): `present(conn, row, cb(err, out))` — `out = { ty, ri, body }` 또는 `err.code` `'NOT_VISIBLE'`(한도 밖 cin) · `'RETRIEVAL_DISABLED'`(부모 cnt 의 disr 참인 cin). `body` 는 7579 의 `GET`(rcn 1)과 같은 모양: `makeObject` → cnt 면 `cin_window.present` 로 `cni`·`cbs` → `remove_no_value({ headers: { rootnm }, query: {} }, obj)` → `responder.body_of({ shape: 'single', rootnm, body: obj }, 1)`. 관리 프로세스는 `conf_load` 뒤에 `require('../resource')` 한다(그전에는 `sgn_man` 이 전역이 없어 던진다 — 2026-12-22 확인, 뒤에 남는 핸들 없음).
- Produces (`routes_read.install(app, ctx, { prefix, authorize })`): `authorize(req, ri, cb(err, { aei }))` — 사용자는 `owner_check`, 관리자는 소유 확인 없이 통과(`aei` 는 소유 AE 가 있으면 그 값).
  - `GET <prefix>/tree?ri=&cursor=&limit=` → `{ rows, next }`(cursor 는 `[ty, ct, ri]` 의 JSON 을 base64url)
  - `GET <prefix>/resource?ri=` → `{ ty, ri, body, otherCreators? }` — AE 면 `select_creators_under(conn, ae.ri)` 에서 aei 를 뺀 `[{ cr, n }]`. 숨은 cin 404 `NOT_VISIBLE`, disr 405 `RETRIEVAL_DISABLED`.
  - `GET <prefix>/cin?pi=&cursor=&limit=` → disr 참이면 `{ disabled: true, rows: [] }`, 아니면 숨는 경계를 한 번 구해 `select_cin_page`.
  - 사용자 `prefix = '/api/me'`, 관리자 `prefix = '/api/admin'`.

- [ ] **Step 1: 실패하는 시험**
  - `test/manage-read.test.js`(실제 SQLite, 리소스는 sql_action 의 insert 로 심는다): `연결되지 않은 AE 아래는 tree·resource·cin 모두 404` · `이름에 빗금이 든 형제 AE 의 자손은 그 형제의 주인에게만 보인다` · `부모 없는 행은 누구에게도 안 보인다`(관리자 경로는 보인다) · `cin con 은 받은 타입 그대로 — 0 은 숫자, "0" 은 문자열, con_type 은 없다` · `cnt 의 cni·cbs 는 보이는 cin 만 센다` · `한도 밖 cin 은 cin 목록에 없고 resource 로 읽으면 404 NOT_VISIBLE` · `disr 참인 컨테이너는 cin 목록이 disabled 이고 cin 을 읽으면 405` · `cin 목록은 최신부터, cursor 로 다음 쪽이 겹치지 않는다` · `tree 는 cin 을 내지 않는다` · `AE 상세의 otherCreators 는 aei 가 아닌 원본별 개수`
  - `test/mysql/manage-queries.test.js`: 컨테이너 하나에 cin 2,000 · 하위 cnt 30 을 심고 `select_children_page` · `select_cin_page` 의 EXPLAIN 이 `idx_lookup_pi_ty_ct` 를 쓰고 `Using filesort` 가 없다. `select_ancestor_rows` 는 PRIMARY. 두 질의 결과가 SQLite 시험과 같은 순서다.
- [ ] **Step 2: 실패 확인** — `node --test test/manage-read.test.js` → FAIL.
- [ ] **Step 3: 구현** — `tools/explain-check.js` 에 두 질의를 더한다(표본: 저장 `cni` 가 가장 큰 컨테이너).
- [ ] **Step 4: 통과 확인** — `npm test` · `npm run test:mysql` PASS.
- [ ] **Step 5: Commit** — `git commit -m "사용자 화면 조회 — 소유를 확인하고 DB 에서 읽어 7579 와 같은 모양으로 낸다"`

### Task 10: 사용자 쓰기 — 7579 로, Origin 은 소유 AE 의 aei

**Files:**
- Modify: `mobius/manage/cse.js`, `mobius/manage/routes_me.js`, `mobius/manage/api.js`(ACP 붙이기 점검을 함수로 떼어 두 라우트가 같이 쓴다)
- Create: `test/manage-me-write.test.js`, `test/admin-cse.test.js` 에 시험 추가

**Interfaces:**
- Produces (`cse.js`): 모든 메서드가 마지막 인자 `opts` 를 받고 `opts.origin` 이 있으면 `X-M2M-Origin` 이 그 값이다 — `request(method, path, body, cb, opts)` · `retrieve(ri, cb, opts)` · `remove(ri, cb, opts)` · `update(ri, rootName, attrs, cb, opts)` · `setExpiry(ri, rootName, et, cb, opts)` · `create(parentPath, ty, rootName, attrs, cb, opts)`. 없으면 지금처럼 `this.origin`.
- Produces (`api.js` 에서 뗀 함수): `attach_check(conn, ctx, target_ri, acpi_list, cb(err, { blocked: [{ cr, … }] }))` — 지금 `/api/acp/attach` 의 점검 부분.
- Produces (라우트, 사용자 쓰기는 모두 `console_log` `resource_create` · `resource_update` · `resource_delete` · `acpi_set`, 결과는 `ok` 또는 받은 rsc):

| 경로 | 허용 | Origin |
|---|---|---|
| `POST /api/me/aes {aei?, rn, api, rr}` | 부모는 CSEBase. `aei` 를 주면 그 값, 비우면 `S`. 막는 aei → 400 `RESERVED_AEI`. 다른 계정에 연결된 aei → 409 `LINKED_ELSEWHERE`. 상한 → 409 `QUOTA`. 201 이면 응답 본문 `m2m:ae.aei` 로 `link_created` | 입력한 aei 또는 `S` |
| `POST /api/me/resources {parent, ty, attrs}` | `ty` 3(rn·lbl·mni·mbs·et) · 23(rn·nu·enc.net·nct) · 1(rn·pv·pvs, 부모가 AE) · 4(con — 문자열 또는 JSON). 그 밖의 ty·속성 → 400 `NOT_ALLOWED` | `parent` 의 소유 AE 의 aei |
| `PUT /api/me/resources {ri, attrs}` | AE: lbl·et·poa·rr · cnt: lbl·mni·mbs·et · acp: pv. 그 밖 → 400 | 소유 AE 의 aei |
| `DELETE /api/me/resources?ri=&confirmAei=` | AE 면 `confirmAei === aei` 아니면 400 `CONFIRM_AEI` | 소유 AE 의 aei |
| `PUT /api/me/acpi {ri, acpi, confirm}` | 대상은 소유 AE · cnt, `acpi` 항목은 모두 같은 계정의 연결 AE 아래 ACP. 더해지는 항목이 있으면 `attach_check` — 막히는 원본이 있고 `confirm` 이 아니면 409 `WILL_BLOCK`(`blocked` 를 담는다) | 소유 AE 의 aei |

  7579 가 거절하면 `{ error: 'CSE', status, rsc, dbg, hint }` — `hint` 는 rsc `4103` → "다른 원본이 만든 리소스이거나 ACP 에 aei 가 없습니다. 관리자에게 요청하세요", `4117` → "이미 등록된 AE-ID 입니다. 연결 요청을 하세요", `4105` → "같은 이름이 있습니다". 7579 에 닿지 못하면 502 `CSE_UNREACHABLE`.

- [ ] **Step 1: 실패하는 시험** — `test/manage-me-write.test.js`(실제 SQLite + 엄격한 가짜 CSE, 가짜 CSE 가 받은 헤더를 기록)
  - `사용자 경로의 7579 요청은 모두 소유 AE 의 aei 를 Origin 으로 보낸다 — 수퍼유저·adminOrigin 은 한 번도 없다`(만들기·고치기·지우기·acpi 를 차례로)
  - `클라이언트가 보낸 origin 필드는 무시된다`
  - `연결되지 않은 AE 아래 쓰기는 404 이고 7579 로 가지 않는다`
  - `AE 만들기 — aei 를 비우면 S, 201 이면 그 aei 가 바로 연결된다`
  - `AE 만들기 — superUser 와 같은 aei 는 400 이고 7579 로 가지 않는다`
  - `AE 만들기 — 다른 계정에 연결된 aei 는 409 LINKED_ELSEWHERE`
  - `AE 지우기 — confirmAei 가 다르면 400, 지운 뒤에도 연결은 남고 exists:false`
  - `7579 가 4103 이면 hint 를 붙여 그대로 낸다`
  - `acpi 붙이기 — 막히는 원본이 있으면 409 WILL_BLOCK, confirm 이면 저장`
  - `허용 밖 속성(poa 를 cnt 에)은 400 NOT_ALLOWED`
  - `test/admin-cse.test.js`: `opts.origin 이 X-M2M-Origin 을 바꾸고, 없으면 생성자 값`
- [ ] **Step 2: 실패 확인** — `node --test test/manage-me-write.test.js test/admin-cse.test.js` → FAIL.
- [ ] **Step 3: 구현** — 사용자 라우트는 `cse.<메서드>(…, { origin: aei })` 를 직접 쓰지 않고 `as_owner(aei)` 한 함수를 거친다(그 함수만 origin 을 넣는다).
- [ ] **Step 4: 통과 확인** — `npm test` PASS.
- [ ] **Step 5: Commit** — `git commit -m "사용자 쓰기 — 7579 로 보내고 Origin 은 소유 AE 의 aei"`

### Task 11: 관리자 API — 사용자 관리 · AE 관리 · 콘솔 기록

**Files:**
- Modify: `mobius/manage/routes_admin.js`, `mobius/manage/api.js`(지금 관리자 쓰기에 기록), `mobius/manage/jobs.js`(`by`), `mobius/sql_action.js`(`select_all_ae_rows`)
- Create: `test/manage-admin.test.js`; Modify: `test/admin-jobs.test.js`

**Interfaces:**
- Produces (sql_action): `select_all_ae_rows(conn, cb(err, rows))` — `lookup where ty = 2`(`idx_lookup_ty`), 컬럼 `ri, rn, sri, lbl, ct, lt, et, cr`. AE 는 배포 572개라 관리 프로세스가 메모리에서 거르고 정렬한다.
- Produces (`jobs.js`): `start(spec)` 의 `spec.by`(아이디)를 `view()` 에 `by` 로.
- Produces (라우트, 모두 관리자만, 쓰기는 기록):

| 경로 | 동작 · 기록 |
|---|---|
| `GET /api/admin/users` | 계정 목록(`aid, login, role, status, mustChange, aeCount, aeQuota, created_at, last_login`) |
| `POST /api/admin/users/:aid/role {role}` | `guard_last_admin('demote')`, 세션 끊기 · `role_set` |
| `POST /api/admin/users/:aid/status {status}` | `guard_last_admin('suspend')`, 세션 끊기 · `status_set` |
| `POST /api/admin/users/:aid/password {password}` | 규칙 검사, `must_change=1`, 세션 끊기 · `password_reset`(값은 남기지 않는다) |
| `POST /api/admin/users/:aid/quota {quota}` | 0 이상 정수 · `quota_set` |
| `DELETE /api/admin/users/:aid` | `guard_last_admin('delete')`, 연결·대기 요청 삭제, 세션 끊기 · `account_delete` |
| `GET /api/admin/aes?q=&linked=&expired=&sort=&cursor=` | 전체 AE + 소유자 아이디. `q` 는 aei·이름 앞부분, 라벨·소유자 아이디 포함 검색. `linked` `yes/no`, `expired` `yes`, `sort` `ct`·`lt`(내림차순). 쪽 50 |
| `POST /api/admin/aes {aei?, rn, api, rr, owner?}` | Origin 은 입력한 aei 또는 `S` — **`adminOrigin` 이 아니다**. 막는 aei · 다른 계정 연결 규칙은 사용자와 같다. `owner` 가 있으면 `set_owner` · `resource_create` |
| `POST /api/admin/aes/owner {aei, aid|null}` | `set_owner` · `owner_set` |
| `DELETE /api/admin/resources?ri=` | AE 아래 어떤 리소스든(AE 면 자손째). Origin = `adminOrigin`(없으면 수퍼유저) · `resource_delete` |
| `POST /api/admin/resources/expiry {ri, et}` | `cse.setExpiry`, Origin = `adminOrigin` · `expiry_extend` |
| `PUT /api/admin/acpi {ri, acpi}` | 접근 복구 — 떼기·붙이기, Origin = `adminOrigin` · `acpi_set` |
| `GET /api/admin/log?before=&limit=` | `select_console_log` |

  지금 관리자 라우트의 쓰기(`/api/acp/save` · `/api/acp/create` · `/api/acp/attach` · `/api/jobs/*` 시작)에 `console_log.record` 를 붙이고, 작업에는 `by` 를 넘긴다.

- [ ] **Step 1: 실패하는 시험** — `test/manage-admin.test.js`
  - `마지막 활성 관리자는 내리기·정지·삭제가 409 LAST_ADMIN`
  - `정지하면 그 계정의 세션 요청이 바로 401 이고 연결은 남는다`
  - `비밀번호 재설정 뒤 그 계정은 must_change 로 로그인된다`
  - `계정 삭제 — 연결이 풀리고 대기 요청이 사라지며 기록의 login 은 남는다`
  - `관리자 AE 만들기도 aei 또는 S 를 Origin 으로 보낸다`(가짜 CSE 기록)
  - `관리자 정리 쓰기는 adminOrigin 을 Origin 으로 보낸다`
  - `AE 목록 — 연결 여부·만료로 거르고 소유자 아이디로 찾는다`
  - `콘솔 기록 — 최신부터, before 로 다음 쪽`
  - `test/admin-jobs.test.js`: `작업 view 에 시작한 계정(by)이 있다`
- [ ] **Step 2: 실패 확인** — `node --test test/manage-admin.test.js test/admin-jobs.test.js` → FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm test` PASS.
- [ ] **Step 5: Commit** — `git commit -m "관리자 화면 API — 사용자 관리, AE 관리(찾기·소유·정리·접근 복구), 콘솔 기록"`

### Task 12: 기기 연동 안내 — 새 키 `adminCsePublicUrl`

**Files:**
- Modify: `mobius/conf_schema.js`(콘솔 그룹), `mobius/manage/server.js`(`ctx.publicCseUrl`), `mobius/manage/routes_me.js`, `test/conf-web-removed.test.js`(콘솔 키 5 → 6), `test/conf-schema.test.js`
- Create: 시험은 `test/manage-me-write.test.js` 에 추가

**Interfaces:**
- Produces: 키 `adminCsePublicUrl` — `{ group: '콘솔', type: 'string', dflt: '', apply: 'restart', label: '기기가 붙는 Mobius 주소', help: '사용자 화면의 기기 연동 안내에만 쓴다. 예: http://203.0.113.10:7579 — 비우면 경로와 헤더만 보인다', valid: 빈 값 또는 /^https?:\/\/[^\s\/]+\/?$/ }`, `tier` 없음(고급). `mobius/manage/server.js` 만 읽는다.
- Produces: `GET /api/me/aes/guide?aei=` → `{ base: '<키 값, 끝 / 없이>' | null, path: '/<cseBase>/<AE rn>', origin: '<aei>' }`. AE 가 없으면 404. 소유 확인.

- [ ] **Step 1: 실패하는 시험** — `키가 비면 base 는 null 이고 path · origin 만 온다` · `키가 있으면 끝 빗금을 떼어 base 로` · `conf_schema 에 adminCsePublicUrl 이 콘솔 그룹 고급 키로 있다` · 콘솔 키 6개.
- [ ] **Step 2: 실패 확인** — FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm test` PASS. `node -e` 로 conf 키 수를 센다(mysql 34 · sqlite 35).
- [ ] **Step 5: Commit** — `git commit -m "기기 연동 안내 — 기기가 붙는 Mobius 주소 키(adminCsePublicUrl)"`

### Task 13: 콘솔 웹

**Files:**
- Modify: `admin/web/src/api.ts`, `router.ts`, `App.vue`, `types.ts`
- Create: `admin/web/src/session.ts`, `admin/web/src/views/{Login,Signup,Account,MyAes,Ae,Resource,Cin,DeviceGuide,AdminAes,LinkRequests,Users,ConsoleLog}View.vue`, `test/manage-web-api-only.test.js`

**Interfaces:**
- Consumes: Task 6·8·9·10·11·12 의 라우트와 오류 코드.
- Produces (`api.ts`): `login(login, password)` · `logout()` · `session()` · `signupOpen()` · `signup(login, password)` · `changeCredentials(current, password, login?)` · `me.aes()` · `me.linkRequest(aei, memo)` · `me.createAe(…)` · `me.tree(ri, cursor)` · `me.resource(ri)` · `me.cin(pi, cursor)` · `me.create(parent, ty, attrs)` · `me.update(ri, attrs)` · `me.remove(ri, confirmAei?)` · `me.setAcpi(ri, acpi, confirm)` · `me.guide(aei)` · `admin.users()` 등 Task 11 표의 각 경로. 모든 호출은 같은 주소의 `/api/` 로만 간다.
- Produces (`session.ts`): `{ login, role, mustChange }` 반응형 상태와 `refresh()`.
- Produces (`router.ts`): 세션이 없으면 `/login`, `mustChange` 면 `/account`, `user` 가 관리자 경로로 가면 `/me`. 사용자 경로 `/me` · `/me/ae/:aei` · `/me/r/:ri` · `/me/cin/:ri` · `/me/guide/:aei`. 관리자는 지금 `GROUPS` 에 `운영`(AE 관리 · 연결 요청 · 사용자 · 콘솔 기록)을 더하고, AE 보기는 `Ae` · `Resource` · `Cin` 화면을 `admin` 속성으로 같이 쓴다.
- 화면 문구: 쓰기 오류는 응답의 `hint` 를 먼저, 없으면 `rsc`·`dbg`. ACP 붙이기 화면은 "이 리소스를 읽는 다른 앱이 있으면 그 Origin 을 acor 에 넣어야 계속 읽습니다" 를 늘 보인다. AE 상세는 `otherCreators` 가 있으면 "콘솔에서 고치거나 지울 수 없습니다(조회는 됩니다)" 를 보인다. 사용자 ACP 만들기는 지금 `AcpCreateView` 처럼 pv 첫 규칙의 acor 에 그 AE 의 aei 를 미리 채운다. AE 지우기는 aei 를 다시 입력받고 "기기가 다시 등록해야 합니다" 를 보인다. 가입 화면은 로그인 화면에서 들어가고 `signupOpen` 이 거짓이면 링크를 숨긴다.

- [ ] **Step 1: 실패하는 시험** — `test/manage-web-api-only.test.js`: `admin/web/src` 의 `.ts`·`.vue` 에서 `fetch(` 는 `api.ts` 에만 있고, `api.ts` 가 부르는 주소 문자열은 모두 `/api/` 로 시작하며, 소스 어디에도 `:7579` · `http://` · `https://` · `ws://` 리터럴이 없다.
- [ ] **Step 2: 실패 확인** — 지금 소스가 통과하면 그대로 두고, 화면을 더한 뒤에도 통과하는지 본다(이 시험은 회귀 그물이다).
- [ ] **Step 3: 구현** — 화면 배치는 지금 관리 화면의 스타일(`style.css`)을 따른다.
- [ ] **Step 4: 통과 확인** — `cd admin/web && npm run build` 성공(`vue-tsc` 오류 0). `npm test` PASS. 로컬에서 `node mobius.js` 를 띄워 브라우저로 기본 관리자 로그인 → 자격 변경 → 가입 → AE 만들기 → 컨테이너·cin → 다른 계정으로 그 AE 가 안 보임 → 연결 요청 → 관리자 승인 → 사용자 화면에 보임까지 한 바퀴 돈다.
- [ ] **Step 5: Commit** — `git commit -m "콘솔 웹 — 로그인·가입·자격 변경, 사용자 화면, 관리자 운영 화면"`

### Task 14: 문서와 마무리 확인

**Files:**
- Modify: `admin/README.md`, `README.md`(`adminAutoStart` 문단 · 새 키), `CLAUDE.md`(디스크만)

**Interfaces:** 없음.

- [ ] **Step 1: `admin/README.md`** — 실행(관리 프로세스는 `node mobius.js` 가 늘 띄운다), 첫 로그인(서버 브라우저 또는 `ssh -L 7580:127.0.0.1:7580` 으로 `admin`/`admin` → 바꾸기), 계정·역할·연결 요청, CLI 재설정, nginx 서버 블록 예시(443 · certbot · `proxy_pass http://127.0.0.1:7580` · `proxy_set_header Host $host` · `X-Forwarded-Proto $scheme` · `X-Forwarded-For $proxy_add_x_forwarded_for` · 80 은 443 으로), 설계 §8 의 기기 쪽 표, 키 표(`adminPassword` · `adminAutoStart` 삭제, `adminCsePublicUrl` 추가).
- [ ] **Step 2: `README.md`** — `adminAutoStart` 문단을 관리 프로세스 설명으로 바꾼다.
- [ ] **Step 3: `CLAUDE.md`** — 모듈 표(`mobius/manage/*` · `keep_child` · `manage_child` · `hit_counter` 의 쓰는 곳, `admin_child` 삭제), 클러스터링 절(프로세스 넷, `pool_sizing` cpus + 3), 관리 콘솔 절(위치·계정·게이트), 키 표(mysql 34 · sqlite 35, 죽은 키 표에 `adminPassword` · `adminAutoStart`), 마이그레이션 030, 시험 파일·건수(`npm test` 로 센다).
- [ ] **Step 4: 마무리 확인**
  - `npm test` 전부 PASS — 시간에 민감한 시험이 떨어지면 그 파일만 다시 돌려 본다.
  - `npm run test:mysql` PASS.
  - 헤더 골든 — 이 브랜치 시작 커밋(`2bb33ed`)과 끝을 각각 띄워 `node tools/response-golden/headers.js` 결과가 같다.
  - `node tools/ats/run.js` 를 로컬 MySQL 에 한 번 돌려 판정이 2026-12-19 기록(통과 415 · 실패 11)과 같다.
  - `cd admin/web && npm run build` 성공.
- [ ] **Step 5: Commit** — `git add admin/README.md README.md && git commit -m "콘솔 포털 문서 — 관리 프로세스 · 계정 · nginx · 기기 연동 안내"`. 설계·계획 문서는 `git add -f docs/superpowers/specs/2026-12-22-console-portal-design.md docs/superpowers/plans/2026-12-22-console-portal.md` 로 같이 넣는다.
