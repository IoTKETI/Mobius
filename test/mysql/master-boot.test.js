'use strict';
// 마스터 기동 사슬이 진짜 mysql2 풀 1개로 끝난다 (2026-12-18).
//
// 짝은 test/master-boot.test.js(가짜 풀)다. 여기서는 풀 크기 1 이 정말 1 인지(두 번째 대여가 기다린다)를
// 먼저 보고, app.js 의 boot_master 를 진짜 파사드 · 진짜 db_bootstrap.run(이 DB 에서는 010 을 적용한다 —
// schema-fresh 시험과 같다)으로 돌린다. 포크와 cb.create 는 대역이다 — cb.create 자리는 받은 커넥션으로
// 질의 하나를 실행해 그 커넥션이 살아 있는지 본다.
//
// 커넥션을 쥔 채 마이그레이션을 부르는 옛 순서는 여기서 15초 동안 포크하지 못하고 실패한다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lane = require('./_lane');

const ROOT = lane.ROOT;
const DB = path.join(ROOT, 'mobius', 'db');
const ADAPTER = path.join(DB, 'mysql.js');
const BOOTSTRAP = path.join(ROOT, 'mobius', 'db_bootstrap.js');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = s + src.slice(s).search(/\n\}\r?\n/) + 2;          // 첫 칸의 닫는 중괄호까지
    assert.ok(e > s + 2, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-mysql-master-boot-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

const saved = { limit: global.use_db_connection_limit, queue: global.use_db_queue_limit };
let db = null;

test.before(async () => {
    await lane.fresh();
    global.use_db_connection_limit = 1;
    global.use_db_queue_limit = 0;
    // 풀은 connect 때 만들어진다 — 위 두 값을 세운 뒤 파사드 · 어댑터 · 부트스트랩을 새로 읽는다
    [DB, ADAPTER, BOOTSTRAP].forEach((m) => { delete require.cache[require.resolve(m)]; });
    global.usedb = 'mysql';
    db = require(DB);
    db.applyConf({ dbpass: lane.dbpass(), dbName: lane.DB_NAME });
    await new Promise((res, rej) => db.connect((rsc) => (rsc === '1' ? res() : rej(new Error('파사드 연결 실패 ' + rsc)))));
});

test.after(async () => {
    await new Promise((done) => require(ADAPTER).end(() => done()));
    global.use_db_connection_limit = saved.limit;
    global.use_db_queue_limit = saved.queue;
});

test('풀 크기가 정말 1 이다 — 하나를 쥐고 있으면 두 번째 대여는 반납될 때까지 기다린다', async () => {
    const a = await new Promise((res, rej) => db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error(code)))));
    let b = null;
    const got_b = new Promise((res) => db.getConnection((code, c) => { b = c; res(code); }));
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(b, null, '풀이 두 번째 커넥션을 내줬다 — 크기 1 이 안 먹는다');
    db.release(a);
    assert.strictEqual(await got_b, '200');
    db.release(b);
});

test('boot_master 가 커넥션 1개로 마이그레이션 → 포크 → cb.create → 반납까지 간다', async () => {
    const boot_master = app_fn('boot_master');
    const bootstrap = require(BOOTSTRAP);
    const steps = [];
    const quiet = { log: console.log, error: console.error };
    console.log = () => {}; console.error = () => {};
    let r;
    try {
        r = await Promise.race([
            new Promise((resolve) => boot_master({
                db: db,
                bootstrap: (cb) => bootstrap.run(() => { steps.push('bootstrap'); cb(); }),
                fork: () => steps.push('fork'),
                create_cb: (conn, release) => {
                    steps.push('create_cb');
                    db.run(db.raw('select database() as d'), conn, (err, rows) => {
                        steps.push(err ? 'query error' : 'query ' + (rows[0].d || rows[0].D));
                        release();
                        resolve('done');
                    });
                },
                fail: () => { steps.push('fail'); resolve('fail'); }
            })),
            new Promise((resolve) => setTimeout(() => resolve('stuck'), 15000))
        ]);
    } finally { console.log = quiet.log; console.error = quiet.error; }
    assert.strictEqual(r, 'done', '기동 사슬이 끝나지 않았다: ' + r + ' ' + JSON.stringify(steps));
    assert.deepStrictEqual(steps, ['bootstrap', 'fork', 'create_cb', 'query ' + lane.DB_NAME]);

    // 마이그레이션이 정말 돌았다 — 새 DB 에 남아 있던 010 을 적용했다
    const c = lane.rawConnection(lane.DB_NAME);
    try {
        const rows = await lane.q(c, "select id from schema_migrations where id = '010-server-durability'");
        assert.strictEqual(rows.length, 1, '010 이 이력에 없다 — db_bootstrap.run 이 커넥션을 못 얻고 건너뛰었다');
    } finally { c.end(); }

    // 반납했다 — 다시 빌릴 수 있다
    const again = await Promise.race([
        new Promise((res) => db.getConnection((code, c2) => { if (code === '200') { db.release(c2); } res(code); })),
        new Promise((res) => setTimeout(() => res('stuck'), 3000))
    ]);
    assert.strictEqual(again, '200', 'cb.create 뒤에 커넥션이 반납되지 않았다');
});
