'use strict';
// multimediaSession(mms)을 Release 3 모양으로 (2026-12-15, 사용자 결정 E5 "46으로 옮기기").
//
// TS-0004 V3 7.4.56 · 6.3.4.2.59 · 6.3.5.63, 형은 ATS 의 OneM2M_Types.ttcn(Release 3):
//   리소스 타입 46 (Mobius 는 27 로 두고 있었다 — 27 은 규격에 없는 번호다)
//   sessionOriginatorID   soi  생성 필수 · 갱신 불가   m2m:ID
//   offeredSessionDescr.  osd  생성 필수 · 갱신 선택   m2m:sessionDescriptions (SDP 문자열 1..n)
//   acceptedSessionDescr. asd  생성 불가 · 갱신 선택   m2m:sessionDescriptions
//   sessionState          sst  생성 불가 · 갱신 선택   1 OFFLINE(기본) · 2 ONLINE
// 옛 Mobius 의 sid·soid·stid 는 규격에 없다. sst 는 문자열 'OFFLINE' 이었다.
//
// 갱신 규칙(7.4.56.2.3): sst 가 ONLINE 이면, sst 를 OFFLINE 으로 바꾸지 않는 갱신이 osd·asd 를
// 바꾸려 할 때 5215 SESSION_IS_ONLINE 으로 거절한다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-mms-r3-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));
const shape = require(M('shape.js'));
const responder = require(M('responder.js'));
const reason = require(M('reason.js'));
const numeric_attrs = require(M('numeric_attrs.js'));
const attr_defaults = require(M('attr_defaults.js'));
const name_limits = require(M('name_limits.js'));

const code = (f) => fs.readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ').split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');

// ── 타입 번호 ────────────────────────────────────────────────────────────

test('mms 는 타입 46 이다 — ty_list · 응답 루트 표 · 생성·빌드·갱신 분기', function () {
    assert.ok(global.ty_list.indexOf('46') >= 0, 'ty_list 에 46 이 없다');
    assert.strictEqual(global.ty_list.indexOf('27'), -1, 'ty_list 에 27 이 남았다');
    assert.strictEqual(shape.typeRsrc['46'], 'mms');
    assert.strictEqual(shape.typeRsrc['27'], undefined, 'typeRsrc 에 27 이 남았다');
    const src = code(M('resource.js'));
    // 생성 · 갱신의 쓰기는 타입별 표(type_writers.js)에 있다(2026-12-24)
    const tw = code(M('type_writers.js'));
    assert.match(tw, /'46': insert\('insert_mms'\)/, '생성 표');
    assert.match(tw, /'46': update\('update_mms'\)/, '갱신 표');
    assert.match(src, /case '46':\s*\n\s*mms\.build_mms/);
    assert.doesNotMatch(src, /'27'/);
    assert.doesNotMatch(tw, /'27'/);
});

test('부모-자식 표 — mms 는 ae·csr 아래, sub 는 mms(46) 아래에 만든다', function () {
    // 표는 app.js 의 사슬에서 mobius/child_types.js 로 옮겼다(4단계, 2026-12-16 — test/child-types.test.js)
    const child_types = require(M('child_types.js'));
    assert.deepStrictEqual([2, 16, 5, 3].map((p) => child_types.allowed(46, p)), [true, true, false, false]);
    assert.strictEqual(child_types.allowed(23, 46), true);
    assert.strictEqual(child_types.allowed(27, 2), false);
    assert.strictEqual(child_types.allowed(23, 27), false);
    assert.doesNotMatch(app_source.files().map((f) => code(path.join(ROOT, f))).join('\n'), /ty == 27\b/);
});

// ── 속성 ─────────────────────────────────────────────────────────────────

