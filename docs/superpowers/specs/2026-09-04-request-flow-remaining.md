# 요청 처리 흐름 — 남은 일

- **기준**: `lite` @ `61fc3be` (2026-09-04)
- **이 문서의 성격**: 계획서가 아니라 **남은 일 목록**이다. 끝난 것은 §6 에 한 줄씩만 적었다
- **앞선 문서**: [2026-08-26 요청 흐름 분석](../archive/2026-08-26-request-flow-perf-analysis.md)
  — 1,484줄. 그 문서의 결함 목록(D1~D20)은 **전부 처리됐고**, 개선 제안(§9)은
  일부만 실현됐다. 보관용이며 **읽고 계획을 세우지 말 것**

## 0. 이 문서를 읽는 법

**항목마다 `파일:행` 이 붙어 있다. 착수 전에 그 자리를 직접 열어 확인하라.**

앞선 문서가 낡아서 실제로 사고가 났다 — 2026-09-03 에 그 문서를 읽고
"캐시 모듈화가 남았다" 고 보고했는데, 그 캐시는 이미 삭제돼 있었다.
같은 날 "아웃바운드 11곳 전부 타임아웃 걸림" 이라고 적었는데 WebSocket 알림은
빠져 있었다. **문서를 신뢰하지 말고 코드를 신뢰하라.**

이 문서는 요원 14명이 7개 축으로 코드를 읽고, 나온 주장을 반증 단계에 태워
만들었다. 그래도 같은 함정에서 자유롭지 않다.

---

## 1. P0 — 기동 실패가 조용하다

### 1.1 ~~DB 커넥션을 못 얻으면 포트를 안 열고 그냥 산다~~ — **고쳤다** (`47e3a7e`, 2026-09-05)

`fail_start(역할, 이유)` 가 마스터·워커·단일 프로세스 셋 다에서 종료해 pm2 가 다시 띄운다
(`app.js` 의 `db.connect` 실패 갈래 셋). 이 문서의 제목만 갱신이 빠져 있었다(2026-09-06 확인).
아래는 고치기 전 서술이다.

```
app.js:481  db.connect((rsc) => {
app.js:483    db.getConnection((code, connection) => {
app.js:485      if (code === '200') {
app.js:525          for (var i = 0; i < cpuCount; i++) worker[i] = cluster.fork();
                    ...
app.js:552      else { console.log('[db.connect] No Connection'); }   ← 끝
```

`cluster.fork()` 가 `getConnection` 콜백의 성공 분기 **안에** 있다.
실패하면 로그 한 줄을 찍고 끝난다 — **프로세스는 살아 있고 어떤 포트도
열리지 않는다.**

워커도 같은 모양이다(`app.js:589-624`, 실패 시 `:621-623`). 워커가 죽지 않으니
`cluster.on('exit')`(`app.js:469`)이 발화하지 않아 **재포크도 안 걸린다.**
재기동 없이는 영구 결원이고, 다른 워커가 정상이면 서비스는 "느려짐" 으로만
보인다.

**왜 지금 문제인가.** MySQL 어댑터의 `connect` 는 `createPool` 만 하고 언제나
`'1'` 을 준다 — 실제 접속은 첫 `getConnection` 에서 일어난다. 기동 순간
MySQL 이 잠깐 늦거나 비밀번호가 틀리면 이 상태가 된다. 헬스체크는
"프로세스 살아 있음" 으로 보이고 요청은 전부 연결 거부다.

**고칠 방향.** 실패 시 종료(`process.exit`)해서 pm2 가 다시 띄우게 하거나,
재시도 루프를 둔다. 어느 쪽이든 **지금처럼 조용히 사는 것보다 낫다.**

---

## 2. ~~P1 — 마스터에서 도는 주기 작업~~ — **다 끝났다**

**이 절은 2026-09-04 에 크게 줄었다.** 원래 네 항목이었는데 셋이
프로토콜 프록시 3종(`pxy_mqtt`·`pxy_coap`·`pxy_ws`) 안에 있었고,
그 셋을 지우면서(`4a47c48`) 함께 사라졌다. 지운 근거와 되살릴 때 필요한
것은 [프로토콜 프록시 제거 기록](../reports/2026-09-04-protocol-proxy-removal.md)에 있다.

### 2.1 ~~주기 작업 래치에 타임아웃이 없다~~ — **고쳤다** (2026-09-04)

원래 서술은 "콜백이 유실되면 플래그가 켜진 채 남는다" 였다. 조사해 보니
**그 유실이 오늘 실제로 열려 있었고, 기전이 서술과 달랐다.**

#### 진짜 원인 — 동기 재귀에 의한 스택 폭주 (실측)

mysql2 는 커넥션이 죽으면 `addCommand` 를 `_addCommandClosedState` 로
갈아끼우고(`base/connection.js:960-968` 의 `close`, `:219-229` 의
`_handleFatalError`), 그것이 `cmd.onResult(err)` 를 `process.nextTick` 없이
**그 자리에서** 부른다(`:207-217`). 그러면 `sql_action` 의 배치 루프가
동기 재귀가 되어 행마다 열 몇 프레임씩 쌓인다.

동기 실패 어댑터로 실측한 결과:

| 루프 | app.js 가 주는 limit | 결과 | 터지는 지점 |
|---|---|---|---|
| `reconcile_cnt_counters` | **2,000** | **RangeError · 콜백 유실** | 1,000~1,500행 |
| `purge_sweep` | 100 | 콜백 도착 | 500~1,000행 |

즉 **reconcile 은 오늘 열려 있었고, purge 는 하드코딩된 `limit 100` 덕분에
우연히 살아 있었다** — 여유가 5~10배뿐인데 그 사실이 코드 어디에도 없었다.

그 `RangeError` 는 드라이버 프레임에서 터져 나오므로 호출부의 어떤 `try`
로도 못 잡는다. `app.js` 의 콜백은 시작조차 못 하고, 래치가 켜진 채 남으며,
`backstop` 이 마스터를 살리므로 프로세스는 멀쩡하다. 24시간 틱이 영원히
튕긴다. 커넥션도 반납되지 않는다.

#### 고친 것

**(1) 원인 제거 — `mobius/sql_action.js` 의 배치 루프 둘에 트램펄린.**
동기로 돌아온 호출을 깃발로만 받아 **스택을 상수로** 유지한다. 정상(비동기)
경로에는 tick 이 하나도 늘지 않는다. 20,000행에서도 통과한다 — `limit` 이
얼마든 무관해졌다.

루프가 그래도 던지면 콜백을 잃는 대신 `callback(true, {code:'LOOP_THREW'})`
로 돌려준다. **"조용한 영구 정지" 를 "한 주기 실패" 로 바꾼다.**
`rows = Array.isArray(rows) ? rows : []` 가드도 넣었다.

**(2) 정산을 한 곳으로 — `app.js` 의 두 주기 작업을 대칭으로.**
`settle_purge()` / `settle_reconcile()` 하나씩, 콜백 본문을
`try { ... } finally { settle_*(); }` 로 감싸고, `db_sql` **호출 자체**도
`try` 로 감싸 동기 throw 갈래에서도 정산한다(예외는 삼키지 않고 되던진다 —
`backstop` 이 찍어야 원인을 고칠 수 있다). 두 콜백과 두 취득 콜백을
`once()` 로 감쌌다 — 저장소 규약이 반납 콜백에 요구하는 것인데 **마스터
주기 작업 두 자리에서만 안 지켜져 있었다.**

purge 는 예전에 "정산 세 문장을 콜백 첫머리에 둔다" 는 **문장 순서**로만
지켜져 있었다. 그 앞에 줄 하나만 붙으면 창이 다시 열린다. reconcile 만
구조로 닫고 purge 는 관행으로 닫은 비대칭이었다.

reconcile 의 예외는 하나뿐이다 — 이어돌기를 예약했으면(`chained`) 래치를
켠 채 둔다. `chained = true` 는 `setTimeout` **뒤에** 놓았다(앞에 두면
예약이 실패했을 때 래치는 켜져 있고 이어돌기는 없는 최악이 된다).
`done` 갈래는 **상태 복구를 보고보다 먼저** 한다.

**(3) 바퀴 중단 시 재시도 — `rearm_or_give_up()`.**
조각 하나가 실패하면 예전에는 래치를 **정상 반납**하고 끝났다. 커서는 중간에
멈춰 있는데 감시는 조용하고, 다음 재개는 24시간 뒤다 — `RECONCILE_GAP_MS`
가 없애려던 "한 바퀴에 16일" 이 그대로 돌아온다. 바퀴 중간이면 백오프를
두고 최대 5회 이어서 다시 시도한다. 전진하면 예산을 되돌린다(상한은
"연속으로 못 이어간다" 를 재야 한다). 상한을 넘기면 래치를 놓고 24시간 틱에
맡긴다 — 영구 재시도는 영구 점유다.

**(4) 감시 — `mobius/latch.js` (신규).** `lease.js` 와 같은 설계 언어.
**아무것도 풀지 않는다.**

