'use strict';
// Release 3 맞추기 1단계 — 표준과 다른 뜻으로 쓰던 결과 코드 넷.
//
//   AE-ID 재등록              4106(ORIGINATOR_HAS_NOT_REGISTERED, 뜻이 반대) → 4117 ORIGINATOR_HAS_ALREADY_REGISTERED
//                             (TS-0004 7.4.5.2.1, 2A 부터. HTTP 403 — TS-0009 표 6.3.2-1)
//   fanOutPoint 권한 실패     4107(SECURITY_ASSOCIATION_REQUIRED) → 4103 ORIGINATOR_HAS_NO_PRIVILEGE
//                             (7.4.14.3.2 — 일반 권한 검사를 따른다)
//   그룹 멤버 타입 불일치     6011(어느 판에도 없는 번호) → 4110 GROUP_MEMBER_TYPE_INCONSISTENT (HTTP 400)
//   non-blocking rt=1         4005(405) → 5206 NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED (7.3.2.2, HTTP 501)
//
// 방안 문서 docs/superpowers/reports/2026-12-15-onem2m-release3-alignment-plan.md 5절 1단계.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-r3codes-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));

function code_of(key) {
    const r = reason.get(key);
    assert.ok(r, key + ' 사유가 없다');
    return r.code;
}

// ── 카탈로그 ─────────────────────────────────────────────────────────────

test('AE-ID 재등록은 4117 ORIGINATOR_HAS_ALREADY_REGISTERED, HTTP 403 이다', function () {
    const c = code_of('403-7');
    assert.strictEqual(c.rsc, '4117');
    assert.strictEqual(c.http, 403);
    assert.strictEqual(c.name, 'ORIGINATOR_HAS_ALREADY_REGISTERED');
    assert.strictEqual(reason.get('409-6'), null, '옛 409-6(4106)이 남아 있다');
});

test('fanOutPoint 권한 실패는 4103 ORIGINATOR_HAS_NO_PRIVILEGE 다', function () {
    const c = code_of('403-5');
    assert.strictEqual(c.rsc, '4103');
    assert.strictEqual(c.http, 403);
});

test('그룹 멤버 타입 불일치는 4110 GROUP_MEMBER_TYPE_INCONSISTENT, HTTP 400 이다', function () {
    const c = code_of('400-34');
    assert.strictEqual(c.rsc, '4110');
    assert.strictEqual(c.http, 400);
    assert.strictEqual(c.name, 'GROUP_MEMBER_TYPE_INCONSISTENT');
});

test('non-blocking rt=1 거절은 5206 NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED, HTTP 501 이다', function () {
    const c = code_of('501-5');
    assert.strictEqual(c.rsc, '5206');
    assert.strictEqual(c.http, 501);
    assert.strictEqual(c.name, 'NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED');
});

test('표준과 다른 뜻의 4106 · 표준에 없는 6011 은 카탈로그에 없다', function () {
    const used = Object.keys(rsc.RSC).map((k) => rsc.RSC[k].rsc);
    assert.ok(used.indexOf('4106') < 0, '4106 을 내는 항목이 있다');
    assert.ok(used.indexOf('6011') < 0, '6011 을 내는 항목이 있다');
});

// ── rt=1 은 5206, rt=2 는 받는다(3단계, test/release3-common.test.js 의 「사」) ────────

test('check_request_query_rt 가 rt=1 을 501-5 로 거절하고 rt=2 는 받는다', function () {
    const src = app_source.read();
    const at = src.indexOf('function check_request_query_rt(');
    assert.ok(at >= 0, 'check_request_query_rt 를 못 찾았다');
    const rest = src.slice(at);
    const body = rest.slice(0, rest.search(/\r?\n\}\r?\n/));
    assert.match(body, /request\.query\.rt == 1\)\s*\{[\s\S]*?callback\('501-5'\)/, 'rt=1 이 501-5 가 아니다');
    assert.match(body, /request\.query\.rt == 2\)\s*\{[\s\S]*?callback\('200'\)/, 'rt=2 갈래가 없다');
});

// ── 내용 기반 탐색(cfs · cfq)은 501 NOT_IMPLEMENTED ─────────────────────────
//
// 원문 7.3.3.17.13.2: 지원하지 않는 CSE 는 NOT_IMPLEMENTED 로 답한다. 예전에는 두 조건을
// 버리고 거르지 않은 결과를 냈다 — 클라이언트는 그것을 걸러진 답으로 읽는다.
// cin con 을 JSON 경로로 훑는 질의는 cin(6,200만 행)에서 인덱스를 탈 수 없어 구현하지 않는다(결정 E7).

