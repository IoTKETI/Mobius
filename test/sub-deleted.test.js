'use strict';
// net 2(Delete_of_Resource) — 구독한 리소스가 지워지면 그 구독에 알린다 (Release 3 맞추기 4단계, 2026-12-16 사용자 결정)
//
//   TS-0001 표 9.6.8-3 B "Deletion of the subscribed-to resource". 리소스를 지우면 그 자손도 지워지므로(이 CSE 는
//   자손을 백그라운드로 지운다) 자손에 걸린 net 2 구독도 알린다 — 컨테이너를 구독했는데 그 AE 를 지운 경우.
//
// 지운 뒤에는 sub 행이 CASCADE 로 사라지므로 **지우기 전에** 읽는다(resource.js 의 deleted_subs). 실제 SQLite 로 돈다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const DBFILE = path.join(os.tmpdir(), 'mobius-sub-deleted-' + process.pid + '.db');
try { fs.unlinkSync(DBFILE); } catch (e) { /* 없으면 그만 */ }
process.env.MOBIUS_SQLITE_PATH = DBFILE;

global.NOPRINT = 'true';
global.usecsebase = 'M'; global.usecseid = '/M'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const db = require(M('db'));
const db_sql = require(M('sql_action.js'));
const resource = require(M('resource.js'));

let conn = null;
const run = (qb) => new Promise((res, rej) => db.run(qb, conn, (err, out) => (err ? rej(new Error(JSON.stringify(out))) : res(out))));

function lookup(ri, ty, extra) {
    const pi = ri.slice(0, ri.lastIndexOf('/'));
    return Object.assign({ pi: pi, ri: ri, ty: ty, ct: '20261216T100000', st: 0, rn: ri.split('/').pop(),
        lt: '20261216T100000', et: '20291216T000000', sri: ty + '-' + ri.split('/').pop(), spi: '' }, extra || {});
}
async function sub(ri, net) {
    await run(db.k('lookup').insert(lookup(ri, 23)));
    await run(db.k('sub').insert({ ri: ri, pi: ri.slice(0, ri.lastIndexOf('/')), nu: '["http://h/x"]',
        enc: JSON.stringify(net === null ? {} : { net: net }), nct: '1', cr: 'C' }));
}

test.before(function (t, done) {
    db.connect(function (rsc) {
        assert.strictEqual(rsc, '1', 'SQLite 연결 실패 ' + rsc);
        db.getConnection(async function (code, c) {
            conn = c;
            for (const [ri, ty] of [['/M/a', 2], ['/M/a/c', 3], ['/M/a/c/d', 3], ['/M/a-b', 2], ['/M/ab', 2], ['/M/a_b', 2]]) {
                await run(db.k('lookup').insert(lookup(ri, ty)));
            }
            await run(db.k('cnt').insert({ ri: '/M/a/c', cr: 'C', mni: '10', mbs: '100', mia: '0', cni: '0', cbs: '0',
                li: '', or: '', disr: 'false' }));
            await sub('/M/a/s1', [2]);
            await sub('/M/a/s2', [3]);
            await sub('/M/a/c/s3', [1, 2]);
            await sub('/M/a/c/d/s4', null);          // net 이 없으면 1 — 삭제 알림을 받지 않는다
            await sub('/M/a-b/s5', [2]);             // 형제 — '/M/a' 의 자손이 아니다
            await sub('/M/ab/s6', [2]);
            await sub('/M/a_b/s7', [2]);             // LIKE 였다면 '_' 가 와일드카드다
            done();
        });
    });
});

test('select_subs_under — 그 리소스와 자손에 걸린 구독만, 형제는 아니다', async function () {
    const rows = await new Promise((res, rej) => db_sql.select_subs_under(conn, '/M/a', (err, r) => (err ? rej(err) : res(r))));
    assert.deepStrictEqual(rows.map((r) => r.pi + ' ' + r.ri),
        ['/M/a /M/a/s1', '/M/a /M/a/s2', '/M/a/c /M/a/c/s3', '/M/a/c/d /M/a/c/d/s4']);
    assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['cr', 'enc', 'nct', 'nec', 'nu', 'pi', 'ri']);
});

