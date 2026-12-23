'use strict';
// 소유 확인의 순수 부분 — 리소스가 어느 AE 의 것인지 행 목록에서 가린다. DB 를 모른다.
//
// 구조 경로의 접두(`/Mobius/a`, `/Mobius/a/b` …)는 `/` 마다 자른 것이라, 이름에 빗금이 든 형제 AE(`a/b`)가 있으면
// 접두 순서가 `pi` 사슬과 달라진다. 그래서 주인은 접두 순서가 아니라 **`pi` 를 따라** 찾는다.

// '/Mobius/a/b/c' → ['/Mobius', '/Mobius/a', '/Mobius/a/b', '/Mobius/a/b/c']
exports.ancestor_paths = function (ri) {
    var s = String(ri === undefined || ri === null ? '' : ri);
    var out = [];
    var i = s.indexOf('/', 1);
    while (i > 0) {
        out.push(s.slice(0, i));
        i = s.indexOf('/', i + 1);
    }
    if (s.length > 0) { out.push(s); }
    return out;
};

// rows: select_ancestor_rows 의 결과(컬럼 ri, pi, ty, sri). ri 행에서 시작해 pi 를 따라 올라가며 처음 만나는 ty 2 의 행.
// 행이 없거나 부모 행이 없거나 단계가 행 수를 넘으면(순환) null.
exports.owning_ae = function (rows, ri) {
    var by_ri = {};
    (rows || []).forEach(function (r) { by_ri[r.ri] = r; });
    var limit = (rows || []).length;
    var cur = Object.prototype.hasOwnProperty.call(by_ri, ri) ? by_ri[ri] : null;
    var steps = 0;
    while (cur) {
        if (Number(cur.ty) === 2) { return cur; }
        if (steps++ >= limit) { return null; }
        cur = Object.prototype.hasOwnProperty.call(by_ri, cur.pi) ? by_ri[cur.pi] : null;
    }
    return null;
};
