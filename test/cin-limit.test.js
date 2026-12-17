'use strict';
// 컨테이너 한도(mni · mbs)를 넘으면 cin 생성 요청 안에서 가장 오래된 cin 을 지운다
// (TS-0004 7.4.7.2.1, 결정 E4 (가), Release 3 맞추기 6단계). ATS DMR_CRE_007(mni=1) · 008(mbs=10)은
// 두 번째 cin 을 만든 **직후** 첫 cin 을 조회해 404 인지 본다 — 마스터 스윕(10초 주기)으로는 못 맞춘다.
//
// 예전에 생성 안에서 지우던 판이 느렸던 원인 셋을 피한다(mobius/cin_limit.js 머리말):
//   1. 생성마다 컨테이너의 cin 을 전부 세었다(O(n), 배포에 593만 건짜리 컨테이너) → 저장된 cni·cbs(PK 한 행)를 읽는다
//   2. 워커 25개가 같은 컨테이너를 트랜잭션 + FOR UPDATE NOWAIT 로 다퉜다 → 잠그지 않는다. 행마다 지우고 실제로 지운
//      건수만큼만 상대 감산한다 — 둘이 같은 행을 지우려 해도 한쪽은 0건이라 카운터가 어긋나지 않고 다음 후보로 간다
//   3. 한 번에 수백 건을 지웠다 → 한 요청은 자기가 더한 몫(1건 · 자기 cs 바이트)만 지운다. 그보다 많이 넘은 것
//      (mni 를 낮춘 PUT · 어긋난 카운터)은 마스터 스윕(지우기 전에 실측한다)에 맡긴다
//
// 같은 장면을 두 모드로 돌린다(2026-12-17, 마이그레이션 026):
//   trigger  카운터를 lookup 트리거가 센다. 지울 건수를 정해 한 문장으로 지운다(delete_oldest_cin).
//   app      트리거가 없는 DB(026 적용 실패) — 앱이 후보를 한 건씩 읽어 지우고 지운 만큼 상대 감산한다.
// 스키마 파일이 트리거를 만들므로 app 모드는 트리거를 지우고 스위치를 끈 채로 돈다(trigger 모드 뒤에).

const test = require('node:test');
const { describe, before } = test;
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-cinlimit-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, resource = null, db_sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    } finally { console.log = quiet; }
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

