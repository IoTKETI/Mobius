'use strict';
// 그룹 멤버 타입 검사 (Release 3 맞추기 6단계, 2026-12-18).
//
// TS-0001 10.2.7.2·10.2.7.4: mt 가 mixed(0)가 아니면 멤버마다 리소스 타입이 mt 와 같은지 본다.
// 멤버가 '/fopt' 로 끝나면 하위 그룹이고, 그 그룹의 mt 를 본다(속성 표 — "sub-groups 안의 멤버까지
// 같은 타입이면 그 타입"). 어긋난 멤버가 있으면 csy 대로:
//   1 ABANDON_MEMBER(기본) 그 멤버를 뺀다 · 2 ABANDON_GROUP 4110 으로 거절 · 3 SET_MIXED mt 를 0 으로.
// 검증을 마치면 mtv 는 true. 멤버를 가진 CSE 에 닿지 못하면(응답 없음·알 수 없는 CSE) 그 멤버는
// 남기고 mtv 를 false 로 둔다. 멤버를 가진 CSE 가 권한이 없다고(4103) 답하면 csy 와 상관없이 5105 로
// 거절한다(TS-0004 7.4.13.2.1 의 1항 · 7.4.13.2.3, ATS GMG_CRE_002 · GMG_UPD_001).
//
// ATS(IN 프로파일) — GMG_CRE_004·005·006·007, GMG_UPD_003·004·005·006 의 기대값을 그대로 옮겼다.
//   CRE_005·UPD_004(SET_MIXED): mt 0, mtv true · CRE_006·UPD_005(ABANDON_MEMBER): 컨테이너만 남고 mtv true
//   CRE_007·UPD_006(ABANDON_GROUP): 4110 — 멤버는 mixed 하위 그룹(‘/fopt’ 없이)과 컨테이너

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-grp-mt-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';
global.outbound_timeout_ms = 3000;

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, db_sql = null, grp = null, resource = null, reason = null, remote = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

// 원격 CSE 대역 — 경로마다 [HTTP 상태, 본문, X-M2M-RSC]. 받은 경로를 asked 에 쌓는다
const asked = [];
const REMOTE = {
    '/rcse/c9': [200, { 'm2m:cnt': { ty: 3, rn: 'c9' } }],
    '/rcse/a9': [200, { 'm2m:ae': { ty: 2, rn: 'a9' } }],
    '/rcse/g9': [200, { 'm2m:grp': { ty: 9, rn: 'g9', mt: 3 } }],
    '/rcse/gone': [404, { 'm2m:dbg': 'resource does not exist' }],
    '/rcse/boom': [500, { 'm2m:dbg': 'internal' }],
    '/rcse/deny': [403, { 'm2m:dbg': 'ACCESS DENIED' }, '4103'],
    '/rcse/deny-norsc': [403, { 'm2m:dbg': 'forbidden' }],
    '/rcse/sec': [403, { 'm2m:dbg': 'security association required' }, '4107']
};