> **왜 안 푸는가.** 임대는 자원이라 되돌려도 데이터가 안 틀리지만, 래치는
> 상호배제다. 풀어도 이미 도는 흐름은 안 멈춘다(취소 경로가 없다).
> purge 두 흐름은 한도 밑으로 CIN 을 지우고(FK CASCADE 라 복구 불가),
> reconcile 두 흐름은 커서를 서로 덮어써 구간을 무음으로 건너뛴다.
> **재기동으로 회복되는 정지를, 회복되지 않는 손상과 바꾸는 거래다.**
> 옵션으로도 두지 않았다 — 옵션이 있으면 켜진다.

재는 것은 **한 바퀴 길이가 아니라 마지막 진전으로부터의 시간**이다.
한 바퀴는 데이터에 달려 몇 시간이 될 수 있어 임계값을 정할 수 없다.
정상 진전 간격의 상한은 계산된다(reconcile 조각 30초 + 집계 5초 + 대기
60초 ≈ 100초). 기본 15분은 9배 여유다.

그리고 **reconcile 의 진전은 "조각이 끝났다" 가 아니라 "커서가 전진했다"**
여야 한다. 배치 SELECT 에는 문장 상한이 없어서 그것이 예산 30초를 다 먹으면
첫 컨테이너를 보기도 전에 `idx=0 · lastRi===cursor` 로 끝나고, 이어돌기가
같은 커서로 영원히 다시 돈다. 조각 완료로 재면 그 상태가 건강해 보인다.

conf 키 `latchStaleMs` (apply `runtime`, 기본 900,000, **0 이면 끔**).

#### 시험

| 파일 | 건수 | 무엇을 |
|---|---|---|
| `test/periodic-loop-sync-callback.test.js` (신규) | 7 | 동기 실패 어댑터로 트램펄린 행위 |
| `test/latch.test.js` (신규) | 14 | 시각 주입으로 감시 행위 + app.js 배선 |
| `test/counter-reconcile-bounds.test.js` | +1 | 두 주기 작업 정산의 대칭 |

전체 1,046 → **1,072건**.

#### 반증에서 나온 것 (에이전트 21명, 실측 기반)

구현한 코드를 다섯 렌즈로 반증하고 지적마다 재현을 시켰다. **31건 중
13건이 확정**됐고 전부 고쳤다. 값어치가 컸던 것들:

| 확정된 지적 | 무엇이 문제였나 |
|---|---|
| `onProgress` 훅이 `delete_oldest` 콜백 안에서 불린다 | 트램펄린 `try` 도 app.js `try` 도 **안 닿는 유일한 새 코드**. 거기서 던지면 이 수정이 막으려던 영구 래치가 그대로 재현된다 → `try/catch` 로 감쌌다 |
| 주기 작업 `setInterval` 등록이 즉시 호출 **뒤**에 있다 | 즉시 호출이 던지면 주기 작업 둘이 **프로세스 수명 내내 안 돈다.** 내 주석이 스스로 그 논거를 적어 놓고 `latch.sweep` 만 앞으로 옮겼었다 → 셋 다 앞으로 |
| `latch.sweep` 등록이 콜백 네 겹 안에 있다 | `db.connect → getConnection → db_bootstrap.run → cb.create` 중 하나가 콜백을 안 주면 감시까지 같이 사라진다. 워커는 이미 떠서 트래픽을 처리하므로 완벽하게 조용하다 → 마스터 블록 최상단으로 |
| 조각 실패 시 래치를 **정상 반납**해 감시가 24시간 침묵 | 위 (3) |
| 변이 5건이 1,072건을 전부 통과 | `onProgress` 키 오타 · `latch.leave` 제거 · 커서 전진 가드 제거 · `is_continuation` 가드 제거 · 감시 배선 삭제 → 전부 잠갔다 |
| `console.timeEnd` 이중 호출 | `finish` 와 `thrown` 갈래 양쪽에서 불려 Node 가 "No such label" 경고 → 단일 출구로 |

그리고 **내 주석 하나가 실제 동작과 반대**였다. `if (!is_continuation)`
가드의 근거를 "`enter` 가 시계를 되감으므로" 라고 적었는데, `latch.enter` 는
이미 잡혀 있으면 시계를 **안** 되감는다. 가드는 여전히 옳지만 이유가 다르다
(한 바퀴 전체가 하나의 임대이고, 조각마다 올리면 "이 바퀴가 언제 시작했나"
를 잃는다). 고쳐 적었다.

**기각된 것도 셋 있다.** `latchStaleMs` 의 `apply: runtime` 이 거짓말이라는
지적이 세 번 나왔는데, 이 저장소의 `apply` 분류 기준은 "콘솔에서 저장하면
즉시 먹는가" 가 아니라 **"쓰는 자리에서 `global` 을 다시 읽는가"** 라는
구조적 기준이고(`test/conf-schema.test.js` 가 그것을 못박는다), 그 기준으로는
`runtime` 이 맞다. 다만 "읽는 것은 마스터뿐이고 마스터는 되살아나지 않는다"
를 도움말에 적었다.

변이 **27건**으로 시험이 진짜 잡는지 확인했다(1차 15 + 반증 후 12).

> **기존 시험 하나가 주석 글자를 보고 있었다.** `counter-reconcile-bounds`
> 의 `/reconcile_running = false;\s*\/\/\s*한 바퀴 끝/` 은 **주석**을
> 봤다. 정산을 한 곳으로 모으면서 그 주석이 사라지자 동작은 더 정확해졌는데
> 시험이 깨졌다. 주석을 걷어낸 뒤 구조에 걸도록 바꿨다. 이 저장소가 이
> 부류로 여섯 번째 당한 것이다.

#### 안 고친 것

- **회복은 없다.** 경고가 나면 사람이 마스터를 다시 띄워야 한다. 위의
  "왜 안 푸는가" 참고 — 의도된 선택이다.
- **이어돌기 `setTimeout` 은 여전히 단일 실패점이다.** 타이머가 끊기면
  15분 뒤 경고는 나지만 사슬을 다시 무장하지는 않는다.
- **`db.getConnection` 의 취득 상한은 안 걸었다.** reconcile 에서 발동하면
  한 바퀴가 통째로 접히고 다음 재개가 24시간 뒤다. 배포에서 취득 지연을
  잰 적이 없으므로, 실측 전에 임계값을 정하지 않는다는 저장소 방침을
  따랐다. 그 경로는 `latch.enter` 를 취득 **앞**에서 부르므로 **탐지는
  된다**(`lease` 는 취득 성공 뒤에만 올려서 원리적으로 못 본다).

### 2.2 ~~워커의 maxSockets = 1,000,000~~ — **지웠다** (2026-09-04, `26bc169`)

네 줄을 `26bc169` 에서 지웠고 같은 날 배포됐다(배포 HEAD 의 조상이다). `test/outbound-timeout.test.js` 의
"globalAgent.maxSockets 를 손으로 세우지 않는다" 가 app.js·fanout·fopt·grp·sgn_man 에 되살아나는 것을 막는다.
이 절은 2026-09-07 까지 "고치지 마라(지금은)" 로 남아 있었고, 그 서술만 보고 사용자에게 "보류" 라고 잘못
보고했다 — 코드가 아니라 문서를 보고 답한 실수다. 사용자 지시("그냥 지워", 2026-09-07)로 코드를 보니 이미 없었다.
죽은 단일 프로세스 분기(`use_clustering = 1` 의 else, app.js:947)는 그대로 있다 — 이 절의 대상이 아니다.
아래는 고치기 전 서술이다.

```
app.js:650 · 667    워커 블록 (http · https)
app.js:710 · 722    죽은 단일 프로세스 분기 (use_clustering = 1 하드코딩)
```

`globalAgent` 는 Mobius 가 **밖으로 보내는** HTTP 요청의 커넥션 풀이고,
`maxSockets` 는 상대 호스트 하나당 동시 소켓 상한이다.

**이 네 줄은 사실상 아무 일도 안 한다.**

```
Node 의 http.globalAgent.maxSockets 기본값 = Infinity
```

값을 올리는 것이 아니라 **낮추는** 줄이다(Infinity → 1,000,000). 그리고
1,000,000 은 어떤 현실적 부하에서도 안 걸린다.

원래 이 항목은 **마스터** 프록시의 것이었다(`pxy_mqtt.js:66`·`pxy_ws.js:68`).
MQTT 유입은 브로커가 밀어 넣어 역압이 없으므로 마스터 FD 가 위험했다.
그쪽은 파일과 함께 사라졌다.

**판단: 지금 손대지 마라.** 해가 없고, 넷 중 둘은 죽은 코드 안이며,
지금 워커를 죽이는 결함(§3.2)과 ACP 구멍(§3.5)이 대기 중이다.

**그 근처를 손댈 때 같이 지워라.** 이 줄은 "동시성을 100만으로 튜닝했다" 는
인상을 주는데 사실이 아니라 읽는 사람을 오해시킨다. 진짜 역압이 필요하다고
판단되면 그때는 실측으로 숫자를 정해야 하고, 그것은 별건이다.

> **참고 — 마스터는 accept 루프다.** 리눅스에서 `cluster.schedulingPolicy`
> 기본값이 `SCHED_RR` 이라 리스닝 소켓을 마스터가 갖고 accept 한 뒤 fd 를
> 워커에 넘긴다. **마스터 이벤트 루프가 막히면 워커가 전부 멀쩡해도 신규
> 연결이 수락되지 않는다.** "마스터는 요청을 처리하지 않는다" 는 서술이
> 이 사실을 가린다.
>
> 프록시가 사라진 지금 마스터에서 도는 것은 **주기 작업 둘과 cluster 관리**
> 뿐이다. 그만큼 이 위험은 줄었다.
---

