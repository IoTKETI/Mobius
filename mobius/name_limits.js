'use strict';
//
// 생성 시 이름·경로·AE-ID 길이 검사 (ri/sri 설계 메모 §3 A4).
//
// oneM2M 은 길이를 정하지 않는다. 한계는 **이 CSE 의 저장소**다 — lookup.rn 이 varchar(45),
// lookup.ri(구조 경로 `pi/rn`)가 varchar(200), lookup.sri(짧은 id · AE 는 aei)가 varchar(45).
// 넘는 값은 MySQL strict 모드가 "Data too long" 으로 거절해 요청이 500 으로 끝났다.
// 사용자는 oneM2M 을 모르므로 "왜 안 되는지" 를 말해 줘야 대처한다 — 500 은 그것을 숨긴다.
// 그래서 받는 쪽에서 400 으로 끊고, 사유 문구에 이 CSE 의 한계라고 적는다(reason.js 가
// 여기 상수로 문구를 만든다).
//
// 값은 배포 스키마의 것이다. 처음엔 rn·sri 가 45 였고, 마이그레이션 018(2026-09-06 적용)이
// rn·sri·spi 를 200 으로 넓힌 뒤 RN_MAX·ID_MAX 를 200 으로 올렸다 — 코드가 스키마보다
// 앞서면 DB 가 500 을 낸다. test/name-limits.test.js 가 mobius/db/mobiusdb.sql 의 폭을
// **넘지 않는지** 대조한다. 경로(ri)는 PK·FK 폭이라 200 그대로다.
//
// AE-ID 의 형식(S/C 로 시작)은 검사하지 않는다 — 사용자 결정, mobius/ae.js 참고.

var RN_MAX = 200;
var PATH_MAX = 200;
var ID_MAX = 200;

// 넘으면 사유 코드, 아니면 null. 둘 다 넘으면 이름 쪽이다 — 고칠 것이 이름이다.
function check(rn, ri) {
    if (typeof rn === 'string' && rn.length > RN_MAX) { return '400-68'; }
    if (typeof ri === 'string' && ri.length > PATH_MAX) { return '400-69'; }
    return null;
}

// 사용자가 지정한 AE-ID. 길이만 본다.
function check_id(aei) {
    if (typeof aei === 'string' && aei.length > ID_MAX) { return '400-70'; }
    return null;
}

// ── 저장 폭 (2026-12-10) ──────────────────────────────────────────────────
// ae 의 nl·csz·srv 와 csr 의 srv 는 갱신 SQL 이 쓰지 않았고 ae 의 nl 은 생성이 버렸다 —
// 응답만 약속하고 저장하지 않았다. 저장하기 시작하면 컬럼 폭(varchar(45))을 넘는 값이
// MySQL strict 모드에서 500 이 된다(SQLite 는 무엇이든 받는다 — 두 백엔드가 갈린다).
// 그래서 같은 원칙으로 받는 쪽에서 400 으로 끊는다. 목록은 JSON 문자열로 저장되므로 그
// 길이를 잰다. 값은 mobiusdb.sql 의 폭이다 — test/name-limits.test.js 가 대조한다.
//
// 표에 있는 것은 이번에 저장을 시작한 속성과 같은 표의 형제(csr nl)뿐이다. 컬럼 폭 문제
// 전체(cr · mms.sid 등)는 따로 다룬다.
var STORED = {
    ae:  { nl: 45, csz: 45, srv: 45 },
    csr: { nl: 45, srv: 45 }
};
// 문자열 그대로 저장하는 속성. 나머지는 JSON.stringify 해서 저장한다(sql_action 의 insert/update).
var STORED_AS_TEXT = { nl: true };

function stored_text(attr, v) {
    return (STORED_AS_TEXT[attr] && typeof v === 'string') ? v : JSON.stringify(v);
}

// 본문 루트 하나(예: body['ae'])를 본다. 넘으면 '400-74', 아니면 null. null 은 갱신의 "지워라"라 안 본다.
function check_stored(rootnm, body) {
    var own = Object.prototype.hasOwnProperty;
    if (!own.call(STORED, rootnm) || body === null || typeof body !== 'object') { return null; }
    var widths = STORED[rootnm];
    for (var attr in widths) {
        if (own.call(widths, attr) && own.call(body, attr) && body[attr] !== null && body[attr] !== undefined) {
            if (String(stored_text(attr, body[attr])).length > widths[attr]) { return '400-74'; }
        }
    }
    return null;
}

// 사유 문구용 — "ae.nl 45, ae.csz 45, …"
function stored_summary() {
    return Object.keys(STORED).map(function (t) {
        return Object.keys(STORED[t]).map(function (a) { return t + '.' + a + ' ' + STORED[t][a]; }).join(', ');
    }).join(', ');
}

module.exports = {
    RN_MAX: RN_MAX,
    PATH_MAX: PATH_MAX,
    ID_MAX: ID_MAX,
    STORED: STORED,
    check: check,
    check_id: check_id,
    check_stored: check_stored,
    stored_summary: stored_summary
};
