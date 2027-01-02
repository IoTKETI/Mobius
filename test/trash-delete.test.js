'use strict';
// 삭제 요청 — 리소스와 그 자손을 휴지통으로 옮긴다(mobius/trash.js). 밖에서 보면 곧바로 지워진 것과 같아야 한다.
// 실제 라우트로 본다(test/lib/http_cse.js). 표준: TS-0001 10.1.5 · TS-0004 7.3.3.8 — 자식과 부모의 참조까지 지운다.
//
// 무엇이 이 시험을 깨뜨리나:
//   - 자손을 응답 뒤에 따로 지움                     → 1(자손이 잠깐 200) · 4(같은 이름으로 다시 만든 것이 지워진다)
//   - 생성이 부모 행을 잠그지 않음                    → 「지우는 사이 들어온 생성」(부모 없는 리소스가 남는다)
//   - 부모의 st 를 옮기기와 요청이 둘 다 올림         → 5
//   - 삭제가 실패했는데 200 을 답함                   → 「트랜잭션이 실패하면」
const test = require('node:test');
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const http_cse = require('./lib/http_cse');

let cse = null, env = null, T = null;
const log = console.log, err = console.error;
const AE = '/Mobius/ae1', C1 = AE + '/c1';
const ALL = [AE, C1, C1 + '/deep', C1 + '/s1', C1 + '/cinA', C1 + '/cinC', C1 + '/cinA/d', C1 + '/cinA/d/s'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
    console.log = () => {};
    cse = await http_cse.boot({ name: 'trash-delete' });
    env = cse.env; T = cse.T;
    global.usecsebaseport = cse.port;                // /fopt 의 멤버 요청이 이 서버로 온다
    await T.seed();
});
test.after(async () => { console.log = log; console.error = err; await cse.close(); });

const code = async (u, o) => { const r = await cse.get(u, o); return [r.status, r.rsc]; };
const made = async (pi, ty, body, o) => { const r = await cse.post(pi, ty, body, o); return [r.status, r.rsc]; };
const count = async (table, where, a) => Number((await T.one('select count(*) n from ' + table + (where ? ' where ' + where : ''), a)).n);
const st = async (ri) => Number((await T.one('select st from lookup where ri = ?', [ri])).st);
const uril = async (q) => {
    const r = await cse.get('/Mobius?' + new URLSearchParams(Object.assign({ fu: 1 }, q)).toString());
    assert.strictEqual(r.status, 200);
    return r.body['m2m:uril'];
};
const sent_by = () => cse.sent.map((a) => a[3]).sort();    // sgn_man.post(nu, rqi, 본문, 구독 ri)

// 구조 · 비구조 주소 × CSE 상대 · SP 상대 · 절대
function addresses(ri, sri) {
    return [ri, '/' + sri].reduce((out, a) => out.concat([a, '/~/Mobius2' + a, '/_/sp.test/Mobius2' + a]), []);
}

const sri = {};
test('1 지운 직후 자신과 자손이 모든 주소에서 4004 다', async () => {
    for (const ri of ALL) { sri[ri] = (await T.one('select sri from lookup where ri = ?', [ri])).sri; }
    for (const ri of ALL) { for (const u of addresses(ri, sri[ri])) { assert.deepStrictEqual(await code(u), [200, 2000], u); } }

    const before = (await cse.get(AE)).body;
    const r = await cse.del(AE + '?rcn=1');
    assert.deepStrictEqual([r.status, r.rsc], [200, 2002]);
    assert.deepStrictEqual(r.body, before, '응답의 본문은 지우기 전의 리소스다');

    for (const ri of ALL) { for (const u of addresses(ri, sri[ri])) { assert.deepStrictEqual(await code(u), [404, 4004], u); } }
    for (const u of [C1 + '/la', C1 + '/ol', AE + '/c1/deep/la']) { assert.deepStrictEqual(await code(u), [404, 4004], u); }
    assert.deepStrictEqual(await code('/Mobius/ae1/x'), [200, 2000], '이름에 빗금이 든 형제는 그대로다');
    const again = await cse.del(AE);
    assert.deepStrictEqual([again.status, again.rsc], [404, 4004]);
});

test('2 지운 부모 아래 생성은 4004 다', async () => {
    const acr = { acr: [{ acor: ['all'], acop: 63 }] };
    for (const [pi, ty, body] of [[AE, 3, { 'm2m:cnt': { rn: 'n1' } }], [C1, 4, { 'm2m:cin': { con: '1' } }], [C1, 23, { 'm2m:sub': { nu: ['http://127.0.0.1:1/n'] } }],
        [AE, 1, { 'm2m:acp': { pv: acr, pvs: acr } }], [AE, 9, { 'm2m:grp': { mnm: 3, mid: [] } }], ['/' + sri[C1], 4, { 'm2m:cin': { con: '1' } }]]) {
        assert.deepStrictEqual(await made(pi, ty, body), [404, 4004], pi + ' ' + ty);
    }
});

