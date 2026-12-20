/**
 * 마스터 기동 사슬 — 커넥션 1개(dbConnectionLimit 1)로도 뜬다(2026-12-18).
 *
 * 마스터가 커넥션 하나를 쥔 채 db_bootstrap.run 을 불렀고, 그 안이 커넥션을 하나 더 빌렸다. 풀이 1개면 두
 * 번째 대여가 영원히 기다려 워커를 하나도 포크하지 못했다 — 포트가 안 열리는데 마스터는 살아 있어 pm2 는
 * online 이고, 로그는 90초 뒤 [lease] 한 줄뿐이었다(로컬 MySQL 실측: 풀 1 은 100초 동안 안 뜸, 풀 2 는 3.6초).
 * conf_schema 는 1 을 허용한다.
 *
 * 순서를 마이그레이션 → 커넥션 → 포크 → cb.create 로 바꿨다. 사슬은 app.js 의 boot_master 가 의존성을 받아
 * 돌린다 — 여기서는 크기 1인 가짜 풀로, test/mysql/master-boot.test.js 는 진짜 mysql2 풀(1개)과 진짜
 * db_bootstrap.run 으로 돌린다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - 커넥션을 쥔 채 마이그레이션을 부름   → 크기 1 풀에서 사슬이 멈춘다(포크 없음)
 *   - 마이그레이션보다 포크가 먼저          → 순서 기록이 다르다
 *   - cb.create 뒤에 반납하지 않음          → 풀이 비지 않는다
 *   - 커넥션을 못 빌렸는데 포크             → fail 대신 fork 가 기록된다
 *   - 마스터 블록이 boot_master 를 안 씀    → 배선 시험이 잡는다
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = s + src.slice(s).search(/\n\}\r?\n/) + 2;          // 첫 칸의 닫는 중괄호까지
    assert.ok(e > s + 2, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-master-boot-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

// 크기 size 인 풀 — mysql2 풀과 같은 동작: 반납된 커넥션을 먼저 다시 내주고, 없으면 상한까지 새로 만들고,
// 상한이면 줄을 세운다. 반납되면 줄 맨 앞에 넘긴다.
function fake_pool(size, log, fail_code) {
    let made = 0;
    const idle = [], waiters = [];
    return {
        getConnection(cb) {
            if (fail_code) { setImmediate(() => cb(fail_code)); return; }
            if (idle.length) { const c = idle.pop(); setImmediate(() => cb('200', c)); }
            else if (made < size) { const c = { id: ++made }; setImmediate(() => cb('200', c)); }
            else { waiters.push(cb); }
        },
        release(c) {
            log.push('release ' + c.id);
            if (waiters.length) { const w = waiters.shift(); setImmediate(() => w('200', c)); }
            else { idle.push(c); }
        },
        state() { return { free: idle.length + (size - made), waiting: waiters.length }; }
    };
}

function boot(size, fail_code) {
    const boot_master = app_fn('boot_master');
    const log = [];
    const db = fake_pool(size, log, fail_code);
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ log, state: db.state(), stuck: true }), 500);
        const end = () => { clearTimeout(timer); setImmediate(() => resolve({ log, state: db.state(), stuck: false })); };
        boot_master({
            db: db,
            // db_bootstrap.run 과 같은 모양 — 자기 커넥션을 빌려 쓰고 반납한 뒤 부른다
            bootstrap: (cb) => db.getConnection((code, c) => {
                if (code !== '200') { log.push('bootstrap skipped'); cb(null); return; }
                log.push('bootstrap ' + c.id);
                setImmediate(() => { db.release(c); cb(null); });
            }),
            fork: () => log.push('fork'),
            create_cb: (c, release) => { log.push('create_cb ' + c.id); setImmediate(() => { release(); end(); }); },
            fail: () => { log.push('fail'); end(); }
        });
    });
}

test('커넥션 1개로 기동이 끝난다 — 마이그레이션이 먼저 빌려 쓰고 반납한 뒤 마스터가 빌린다', async function () {
    const r = await boot(1);
    assert.strictEqual(r.stuck, false, '기동 사슬이 멈췄다: ' + JSON.stringify(r));
    assert.deepStrictEqual(r.log, ['bootstrap 1', 'release 1', 'fork', 'create_cb 1', 'release 1']);
    assert.deepStrictEqual(r.state, { free: 1, waiting: 0 });
});

test('커넥션이 넉넉해도 순서는 같다', async function () {
    const r = await boot(25);
    assert.deepStrictEqual(r.log, ['bootstrap 1', 'release 1', 'fork', 'create_cb 1', 'release 1']);
    assert.deepStrictEqual(r.state, { free: 25, waiting: 0 });
});

test('커넥션을 못 빌리면 포크하지 않고 fail — 마이그레이션은 건너뛰고 지나간다', async function () {
    const r = await boot(1, '500-5');
    assert.deepStrictEqual(r.log, ['bootstrap skipped', 'fail']);
});

test('마스터 블록은 boot_master 로 기동하고, db_bootstrap.run 을 커넥션 콜백 안에서 부르지 않는다', function () {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const at = src.indexOf('if (cluster.isMaster) {');
    assert.ok(at > 0);
    const master = src.slice(at, src.indexOf('\n    else {', at));
    assert.match(master, /boot_master\(\{/);
    assert.match(master, /bootstrap:\s*db_bootstrap\.run/);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/mg, '');
    assert.strictEqual((code.match(/db_bootstrap\.run\(/g) || []).length, 0, 'db_bootstrap.run 을 직접 부르는 자리가 있다');
});
