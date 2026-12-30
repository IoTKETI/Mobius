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
 *         6 · 7 은 다른 net 과 묶지 않는다(400-88). 7 은 원문이 그렇게 적고, 6 은 아래 nct 의 표에서 다른 net 과 함께
 *         받는 nct 가 없다(ATS Release 3 의 SUB_CRE_009 · 010)
 *   om·md operationMonitor · missingData — 받지 않는다(501-8, 사용자 결정 2026-12-16. md 는 timeSeries 용이다)
 *   crb cra ms us exb exa   m2m:timestamp
 *   sts szb  1 이상의 정수 · stb sza  0 이상의 정수
 *   atr   속성 이름 목록 · chty  자식 타입 목록 — 구독한 리소스의 자식이 될 수 없는 타입이면 400-85(Recv-6.5)
 *   fo    1 AND(기본) · 2 OR
 *   nct   1 all attributes · 2 modified attributes · 3 ResourceID · 4 Trigger Payload. net 마다 받는 값이 정해져
 *         있다(TS-0001 V3.22 표 9.6.8-4) — net 6 은 4 만, net 7 은 2 만, 그 밖의 net 은 4 를 뺀 값. 어긋나면 400-86.
 *         표는 2 를 net 1 · 7 에만 두지만 2~5 와 묶은 것도 받는다(공개 nCube 가 nct 2 · net 3 으로 구독한다,
 *         사용자 결정 2026-12-16). 안 주면 표의 기본값 — net 6 은 4, net 7 은 2, 그 밖은 1(default_nct)
 *
 * null 인 조건은 없는 것과 같다. 모르는 키는 보지 않는다. 입구(app.js 의 parse_body_format)는 enc 의 숫자를
 * 문자열로 바꾸지 않으므로(맨 위 속성만 바꾼다) 숫자와 숫자 문자열을 모두 받는다.
 */

var attr_defaults = require('./attr_defaults');
var et_rules = require('./et_rules');
var child_types = require('./child_types');
var modified_attrs = require('./modified_attrs');

var TIMESTAMPS = ['crb', 'cra', 'ms', 'us', 'exb', 'exa'];
var MIN_ONE = ['sts', 'szb'];        // positiveInteger
var MIN_ZERO = ['stb', 'sza'];       // nonNegativeInteger
var UNSUPPORTED = ['om', 'md'];
var NET_MAX = 8;
var NCT_MAX = 4;
// 받는 nct 가 하나뿐인 net 과 그 값(표 9.6.8-4) — 다른 net 과 묶지 않는다
var ONLY_NCT = { 6: 4, 7: 2 };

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