test('속성 표 — soi·osd 필수, asd·sst 는 생성 불가, soi 는 갱신 불가, sid·soid·stid 는 없다', function () {
    assert.deepStrictEqual(global.create_m_attr_list.mms.slice().sort(), ['osd', 'soi']);
    // daci 는 Release 3 맞추기 2단계(migrations/024)가 acpi 를 가진 모든 타입에 더했다
    assert.deepStrictEqual(global.create_opt_attr_list.mms.slice().sort(), ['aa', 'acpi', 'at', 'daci', 'et', 'lbl', 'rn']);
    assert.ok(global.update_np_attr_list.mms.indexOf('soi') >= 0);
    assert.deepStrictEqual(global.update_m_attr_list.mms, []);
    assert.deepStrictEqual(global.update_opt_attr_list.mms.slice().sort(), ['aa', 'acpi', 'asd', 'at', 'daci', 'et', 'lbl', 'osd', 'sst']);
    const all = [].concat(global.create_m_attr_list.mms, global.create_opt_attr_list.mms,
        global.update_np_attr_list.mms, global.update_opt_attr_list.mms);
    ['sid', 'soid', 'stid'].forEach((a) => assert.strictEqual(all.indexOf(a), -1, a + ' 가 남았다'));
    // 생성 불가 목록(create_np_attr_list)은 resource.js 안의 지역 변수다 — 소스로 본다
    const np = /create_np_attr_list\.mms\s*=\s*\[([^\]]*)\]/.exec(code(M('resource.js')));
    assert.ok(np, 'create_np_attr_list.mms 를 못 찾았다');
    const np_list = np[1].split(',').map((s) => s.trim().replace(/'/g, ''));
    ['asd', 'sst'].forEach((a) => assert.ok(np_list.indexOf(a) >= 0, a + ' 가 생성 불가 목록에 없다'));
    ['sid', 'soid', 'stid'].forEach((a) => assert.strictEqual(np_list.indexOf(a), -1, a + ' 가 남았다'));
});

function create(body) {
    return new Promise(function (resolve) {
        const request = { ty: '46', url: '/Mobius/a', method: 'POST', bodyObj: { mms: body },
            headers: { rootnm: 'mms', 'x-m2m-origin': 'Ca' }, targetObject: { 'm2m:ae': { sri: 'x' } } };
        const timer = setTimeout(() => resolve('콜백 없음'), 2000);
        try { resource.create(request, {}, (c) => { clearTimeout(timer); resolve(c); }); }
        catch (e) { clearTimeout(timer); resolve('던짐: ' + e.message); }
    });
}

test('생성 본문의 asd·sst 는 400-22, soi·osd 가 없으면 400-26', async function () {
    assert.strictEqual(await create({ soi: 'Ca', osd: ['v=0'], asd: ['v=0'] }), '400-22');
    assert.strictEqual(await create({ soi: 'Ca', osd: ['v=0'], sst: '2' }), '400-22');
    assert.strictEqual(await create({ osd: ['v=0'] }), '400-26');
    assert.strictEqual(await create({ soi: 'Ca' }), '400-26');
});

test('build_mms — soi·osd 는 받은 대로, asd 는 빈 목록, sst 는 1(OFFLINE)', function () {
    const mms = require(M('mms.js'));
    const request = { headers: { rootnm: 'mms', 'x-m2m-origin': 'Cmms' } };
    const resource_Obj = { mms: {} };
    let c = null;
    mms.build_mms(request, {}, resource_Obj, { mms: { soi: 'Cmms', osd: ['v=0\r\no=- 1 1 IN IP4 10.0.0.1'] } }, (x) => { c = x; });
    assert.strictEqual(c, '200');
    const o = request.resourceObj.mms;
    assert.strictEqual(o.soi, 'Cmms');
    assert.deepStrictEqual(o.osd, ['v=0\r\no=- 1 1 IN IP4 10.0.0.1']);
    assert.deepStrictEqual(o.asd, []);
    assert.strictEqual(String(o.sst), '1');
    assert.strictEqual(o.cr, 'Cmms');
    ['sid', 'soid', 'stid'].forEach((a) => assert.ok(!(a in o), a + ' 를 채웠다'));
    assert.strictEqual(String(attr_defaults.of('mms', 'sst')), '1');
    assert.deepStrictEqual(attr_defaults.of('mms', 'asd'), []);
});

test('sst 는 숫자 속성이다 — "ONLINE" 같은 문자열은 400-73', function () {
    assert.strictEqual(numeric_attrs.check('mms', { sst: 'ONLINE' }), '400-73');
    assert.strictEqual(numeric_attrs.check('mms', { sst: '2' }), null);
});

test('soi 는 저장 폭(200)을 넘으면 400-74 다', function () {
    assert.strictEqual(name_limits.check_stored('mms', { soi: 'C' + 'x'.repeat(199) }), null);
    assert.strictEqual(name_limits.check_stored('mms', { soi: 'C' + 'x'.repeat(200) }), '400-74');
});

test('읽을 때 osd·asd 는 목록으로 풀고, 응답의 sst 는 숫자다', function () {
    const row = { ri: '/Mobius/a/m', ty: 46, soi: 'Ca', osd: '["v=0"]', asd: '', sst: '2' };
    global.makeObject(row);
    assert.deepStrictEqual(row.osd, ['v=0']);
    assert.deepStrictEqual(row.asd, []);
    const body = { 'm2m:mms': Object.assign({}, row) };
    responder.typeCheckforJson(body);
    assert.strictEqual(body['m2m:mms'].sst, 2);
    assert.deepStrictEqual(body['m2m:mms'].osd, ['v=0']);
    assert.ok(!('asd' in body['m2m:mms']), '빈 asd(선택)는 응답에서 빠진다');
});

// ── 갱신 규칙 5215 ───────────────────────────────────────────────────────

test('5215 SESSION_IS_ONLINE 은 HTTP 403 이다', function () {
    const c = reason.get('403-8').code;
    assert.strictEqual(c.rsc, '5215');
    assert.strictEqual(c.http, 403);
    assert.strictEqual(c.name, 'SESSION_IS_ONLINE');
});

function update(stored_sst, body) {
    const stored = { ri: '/Mobius/a/m', pi: '/Mobius/a', ty: 46, rn: 'm', ct: '20261215T000000', lt: '20261215T000000',
        et: '20291215T000000', st: '0', acpi: [], lbl: [], at: [], aa: [], sri: '46-x', soi: 'Ca',
        osd: ['v=0'], asd: [], sst: stored_sst, cr: 'Ca' };
    const request = { ty: 46, method: 'PUT', url: '/Mobius/a/m', headers: { rootnm: 'mms', 'x-m2m-origin': 'Ca' },
        bodyObj: { mms: body }, targetObject: { 'm2m:mms': stored } };
    let got = '콜백 없음';
    resource._update_resource(request, {}, (c) => { got = c; });
    return got;
}

test('ONLINE 인 세션의 osd·asd 를 바꾸면 403-8, OFFLINE 으로 함께 바꾸면 통과', function () {
    assert.strictEqual(update('2', { osd: ['v=1'] }), '403-8');
    assert.strictEqual(update('2', { asd: ['v=1'] }), '403-8');
    assert.strictEqual(update('2', { asd: ['v=1'], sst: '2' }), '403-8');
    assert.strictEqual(update('2', { osd: ['v=1'], sst: '1' }), '200');
    assert.strictEqual(update('2', { osd: ['v=1'], sst: null }), '200', 'sst:null 은 기본값 OFFLINE 으로 돌아간다');
    assert.strictEqual(update('2', { lbl: ['x'] }), '200', 'osd·asd 를 안 건드리면 막지 않는다');
    assert.strictEqual(update('1', { osd: ['v=1'], sst: '2' }), '200', 'OFFLINE 이면 막지 않는다');
});

test('soi 는 갱신할 수 없다 — 400-22', function () {
    assert.strictEqual(update('1', { soi: 'Cb' }), '400-22');
});

// ── 스키마와 마이그레이션 023 (실제 SQLite) ──────────────────────────────

function cleanup() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

function open_sqlite() {
    const db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { console.log = quiet; return reject(new Error('connect ' + r)); }
            db.getConnection((c, conn) => {
                console.log = quiet;
                if (c !== '200') { return reject(new Error('getConnection ' + c)); }
                resolve({ db, conn });
            });
        });
    });
}