test('3 어떤 탐색에도 나오지 않는다', async () => {
    for (const q of [{}, { ty: 3 }, { ty: 4 }, { ty: 2 }, { ty: 23 }, { ty: 24 }, { ty: 4, cra: '20200101T000000' }, { ty: 4, szb: 50 }, { lvl: 9 }, { rn: 'c1' }, { drt: 2 }]) {
        const list = await uril(q);
        assert.ok(list.every((u) => u.indexOf('~') < 0 && !/ae1(\/c1|$)/.test(u) && !Object.values(sri).includes(u)), JSON.stringify(q) + ' ' + list);
    }
});

test('4 같은 이름과 같은 AE-ID 로 바로 다시 만들고, 시간이 지나도 그대로다', async () => {
    for (let i = 0; i < 3; i++) {
        assert.deepStrictEqual(await made('/Mobius', 2, { 'm2m:ae': { rn: 'ae1', api: 'N1', rr: true } }, 'CAE1'), [201, 2001], i + '번째');
        assert.deepStrictEqual(await made(AE, 3, { 'm2m:cnt': { rn: 'c1' } }, 'CAE1'), [201, 2001]);
        assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'n' + i } }, 'CAE1'), [201, 2001]);
        if (i < 2) { assert.strictEqual((await cse.del(AE, 'CAE1')).status, 200); }
    }
    await sleep(500);
    for (const u of [AE, '/CAE1', C1, C1 + '/la']) { assert.deepStrictEqual(await code(u), [200, 2000], u); }
    assert.strictEqual((await cse.get(C1 + '/cinA')).body['m2m:cin'].con, 'n2');
    assert.deepStrictEqual(await code(C1 + '/cinB'), [404, 4004], '처음 지운 것은 여전히 없다');
    assert.deepStrictEqual((await cse.get(C1)).body['m2m:cnt'].cni, 1);
    assert.strictEqual(await count('trash'), 3);
    assert.deepStrictEqual(await T.one('select path, pi, ty, fr, state from trash where tid = 2'), { path: AE, pi: '/Mobius', ty: 2, fr: 'CAE1', state: 'kept' });
});

test('5 부모의 st 가 1 오르고 형제 컨테이너의 개수는 그대로다', async () => {
    await T.cnt(C1, 'a'); await T.cnt(C1, 'b'); await T.cin(C1 + '/b', 'x', 'four');
    await T.sub(C1, 'plain');
    const at = await st(C1);
    await cse.del(C1 + '/a');
    assert.strictEqual(await st(C1), at + 1);
    await cse.del(C1 + '/plain');
    assert.strictEqual(await st(C1), at + 2);
    await cse.del(C1 + '/cinA');
    assert.strictEqual(await st(C1), at + 3);
    const b = (await cse.get(C1 + '/b')).body['m2m:cnt'], c = (await cse.get(C1)).body['m2m:cnt'];
    assert.deepStrictEqual([b.cni, b.cbs, c.cni, c.cbs], [1, 4, 0, 0]);
});

test('6 삭제 알림은 지운 리소스 · 자손 · 부모의 구독에 한 번씩 간다', async () => {
    const box = '/Mobius/n1';
    await T.ae('/Mobius', 'n1', 'CN1');
    await T.cnt(box, 'c'); await T.cnt(box + '/c', 'd');
    await T.sub(box, 'child', { enc: { net: [4] } });            // 부모에 걸린 것 — 자식이 지워졌다
    await T.sub(box + '/c', 'self', { enc: { net: [2] } });      // 지운 리소스에 걸린 것
    await T.sub(box + '/c/d', 'deep', { enc: { net: [2] } });    // 자손에 걸린 것
    await T.sub(box + '/c', 'other', { enc: { net: [1, 3] } });  // 받지 않는다
    cse.sent.length = 0;
    assert.strictEqual((await cse.del(box + '/c')).status, 200);
    await sleep(150);
    assert.deepStrictEqual(sent_by(), [box + '/c/d/deep', box + '/c/self', box + '/child']);
    const body = (ri) => JSON.parse(cse.sent.find((a) => a[3] === ri)[2])['m2m:sgn'].nev;
    assert.strictEqual(body(box + '/child').net, 4);
    assert.strictEqual(body(box + '/c/self').net, 2);
    assert.ok(!JSON.stringify(cse.sent).includes('"~'), '알림에 휴지통 안의 이름이 나가지 않는다');
});

