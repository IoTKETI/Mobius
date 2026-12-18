'use strict';
/**
 * rcn 9(modified attributes)의 응답에 남길 속성 — 값→값이다. request·DB 를 모른다.
 *
 * TS-0001 V3.22.0 8.1.2 Result Content: "요청 Content 에 없던 속성 중 추가·변경·삭제된 것과, 요청에서 정한 값과
 * 다른 값으로 정해진 속성"만 담는다. 생성·갱신에만 유효하다(표 8.1.2-1 — route_gate 가 그 둘에만 받는다).
 *
 *   생성  요청에 없던 속성은 모두 CSE 가 넣은 것이다(ri · ct · et …). 요청한 속성은 값이 다를 때만
 *         (et 를 부모 et 로 맞춘 것, acpi 를 ri 형으로 바꾼 것)
 *   갱신  요청에 없던 속성은 갱신 전과 값이 다를 때만(lt · st). 요청한 속성은 값이 다를 때만
 *         (et:null 이 기본값이 된 것)
 *
 * 값은 내부 표현끼리 비교한다. 입구가 숫자·불리언을 문자열로 바꾸어 저장하므로 원시값은 문자열로 견준다 —
 * 10 과 "10" 은 같은 값이다(응답 정규화가 둘을 같은 값으로 낸다). 목록·객체는 JSON 으로 견준다.
 * 삭제된 속성(최종 결과에 없는 것)은 내지 않는다 — 응답이 값으로 나타낼 수 없다.
 *
 * @param final      연산 뒤의 리소스(응답에서 "값 없음" 을 지운 뒤)
 * @param requested  요청 Content 의 리소스 부분 — 연산이 고치기 전에 뜬 사본
 * @param before     갱신 전의 리소스 사본. 생성이면 null
 * @returns {string[]}  남길 속성 이름
 */
function same(a, b) {
    var pa = a === null || typeof a !== 'object';
    var pb = b === null || typeof b !== 'object';
    if (pa && pb) {
        if (a === null || a === undefined || b === null || b === undefined) { return a === b; }
        return String(a) === String(b);
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

// 알림의 "갱신된 속성"(mobius/sub_enc.js 의 updated_attrs)도 같은 견줌을 쓴다
exports.same = same;

exports.keys = function (final, requested, before) {
    var has = Object.prototype.hasOwnProperty;
    requested = requested || {};
    return Object.keys(final || {}).filter(function (k) {
        if (has.call(requested, k)) {
            return !same(final[k], requested[k]);
        }
        if (!before) {
            return true;
        }
        // 갱신은 언제나 lt 를 고친다 — 초 단위라 같은 초의 갱신은 같은 값이 된다(ATS DMR_UPD_022)
        if (k === 'lt') {
            return true;
        }
        return !has.call(before, k) || !same(final[k], before[k]);
    });
};

// 연산이 본문을 고치기 전에 뜨는 사본 — JSON 으로 옮길 수 없는 값은 본문에 없다(입구가 JSON 을 파싱했다)
exports.snapshot = function (obj) {
    return obj ? JSON.parse(JSON.stringify(obj)) : obj;
};
