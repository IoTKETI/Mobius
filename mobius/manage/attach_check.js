'use strict';
// Check before attaching an ACP, shared by the admin route (POST /api/acp/attach) and the user route (PUT /api/me/acpi).
// The verdict is acp_simulate.attach_check's; this file lets both routes call it the same way.
//
// attach_check(conn, ctx, target_ri, acpi_list, cb(err, { blocked: [...], unchecked, checked, ... }), owner_aei)
//   owner_aei: when the target is not an AE (a container), the aei of the AE that owns it. Not given for an AE.
// On failure cb(err, detail), the same convention as acp_simulate.
exports.attach_check = function (conn, ctx, target_ri, acpi_list, callback, owner_aei) {
    var params = { ri: target_ri, acpi: acpi_list };
    if (owner_aei) { params.aei = owner_aei; }
    ctx.acp_simulate.attach_check(conn, params, callback);
};
