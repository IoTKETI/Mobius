'use strict';
// Address decisions of the admin console, values in and values out. Shared by the connection kind (auth.js) and the listen address (server.js).

var net = require('net');

// Ranges regarded as the same network. The shared carrier range (100.64.0.0/10) is left out: other subscribers use it too.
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

// An IPv4 address written as IPv6 (::ffff:192.168.0.5) is judged by BlockList with the IPv4 ranges. false when it is not an address.
exports.is_private = function (addr) {
    var family = net.isIP(addr);
    if (family === 0) { return false; }
    return PRIVATE.check(addr, family === 6 ? 'ipv6' : 'ipv4');
};

/**
 * Address the console listens on. When adminHost is missing or loopback, 0.0.0.0 if adminLan is on, otherwise loopback.
 * Any other address is used as written: it only decides where to listen, and adminLan decides who may log in.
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

// Flattens the addresses of os.networkInterfaces(). Loopback is left out.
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
 * Addresses to connect to the console, only those where login really works. When listening on every address, one per private IPv4 of this computer.
 * 169.254 is also present on adapters that got no address, so it is listed only when there is no other private address.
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

// Whether it also listens on a public address. Where a host name points is unknown here, so it counts as public (except localhost).
exports.has_public = function (host, ifaces) {
    if (is_any(host)) {
        return outside_addrs(ifaces).some(function (a) {
            return (host === '::' || net.isIP(a) === 4) && !exports.is_private(a);
        });
    }
    return host !== 'localhost' && !exports.is_loopback(host) && !exports.is_private(host);
};