test('6 구독을 지우면 구독 삭제 알림(sud)이 한 번 간다', async () => {
    await T.sub('/Mobius/n1', 'bye', { enc: { net: [1] }, su: 'http://127.0.0.1:1/su' });
    cse.sent.length = 0;
    assert.strictEqual((await cse.del('/Mobius/n1/bye')).status, 200);
    await sleep(100);
    assert.deepStrictEqual(sent_by().filter((ri) => /bye$/.test(ri)), ['/Mobius/n1/bye']);
    assert.strictEqual(JSON.parse(cse.sent.find((a) => /bye$/.test(a[3]))[2])['m2m:sgn'].sud, true);
});

test('7 지운 리소스에 걸린 구독은 더 발송하지 않는다', async () => {
    const c = '/Mobius/n1/quiet';
    await T.cnt('/Mobius/n1', 'quiet'); await T.sub(c, 's', { enc: { net: [1, 3] } });
    await cse.post(c, 4, { 'm2m:cin': { con: '1' } });
    await sleep(100);
    assert.ok(sent_by().includes(c + '/s'));
    await cse.del(c);
    assert.deepStrictEqual(await made('/Mobius/n1', 3, { 'm2m:cnt': { rn: 'quiet' } }), [201, 2001]);
    await sleep(100);
    cse.sent.length = 0;
    assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { con: '2' } }), [201, 2001]);
    assert.strictEqual((await cse.put(c, { 'm2m:cnt': { lbl: ['x'] } })).status, 200);
    await sleep(150);
    assert.deepStrictEqual(sent_by(), []);
});

test('8 지운 ACP 는 권한을 주지 않는다', async () => {
    const acr = { acr: [{ acor: ['CGUEST'], acop: 63 }] };
    assert.deepStrictEqual(await made('/Mobius', 1, { 'm2m:acp': { rn: 'key', pv: acr, pvs: acr } }), [201, 2001]);
    assert.deepStrictEqual(await made('/Mobius', 3, { 'm2m:cnt': { rn: 'locked', acpi: ['Mobius/key'] } }), [201, 2001]);
    assert.deepStrictEqual(await code('/Mobius/locked', 'CGUEST'), [200, 2000]);
    assert.strictEqual((await cse.del('/Mobius/key')).status, 200);
    assert.deepStrictEqual(await code('/Mobius/locked', 'CGUEST'), [403, 4103]);
    assert.deepStrictEqual(await code('/Mobius/key', 'CGUEST'), [404, 4004]);
});

test('8 지운 그룹 멤버는 /fopt 에서 4004 다', async () => {
    for (const rn of ['m1', 'm2']) { assert.deepStrictEqual(await made('/Mobius', 3, { 'm2m:cnt': { rn } }), [201, 2001]); }
    assert.deepStrictEqual(await made('/Mobius', 9, { 'm2m:grp': { rn: 'g', mnm: 5, mid: ['Mobius/m1', 'Mobius/m2'] } }), [201, 2001]);
    await cse.del('/Mobius/m1');
    const r = await cse.get('/Mobius/g/fopt');
    assert.deepStrictEqual(r.body['m2m:agr']['m2m:rsp'].map((x) => x.rsc), [4004, 2000]);
});

test('cin 하나와 구독 하나는 휴지통에 넣지 않는다', async () => {
    await T.cnt('/Mobius', 'one'); await T.cin('/Mobius/one', 'x'); await T.sub('/Mobius/one', 's');
    const n = await count('trash'), rows = await count('lookup', "ri like '~%'");
    assert.strictEqual((await cse.del('/Mobius/one/x')).status, 200);
    assert.strictEqual((await cse.del('/Mobius/one/s')).status, 200);
    assert.deepStrictEqual([await count('trash'), await count('lookup', "ri like '~%'")], [n, rows]);
    assert.deepStrictEqual(await T.ris("pi = '/Mobius/one'"), []);
    assert.deepStrictEqual([await count('cin', "pi = '/Mobius/one'"), await count('sub', "pi = '/Mobius/one'")], [0, 0]);
});