## 3. P2 — 도달 가능한 결함

### 3.1 ~~`?rcn=7` 이 400 대신 500 을 받는다~~ — **고쳤다** (2026-09-05)

```
mobius/resource.js:1514   callback('400');      ← 카탈로그에 없는 코드
게이트                     app.js:2239 (rcn == 7 허용), app.js:1676-1681
```

`settle.error('400')` → `reason.get('400')` 이 `null` → `app.js:1131` 이
"정의되지 않은 코드" 로 500 을 낸다. **그것도 discovery 를 다 돌린 뒤에.**

**고친 것.** 게이트는 그대로 두었다 — `fu=1&rcn=7` 은 uril 로 정상이라
게이트에서 7 을 빼면 그것이 새로 400 을 받는다. 대신 `resource.retrieve` 의
discovery 갈래 **첫머리**에서 "낼 모양이 없는 (fu, rcn)" 을 `400-44`(카탈로그의
"rcn or fu query is not supported at GET request")로 거절한다 — discovery 를
돌리기 전이다. 끝의 `callback('400')` 도 `400-44` 로(도달하지 않지만 방어).
런타임 골든에 `bad-rcn7-get` 을 넣었다(400/4000). `test/parent-write-settles.test.js`
가 카탈로그에 없는 `'400'` 이 되살아나지 않는지 본다.

### 3.2 ~~옛 7인자로 `response_result` 를 부르는 자리 6곳~~ — **끝났다** (2026-09-04)

**여섯 곳이 아니라 다섯 곳이었고, 그중 도달하는 것은 하나도 없었다.**
문서가 요구한 "도달 가능성을 자리마다 확인해야 한다" 를 실측으로 했더니
결론이 세 번 바뀌었다.

#### 무엇이 문제였나

```
시그니처   responder.js:442  (request, response, status, rsc, cap, callback)   ← 6개
호출                        (request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg'])
                                                     ^^^^^^^^  넷째부터 한 칸씩 당겨진다
```

| 파라미터 | 실제로 받는 값 | 이 문서의 옛 주장 |
|---|---|---|
| `rsc` | `body_Obj` — **객체** | 같음 |
| `cap` | `4000` | 같음 |
| `callback` | **`request.url`** — 문자열 | `body_Obj['dbg']` — **틀렸다** |

일곱째 인자(`body_Obj['dbg']`)는 그냥 **버려진다.** 실측으로 확인했다.

두 가지가 동시에 터진다.

1. `apply_headers(request, response, rsc)` 에 객체가 가서
   **`X-M2M-RSC: [object Object]`** 가 나간다
2. `responder.js` 의 `callback()` 자리에 문자열이 가서
   **TypeError → 워커 사망**

#### 자리별 실측 결과

| 자리 | 판정 | 왜 |
|---|---|---|
| `resource.js:1312` | **호출이 아니다** | `/* */` 주석 블록 안(1310-1314) |
| `1955` · `1968` · `1978` · `1991` | **죽은 함수 안** | `create_resource`(1943) 를 아무도 안 부른다 |
| `574` | **도달 불가** | mgmtObj 구체 타입이 `typeRsrc` 에 없어 `type_resolver` 가 400-3 으로 먼저 끊는다 |

#### 어떻게 처리했나

**(1) `create_resource` 삭제 (53줄).** 참조 0 · export 0 · `eval`/동적 호출
수단 0. **살아 있는 쌍둥이가 따로 있었다** — `build_resource`(:843)가 같은
표(`create_np_attr_list` 등)로 같은 검증을 하고, 응답을 직접 보내지 않고
카탈로그 코드를 콜백으로 돌려준다.

| 지운 것 (옛 방식) | `build_resource` (지금) |
|---|---|
| 필수 속성 누락 → 400 + dbg | `callback('400-26')` |
| NP 속성 존재 → 400 + dbg | `callback('400-22')` |
| 정의 안 된 속성 → 400 + dbg | `callback('400-25')` |
| `ty_list` 밖 → 405 + dbg | `callback('405-5')` |

> **`resource.create` 는 함수 참조로 넘어간다** —
> `authorize_and_run(..., resource.create, callback)`. `resource\.create\(` 로
> grep 하면 0곳이 나온다. 이번에 한 번 헛짚었다.

**(2) mgmtObj 갈래를 `callback('400-53')` 으로.** 6줄이 1줄이 됐다.
형제 다섯이 이미 그 형태였고, 카탈로그의 `400-53` 문구가
`"this resource of mgmtObj is not supported"` 로 **글자까지 같으며**,
mgmtObj **update** 경로 두 곳(`:1717`·`:1834`)이 이미 그 코드를 쓰고 있었다.
create 경로만 옛 방식으로 남아 있었던 것이다.

**지우지는 않았다.** mgmtObj 를 여는 날 이 코드가 필요해진다. 지금 하는
일은 결함을 고치는 것이 아니라 **그날을 위해 덫을 치우는 것**이다.

#### mgmtObj 는 왜 도달하지 않나

관문이 셋인데, **본문 모양에 따라 어디서 막히는지가 다르다.**

```
본문이 {"m2m:fwr"} 계열 (구체 타입)
  1. type_resolver.js:98   typeRsrc 에 fwr/bat/dvi/dvc/rbo 가 없다 → 400-3

본문이 {"m2m:mgo"} (추상 타입)
  1. resource.js:927       create_np_attr_list 에 mgo 표가 없다 → 409-4
     (부모가 nod 가 아니면 그보다 먼저 app.js 의 부모-자식 검사 → 403-2)

둘 다 통과시켜도
  2. mgo.js:64             rootnm 과 mgd 짝이 안 맞으면 → 400-35
  3. create_action:571     mgd 가 다섯 중 없으면 → 문제의 자리
```

`typeRsrc` 에는 `13 → "mgo"` 만 있고 구체 타입 다섯은 `mgoType` 이라는
**다른 표**에 있다. 그리고 이것은 **일부러 막아 둔 것**이다 —
`type_resolver.js:94-97` 이 "그 아래 경로는 한 번도 실제로 밟힌 적이 없다.
열려면 그 경로를 먼저 검증해야 한다" 고 적어 두었다.

`mgo` 쪽 관문(`405-15`, 옛 `409-4`)도 의도된 것이다 — 그 자리 주석이 "mgo 는 추상
타입이라 표가 없는 것이 맞다 … '도달하면 안 되는 조합' 이므로 거절이
옳다" 고 적어 두었다.

**실측 두 벌.**

로컬·배포(2026-09-04): `fwr`+`mgd:1001`(정상 조합)·`fwr`+`9999`·
`fwr`+`1006`·`bat`+`1001` 전부 `400` / `4000` /
`"not supported resource type requested"`.

MySQL 사본에 `nod` 부모를 만들고 확인(에이전트 실측): `{"m2m:mgo"}` 는
`mgd` 값과 **무관하게** `409` / `4005` 이고 로그에
`[build_resource] 속성표가 없는 리소스 이름이다: mgo (ty=13)` 가 남는다 —
`create_action` 에 진입조차 안 한다.

#### 관문을 걷어내면 무슨 일이 나는가 (사본에서 재현)

에이전트가 사본에서 세 관문을 차례로 제거해 이 자리를 실제로 밟았다.
**두 증상이 동시에** 났다.

```
HTTP/1.1 400 Bad Request
X-M2M-RSC: [object Object]
{"m2m:fwr":{"rn":"fwrC","ty":13,"pi":"14-...","ri":"13-...","mgd":1002,...}}
```

응답 본문이 `dbg` 설명이 아니라 **만들어진 리소스 전체**다 —
`response_result` 가 인자를 무시하고 `request.resourceObj` 를 읽기 때문이다.
그리고 응답 직후:

```
TypeError: callback is not a function
    at exports.response_result (mobius/responder.js:568:9)
    at create_action (mobius/resource.js:574:23)
[backstop] 종료 시점에 빌려 둔 커넥션 1개 (누적 취득 4 / 반납 3)
[backstop] 워커를 종료한다 — cluster 가 다시 띄운다
```

**커넥션 하나가 반납되지 않은 채 워커가 죽는다.**

#### 인자만 고쳤으면 없던 결함이 생겼다

`callback('0', resource_Obj)` 는 **오늘 실행되지 않는다** — 바로 앞 줄이
먼저 던지기 때문이다. 그런데 인자 밀림만 고쳐 `callback` 자리에 진짜
함수를 넣었다면, TypeError 가 사라지면서 그 줄이 실행되고 `'0'` 이
`settle.error('0')` 까지 올라간다. `reason.get('0')` 이 `undefined` 라
**이미 `end()` 된 응답에 500 을 또 보낸다.**

정산기의 이중 정산 방어도 안 걸린다 — 첫 응답이 `settle` 을 거치지 않고
`responder` 를 직접 불렀으므로 정산이 `claim` 되지 않은 상태다.

**그래서 `callback('400-53')` 로 통째로 바꾼 것이 맞았다.** 인자만
맞췄다면 없던 이중 응답을 새로 만들었을 것이다.

#### 시험

`test/responder-arity.test.js` (신규 4건):

