'use strict';
// mobius/local_ip.js — npm `ip` 의 ip.address() 를 대신하는 규칙(2026-11-30, Dependabot CVE-2024-29415).
// 이 값은 CSEBase 의 poa('http://<주소>:<포트>')에 들어가므로 규칙이 바뀌면 배포의 poa 가 바뀐다.
// 아래 표는 ip 1.1.9 의 address() 가 같은 표에서 내는 값과 대조해 맞춘 것이다(그 패키지를 빼기 전에).
const test = require('node:test');
const assert = require('node:assert');
const local_ip = require('../mobius/local_ip');

const v4 = (address, extra) => Object.assign({ address, netmask: '255.255.255.0', family: 'IPv4', internal: false }, extra);
const v6 = (address) => ({ address, netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false, scopeid: 0 });

const CASES = [
    ['루프백 인터페이스는 건너뛴다', { lo: [v4('127.0.0.1', { internal: true })], eth0: [v6('fe80::1:2'), v4('192.168.0.230')] }, '192.168.0.230'],
    ['인터페이스 순서대로 — 맨 앞 인터페이스가 이긴다', { eth0: [v4('10.0.0.5')], eth1: [v4('192.168.1.9')] }, '10.0.0.5'],
    ['한 인터페이스 안에서는 첫 IPv4', { eth0: [v4('10.0.0.5'), v4('10.0.0.6')] }, '10.0.0.5'],
    ['family 가 숫자 4 여도 IPv4 다', { eth0: [{ address: '172.16.0.2', family: 4 }] }, '172.16.0.2'],
    ['family 가 숫자 6 이면 IPv4 가 아니다', { eth0: [{ address: 'fe80::5', family: 6 }] }, '127.0.0.1'],
    ['IPv6 만 있으면 127.0.0.1', { eth0: [v6('2001:db8::1')] }, '127.0.0.1'],
    ['127.x 만 있으면 127.0.0.1', { lo: [v4('127.0.0.1'), v4('127.1.2.3')] }, '127.0.0.1'],
    ['인터페이스가 없으면 127.0.0.1', {}, '127.0.0.1'],
    ['family 가 없으면 IPv4 로 본다', { eth0: [{ address: '10.9.8.7' }] }, '10.9.8.7'],
    ['family 의 대소문자는 가리지 않는다', { eth0: [{ address: '10.1.1.1', family: 'ipv4' }] }, '10.1.1.1'],
    ['127 이 가운데 있는 주소는 루프백이 아니다', { eth0: [v4('172.127.0.1')] }, '172.127.0.1'],
    ['docker0 가 앞에 있으면 docker0 — 인터페이스 이름으로 고르지 않는다', { docker0: [v4('172.17.0.1')], eth0: [v4('192.168.0.230')] }, '172.17.0.1'],
];

for (const [name, table, want] of CASES) {
    test('local_ip.address — ' + name, () => {
        assert.strictEqual(local_ip.address(table), want);
    });
}

test('인자를 주지 않으면 이 호스트의 실제 인터페이스를 읽는다', () => {
    const got = local_ip.address();
    assert.match(got, /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
    assert.strictEqual(got, local_ip.address(require('os').networkInterfaces()));
});
