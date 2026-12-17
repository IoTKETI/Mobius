'use strict';
/**
 * expirationTime(et)의 규칙 — 값→값이다. request·DB 를 모른다.
 *
 *   형식   m2m:timestamp — YYYYMMDDThhmmss, 초에 쉼표 뒤 소수 1~6자리를 붙일 수 있다. 시간대 표기는 없다(UTC)
 *          (TS-0004 V3.11.2 6.3.3). 형식이 틀리면 400-80
 *   생성   지난 시각이면 400-27. 그 밖은 받은 값, 안 주면 기본값(20991231T235959)
 *   갱신   지난 시각이면 400-27. 그 밖은 받은 값 — 앞당기든 늦추든 같다
 *
 * **부모와 자식의 et 를 엮지 않는다**(사용자 결정 2026-12-17). 규격의 "부모 et 보다 늦으면 부모 et 로
 * 맞춘다"(7.3.3.3)와 "앞당길 때 더 늦게 만료되는 자식이 있으면 거절한다"(7.3.3.4)를 하지 않는다 — ATS 가
 * 시험하지 않고, cin 은 갱신할 수 없어(405-7) 그 거절이 컨테이너 et 를 사실상 앞당길 수 없게 만들며,
 * 자식을 찾는 질의는 et 인덱스가 없어 자식 수만큼 읽는다. 만료된 리소스를 살릴지 지울지는 관리 콘솔에서
 * 정한다 — 컨테이너 et 를 늘려도 그 아래 cin 은 자기 et 대로 두고, cin 의 et 가 지나면 만료 화면에 나온다.
 * 되살리지 않는다(test/core-invariants 가 select_child_et_later · 400-81 을 막는다).
 *
 * 시각은 초까지 비교한다. 소수 초는 보지 않는다 — "정밀도대로 처리하지 않아도 되고 올려도 된다"(6.3.3).
 * 이 CSE 는 만료된 리소스를 지우지 않는다(app.js 의 만료 스윕을 뺐다).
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

// 형식과 지난 시각 — 어긋나면 사유 코드, 맞으면 null
function check(et, now) {
    var s = seconds(et);
    if (s === null) { return '400-80'; }
    if (s < now) { return '400-27'; }
    return null;
}

/**
 * @param et   본문의 et (없으면 undefined·null·'')
 * @param now  지금(시험용). 없으면 지금 UTC
 * @returns {{code: string}|{et: string}}
 */
exports.for_create = function (et, now) {
    if (!given(et)) {
        return { et: defaults.DEFAULT_ET };
    }
    var code = check(et, now || exports.now());
    return code ? { code: code } : { et: et };
};

/**
 * @param et   본문의 et (갱신에서 보낸 값 — null 은 호출부가 기본값으로 바꾼 뒤다)
 * @param now  지금(시험용). 없으면 지금 UTC
 * @returns {{code: string}|{et: string}}
 */
exports.for_update = function (et, now) {
    var code = check(et, now || exports.now());
    return code ? { code: code } : { et: et };
};
