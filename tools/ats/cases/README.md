# ATS 시험 옮기는 법

이 폴더의 `.js` 파일(이름이 `_` 로 시작하는 것은 빼고)이 내보내는 배열이 시험 목록이다. 한 항목은 `{ id, run }` 이다.

- `id` 는 ATS 시험 이름 그대로다(`TC_CSE_...`). `profile/in-profile.json` 에 없는 이름이면 `test/ats-harness.test.js` 가 실패한다.
- `run(t)` 는 ATS 의 그 시험이 부르는 `f_CSE_...` 함수를 옮긴 것이다. 원문은 ATS ttcn 에서 이름으로 찾는다.

## Release 3 시험

`r3/` 에는 ATS 의 Release 3 시험 파일(`OneM2M_Testcases_CSE_Release_3.ttcn`, 625건)에서 옮긴 시험을 둔다. IN 프로파일에 없는 시험이라
`node tools/ats/run.js --r3` 로 따로 돌린다. 그냥 돌리면 IN 프로파일 시험만 돈다. 이름은 `profile/release3.json` 에 있어야 하고,
여러 파일이 같이 쓰는 함수는 `_sub.js`(구독) · `_remote_cse.js`(원격 CSE 등록) · `_dmr.js`(생성 · 조회 · 갱신)처럼 이름이 `_` 로
시작하는 파일에 둔다.

옮긴 것은 구독(SUB) · 리소스 다루기(DMR) · 등록(REG) · ACP(SEC_ACP) · 시맨틱(SEM)이다. 나머지는 이 CSE 에 없는 것이라 옮기지 않았다 —
schedule · timeSeries · announcement(ANNC · AEA) · 위치 정책 동작(LOC) · 종단 보안(SEC_ESP · ROL · ESC) · 동적 권한(DAU) · 3GPP 연동.

속성만 조회(partial retrieve)는 TS-0009 V3.5.0 6.2.2.2 대로 보낸다. Content 의 속성 목록은 `?atrl=pi+ct`, 주소 끝의 `#pi` 는 떼어
`?atrl=pi` 다. 그래서 ATS 가 둘로 나눈 시험(DMR_RET_004 와 005)이 HTTP 로는 같은 요청이다.

## 옮기는 순서

1. ATS 에서 `testcase TC_...` 를 찾아 어떤 함수를 어떤 인자로 부르는지 본다.
2. 그 함수에서 앞준비(`f_cse_preamble_*`, `f_cse_createResource`), 보내는 요청, `alt` 의 pass 갈래(기대 rsc 와 본문 템플릿)를 읽는다.
3. 함수 첫머리의 `if(not(PICS_X)) inconc` 는 `t.require_pics('PICS_X')` 로 옮긴다.
4. 기대 본문의 `mw_content*` 템플릿은 `lib/templates.js` 의 `must`(rcn=1 의 필수 속성)와 `lib/match.js` 의 `ANY` · `ABSENT` 로 옮긴다.

## t 가 하는 일

| ATS | 시험기 |
|---|---|
| `f_cse_preamble_registerAe()` | `await t.register_ae()` — `{ poa: true }` 면 알림 수신기가 poa |
| `f_cse_preamble_subscriptionVerification` | `await t.subscription_preamble()` — ACP 와 AE2(poa = 수신기). 구독 nu 는 `t.addr(ae2)` |
| `f_cse_createResource(ty, 템플릿, 부모)` | `await t.aux(부모, 'cnt', { attrs })` — 2001 이 아니면 inconc |
| `f_cse_createAccessControlPolicyAux(이름, acor, acop)` | `await t.acp_aux({ acor, acop })` — CSEBase 아래, 수퍼유저, pvs 는 all/63 |
| `f_cse_isResourcePresent(i)` | `await t.present(rec)` — 2000 이면 true |
| `f_cse_isResourceNotPresent(부모, rn)` | `await t.not_present(부모, rn)` — 4004 일 때만 true |
| 원격 CSE(CseSimu)가 받는 요청 | `t.recv.handle(이름, rec => ({ rsc, body }))` — `t.recv.url(이름)` 을 원격 CSE 의 poa 로 적는다 |
| 요청 보내기 | `t.create(부모, 타입, opts)` · `t.retrieve(rec, opts)` · `t.update(rec, 속성, opts)` · `t.del(rec, opts)` · `t.send(프리미티브)` |
| `f_getResourceAddress(i, 방식, 범위)` | `t.addr(rec, { method: 'structured'\|'unstructured'\|'hybrid', scope: 'cse'\|'sp'\|'abs' })` — CSEBase 는 `null` |
| `f_getOriginator(i)` | `t.origin_for(rec)` |
| `mw_responsePrimitive(int2001, 내용)` | `t.expect_rsc(r, 2001)` · `t.expect_body(r, 모양)` · `t.expect_no_body(r)` |
| 알림 받기(`mcaPortIn.receive`) | `await t.expect_notify(x => x.name === ae2.rn && x.sgn, ms)` |
| `f_compareURIs(i, uri)` | `t.same_address(rec, uri)` |
| `f_cse_postamble_deleteResources()` | 자동 — 만든 것을 거꾸로 지운다 |

요청 opts 는 `to`(주소를 직접) · `how`(주소 형식) · `fr`(요청자, null 이면 헤더 없음) · `rcn` · `rt` · `rtu` · `query` · `headers` · `raw`(본문 문자열) 이다.

## ATS 와 다르게 보내는 것

ATS 템플릿이 규격과 어긋나 요청이 IUT 의 결함과 상관없이 실패하는 자리만 고쳐 보낸다. 고친 곳마다 그 파일 주석에 이 절을 적는다.

| 자리 | ATS | 시험기 | 근거 |
|---|---|---|---|
| remoteCSE 등록(`m_createRemoteCSEBase` · `m_contentCreateRemoteCSE`) | `cSE_ID := omit` (주석은 `//M`) | `csi` = From | TS-0004 V3.11.2 표 7.4.4.1-3 — CSE-ID 는 생성에서 M. `reg.js` 는 `ATS_REG_CSI=0` 이면 ATS 그대로 |

## 판정

- 기대와 다르면 `t.fail(문장)` 이나 `expect_*` 가 던진다 → `fail`. 앞준비가 안 되면 `inconc`.
- Mobius 가 하지 않기로 정한 기능은 `pics.js`(PICS 가 있는 것) 나 `decisions.js`(그 밖) 에 이유와 함께 둔다.
