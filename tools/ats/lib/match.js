'use strict';
/*
 * 응답 본문 대조 — ATS 의 수신 템플릿(mw_*)을 흉내 낸다.
 *
 *   ANY        값이 있다(ATS 의 '?'). null · undefined 는 없는 것으로 본다
 *   ABSENT     키가 없다(ATS 의 'omit')
 *   함수       술어. 이름이 문제 문장에 쓰인다
 *   RegExp     문자열이 맞는다
 *   배열       길이와 원소가 모두 맞는다
 *   객체       적힌 키만 본다(나머지 키는 상관없다)
 *   그 밖      === 로 같다
 *
 * check() 는 어긋난 곳의 목록을 돌려준다(비었으면 맞다). 경로는 'm2m:cnt.cni' 모양이다.
 */

var ANY = Object.freeze({ toString: function () { return 'ANY'; } });
var ABSENT = Object.freeze({ toString: function () { return 'ABSENT'; } });

function show(v) {
    if (v === undefined) { return 'undefined'; }
    var s = JSON.stringify(v);
    return s.length > 80 ? s.slice(0, 77) + '...' : s;
}

function check(actual, pattern, path) {
    path = path || '(본문)';
    if (pattern === ANY) {
        return actual === undefined || actual === null ? [path + ': 값이 없다'] : [];
    }
    if (pattern === ABSENT) {
        return actual === undefined ? [] : [path + ': 없어야 하는데 ' + show(actual)];
    }
    if (typeof pattern === 'function') {
        return pattern(actual) ? [] : [path + ': ' + (pattern.label || pattern.name || '조건') + ' 이 아니다 — ' + show(actual)];
    }
    if (pattern instanceof RegExp) {
        return typeof actual === 'string' && pattern.test(actual) ? [] : [path + ': ' + pattern + ' 와 맞지 않는다 — ' + show(actual)];
    }
    if (Array.isArray(pattern)) {
        if (!Array.isArray(actual)) { return [path + ': 목록이 아니다 — ' + show(actual)]; }
        if (actual.length !== pattern.length) { return [path + ': 길이 ' + actual.length + ' (기대 ' + pattern.length + ')']; }
        var out = [];
        pattern.forEach(function (p, i) { out = out.concat(check(actual[i], p, path + '[' + i + ']')); });
        return out;
    }
    if (pattern !== null && typeof pattern === 'object') {
        if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) { return [path + ': 객체가 아니다 — ' + show(actual)]; }
        var probs = [];
        Object.keys(pattern).forEach(function (k) { probs = probs.concat(check(actual[k], pattern[k], path + '.' + k)); });
        return probs;
    }
    return actual === pattern ? [] : [path + ': ' + show(actual) + ' (기대 ' + show(pattern) + ')'];
}

function label(fn, text) { fn.label = text; return fn; }

// 자주 쓰는 술어
var is = {
    oneOf: function () { var vals = [].slice.call(arguments); return label(function (v) { return vals.indexOf(v) >= 0; }, '다음 중 하나(' + vals.join(', ') + ')'); },
    includes: function () { var vals = [].slice.call(arguments); return label(function (v) { return Array.isArray(v) && vals.every(function (x) { return v.indexOf(x) >= 0; }); }, '다음을 담은 목록(' + vals.join(', ') + ')'); },
    number: label(function (v) { return typeof v === 'number'; }, '숫자'),
    string: label(function (v) { return typeof v === 'string'; }, '문자열'),
    list: label(function (v) { return Array.isArray(v); }, '목록'),
    // 구조 주소 — ATS f_isHierarchical(= f_isNonHierarchical 의 반대): 빗금 수로 가른다.
    // CSE 상대는 0개면 비구조, SP 상대('/' 로 시작)는 1·2개, 절대('//' 로 시작)는 3·4개면 비구조다
    structured: label(function (v) { return typeof v === 'string' && !non_hierarchical(v); }, '구조 주소')
};

function non_hierarchical(a) {
    var n = (a.match(/\//g) || []).length;
    if (a.indexOf('//') === 0) { return n === 3 || n === 4; }
    if (a[0] === '/') { return n === 1 || n === 2; }
    return n === 0;
}

module.exports = { ANY: ANY, ABSENT: ABSENT, check: check, is: is, label: label, non_hierarchical: non_hierarchical };
