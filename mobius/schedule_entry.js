'use strict';
/**
 * m2m:scheduleEntry — TS-0004 V3.11.2 7.4.9.1 표 7.4.9.1-4. ACP 의 accessControlWindow(actw)가 쓴다.
 *
 *   초(0-59) 분(0-59) 시(0-23) 일(1-31) 월(1-12) 요일(0-6, 0 이 일요일) 연도(2000-9999) — 7자리, UTC 로 견준다.
 *   한 자리는 '*', 원소, 또는 쉼표로 이은 원소 목록이다. 원소는 숫자 · 범위(a-b) · 범위 뒤 간격(a-b/n).
 *   '*' 뒤 간격('*' + '/n')도 된다 — 그 자리의 최솟값부터 n 씩.
 *
 * 6자리(연도 없음)도 읽는다 — 3.x 는 6자리만 받았으므로 이미 저장된 ACP 가 그 모양이다. 연도는 제한 없음으로 본다.
 * 검사(acp.validate_privileges)와 평가(security.actw_matches)가 같은 parse 를 쓴다 — 둘이 갈라지면 받아 둔 창이
 * 평가에서 언제나 거부가 된다.
 */
var MIN = [0, 0, 0, 1, 1, 0, 2000];
var MAX = [59, 59, 23, 31, 12, 6, 9999];

// 한 자리 → [lo, hi, step] 목록. 틀리면 null
function parse_field(text, d) {
    var out = [];
    var items = text.split(',');
    for (var i = 0; i < items.length; i++) {
        var m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(items[i]);
        if (!m) { return null; }
        var lo, hi;
        if (m[1] === '*') { lo = MIN[d]; hi = MAX[d]; }
        else {
            lo = Number(m[2]);
            hi = m[3] !== undefined ? Number(m[3]) : (m[4] !== undefined ? MAX[d] : lo);
        }
        var step = m[4] !== undefined ? Number(m[4]) : 1;
        if (lo < MIN[d] || hi > MAX[d] || lo > hi || step < 1) { return null; }
        out.push([lo, hi, step]);
    }
    return out;
}

/**
 * @returns 7 자리의 [lo, hi, step] 목록, 형식이 틀리면 null
 */
exports.parse = function (entry) {
    // 문자열만 창이다 — {"toString":1} 은 String() 이 던져 워커가 죽었다(ACP 쓰기의 actw, 2026-12-31)
    if (typeof entry !== 'string') { return null; }
    var parts = entry.trim().split(/\s+/);
    if (parts.length === 6) { parts.push('*'); }
    if (parts.length !== 7) { return null; }
    var fields = [];
    for (var d = 0; d < 7; d++) {
        var f = parse_field(parts[d], d);
        if (!f) { return null; }
        fields.push(f);
    }
    return fields;
};

/**
 * @param now  [초, 분, 시, 일, 월, 요일, 연도] — UTC
 */
exports.matches = function (entry, now) {
    var fields = exports.parse(entry);
    if (!fields) { return false; }
    for (var d = 0; d < 7; d++) {
        var v = Number(now[d]);
        var hit = fields[d].some(function (r) { return v >= r[0] && v <= r[1] && (v - r[0]) % r[2] === 0; });
        if (!hit) { return false; }
    }
    return true;
};
