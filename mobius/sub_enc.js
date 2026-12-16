'use strict';
/**
 * 구독의 enc(eventNotificationCriteria)와 nct(notificationContentType) — 값→값이다. request·DB 를 모른다.
 *
 * Release 3 맞추기 4단계(2026-12-16). 규격은 TS-0004 V3.11.2 의 m2m:eventNotificationCriteria(6.3.5),
 * 구독 생성·갱신(7.4.8.2.1 · 7.4.8.2.3), 알림 판정(7.5.1.2.2), TS-0001 V3.22 9.6.8.
 *
 *   net   notificationEventType 목록. 1 갱신 · 2 삭제 · 3 자식 생성 · 4 자식 삭제 · 5~8 은 받지만 일어나지 않는다
 *         (5 자식 없는 컨테이너 조회 · 6 AE 트리거 · 7 Blocking_Update · 8 missingData — 이 CSE 가 하지 않는 일이다).
 *         없으면 1 이다(7.5.1.2.2 1.0). 갱신으로 7 을 넣으면 400-84(7.4.8.2.3 Recv-6.4)
 *   om·md operationMonitor · missingData — 받지 않는다(501-8, 사용자 결정 2026-12-16. md 는 timeSeries 용이다)
 *   crb cra ms us exb exa   m2m:timestamp
 *   sts szb  1 이상의 정수 · stb sza  0 이상의 정수
 *   atr   속성 이름 목록 · chty  자식 타입 목록 — 구독한 리소스의 자식이 될 수 없는 타입이면 400-85(Recv-6.5)
 *   fo    1 AND(기본) · 2 OR
 *   nct   1 all attributes(기본) · 2 modified attributes · 3 ResourceID · 4 Trigger Payload — 4 는 net 6 이
 *         있을 때만(TS-0001 9.6.8). 그 밖은 400-86
 *
 * null 인 조건은 없는 것과 같다. 모르는 키는 보지 않는다. 입구(app.js 의 parse_body_format)는 enc 의 숫자를
 * 문자열로 바꾸지 않으므로(맨 위 속성만 바꾼다) 숫자와 숫자 문자열을 모두 받는다.
 */

var et_rules = require('./et_rules');
var child_types = require('./child_types');

var TIMESTAMPS = ['crb', 'cra', 'ms', 'us', 'exb', 'exa'];
var MIN_ONE = ['sts', 'szb'];        // positiveInteger
var MIN_ZERO = ['stb', 'sza'];       // nonNegativeInteger
var UNSUPPORTED = ['om', 'md'];
var NET_MAX = 8;
var NCT_MAX = 4;

function is_object(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 정수(또는 그 문자열)면 숫자, 아니면 null
function int_of(v) {
    if (typeof v === 'number') { return Number.isSafeInteger(v) ? v : null; }
    if (typeof v === 'string' && /^\d+$/.test(v)) {
        var n = Number(v);
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}

function int_at_least(v, min) {
    var n = int_of(v);
    return n !== null && n >= min;
}

// 저장된 enc 는 JSON 문자열이다. 객체가 아니면 null
function parse(enc) {
    if (typeof enc === 'string') {
        try { enc = JSON.parse(enc); } catch (e) { return null; }
    }
    return is_object(enc) ? enc : null;
}

function has(enc, k) {
    return Object.prototype.hasOwnProperty.call(enc, k) && enc[k] != null;
}

// 목록 모양: 배열이 아니면 '400-83', null 원소는 '400-71', 원소가 틀리면 '400-83'
function check_list(v, each) {
    if (!Array.isArray(v)) { return '400-83'; }
    for (var i = 0; i < v.length; i++) {
        if (v[i] == null) { return '400-71'; }
        if (!each(v[i])) { return '400-83'; }
    }
    return null;
}

/**
 * 입구의 모양 검사. 통과하면 null, 아니면 사유 키. opts.update 면 갱신이다.
 */
exports.check_enc = function (enc, opts) {
    if (!is_object(enc)) { return '400-82'; }

    for (var u = 0; u < UNSUPPORTED.length; u++) {
        if (has(enc, UNSUPPORTED[u])) { return '501-8'; }
    }

    if (has(enc, 'net')) {
        if (!Array.isArray(enc.net)) { return '400-10'; }
        for (var i = 0; i < enc.net.length; i++) {
            if (enc.net[i] == null) { return '400-71'; }
            var n = int_of(enc.net[i]);
            if (n === null || n < 1 || n > NET_MAX) { return '400-83'; }
            if (n === 7 && opts && opts.update) { return '400-84'; }
        }
    }

    for (var t = 0; t < TIMESTAMPS.length; t++) {
        if (has(enc, TIMESTAMPS[t]) && !et_rules.valid(enc[TIMESTAMPS[t]])) { return '400-83'; }
    }
    for (var a = 0; a < MIN_ONE.length; a++) {
        if (has(enc, MIN_ONE[a]) && !int_at_least(enc[MIN_ONE[a]], 1)) { return '400-83'; }
    }
    for (var b = 0; b < MIN_ZERO.length; b++) {
        if (has(enc, MIN_ZERO[b]) && !int_at_least(enc[MIN_ZERO[b]], 0)) { return '400-83'; }
    }

    var code;
    if (has(enc, 'atr')) {
        code = check_list(enc.atr, function (x) { return typeof x === 'string' && x !== ''; });
        if (code) { return code; }
    }
    if (has(enc, 'chty')) {
        code = check_list(enc.chty, function (x) { return int_at_least(x, 1); });
        if (code) { return code; }
    }
    if (has(enc, 'fo')) {
        var fo = int_of(enc.fo);
        if (fo !== 1 && fo !== 2) { return '400-83'; }
    }
    return null;
};

/**
 * chty 의 타입이 모두 구독한 리소스(parent_ty)의 자식이 될 수 있는가. 없거나 빈 목록이면 보지 않는다.
 * 모양은 check_enc 가 먼저 봤다 — 여기서는 표만 본다.
 */
exports.check_chty = function (enc, parent_ty) {
    var e = parse(enc);
    if (!e || !Array.isArray(e.chty)) { return null; }
    for (var i = 0; i < e.chty.length; i++) {
        if (!child_types.allowed(e.chty[i], parent_ty)) { return '400-85'; }
    }
    return null;
};

/**
 * net 목록(숫자). net 이 없으면 [1], 배열이 아니면 null(읽을 수 없다).
 */
exports.net_of = function (enc) {
    if (enc == null) { return [1]; }
    var e = parse(enc);
    if (!e) { return null; }
    if (e.net == null) { return [1]; }
    if (!Array.isArray(e.net)) { return null; }
    return e.net.map(function (x) { return int_of(x); });
};

/**
 * nct 가 1~4 이고, 4 면 net 에 6 이 있는가. 없거나 빈 값이면 기본값(1)이 채우므로 보지 않는다.
 */
exports.check_nct = function (nct, enc) {
    if (nct == null || nct === '') { return null; }
    var n = int_of(nct);
    if (n === null || n < 1 || n > NCT_MAX) { return '400-86'; }
    if (n === 4) {
        var net = exports.net_of(enc) || [];
        if (net.indexOf(6) === -1) { return '400-86'; }
    }
    return null;
};

exports.int_of = int_of;
exports.parse = parse;
