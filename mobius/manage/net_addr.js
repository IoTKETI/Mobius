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

/**
 * 콘솔이 들을 주소. adminHost 가 없거나 루프백이면 adminLan 이 on 일 때 0.0.0.0, 아니면 루프백이다.
 * 다른 주소를 적어 두었으면 그 주소를 쓴다 — 그것은 듣는 자리만 정하고 로그인을 여는 것은 adminLan 이다.
 */
exports.listen_host = function (admin_host, lan) {
    var host = (typeof admin_host === 'string') ? admin_host : '';
    if (host !== '' && host !== 'localhost' && !exports.is_loopback(host)) { return host; }
    if (lan) { return '0.0.0.0'; }
    return host === '' ? '127.0.0.1' : host;
};

function is_any(host) { return host === '0.0.0.0' || host === '::'; }

function url_of(host, port) {
    return 'http://' + (net.isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port;
}

// os.networkInterfaces() 의 주소를 한 줄로 편다. 루프백은 뺀다.
function outside_addrs(ifaces) {
    var out = [];
    Object.keys(ifaces || {}).forEach(function (name) {
        (ifaces[name] || []).forEach(function (a) {
            if (!a.internal && !exports.is_loopback(a.address)) { out.push(a.address); }
        });
    });
    return out;
}

/**
 * 콘솔에 접속할 주소 — 실제로 로그인되는 것만 낸다. 모든 주소에서 들으면 이 컴퓨터의 사설 IPv4 마다 하나다.
 * 169.254 는 주소를 못 받은 어댑터에도 붙어 있어, 다른 사설 주소가 없을 때만 낸다.
 */
exports.console_urls = function (host, port, lan, ifaces) {
    if (is_any(host)) {
        var mine = !lan ? [] : outside_addrs(ifaces).filter(function (a) {
            return net.isIP(a) === 4 && exports.is_private(a);
        });
        var routed = mine.filter(function (a) { return a.indexOf('169.254.') !== 0; });
        var use = routed.length ? routed : mine;
        if (use.length === 0) { use = ['127.0.0.1']; }
        return use.map(function (a) { return url_of(a, port); });
    }
    if (host === 'localhost' || exports.is_loopback(host) || (lan && exports.is_private(host))) {
        return [url_of(host, port)];
    }
    return [];
};

// 공인 주소에서도 듣는가. 이름으로 적은 주소는 어디인지 여기서 모르므로 공인으로 본다(localhost 는 뺀다).
exports.has_public = function (host, ifaces) {
    if (is_any(host)) {
        return outside_addrs(ifaces).some(function (a) {
            return (host === '::' || net.isIP(a) === 4) && !exports.is_private(a);
        });
    }
    return host !== 'localhost' && !exports.is_loopback(host) && !exports.is_private(host);
};