- `responder` 의 응답 함수가 **선언한 인자 개수**를 그대로 받는가
- 호출부가 그 개수로 부르는가 — **알려진 위반 목록은 이제 비었다**
- mgmtObj 갈래가 카탈로그 코드로 답하는가 (`responder` 직접 호출 금지,
  카탈로그에 없는 `'0'` 금지)
- `create_resource` 가 되살아나지 않았고 `build_resource` 는 그대로인가

> **개수만 세면 안 된다.** 이미 위반인 자리에 인자를 하나 더 붙여도
> "위반 1곳" 은 그대로라 통과한다 — 변이로 확인하고 어느 함수를 **몇 개로**
> 부르는지(`'response_result:7'`)까지 못박았다.
>
> **경계를 특정 타입 번호로 박지 않는다.** 처음에 `ty == '28'` 을 구간
> 경계로 썼더니 그 분기를 손대는 무관한 편집에 시험이 부서졌다.

전체 1,072 → **1,076건**. 변이 10건으로 확인했다.

### 3.3 ~~MQTT 프록시가 내부 함수명과 예외 원문을 발행한다~~ — 해결됨

`pxy_mqtt.js:575-578` 이 `'[mqtt_response]' + e.message` 를 응답 토픽으로
발행하고 있었다. `501b195` 가 HTTP 에서 닫은 것과 같은 부류였다.

**2026-09-04 에 파일과 함께 사라졌다**(`4a47c48`).

> 다만 **같은 부류를 다른 곳에서 다시 만들지 않도록** 남겨 둔다 — 예외 원문과
> 내부 식별자는 클라이언트로 나가면 안 된다. HTTP 쪽은 `501b195` 가 닫았고,
> 지금 저장소에 남은 아웃바운드는 알림(`sgn_man.js`)뿐이다.

### 3.4 `/hit` · `/total_ae` · `/total_cbs` 가 검증도 ACP 도 안 거친다 — **(가) 고쳤다 · (나) 관리 UI 작업으로 넘겼다** (2026-09-06)

```
app.js:2222   extra_api_action(connection, request.url, …)   ← 먼저
app.js:2232   check_xm2m_headers(…)                          ← 나중
```

이 세 URL 로 GET 하면 `X-M2M-RI` 도 `X-M2M-Origin` 도 없이 200 과 JSON 이
돌아온다.

**둘로 갈렸다.**

**(가) 정산기 우회 — 고쳤다** (`0e0…`, 2026-09-04). `app.js:2341` 이
응답보다 **먼저** 커넥션을 반납하고 이중 정산 방지 장치를 안 탔다.
`settle.raw('extra api ' + request.url, …)` 로 바꿨다 — 응답을 보낸 뒤
반납하고 `claim()` 도 탄다. HTTP 바인딩에서 정산기를 우회하던 마지막
경로였다.

`test/settle-helper.test.js` 의 `'라우트 핸들러 안에서 db.release 를 직접
부르지 않는다'` 가 되돌아오는 것을 막는다. 예외는 POST 의 `set_hit`
전용 커넥션 하나뿐이고(응답 경로가 아니다), **주석은 안 본다** — 주석까지
보면 주석에 낱말 하나 적어서 검사를 통과시킬 수 있다. 변이 5건으로 확인했다.

로컬 실측: 세 URL 모두 200 + `application/json; charset=utf-8` + 올바른
본문, 120회 연속 호출에 매달림 없음(풀 25 이므로 반납이 빠지면 26번째부터
멈춘다), `[settle]` 경고 0건.

**(나) 인증·노출 — 관리 UI 작업으로 넘겼다** (2026-09-06). 코드는 안
바꿨다. 사실과 선택지(방화벽 · 콘솔로 이전 · 헤더 검사 뒤로)는
`docs/superpowers/specs/2026-08-29-admin-ui-handoff.md` **7절**에 있고,
결정은 그 작업에서 한다. 아래는 넘기기 전의 서술이다.

사용자가 Mobius 상태·리소스 현황을 보려고 따로 만든 것이라 `X-M2M-RI`·
`X-M2M-Origin` 검사를 일부러 뺐다. 입력 파라미터가 **0개**이고
(`url ==` 정확 일치, 질의문 고정) 주입면이 없다.

다만 **외부에서 닿는다** — 배포 서버 밖에서 `http://<호스트>:7579/hit` 이
200 으로 응답하는 것을 확인했다. 새는 것은 일자별 프로토콜 호출 건수,
AE 총수, CIN 바이트 총합이다. 자격증명도 리소스 내용도 아니지만 운영
규모가 그대로 드러난다.

**방화벽으로 막는 것을 권한다** — 코드 변경이 아니라 배포 설정이다.
이 세 경로를 사내망·관리망에서만 열면 된다.

### 3.5 ~~관찰 모드가 `pvs` 거부까지 뒤집는다~~ — **고쳤다** (`72df4ae`, 2026-09-04)

`acp_observe.js` 가 `trace.field === 'pvs'` 를 보고 관찰 모드에서도 그대로
막는다.

**후속(같은 날)** — 사용자 지시 「새 설치에서 mobiusdb.sql import 만으로 끝날 수 있게」: 스키마 파일이
`schema_migrations` 표와 이력을 싣는다. MySQL 은 010 을 뺀 18건(010 은 SET PERSIST — 서버 설정이라
덤프가 못 담고, autoApply 라 첫 기동이 한다). SQLite 는 007·015·017 을 **조건부**로(`INSERT OR IGNORE` +
그 마이그레이션의 inspect 와 같은 조건 — 기동마다 도는 파일이라 옛 DB 에서 거짓 이력을 적으면 안 된다;
SQLite 의 AND 단락 평가를 확인하고 이력이 있으면 조건을 평가하지 않게 했다). README 의 「--apply 한 번 더」
문장을 지웠다. 시험: `test/schema-drift.test.js` 3건(목록·DDL 세 곳 대조, 예외는 autoApply 여야 함) ·
`test/sqlite-fresh-ledger.test.js` 4건(새 DB 남은 것 0, subl 이 남은 옛 DB 는 015 남음, 중복 sri 는 017 남음 — 실물 파일) ·
`test/mysql/schema-fresh.test.js` 는 「import → 남은 것 010 뿐 → readDataSwitches 켜짐 → autoApply 뒤 0」. 015 조건을 떼는
변이를 옛 DB 시험이 잡았다.

아래는 고치기 전 서술이다.

```
mobius/acp_observe.js:101-106   OBSERVABLE — decided_by 만 본다
mobius/security.js:559
```

`OBSERVABLE` 이 `trace.field`(`'pv'` | `'pvs'`)를 안 본다. 그래서 관찰 창
동안 **인증된 아무나 ACP 본문을 고치거나 지울 수 있고, 그 변경은 관찰 모드를
꺼도 돌아오지 않는다.**

`acpObserveMode` 는 "잠그기 전에 무엇이 막힐지 보는" 용도인데, `pvs` 는
ACP 자신에 대한 UPDATE·DELETE 라 성격이 다르다.

---

## 4. P3 — 커넥션 수명

### 4.1 ~~응답을 정산한 뒤에도 요청 커넥션 위에서 도는 쓰기 3곳~~ — **고쳤다** (2026-09-05)

세 곳 모두 `update_parent_st` 의 콜백 **안에서** `callback('200')` 을 부른다
— `resource.js:441` 과 같은 모양. 갱신 실패는 예전처럼 응답을 바꾸지 않고
로그만 남긴다. `test/parent-write-settles.test.js` 가 `update_parent_*` 호출
전부에 대해 "콜백 안에서 응답한다 · 빈 콜백 금지" 를 잠근다(변이로 확인).
로컬 MySQL 실측 — cnt 생성/삭제 뒤 부모 AE 의 `st` 가 응답 시점에 이미 +1.
아래는 고치기 전 서술이다.

```
resource.js:403    update_parent_st(…, function () { });   빈 콜백
                   callback('200');                        ← 밖에서 곧바로

resource.js:2538   같은 모양
resource.js:2562   같은 모양

대조군
resource.js:441    update_parent_counters(…, function () { callback('200'); });
                                                          ^ 안에서 부른다. 이쪽이 옳다
```

세 곳 모두 질의를 발행하고 **빈 콜백을 준 뒤 그것을 기다리지 않고** 상위
콜백을 부른다. 상위는 `settle` 로 이어져 응답을 보내고
`db.release(connection)` 을 한다 — **아직 그 커넥션 위에서 쓰기가 돌고 있는데
반납한다.**

`sgn.js` 에서 이미 고친 것과 **같은 유형**이다(D17). 고치는 모양도
`resource.js:441` 이 이미 보여 준다.

### 4.2 ~~`hit` UPSERT 가 요청 커넥션 위에서 줄을 선다~~ — **고쳤다** (`066c550`, 2026-09-05)

응답 구조 재작성 3단계 14번. 네 라우트 다 `count_hit(binding)` — POST 모양
(자기 커넥션·자기 반납). 세는 위치는 그대로라 §5.1 은 아직 남아 있다.
아래는 고치기 전 서술이다.

```
GET     app.js:2228
PUT     app.js:2311
DELETE  app.js:2405
POST    app.js:2078   ← 여기만 자기 커넥션
```

