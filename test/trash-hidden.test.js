'use strict';
// 휴지통으로 옮긴 리소스와 그 아래 cin 은 어느 주소로도, 어느 탐색에도 나오지 않는다.
//
// cin 은 옮기지 않고 그 자리에 둔다(mobius/trash.js) — 부모 컨테이너가 그 경로에 없으면 없는 것으로 본다(mobius/cin_window.js).
// 휴지통 안의 이름(`~번호` 로 시작하는 ri · sri)은 DB 에 행이 있어도 주소가 아니다(mobius/http/target_url.js).
//
// 무엇이 이 시험을 깨뜨리나:
//   - 부모가 없는 cin 을 카운터가 없는 컨테이너의 cin 처럼 봄   → 첫 시험(200)
//   - cnt 행이 없다는 것만으로 숨김                              → 「lookup 행은 있고 cnt 행만 없는」
//   - 전체 탐색이 부모를 제한하지 않아 `~` 행까지 훑음             → 「CSEBase 전체 탐색」
//   - sri 로 찾은 휴지통 행을 그대로 냄                           → 「휴지통 안의 이름은」
const test = require('node:test');
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const http_cse = require('./lib/http_cse');
const p = lib.p;

let cse = null, env = null, T = null;
const ROOT = 'Sroot';
const quiet = {};
test.before(async () => {
    quiet.log = console.log;
    console.log = () => {};                 // 요청마다 나오는 안내 줄
    cse = await http_cse.boot({ name: 'trash-hidden' });
    env = cse.env; T = cse.T;
    await T.seed();
    await T.cnt('/Mobius', 'live');          // 지우지 않는 컨테이너 — 탐색이 아무것도 안 내는 것으로 통과하지 않게
    await T.cin('/Mobius/live', 'keep1');
    await T.sub('/Mobius/live', 'ksub');
});
test.after(async () => { console.log = quiet.log; await cse.close(); });

const sri_of = async (ri) => (await T.one('select sri from lookup where ri = ?', [ri])).sri;
const move = async (ri) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => require(lib.M('trash.js')).move(env.conn, row, { fr: 'CAE1' }, cb));
};
const code = async (u, o) => { const r = await cse.get(u, o); return [r.status, r.rsc]; };
const uril = async (q) => {
    const r = await cse.get('/Mobius?' + new URLSearchParams(Object.assign({ fu: 1 }, q)).toString());
    assert.strictEqual(r.status, 200, JSON.stringify(q) + ' ' + JSON.stringify(r.body));
    return r.body['m2m:uril'];
};

let cin_sri = '', tid = 0;
test('지우기 전에는 cin 이 두 주소 모두 200 이고 탐색에 나온다', async () => {
    cin_sri = await sri_of('/Mobius/ae1/c1/cinA');
    assert.deepStrictEqual(await code('/Mobius/ae1/c1/cinA'), [200, 2000]);
    assert.deepStrictEqual(await code('/' + cin_sri), [200, 2000]);
    assert.ok((await uril({ ty: 4 })).includes('Mobius/ae1/c1/cinA'));
    tid = (await move('/Mobius/ae1')).tid;
});

test('부모 컨테이너가 없는 cin 은 구조 주소와 비구조 주소 모두 404 다', async () => {
    for (const u of ['/Mobius/ae1/c1/cinA', '/~/Mobius2/Mobius/ae1/c1/cinA', '/' + cin_sri, '/~/Mobius2/' + cin_sri, '/_/sp.test/Mobius2/' + cin_sri]) {
        assert.deepStrictEqual(await code(u), [404, 4004], u);
    }
});

test('CSEBase 전체 탐색에 ~ 경로와 부모 없는 cin 이 나오지 않는다', async () => {
    // 모양마다 만드는 SQL 이 다르다 — 부모를 제한하지 않는 전체, 새 cin 이 있는 컨테이너만(cra), 재귀(lvl)
    for (const q of [{}, { ty: 3 }, { ty: 4 }, { ty: 2 }, { ty: 23 }, { ty: 24 }, { ty: 4, cra: '20200101T000000' }, { ty: 4, szb: 50 },
        { lvl: 9 }, { lim: 5, ofst: 1 }, { ty: 4, lvl: 9 }, { rn: 'c1' }, { drt: 2 }]) {
        const list = await uril(q);
        assert.ok(list.every((u) => u.indexOf('~') < 0 && !/ae1(\/c1|$)/.test(u) && u !== cin_sri && u !== 'CAE1'), JSON.stringify(q) + ' ' + list);
    }
    assert.ok((await uril({ ty: 4 })).includes('Mobius/live/keep1'));
    assert.ok((await uril({ ty: 4, cra: '20200101T000000' })).includes('Mobius/live/keep1'));
});