let seq = 0;
let MODE = 'trigger';
async function make_cnt(rn, mni, mbs) {
    rn = MODE + '-' + rn;
    const ri = '/Mobius/' + rn;
    await p((cb) => db_sql.insert_cnt(conn, {
        pi: '/Mobius', ri: ri, ty: 3, ct: '20261217T000000', st: 0, rn: rn,
        lt: '20261217T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: 'cnt-' + rn, spi: 'cb', cr: 'Ctest', mni: String(mni), mbs: String(mbs), mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    }, cb));
    return ri;
}

// 요청 시작 때 app.js 가 읽어 두는 부모 — lookup 과 cnt 한 행
async function parent(ri) {
    const rows = await raw('select l.ri, l.pi, l.ty, l.st, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', [ri]);
    return rows[0];
}

function cs_of(con) { return Buffer.byteLength(con, 'utf8'); }

// snap 을 주면 요청 시작 때 읽은 부모로 그것을 쓴다 — 동시에 들어와 같은 값을 읽은 요청을 흉내 낸다
async function create_cin(pri, rn, con, ct, snap) {
    const par = snap || await parent(pri);
    seq++;
    const request = {
        headers: { rootnm: 'cin' },
        ty: '4',
        db_connection: conn,
        targetObject: { cnt: par },
        resourceObj: { cin: {
            pi: pri, ri: pri + '/' + rn, ty: 4, ct: ct || '20261217T000001', st: 0, rn: rn,
            lt: ct || '20261217T000001', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
            sri: '4-' + String(seq).padStart(6, '0'), spi: 'cnt', cr: 'Ctest', cnf: '', cs: cs_of(con), or: '', con: con
        } }
    };
    return new Promise((resolve) => {
        let calls = 0;
        resource._create_action(request, {}, function (code) { calls++; resolve({ code, calls }); });
    });
}

async function children(pri) {
    return (await raw("select rn from lookup where pi = ? and ty = '4' order by rn", [pri])).map((r) => r.rn);
}

async function counters(pri) {
    const r = (await raw('select cni, cbs from cnt where ri = ?', [pri]))[0];
    return { cni: parseInt(r.cni, 10), cbs: parseInt(r.cbs, 10) };
}

function scenarios(mode) {
    describe(mode, () => {
    before(async () => {
        MODE = mode;
        if (mode === 'app') {
            await raw('drop trigger if exists lookup_cin_counter_ins');
            await raw('drop trigger if exists lookup_cin_counter_del');
        }
        global.cnt_counter_trigger = (mode === 'trigger');
    });

    test('mni=1 — 두 번째 cin 을 만들면 첫 cin 이 그 요청 안에서 지워진다 (ATS DMR_CRE_007)', async () => {
        const c = await make_cnt('m1', 1, 3153600000);
        assert.strictEqual((await create_cin(c, 'ContentInstance', 'AnyValue')).code, '200');
        const second = await create_cin(c, 'ContentInstance2', 'AnyValue');
        assert.strictEqual(second.code, '200');
        assert.strictEqual(second.calls, 1);
        assert.deepStrictEqual(await children(c), ['ContentInstance2']);
        assert.deepStrictEqual((await raw('select count(*) n from cin where pi = ?', [c]))[0].n, 1, 'cin 본문이 남았다 — lookup 만 지웠다');
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 8 });
    });

    test('mbs=10 — 8바이트 둘이면 첫 cin 이 지워진다 (ATS DMR_CRE_008)', async () => {
        const c = await make_cnt('b10', 3153600000, 10);
        assert.strictEqual((await create_cin(c, 'ContentInstance', 'Content1')).code, '200');
        assert.strictEqual((await create_cin(c, 'ContentInstance2', 'Content2')).code, '200');
        assert.deepStrictEqual(await children(c), ['ContentInstance2']);
        assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 8 });
    });

    test('크기 한도는 필요한 만큼만 지운다 — 오래된 것부터 모자란 바이트를 채울 때까지', async () => {
        const c = await make_cnt('b12', 3153600000, 12);
        for (const [rn, con] of [['a1', 'xxxx'], ['a2', 'xxxx'], ['a3', 'xxxx']]) {
            assert.strictEqual((await create_cin(c, rn, con)).code, '200');
        }
        // 12 바이트가 찼다. 6 바이트를 넣으면 18 → 6 바이트를 비워야 한다 → a1·a2(8) 를 지운다
        assert.strictEqual((await create_cin(c, 'a4', 'yyyyyy')).code, '200');
        assert.deepStrictEqual(await children(c), ['a3', 'a4']);
        assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 10 });
    });

    test('같은 초에 만든 새 cin 이 이름순으로 앞서도 새 cin 은 지우지 않는다', async () => {
        const c = await make_cnt('same', 1, 3153600000);
        assert.strictEqual((await create_cin(c, 'zz', 'v', '20261217T000005')).code, '200');
        assert.strictEqual((await create_cin(c, 'aa', 'v', '20261217T000005')).code, '200');
        assert.deepStrictEqual(await children(c), ['aa']);
    });

    test('한도 안이면 부모를 다시 읽지 않는다 — 요청 시작 때 읽은 값으로 거른다', async () => {
        const c = await make_cnt('roomy', 100, 3153600000);
        const orig = db_sql.select_cni_parent;
        let reads = 0;
        db_sql.select_cni_parent = function () { reads++; return orig.apply(this, arguments); };
        try {
            assert.strictEqual((await create_cin(c, 'r1', 'v')).code, '200');
            assert.strictEqual((await create_cin(c, 'r2', 'v')).code, '200');
        }
        finally { db_sql.select_cni_parent = orig; }
        assert.strictEqual(reads, 0, '한도와 먼 컨테이너에서 부모를 다시 읽었다');
        assert.deepStrictEqual(await children(c), ['r1', 'r2']);
    });

    test('한도 바로 아래에서 요청이 몰려 모두 낡은 부모 값을 읽었어도 한도에 맞춘다', async () => {
        const c = await make_cnt('burst', 10, 3153600000);
        for (let i = 1; i <= 9; i++) { assert.strictEqual((await create_cin(c, 'q' + i, 'v', '20261217T00000' + i)).code, '200'); }
        const snap = await parent(c);   // cni 9 — 다섯 요청이 동시에 이 값을 읽었다
        for (let i = 1; i <= 5; i++) { assert.strictEqual((await create_cin(c, 'r' + i, 'v', '20261217T00001' + i, snap)).code, '200'); }
        assert.deepStrictEqual(await children(c), ['q5', 'q6', 'q7', 'q8', 'q9', 'r1', 'r2', 'r3', 'r4', 'r5'],
            '낡은 값으로 건너뛰어 한도를 넘었다');
        assert.deepStrictEqual(await counters(c), { cni: 10, cbs: 10 });
    });

    test('조금 넘었어도(2건) 생성 하나에는 자기 몫 한 건만 지운다 — 동시에 들어온 요청의 몫까지 지우지 않는다', async () => {
        const c = await make_cnt('over2', 5, 3153600000);
        for (const rn of ['p1', 'p2', 'p3', 'p4', 'p5']) { assert.strictEqual((await create_cin(c, rn, 'v')).code, '200'); }
        // 다른 요청이 막 하나를 더해 카운터만 올라간 순간과 같다 — 그 몫은 그 요청이 지운다
        await raw("update cnt set mni = '4' where ri = ?", [c]);
        assert.strictEqual((await create_cin(c, 'p6', 'v')).code, '200');
        assert.deepStrictEqual(await children(c), ['p2', 'p3', 'p4', 'p5', 'p6']);
        assert.deepStrictEqual(await counters(c), { cni: 5, cbs: 5 });
    });

    test('많이 넘었어도(mni 를 낮춘 뒤) 자기 몫 한 건만 지운다 — 나머지는 마스터 스윕이 실측한 뒤 지운다', async () => {
        const c = await make_cnt('lowered', 3153600000, 3153600000);
        const n = 14;
        for (let i = 0; i < n; i++) {
            assert.strictEqual((await create_cin(c, 'k' + String(i).padStart(2, '0'), 'v')).code, '200');
        }
        // mni 를 3 으로 낮춘 PUT 과 같다 — 11건이 넘는다
        await raw("update cnt set mni = '3' where ri = ?", [c]);
        assert.strictEqual((await create_cin(c, 'k99', 'v')).code, '200');
        const left = await children(c);
        assert.strictEqual(left.length, n, '자기 몫 하나가 아니다');
        assert.ok(left.indexOf('k00') < 0 && left.indexOf('k99') >= 0, '가장 오래된 것을 지우지 않았다: ' + left.join(','));
        assert.deepStrictEqual(await counters(c), { cni: n, cbs: n });
    });

    test('크기 한도를 많이 넘었어도(mbs 를 낮춘 뒤) 자기 cs 바이트만큼만 지운다', async () => {
        const c = await make_cnt('mbslow', 3153600000, 100);
        for (const rn of ['b1', 'b2', 'b3', 'b4']) { assert.strictEqual((await create_cin(c, rn, 'xxxx')).code, '200'); }
        await raw("update cnt set mbs = '4' where ri = ?", [c]);
        assert.strictEqual((await create_cin(c, 'b5', 'yy')).code, '200');
        assert.deepStrictEqual(await children(c), ['b2', 'b3', 'b4', 'b5'], '자기 몫(2바이트)보다 많이 지웠다');
        assert.deepStrictEqual(await counters(c), { cni: 4, cbs: 14 });
    });

    test('카운터가 크게 부풀어 있어도 컨테이너를 비우지 않는다 — 생성 하나에 한 건씩만', async () => {
        const c = await make_cnt('inflated', 5, 3153600000);
        for (const rn of ['f1', 'f2', 'f3']) { assert.strictEqual((await create_cin(c, rn, 'v')).code, '200'); }
        // 실제 3건인데 저장값이 100 — 직접 DB 를 고쳐 cin 을 지운 뒤와 같다
        await raw("update cnt set cni = '100' where ri = ?", [c]);
        for (const rn of ['g1', 'g2', 'g3']) { assert.strictEqual((await create_cin(c, rn, 'v')).code, '200'); }
        assert.deepStrictEqual(await children(c), ['g1', 'g2', 'g3'], '생성 하나에 한 건보다 많이 지웠다');
    });

    test('한도를 모르면(mni·mbs 가 숫자가 아니면) 지우지 않는다', async () => {
        const limit = require(M('cin_limit.js'));
        const c = await make_cnt('nolimit', 1, 3153600000);
        assert.strictEqual((await create_cin(c, 'n1', 'v')).code, '200');
        assert.strictEqual((await create_cin(c, 'n2', 'v')).code, '200');
        await raw("update cnt set mni = 'x', cni = '5' where ri = ?", [c]);
        const report = await new Promise((resolve) => limit.enforce(conn, c, c + '/none', 1, (e, r) => resolve(r)));
        assert.strictEqual(report.deleted, 0);
        assert.deepStrictEqual(await children(c), ['n2']);
    });

    if (mode === 'app') {
        test('동시에 들어온 요청이 같은 후보를 먼저 지웠으면 다음 후보를 지운다', async () => {
            const limit = require(M('cin_limit.js'));
            const c = await make_cnt('walk', 2, 3153600000);
            for (const rn of ['w1', 'w2', 'w3']) { assert.strictEqual((await create_cin(c, rn, 'abc')).code, '200'); }
            assert.deepStrictEqual(await children(c), ['w2', 'w3']);
            // w4 를 넣고 카운터를 올린 직후 — 다른 요청이 w2 를 먼저 지웠다(후보 목록은 지우기 전에 읽었다)
            await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, 4, '20261217T000009', 0, 'w4', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-w4', 'cnt', 3)", [c, c + '/w4']);
            await raw("insert into cin (ri, pi, cr, cnf, cs, \"or\", con) values (?, ?, 'Ctest', '', 3, '', 'abc')", [c + '/w4', c]);
            await raw("update cnt set cni = '3', cbs = '9' where ri = ?", [c]);
            const orig = db_sql.select_oldest_cin;
            db_sql.select_oldest_cin = function (connection, pi, exclude, k, cb) {
                orig.call(this, connection, pi, exclude, k, function (e, rows) {
                    raw('delete from lookup where ri = ?', [c + '/w2']).then(() => cb(e, rows));
                });
            };
            let report = null;
            try {
                report = await new Promise((resolve) => limit.enforce(conn, c, c + '/w4', 3, (e, r) => resolve(r)));
            }
            finally { db_sql.select_oldest_cin = orig; }
            assert.strictEqual(report.deleted, 1);
            assert.deepStrictEqual(await children(c), ['w4'], 'w2 가 이미 없어서 w3 를 지워야 한다');
            // w2 는 다른 요청이 지웠다(그 요청이 감산한다) — 이 요청은 w3 하나만 감산한다
            assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 6 }, '지우지 못한 w2 를 감산했다');
        });

        test('다른 요청이 먼저 지운 행은 세지 않는다 — 실제로 지운 건수만 감산한다', async () => {
            const limit = require(M('cin_limit.js'));
            const c = await make_cnt('race', 1, 3153600000);
            assert.strictEqual((await create_cin(c, 'r1', 'abc')).code, '200');
            assert.strictEqual((await create_cin(c, 'r2', 'abc')).code, '200');   // r1 이 지워진다
            // 저장값을 한도 위로 올려 둔다 — 다른 워커의 증분이 막 착지했고 그 워커가 아직 지우기 전인 순간과 같다
            await raw("update cnt set cni = '2', cbs = '6' where ri = ?", [c]);
            const orig = db_sql.select_oldest_cin;
            db_sql.select_oldest_cin = function (connection, pi, exclude, k, cb) {
                // 다른 요청이 이미 지운 행을 후보로 받는다
                cb(null, [{ ri: c + '/r1', cs: 3 }]);
            };
            let report = null;
            try {
                report = await new Promise((resolve) => limit.enforce(conn, c, c + '/none', 3, (e, r) => resolve(r)));
            }
            finally { db_sql.select_oldest_cin = orig; }
            assert.strictEqual(report.deleted, 0);
            assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 6 }, '지우지 못한 행을 감산했다');
        });

    }
    else {
        test('개수 몫이면 문장 둘이다 — 부모 재확인과 한 문장 삭제. 후보를 따로 읽지 않고 카운터를 따로 내리지 않는다', async () => {
            const limit = require(M('cin_limit.js'));
            const c = await make_cnt('two', 2, 3153600000);
            for (const rn of ['t1', 't2', 't3']) { assert.strictEqual((await create_cin(c, rn, 'abc')).code, '200'); }
            await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, 4, '20261217T000009', 0, 't4', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-two-t4', 'cnt', 3)", [c, c + '/t4']);
            await raw("insert into cin (ri, pi, cr, cnf, cs, \"or\", con) values (?, ?, 'Ctest', '', 3, '', 'abc')", [c + '/t4', c]);
            const orig = db.run;
            const sqls = [];
            db.run = function (qb) { sqls.push(qb.toSQL ? qb.toSQL().sql : String(qb)); return orig.apply(this, arguments); };
            let report = null;
            try {
                report = await new Promise((resolve) => limit.enforce(conn, c, c + '/t4', 3, (e, r) => resolve(r)));
            }
            finally { db.run = orig; }
            assert.strictEqual(report.deleted, 1);
            assert.strictEqual(sqls.length, 2, '문장: ' + sqls.join(' | '));
            assert.match(sqls[1], /^delete from/i);
            assert.deepStrictEqual(await children(c), ['t3', 't4']);
            assert.deepStrictEqual(await counters(c), { cni: 2, cbs: 6 });
        });

        test('다른 요청이 같은 후보를 먼저 지웠으면 한 문장이 다음 것을 지운다 — 다시 읽지 않는다', async () => {
            const limit = require(M('cin_limit.js'));
            const c = await make_cnt('walk', 2, 3153600000);
            for (const rn of ['w1', 'w2', 'w3']) { assert.strictEqual((await create_cin(c, rn, 'abc')).code, '200'); }
            assert.deepStrictEqual(await children(c), ['w2', 'w3']);
            // w4 가 막 들어왔다(트리거가 셌다)
            await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values (?, ?, 4, '20261217T000009', 0, 'w4', '20261217T000009', '20991231T235959', '[]', '[]', '[]', '[]', 'sri-walk-w4', 'cnt', 3)", [c, c + '/w4']);
            await raw("insert into cin (ri, pi, cr, cnf, cs, \"or\", con) values (?, ?, 'Ctest', '', 3, '', 'abc')", [c + '/w4', c]);
            const orig = db_sql.delete_oldest_cin;
            let calls = 0;
            db_sql.delete_oldest_cin = function () {
                calls++;
                const args = arguments, self = this;
                // 다른 요청이 먼저 w2 를 지웠다 — 그 요청의 몫이다
                raw('delete from lookup where ri = ?', [c + '/w2']).then(() => orig.apply(self, args));
            };
            let report = null;
            try {
                report = await new Promise((resolve) => limit.enforce(conn, c, c + '/w4', 3, (e, r) => resolve(r)));
            }
            finally { db_sql.delete_oldest_cin = orig; }
            assert.strictEqual(calls, 1, '다시 읽고 다시 지웠다');
            assert.strictEqual(report.deleted, 1);
            assert.deepStrictEqual(await children(c), ['w4'], 'w2 가 이미 없어서 w3 를 지워야 한다');
            assert.deepStrictEqual(await counters(c), { cni: 1, cbs: 3 });
        });
    }
    });
}

scenarios('trigger');
scenarios('app');

test('감산은 상대값이고 0 밑으로 내려가지 않는다 — 워커 경로의 불변식', () => {
    const src = fs.readFileSync(M('sql_action.js'), 'utf8');
    const at = src.indexOf('exports.decrement_cnt_counters = function');
    assert.ok(at > 0, 'decrement_cnt_counters 가 없다');
    const body = src.slice(at, src.indexOf('\nexports.', at + 10));
    assert.doesNotMatch(body, /cni\s*:\s*(obj|new_|actual_|real_|n\b)/, '절대값을 쓴다');
    assert.match(body, /case when/i, '0 밑으로 내려가는 것을 막지 않는다 — MySQL cbs 는 unsigned 다');
});
