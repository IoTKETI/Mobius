'use strict';
/*
 * 돌리지 않기로 정한 시험 — 이름(정규식)과 이유. 옮긴 시험이 있어도 여기 걸리면 'skip' 이다.
 * PICS 로 가릴 수 있는 것은 pics.js 에 두고, 여기는 PICS 가 없거나 PICS 가 true 인데도 안 하는 것만 둔다.
 * 위에서부터 처음 맞는 것 하나를 쓴다.
 */
module.exports = [
    { match: /^TC_CSE_PCH_004$/, reason: 'IUT 가 원격 CSE 의 pollingChannel 을 만들어 폴링하는 시험 — IN 전용 CSE 가 할 수 없다' },
    { match: /^TC_CSE_PCH_|_PCH(_|$)/, reason: 'pollingChannel(ty 15) 을 구현하지 않는다 — 사용자 결정 2026-12-18. 배포에 poa 없는 rr=false AE 8개뿐, /pcu 요청 32일간 0건' },
    { match: /^TC_CSE_SUB_CRE_003$/, reason: '구독 검증 요청(vrq)을 보내지 않는다(pics.js PICS_SUBSCRIPTION_VERIFICATION=false) — ATS 함수에 PICS 조건이 없어 5204 를 기대한다' },
    { match: /^TC_CSE_REG_(CRE_00[567]|DEL_00[67])$/, reason: 'MN-CSE 로서 IN-CSE 에 등록하는 시험 — 이 CSE 는 IN 전용이다(ASN·MN 모드를 지웠다). IN 프로파일이 조건 없이 부른다' },
    { match: /^TC_CSE_GMG_UPD_010$/, reason: 'ATS 함수 미완성 — 원격 CSE 색인이 -1 로 남아 대상이 CSEBase 가 되고 본문이 빈 그룹 갱신이다(TODO 주석). 옮기지 않았다' },
    { match: /^TC_CSE_DMR_UPD_015_(AE|CNT|GRP|SUB)_ACPI$|^TC_CSE_DMR_UPD_015_GRP_MACP$/, reason: 'acpi · macp 를 받은 모양 그대로 돌려주지 않는다 — 사용자 결정 2026-12-18. 내부 ri 로 저장하고(ACP 판정이 그 모양으로 찾는다) 응답은 CSE 상대 구조 주소로 낸다. 이 시험은 비구조 주소(ACP 의 ri)를 보내고 같은 글자를 기대한다. 맞추려면 받은 글자를 한 벌 더 저장해야 하는데 응답에만 쓰인다. 같은 ATS 의 SEC_ACP_UPD_001 은 모양과 상관없이 맞는 주소면 통과시킨다' },
    { match: /^TC_CSE_DMR_CRE_002_FLXC$/, reason: 'flexContainer 는 m2m:fcnt(cnd 가 org.onem2m.home.device.) 와 홈 기기 moduleclass 8종(hd:*)만 받는다 — 사용자 결정 2026-12-18. 이 시험은 genericInterworkingService(m2m:gis)를 만든다. 받으려면 ty 28 의 모르는 최상위 이름과 고유 속성을 저장할 자리(fcnt 표는 hd 속성 컬럼으로 고정)가 필요하고, 그 갱신 시험은 IN 프로파일에 없다. 최상위 이름 m2m:gis 와 약칭 srvN 은 규격에서 확인하지 못했다. 배포 fcnt·hd 0개' },
    { match: /^TC_CSE_DMR_RET_021_SUB$/, reason: 'schedule(ty 18)을 구현하지 않는다 — 사용자 결정 2026-12-19. 이 시험이 보는 것은 schedule 이 아니라 구독을 rcn=1 로 읽은 응답에 자식이 없는지이고, 구독의 자식을 만들려고 schedule 을 쓴다. 같은 검사는 DMR_RET_021_CNT·GRP·ACP 가 통과한다. 저장만 하면 schedule 을 걸어도 알림 시간대가 지켜지지 않고, 그 동작은 ATS 가 시험하지 않는다' },
    { match: /^TC_CSE_REG_CRE_(009|029|031)$/, reason: 'announcement 를 구현하지 않는다 — AEAnnc(ty 10002)를 받지 않는다(사용자 결정 2026-12-19). 세 시험은 AE 가 MN-CSE 에 S 형 AE-ID 로 등록할 때 MN-CSE 가 IN-CSE 에 AEAnnc 를 만드는 절차다(시험기가 MN-CSE 노릇). MN-CSE 가 붙어 있을 때만 일어나고 배포 csr 는 0개다. 같은 절차의 MN-CSE 쪽 시험(REG_CRE_005~007 · DEL_006 · 007)도 skip 이다. AE 가 IN-CSE 에 직접 S 로 등록하는 시험은 통과한다. 일반 announcement 시험(TC_CSE_ANNC_*)은 IN 프로파일에 없다' },
    { match: /^TC_CSE_DMR_00[12]_(CRE|UPD|RET|DEL)$/, reason: '원격 CSE 의 CSE-ID 로 된 주소(/<csi>/…)를 그 CSE 로 넘기지 않는다 — 사용자 결정 2026-12-19. AE 가 이 CSE 에 다른 CSE 의 리소스를 SP 상대 주소로 요청하면 대신 전달하는 절차(retargeting)다. 원격 CSE 가 remoteCSE 로 등록되어 있을 때만 일어나고 배포 csr 는 0개다. 지금은 CSE-ID 를 뗀 뒤 첫 조각이 csr 의 rn 과 같은 주소만 넘긴다. 맞추려면 주소의 CSE-ID 를 이 CSE 것인지 확인하고, csr 을 csi 로 찾고, Origin 을 SP 상대로 바꿔야 한다(요청 주소를 푸는 자리라 모든 요청이 지난다)' },
    { match: /^TC_CSE_SUB_UPD_00[45]$/, reason: '구독의 exc(expirationCounter)를 세지 않는다 — 사용자 결정 2026-12-19. 알림을 보낼 때마다 1씩 줄이고 0 이 되면 구독을 지우는 기능이다. 값은 저장하고 돌려준다. 배포 구독 3,024개 중 2,777개가 exc 100, 246개가 0 이라(옛 기본값 100 이 저장됐다) 세기 시작하면 알림 100번 뒤 그 구독들이 지워진다' },
    { match: /^TC_CSE_SUB_(UPD_008|NTF_00[34])$/, reason: '구독의 bn(batchNotify) · ln(latestNotify)으로 알림을 모으지 않는다 — 사용자 결정 2026-12-19. 모아 두려면 알림과 시한을 워커들이 함께 보는 곳에 저장해야 한다. 값은 저장하고 돌려주며 알림은 사건마다 바로 보낸다. 배포 구독 3,024개 중 bn · ln 을 쓰는 것은 0개다. bn 만 준 SUB_UPD_007 은 낱개 알림도 받아 주어 통과한다' },
    // Release 3 시험(--r3) — IN 프로파일에 없다
    { match: /^TC_CSE_SUB_CRE_(001_TSI|007)$/, reason: 'timeSeries(ty 29) · timeSeriesInstance(ty 30)가 없다 — 코드와 표를 지웠다. 두 시험은 timeSeries 를 만들고 그 위에 구독을 건다' },
    { match: /^TC_CSE_SUB_CRE_006_OM$/, reason: '구독의 enc.om(operationMonitor)을 받지 않는다 — 501-8, 사용자 결정 2026-12-16' },
    { match: /^TC_CSE_SUB_NTF_009$/, reason: 'ATS 함수 미완성 — 그룹의 /fopt 를 nu · nfu 로 단 구독을 만든 뒤, 알림이 생길 사건 없이 알림을 기다린다. 옮기지 않았다' },
    { match: /^TC_CSE_SUB_CRE_014_NET_[2345]$/, reason: 'nct 2(modified attributes)를 net 2~5 와 묶은 구독을 받는다 — 사용자 결정 2026-12-16. 이 시험은 4000 으로 거절하기를 기대하고 규격의 표(TS-0001 V3.22 표 9.6.8-4)도 nct 2 를 net 1 · 7 에만 둔다. 공개 nCube 가 nct 2 · net 3 으로 구독하고 알림에서 리소스 전체를 읽어, 거절하면 그 구독이 만들어지지 않는다. 이 조합의 알림에는 리소스 전체를 담는다' },
    { match: /^TC_CSE_SUB_CRE_008$/, reason: 'ATS 결함 의심 — 그룹의 /fopt 로 만든 구독에 2001 과 m2m:sub 본문을 기대하지만, 같은 ATS 의 그룹 시험 GMG_001_CRE 는 /fopt 생성에 2000 과 멤버별 집계 응답을 기대한다. 이 CSE 는 그쪽을 따른다. 멤버의 응답은 2001 이고 gpi · nfu 를 단 구독이 만들어진다(2026-12-25 확인)' },
    { match: /^TC_CSE_SUB_NTF_006$/, reason: '구독의 pn(pendingNotification)으로 알림을 쌓아 두지 않는다 — 사용자 결정 2026-12-30. 받는 쪽이 꺼진 동안의 알림을 저장했다가 다시 켜지면 보내는 기능이다. 이 CSE 의 알림은 한 번 보내고 끝나며 실패를 저장하지 않는다. 값은 저장하고 돌려준다. 배포 구독 3,024개 중 pn 을 쓰는 것은 0개다. 마지막 하나만 기대하는 SUB_NTF_005 는 통과한다' },
    { match: /^TC_CSE_SUB_NTF_00[78]$/, reason: '원격 CSE 가 AE 의 주소로 보낸 알림(m2m:sgn)을 그 AE 의 poa 로 넘기지 않는다 — 2026-09-06 에 지웠고 되살리지 않는다(사용자 결정 2026-12-30). 원격 CSE 가 붙어 있을 때만 쓰이고 배포 csr 는 0개다' },
    { match: /^TC_CSE_DMR_(CRE_02[23]|RET_026|UPD_01[78])_|^TC_CSE_DMR_UPD_004_ACP_PV_AT_LBL$/, reason: 'announcement 를 구현하지 않는다 — 사용자 결정 2026-12-19. 이 시험들은 at · aa 를 준 리소스를 다른 CSE 에 알리고(원본의 만들기 · 갱신이 그쪽으로 번진다) 그 주소를 at 에 적는 절차다. at · aa 는 저장하고 돌려준다' },
    { match: /^TC_CSE_DMR_(RET_02[2345]|DEL_004|DEL_01[4567])_SUB$/, reason: 'schedule(ty 18)을 구현하지 않는다 — 사용자 결정 2026-12-19. 구독의 자식으로 schedule 을 쓴다. 같은 검사를 컨테이너 · 그룹 · ACP 로 하는 시험은 돌린다' },
    { match: /^TC_CSE_REG_CRE_027$/, reason: 'IUT 가 다른 CSE 에 remoteCSE 로 등록하는 시험 — 이 CSE 는 IN 전용이다(ASN·MN 모드를 지웠다). 옮기지 않았다' },
    { match: /^TC_CSE_SEM_(CRE_00[6-9]|CRE_01[0-6]|UPD_00[7-9]|UPD_01[0-3]|RET_002|RET_01[0-2]|DEL_00[1-3])$/, reason: 'ontologyRepository · ontology · semanticMashup* (ty 38~42)이 없다 — 표도 빌더도 없다. 옮기지 않았다' },
    { match: /^TC_CSE_SEM_(CRE_00[2-5]|CRE_01[89]|UPD_00[4-6])$/, reason: 'semanticDescriptor 를 온톨로지로 검증하지 않는다 — vlde(validationEnable)는 저장하고 돌려주기만 한다(사용자 결정 2026-12-15). 옮기지 않았다' },
    { match: /^TC_CSE_SEM_RET_00(1|[3-6]|8)$|^TC_CSE_SEM_RET_01[34]$/, reason: '시맨틱 질의 · 시맨틱 탐색(smf)을 하지 않는다 — 시맨틱 브로커 호출을 걷어냈다(2026-08-31). 옮기지 않았다' },
    { match: /^TC_CSE_SEM_RET_007$/, reason: 'ATS 함수 미완성 — 대상 주소가 "NotInitialized" 로 남아 있다. 옮기지 않았다' },
    { match: /^TC_CSE_SEM_RET_009$/, reason: '내용 기반 탐색(cfs · cfq)을 하지 않는다 — 규격이 지원하지 않는 CSE 에 정한 응답 5001(501-6)로 답한다(2026-12-15). 옮기지 않았다' }
];
