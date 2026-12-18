'use strict';
/*
 * 요청 프리미티브 ↔ HTTP (TS-0009). 순수 함수 — 소켓은 client.js 가 연다.
 *
 * 프리미티브 모양(필요한 것만 쓴다):
 *   op      'create' | 'retrieve' | 'update' | 'delete' | 'notify'
 *   to      oneM2M 주소(address.js 의 결과). HTTP 경로는 http_path 가 만든다
 *   fr      X-M2M-Origin. null 이면 헤더를 빼고(Origin 없는 요청), undefined 는 쓰지 않는다
 *   rqi     X-M2M-RI
 *   rvi     X-M2M-RVI. null 이면 뺀다
 *   ty      생성의 리소스 타입(Content-Type 의 ty=)
 *   pc      본문 객체. raw 를 주면 그 문자열을 그대로 보낸다
 *   rcn rt  쿼리 rcn · rt
 *   rtu     X-M2M-RTU — 문자열 목록, '&' 로 잇는다
 *   query   그 밖의 쿼리 { fu: 1, ty: [3, 4], lbl: 'a' } — 목록은 '+' 로 잇는다(TS-0009 6.2.2.2)
 *   headers 덧붙이거나 바꿀 헤더. 값이 null 이면 그 헤더를 뺀다
 */

var http_path = require('./address').http_path;

var METHOD = { create: 'POST', retrieve: 'GET', update: 'PUT', delete: 'DELETE', notify: 'POST' };

function query_string(prim) {
    var q = [];
    function add(k, v) {
        if (v === undefined || v === null) { return; }
        q.push(encodeURIComponent(k) + '=' + (Array.isArray(v) ? v.map(encodeURIComponent).join('+') : encodeURIComponent(String(v))));
    }
    add('rcn', prim.rcn);
    add('rt', prim.rt);
    var extra = prim.query || {};
    Object.keys(extra).forEach(function (k) { add(k, extra[k]); });
    return q.length ? '?' + q.join('&') : '';
}

function to_http(prim) {
    var method = METHOD[prim.op];
    if (!method) { throw new Error('모르는 op: ' + prim.op); }
    var body = prim.raw !== undefined ? prim.raw : (prim.pc !== undefined ? JSON.stringify(prim.pc) : null);
    var h = { 'Accept': 'application/json' };
    if (prim.fr !== undefined && prim.fr !== null) { h['X-M2M-Origin'] = prim.fr; }
    if (prim.rqi !== undefined) { h['X-M2M-RI'] = prim.rqi; }
    if (prim.rvi !== undefined && prim.rvi !== null) { h['X-M2M-RVI'] = prim.rvi; }
    if (prim.rtu) { h['X-M2M-RTU'] = prim.rtu.join('&'); }
    if (body !== null) {
        h['Content-Type'] = 'application/json' + (prim.op === 'create' && prim.ty !== undefined ? ';ty=' + prim.ty : '');
    }
    var extra = prim.headers || {};
    Object.keys(extra).forEach(function (k) {
        Object.keys(h).forEach(function (have) { if (have.toLowerCase() === k.toLowerCase()) { delete h[have]; } });
        if (extra[k] !== null) { h[k] = extra[k]; }
    });
    if (body !== null) { h['Content-Length'] = Buffer.byteLength(body); }
    return { method: method, path: http_path(prim.to) + query_string(prim), headers: h, body: body };
}

// HTTP 응답 → 응답 프리미티브. pc 는 JSON 이면 객체, 비었으면 undefined, JSON 이 아니면 undefined 이고 text 에 남는다
function from_http(status, headers, text) {
    var pc, bad = false;
    if (text && text.length) {
        try { pc = JSON.parse(text); } catch (e) { bad = true; }
    }
    var root = pc && typeof pc === 'object' && !Array.isArray(pc) ? Object.keys(pc)[0] : undefined;
    var rsc = headers['x-m2m-rsc'];
    return {
        status: status,
        rsc: rsc === undefined ? undefined : Number(rsc),
        rqi: headers['x-m2m-ri'],
        rvi: headers['x-m2m-rvi'],
        loc: headers['content-location'],
        headers: headers,
        text: text,
        bad_json: bad,
        pc: pc,
        root: root,
        res: root !== undefined ? pc[root] : undefined
    };
}

module.exports = { to_http: to_http, from_http: from_http, query_string: query_string };
