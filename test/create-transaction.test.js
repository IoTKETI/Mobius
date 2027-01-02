'use strict';
// 모든 타입의 생성은 쓰기 문장을 트랜잭션 하나로 보낸다 (resource.js 의 create_action, 2026-12-21).
//
// 생성은 (cin 을 빼고) 부모 행을 잠근 뒤 lookup 행과 타입 표의 행(과 cnt · cin 이면 부모 st · 카운터)을 따로 쓴다. 문장마다 커밋하면 그 사이에 죽었을 때
// 반쪽 리소스가 남고, 디스크 동기화도 문장 수만큼 한다. 그래서 create_action 이 쓰기를 db.transaction 한 번으로 감싼다.
// 두 백엔드 모두 실제 BEGIN/COMMIT 이다 — SQLite 는 연결 하나에 관문을 둔다(2026-12-22, mobius/db/sqlite.js 머리말).
//
// 트랜잭션 안의 문장이 실패하면 그 실패를 올리고 되돌린다 — MySQL 은 교착이 나면 그 트랜잭션 전체를 이미 되돌렸으므로,
// 무시하고 커밋하면 앞서 넣은 행까지 사라진 채 201 을 답한다. 그래서 부모 st 갱신의 실패도 생성의 실패(500-4)다.
// 여기서는 SQLite 로 되돌리기까지 보고, 실제 MySQL 의 되돌리기는 test/mysql/create-transaction.test.js 가 본다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-createtx-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, resource = null, db_sql = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };

test.before(async () => {
    wipe();
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    await quietly(async () => {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
        await new Promise((r) => require(M('db_bootstrap.js')).readDataSwitches(r));
        await raw("insert into lookup (ri, pi, ty, ct, st, rn, lt, et, sri) values ('/Mobius', '', 5, '20261221T000000', 0, 'Mobius', '20261221T000000', '20991231T235959', 'cb1')");
    });
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

// ── 소스 — 쓰기는 모두 트랜잭션의 커넥션으로 ─────────────────────────────────────

function body_of(src, name) {
    const at = src.indexOf('function ' + name + '(');
    let i = src.indexOf('{', at), depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') { depth++; }
        else if (src[j] === '}') { depth--; if (depth === 0) { return src.slice(i, j + 1); } }
    }
    throw new Error(name + ' 를 찾지 못했다');
}

// 타입별 쓰기는 mobius/type_writers.js 의 생성 표(CREATE)에 있다(2026-12-24). 어느 타입이 어느 함수로 가는지와 그 쓰기가
// 트랜잭션의 커넥션으로 가는지는 test/type-writers.test.js 가 동작으로 본다 — 여기서는 소스의 모양을 본다.
test('create_action 은 db.transaction 을 한 곳에서 부르고, 쓰기 문장은 모두 그 트랜잭션의 커넥션으로 보낸다', () => {
    const strip = (t) => t.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const code = strip(body_of(fs.readFileSync(M('resource.js'), 'utf8'), 'create_action'));
    assert.strictEqual((code.match(/db_facade\.transaction\(/g) || []).length, 1, '트랜잭션을 여는 자리가 하나가 아니다');
    assert.deepStrictEqual(code.match(/db_sql(\.\w+|\[[^\]]+\])\([^,)]*/g) || [], ['db_sql.lock_lookup_row(t'], 'create_action 이 표를 거치지 않고 직접 쓴다 — 부모 잠금만 예외다');
    assert.match(code, /type_writers\.create_write\(/);

    const tw = fs.readFileSync(M('type_writers.js'), 'utf8');
    const table = strip(tw.slice(tw.indexOf('function insert('), tw.indexOf('exports.create_write')));
    const writes = table.match(/db_sql(\.\w+|\[[^\]]+\])\(([^,]+),/g) || [];
    assert.ok(writes.length >= 4, '생성 표의 쓰기 자리를 다 보지 못했다: ' + writes.length);
    assert.deepStrictEqual(writes.filter((w) => !/\(conn,$/.test(w)), [], '트랜잭션 밖의 커넥션으로 쓴다');
});

// ── 동작 — 문장과 트랜잭션 ──────────────────────────────────────────────────────

// 바깥 트랜잭션 수, 그리고 문장마다 트랜잭션 안이었는가를 모은다
async function observe(fn) {
    const seen = [];
    let outer = 0, depth = 0;
    const run = db.run, tx = db.transaction;
    db.run = function (qb, c2, cb, opts) {
        const s = String(qb.toString ? qb.toString() : qb);
        const m = /^\s*(insert into|update|delete from|select)\s+`?(\w+)`?/i.exec(s);
        seen.push((m ? m[1].toLowerCase() + ' ' + m[2] : s.slice(0, 30)) + (depth > 0 ? '' : ' (밖)'));
        return run.call(db, qb, c2, cb, opts);
    };
    db.transaction = function (c, body, cb) {
        if (depth === 0) { outer++; }
        return tx.call(db, c, function (tc, finish) {
            depth++;
            body(tc, function (e, r) { depth--; finish(e, r); });
        }, cb);
    };
    try {
        const code = await fn();
        return { code, seen, outer };
    } finally { db.run = run; db.transaction = tx; }
}

const base = (pi, rn, ty, extra) => Object.assign({
    pi: pi, ri: pi + '/' + rn, ty: ty, ct: '20261221T000000', st: 0, rn: rn, lt: '20261221T000000', et: '20991231T235959',
    acpi: [], lbl: [], at: [], aa: [], sri: 'tx-' + rn, spi: 'sp', cr: 'Ctest'
}, extra);

async function make_cnt(rn) {
    await p((cb) => db_sql.insert_cnt(conn, base('/Mobius', rn, 3, { mni: '3153600000', mbs: '3153600000', mia: '0', cni: 0, cbs: 0, li: '', or: '', disr: 'false' }), cb));
    return (await raw('select l.ri, l.pi, l.ty, l.st, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', ['/Mobius/' + rn]))[0];
}
const create = (rootnm, ty, obj, parent) => new Promise((resolve) => resource._create_action({
    rootnm: rootnm, ty: String(ty), db_connection: conn, targetObject: parent, resourceObj: { [rootnm]: obj }
}, resolve));
const st_of = async (ri) => parseInt((await raw('select st from lookup where ri = ?', [ri]))[0].st, 10);

test('cnt 생성: lookup · cnt · 옛 cin 이 있는지 · 부모 st 를 트랜잭션 하나로', async () => {
    const par = await make_cnt('tx-par');
    const r = await observe(() => create('cnt', 3, base(par.ri, 'child', 3, { mni: '10', mbs: '100', mia: '0', cni: 0, cbs: 0, li: '', or: '', disr: 'false' }), { cnt: par }));
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.outer, 1);
    assert.deepStrictEqual(r.seen, ['select ri', 'insert into lookup', 'insert into cnt', 'select ri', 'select ri', 'update lookup']);   // 앞의 select 는 부모 잠금, 뒤의 둘은 그 경로에 남은 옛 cin 과 그 기록 찾기(trash.hide_old_cins)
    assert.strictEqual(await st_of(par.ri), 1);
});

test('cnt 생성: 부모 st 갱신이 실패하면 생성도 실패다(500-4) — 트랜잭션은 되돌린다', async () => {
    const par = await make_cnt('tx-par2');
    const orig = db_sql.update_parent_st;
    db_sql.update_parent_st = function (c, o, cb) { cb(true, { code: 'ER_LOCK_DEADLOCK', message: 'deadlock' }); };
    try {
        const r = await quietly(() => observe(() => create('cnt', 3, base(par.ri, 'child2', 3, { mni: '10', mbs: '100', mia: '0', cni: 0, cbs: 0, li: '', or: '', disr: 'false' }), { cnt: par })));
        assert.strictEqual(r.code, '500-4');
        assert.strictEqual(r.outer, 1);
    } finally { db_sql.update_parent_st = orig; }
    // 앞서 넣은 lookup · cnt 행이 함께 사라진다 — 반쪽 리소스가 남지 않는다
    const left = await raw("select (select count(*) from lookup where ri = ?) l, (select count(*) from cnt where ri = ?) c",
        [par.ri + '/child2', par.ri + '/child2']);
    assert.deepStrictEqual([left[0].l, left[0].c], [0, 0], '실패한 생성의 행이 남았다 — 되돌리지 않았다');
    assert.strictEqual(await st_of(par.ri), 0);
});

test('ae 생성: lookup · ae 두 문장을 트랜잭션 하나로', async () => {
    const r = await observe(() => create('ae', 2, base('/Mobius', 'tx-ae', 2, { apn: 'a', api: 'Nx', aei: 'Ctx-ae', poa: [], or: '', nl: '', rr: 'true', csz: [], srv: ['3'] }), { cb: { ri: '/Mobius', ty: 5, st: 0 } }));
    assert.strictEqual(r.code, '200');
    assert.strictEqual(r.outer, 1);
    assert.deepStrictEqual(r.seen, ['select ri', 'insert into lookup', 'insert into ae']);
});

test('ae 생성: 같은 AE-ID 는 되돌린 뒤 403-7, 같은 rn 은 409-5 — 판정 조회는 트랜잭션 밖이다', async () => {
    const again = await observe(() => create('ae', 2, base('/Mobius', 'tx-ae2', 2, { sri: 'Ctx-ae', apn: 'a', api: 'Nx', aei: 'Ctx-ae', poa: [], or: '', nl: '', rr: 'true', csz: [], srv: ['3'] }), { cb: { ri: '/Mobius', ty: 5, st: 0 } }));
    assert.strictEqual(again.code, '403-7');
    assert.strictEqual(again.outer, 1);
    // insert_ae 가 ae 삽입 실패로 자기 lookup 행을 지운 뒤, 안 보이는 cin 이 그 이름을 갖고 있는지(trash.drop_hidden)와 판정
    // 조회(select_ri_lookup)는 트랜잭션 밖이다
    assert.deepStrictEqual(again.seen.slice(0, 4), ['select ri', 'insert into lookup', 'insert into ae', 'delete from lookup']);
    assert.deepStrictEqual(again.seen.slice(4).map((s) => /^select .*\(밖\)$/.test(s)), [true, true], again.seen.join(' / '));
    const same_rn = await observe(() => create('ae', 2, base('/Mobius', 'tx-ae', 2, { sri: 'Ctx-other', apn: 'a', api: 'Nx', aei: 'Ctx-other', poa: [], or: '', nl: '', rr: 'true', csz: [], srv: ['3'] }), { cb: { ri: '/Mobius', ty: 5, st: 0 } }));
    assert.strictEqual(same_rn.code, '409-5');
});

test('cin 생성(카운터 트리거 없는 DB): 부모 카운터 갱신까지 트랜잭션 하나 — 안쪽 트랜잭션은 열지 않는다', async () => {
    // 026 전의 DB — 앱이 cni · cbs · st 를 센다
    const triggers = (await raw("select name from sqlite_master where type = 'trigger' and name like '%counter%'")).map((x) => x.name);
    for (const t of triggers) { await raw('drop trigger ' + t); }
    const sw = [global.cnt_counter_trigger, global.cin_insert_trigger];
    global.cnt_counter_trigger = false; global.cin_insert_trigger = false;
    try {
        const par = await make_cnt('tx-cin');
        const r = await observe(() => create('cin', 4, base(par.ri, 'i1', 4, { cnf: '', cs: 3, or: '', con: 'abc' }), { cnt: par }));
        assert.strictEqual(r.code, '200');
        assert.strictEqual(r.outer, 1);
        // 부모는 lookup 을 먼저 잠근다 — 컨테이너 삭제와 같은 순서(029 머리말의 규칙). 부모 갱신이 두 insert 보다 앞이다
        // (026 의 삽입 트리거만 있는 서버에서는 lookup insert 가 cnt 를 잠그기 때문 — sql_action.create_cin)
        assert.deepStrictEqual(r.seen, ['select ri', 'update lookup', 'update cnt', 'insert into lookup', 'insert into cin']);
        const row = (await raw('select cni, cbs from cnt where ri = ?', [par.ri]))[0];
        assert.deepStrictEqual([Number(row.cni), Number(row.cbs), await st_of(par.ri)], [1, 3, 1]);

        const orig = db_sql.update_parent_counters;
        db_sql.update_parent_counters = function (c, ri, cs, cb) { cb(true, { code: 'ER_LOCK_DEADLOCK' }); };
        try {
            const f = await quietly(() => create('cin', 4, base(par.ri, 'i2', 4, { cnf: '', cs: 3, or: '', con: 'abc', sri: 'tx-i2' }), { cnt: par }));
            assert.strictEqual(f, '500-4', '부모 카운터 갱신의 실패를 삼켰다');
        } finally { db_sql.update_parent_counters = orig; }
        const left = await raw("select (select count(*) from lookup where ri = ?) l, (select count(*) from cin where ri = ?) c",
            [par.ri + '/i2', par.ri + '/i2']);
        assert.deepStrictEqual([left[0].l, left[0].c], [0, 0], '실패한 cin 생성의 행이 남았다');
    } finally {
        [global.cnt_counter_trigger, global.cin_insert_trigger] = sw;
        for (const s of require(path.join(ROOT, 'migrations', '029-counter-triggers-unify.js')).statements('sqlite')) { await raw(s); }
    }
});

test('쓰지 않는 갈래는 트랜잭션을 열지 않는다 — 모르는 ty 400-36 · 모르는 mgd 400-53 · 모르는 moduleclass 405-15', async () => {
    const r1 = await observe(() => create('xx', 99, base('/Mobius', 'u1', 99, {}), { cb: { ri: '/Mobius', ty: 5 } }));
    const r2 = await observe(() => create('mgo', 13, base('/Mobius', 'u2', 13, { mgd: 1 }), { cb: { ri: '/Mobius', ty: 5 } }));
    const r3 = await observe(() => create('hd_zz', 28, base('/Mobius', 'u3', 28, { cnd: 'x' }), { cb: { ri: '/Mobius', ty: 5 } }));
    assert.deepStrictEqual([r1.code, r2.code, r3.code], ['400-36', '400-53', '405-15']);
    assert.deepStrictEqual([r1.outer, r2.outer, r3.outer], [0, 0, 0]);
    assert.deepStrictEqual([].concat(r1.seen, r2.seen, r3.seen), []);
});