test('내용 기반 탐색 조건 cfs · cfq 가 오면 DB 에 가기 전에 501-6 이다', function () {
    const resource = require(M('resource.js'));
    const db_sql = require(M('sql_action.js'));
    const orig = db_sql.search_lookup;
    let searched = 0;
    db_sql.search_lookup = function () { searched++; arguments[arguments.length - 1]('500-1'); };
    try {
        [{ cfs: '$.temp' }, { cfq: 'temp > 3' }, { cfs: '$.temp', cfq: 'temp > 3' }].forEach(function (cond) {
            [{ fu: '1' }, { fu: '2', rcn: '4' }].forEach(function (mode) {
                const request = {
                    headers: {},
                    query: Object.assign({}, mode, cond),
                    targetObject: { cnt: { ty: 3, ri: '/Mobius/ae/c', pi: '/Mobius/ae', cni: 0 } }
                };
                let got = '콜백 없음';
                let calls = 0;
                resource.retrieve(request, function (code) { got = code; calls++; });
                const label = JSON.stringify(Object.assign({}, mode, cond));
                assert.strictEqual(calls, 1, label + ' — 콜백이 ' + calls + '번');
                assert.strictEqual(got, '501-6', label);
            });
        });
        assert.strictEqual(searched, 0, '거절하기 전에 탐색 질의를 던졌다');
    }
    finally { db_sql.search_lookup = orig; }

    const c = code_of('501-6');
    assert.strictEqual(c.rsc, '5001');
    assert.strictEqual(c.http, 501);
});

// ── AE 재등록: rn 충돌(4105)을 AE-ID 중복(4117)보다 먼저 본다 ──────────────
//
// 원문은 AE-ID 검사를 Recv-6.4(이름 충돌 검사)에 "덧붙인다". 같은 rn 으로 다시 등록하는
// nCube 는 4105 를 받아야 "이미 있다" 로 보고 조회로 넘어간다(4117 이면 등록을 무한 재시도).
// SQLite 는 같은 rn·같은 AE-ID 삽입에서 lookup.sri UNIQUE 를 먼저 보고한다(2026-12-15 실측) —
// 드라이버가 알려 주는 순서가 아니라 ri 가 이미 있는지로 가른다.

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

function open_sqlite() {
    const db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { console.log = quiet; return reject(new Error('connect ' + r)); }
            db.getConnection((code, conn) => {
                console.log = quiet;
                if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                resolve({ db, conn });
            });
        });
    });
}

function ae_request(conn, rn, aei) {
    const ri = '/Mobius/' + rn;
    return {
        rootnm: 'ae',
        ty: '2',
        db_connection: conn,
        resourceObj: { ae: {
            pi: '/Mobius', ri: ri, ty: 2, ct: '20261215T000000', st: 0, rn: rn,
            lt: '20261215T000000', et: '20291215T000000', acpi: [], lbl: [], at: [], aa: [],
            sri: aei, spi: 'cb-1', apn: '', api: 'Nx', aei: aei, poa: [], or: '', nl: '',
            rr: 'true', csz: [], srv: [], cr: aei
        } }
    };
}

function create(resource, req) {
    return new Promise((resolve) => {
        let calls = 0;
        resource._create_action(req, function (code) { calls++; resolve({ code, calls }); });
    });
}

test('AE 재등록 — 같은 rn 이면 409-5(4105), rn 이 다르면 403-7(4117) — SQLite 실물', async () => {
    wipe();
    const resource = require(M('resource.js'));
    const { db, conn } = await open_sqlite();
    // 생성은 부모 행을 먼저 잠그고, 없으면 404-1 이다
    await new Promise((res, rej) => db.run(db.raw("insert into lookup (ri, pi, ty, ct, st, rn, lt, et, sri) values ('/Mobius', '', 5, '20270102T000000', 0, 'Mobius', '20270102T000000', '20991231T235959', 'cb1')"),
        conn, (e, r) => (e ? rej(new Error(JSON.stringify(r))) : res())));
    try {
        assert.strictEqual((await create(resource, ae_request(conn, 'a1', 'Sdup'))).code, '200');

        const same_rn = await create(resource, ae_request(conn, 'a1', 'Sdup'));
        assert.strictEqual(same_rn.code, '409-5', '같은 rn 재등록이 rn 충돌보다 AE-ID 중복으로 먼저 갔다');

        const other_rn = await create(resource, ae_request(conn, 'a2', 'Sdup'));
        assert.strictEqual(other_rn.code, '403-7', '다른 rn 으로 같은 AE-ID 를 다시 등록했는데 4117 이 아니다');

        const fresh = await create(resource, ae_request(conn, 'a3', 'Sother'));
        assert.strictEqual(fresh.code, '200');
    }
    finally {
        try { db.release(conn); } catch (e) { /* */ }
        await new Promise((r) => require(M('db/sqlite.js')).end(r));
        wipe();
    }
});