mysql2 는 커넥션마다 명령 큐를 하나 둔다. fire-and-forget 으로 쓰였는데도
**그 요청의 첫 SELECT 앞에 선다.** POST 처럼 전용 커넥션을 쓰거나, 검증
뒤로 옮겨야 한다(§5.1 과 같이 처리하면 좋다).

### 4.3 ~~CIN 생성/삭제의 트랜잭션 비대칭~~ — **고쳤다** (2026-09-05)

`update_parent_counters` 도 `update_parent_by_delete` 와 같은 모양으로
`facade.transaction` 안에서 두 문장을 돈다. MySQL 은 BEGIN/COMMIT, SQLite 는
본문만(기존과 같다). 실패 처리는 그대로 — 요청을 실패시키지 않고 로그만,
reconcile 이 바로잡는다. 로컬 MySQL 실측 — CIN 3개 생성 뒤 cni 3 · cbs 6 ·
st +3, la 삭제 뒤 cni 2 · cbs 4 · st +4. 아래는 고치기 전 서술이다.

```
mobius/sql_action.js:3410   update_parent_counters   트랜잭션 없음
mobius/sql_action.js:3480   update_parent_…          BEGIN/COMMIT
```

둘 다 "cnt 의 `cni`/`cbs` 를 증분하고 lookup 의 `st` 를 증분한다" 는 같은 두
문장인데 한쪽만 트랜잭션 안이다. 파사드 가로채기로 실측 확인됐다.

---

## 5. P4 — 구조와 성능 (급하지 않다)

### 5.1 ~~`set_hit` 이 헤더 검증보다 먼저다~~ — **고쳤다** (2026-09-05)

네 라우트 다 `count_hit` 이 `check_xm2m_headers` 의 성공 갈래 안이다. 동작
변경 — 거절될 요청은 안 센다(로컬 실측: 같은 11요청에 증가량 10→8).
`test/hit-after-validation.test.js` 가 순서를 잠근다. 아래는 고치기 전 서술이다.

```
POST    set_hit 2080 < check_xm2m_headers 2105
GET             2228 <                    2232
PUT             2311 <                    2315
DELETE          2405 <                    2409
```

`X-M2M-RI` 가 없어 400 으로 거절될 요청도 `hit` 테이블에 쓴다.
POST 는 이를 위해 풀 커넥션을 하나 더 잡는다.

### 5.2 ~~팬아웃이 직렬이라 최악 대기가 곱해진다~~ — **상한 있는 병렬로** (2026-09-05)

`mobius/fanout.js`(새 파일)가 멤버 요청을 동시에 **8개**까지 띄우고 하나가
끝나면 다음을 띄운다. 최악 대기는 N×10초에서 ⌈N/8⌉×10초. 결과는 멤버 순서
배열에 받아 두었다가 mid 순서로 `agr` 에 넣으므로 응답 본문은 직렬일 때와
바이트 같다. 실패 방침(멤버 하나의 타임아웃·비JSON·연결 실패는 그 멤버만
제외, 경로 모르는 원격은 건너뜀)은 그대로다.

**상한 8 의 근거.** 멤버는 대개 이 CSE 자신(localhost)이라 동시 N 개가 곧 이
클러스터의 워커·DB 커넥션 N 개다. 배포 실측(2026-09-05): 그룹 5개, 최대 멤버
4, 평균 2.8, 오늘 fopt 5건(p50 69ms) — 전부 상한 아래라 오늘은 완전 병렬이고,
`mnm` 밖에 멤버 수 상한이 없어 큰 그룹이 생겨도 요청 하나가 8개 이상 잡지
못한다. conf 키로 빼지 않았다(조정할 실측이 없다).

**멤버별 DB 조회도 없앴다.** 옛 `fopt_member` 는 `check` 가 목록을 푼 뒤에도
멤버마다 `get_ri_sri` 를 또 불렀는데 헛돈 게 아니었다 — `make_internal_ri` 가
첫 조회 **뒤에** 돌아서 'Mobius/…' 형은 두 번째 조회가 풀었다. 그리고 `lookup`
은 **`ri` 가 구조 경로, `sri` 가 짧은 id** 다(배포 실측; 문서 초안은 반대로
알고 있었다). 원값과 접은 값 중 어느 쪽이 `sri` 에 맞을지 미리 알 수 없으므로
둘을 합쳐 `whereIn` **한 번**에 묻고 옛 우선순위(원값 적중 → 접은 값 적중 →
접은 값)로 고른다. 배포 그룹 5개의 mid 는 전부 'Mobius/…' 형이라 접은 값 쪽.

**왜 새 파일인가.** `fopt.js` 는 `resource.js` 를 통해 `sgn_man` 까지 끌어와
require 만으로 MQTT 클라이언트가 열린다. `fanout.js` 는 DB·전역을 모르므로
시험이 실물 HTTP 멤버 서버로 돈다.

증명: `test/fopt-parallel.test.js` 10건(서버가 관측한 최대 동시 요청 = 8,
순서 보존, 침묵·비JSON·경로 없는 멤버 제외, 소스 규칙) · 변이 12건 전부 잡힘 ·
팬아웃 골든 14건 전후 동일(혼합 표기 그룹 — cse 상대·짧은 id·없는 멤버 — 의
멤버 순서와 풀린 경로 포함). **부작용**: 이제 팬아웃도 `get_ri_list_sri` 를
지나므로 §5.3 의 치환 로그가 `/fopt` URL 로도 찍힌다 — ACP 경로 판단에서는
그 줄을 빼고 본다. 아래는 고치기 전 서술이다.

```
mobius/fopt.js:146-204   fopt_member — 순차 재귀
mobius/fopt.js:133       멤버당 arm (기본 10초)
```

D16 이 "영원히 매달림" 을 "10초 뒤 끊김" 으로 바꿨지만, **직렬이라 한도가
멤버마다 새로 시작한다.** 무응답 멤버 50개면 최악 500초이고 그동안 요청의
DB 커넥션이 묶인다. `mid` 원소 수에 상한이 있는지도 확인할 것
(`mobius/grp.js:279`) — 확인했다: `mnm` 뿐이다.

### 5.3 ~~ACP 조회가 3단 직렬이다~~ — **2단을 뺐다** (2026-09-06)

로그를 기다리는 대신 **데이터로 확인했다.** CIN 은 oneM2M 에 `acpi` 가 없으므로(코드도
넣지 않는다 — 9월 CIN 20만 표본 0) `acpi` 는 CIN 아닌 행에만 있고, 그것은 34,494행뿐이라
전수를 훑을 수 있다(`idx_lookup_ty` 로 타입별). 결과: **acpi 가 있는 행 2개**(AE 1 ·
CNT 1, 둘 다 경로 표기), **sri 형 항목 0**. 치환 로그도 배포 뒤 0건.

그래서 `security_check_action` 이 `make_internal_ri` 로 접은 `acpiList` 를 그대로
`select_acp_in` 에 넘긴다 — 질의 둘(재귀 · IN). `lookup_error` 사유도 사라졌다.
시뮬레이터(`acp_simulate.js`)도 같은 이유로 sri 형 항목을 풀지 않는다 — 풀어 주면 실제로는
거부되는 참조를 콘솔이 정상이라고 거짓말한다. 이제 sri 형 항목은 dangling 이다(맞는 답).
`get_ri_list_sri` 자체는 fopt(mid)·resource(acpi 검증)가 계속 쓰고 `test/ri-sri-batch` 가
그 계약을 지킨다. 증명: `test/acp-field-policy` 의 "두 질의" 시험(RED→GREEN) ·
`test/acp-simulate` 의 sri 시험(뒤집힘) · 옛 HEAD 와의 차분 18,144 조합 0건 차이.
**배포됨** `bade022` 2026-09-06 21:27 KST — 워커 24(2초), 스모크 21/21, acpi 가 걸린 두
리소스에 낯선 origin 으로 GET → 403/4103(잠금이 산다).
아래는 접었을 때의 서술이다.

### ~~5.3 ACP 조회가 3단 직렬이다 — **2단을 배치로 접었다** (`156a2b2`, 2026-09-05). 빼는 것은 보류~~

```
1단  select_acp_cnt 재귀    security.js:589 → sql_action.js:2192, 재귀 :2226
2단  get_ri_list_sri        whereIn 한 번 (원소마다 순차 → 배치)   ← 빼는 건 아래 조건
3단  select_acp_in          IN 1회
```

**2단은 정상 사용에서 결과가 항상 0행이다.** `validate_acpi`
(`resource.js:2055-2094`)를 통과해 저장된 `acpi` 는 이미 `ri` 표기인데,
`get_ri_sri`(`sql_action.js:162-169`)는 `sri` 컬럼을 찾는다.

**왜 아직 못 빼나.** 그 함수의 폴백이 "sri 행이 없으면 원값 그대로" 라, 옛
데이터에 sri 형 `acpi` 가 하나라도 남아 있으면 빼는 순간 그 리소스의 ACP 가
조용히 안 맞는다(거부 쪽으로). 있는지 확인하려면 `acpi` 컬럼을 훑어야 하는데
배포 DB 5,740만 행에 LIKE 풀스캔은 금지다. 그래서 **치환이 실제로 일어날 때만
찍히는 로그**(`[get_ri_list_sri] sri→ri 치환 n/m`)를 달아 두었다 — 배포 뒤 그
로그가 오래 비어 있으면 ACP 경로에서 2단을 뺀다. `test/ri-sri-batch.test.js`
7건이 의미(있으면 ri, 없으면 원값 · 순서·개수 보존 · 500-1)를 옛 계약과 대조한다.