test.before(async () => {
    wipe();
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    resource = require(M('resource.js'));
    grp = require(M('grp.js'));
    reason = require(M('reason.js'));
    const quiet = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    } finally { console.log = quiet; }

    remote = http.createServer((req, res) => {
        asked.push(req.url.split('?')[0]);
        const a = REMOTE[req.url.split('?')[0]] || [404, {}];
        res.writeHead(a[0], Object.assign({ 'Content-Type': 'application/json' }, a[2] ? { 'X-M2M-RSC': a[2] } : {}));
        res.end(JSON.stringify(a[1]));
    });
    await new Promise((r) => remote.listen(0, '127.0.0.1', r));

    const look = (ri, pi, ty, rn, sri) => raw('insert into lookup (ri, pi, ty, ct, st, rn, lt, et, sri, acpi) values (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
        [ri, pi, ty, '20261218T000000', rn, '20261218T000000', '20991231T235959', sri || ('sri-' + rn), '[]']);
    const group = (ri, mt) => raw('insert into grp (ri, cr, mt, cnm, mnm, mid, macp, mtv, csy, gn) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [ri, 'Cx', String(mt), '0', '10', '[]', '[]', 'true', '1', '']);
    await look('/Mobius/ae', '/Mobius', 2, 'ae');
    await look('/Mobius/ae/c1', '/Mobius/ae', 3, 'c1');
    await look('/Mobius/ae/c2', '/Mobius/ae', 3, 'c2', '3-c2short');
    await look('/Mobius/ae/g3', '/Mobius/ae', 9, 'g3');
    await look('/Mobius/ae/gm', '/Mobius/ae', 9, 'gm');
    await group('/Mobius/ae/g3', 3);
    await group('/Mobius/ae/gm', 0);
    // 원격 CSE 하나 — update_route 가 csr 의 poa 로 'rcse' 를 찾는다
    await look('/Mobius/rcse', '/Mobius', 16, 'rcse');
    await raw('insert into csr (ri, cst, poa, cb, csi, mei, tri, rr, nl) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ['/Mobius/rcse', '1', JSON.stringify(['http://127.0.0.1:' + remote.address().port]), '/rcse', '/rcse-id', '', '', 'true', '']);
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => remote.close(r));
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

// ── 생성(build_grp) ──────────────────────────────────────────────────────

function create(body) {
    return new Promise(function (resolve) {
        const request = { rootnm: 'grp', fr: 'Cowner', db_connection: conn };
        const resource_Obj = { grp: {} };
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 8000);
        grp.build_grp(request, resource_Obj, { grp: Object.assign({ mnm: '10' }, body) }, function (code) {
            clearTimeout(timer);
            resolve({ code: code, grp: request.resourceObj && request.resourceObj.grp });
        });
    });
}

const C1 = 'Mobius/ae/c1';
const GM = 'Mobius/ae/gm';

test('4110 은 400-34 다 — GROUP_MEMBER_TYPE_INCONSISTENT', function () {
    const c = reason.get('400-34').code;
    assert.strictEqual(c.rsc, '4110');
    assert.strictEqual(c.http, 400);
});

test('모든 멤버가 mt 와 같으면 그대로 두고 mtv true — 구조 주소·sri·SP 상대 주소 모두 (GMG_CRE_004)', async function () {
    const r = await create({ mt: 3, mid: [C1, '3-c2short', '/Mobius2/Mobius/ae/c2'] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, [C1, '3-c2short', '/Mobius2/Mobius/ae/c2']);
    assert.strictEqual(r.grp.cnm, '3');
    assert.strictEqual(String(r.grp.mtv), 'true');
    assert.strictEqual(String(r.grp.mt), '3');
});

test('ABANDON_GROUP(2) — mixed 하위 그룹을 ‘/fopt’ 없이 넣으면 4110 (GMG_CRE_007)', async function () {
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: [GM, C1] })).code, '400-34');
});

test('ABANDON_MEMBER(1) — 어긋난 멤버만 빼고 mtv true, cnm 도 줄어든다 (GMG_CRE_006)', async function () {
    const r = await create({ mt: 3, csy: 1, mid: [GM, C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, [C1]);
    assert.strictEqual(r.grp.cnm, '1');
    assert.strictEqual(String(r.grp.mtv), 'true');
});

test('csy 를 안 주면 ABANDON_MEMBER 다', async function () {
    const r = await create({ mt: 3, mid: ['Mobius/ae', C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, [C1]);
    assert.strictEqual(String(r.grp.csy), '1');
});

test('SET_MIXED(3) — mt 를 0(mixed)으로 바꾸고 mtv true, 멤버는 그대로 (GMG_CRE_005)', async function () {
    const r = await create({ mt: 2, csy: 3, mid: [C1] });
    assert.strictEqual(r.code, '200');
    assert.strictEqual(String(r.grp.mt), '0');
    assert.strictEqual(String(r.grp.mtv), 'true');
    assert.deepStrictEqual(r.grp.mid, [C1]);
});

test('‘/fopt’ 로 끝나는 멤버는 하위 그룹이다 — 그 그룹의 mt 가 같으면 맞고 다르면 어긋난다', async function () {
    const ok = await create({ mt: 3, csy: 2, mid: ['Mobius/ae/g3/fopt', C1] });
    assert.strictEqual(ok.code, '200');
    assert.strictEqual(String(ok.grp.mtv), 'true');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: [GM + '/fopt'] })).code, '400-34', 'mixed 하위 그룹');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: [C1 + '/fopt'] })).code, '400-34', '그룹이 아닌 것에 /fopt');
    assert.strictEqual((await create({ mt: 9, csy: 2, mid: [GM] })).code, '200', '‘/fopt’ 가 없으면 그룹 자신(타입 9)이다');
});

