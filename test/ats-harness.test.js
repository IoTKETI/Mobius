'use strict';
// tools/ats 시험기의 순수 부분 — 주소 규칙(ATS f_getResourceAddress), HTTP 바인딩(TS-0009), 응답 대조, 알림 수신기,
// 그리고 옮긴 시험 이름이 IN 프로파일에 있고 PICS 가 모두 pics.js 에 있는지.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

const A = require('../tools/ats/lib/address');
const B = require('../tools/ats/lib/binding');
const M = require('../tools/ats/lib/match');
const Receiver = require('../tools/ats/lib/receiver');
const run = require('../tools/ats/run');
const PROFILE = require('../tools/ats/profile/in-profile.json').tests;
const RELEASE3 = require('../tools/ats/profile/release3.json').tests;

const cfg = { cseName: 'Mobius', cseRi: 'cb-ri', cseId: '/Mobius2', spId: '//keti.re.kr' };
const ae = { rn: 'ae1', ri: 'Cae1' };
const cnt = { rn: 'c1', ri: '3-abc', parent: ae };

test('주소: 구조 · 비구조 · 혼합 × CSE · SP · 절대, CSEBase 는 null', () => {
    assert.strictEqual(A.address(cnt, cfg), 'Mobius/ae1/c1');
    assert.strictEqual(A.address(cnt, cfg, { scope: 'sp' }), '/Mobius2/Mobius/ae1/c1');
    assert.strictEqual(A.address(cnt, cfg, { scope: 'abs' }), '//keti.re.kr/Mobius2/Mobius/ae1/c1');
    assert.strictEqual(A.address(cnt, cfg, { method: 'unstructured' }), '3-abc');
    assert.strictEqual(A.address(cnt, cfg, { method: 'unstructured', scope: 'sp' }), '/Mobius2/3-abc');
    assert.strictEqual(A.address(cnt, cfg, { method: 'unstructured', scope: 'abs' }), '//keti.re.kr/Mobius2/3-abc');
    assert.strictEqual(A.address(cnt, cfg, { method: 'hybrid' }), 'Cae1/c1');
    assert.strictEqual(A.address(null, cfg), 'Mobius');
    assert.strictEqual(A.address(null, cfg, { method: 'unstructured', scope: 'sp' }), '/Mobius2/cb-ri');
    assert.throws(() => A.address({ rn: 'x' }, cfg, { method: 'unstructured' }), /ri/);
});

test('주소: CSEBase 이름 자리의 - (f_useShortcutInResourceId)', () => {
    assert.strictEqual(A.shortcut('Mobius/ae1/c1'), '-/ae1/c1');
    assert.strictEqual(A.shortcut('/Mobius2/Mobius/ae1/c1'), '/Mobius2/-/ae1/c1');
    assert.strictEqual(A.shortcut('//keti.re.kr/Mobius2/Mobius/ae1/c1'), '//keti.re.kr/Mobius2/-/ae1/c1');
});

test('HTTP 경로: CSE 상대 /x · SP 상대 /~/ · 절대 /_/', () => {
    assert.strictEqual(A.http_path('Mobius/ae1'), '/Mobius/ae1');
    assert.strictEqual(A.http_path('/Mobius2/Mobius/ae1'), '/~/Mobius2/Mobius/ae1');
    assert.strictEqual(A.http_path('//keti.re.kr/Mobius2/3-abc'), '/_/keti.re.kr/Mobius2/3-abc');
});

test('바인딩: 생성 요청의 메서드 · 쿼리 · 헤더', () => {
    const h = B.to_http({ op: 'create', to: 'Mobius/ae1', fr: 'Cae1', rqi: 'r1', rvi: '3', ty: 3, pc: { 'm2m:cnt': { rn: 'c' } }, rcn: 0, rtu: ['http://a/1', 'http://a/2'], query: { lbl: ['x', 'y'] } });
    assert.strictEqual(h.method, 'POST');
    assert.strictEqual(h.path, '/Mobius/ae1?rcn=0&lbl=x+y');
    assert.strictEqual(h.headers['Content-Type'], 'application/json;ty=3');
    assert.strictEqual(h.headers['X-M2M-Origin'], 'Cae1');
    assert.strictEqual(h.headers['X-M2M-RTU'], 'http://a/1&http://a/2');
    assert.strictEqual(h.headers['Content-Length'], Buffer.byteLength(h.body));
    assert.deepStrictEqual(JSON.parse(h.body), { 'm2m:cnt': { rn: 'c' } });
});