test('semanticDescriptor 가 있는 cin 을 지우면 그 아래도 바로 지운다', async () => {
    await T.cin('/Mobius/one', 'sem'); await T.smd('/Mobius/one/sem', 'd'); await T.sub('/Mobius/one/sem/d', 's');
    await T.cin('/Mobius/one', 'sem2'); await T.smd('/Mobius/one/sem2', 'd');
    const r = await cse.del('/Mobius/one/sem');
    assert.deepStrictEqual([r.status, r.rsc], [200, 2002]);
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/one/%'"), ['/Mobius/one/sem2', '/Mobius/one/sem2/d']);
    assert.deepStrictEqual([await count('smd', "ri like '/Mobius/one/sem/%'"), await count('sub', "ri like '/Mobius/one/sem/%'")], [0, 0]);
    assert.strictEqual((await cse.get('/Mobius/one')).body['m2m:cnt'].cni, 1);
});

test('지우는 사이 들어온 생성은 404 이고 부모 없는 리소스를 남기지 않는다', async () => {
    const resource = require(lib.M('resource.js'));
    await T.ae('/Mobius', 'race', 'CRACE'); await T.cnt('/Mobius/race', 'c');
    const was = resource.create;
    // 생성 요청이 대상 조회와 권한 검사를 지난 뒤에 그 컨테이너가 지워진다
    resource.create = function (request, cb) {
        resource.create = was;
        cse.del('/Mobius/race/c').then((d) => { assert.strictEqual(d.status, 200); was(request, cb); });
    };
    assert.deepStrictEqual(await made('/Mobius/race/c', 3, { 'm2m:cnt': { rn: 'late' } }), [404, 4004]);
    resource.create = was;
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/race/c%'"), []);
});

test('지우는 트랜잭션이 실패하면 500 이고 리소스가 그대로다', async () => {
    await T.ae('/Mobius', 'keep', 'CKEEP'); await T.cnt('/Mobius/keep', 'c'); await T.cin('/Mobius/keep/c', 'x');
    const was = env.sql.replace_trash_cnt;
    const n = await count('trash'), at = await st('/Mobius');
    env.sql.replace_trash_cnt = (c, tid, rows, cb) => cb(true, { code: 'LOCK_CONFLICT', message: '시험' });
    try {
        const r = await cse.del('/Mobius/keep');
        assert.deepStrictEqual([r.status, r.rsc], [500, 5000]);
    } finally { env.sql.replace_trash_cnt = was; }
    for (const u of ['/Mobius/keep', '/CKEEP', '/Mobius/keep/c', '/Mobius/keep/c/x']) { assert.deepStrictEqual(await code(u), [200, 2000], u); }
    assert.deepStrictEqual([await count('trash'), await st('/Mobius')], [n, at]);
    assert.strictEqual((await cse.del('/Mobius/keep')).status, 200);
});

// AE-ID 는 형식을 보지 않는다 — 휴지통 안의 이름과 같은 글자로 등록한 AE 가 있어도 삭제가 막히지 않는다
test('휴지통 안의 이름과 같은 AE-ID 가 이미 있어도 지울 수 있다', async () => {
    const next = Number((await T.one("select seq from sqlite_sequence where name = 'trash'")).seq) + 1;
    await T.ae('/Mobius', 'victim', 'CVIC');
    for (const k of [0, 1, 2]) { await T.ae('/Mobius', 'squat' + k, '~' + (next + k) + '~CVIC'); }
    assert.strictEqual((await cse.del('/Mobius/victim')).status, 200);
    assert.deepStrictEqual(await code('/CVIC'), [404, 4004]);
    assert.strictEqual(await count('ae', "aei like '~%~CVIC'"), 4);
});

test('이름에 공백 · 물음표 · 우물정이 든 부모의 자식도 그 부모에 붙는다', async () => {
    for (const rn of ['a b', 'q?q', 'h#h']) {
        assert.strictEqual((await cse.post('/Mobius', 3, { 'm2m:cnt': { rn } })).status, 201, rn);
        const ri = '/Mobius/' + rn, at = '/' + (await T.one('select sri from lookup where ri = ?', [ri])).sri;
        assert.deepStrictEqual(await made(at, 3, { 'm2m:cnt': { rn: 'kid' } }), [201, 2001], rn);
        assert.deepStrictEqual(await made(at, 4, { 'm2m:cin': { rn: 'x', con: '1' } }), [201, 2001], rn);
        assert.deepStrictEqual(await T.ris('pi = ?', [ri]), [ri + '/kid', ri + '/x']);
        assert.strictEqual((await cse.get(at + '/la')).body['m2m:cin'].rn, 'x', rn);
        assert.strictEqual((await cse.del(at)).status, 200);
        assert.deepStrictEqual(await T.ris('pi = ? and ty <> 4', [ri]), []);
    }
});
