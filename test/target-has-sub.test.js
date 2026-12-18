'use strict';
// 쓰기의 대상 조회가 구독 유무를 같이 본다 (A2, 성능 1단계, 2026-12-18).
//
// sgn.check 는 쓰기마다 커넥션을 새로 빌려 `sub where pi = ?` 를 냈다 — 구독이 없는 리소스에도.
// 지금은 app.js 의 get_target_url 이 대상 조회(select_target)에 exists 를 붙여 묻고
// (생성·갱신은 대상 자신 ri, 삭제는 부모 pi), 없다고 나온 요청은 sgn.check 가 아무것도 빌리지 않는다.
//
// 지키는 것
//   1. select_target 이 두 백엔드에서 같은 답을 내고 그 컬럼을 응답 행에 남기지 않는다 (실제 SQLite)
//   2. sgn.check 는 false 일 때만 건너뛴다 — true · undefined · 128(구독 삭제)은 지금까지처럼
//   3. get_target_url 은 /la · /ol · /fopt 와 조회에서는 묻지 않는다

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-hassub-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

let db = null, conn = null, db_sql = null, sgn = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));

test.before(async () => {
    wipe();
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    sgn = require(M('sgn.js'));
    const quiet = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
    } finally { console.log = quiet; }

    const look = (ri, pi, ty, rn) => raw('insert into lookup (ri, pi, ty, ct, st, rn, lt, et, sri, acpi) values (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)',
        [ri, pi, ty, '20261218T000000', rn, '20261218T000000', '20991231T235959', 'sri-' + rn, '[]']);
    // /Mobius/a (구독 있음) 아래 c (구독 없음), /Mobius/b (구독 없음) 아래 d
    await look('/Mobius/a', '/Mobius', 3, 'a');
    await look('/Mobius/a/c', '/Mobius/a', 3, 'c');
    await look('/Mobius/b', '/Mobius', 3, 'b');
    await look('/Mobius/b/d', '/Mobius/b', 3, 'd');
    await look('/Mobius/a/s1', '/Mobius/a', 23, 's1');
    for (const ri of ['/Mobius/a', '/Mobius/a/c', '/Mobius/b', '/Mobius/b/d']) {
        await raw('insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, disr, "or") values (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)',
            [ri, 'Ct', '100', '100000', '0', '', 'false', '']);
    }
    await raw('insert into sub (ri, pi, nu, enc) values (?, ?, ?, ?)', ['/Mobius/a/s1', '/Mobius/a', '["http://x/"]', '{"net":[3]}']);
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
    wipe();
});

function target(ri, sri, col) {
    return new Promise((res, rej) => db_sql.select_target(conn, ri, sri, col, (err, rows, has) => (err ? rej(err) : res({ rows, has }))));
}

// ── 1. select_target (실제 SQLite) ──────────────────────────────────

test('ri — 대상 자신에 걸린 구독이 있는가', async () => {
    assert.strictEqual((await target('/Mobius/a', null, 'ri')).has, true);
    assert.strictEqual((await target('/Mobius/b', null, 'ri')).has, false);
    assert.strictEqual((await target('/Mobius/a/c', null, 'ri')).has, false);
});

test('pi — 대상의 부모에 걸린 구독이 있는가 (삭제)', async () => {
    assert.strictEqual((await target('/Mobius/a/c', null, 'pi')).has, true);
    assert.strictEqual((await target('/Mobius/b/d', null, 'pi')).has, false);
});

test('비구조 주소(sri)로 찾아도 같은 답이다', async () => {
    assert.strictEqual((await target('/sri-a', 'sri-a', 'ri')).has, true);
    assert.strictEqual((await target('/sri-d', 'sri-d', 'pi')).has, false);
});

test('묻지 않으면 undefined 이고, 물었을 때도 행에 has_sub 이 남지 않는다', async () => {
    const plain = await target('/Mobius/a', null, null);
    assert.strictEqual(plain.has, undefined);
    const asked = await target('/Mobius/a', null, 'ri');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(asked.rows[0], 'has_sub'), false, 'has_sub 이 응답 행에 남았다');
    assert.deepStrictEqual(Object.keys(asked.rows[0]).sort(), Object.keys(plain.rows[0]).sort(), '물었을 때와 안 물었을 때 행 모양이 다르다');
    assert.strictEqual((await target('/Mobius/a', null, 'x; drop table sub')).has, undefined, '목록 밖 값을 SQL 로 보냈다');
});