### 5.4 ~~`pv`/`pvs` 평가가 두 함수로 갈려 있다~~ — **정책을 표 하나로** (2026-09-05)

착수해 보니 평가 루프는 이미 하나(`evaluate_acp_rows`)였고, 남은 것은 인자
순서가 서로 다른 4줄짜리 래퍼 둘과 **시뮬레이터의 정책 사본**이었다.
`acp_simulate.js` 가 `ty` 로부터 필드·use_ra·cr_fallback·상속 타입을 자기가
다시 계산했고, 실제로 갈라져 있었다 — §5.6 에서 없는 타입 `'33'` 을
`security.js` 에서 뺐는데 시뮬레이터의 `INHERITS` 에는 남아 있었다.

지금은 `security.js` 가 `FIELD`(pv/pvs 별 use_ra·cr_fallback, 동결) ·
`field_of(ty)` · `INHERITS_ACPI`(cnt·cin·sub) 를 내보내고, `check()` 와
시뮬레이터가 그것만 본다. 래퍼 둘은 없다. `security.check` 의 `ty` 는
그대로 둔다 — 생성자 우회 제외·필드·상속 탐색 셋을 정하는 실제 입력이고
호출자 셋이 그 뜻으로 넘긴다(docblock 에 적음). (2026-12-18 에 생성자 우회를
지워 지금은 필드·상속 탐색 둘이다.)

증명: 옛 `security.js`(git HEAD)와 새 것을 같은 DB 스텁 위에서 돌린 차분
**18,144 조합(ty 6 × acpi 9 × 원본 7 × 연산 2 × 기본정책 2 × remoteaddress 2 ×
상속 3 × cr 2) 에서 (code, trace) 차이 0건** · `test/acp-field-policy.test.js`
14건(표·`field_of`·`INHERITS_ACPI`·사본 금지·**`mobius/acp_eval.js` 부재와
평가기 정의가 `security.js` 에만 있음**·`check()` 끝단 특성화 8건) · 변이
10건 전부 잡힘 · npm test 1,284 통과. `test/acp-eval.test.js` 는 머리말대로
`acp-trace.test.js` 로 개명했다. 아래는 고치기 전 서술이다.

```
mobius/security.js:460   security_check_action_pv
mobius/security.js:465   security_check_action_pvs
```

`security.check` 시그니처의 `ty` 파라미터도 그대로다
(`security.js:550`). 앞선 문서 §9.4 가 `evaluate(acp, ctx, acop, field)` 로
합치자고 했다.

> **`mobius/acp_eval.js` 를 되살리지 말 것.** 한때 판정을 그 파일로 추출했다가
> 대체·삭제됐고, 2차 병합에서 되살아나 ACP 시험 3벌이 죽었다. 통합을 다시
> 한다면 `security.js` 안에서 한다. 이 금지는 이제
> `test/acp-field-policy.test.js` 가 지킨다.

### 5.5 ~~요청 경로의 `console.time` 계측 37곳~~ — **걷어냈다** (2026-09-05)

sql_action.js 의 계측 84줄 → 13줄, resource.js 6 → 0. 남긴 것은 요청마다
돌지 않는 넷 — `delete_oldest`(purge 스윕) · `reconcile_cnt_counters` ·
`delete_lookup_et`(만료 스윕) · `update_cb_poa_csi`(기동 때 한 번). 라벨용
`require('shortid')` 도 그 셋에만 남았다. `select_in_ri_list` / `search_lookup`
서명에서 안 읽던 `search_tid` 인자를 뺐다. 헤더 골든 26건을 돌린 서버
stdout 의 계측 줄이 43 → 17(남은 것은 기동 줄). `test/request-log-volume.test.js`
가 남은 넷 말고는 되살아나지 못하게 잠근다. 아래는 걷어내기 전 서술이다.

```
mobius/sql_action.js   console.time 37곳 / timeEnd 46곳 / shortid.generate 12곳
mobius/resource.js     2곳
감시                    test/request-log-volume.test.js — app.js 와 문자열
                        'select_latest' 만 본다
```

CIN 생성마다 `sql_action.js:468` 이 stdout 에 한 줄을 낸다(실측 재현).
이 배포에서 CIN 생성은 가장 잦은 쓰기다. 커밋 `112619d` 가 app.js 에서 없앤
것과 같은 부류다.

### 5.6 그 밖에

- ~~**구독별 DB 조회가 배치가 아니다**~~ — 더 큰 결정에 흡수됐다(2026-09-05).
  실측: 배포 구독 3,463개의 nu 가 전부 `mqtt://` URL 이라 이 DB 경로(ID 형 nu)는
  한 번도 돌지 않았다. 그래도 "`subl` 사본이 더 효율적인가" 를 따진 결과 **알림
  라우팅의 원천을 `sub` 테이블로** 옮기기로 했고(`lookup.subl` 사본은 유령 9,475건을
  만든 장치이고 스윕 쪽 구멍이 남아 있었다), ID 형 nu 해석은 그 안에서 질의 3번
  (`mobius/nu_resolve.js`)으로 접혔다. 스펙
  `docs/superpowers/specs/2026-09-05-notification-routing-source-design.md`, 1단계
  커밋 `01b234a`(이중 쓰기 유지). 2단계(사본 장치 제거)는 첫 평일 관문 뒤
- ~~**알림 전송 앞 1~10ms 랜덤 지연**~~ — 걷었다(2026-09-06). 작성자가 확인한 원래
  이유는 "워커 여럿이 같은 순간에 같은 메시지를 보내면 충돌하지 않을까" 였다. 충돌은
  없다 — 발송은 워커마다 자기 소켓(HTTP 는 알림마다 새 연결, MQTT 는 워커당 클라이언트
  하나의 직렬 쓰기, QoS 0)이고 지터가 프로세스 사이를 조정하지도 못한다. 지연이 실제로
  한 일은 같은 워커의 10ms 안 두 사건의 알림 순서를 뒤집는 것이었다.
  `test/sgn-send-order.test.js` 가 "지연 없음 · 사건 순서 보장" 을 잠근다(sgn_man 을
  require.cache 스텁으로 갈아 끼워 sgn.js 를 시험 안에서 돌린다)
- ~~**`csr` 포워딩 블록 4회 복붙**~~ — `forward_to_csr` 하나로 (`e00f145`, 응답 구조 3단계 11번). 라우트 넷 자체가 `with_connection` → 관문 → `run_operation` 으로 접혔다(`4351da1`·`ec29791`)
- **HEAD 요청** — Express 4 는 HEAD 를 `app.get('*')` 로 태우고 `request.method` 는 'HEAD' 그대로다. 라우트가 그것을 표의 키로 쓰면 워커가 죽는다(`396d3dd` 로 고침, 골든 `head-cse`). 새 라우트 코드를 쓸 때 기억할 것
- ~~**`hd_*` 의 고유 속성(lvl 등)은 HTTP 로 갱신할 길이 없다**~~ — **설계로 확정**(사용자 결정 2026-09-06). `hd:bat` 루트 PUT 은 400-42(ty 대조), `m2m:fcnt` 루트는 400 "attribute is not defined". 2026-09-05 실측(`tools/response-golden/fcnt-check.js`). 배포에 mgo·fcnt·hd_* 리소스가 0 이라 쓰는 곳이 없다. CLAUDE.md "지원하지 않는 것" 에 적었다
- ~~**`access_value` 리터럴 12개가 9곳에 흩어짐**~~ — `security.ACOP` 상수로
  (`2e8a698`, 2026-09-05). 값은 문자열이다 — `acop_allows` 가 문자열 `&` 로
  비교하므로 숫자로 바꾸면 그 자리를 같이 봐야 한다. `test/remaining-56.test.js`
- ~~**CORS 이중 적용**~~ — `cors()` 한 곳으로 (`8d909dc`, 2026-09-05). 수동
  미들웨어의 OPTIONS 갈래는 `cors()` 가 먼저 204 로 답해 한 번도 도달하지
  않았다(프로브 실측). **동작 변화(의도)**: 일반 응답에서 `Allow-Methods` /
  `Allow-Headers` 두 헤더가 빠진다(브라우저는 preflight 밖에서 읽지 않는다).
  `Expose-Headers` 는 옛 값 **문자열 그대로** 옮겼다 — 배열로 주면 cors 가
  `','` 로 이어 붙여 바이트가 달라지고, 헤더 골든이 그것을 잡았다. 헤더 골든
  26건이 정확히 그 두 키에서만 갈리고 status·본문은 같다
- ~~**rsc↔HTTP 불일치**~~ — 교정했다(2026-09-06). 규칙 둘: **한 rsc 는 한 HTTP**
  (TS-0009 매핑, 예외는 CONTENT_TOO_LARGE 4000/413 하나) · **사유 키 접두 = HTTP**.
  `CONFLICT_OPERATION`(4005/409)을 없애고 la/ol 에 POST·PUT(409-1·2)과 미지원
  리소스(409-4)는 405-13~15 로, 예약어 rn(409-3)은 400-66 BAD_REQUEST 로. 포워딩
  불가(301-3·4)는 501-3·4 NOT_IMPLEMENTED, poa 없음(301-5)은 새 항목
  `TARGET_NOT_REACHABLE` 5103/404(404-9)로. 탐색 상한(500-6)은 값 그대로 키만 400-67.
  배포 최근 3일 실측: 405 0 · 501 0 · 409 68(전부 4105 "이미 있음") — 여덟 사유가
  한 번도 나가지 않아 계약 변화의 노출은 없다. `test/reason-catalog.test.js` ·
  `test/rsc-catalog.test.js` 가 규칙 둘을 잠근다