test('이 CSE 에 없는 멤버는 mt 와 맞지 않는다 — ABANDON_GROUP 이면 4110, ABANDON_MEMBER 면 빠진다', async function () {
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['Mobius/ae/nope'] })).code, '400-34');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['3-nosuchsri'] })).code, '400-34',
        '풀리지 않는 sri 는 이 CSE 에서 찾았는데 없는 것이다 — 원격(판정 못함)으로 보면 안 된다');
    const r = await create({ mt: 3, csy: 1, mid: ['Mobius/ae/nope', C1] });
    assert.deepStrictEqual(r.grp.mid, [C1]);
});

test('빈 멤버 목록은 검증할 것이 없다 — ABANDON_GROUP 이어도 생성되고 mtv true', async function () {
    const r = await create({ mt: 3, csy: 2, mid: [] });
    assert.strictEqual(r.code, '200');
    assert.strictEqual(String(r.grp.mtv), 'true');
});

test('mt 가 0(mixed)이면 검사하지 않는다 — mtv false, 멤버는 그대로 (배포 그룹 5개가 모두 이것)', async function () {
    const r = await create({ mt: 0, csy: 2, mid: ['Mobius/ae/nope', C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, ['Mobius/ae/nope', C1]);
    assert.strictEqual(String(r.grp.mtv), 'false');
});

test('원격 멤버 — 받은 타입으로 판정하고, 404 는 어긋남, 닿지 못하면 남기고 mtv false', async function () {
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['/rcse/c9', C1] })).code, '200');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['/rcse/a9'] })).code, '400-34', '원격 AE');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['/rcse/gone'] })).code, '400-34', '원격 404');
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['/rcse/g9/fopt'] })).code, '200', '원격 하위 그룹(mt 3)');

    const u = await create({ mt: 3, csy: 2, mid: ['/rcse/boom', C1] });
    assert.strictEqual(u.code, '200', '500 을 준 CSE 는 판정하지 못한 것이다');
    assert.deepStrictEqual(u.grp.mid, ['/rcse/boom', C1]);
    assert.strictEqual(String(u.grp.mtv), 'false');

    const n = await create({ mt: 3, csy: 1, mid: ['/nocse/x', C1] });
    assert.deepStrictEqual(n.grp.mid, ['/nocse/x', C1], '모르는 CSE 의 멤버는 빼지 않는다');
    assert.strictEqual(String(n.grp.mtv), 'false');
});

test('물어볼 수 없는 원격 멤버(이름이 한글)는 판정하지 못한 것이다 — 남기고 mtv false', async function () {
    const r = await create({ mt: 3, csy: 2, mid: ['/rcse/한글', C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, ['/rcse/한글', C1]);
    assert.strictEqual(String(r.grp.mtv), 'false');
});

test('5105 RECEIVER_HAS_NO_PRIVILEGE 는 HTTP 403 이다 — 사유 403-10', function () {
    const c = reason.get('403-10').code;
    assert.strictEqual(c.name, 'RECEIVER_HAS_NO_PRIVILEGE');
    assert.strictEqual(c.rsc, '5105');
    assert.strictEqual(c.http, 403);
});

test('원격 멤버를 읽을 권한이 없으면(4103) csy 와 상관없이 5105 로 거절한다 (GMG_CRE_002)', async function () {
    for (const csy of [1, 2, 3]) {
        assert.strictEqual((await create({ mt: 3, csy: csy, mid: ['/rcse/deny', C1] })).code, '403-10', 'csy ' + csy);
    }
    assert.strictEqual((await create({ mt: 3, mid: ['/rcse/deny/fopt'] })).code, '403-10', '원격 하위 그룹(2항)');
    assert.strictEqual((await create({ mt: 3, mid: ['/rcse/deny-norsc'] })).code, '403-10', 'X-M2M-RSC 가 없으면 HTTP 403 으로 본다');
});

test('권한 없는 멤버가 있으면 타입이 어긋난 멤버가 같이 있어도 5105 다 — 나머지 원격 멤버는 묻지 않는다', async function () {
    asked.length = 0;
    assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['Mobius/ae', '/rcse/deny', '/rcse/c9'] })).code, '403-10');
    assert.deepStrictEqual(asked, ['/rcse/deny']);
});

