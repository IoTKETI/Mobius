'use strict';
// 관리 콘솔의 주소 판단(mobius/manage/net_addr.js) — 사설 대역 · 듣는 주소 · 안내할 주소.
const test = require('node:test');
const assert = require('node:assert');
const net_addr = require('../mobius/manage/net_addr.js');

test('is_private — 대역의 처음과 끝은 참, 바로 바깥은 거짓', () => {
    const IN = ['10.0.0.0', '10.255.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '192.168.255.255',
        '169.254.0.0', '169.254.255.255', 'fc00::1', 'fdff::1', 'fe80::1', 'febf::1', 'fe80::1%eth0', '::ffff:192.168.0.5'];
    const OUT = ['9.255.255.255', '11.0.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0',
        '169.253.255.255', '169.255.0.0', '100.64.0.1', '127.0.0.1', '::1', 'fbff::1', 'fe00::1', 'fec0::1',
        '2001:db8::1', '::ffff:8.8.8.8', '', 'x', undefined];
    IN.forEach((a) => assert.strictEqual(net_addr.is_private(a), true, a));
    OUT.forEach((a) => assert.strictEqual(net_addr.is_private(a), false, String(a)));
});

test('is_loopback — 루프백 세 표기만 참', () => {
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].forEach((a) => assert.strictEqual(net_addr.is_loopback(a), true, a));
    ['192.168.0.5', '0.0.0.0', '', undefined].forEach((a) => assert.strictEqual(net_addr.is_loopback(a), false, String(a)));
});