- **죽은 코드** — 지운 것(`2e8a698`): ~~`ty == '33'`~~ · ~~`useobserver`~~ ·
  ~~`check_allowed_app_ids` 의 mgo 분기~~ · ~~`sgnManPort`/`hitManPort`~~(conf
  표와 `mobius.js` 에서 뺐다, 죽은 키 표로). **남긴 것**:
  `acor_allows`/`evaluate_acr`(시험만 부름 — `_acor_allows` 는 ACOP 상수 시험이
  쓴다), POST 의 `notify` 분기와 `check_ae_notify`(도달 불가 — 2026-09-05
  실측으로 확인: AE 에 `m2m:sgn` 본문을 POST 하면 `check_resource_supported` 가
  400-3 으로 먼저 끊는다, 변경 전에도 같았다). **2026-09-06 결정**: AE 알림 중계
  경로는 지웠다(`check_ae_notify` · `notify_http` · notify 갈래 · 사유 일곱 — 배포에
  원격 CSE 0, 3일간 시도 0; forward_http 가 빌려 쓰던 404-7 은 404-10
  TARGET_NOT_REACHABLE 로). 구독 검증 요청(256, vrq) 갈래도 부르는 곳이 없어
  지웠다(검증을 구현하면 답하지 않는 배포 구독자의 구독 생성이 깨진다).
  `acor_allows`/`evaluate_acr` 는 시험이 보는 계약이라 남긴다. `lookup` 의 ty=16
  고아 4행은 016 마이그레이션으로 지운다. `test/removed-paths.test.js`

---

## 6. 이미 끝난 것 — 다시 하지 말 것

앞선 문서를 읽고 착수하기 전에 이 목록을 볼 것.

| 항목 | 어떻게 끝났나 |
|---|---|
| 결함 D1~D20 | **전부 처리.** D20 은 `mn.js`/`asn.js` 삭제로 무의미해짐 |
| 핸들러 855줄 복붙 | 390줄. `settle.js` · `authorize_and_run` · `run_fanout` 세 추출의 결과 |
| `connection.release()` 81회 | **0회.** 정산기가 가져갔다. 다만 이 계수는 **철자 하나만 셌다** — `db.release(connection)` 로 쓴 우회가 `/hit` 계열에 하나 남아 있었고 2026-09-04 에 §3.4(가)로 닫았다 |
| `request = null` 75회 | **0회** |
| 에러 응답 관용구 47회 | **0회.** `response_error_result` 하나 |
| 아웃바운드 타임아웃 0곳 | http·https·coap **11곳 armed**. WS 는 §7 참조 |
| 팬아웃 무한 루프 | `ae1756d` |
| 콜백 유실 4 / 다중 호출 2 | `once`/`settle` |
| xml/cbor 응답 협상 | **전제 소멸.** json 전용이 되어 분기 자체가 없다 |
| 결과 코드 5곳 분산 | `rsc.js`·`reason.js` 카탈로그. `test/rsc-catalog.test.js` 16건이 지킨다 |
| 워커별 리소스/판정 캐시 | **삭제.** 모듈화가 아니라 제거로 끝났다. 재도입 금지 시험 2벌 |
| `usesuperuser` 하드코딩 | `conf.superUser` |
| `ipv6_idx` 오참조 · `actw` 반전 | `security.js` 안에서 수정 |
| knex 전환 | 100%. 파사드 경계 유지 |
| 기동 실패가 조용하던 것 | `47e3a7e`. DB 커넥션을 못 얻으면 종료해 감독이 다시 띄운다 |
| **프로토콜 프록시 3종** | `4a47c48`. **1,733줄 삭제.** 3년간 실사용 mqtt 32 / coap 0 / ws 0 — [제거 기록](../reports/2026-09-04-protocol-proxy-removal.md) |
| 프록시 본문 누적 · MQTT 캐시 누수 | 위와 함께 사라졌다. 위험한 `본문 += chunk` 패턴 **0곳** |

---

## 7. 감시가 못 보는 것

**착수 전에 이 절을 읽어라.** 여기 적힌 것은 "시험을 돌려도 안 걸린다".

### 7.1 ~~MySQL 경로는 한 문장도 실행되지 않는다~~ — **MySQL 레인을 만들었다** (2026-09-06)

`npm run test:mysql`(`test/mysql/`): 같은 서버의 별도 DB `mobiusdb_test` 를 `mobiusdb.sql` 로
새로 깔고(이름이 `_test` 로 끝나는지와 `select database()` 를 두 번 확인한 뒤에만 DROP) →
마이그레이션 19개를 전부 적용(새 설치 절차 그대로 — 스키마 파일만으로는 012 같은 데이터
스위치가 기록되지 않는다는 것을 이 시험이 찾았고 README 에 적었다 — 후속에서 그 절차 자체를 없앴다, 아래) → 빌더로 트리를
심고(CSEBase·AE·컨테이너 6·CIN 1,650·구독·ACP) → 구조/비구조 조회 · la/ol · discovery 골격과
자식 질의 · 구독 조회 · ACP 재귀/IN · 워커 카운터 증분 · 정합 · 스윕 · 삭제 · id 묶음 조회를
**실제로 실행**하고 기록된 문장을 EXPLAIN 한다(lookup 풀스캔 0, 지정 인덱스 사용).
어댑터가 conf 키 `dbName` 을 얻었고(기본 `mobiusdb`), 풀을 닫는 `end()` 가 생겼다.
규모는 `node tools/explain-check.js` 가 **운영 DB 에서 읽기 전용**으로 같은 경로를 EXPLAIN 한다 —
로컬 개발 DB 에서 첫 실행에 "뒤처진 DB(018 미적용)" 를 골격 풀스캔으로 잡았다.
배포 절차에 둘을 넣었다(CLAUDE.md). 7.2 는 사용자 결정으로 하지 않는다 — SQLite 가 지원하지
않는 16종은 SQLite 시험에서 빼고 MySQL 레인에서만 돈다. 아래는 고치기 전 서술이다.

MySQL 시험은 전부 `adapter.execute` 를 스텁으로 갈아끼우고 **만들어진 SQL
문자열만** 어서션한다(`test/discovery-cte.test.js:66-107` 등).

저장소가 이미 이 대가를 치렀다 — `test/purge-sweep.test.js:4-7` 이
"모킹 tap 은 SQL 을 기록만 할 뿐 실행하지 않으므로 조용히 통과했다.
배포에서 드러났다" 고 적어 두었다.

### 7.2 SQLite 로 도는 시험은 리소스 타입 16종을 실행할 수 없다

```
mobius/db/sqlite.js:117   supportedResourceTypes = ['1','2','3','4','5','23']
```

나머지 16종의 CREATE/UPDATE/DELETE/discovery 경로는 **어느 시험에서도 한 번도
실행되지 않는다.**

### 7.3 ~~소스 감시 시험의 79%가 손으로 적은 파일 목록이다~~ — **그물을 하나 쳤다** (2026-09-06)

`test/lib/sources.js`(git ls-files 로 추적 파일을 범위별로 훑고 주석을 걷어냄) 위에
`test/core-invariants.test.js` 가 **어느 파일에서든 있어서는 안 되는 것 24개**를
전체 트리로 본다 — 지운 결정(캐시 둘 · AE 중계 · WS 알림 · 옛 sri 생성기 · 보조 포트 ·
옛 드라이버 · 만료 스케줄 · morgan combined · console.time · queueQoSZero), 값이 오면
안 되는 곳(본문 cr · acpi LIKE · 헤더 통째 · Content-Type 흘림 · 알림 모듈의 요청 커넥션),
한 곳에만 있어야 하는 것(typeRsrc 표 · moduleclass 접두 · typeRsrc 순회 ·
respond({status}) · global.usedb/usespid · shortid · process.exit · acp_eval).
증명: 패턴 21개를 어느 목록에도 없는 `mobius/cnt.js` 에 심으니 원래 시험은 20건이
못 봤고(blind) 새 시험이 21건 다 잡았다. 원래 시험 77개는 그대로다 — 자리와 근거는
거기 있고, 여기는 목록 밖을 막는 그물이다. 새 부재 불변식은 그 표에 한 줄 더한다.
아래는 고치기 전 서술이다.

전체 트리(`git ls-files`)를 훑는 것은 **4개뿐**이다. 나머지 35개는 목록 밖으로
코드가 옮겨지면 조용히 통과한다.

`cache_resource_url` 이 `mobius/cnt.js` 나 새 모듈에서 되살아나면
`no-resource-cache` 는 통과한다.

### 7.4 ~~감시가 아예 없는 불변식~~ — **넷 다 시험으로 고정했다** (2026-09-06)