test('권한 말고 다른 403(4107)은 판정하지 못한 것이다 — 멤버를 남기고 mtv false', async function () {
    const r = await create({ mt: 3, csy: 2, mid: ['/rcse/sec', C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, ['/rcse/sec', C1]);
    assert.strictEqual(String(r.grp.mtv), 'false');
});

test('mt 가 0(mixed)이면 원격 멤버를 묻지 않아 5105 도 없다', async function () {
    asked.length = 0;
    assert.strictEqual((await create({ mt: 0, mid: ['/rcse/deny'] })).code, '200');
    assert.deepStrictEqual(asked, []);
});

test('DB 실패는 500-1 로 흘려보낸다 — 매달리지 않는다 (sri 풀기 · 타입 조회 · csr 조회)', async function () {
    const keep = { a: db_sql.get_ri_sri_in, b: db_sql.select_member_types, c: db_sql.select_csr_like };
    const fail = function () { const cb = arguments[arguments.length - 1]; cb(true, { message: '심은 실패' }); };
    const quiet = console.error; console.error = () => {};
    try {
        db_sql.get_ri_sri_in = fail;
        assert.strictEqual((await create({ mt: 3, csy: 2, mid: [C1] })).code, '500-1', 'sri 풀기');
        db_sql.get_ri_sri_in = keep.a;
        db_sql.select_member_types = fail;
        assert.strictEqual((await create({ mt: 3, csy: 2, mid: [C1] })).code, '500-1', '타입 조회');
        db_sql.select_member_types = keep.b;
        db_sql.select_csr_like = fail;
        assert.strictEqual((await create({ mt: 3, csy: 2, mid: ['/rcse/c9'] })).code, '500-1', 'csr 조회');
    } finally {
        Object.assign(db_sql, { get_ri_sri_in: keep.a, select_member_types: keep.b, select_csr_like: keep.c });
        console.error = quiet;
    }
});

test('원격 CSE 를 묻지 않는 그룹은 csr 도 읽지 않는다', async function () {
    const keep = db_sql.select_csr_like;
    let n = 0;
    db_sql.select_csr_like = function () { n++; return keep.apply(this, arguments); };
    try {
        await create({ mt: 3, csy: 2, mid: [C1, '3-c2short'] });
        assert.strictEqual(n, 0);
    } finally { db_sql.select_csr_like = keep; }
});

// ── 갱신(update_resource) ────────────────────────────────────────────────

function update(stored, body) {
    const row = Object.assign({ ri: '/Mobius/ae/g', pi: '/Mobius/ae', ty: 9, rn: 'g', ct: '20261218T000000', lt: '20261218T000000',
        et: '20291218T000000', st: '0', acpi: [], lbl: [], at: [], aa: [], sri: '9-g', cr: 'Cowner',
        mt: '3', csy: '1', mid: [C1], mnm: '10', cnm: '1', mtv: 'true', macp: [], gn: '' }, stored);
    const request = { ty: 9, to: '/Mobius/ae/g', rootnm: 'grp', fr: 'Cowner',
        pc: { grp: body }, targetObject: { 'm2m:grp': row }, db_connection: conn };
    return new Promise(function (resolve) {
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 8000);
        resource._update_resource(request, (c) => {
            clearTimeout(timer);
            resolve({ code: c, grp: request.resourceObj && request.resourceObj.grp });
        });
    });
}

test('갱신 ABANDON_GROUP(2) — 어긋난 멤버를 넣으면 4110 (GMG_UPD_006)', async function () {
    assert.strictEqual((await update({ csy: '2' }, { mid: [GM, C1] })).code, '400-34');
});

test('갱신 — 원격 멤버를 읽을 권한이 없으면 5105, 그룹은 바뀌지 않는다 (GMG_UPD_001)', async function () {
    const r = await update({ csy: '1' }, { mid: ['/rcse/deny'] });
    assert.strictEqual(r.code, '403-10');
    assert.strictEqual(r.grp, undefined, '저장할 리소스를 세우지 않는다');
});

test('갱신 ABANDON_MEMBER(1) — 어긋난 멤버만 빼고 mtv true, cnm 을 다시 센다 (GMG_UPD_005)', async function () {
    const r = await update({ csy: '1' }, { mid: [GM, C1] });
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.grp.mid, [C1]);
    assert.strictEqual(r.grp.cnm, '1');
    assert.strictEqual(String(r.grp.mtv), 'true');
});

