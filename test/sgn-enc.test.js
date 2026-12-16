'use strict';
// 발송기(sgn.js)가 enc 로 거르고 nct 대로 담는다 — Release 3 맞추기 4단계(2026-12-16)
//
// 판정 자체는 test/sub-enc-match.test.js 가 본다. 여기서는 sgn.check 가 그 판정을 실제로 쓰는지,
// 본문(nev.rep)이 nct 대로 만들어지는지, 갱신 경로(resource.update)가 갱신된 속성을 넘기는지를 본다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'mysql';

const posts = [];
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true,
    exports: { post: (nu, xm2mri, body, ri) => posts.push({ nu: nu, sub: ri, sgn: JSON.parse(body)['m2m:sgn'] }) } };

const db = require(M('db'));
db.getConnection = (cb) => cb('200', { fake: true });
db.release = () => {};
const db_sql = require(M('sql_action'));
let SUBS = [];
db_sql.select_subs_by_pi = (c, pi, cb) => setImmediate(() => cb(null, SUBS));

const sgn = require(M('sgn.js'));
const resource = require(M('resource.js'));

function sub(name, enc, nct) {
    return { ri: '/M/p/' + name, nu: '["http://h/' + name + '"]', enc: enc === undefined ? null : JSON.stringify(enc), nct: nct, nec: null, cr: 'C' };
}
function quiet(fn) {
    const l = console.log, e = console.error; console.log = () => {}; console.error = () => {};
    return Promise.resolve().then(fn).finally(() => { console.log = l; console.error = e; });
}
function create_cin(con, cs) {
    return quiet(() => new Promise((resolve) => {
        const request = { headers: { rootnm: 'cin' }, method: 'post', targetObject: { cnt: { ri: '/M/p', ty: '3' } } };
        sgn.check(request, { ri: '/M/p/c-' + con, sri: '4-' + con, pi: '/M/p', spi: '3-p', ty: '4', con: con,
            st: 0, ct: '20261216T100000', lt: '20261216T100000', et: '20291216T000000', cs: String(cs || con.length), cr: 'C' },
            3, () => resolve());
    }));
}
function update_cnt(updated) {
    return quiet(() => new Promise((resolve) => {
        const request = { headers: { rootnm: 'cnt' }, method: 'put', targetObject: { cnt: { ri: '/M/p', ty: '3' } } };
        sgn.check(request, { ri: '/M/p', sri: '3-p', pi: '/M', spi: '5-M', ty: '3', rn: 'p', lbl: ['x'], mni: '10',
            st: '2', ct: '20261216T100000', lt: '20261216T110000', et: '20291216T000000', cr: 'C' }, 1, () => resolve(), updated);
    }));
}
const who = () => posts.map((p) => p.sub).sort();

test('net 으로 거른다 — 없으면 1, 자식 생성(3)은 3 이 있는 구독에만', async () => {
    SUBS = [sub('n3', { net: [3] }, '1'), sub('n1', { net: [1] }, '1'), sub('none', {}, '1'), sub('nul', undefined, '1')];
    posts.length = 0;
    await create_cin('a');
    assert.deepStrictEqual(who(), ['/M/p/n3']);
    posts.length = 0;
    await update_cnt(['lbl', 'lt', 'st']);
    assert.deepStrictEqual(who(), ['/M/p/n1', '/M/p/none'], 'net 이 없는 enc 는 1');
});

test('chty · 조건 · fo 로 거른다', async () => {
    SUBS = [sub('cin', { net: [3], chty: [4] }, '1'), sub('cnt', { net: [3], chty: [3] }, '1'),
            sub('big', { net: [3], sza: 5 }, '1'), sub('small', { net: [3], szb: 5 }, '1'),
            sub('or', { net: [3], fo: 2, sza: 5, cra: '20261216T000000' }, '1')];
    posts.length = 0;
    await create_cin('ab', 2);
    assert.deepStrictEqual(who(), ['/M/p/cin', '/M/p/or', '/M/p/small']);
});

test('atr — 목록의 속성이 갱신됐을 때만', async () => {
    SUBS = [sub('lbl', { net: [1], atr: ['lbl'] }, '1'), sub('et', { net: [1], atr: ['et'] }, '1')];
    posts.length = 0;
    await update_cnt(['lbl', 'lt', 'st']);
    assert.deepStrictEqual(who(), ['/M/p/lbl']);
});

