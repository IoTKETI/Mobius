'use strict';
/**
 * 어느 타입 아래에 어느 타입을 만들 수 있는가 — 부모·자식 타입 표의 단일 진실원. 값→값이다.
 *
 * app.js 의 lookup_create 가 if-else 사슬로 들고 있었다. 구독 enc 의 chty(childResourceType)도 "구독한
 * 리소스의 자식이 될 수 있는 타입인가" 를 물어야 해서(TS-0004 7.4.8.2.1 · 7.4.8.2.3 Recv-6.5) 표로 옮겼다
 * (Release 3 맞추기 4단계, 2026-12-16). 옛 사슬과 ty × 부모 ty 를 전수 대조한다 — test/child-types.test.js.
 *
 * 표는 이 CSE 가 만들 수 있는 것이다. 규격이 허용해도 이 CSE 에 없는 타입(timeSeries·request …)은 없다.
 */

// 자식 ty → 부모 ty 목록
var PARENTS = {
    1:  [5, 16, 2],                          // accessControlPolicy
    9:  [5, 16, 2],                          // group
    16: [5],                                 // remoteCSE
    10: [5],                                 // locationPolicy
    2:  [5],                                 // AE
    3:  [5, 2, 3],                           // container
    23: [5, 16, 2, 3, 24, 9, 1, 46, 28],     // subscription
    4:  [3],                                 // contentInstance
    24: [2, 3, 4],                           // semanticDescriptor
    46: [2, 16],                             // multimediaSession (Release 3 의 46)
    14: [5],                                 // node
    13: [14],                                // mgmtObj
    28: [5, 2, 3, 28]                        // flexContainer
};
// flexContainer 의 특화(moduleclass) — flexContainer 아래에만
[91, 92, 93, 94, 95, 96, 97, 98].forEach(function (t) { PARENTS[t] = [28]; });

// 옛 사슬은 == 로 비교했다 — 숫자와 숫자 문자열("3")을 같게 본다. 그 밖(빈 문자열·null·객체)은 아니다.
function as_ty(v) {
    if (typeof v === 'number') { return Number.isInteger(v) ? v : null; }
    if (typeof v === 'string' && /^\d+$/.test(v)) { return Number(v); }
    return null;
}

exports.allowed = function (child_ty, parent_ty) {
    var c = as_ty(child_ty);
    var p = as_ty(parent_ty);
    if (c === null || p === null || !Object.prototype.hasOwnProperty.call(PARENTS, c)) { return false; }
    return PARENTS[c].indexOf(p) !== -1;
};