test('갱신 SET_MIXED(3) — mt 0, mtv true (GMG_UPD_004)', async function () {
    const r = await update({ csy: '3' }, { mid: [C1, GM] });
    assert.strictEqual(r.code, '200');
    assert.strictEqual(String(r.grp.mt), '0');
    assert.strictEqual(String(r.grp.mtv), 'true');
    assert.deepStrictEqual(r.grp.mid, [C1, GM]);
});

test('갱신 — 모두 맞으면 mtv true 이고 cnm 은 새 목록의 길이다 (GMG_UPD_003)', async function () {
    const r = await update({ csy: '2' }, { mid: [C1, '3-c2short'] });
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.grp.cnm, '2');
    assert.strictEqual(String(r.grp.mtv), 'true');
});

test('갱신 — mid 를 안 바꾸거나 mt 가 0 이면 검사하지 않는다', async function () {
    const a = await update({ csy: '2', mid: [GM] }, { gn: 'x' });
    assert.strictEqual(a.code, '200', '저장된 멤버는 다시 보지 않는다');
    const b = await update({ mt: '0', csy: '2', mtv: 'false' }, { mid: ['Mobius/ae/nope'] });
    assert.strictEqual(b.code, '200');
    assert.strictEqual(String(b.grp.mtv), 'false');
    assert.strictEqual(b.grp.cnm, '1');
});

// TS-0004 7.4.13.2.3 — 갱신 뒤 멤버 수가 mnm 을 넘으면 MAX_NUMBER_OF_MEMBER_EXCEEDED(6010). 생성은 grp.build_grp 가 본다.
test('갱신 — mid 가 mnm 을 넘거나 mnm 을 멤버 수보다 줄이면 400-33(6010) (GMG_UPD_007 · 008)', async function () {
    assert.strictEqual((await update({ mt: '0', mnm: '2', mid: [C1, '3-c2short'], cnm: '2' },
        { mid: [C1, '3-c2short', 'Mobius/ae/c3'] })).code, '400-33', 'mid 셋, mnm 2');
    assert.strictEqual((await update({ mt: '0', mnm: '2', mid: [C1, '3-c2short'], cnm: '2' }, { mnm: 1 })).code,
        '400-33', '멤버 둘, mnm 1');
    const ok = await update({ mt: '0', mnm: '2', mid: [C1, '3-c2short'], cnm: '2' }, { mnm: 2 });
    assert.strictEqual(ok.code, '200', '같으면 된다');
});

test('update_grp 는 mt · cnm · mtv 를 쓴다 — 갱신이 바꾼 값이 저장된다', async function () {
    await raw('insert into lookup (ri, pi, ty, ct, st, rn, lt, et, sri, acpi) values (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
        ['/Mobius/ae/gu', '/Mobius/ae', 9, '20261218T000000', 'gu', '20261218T000000', '20991231T235959', '9-gu', '[]']);
    await raw('insert into grp (ri, cr, mt, cnm, mnm, mid, macp, mtv, csy, gn) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ['/Mobius/ae/gu', 'Cx', '3', '2', '10', JSON.stringify([C1, GM]), '[]', 'false', '3', '']);
    const obj = { ri: '/Mobius/ae/gu', pi: '/Mobius/ae', ty: 9, rn: 'gu', ct: '20261218T000000', lt: '20261218T000001',
        et: '20991231T235959', st: '1', acpi: [], lbl: [], at: [], aa: [], sri: '9-gu', cr: 'Cx',
        mt: '0', cnm: '1', mnm: '10', mid: [C1], macp: [], mtv: true, csy: '3', gn: '' };
    await p((cb) => db_sql.update_grp(conn, obj, cb));
    const rows = await raw('select mt, cnm, mtv, mid from grp where ri = ?', ['/Mobius/ae/gu']);
    assert.deepStrictEqual({ mt: rows[0].mt, cnm: rows[0].cnm, mtv: rows[0].mtv, mid: JSON.parse(rows[0].mid) },
        { mt: '0', cnm: '1', mtv: 'true', mid: [C1] }, '불리언 true 도 문자열 true 로 저장해야 한다');
});