test('nct 1 · 없음 — 리소스 전체', async () => {
    SUBS = [sub('one', { net: [1] }, '1'), sub('null', { net: [1] }, null), sub('empty', { net: [1] }, '')];
    posts.length = 0;
    await update_cnt(['lbl', 'lt', 'st']);
    assert.deepStrictEqual(who(), ['/M/p/empty', '/M/p/null', '/M/p/one'], 'nct 가 없는 구독도 1 로 받는다');
    posts.forEach((p) => {
        assert.deepStrictEqual(Object.keys(p.sgn.nev.rep), ['m2m:cnt']);
        assert.strictEqual(p.sgn.nev.rep['m2m:cnt'].mni, 10, '전체 본문');
        assert.strictEqual(p.sgn.nev.rep['m2m:cnt'].ri, '3-p');
        assert.strictEqual(p.sgn.nev.net, 1);
    });
});

test('nct 2 — 갱신은 갱신된 속성만, 자식 생성은 자식 전체', async () => {
    SUBS = [sub('mod', { net: [1, 3] }, '2')];
    posts.length = 0;
    await update_cnt(['lbl', 'lt', 'st']);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].sgn.nev.rep, { 'm2m:cnt': { lbl: ['x'], lt: '20261216T110000', st: 2 } });
    posts.length = 0;
    await create_cin('abc');
    assert.strictEqual(posts[0].sgn.nev.rep['m2m:cin'].con, 'abc', '자식 생성은 전체');
    assert.strictEqual(posts[0].sgn.nev.rep['m2m:cin'].ri, '4-abc');
    assert.strictEqual(posts[0].sgn.nev.net, 3);
});

test('nct 3 — 리소스의 URI(구조 경로, 앞 / 없이)', async () => {
    SUBS = [sub('uri', { net: [1, 3] }, '3')];
    posts.length = 0;
    await create_cin('u');
    assert.deepStrictEqual(posts[0].sgn.nev.rep, { 'm2m:uri': 'M/p/c-u' });
    posts.length = 0;
    await update_cnt(['lbl']);
    assert.deepStrictEqual(posts[0].sgn.nev.rep, { 'm2m:uri': 'M/p' });
});

test('nct 4 · 모르는 값 — 보내지 않는다', async () => {
    SUBS = [sub('four', { net: [1, 6] }, '4'), sub('junk', { net: [1] }, 'abc'), sub('ok', { net: [1] }, '1')];
    posts.length = 0;
    await update_cnt(['lbl']);
    assert.deepStrictEqual(who(), ['/M/p/ok']);
});

test('갱신 경로가 갱신된 속성을 sgn.check 에 넘긴다', async () => {
    const saved = { up: db_sql.update_cnt, check: sgn.check, audit: global.acp_audit };
    let seen = null;
    db_sql.update_cnt = (conn, obj, cb) => cb(null, {});
    sgn.check = (r, o, n, cb, updated) => { seen = { n: n, updated: updated }; cb('200'); };
    global.acp_audit = 'off';
    try {
        const request = { ty: '3', url: '/Mobius/ae/c', method: 'PUT', query: {},
            bodyObj: { cnt: { lbl: ['k'] } },
            headers: { rootnm: 'cnt', 'x-m2m-origin': 'Sponde' },
            targetObject: { cnt: { ri: '/Mobius/ae/c', ty: '3', st: '0', ct: '20260101T000000', lt: '20260101T000000',
                et: '20290101T000000', cr: 'Ctest', mni: '5', mbs: '100', cni: 0, cbs: 0, lbl: ['k'] } },
            db_connection: {} };
        const code = await new Promise((resolve) => resource.update(request, {}, (c) => resolve(c)));
        assert.strictEqual(code, null, '갱신이 실패했다: ' + code);
        assert.strictEqual(seen.n, 1);
        assert.deepStrictEqual(seen.updated.sort(), ['lbl', 'lt', 'st'], '요청한 lbl(값이 같아도)과 CSE 가 바꾼 lt·st');
    }
    finally { db_sql.update_cnt = saved.up; sgn.check = saved.check; global.acp_audit = saved.audit; }
});
