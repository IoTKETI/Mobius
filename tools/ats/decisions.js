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
    { match: /^TC_CSE_SUB_(UPD_008|NTF_003)$/, reason: '구독의 bn(batchNotify) · ln(latestNotify)으로 알림을 모으지 않는다 — 사용자 결정 2026-12-19. 모아 두려면 알림과 시한을 워커들이 함께 보는 곳에 저장해야 한다. 값은 저장하고 돌려주며 알림은 사건마다 바로 보낸다. 배포 구독 3,024개 중 bn · ln 을 쓰는 것은 0개다. bn 만 준 SUB_UPD_007 은 낱개 알림도 받아 주어 통과한다' }
];