test('구독을 지우면 다음 조회부터 false 다', async () => {
    await raw('delete from sub where ri = ?', ['/Mobius/a/s1']);
    try {
        assert.strictEqual((await target('/Mobius/a', null, 'ri')).has, false);
    } finally {
        await raw('insert into sub (ri, pi, nu, enc) values (?, ?, ?, ?)', ['/Mobius/a/s1', '/Mobius/a', '["http://x/"]', '{"net":[3]}']);
    }
});

// ── 2. sgn.check 의 관문 ──────────────────────────────────────────

function borrowCount(fn) {
    const orig = db.getConnection;
    let n = 0;
    db.getConnection = function (cb) { n++; orig.call(db, cb); };
    return Promise.resolve().then(fn).then(() => new Promise((r) => setTimeout(r, 50))).then(() => { db.getConnection = orig; return n; },
        (e) => { db.getConnection = orig; throw e; });
}
function req(method, has, target_ri) {
    return {
        method: method, headers: { rootnm: 'cnt', 'x-m2m-ri': 'rqi' }, query: {},
        target_has_sub: has, targetObject: { cnt: { ri: target_ri || '/Mobius/b', ty: 3 } }
    };
}
const noti = { ri: '/Mobius/b/d', sri: 'sri-d', pi: '/Mobius/b', spi: 'sri-b', ty: 3, rn: 'd' };

test('구독이 없다고 본 쓰기는 커넥션을 빌리지 않는다 — 생성 3 · 갱신 1 · 삭제 4', async () => {
    for (const [m, cv] of [['post', 3], ['put', 1], ['delete', 4]]) {
        let code = null;
        const n = await borrowCount(() => sgn.check(req(m, false), JSON.parse(JSON.stringify(noti)), cv, (c) => { code = c; }));
        assert.strictEqual(n, 0, m + ' ' + cv + ': 커넥션을 ' + n + '번 빌렸다');
        assert.strictEqual(code, '200', m + ' ' + cv + ': 콜백이 200 이 아니다');
    }
});

test('있음 · 묻지 않음 은 지금까지처럼 sub 표를 읽는다', async () => {
    for (const has of [true, undefined]) {
        const n = await borrowCount(() => sgn.check(req('post', has), JSON.parse(JSON.stringify(noti)), 3, () => {}));
        assert.strictEqual(n, 1, String(has) + ': 커넥션을 ' + n + '번 빌렸다');
    }
});

test('128(구독 삭제)은 false 여도 건너뛰지 않는다', async () => {
    const n = await borrowCount(() => sgn.check(req('delete', false), { ri: '/Mobius/a/s1', nu: '["http://127.0.0.1:9/"]', su: 'x' }, 128, () => {}));
    assert.strictEqual(n, 1, '128 을 건너뛰었다 — 지워진 구독에 sud 가 안 간다');
});

// ── 3. app.js get_target_url ───────────────────────────────────────

const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split(/\r?\n/).map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');

test('get_target_url 은 /la · /ol · /fopt 와 조회에서는 묻지 않는다', () => {
    const at = APP.indexOf('function get_target_url(');
    const body = APP.slice(at, APP.indexOf('\nfunction ', at + 10));
    assert.ok(/if \(request\.option === ''\) \{/.test(body), '주소 꼴(option)을 보지 않는다 — /la 의 대상은 다른 행이다');
    assert.ok(/\(write_method === 'post' \|\| write_method === 'put'\) \? 'ri' : \(write_method === 'delete'\) \? 'pi' : null/.test(body),
        '메서드별 열이 다르다 — 생성·갱신 ri, 삭제 pi');
    assert.ok(/request\.target_has_sub = has_sub;/.test(body), 'request.target_has_sub 을 세우지 않는다');
    const grf = APP.slice(APP.indexOf('function get_resource_from_url('), APP.indexOf('function check_xm2m_headers('));
    assert.strictEqual((grf.match(/callback\(targetObject, 200, has_sub\)/g) || []).length, 1, 'has_sub 을 넘기는 갈래가 기본 주소 하나여야 한다');
});
