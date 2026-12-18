'use strict';
/*
 * oneM2M 주소 규칙 — ATS 의 f_getResourceAddress · f_useShortcutInResourceId 와 같은 규칙이다.
 *
 * 리소스 기록(rec)은 { rn, ri, parent } 다. parent 가 없으면 CSEBase 의 자식이고,
 * rec 자체가 null 이면 CSEBase 다. cfg 는 { cseName, cseRi, cseId, spId }.
 *
 *   method  'structured'(구조, 기본) | 'unstructured'(비구조) | 'hybrid'(부모는 비구조 + 자기 rn)
 *   scope   'cse'(CSE 상대, 기본) | 'sp'(SP 상대) | 'abs'(절대)
 *
 * 주소 → HTTP 경로는 TS-0009 의 규칙이다: CSE 상대 'x' → '/x', SP 상대 '/cse/x' → '/~/cse/x',
 * 절대 '//sp/cse/x' → '/_/sp/cse/x'.
 */

function rel(rec, cfg, method) {
    if (!rec) { return method === 'structured' ? cfg.cseName : cfg.cseRi; }
    if (method === 'unstructured') {
        if (!rec.ri) { throw new Error('비구조 주소를 만들 ri 가 없다: ' + rec.rn); }
        return rec.ri;
    }
    if (method === 'hybrid') { return rel(rec.parent || null, cfg, 'unstructured') + '/' + rec.rn; }
    return rel(rec.parent || null, cfg, 'structured') + '/' + rec.rn;
}

function address(rec, cfg, how) {
    how = how || {};
    var method = how.method || 'structured';
    var scope = how.scope || 'cse';
    var a = rel(rec, cfg, method);
    if (scope === 'sp') { return cfg.cseId + '/' + a; }
    if (scope === 'abs') { return cfg.spId + cfg.cseId + '/' + a; }
    return a;
}

// ATS f_useShortcutInResourceId — 구조 주소의 CSEBase 이름을 '-' 로 바꾼다.
function shortcut(to) {
    var lead = to.indexOf('//') === 0 ? 4 : (to[0] === '/' ? 2 : 0);
    var i = 0, seen = 0;
    for (; i < to.length && seen < lead; i++) { if (to[i] === '/') { seen++; } }
    var rest = to.slice(i);
    var slash = rest.indexOf('/');
    return to.slice(0, i) + '-' + (slash < 0 ? '' : rest.slice(slash));
}

function http_path(to) {
    if (to.indexOf('//') === 0) { return '/_' + to.slice(1); }
    if (to[0] === '/') { return '/~' + to; }
    return '/' + to;
}

module.exports = { address: address, shortcut: shortcut, http_path: http_path };
