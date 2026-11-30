'use strict';
/**
 * 이 호스트의 IPv4 주소 — CSEBase 의 poa 와 기동 로그에 쓴다.
 *
 * npm `ip` 패키지의 ip.address() 를 대신한다(그 패키지는 2026-11-30 에 뺐다 —
 * Dependabot CVE-2024-29415, 고친 판이 없다. 우리는 address() 하나만 썼고 취약한
 * isPublic() 은 부르지 않았지만, 의존성을 두는 한 알림이 닫히지 않는다).
 * 규칙은 ip 1.1.9 의 address() 그대로다:
 *   - os.networkInterfaces() 의 인터페이스 순서대로 본다
 *   - 인터페이스마다 루프백(127.x)이 아닌 첫 IPv4 주소를 고르고, 그런 인터페이스 중 맨 앞의 것을 낸다
 *   - family 는 'IPv4' 문자열이든 숫자 4 든 같다(Node 18.0~18.3 은 숫자를 줬다). 없으면 IPv4 로 본다
 *   - 하나도 없으면 '127.0.0.1'
 * test/local-ip.test.js 가 이 규칙을 지킨다.
 *
 * @param ifaces  시험용 — os.networkInterfaces() 모양의 객체. 주지 않으면 실제 값을 읽는다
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
