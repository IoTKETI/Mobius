'use strict';
// ACP 를 붙이기 전의 점검 — 관리자 경로(POST /api/acp/attach)와 사용자 경로(PUT /api/me/acpi)가 같이 쓴다.
// 판정은 acp_simulate.attach_check 의 것이다. 여기는 두 라우트가 같은 길로 부르게 하는 자리다.
//
// attach_check(conn, ctx, target_ri, acpi_list, cb(err, { blocked: [...], unchecked, checked, ... }), owner_aei)
//   owner_aei — 대상이 AE 가 아닐 때(컨테이너) 그 소유 AE 의 aei. AE 면 주지 않는다.
// 실패하면 cb(err, 세부) — acp_simulate 와 같은 규약이다.
exports.attach_check = function (conn, ctx, target_ri, acpi_list, callback, owner_aei) {
    var params = { ri: target_ri, acpi: acpi_list };
    if (owner_aei) { params.aei = owner_aei; }
    ctx.acp_simulate.attach_check(conn, params, callback);
};
