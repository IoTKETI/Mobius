'use strict';
/*
 * Mobius 의 PICS — ATS 가 "이 IUT 가 무엇을 지원하는가" 로 묻는 값이다. ATS 기본값(OneM2M_Pics.ttcn)은 모두 true 이고,
 * 여기서 false 인 것은 Mobius 가 하지 않기로 정한 것이다(이유를 옆에 적는다).
 *
 * 두 곳에서 쓴다:
 *   · in-profile.json 의 조건 — false 면 그 시험은 'n/a'(IN 프로파일이 돌리지 않는다)
 *   · 시험 안의 t.require_pics — ATS 함수 첫머리의 "if(not(PICS_X)) inconc" 를 그대로 옮긴 것
 */
module.exports = {
    PICS_IN_CSE: true,
    PICS_MN_CSE: false,
    PICS_ASN_CSE: false,
    PICS_AE_IPE: false,

    PICS_ACP_SUPPORT: true,
    PICS_UNSTRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT: true,
    PICS_STRUCTURED_CSE_RELATIVE_RESOURCE_ID_FORMAT: true,
    PICS_PRIMITIVE_SCOPE_CSE_RELATIVE: true,
    PICS_PRIMITIVE_SCOPE_SP_RELATIVE: true,
    PICS_PRIMITIVE_SCOPE_ABSOLUTE: true,

    PICS_BLOCKING_REQUEST: true,
    PICS_NON_BLOCKING_REQUEST_SYNCH: false,      // rt=1 은 501-5(5206) — <request> 리소스가 없다
    PICS_NON_BLOCKING_REQUEST_ASYNCH: true,      // rt=2 는 X-M2M-RTU 가 있을 때만(없으면 501-7)

    PICS_SUBSCRIPTION_VERIFICATION: false,      // 구독 생성 때 검증 요청(vrq)을 보내지 않는다(2026-09-06 지움)

    PICS_CB_CST: true,
    PICS_CB_NL: false,                           // CSEBase 의 nl(nodeLink)을 채우지 않는다(사용자 결정 2026-12-19). 선택 속성이고,
                                                 // 가리킬 <node> 아래에 장비 정보(mgmtObj)를 HTTP 로 만들 수 없다. AE · csr 의 nl 은 받은 값을 저장한다
    PICS_AE_LBL: true, PICS_AE_APN: true, PICS_AE_POA: true, PICS_AE_ACPI: true,
    PICS_CSR_LBL: true, PICS_CSR_CST: true, PICS_CSR_POA: true, PICS_CSR_NL: true,
    PICS_CNT_LBL: true, PICS_CNT_MNI: true, PICS_CNT_CR: true, PICS_CNT_MBS: true, PICS_CNT_MIA: true, PICS_CNT_ACPI: true,
    PICS_CIN_LBL: true, PICS_CIN_CR: true, PICS_CIN_CNF: true,
    PICS_SUB_LBL: true, PICS_SUB_EXC: true, PICS_SUB_CR: true, PICS_SUB_ACPI: true,
    PICS_ACP_LBL: true,
    PICS_GRP_LBL: true, PICS_GRP_GN: true, PICS_GRP_ACPI: true, PICS_GRP_MACP: true
};
