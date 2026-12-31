'use strict';
/**
 * ACP acip 의 주소와 대역 — TS-0004 V3.11.2 6.3.5.27. ipv4 는 '10.0.0.5' 나 CIDR '10.0.0.0/8'(RFC 4632),
 * ipv6 는 '2001:db8::5' 나 '2001:db8::/32'(RFC 5952)다. 길이가 없으면 그 주소 하나다.
 *
 * 검사(acp.validate_privileges)와 평가(security.acip_allows)가 같은 parse 를 쓴다 — 둘이 갈라지면 받아 둔 대역이
 * 평가에서 언제나 거부가 된다(schedule_entry 와 같은 까닭).
 */
var net = require('net');

var WIDTH = { 4: 32, 6: 128 };

// 아래 둘은 net.isIP 를 지난 글자만 받는다
function ipv4_value(text) {
    return text.split('.').reduce(function (n, octet) { return (n << 8n) | BigInt(octet); }, 0n);
}

function ipv6_value(text) {
    var dotted = /^(.*:)([\d.]+\.\d+)$/.exec(text);         // ::ffff:10.0.0.5 — 끝 32비트를 점 표기로 쓴 것
    if (dotted) {
        var low = ipv4_value(dotted[2]);
        text = dotted[1] + (low >> 16n).toString(16) + ':' + (low & 0xffffn).toString(16);
    }
    var halves = text.split('::');
    var head = halves[0] ? halves[0].split(':') : [];
    var tail = halves[1] ? halves[1].split(':') : [];
    var groups = head.concat(new Array(8 - head.length - tail.length).fill('0'), tail);
    return groups.reduce(function (n, group) { return (n << 16n) | BigInt('0x' + group); }, 0n);
}

/** 주소나 대역을 읽는다 → { value, bits }. 읽을 수 없거나 family(4 · 6)가 다르면 null */
exports.parse = function (text, family) {
    var m = (typeof text === 'string') ? /^([^\/%]+)(?:\/(0|[1-9]\d{0,2}))?$/.exec(text) : null;
    if (!m || net.isIP(m[1]) !== family) { return null; }
    var bits = (m[2] === undefined) ? WIDTH[family] : Number(m[2]);
    if (bits > WIDTH[family]) { return null; }
    return { value: family === 4 ? ipv4_value(m[1]) : ipv6_value(m[1]), bits: bits };
};

/** address 가 entry(주소 또는 대역)에 드는가. 던지지 않는다 — 읽을 수 없으면 false */
exports.matches = function (entry, address, family) {
    if (typeof entry !== 'string' || typeof address !== 'string') { return false; }
    if (entry === address) { return address !== ''; }
    var range = exports.parse(entry, family);
    var host = exports.parse(address.replace(/%.*$/, ''), family);      // fe80::1%eth0 의 인터페이스 이름은 뺀다
    if (!range || !host) { return false; }
    // IPv4 로 온 접속은 소켓 주소가 ::ffff:a.b.c.d 다. '::/0' 같은 넓은 IPv6 대역이 그것까지 받지 않게 한다.
    if (family === 6 && (host.value >> 32n) === 0xffffn && range.bits < 96) { return false; }
    var shift = BigInt(WIDTH[family] - range.bits);
    return (range.value >> shift) === (host.value >> shift);
};
