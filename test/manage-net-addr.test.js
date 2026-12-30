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

test('listen_host — adminLan 과 adminHost 의 조합', () => {
    // [adminHost, on, off]
    [[undefined, '0.0.0.0', '127.0.0.1'], ['', '0.0.0.0', '127.0.0.1'], ['127.0.0.1', '0.0.0.0', '127.0.0.1'],
     ['localhost', '0.0.0.0', 'localhost'], ['::1', '0.0.0.0', '::1'], ['0.0.0.0', '0.0.0.0', '0.0.0.0'],
     ['192.168.0.12', '192.168.0.12', '192.168.0.12'], ['::', '::', '::']].forEach((c) => {
        assert.strictEqual(net_addr.listen_host(c[0], true), c[1], String(c[0]));
        assert.strictEqual(net_addr.listen_host(c[0], false), c[2], String(c[0]));
    });
});

// os.networkInterfaces() 모양
const NIC = (...a) => a.map((x) => ({ address: x, family: x.includes(':') ? 'IPv6' : 'IPv4', internal: x === '127.0.0.1' }));

test('console_urls — 실제로 로그인되는 주소만 낸다', () => {
    const ifs = { lo: NIC('127.0.0.1'), a: NIC('192.168.0.12', 'fe80::1'), b: NIC('10.1.2.3'), c: NIC('169.254.7.7'), d: NIC('203.0.113.9') };
    const u = (host, lan, i) => net_addr.console_urls(host, 7580, lan, i || ifs);
    assert.deepStrictEqual(u('0.0.0.0', true), ['http://192.168.0.12:7580', 'http://10.1.2.3:7580']);
    assert.deepStrictEqual(u('::', true), ['http://192.168.0.12:7580', 'http://10.1.2.3:7580']);
    // 연결되지 않은 어댑터의 169.254 주소는 그것뿐일 때만 안내한다
    assert.deepStrictEqual(u('0.0.0.0', true, { c: NIC('169.254.7.7') }), ['http://169.254.7.7:7580']);
    assert.deepStrictEqual(u('0.0.0.0', true, { d: NIC('203.0.113.9') }), ['http://127.0.0.1:7580']);
    assert.deepStrictEqual(u('0.0.0.0', false), ['http://127.0.0.1:7580']);
    assert.deepStrictEqual(u('127.0.0.1', false), ['http://127.0.0.1:7580']);
    assert.deepStrictEqual(u('localhost', false), ['http://localhost:7580']);
    assert.deepStrictEqual(u('::1', false), ['http://[::1]:7580']);
    assert.deepStrictEqual(u('192.168.0.12', true), ['http://192.168.0.12:7580']);
    assert.deepStrictEqual(u('192.168.0.12', false), []);
    assert.deepStrictEqual(u('203.0.113.9', true), []);
});

test('has_public — 공인 주소에서 들을 때만 참', () => {
    assert.strictEqual(net_addr.has_public('0.0.0.0', { a: NIC('192.168.0.12'), v6: NIC('2001:db8::1') }), false);
    assert.strictEqual(net_addr.has_public('0.0.0.0', { a: NIC('192.168.0.12'), d: NIC('203.0.113.9') }), true);
    assert.strictEqual(net_addr.has_public('::', { v6: NIC('2001:db8::1') }), true);
    assert.strictEqual(net_addr.has_public('203.0.113.9', {}), true);
    assert.strictEqual(net_addr.has_public('192.168.0.12', {}), false);
    assert.strictEqual(net_addr.has_public('127.0.0.1', { d: NIC('203.0.113.9') }), false);
    // 이름은 어느 주소인지 여기서 모른다 — localhost 만 빼고 공인으로 본다
    assert.strictEqual(net_addr.has_public('localhost', {}), false);
    assert.strictEqual(net_addr.has_public('console.example.com', {}), true);
});

test("server.js 는 adminLan 이 정확히 'on' 일 때만 연다", () => {
    const server = require('../mobius/manage/server.js');
    assert.strictEqual(server.lan_of({ adminLan: 'on' }), true);
    [{}, { adminLan: 'off' }, { adminLan: true }, { adminLan: 'ON' }, { adminLan: 'yes' }].forEach((c) => {
        assert.strictEqual(server.lan_of(c), false, JSON.stringify(c));
    });
});