test('바인딩: fr null · 헤더 null 은 뺀다, 조회는 본문이 없다, 대소문자가 다른 헤더는 바꾼다', () => {
    const h = B.to_http({ op: 'retrieve', to: 'Mobius', fr: null, rvi: null, headers: { 'accept': 'application/xml', 'X-Extra': null } });
    assert.strictEqual(h.method, 'GET');
    assert.strictEqual(h.body, null);
    assert.ok(!('X-M2M-Origin' in h.headers));
    assert.ok(!('X-M2M-RVI' in h.headers));
    assert.ok(!('Content-Type' in h.headers));
    assert.strictEqual(h.headers.accept, 'application/xml');
    assert.ok(!('Accept' in h.headers));
    assert.throws(() => B.to_http({ op: 'nope', to: 'x' }), /op/);
});

test('바인딩: 응답 — rsc 숫자, 본문 JSON · 빈 본문 · JSON 아님', () => {
    const r = B.from_http(201, { 'x-m2m-rsc': '2001', 'x-m2m-ri': 'r1', 'content-location': 'Mobius/ae1/c' }, '{"m2m:cnt":{"ri":"3-x"}}');
    assert.strictEqual(r.rsc, 2001);
    assert.strictEqual(r.root, 'm2m:cnt');
    assert.strictEqual(r.res.ri, '3-x');
    assert.strictEqual(r.loc, 'Mobius/ae1/c');
    const e = B.from_http(200, { 'x-m2m-rsc': '2002' }, '');
    assert.strictEqual(e.pc, undefined);
    assert.strictEqual(e.bad_json, false);
    const bad = B.from_http(500, {}, 'oops');
    assert.strictEqual(bad.rsc, undefined);
    assert.strictEqual(bad.bad_json, true);
});

test('대조: ANY · ABSENT · 술어 · 배열 길이 · 적힌 키만', () => {
    assert.deepStrictEqual(M.check({ a: 1, b: 2 }, { a: M.ANY }), []);
    assert.strictEqual(M.check({ a: null }, { a: M.ANY }).length, 1);
    assert.strictEqual(M.check({ a: 1 }, { a: M.ABSENT }).length, 1);
    assert.deepStrictEqual(M.check({}, { a: M.ABSENT }), []);
    assert.deepStrictEqual(M.check({ a: [1, 2] }, { a: [1, 2] }), []);
    assert.strictEqual(M.check({ a: [1] }, { a: [1, 2] }).length, 1);
    assert.strictEqual(M.check({ a: '1' }, { a: 1 }).length, 1);
    assert.deepStrictEqual(M.check({ a: 3 }, { a: M.is.oneOf(2, 3) }), []);
    assert.match(M.check({ x: { y: 5 } }, { x: { y: 6 } })[0], /\.x\.y/);
});

test('대조: 구조 주소 판정은 ATS f_isNonHierarchical 의 빗금 수 규칙', () => {
    assert.strictEqual(M.non_hierarchical('3-abc'), true);
    assert.strictEqual(M.non_hierarchical('Mobius/ae1'), false);
    assert.strictEqual(M.non_hierarchical('/Mobius2/3-abc'), true);
    assert.strictEqual(M.non_hierarchical('/Mobius2/Mobius/ae1'), false);
    assert.strictEqual(M.non_hierarchical('//sp/Mobius2/3-abc'), true);
    assert.strictEqual(M.non_hierarchical('//sp/Mobius2/Mobius/ae1'), false);
    assert.deepStrictEqual(M.check('Mobius/ae1/c', M.is.structured), []);
    assert.strictEqual(M.check('3-abc', M.is.structured).length, 1);
});

test('수신기: 실제 HTTP 로 받은 알림을 기록하고 2000 으로 답한다 · wait 는 한 번만 꺼낸다 · quiet 는 기다린 뒤 모은다', async () => {
    const recv = new Receiver({ port: 0, host: '127.0.0.1' });
    await recv.start();
    try {
        const post = (name, body) => new Promise((resolve, reject) => {
            const data = JSON.stringify(body);
            const q = http.request(recv.url(name), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-M2M-RI': 'n1', 'Content-Length': Buffer.byteLength(data) } }, (s) => {
                s.resume(); s.on('end', () => resolve({ status: s.statusCode, rsc: s.headers['x-m2m-rsc'], ri: s.headers['x-m2m-ri'] }));
            });
            q.on('error', reject); q.end(data);
        });
        const waiting = recv.wait((x) => x.name === 'ae2', 2000);
        const res = await post('ae2', { 'm2m:sgn': { sur: 'Mobius/ae1/s', nev: { net: 1 } } });
        assert.deepStrictEqual(res, { status: 200, rsc: '2000', ri: 'n1' });
        const got = await waiting;
        assert.strictEqual(got.sgn.sur, 'Mobius/ae1/s');
        assert.strictEqual(await recv.wait((x) => x.name === 'ae2', 50), null);
        recv.reply('ae3', 4004);
        assert.strictEqual((await post('ae3', {})).rsc, '4004');
        const quiet = await recv.quiet((x) => x.name === 'ae3', 30);
        assert.strictEqual(quiet.length, 1);
    } finally {
        await recv.stop();
    }
});