const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));

test('새 설치(두 스키마)의 mms 표는 ri soi asd osd sst cr 이다', function () {
    const my = fs.readFileSync(M('db/mobiusdb.sql'), 'utf8');
    const t = /CREATE TABLE `mms` \(([\s\S]*?)\n\)/.exec(my)[1];
    assert.deepStrictEqual(t.split('\n').map((l) => (/^\s*`(\w+)`/.exec(l) || [])[1]).filter(Boolean),
        ['ri', 'soi', 'asd', 'osd', 'sst', 'cr']);
    assert.match(t, /`soi` varchar\(200\) CHARACTER SET utf8 COLLATE utf8_bin/);
    assert.match(t, /`asd` text/);
    assert.match(t, /`osd` text/);
    const lite = fs.readFileSync(M('db/mobiusdb_sqlite.sql'), 'utf8');
    const s = /CREATE TABLE IF NOT EXISTS mms \(([\s\S]*?)\n\);/.exec(lite)[1];
    assert.deepStrictEqual(s.split('\n').map((l) => (/^\s*([a-z]\w*)\s+TEXT/.exec(l) || [])[1]).filter(Boolean),
        ['ri', 'soi', 'asd', 'osd', 'sst', 'cr']);
});

test('옛 모양에 023 — ty 27→46, soid→soi, sid·stid 제거, sst·osd·asd 를 새 모양으로, 두 번째는 이력만', async () => {
    cleanup();
    const f = await open_sqlite();
    const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
    try {
        // 새 DB 는 023 이 된 모양이다 — 옛 모양으로 되돌린다
        await raw('DROP TABLE mms');
        await raw('CREATE TABLE mms (ri TEXT PRIMARY KEY, sid TEXT, soid TEXT, stid TEXT, asd TEXT, osd TEXT, sst TEXT, cr TEXT,' +
            ' FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE)');
        const lk = (ri, ty) => raw('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri, spi) values (?,?,?,?,?,?,?,?,?,?)',
            ['/Mobius/a', ri, ty, '20261215T000000', 0, ri.split('/').pop(), '20261215T000000', '20291215T000000', ty + '-' + ri.length + ri.split('/').pop(), '2-a']);
        await lk('/Mobius/a/m1', 27);
        await lk('/Mobius/a/m2', 27);
        await lk('/Mobius/a/c1', 3);
        await raw("insert into mms values ('/Mobius/a/m1', '27-s1', 'Ca', 't', '60', '', 'ONLINE', 'Ca')");
        await raw("insert into mms values ('/Mobius/a/m2', '27-s2', 'Cb', '', '', 'v=0', 'OFFLINE', 'Cb')");

        const mig = require(path.join(ROOT, 'migrations', '023-mms-release3.js'));
        assert.strictEqual(mig.autoApply, undefined, '표를 다시 만들고 lookup 을 고치는 마이그레이션이다 — 손으로 적용한다');
        const c = { db: f.db, conn: f.conn, backend: 'sqlite' };
        assert.match(String(await p((cb) => mig.inspect(c, cb))), /mms 2행/);
        const quiet = console.log; console.log = () => {};
        try { await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }

        const cols = (await raw("select name from pragma_table_info('mms')")).map((r) => r.name);
        assert.deepStrictEqual(cols, ['ri', 'soi', 'asd', 'osd', 'sst', 'cr']);
        const rows = await raw('select ri, soi, asd, osd, sst from mms order by ri');
        assert.deepStrictEqual(rows.map((r) => [r.soi, r.asd, r.osd, r.sst]), [
            ['Ca', '["60"]', '[]', '2'],
            ['Cb', '[]', '["v=0"]', '1']
        ]);
        const tys = await raw('select ri, ty from lookup order by ri');
        assert.deepStrictEqual(tys.map((r) => [r.ri, Number(r.ty)]),
            [['/Mobius/a/c1', 3], ['/Mobius/a/m1', 46], ['/Mobius/a/m2', 46]]);

        assert.match(String(await p((cb) => mig.inspect(c, cb))), /이미/);
        console.log = () => {};
        let again;
        try { again = await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }
        assert.strictEqual(again.affectedRows, 0);
        assert.deepStrictEqual((await raw('select osd from mms order by ri')).map((r) => r.osd), ['[]', '["v=0"]'], '두 번 감쌌다');
    }
    finally {
        await new Promise((res) => { try { f.db.close ? f.db.close(res) : res(); } catch (e) { res(); } });
        cleanup();
    }
});
