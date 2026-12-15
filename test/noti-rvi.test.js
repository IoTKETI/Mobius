'use strict';
/**
 * 알림의 rvi 자리 (Release 3 맞추기 1단계, 2026-12-15).
 *
 * Mobius 는 rvi 를 알림 본문(m2m:sgn) 안에 넣었다. Release 3 의 m2m:notification(TS-0004 표
 * 6.3.5.13-1)에는 그 멤버가 없다. rvi 는 요청 프리미티브의 파라미터라 바인딩이 나른다 —
 * HTTP 는 X-M2M-RVI 헤더, MQTT 는 m2m:rqp 의 rvi, CoAP 은 oneM2M-RVI 옵션(271).
 * 공식 시험 묶음은 CSE 가 먼저 보내는 요청에 rvi 가 있는지 본다(mw_requestPrimitive 의
 * releaseVersionIndicator := ?).
 *
 * 값은 지금처럼 conf 의 releaseVersion(global.uservi)이다 — 자리만 옮긴다.
 *
 * sgn_man 은 require 만으로 MQTT 브로커에 붙는다. mqtt 모듈만 대역으로 바꾸고 HTTP · CoAP 은
 * 실물 서버로 받는다.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const EventEmitter = require('node:events');
const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';
global.use_mqtt_broker = '127.0.0.1'; global.use_mqtt_port = 1; global.use_secure = 'disable';
global.outbound_timeout_ms = 2000;   // 받는 쪽이 답하지 않아도 시험이 10초씩 매달리지 않게

// mqtt 대역 — 브로커에 붙지 않고 발행을 기록한다. 콜백 계약(err 없이 한 번)은 실물과 같다.
const published = [];
const mqttPath = require.resolve('mqtt', { paths: [ROOT] });
require.cache[mqttPath] = { id: mqttPath, filename: mqttPath, loaded: true, exports: {
    connect: function () {
        const c = new EventEmitter();
        c.publish = function (topic, body, cb) { published.push({ topic, body: String(body) }); if (cb) { cb(null); } };
        return c;
    }
} };

const sgn_man = require(M('sgn_man.js'));

function quiet(fn) {
    const l = console.log, e = console.error; console.log = () => {}; console.error = () => {};
    return Promise.resolve().then(fn).finally(() => { console.log = l; console.error = e; });
}

// ── 바인딩: 헤더 · 옵션 ─────────────────────────────────────────────────

test('HTTP 알림은 X-M2M-RVI 헤더에 rvi 를 싣는다', async () => {
    const got = await new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
            res.writeHead(200, { 'X-M2M-RSC': '2000' }); res.end();
            srv.close(); resolve(req.headers);
        }).listen(0, '127.0.0.1', () => {
            quiet(() => sgn_man.post('http://127.0.0.1:' + srv.address().port + '/noti', 'rqi-h', '{"m2m:sgn":{}}', 'sub-h'));
        });
        srv.on('error', reject);
    });
    assert.strictEqual(got['x-m2m-rvi'], '2a');
    assert.strictEqual(got['x-m2m-origin'], '/Mobius');
});

test('CoAP 알림은 oneM2M-RVI 옵션(271)에 rvi 를 싣는다', async () => {
    const coap = require('coap');
    let srv;
    const opts = await new Promise((resolve, reject) => {
        srv = coap.createServer((req, res) => {
            res.code = '2.04'; res.end();
            resolve(req.options);
        });
        srv.on('error', reject);
        srv.listen(0, () => {
            const port = srv._sock.address().port;
            quiet(() => sgn_man.post('coap://127.0.0.1:' + port + '/noti', 'rqi-c', '{"m2m:sgn":{}}', 'sub-c'));
        });
    });
    // 응답이 나간 뒤에 닫는다 — 곧바로 닫으면 응답이 소켓에 못 실려 알림이 타임아웃까지 매달린다
    await new Promise((r) => setTimeout(r, 200));
    srv.close();
    const rvi = opts.filter((o) => String(o.name) === '271');
    assert.strictEqual(rvi.length, 1, 'oneM2M-RVI 옵션이 없다 — ' + JSON.stringify(opts.map((o) => o.name)));
    assert.strictEqual(String(rvi[0].value), '2a');
});

// ── 본문: m2m:sgn 에서 빼고 m2m:rqp 에 ─────────────────────────────────

const db = require(M('db'));
db.getConnection = (cb) => cb('200', { fake: true });
db.release = () => {};
const db_sql = require(M('sql_action'));
db_sql.select_subs_by_pi = (c, pi, cb) => setImmediate(() => cb(null, [
    { ri: '/M/p/s1', nu: '["mqtt://b/Sgcs","http://h/a"]', enc: '{"net":[3]}', nct: 2, nec: null, cr: 'C' }
]));
const sgn = require(M('sgn.js'));

test('알림 본문 m2m:sgn 에는 rvi 가 없고, MQTT 의 m2m:rqp 에는 있다', async () => {
    const posts = [];
    const orig = sgn_man.post;
    sgn_man.post = (nu, rqi, body) => posts.push({ nu, body: JSON.parse(body) });
    try {
        await quiet(() => new Promise((resolve) => {
            const request = { headers: { rootnm: 'cin' }, method: 'post', targetObject: { cnt: { ri: '/M/p', ty: '3' } } };
            sgn.check(request, { ri: '/M/p/c1', sri: '4-c1', pi: '/M/p', spi: '3-p', ty: '4', con: 'x', st: 1 }, 3, () => resolve());
        }));
    }
    finally { sgn_man.post = orig; }

    const mqtt = posts.find((p) => p.nu.indexOf('mqtt:') === 0);
    const web = posts.find((p) => p.nu.indexOf('http:') === 0);
    assert.ok(mqtt && web, '두 nu 로 다 나가지 않았다 — ' + posts.map((p) => p.nu).join(', '));

    assert.strictEqual(web.body['m2m:sgn'].rvi, undefined, 'HTTP 알림 본문 m2m:sgn 에 rvi 가 있다');
    assert.ok(web.body['m2m:sgn'].nev, 'HTTP 알림 본문이 m2m:sgn 이 아니다');

    assert.strictEqual(mqtt.body.rvi, '2a', 'MQTT 요청 프리미티브(m2m:rqp)에 rvi 가 없다');
    assert.strictEqual(mqtt.body.op, 5);
    assert.strictEqual(mqtt.body.pc['m2m:sgn'].rvi, undefined, 'MQTT 알림의 pc(m2m:sgn)에 rvi 가 있다');
});
