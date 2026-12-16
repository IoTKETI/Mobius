'use strict';
/**
 * expirationTime(et)의 규칙 — 값→값이다. request·DB 를 모른다.
 *
 *   형식   m2m:timestamp — YYYYMMDDThhmmss, 초에 쉼표 뒤 소수 1~6자리를 붙일 수 있다. 시간대 표기는 없다(UTC)
 *          (TS-0004 V3.11.2 6.3.3). 형식이 틀리면 400-80
 *   생성   지난 시각이면 400-27. 부모 et 보다 늦으면 — 안 줘서 기본값(20991231T235959)이 들어가는 경우도 —
 *          부모 et 로 맞춘다(7.3.3.3 의 1·2번). 바뀐 값은 응답(rcn 1·3)으로 돌아간다
 *   갱신   지난 시각이면 400-27. 지금 et 보다 앞당기면 호출부가 "그보다 늦게 만료되는 자식"을 찾아
 *          있으면 400-81 이다(7.3.3.4) — 그 질의는 sql_action.select_child_et_later
 *
 * 시각은 초까지 비교한다. 소수 초는 보지 않는다 — "정밀도대로 처리하지 않아도 되고 올려도 된다"(6.3.3).
 * 부모 et 가 이 형식이 아니면(옛 행) 맞추지 않는다 — 비교할 수 없는 값으로 자식을 바꾸지 않는다.
 *
 * Release 3 맞추기 3단계(2026-12-16). 이 CSE 는 만료된 리소스를 지우지 않는다(app.js 의 만료 스윕을 뺐다) —
 * 그래서 부모 et 가 이미 지났어도 맞춘다. 그런 부모 아래 새 자식은 지난 et 를 받는다.
 */

var moment = require('moment');
var defaults = require('./defaults');

var TS = /^(\d{8}T\d{6})(,\d{1,6})?$/;

// 초까지의 부분. 형식이 아니면 null
function seconds(et) {
    if (typeof et !== 'string') { return null; }
    var m = TS.exec(et);
    if (!m) { return null; }
    return moment.utc(m[1], 'YYYYMMDDTHHmmss', true).isValid() ? m[1] : null;
}

exports.valid = function (et) {
    return seconds(et) !== null;
};

// 초까지의 부분('YYYYMMDDThhmmss') — 같은 형식끼리 문자열로 견주면 시각 순서다. 형식이 아니면 null.
// 구독 enc 의 시각 조건(mobius/sub_enc.js)도 이것으로 견준다.
exports.seconds = seconds;

exports.now = function () {
    return moment().utc().format('YYYYMMDDTHHmmss');
};

function given(et) {
    return et !== undefined && et !== null && et !== '';
}

/**
 * @param et         본문의 et (없으면 undefined·null·'')
 * @param parent_et  부모 행의 et
 * @param now        지금(시험용). 없으면 지금 UTC
 * @returns {{code: string}|{et: string}}
 */
exports.for_create = function (et, parent_et, now) {
    now = now || exports.now();
    if (given(et)) {
        var s = seconds(et);
        if (s === null) { return { code: '400-80' }; }
        if (s < now) { return { code: '400-27' }; }
    }
    var v = given(et) ? et : defaults.DEFAULT_ET;
    var p = seconds(parent_et);
    if (p !== null && seconds(v) > p) {
        v = parent_et;
    }
    return { et: v };
};

/**
 * @param et          본문의 et (갱신에서 보낸 값 — null 은 호출부가 기본값으로 바꾼 뒤다)
 * @param current_et  지금 저장된 et
 * @returns {{code: string}|{shorten: boolean}}  shorten 이면 호출부가 자식을 본다
 */
exports.for_update = function (et, current_et, now) {
    now = now || exports.now();
    var s = seconds(et);
    if (s === null) { return { code: '400-80' }; }
    if (s < now) { return { code: '400-27' }; }
    var c = seconds(current_et);
    return { shorten: c !== null && s < c };
};
