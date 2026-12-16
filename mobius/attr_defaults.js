'use strict';
/**
 * 갱신으로 지울 수 있는 선택 속성의 기본값 — 생성 때 그 속성을 안 보내면 채우는 값이다.
 *
 * oneM2M 은 갱신(UPDATE)에서 속성을 null 로 보내면 "그 속성을 지워라" 로 정한다. 지운
 * 리소스는 처음부터 그 속성 없이 만든 리소스와 같아야 하므로, 지운 속성은 생성 기본값으로
 * 돌아간다(resource.js 의 null_on_update). 생성 빌더도 같은 값을 이 표에서 읽는다 — 두 곳에
 * 따로 적으면 한쪽만 바뀌어 어긋난다.
 *
 * 표에 있는 것은 **update_opt_attr_list 에 있는 속성**뿐이다. 생성만 쓰는 기본값(csr cst ·
 * grp mt·csy · sub psn·su · lcp lot 등)과 클라이언트가 못 보내는 속성의 저장값(cnt li — Release 3 에서
 * 생성·갱신 모두 NP 다)은 갱신이 건드리지 않으므로 빌더에 그대로 있다.
 * 표에 없는 선택 속성은 생성 때 아무것도 채우지 않는다 — 갱신 null 도 null 그대로 저장한다.
 *
 * 기본값이 꼭 필요한 이유: 코어가 이 값을 직접 읽는다. 알림 발송은 sub 의 enc·nct 를,
 * 보존 정책 정리는 cnt 의 mni·mbs 를 읽는다. enc 를 null 로 둔 구독은 알림이 조용히 끊겼다
 * (2026-12-08 실측). 컬럼이 NOT NULL 이라 null 을 그대로 쓰면 500 이 나는 것도 있다
 * (et · apn · or · mia · li · gn · lou, 같은 날 실측).
 *
 * cnt 의 mni·mbs 는 보존 정책(cnt.js 의 retention_default)이 먼저다. 여기 값은 정책이
 * 없을 때의 값이다.
 */

var defaults = require('./defaults');

// 모든 타입에 공통 — resource.js 의 build_resource 가 채운다
var COMMON = {
    acpi: [],
    et: defaults.DEFAULT_ET,
    lbl: [],
    at: [],
    aa: []
};

var BY_TYPE = {
    ae:  { apn: '', poa: [], or: '', nl: '', csz: '', srv: '' },
    csr: { poa: [], mei: '', tri: '', nl: '', srv: '' },
    // cnt disr · sub nfu · nod hcl 은 Release 3 에서 갱신할 수 있게 됐다(2026-12-15) — 지운 것과 안 보낸 것이
    // 같아야 하고, SQLite 의 cnt.disr 는 NOT NULL 이라 null 을 그대로 쓰면 500 이다.
    cnt: { mni: '3153600000', mbs: '3153600000', mia: '31536000', or: '', disr: '' },
    grp: { macp: [], gn: '' },
    lcp: { lou: '0' },
    nod: { mgca: '', hcl: '' },
    smd: { or: '', soe: '', rels: [] },
    // sst 가 빌더(mms.js)에만 있어서 PUT sst:null 이 NULL 을 저장했다 — sst 없이 만든 mms 는 기본값인데
    // 지운 mms 는 sst 가 응답에서 빠졌다(2026-12-10 두 백엔드 실측).
    // Release 3(TS-0004 6.3.4.2.59): sst 는 1 OFFLINE(기본) · 2 ONLINE. asd 는 생성 불가라 언제나 빈 목록으로
    // 시작한다. osd 는 생성 필수라 표에 없다(갱신 null 은 400-72).
    mms: { asd: [], sst: '1' },
    // nct 를 주지 않으면 all attributes(1)다 — TS-0004 7.4.8.2.1 Recv-6.5 3), TS-0001 표 9.6.8-4. 2(modified
    // attributes)였고 발송이 1 과 2 를 같은 전체 본문으로 보내 드러나지 않았다. 4단계(2026-12-16)에서 2 를
    // 규격대로 보내게 되며 기본값을 맞췄고, 이미 2 로 저장된 구독은 migrations/025 가 1 로 바꾼다(사용자 결정).
    sub: {
        enc: { net: ['1'] }, exc: '100', gpi: '', nfu: '', bn: {}, rl: '', pn: '',
        nsp: '', ln: '', nct: '1', nec: ''
    },
    fwr: { dc: '', uds: '' },
    bat: { dc: '' },
    dvi: { dc: '' },
    dvc: { dc: '', ena: 'true', dis: 'true' },
    rbo: { dc: '', rbo: 'true', far: 'true' }
};

function lookup(rootnm, attr) {
    var own = Object.prototype.hasOwnProperty;
    if (own.call(BY_TYPE, rootnm) && own.call(BY_TYPE[rootnm], attr)) {
        return { found: true, value: BY_TYPE[rootnm][attr] };
    }
    if (own.call(COMMON, attr)) {
        return { found: true, value: COMMON[attr] };
    }
    return { found: false };
}

/** 이 타입의 이 속성에 생성 기본값이 있는가 */
exports.has = function (rootnm, attr) {
    return lookup(rootnm, attr).found;
};

/**
 * 생성 기본값. 없으면 undefined.
 *
 * **새 사본을 준다.** 목록·객체 기본값을 여러 리소스가 한 객체로 나눠 쓰면 한 리소스를
 * 고치는 코드가 다른 리소스의 기본값까지 바꾼다.
 */
exports.of = function (rootnm, attr) {
    var hit = lookup(rootnm, attr);
    if (!hit.found) {
        return undefined;
    }
    var v = hit.value;
    return (v !== null && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
};

// 시험이 표 전체를 훑는다 — update_opt_attr_list 와 대조
exports.COMMON = COMMON;
exports.BY_TYPE = BY_TYPE;
