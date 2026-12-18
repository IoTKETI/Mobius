'use strict';
// 알림 MQTT 연결은 요청을 처리하는 프로세스만 연다 (성능 1단계, 2026-12-18).
//
// sgn_man.js 는 require 하는 순간 mqtt.connect 를 불렀다. app.js 가 맨 위에서 require
// 하므로 마스터도 브로커에 붙었다 — 배포 브로커의 Mobius 연결 25개가 워커 24 + 마스터 1
// 이었다. 마스터는 요청을 처리하지 않아 알림을 한 건도 보내지 않는다.
//
// 지금은 sgn_man.start_mqtt() 가 연결을 열고, app.js 가 워커와 클러스터를 끈 단일
// 프로세스에서만 부른다. 이 파일은 두 가지를 본다.
//   1. require 만으로는 연결하지 않고, start_mqtt 를 몇 번 불러도 연결은 하나다
//   2. app.js 의 마스터 블록이 start_mqtt 를 부르지 않는다

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const ROOT = path.join(__dirname, '..');

global.NOPRINT = 'true';
global.usecseid = '/Mobius';
global.uservi = '3';
global.use_mqtt_broker = '127.0.0.1';
global.use_mqtt_port = 1;
global.use_secure = 'disable';

// mqtt 대역 — connect 횟수를 세고, 실물처럼 EventEmitter 를 돌려준다.
let connects = 0;
const clients = [];
const mqttPath = require.resolve('mqtt', { paths: [ROOT] });
require.cache[mqttPath] = { id: mqttPath, filename: mqttPath, loaded: true, exports: {
    connect: function () {
        connects++;
        const c = new EventEmitter();
        c.queue = [];
        c.published = [];
        c.publish = function (topic, body, cb) { c.published.push(topic); if (cb) { cb(null); } };
        clients.push(c);
        return c;
    }
} };

const sgn_man = require(path.join(ROOT, 'mobius', 'sgn_man.js'));

function capture(fn) {
    const lines = [];
    const l = console.log, e = console.error;
    console.log = (s) => lines.push(String(s));
    console.error = (s) => lines.push(String(s));
    try { fn(); } finally { console.log = l; console.error = e; }
    return lines;
}

test('require 만으로는 브로커에 연결하지 않는다', function () {
    assert.strictEqual(connects, 0, 'sgn_man 을 require 하자 mqtt.connect 가 불렸다 — 마스터도 연결한다');
});

test('연결 전에 나가는 MQTT 알림은 client not ready 로 판정한다', function () {
    const lines = capture(() => sgn_man.post('mqtt://127.0.0.1/Sae', 'rqi-1', '{}', '/M/s0'));
    assert.deepStrictEqual(lines.filter((s) => /^\[noti\]/.test(s)),
        ['[noti] fail mqtt sub=/M/s0 nu=mqtt://127.0.0.1/Sae (client not ready)']);
});

test('start_mqtt 는 한 번만 연결하고 단절 리스너를 건다', function () {
    const a = sgn_man.start_mqtt();
    const b = sgn_man.start_mqtt();
    assert.strictEqual(connects, 1, 'start_mqtt 를 두 번 부르자 연결이 ' + connects + '개다');
    assert.strictEqual(a, b, '두 번째 호출이 다른 클라이언트를 돌려준다');
    for (const ev of ['connect', 'error', 'offline', 'close', 'reconnect']) {
        assert.strictEqual(a.listenerCount(ev), 1, "'" + ev + "' 리스너가 " + a.listenerCount(ev) + '개다');
    }
});

test('연결한 뒤에는 그 클라이언트로 발행한다', function () {
    const lines = capture(() => sgn_man.post('mqtt://127.0.0.1/Sae', 'rqi-2', '{}', '/M/s1'));
    assert.deepStrictEqual(clients[0].published, ['/oneM2M/req/Mobius/Sae/json']);
    assert.ok(lines.some((s) => /^\[noti\] unknown mqtt sub=\/M\/s1 /.test(s)), lines.join('\n'));
});

// ── app.js: 마스터 블록은 부르지 않는다 ───────────────────────────────

const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split(/\r?\n/).map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');

test('app.js 는 워커와 단일 프로세스에서만 start_mqtt 를 부른다', function () {
    const master = APP.indexOf('if (cluster.isMaster) {');
    const worker = APP.indexOf("backstop.install('worker');");
    const single = APP.indexOf('db.connect', APP.lastIndexOf('\nelse {'));
    assert.ok(master > 0 && worker > master, '마스터·워커 갈래를 찾지 못했다');

    const calls = [];
    for (let at = APP.indexOf('sgn_man.start_mqtt('); at >= 0; at = APP.indexOf('sgn_man.start_mqtt(', at + 1)) {
        calls.push(at);
    }
    assert.strictEqual(calls.length, 2, 'start_mqtt 호출이 ' + calls.length + '곳이다 — 워커 하나, 단일 프로세스 하나여야 한다');
    assert.ok(calls.every((at) => at > worker), '마스터 블록에서 start_mqtt 를 부른다 — 마스터가 브로커에 연결한다');
    assert.ok(calls[1] < single, '단일 프로세스 갈래의 start_mqtt 가 db.connect 앞에 없다');
});