test('deleted_subs — net 2 인 구독만, 구독한 리소스별로 묶고 자손은 리소스를 읽어 둔다', async function () {
    const root = { ri: '/M/a', ty: 2, sri: '2-a', pi: '/M', rn: 'a' };
    const groups = await new Promise((res) => resource._deleted_subs({ db_connection: conn }, root, res));
    assert.deepStrictEqual(groups.map((g) => g.ri + ':' + g.rows.map((r) => r.ri).join(',')),
        ['/M/a:/M/a/s1', '/M/a/c:/M/a/c/s3']);
    assert.strictEqual(groups[0].res, root, '지운 리소스 자신은 받은 객체 그대로(응답과 같은 정리를 거친다)');
    assert.strictEqual(groups[1].res.ri, '/M/a/c');
    assert.strictEqual(String(groups[1].res.ty), '3');
    assert.strictEqual(String(groups[1].res.mni), '10', '자손은 타입 표까지 읽는다');
});

// 자손 어디에도 구독이 올 수 없는 타입은 묻지 않는다 — 판정은 부모·자식 타입 표(child_types.may_contain)다.
// cin 은 묻는다 — 그 아래 smd, 그 아래 구독을 만들 수 있다(2026-12-18, test/delete-subtree-types).
test('deleted_subs — 자손에 구독이 올 수 없는 타입(sub · lcp · mgmtObj)은 묻지 않는다', async function () {
    const orig = db_sql.select_subs_under;
    let asked = 0;
    db_sql.select_subs_under = (c, ri, cb) => { asked++; orig(c, ri, cb); };
    try {
        for (const ty of [23, 10, 13, '23']) {
            const g = await new Promise((res) => resource._deleted_subs({ db_connection: conn }, { ri: '/M/a/c/x', ty: ty }, res));
            assert.deepStrictEqual(g, []);
        }
        assert.strictEqual(asked, 0);
        await new Promise((res) => resource._deleted_subs({ db_connection: conn }, { ri: '/M/a/c', ty: 3 }, res));
        assert.strictEqual(asked, 1);
        await new Promise((res) => resource._deleted_subs({ db_connection: conn }, { ri: '/M/a/c/x', ty: 4 }, res));
        assert.strictEqual(asked, 2, 'cin 아래 smd 아래 구독이 올 수 있다');
    }
    finally { db_sql.select_subs_under = orig; }
});

test('deleted_subs — 읽다 실패하면 삭제를 막지 않고 알림만 건너뛴다', async function () {
    const orig = db_sql.select_subs_under;
    const e = console.error; const lines = []; console.error = (m) => lines.push(String(m));
    db_sql.select_subs_under = (c, ri, cb) => setImmediate(() => cb(new Error('boom'), null));
    try {
        const g = await new Promise((res) => resource._deleted_subs({ db_connection: conn }, { ri: '/M/a', ty: 2 }, res));
        assert.deepStrictEqual(g, []);
        assert.ok(lines.some((l) => /net 2/.test(l)), '실패를 남기지 않았다');
    }
    finally { db_sql.select_subs_under = orig; console.error = e; }
});

test('resource.delete 가 지우기 전에 읽고, 지운 뒤에 알린다', function () {
    const src = fs.readFileSync(M('resource.js'), 'utf8');
    const at = src.indexOf('exports.delete = function');
    const body = src.slice(at, src.indexOf('\n};', at));
    const read_at = body.indexOf('deleted_subs(request');
    const del_at = body.indexOf('delete_action(request');
    const send_at = body.indexOf('sgn.check_deleted(');
    assert.ok(read_at > 0 && del_at > read_at && send_at > del_at, '순서: deleted_subs → delete_action → sgn.check_deleted');
});