- **워커 카운터의 상대 증분** — `test/counter-increment.test.js`. `sql_action.js` 의
  `.update({ cni:` 절대값 문장은 전부 마스터 전용 함수(`delete_oldest` ·
  `update_cnt_cni` · `reconcile_cnt_counters`) 안이고, 워커 경로 둘
  (`update_parent_counters` · `update_parent_by_delete`)은 `raw('cni ± 1')`·`raw('cbs ± ?')`
  이며, 마스터 전용 함수는 `reconcile`/`purge_sweep` 만 부른다(코어 전체 grep)
- **`purge_sweep`/`reconcile_counters` 가 마스터에서만 돈다** — `test/master-only-jobs.test.js`.
  `app.js` 의 `if (cluster.isMaster) {` 블록 경계를 잡아 `setInterval` 둘이 그 안에 한 번씩,
  워커 블록·라우트에서는 어느 이름도 부르지 않고, `db_sql.purge_sweep`/`reconcile_cnt_counters`
  는 각자의 tick 함수 안에서만 불린다
- **`acp_eval.js` 부활 금지** — §5.4 때 `test/acp-field-policy.test.js` 가 파일 존재와 평가기
  정의 위치를 보고, `test/core-invariants.test.js` 가 코어 전체에서 이름을 본다
- **`arm()` 의 유휴 타이머 한계** — `test/outbound-timeout.test.js` 에 드립 서버 시험을
  더했다(한도 300ms, 100ms 간격 12바이트 → 끊지 않고 다 받는다). 총 상한으로 바꾸면 실패한다

변이 8건 전부 잡힘(카운터 절대값 셋·마스터 밖 호출 셋·다른 모듈 호출·총 상한 타이머).
아래는 고치기 전 서술이다.

- **워커 카운터의 상대 증분**(`cni + 1`) — `CLAUDE.md` 가 명시한 불변식인데
  시험이 없다
- **`purge_sweep`/`reconcile_counters` 가 마스터에서만 돈다** — 배치가
  감시되지 않는다
- **`acp_eval.js` 부활 금지** — 문서에만 있다
- **`arm()` 의 유휴 타이머 한계** — 실측은 `outbound.js:60-74` 에 적혀 있으나
  시험으로 고정돼 있지 않다

### 7.5 ~~헛도는 시험 하나~~ — **고쳤다** (2026-09-05)

```
test/rsc-catalog.test.js:32-48   liveSuccess()
```

정규식이 `responder.response_result(x, y, '200', '2000'` 형태를 찾는데,
`fe1e694` 가 호출부를 `settle.result(...)` 로 바꿔서 **이제 주석 한 줄만
맞힌다.** "성공 코드의 (http, rsc) 쌍이 모두 카탈로그에 있다" 는 시험이
아무것도 검사하지 않는다.

**고친 것.** 성공 코드는 이제 생산자가 결과 객체의 `rsc: 'CREATED'` 같은
카탈로그 **이름**으로 올린다(응답 구조 2단계). 시험이 그 이름을 전부 모아
카탈로그에 있는 성공 항목인지 보고, OK·CREATED·UPDATED·DELETED 넷이 반드시
잡혀야 통과한다(헛돌지 않는지). 변이 — `DELETED` 를 `NOT_FOUND` 로 바꾸면 실패.

---

## 8. ~~WebSocket 알림 — 분류가 애매한 것~~ — **지웠다** (2026-09-06)

**경로째 뺐다** — 사용자 결정("WS 알림 자체를 지우자"). 타임아웃을 넣은 커밋
`7fed365` 바로 뒤에 `request_noti_ws` · `post` 의 `ws:` 분기 · npm `websocket` ·
`test/sgn-ws-timeout.test.js` 를 지웠다. `ws://` nu 는 이제 ID 형 nu 와 같이
"받을 놈이 없는" 구독이다 — 접속 시도 없이 `[noti] fail - … (unsupported scheme)`.
구독 생성 때 막지는 않는다(nu 스킴 검사는 원래 없다). `test/removed-paths.test.js`
가 되살아남을 막는다.

**배포됨** `9332bde` 2026-09-06 12:16 KST(03:16:41 UTC) — `git pull` → `npm prune`
(websocket 과 그 의존성 제거) → 재기동, 워커 24 가 2초 안에 올라옴. 스모크 21/21,
알림 프로브 6단계 기대대로(HTTP 직접 · AE poa 경유 · **MQTT**). 재기동 뒤 첫
관찰: 5xx 0 · 403 0 · 중단 0 · `[outbound]` 0 · unsupported-scheme 0.

프로브 함정 하나를 이때 알았다 — `noti-remote.js` 의 다섯째 인자는 CSE **ID**
(`Mobius2`)이지 CSE base 이름(`Mobius`)이 아니다. `Mobius` 로 주면 MQTT 토픽
`/oneM2M/req/Mobius/...` 를 듣는데 Mobius 는 `/oneM2M/req/Mobius2/...` 로 발행하므로
2단계가 "알림 2건" 으로 나온다. 발행 판정은 stderr(`~/.pm2/logs/Mobius-error.log`)
에 `[noti] unknown mqtt` 로 남는다 — ok 만 stdout 이다. 브로커를 `#` 로 엿들어
실제 토픽을 보고 알았다. 아래는 지우기 전, 타임아웃을 넣었을 때의 서술이다.

`mobius/sgn_man.js` 의 `request_noti_ws` 에 **자체 타이머**를 걸었다. 한도는
`outbound.limitMs()` — http/coap 와 같은 값(conf 의 `outboundTimeoutMs`, 기본
10초)이다. 한도 안에 `connect` 도 `connectFailed` 도 안 오면
`[outbound] notify ws …` 를 남기고 `[noti] fail ws … (outbound timeout …)` 로
판정한 뒤 `ws_client.abort()` 로 요청을 파기한다. 파기하면 라이브러리가
`connectFailed`("socket hang up") 를 뒤따라 올리므로(Node 22·24 둘 다 실측)
`settled` 표식이 두 번째 판정을 막는다.

`outbound.arm` 을 쓰지 않은 이유 — `ws_client` 는 http 요청 객체가 아니다.
`setTimeout` 이 없고 요청 객체는 라이브러리 안에 있으며, 결과를
`connect`/`connectFailed` 로 알린다. arm 의 자체 타이머가 듣는
`response`/`error`/`close` 가 오지 않아, 그대로 걸면 접속이 된 뒤에도 타이머가
살아 거짓 '끊는다' 로그를 남긴다.

시험 `test/sgn-ws-timeout.test.js` 3건 — 101 을 안 주는 서버(한도 안에 판정 ·
소켓 FIN · 판정 한 번), 정상 접속(본문 도착 · 판정 unknown 하나 · 한도를 넘겨도
타이머 안 터짐), 접속 거부(곧바로 실패 · 한도 뒤 두 번째 판정 없음). 변이 8건
중 6건 잡힘, 2건은 등가(connect/connectFailed 의 `clearTimeout` 제거 —
`settled` 가 타이머를 무력화하므로 동작이 같다. 정리용으로 남겼다).
`test/outbound-timeout.test.js` 의 사각지대 주석은 이 시험을 가리키도록 고쳤다.

실측(2026-09-06): 배포 구독 3,463 의 nu 스킴은 mqtt 3,436 · http 24 · https 3.
`ws://`/`wss://` 는 sub nu · ae poa(568행) · csr poa 모두 **0건**. 장애가 있었던
것이 아니라 "고칠 때 같이 고친" 것이다. 아래는 고치기 전 서술이다.

```
mobius/sgn_man.js:341-349   ws_client.connect(nu, subprotocol)   ← 인자 2개, 옵션 없음
```

아웃바운드 타임아웃이 없다. 상대가 TCP 는 받아놓고 101 Switching Protocols 를
영영 안 주면 `connect` 도 `connectFailed` 도 발화하지 않는다.

**다만 실사용이 없다** — 배포 구독 3,463개의 `nu` 스킴은 99.85%가 `mqtt://`,
나머지가 `http://` 3건이다. `ws://` 는 0건이다.

그래서 P0~P4 어디에도 넣지 않았다. **고칠 때 같이 고치면 되는 것**으로 둔다.
`test/outbound-timeout.test.js` 의 커버리지 감시는 이 자리를 보지 못하며,
그 사각지대가 시험 주석에 적혀 있다.

---

## 9. 착수 규칙

1. **항목의 `파일:행` 을 먼저 열어라.** 이 문서도 낡는다
2. **고친 것은 시험으로 못박아라.** 이 저장소의 관행이고, §7 이 그 관행의
   빈틈을 적어 둔 것이다
3. **시험이 정말 잡는지 돌연변이로 확인하라.** 값을 반대로 바꿔 보고 실패하는지
   본다. 주석만 보고 통과하는 시험을 이 저장소에서 여러 번 만들었다
4. **MySQL 경로를 바꿨으면 배포 규모에서 확인하라.** 로컬 시험은 sqlite 로 돈다
5. **마스터에서 도는 것을 바꿨으면 재기동 후 실제로 봐라.** 워커와 달리
   자동 복구가 없다
6. **지우기 전에 시험부터 고쳐라.** 이 저장소의 소스 감시 시험은 대부분
   `readFileSync` 에 `try/catch` 가 없다 — 파일이 사라지면 ENOENT 로 던진다.
   프록시를 지울 때 그런 자리가 시험 4개 파일 7개 시험 + 도구 1개였다.
   시험을 먼저 고치면 중간 상태에서도 `npm test` 가 통과한다