test('속성까지 내는 탐색(rcn=4)에도 나오지 않는다', async () => {
    const r = await cse.get('/Mobius?rcn=4');
    const text = JSON.stringify(r.body);
    assert.strictEqual(r.status, 200);
    assert.ok(text.includes('keep1'));
    assert.ok(!text.includes('~') && !text.includes('cinA') && !text.includes('CAE1"'), text);
});

test('휴지통 안의 이름은 주소가 아니다', async () => {
    const t = '~' + tid;
    const sub = await sri_of(t + '/c1/s1');
    assert.ok(sub.indexOf(t + '~') === 0);
    for (const u of ['/' + t, '/' + t + '/c1', '/' + t + '~CAE1', '/~/Mobius2/' + t + '~CAE1', '/%7E' + tid + '~CAE1', '/' + sub, '/~/Mobius2/' + sub,
        '/_/sp.test/Mobius2/' + sub, '/' + t + '~CAE1/c1']) {
        for (const m of ['GET', 'PUT', 'DELETE']) {
            const r = await cse.request(m, u, m === 'PUT' ? { 'm2m:ae': { lbl: ['x'] } } : null);
            assert.strictEqual(r.status, 404, m + ' ' + u + ' ' + JSON.stringify(r.body));
        }
        assert.strictEqual((await cse.post(u, 3, { 'm2m:cnt': { rn: 'x' } })).status, 404, 'POST ' + u);
    }
    const box = '/' + await sri_of(t + '/c1');
    for (const u of [box + '/la', box + '/ol', '/' + t + '/c1/la', '/Mobius/ae1/c1/la', '/Mobius/ae1/c1/ol']) {
        for (const m of ['GET', 'DELETE']) { assert.strictEqual((await cse.request(m, u)).status, 404, m + ' ' + u); }
    }
    assert.strictEqual(await T.has(t + '/c1/s1'), true);
});

test('휴지통의 sri 나 경로로 적은 acpi · mid 는 풀리지 않는다', async () => {
    await p((cb) => env.sql.insert_acp(env.conn, T.base('/Mobius', 'acp1', 1, { sri: '1-acp1', pv: { acr: [{ acor: ['all'], acop: '63' }] }, pvs: { acr: [{ acor: ['all'], acop: '63' }] } }), cb));
    const t = await move('/Mobius/acp1');
    const name = '~' + t.tid;
    assert.deepStrictEqual(await p((cb) => env.sql.get_ri_sri_in(env.conn, [name + '~1-acp1'], cb)), []);
    for (const ref of [name + '~1-acp1', name, '1-acp1', 'Mobius/acp1']) {
        const r = await cse.put('/Mobius/live', { 'm2m:cnt': { acpi: [ref] } });
        assert.strictEqual(r.status, 400, ref + ' ' + JSON.stringify(r.body));
        const g = await cse.post('/Mobius', 9, { 'm2m:grp': { rn: 'g' + Math.random().toString(36).slice(2), mt: 1, mnm: 5, csy: 1, mid: [ref] } });
        assert.strictEqual(g.status, 201);
        assert.deepStrictEqual(g.body['m2m:grp'].cnm, 0, ref);      // ACP 가 아닌(없는) 멤버라 빠진다
    }
});

test('그 경로에 컨테이너가 아닌 리소스가 생겨도 옛 cin 은 404 다', async () => {
    await T.cnt('/Mobius', 'box');
    await T.cin('/Mobius/box', 'old');
    await move('/Mobius/box');
    assert.strictEqual((await cse.post('/Mobius', 9, { 'm2m:grp': { rn: 'box', mnm: 5, mid: [] } })).status, 201);
    assert.deepStrictEqual(await code('/Mobius/box/old'), [404, 4004]);
    assert.ok(!(await uril({ ty: 4 })).includes('Mobius/box/old'));
});

test('lookup 행은 있고 cnt 행만 없는 컨테이너의 cin 은 200 이다', async () => {
    await T.cnt('/Mobius', 'half');
    await T.cin('/Mobius/half', 'x1');
    await T.raw("delete from cnt where ri = '/Mobius/half'");
    assert.deepStrictEqual(await code('/Mobius/half/x1'), [200, 2000]);
    assert.ok((await uril({ ty: 4 })).includes('Mobius/half/x1'));
});

test('부모 cnt 행이 있는 cin 을 찾는 질의의 수는 늘지 않는다', async () => {
    const get_target_url = require(lib.M('http/target_url.js')).get_target_url;
    const ran = [];
    const was = env.db.run;
    env.db.run = function (qb) { ran.push(String(qb && qb.toString ? qb.toString() : qb)); return was.apply(this, arguments); };
    try {
        const request = { method: 'GET', url: '/Mobius/live/keep1', headers: {}, query: {}, db_connection: env.conn };
        await new Promise((res) => get_target_url(request, res));
        assert.strictEqual(request.targetObject.cin.ri, '/Mobius/live/keep1');
    } finally { env.db.run = was; }
    assert.strictEqual(ran.length, 3, ran.join('\n'));              // 대상(lookup · cin)과 부모의 카운터
});
