'use strict';
/**
 * IPv4 address of this host, used in the CSEBase poa and the startup log.
 *
 * Follows the same rule as ip.address() from the npm ip package:
 *   - interfaces are visited in the order os.networkInterfaces() returns them
 *   - the first IPv4 address that is not a loopback (127.x) wins
 *   - family may be the string 'IPv4' or the number 4; a missing family counts as IPv4
 *   - if nothing matches, '127.0.0.1'
 *
 * @param ifaces  optional object shaped like os.networkInterfaces(); the real interfaces are read when omitted
 */
var os = require('os');

var LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}/;

function is_ipv4(details) {
    var f = details.family;
    if (f === 4) { return true; }
    if (f === 6) { return false; }
    return f ? String(f).toLowerCase() === 'ipv4' : true;
}

exports.address = function (ifaces) {
    var nics = ifaces || os.networkInterfaces();
    var names = Object.keys(nics);
    for (var i = 0; i < names.length; i++) {
        var list = nics[names[i]] || [];
        for (var j = 0; j < list.length; j++) {
            if (is_ipv4(list[j]) && !LOOPBACK_V4.test(list[j].address)) {
                return list[j].address;
            }
        }
    }
    return '127.0.0.1';
};