test('수신기 handle: 그 이름의 요청에 원격 CSE 처럼 rsc · 상태 · 본문으로 답한다', async () => {
    const recv = new Receiver({ port: 0, host: '127.0.0.1' });
    await recv.start();
    try {
        const get = (name) => new Promise((resolve, reject) => {
            const q = http.request(recv.url(name) + '/x?rcn=1', { method: 'GET', headers: { 'X-M2M-RI': 'g1' } }, (s) => {
                const parts = []; s.on('data', (c) => parts.push(c));
                s.on('end', () => resolve({ status: s.statusCode, rsc: s.headers['x-m2m-rsc'], ri: s.headers['x-m2m-ri'], ct: s.headers['content-type'], text: Buffer.concat(parts).toString() }));
            });
            q.on('error', reject); q.end();
        });
        let seen = null;
        recv.handle('cse1', (rec) => { seen = rec; return { rsc: 2000, body: { 'm2m:cnt': { rn: 'x', ty: 3 } } }; });
        const res = await get('cse1');
        assert.strictEqual(seen.method, 'GET');
        assert.strictEqual(seen.path, '/cse1/x?rcn=1');
        assert.deepStrictEqual({ status: res.status, rsc: res.rsc, ri: res.ri }, { status: 200, rsc: '2000', ri: 'g1' });
        assert.match(res.ct, /application\/json/);
        assert.deepStrictEqual(JSON.parse(res.text), { 'm2m:cnt': { rn: 'x', ty: 3 } });
        recv.handle('cse2', () => ({ rsc: 4004 }));
        const nf = await get('cse2');
        assert.deepStrictEqual({ status: nf.status, rsc: nf.rsc, text: nf.text }, { status: 404, rsc: '4004', text: '' });
        assert.strictEqual((await recv.quiet((x) => x.name === 'cse1' || x.name === 'cse2', 10)).length, 2);
    } finally {
        await recv.stop();
    }
});

test('공통 함수: present · not_present 는 ATS 처럼 2000 · 4004 로 가리고, acp_aux 는 CSEBase 아래 수퍼유저로 pv 를 준 대로 만든다', async () => {
    const { Tester } = require('../tools/ats/lib/tester');
    const seen = [];
    const answers = { 'GET /Mobius/ae1/c1': 2000, 'GET /Mobius/ae1/gone': 4004, 'GET /Mobius/ae1/forbid': 4103 };
    const iut = http.createServer((q, s) => {
        const parts = []; q.on('data', (c) => parts.push(c));
        q.on('end', () => {
            const key = q.method + ' ' + q.url.split('?')[0];
            seen.push({ key, fr: q.headers['x-m2m-origin'], body: parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null });
            if (q.method === 'POST') {
                s.setHeader('X-M2M-RSC', '2001'); s.setHeader('Content-Type', 'application/json'); s.statusCode = 201;
                return s.end(JSON.stringify({ 'm2m:acp': { rn: 'a1', ri: '1-a1' } }));
            }
            s.setHeader('X-M2M-RSC', String(answers[key] || 4004)); s.statusCode = 200; s.end();
        });
    });
    await new Promise((r) => iut.listen(0, '127.0.0.1', r));
    try {
        const env = { cfg: Object.assign({}, cfg, { base: 'http://127.0.0.1:' + iut.address().port, su: 'SU', rvi: '3', timeout: 2000 }), receiver: null, run_id: 'x', seq: 0 };
        const t = new Tester(env, { id: 'TC_X' });
        const owner = { type: 'ae', rn: 'ae1', ri: 'Cae1', origin: 'Cae1' };
        const c1 = { type: 'cnt', rn: 'c1', ri: '3-c1', parent: owner };
        assert.strictEqual(await t.present(c1), true);
        assert.strictEqual(await t.present({ type: 'cnt', rn: 'forbid', parent: owner }), false);
        assert.strictEqual(await t.not_present(owner, 'gone'), true);
        assert.strictEqual(await t.not_present(owner, 'forbid'), false);
        assert.deepStrictEqual(seen.slice(0, 4).map((x) => x.key + ' ' + x.fr),
            ['GET /Mobius/ae1/c1 Cae1', 'GET /Mobius/ae1/forbid Cae1', 'GET /Mobius/ae1/gone Cae1', 'GET /Mobius/ae1/forbid Cae1']);
        const acp = await t.acp_aux({ acor: ['Cae1'], acop: 2 });
        assert.deepStrictEqual({ ri: acp.ri, origin: acp.origin, parent: acp.parent }, { ri: '1-a1', origin: 'SU', parent: null });
        const post = seen[4];
        assert.strictEqual(post.key + ' ' + post.fr, 'POST /Mobius SU');
        assert.deepStrictEqual(post.body['m2m:acp'].pv, { acr: [{ acor: ['Cae1'], acop: 2 }] });
        assert.deepStrictEqual(post.body['m2m:acp'].pvs, { acr: [{ acor: ['all'], acop: 63 }] });
    } finally {
        await new Promise((r) => iut.close(r));
    }
});

