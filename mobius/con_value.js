'use strict';
/**
 * cin con 의 타입 — 저장할 때 적고, 읽을 때 되돌린다.
 *
 * oneM2M 의 con 은 아무 타입이나 담는다. 그런데 cin.con 컬럼은 문자열이라, 타입을 따로 적지
 * 않으면 0 과 "0", true 와 "true" 를 다시 가를 수 없다. 그래서 cin.con_type 에 한 글자를 적는다
 * (migrations/020).
 *
 *   s  문자열     그대로
 *   n  숫자       JSON 숫자
 *   b  불리언     "true" / "false"
 *   j  객체·배열  JSON
 *   (없음)        020 전에 만든 행 — 지금까지처럼 읽는다(JSON 모양이면 객체, 아니면 문자열)
 *
 * 옛 행은 바꾸지 않는다. 문자열로 보낸 "0" 과 숫자로 보낸 0 이 옛 행에서는 똑같이 "0" 으로
 * 남아 있어서, 어느 쪽이었는지 지금 정할 근거가 없다.
 *
 * JSON 모양 문자열('{"a":1}')은 객체로 받는다 — 지금까지 그렇게 동작했고, 문자열로 보내고
 * 객체로 받는 클라이언트가 있을 수 있다(사용자 결정 2026-12-10). 단 "null" 은 문자열로 둔다.
 * 풀면 null 이 되어 필수 속성 con 이 응답에서 통째로 사라졌다(2026-12-09 실측).
 *
 * 020 을 적용하기 전에는 global.cin_has_con_type 이 false 다(db_bootstrap 의 데이터 스위치).
 * 그동안은 입구가 지금처럼 숫자·불리언을 문자열로 바꾸고 insert_cin 은 con_type 을 쓰지 않는다
 * — 컬럼이 없는 DB 에 코드가 먼저 올라가도 cin 쓰기가 깨지지 않는다.
 */

// JSON 모양 문자열이면 객체·배열로, 아니면 그대로. "null" · "1" · "\"a\"" 처럼 풀어서 객체가
// 아닌 것은 문자열로 둔다.
function normalize(v) {
    if (typeof v !== 'string') {
        return v;
    }
    var parsed;
    try {
        parsed = JSON.parse(v);
    }
    catch (e) {
        return v;
    }
    return (parsed !== null && typeof parsed === 'object') ? parsed : v;
}

// 저장할 문자열과 타입 표시.
function encode(v) {
    if (typeof v === 'string') {
        return { text: v, type: 's' };
    }
    if (typeof v === 'number') {
        return { text: JSON.stringify(v), type: 'n' };
    }
    if (typeof v === 'boolean') {
        return { text: String(v), type: 'b' };
    }
    return { text: JSON.stringify(v), type: 'j' };
}

// 저장된 문자열을 타입 표시대로 되돌린다. 이미 풀린 값(문자열이 아닌 것)은 그대로 —
// 같은 행에 두 번 불려도 값이 바뀌지 않는다.
function decode(text, type) {
    if (typeof text !== 'string') {
        return text;
    }
    if (type === 's') {
        return text;
    }
    if (type === 'n') {
        var n = Number(text);
        return (text !== '' && isFinite(n)) ? n : text;
    }
    if (type === 'b') {
        return (text === 'true') ? true : ((text === 'false') ? false : text);
    }
    if (type === 'j') {
        try {
            return JSON.parse(text);
        }
        catch (e) {
            return text;
        }
    }
    return normalize(text);
}

exports.normalize = normalize;
exports.encode = encode;
exports.decode = decode;
