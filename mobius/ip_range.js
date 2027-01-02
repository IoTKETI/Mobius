'use strict';
/**
 * Addresses and ranges of ACP acip (TS-0004 V3.11.2 6.3.5.27). ipv4 is '10.0.0.5' or CIDR '10.0.0.0/8' (RFC 4632),
 * ipv6 is '2001:db8::5' or '2001:db8::/32' (RFC 5952). Without a length it is that one address.
 *
 * The check (acp.validate_privileges) and the evaluation (security.acip_allows) use the same parse: if the two differed, a stored range
 * would always be refused by the evaluation (the same reason as schedule_entry).
 */
var net = require('net');

var WIDTH = { 4: 32, 6: 128 };

// The two functions below take only text that passed net.isIP
function ipv4_value(text) {
    return text.split('.').reduce(function (n, octet) { return (n << 8n) | BigInt(octet); }, 0n);
}

function ipv6_value(text) {
    var dotted = /^(.*:)([\d.]+\.\d+)$/.exec(text);         // ::ffff:10.0.0.5, the last 32 bits written in dotted form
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

/** Reads an address or a range -> { value, bits }. null when it cannot be read or is of another family (4, 6) */
exports.parse = function (text, family) {
    var m = (typeof text === 'string') ? /^([^\/%]+)(?:\/(0|[1-9]\d{0,2}))?$/.exec(text) : null;
    if (!m || net.isIP(m[1]) !== family) { return null; }
    var bits = (m[2] === undefined) ? WIDTH[family] : Number(m[2]);
    if (bits > WIDTH[family]) { return null; }
    return { value: family === 4 ? ipv4_value(m[1]) : ipv6_value(m[1]), bits: bits };
};

/** Whether address is in entry (an address or a range). Never throws; false when either cannot be read */
exports.matches = function (entry, address, family) {
    if (typeof entry !== 'string' || typeof address !== 'string') { return false; }
    if (entry === address) { return address !== ''; }
    var range = exports.parse(entry, family);
    var host = exports.parse(address.replace(/%.*$/, ''), family);      // the interface name of fe80::1%eth0 is dropped
    if (!range || !host) { return false; }
    // The socket address of an IPv4 connection is ::ffff:a.b.c.d. A wide IPv6 range such as '::/0' must not accept those as well.
    if (family === 6 && (host.value >> 32n) === 0xffffn && range.bits < 96) { return false; }
    var shift = BigInt(WIDTH[family] - range.bits);
    return (range.value >> shift) === (host.value >> shift);
};