test('옮긴 시험: 이름이 겹치지 않고 모두 IN 프로파일에 있다 · 프로파일의 PICS 는 모두 pics.js 에 있다', () => {
    const cases = run.load_cases();
    assert.ok(cases.length > 0);
    const ids = new Set(PROFILE.map((e) => e.id));
    const missing = cases.filter((c) => !ids.has(c.id)).map((c) => c.id);
    assert.deepStrictEqual(missing, []);
    cases.forEach((c) => assert.strictEqual(typeof c.run, 'function', c.id));
    PROFILE.forEach((e) => run.pics_off(e));
    assert.strictEqual(PROFILE.length, 512);
});

test('Release 3 시험(cases/r3): 이름이 모두 release3.json 에 있고, 그냥 돌리는 IN 프로파일 시험과 섞이지 않는다', () => {
    const names = new Set(RELEASE3.map((e) => e.id));
    assert.strictEqual(RELEASE3.length, 625);
    assert.deepStrictEqual(PROFILE.filter((e) => names.has(e.id)).map((e) => e.id), []);
    const cases = run.load_cases(undefined, true);
    assert.deepStrictEqual(cases.filter((c) => !names.has(c.id)).map((c) => c.id), []);
    cases.forEach((c) => assert.strictEqual(typeof c.run, 'function', c.id));
    const plain = new Set(run.load_cases().map((c) => c.id));
    assert.deepStrictEqual(cases.filter((c) => plain.has(c.id)).map((c) => c.id), []);
});

test('Release 3 구독 시험 54건은 모두 옮겼거나 decisions.js 에 이유가 있다', () => {
    const have = new Set(run.load_cases(undefined, true).map((c) => c.id));
    const sub = RELEASE3.map((e) => e.id).filter((id) => /^TC_CSE_SUB_/.test(id));
    assert.strictEqual(sub.length, 54);
    assert.deepStrictEqual(sub.filter((id) => !have.has(id) && !run.decision_of(id)), []);
});

test('Release 3 의 REG · SEC_ACP · SEM 은 모두, DMR 은 이 CSE 에 없는 리소스의 것만 빼고 옮겼거나 이유가 있다', () => {
    const have = new Set(run.load_cases(undefined, true).map((c) => c.id));
    const left = RELEASE3.map((e) => e.id).filter((id) => /^TC_CSE_(DMR|REG|SEC_ACP|SEM)_/.test(id) && !have.has(id) && !run.decision_of(id));
    // schedule(SCH) · timeSeries(TS · TSI) · announce 된 리소스(AEA)는 표도 빌더도 없다
    assert.deepStrictEqual(left.filter((id) => !/^TC_CSE_DMR_.*_(SCH|TS|TSI|AEA)(_|$)/.test(id)), []);
});

test('expect_notify 는 따로 연 수신기를 주면 그 수신기에서 기다린다', async () => {
    const { Tester, Fail } = require('../tools/ats/lib/tester');
    const other = { wait: async (pred) => [{ name: 'b' }].find(pred) || null };
    const t = new Tester({ cfg: { notify_ms: 10 }, receiver: { wait: async () => null } }, { id: 'TC_X' });
    assert.deepStrictEqual(await t.expect_notify((x) => x.name === 'b', null, '알림', other), { name: 'b' });
    await assert.rejects(t.expect_notify((x) => x.name === 'b', null, '알림'), Fail);
});

test('load_cases(파일 목록) 은 그 파일의 시험만 읽는다 — 작성 중인 다른 파일이 깨져 있어도 돈다', () => {
    const only = run.load_cases(['gen.js']);
    assert.ok(only.length > 0);
    assert.ok(only.every((c) => c.file === 'gen.js'));
    assert.ok(run.load_cases().length > only.length);
    assert.throws(() => run.load_cases(['no-such.js']), /no-such\.js/);
});

test('결정: pollingChannel 은 skip, PCH_004 는 IN 전용 사유', () => {
    assert.match(run.decision_of('TC_CSE_PCH_004'), /IN 전용/);
    assert.match(run.decision_of('TC_CSE_DMR_CRE_015_PCH'), /pollingChannel/);
    assert.strictEqual(run.decision_of('TC_CSE_DMR_CRE_015_CNT'), null);
});
