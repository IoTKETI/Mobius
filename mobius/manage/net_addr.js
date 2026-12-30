'use strict';
// 관리 콘솔의 주소 판단 — 값만 받아 값을 낸다. 접속 종류(auth.js)와 듣는 주소(server.js)가 같이 쓴다.

var net = require('net');

// 같은 네트워크로 보는 대역. 통신사 공용 대역(100.64.0.0/10)은 넣지 않는다 — 남의 가입자와 나눠 쓰는 주소다.
var PRIVATE = new net.BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');

exports.is_loopback = function (addr) {
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
};

// IPv4 를 IPv6 로 적은 주소(::ffff:192.168.0.5)는 BlockList 가 IPv4 대역으로 판정한다. 주소가 아니면 false.
exports.is_private = function (addr) {
    var family = net.isIP(addr);
    if (family === 0) { return false; }
    return PRIVATE.check(addr, family === 6 ? 'ipv6' : 'ipv4');
};