// 6 이나 7 이 다른 net 과 함께 있는가
function mixes_alone(net) {
    return net.some(function (n) { return ONLY_NCT[n] && net.some(function (m) { return m !== n; }); });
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
        if (mixes_alone(enc.net.map(int_of))) { return '400-88'; }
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
 * nct 가 1~4 이고 net 마다 받는 값인가 — 6 은 4 만, 7 은 2 만, 그 밖은 4 를 뺀 값. 없거나 빈 값이면 기본값
 * (default_nct)이 채우므로 보지 않는다. 읽을 수 없는 enc 는 4 만 막는다.
 */
exports.check_nct = function (nct, enc) {
    if (nct == null || nct === '') { return null; }
    var n = int_of(nct);
    if (n === null || n < 1 || n > NCT_MAX) { return '400-86'; }
    var net = exports.net_of(enc) || [];
    if (n === 4 && !net.length) { return '400-86'; }
    var fits = net.every(function (e) { return ONLY_NCT[e] ? n === ONLY_NCT[e] : n !== 4; });
    return fits ? null : '400-86';
};

/**
 * nct 를 안 준 구독의 값 — net 6 은 '4', net 7 은 '2', 그 밖은 attr_defaults 의 값('1'). 6 · 7 에 1 을 채우면
 * CSE 가 만든 조합을 다음 갱신의 check_nct 가 거절한다.
 */
exports.default_nct = function (enc) {
    var only = ONLY_NCT[(exports.net_of(enc) || [])[0]];
    return only ? String(only) : attr_defaults.of('sub', 'nct');
};

// ── 알림 판정 (TS-0004 7.5.1.2.2 Step 1.0) ──────────────────────────────────
//
// 조건과 그 조건이 보는 리소스 속성. 시각은 초까지, 크기는 cin 의 cs 다(TS-0001 표 9.6.8-3).
var CONDITIONS = {
    crb: { attr: 'ct', ts: true, hit: function (r, v) { return r < v; } },
    cra: { attr: 'ct', ts: true, hit: function (r, v) { return r > v; } },
    ms:  { attr: 'lt', ts: true, hit: function (r, v) { return r > v; } },
    us:  { attr: 'lt', ts: true, hit: function (r, v) { return r < v; } },
    exb: { attr: 'et', ts: true, hit: function (r, v) { return r < v; } },
    exa: { attr: 'et', ts: true, hit: function (r, v) { return r > v; } },
    sts: { attr: 'st', hit: function (r, v) { return r < v; } },
    stb: { attr: 'st', hit: function (r, v) { return r > v; } },
    sza: { attr: 'cs', hit: function (r, v) { return r >= v; } },
    szb: { attr: 'cs', hit: function (r, v) { return r < v; } }
};

function value_of(spec, v) {
    return spec.ts ? et_rules.seconds(v) : int_of(v);
}

function int_list(v) {
    if (!Array.isArray(v)) { return null; }
    return v.map(int_of).filter(function (x) { return x !== null; });
}

/**
 * 사건이 구독의 enc 에 맞는가.
 *
 * @param enc  저장된 enc(JSON 문자열이나 객체). 없으면 net 1 만 있는 것과 같다
 * @param ev   { net: 사건 종류(1~4), res: 조건을 볼 리소스(net 1·2 는 구독한 리소스, 3·4 는 그 자식),
 *               updated: net 1 에서 갱신된 속성 이름 목록 — 모르면 null }
 *
 * 입구 검사(4단계) 전에 저장된 행의 읽을 수 없는 조건은 없는 것으로 본다 — 지금까지 그 행은 조건 없이 알림을
 * 받았다. 조건을 볼 리소스 값이 없거나 형식이 아니면 그 조건은 거짓이다(크기 조건은 cin 에만 맞는다).
 */
exports.matches = function (enc, ev) {
    var e = (enc == null) ? {} : parse(enc);
    if (!e) { return false; }
    var nets = exports.net_of(e);
    if (!nets || nets.indexOf(ev.net) === -1) { return false; }

    var res = ev.res || {};

    // chty — 자식 생성·삭제(3·4)에서 그 자식의 타입
    if (ev.net === 3 || ev.net === 4) {
        var chty = int_list(e.chty);
        if (chty && chty.length && chty.indexOf(int_of(res.ty)) === -1) { return false; }
    }

    // atr — 갱신(1)에서 갱신된 속성. 무엇이 갱신됐는지 모르면 막지 않는다
    if (ev.net === 1 && Array.isArray(e.atr) && e.atr.length && Array.isArray(ev.updated)) {
        var hit = e.atr.some(function (a) { return ev.updated.indexOf(a) !== -1; });
        if (!hit) { return false; }
    }

    // crb~szb — 서로 다른 조건은 fo 로 묶는다(1 AND 기본 · 2 OR). net · chty · atr 는 묶지 않는다
    var results = [];
    Object.keys(CONDITIONS).forEach(function (k) {
        if (e[k] == null) { return; }
        var spec = CONDITIONS[k];
        var want = value_of(spec, e[k]);
        if (want === null) { return; }
        var got = value_of(spec, res[spec.attr]);
        results.push(got !== null && spec.hit(got, want));
    });
    if (!results.length) { return true; }
    return int_of(e.fo) === 2 ? results.indexOf(true) !== -1 : results.indexOf(false) === -1;
};

/**
 * nct 로 무엇을 담을지 — 'all'(리소스 전체) · 'modified'(갱신된 속성만) · 'uri'(리소스 URI) · null(보내지 않는다).
 *
 * nct 2(modified attributes)는 규격상 갱신(1)의 것이다(TS-0001 표 9.6.8-4). 그 밖의 사건에는 전체를 담는다 —
 * 공개 nCube 가 nct 2 · net 3 으로 구독하고 nev.rep['m2m:cin'] 을 읽는다(사용자 결정 2026-12-16).
 * nct 4(Trigger Payload)는 net 6 의 것이고 이 CSE 는 net 6 을 일으키지 않는다.
 */
exports.content_of = function (nct, net) {
    var n = (nct == null || nct === '') ? 1 : int_of(nct);
    if (n === 1) { return 'all'; }
    if (n === 2) { return net === 1 ? 'modified' : 'all'; }
    if (n === 3) { return 'uri'; }
    return null;
};

/**
 * 갱신된 속성 — 갱신 요청에 있던 속성(값이 같아도)과, 갱신 전과 값이 달라졌거나 새로 생긴 속성(lt · st …).
 * 갱신 뒤에 없는 속성(지운 것)은 내지 않는다 — 알림이 값으로 나타낼 수 없다. 값은 modified_attrs 와 같이 견준다.
 */
exports.updated_attrs = function (final, requested, before) {
    var has = Object.prototype.hasOwnProperty;
    var req = requested || {};
    var old = before || {};
    return Object.keys(final || {}).filter(function (k) {
        // 갱신은 언제나 lt 를 고친다 — 초 단위라 같은 초면 값이 같다(ATS SUB_UPD_002, modified_attrs.keys 와 같은 규칙)
        return k === 'lt' || has.call(req, k) || !has.call(old, k) || !modified_attrs.same(final[k], old[k]);
    });
};

exports.int_of = int_of;
exports.parse = parse;
