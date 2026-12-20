'use strict';
// 주기 작업 둘(보존 정책 스윕 · 카운터 정합)은 마스터가 아니라 **자식 프로세스 하나**에서 돈다(2026-12-20).
//
// 마스터는 accept 루프이고 잡히지 않은 예외에도 죽지 않는다. 그래서 거기서 돌던 주기 작업이 멈추면 Mobius 를 통째로
// 재기동해야 다시 돌았다. 따로 떼면 그 프로세스만 끝내고 새로 띄우면 된다 — 프로세스가 끝나면 앞의 흐름도 함께
// 사라지므로 두 흐름이 겹치지 않는다.
//
// 세 조각이다:
//   mobius/jobs_child.js     마스터 쪽. 자식을 띄우고, 죽으면 **언제나** 다시 띄운다(간격을 늘려 가며)
//   mobius/jobs_process.js   자식의 진입점. 설정 → DB → 데이터 스위치 → 주기 작업, 굳으면 스스로 끝낸다
//   mobius/periodic_jobs.js  주기 작업 그 자체(옛 app.js 의 함수들 — test/latch · counter-reconcile-bounds)
//
// 무엇이 이 시험을 깨뜨리나:
//   - 기동 직후 죽었다고 다시 안 띄움(admin_child 의 정책) → 스윕이 조용히 멈춘다
//   - 간격을 안 늘림 → DB 가 죽어 있는 동안 초당 하나씩 프로세스를 띄운다
//   - 자식이 부모의 채널이 닫힌 것을 안 봄 → 재기동 뒤 주기 작업이 둘이 된다
//   - 굳은 것을 알리기만 함 → 옮긴 이유가 없다
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { fork } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-jobs-'));
const DB_FILE = path.join(DIR, 'jobs.db');
process.env.MOBIUS_SQLITE_PATH = DB_FILE;      // 어댑터가 읽기 전에, 자식도 물려받는다
global.usedb = 'sqlite';

const jobs_child = require('../mobius/jobs_child');

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function until(fn, ms, what) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) { return v; }
        if (Date.now() > end) { throw new Error(ms + 'ms 안에 안 됐다: ' + what); }
        await wait(50);
    }
}
function fakeFork() {
    const calls = [];
    function fk(script, args, opts) {
        const child = new EventEmitter();
        child.pid = 1000 + calls.length;
        child.killed = false;
        child.kill = function () { child.killed = true; };
        calls.push({ script, args, opts, child, at: Date.now() });
        return child;
    }
    fk.calls = calls;
    return fk;
}
function quietLog() {
    const lines = [];
    return { lines, log: (s) => lines.push('L ' + s), error: (s) => lines.push('E ' + s) };
}

// ── 마스터 쪽 (jobs_child) ────────────────────────────────────────────────

test('인자 없이, 출력을 물려받게 하나만 띄운다', function () {
    const fk = fakeFork();
    const h = jobs_child.start({ script: '/x/jobs_process.js', fork: fk, log: quietLog() });
    try {
        assert.strictEqual(fk.calls.length, 1);
        assert.strictEqual(fk.calls[0].script, '/x/jobs_process.js');
        assert.deepStrictEqual(fk.calls[0].args, []);
        assert.strictEqual(fk.calls[0].opts.stdio, 'inherit');
        assert.strictEqual(fk.calls[0].opts.windowsHide, true);
    } finally { h.stop(); }
});

test('기동 직후 죽어도 다시 띄운다 — 콘솔과 달리 안 도는 것을 놔두지 않는다', async function () {
    const fk = fakeFork();
    const lg = quietLog();
    const h = jobs_child.start({ script: 's', fork: fk, log: lg, minDelayMs: 5, maxDelayMs: 20 });
    try {
        fk.calls[0].child.emit('exit', 1, null);
        await until(() => fk.calls.length === 2, 500, '두 번째 기동');
        assert.ok(lg.lines.some((l) => /^E .*code=1.*다시 띄운다/.test(l)), lg.lines.join(' | '));
    } finally { h.stop(); }
});

test('거듭 죽으면 간격을 두 배씩 늘리고 상한에서 멈춘다, 오래 살았으면 처음 간격으로 되돌린다', function () {
    const d = (opts) => jobs_child._next_delay(Object.assign({ minDelayMs: 1000, maxDelayMs: 60000, healthyMs: 60000 }, opts));
    const seq = [];
    let prev = 0;
    for (let i = 0; i < 8; i++) { prev = d({ prev: prev, livedMs: 300 }); seq.push(prev); }
    assert.deepStrictEqual(seq, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    assert.strictEqual(d({ prev: 60000, livedMs: 60000 }), 1000, '1분 넘게 살았으면 새 일로 본다');
});

test('fork 자체가 실패해도 다시 시도하고, error 와 exit 가 함께 와도 하나만 띄운다', async function () {
    const fk = fakeFork();
    const h = jobs_child.start({ script: 's', fork: fk, log: quietLog(), minDelayMs: 5, maxDelayMs: 5 });
    try {
        fk.calls[0].child.emit('error', new Error('spawn EAGAIN'));
        fk.calls[0].child.emit('exit', null, null);
        await wait(60);
        assert.strictEqual(fk.calls.length, 2, '두 프로세스가 겹쳐 돈다');
    } finally { h.stop(); }
});

test('stop 은 자식을 죽이고, 예약된 재기동도 거둔다', async function () {
    const fk = fakeFork();
    const h = jobs_child.start({ script: 's', fork: fk, log: quietLog(), minDelayMs: 20, maxDelayMs: 20 });
    fk.calls[0].child.emit('exit', 1, null);
    h.stop();
    await wait(60);
    assert.strictEqual(fk.calls.length, 1);

    const fk2 = fakeFork();
    const h2 = jobs_child.start({ script: 's', fork: fk2, log: quietLog() });
    h2.stop();
    assert.strictEqual(fk2.calls[0].child.killed, true);
});

// ── 실물 (jobs_process) — 진짜 자식 프로세스, 진짜 SQLite 파일 ────────────

const CONF = path.join(DIR, 'conf.json');
fs.writeFileSync(CONF, JSON.stringify({ db: 'sqlite', purgeSweepMs: 1000 }), 'utf8');

// 진입점은 루트의 conf.json 을 읽는다. 시험은 같은 run 을 임시 conf 로 부른다.
function wrapper(name, opts, before) {
    const file = path.join(DIR, name);
    fs.writeFileSync(file, (before || '') + '\nrequire(' + JSON.stringify(path.join(ROOT, 'mobius', 'jobs_process.js')) +
                     ').run(' + JSON.stringify(Object.assign({ file: CONF }, opts)) + ');\n', 'utf8');
    return file;
}
function spawn(file) {
    const child = fork(file, [], { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    child.out = '';
    child.stdout.on('data', (b) => { child.out += b; });
    child.stderr.on('data', (b) => { child.out += b; });
    child.exited = new Promise((res) => child.once('exit', (code, signal) => res({ code, signal })));
    return child;
}

let db = null, conn = null;
const raw = (s) => new Promise((res, rej) => db.execRaw(s, conn, (e, r) => (e ? rej(new Error(String((r && r.message) || r) + ' — ' + s)) : res(r))));

async function seed(name, mni, n, from) {
    const ri = '/M/' + name;
    if (!from) {
        await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values ('/M', '" + ri +
                  "', 3, '20260101T000001', 0, '" + name + "', '20260101T000001', '99991231T235959', '', '', '', '', '" + ri + "', '')");
        await raw("insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, \"or\", disr) values ('" + ri + "', '', '" + mni +
                  "', '1000000', '0', '0', '0', '', '', '0')");
    }
    for (let i = from || 0; i < (from || 0) + n; i++) {
        const c = ri + '/c' + i;
        const ct = '20260101T' + String(100000 + i);
        await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) values ('" + ri + "', '" + c +
                  "', 4, '" + ct + "', 0, 'c" + i + "', '" + ct + "', '99991231T235959', '', '', '', '', '" + c + "', '', '10')");
        await raw("insert into cin (ri, pi, cr, cnf, cs, \"or\", con) values ('" + c + "', '" + ri + "', '', 'text/plain:0', '10', '', 'x')");
    }
    return ri;
}
async function count(ri) {
    const rows = await new Promise((res, rej) => db.run(db.raw("select count(*) as n from lookup where pi = ? and ty = 4", [ri]), conn,
        (e, r) => (e ? rej(new Error(String(r))) : res(r))));
    return Number(rows[0].n);
}

test.before(async () => {
    db = require('../mobius/db');
    const q = console.log; console.log = () => {};
    try {
        conn = await new Promise((resolve, reject) => db.connect((r) => {
            if (r !== '1') { return reject(new Error('connect ' + r)); }
            db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
        }));
    } finally { console.log = q; }
});
test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require('../mobius/db/sqlite').end(r));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* 윈도우가 잠깐 쥐고 있을 수 있다 */ }
});

test('실물 — 자식이 한도를 넘긴 컨테이너를 정리하고, 부모의 채널이 닫히면 끝난다', async function () {
    const ri = await seed('a', 2, 6);
    const child = spawn(wrapper('a.js'));
    try {
        await until(async () => (await count(ri)) === 2, 15000, '스윕이 6건을 2건으로\n' + child.out);
        child.disconnect();
        const r = await Promise.race([child.exited, wait(5000).then(() => 'timeout')]);
        assert.notStrictEqual(r, 'timeout', '부모가 사라졌는데 계속 돈다 — 재기동하면 주기 작업이 둘이 된다');
        assert.strictEqual(r.code, 0);
    } finally { child.kill('SIGKILL'); }
});

test('실물 — 죽이면 마스터 쪽이 다시 띄우고 정리가 이어진다', async function () {
    const ri = await seed('b', 2, 5);
    const file = wrapper('b.js');
    const kids = [];
    const h = jobs_child.start({ script: file, log: quietLog(), minDelayMs: 50, maxDelayMs: 50,
        fork: () => { const c = spawn(file); kids.push(c); return c; } });
    try {
        await until(async () => (await count(ri)) === 2, 15000, '첫 프로세스의 스윕');
        kids[0].kill('SIGKILL');
        await until(() => kids.length === 2, 5000, '두 번째 프로세스');
        await seed('b', 2, 4, 5);
        await until(async () => (await count(ri)) === 2, 15000, '두 번째 프로세스의 스윕\n' + kids[1].out);
    } finally { h.stop(); await Promise.all(kids.map((k) => k.exited)); }
});

test('실물 — 주기 작업이 굳으면(커넥션이 영영 안 온다) 스스로 1 로 끝낸다', async function () {
    // 스위치를 읽은 다음부터 대여가 콜백을 주지 않는다 — mysql2 의 대기열에는 시간 상한이 없다.
    const file = wrapper('stuck.js', { file: path.join(DIR, 'stuck.json'), watchMs: 100, minStaleMs: 0 },
        "var db = require(" + JSON.stringify(path.join(ROOT, 'mobius', 'db')) + ");\n" +
        'var real = db.getConnection, n = 0;\n' +
        'db.getConnection = function (cb) { if (n++ < 1) { return real.call(db, cb); } };');
    fs.writeFileSync(path.join(DIR, 'stuck.json'), JSON.stringify({ db: 'sqlite', latchStaleMs: 300 }), 'utf8');
    const child = spawn(file);
    try {
        const r = await Promise.race([child.exited, wait(15000).then(() => 'timeout')]);
        assert.notStrictEqual(r, 'timeout', '굳은 채로 살아 있다\n' + child.out);
        assert.strictEqual(r.code, 1, child.out);
        assert.match(child.out, /\[latch\] reconcile_counters/, child.out);
    } finally { child.kill('SIGKILL'); }
});

test('임계가 정상 진전 간격(약 100초)보다 짧으면 받지 않는다 — 굳었다고 보면 프로세스를 끝내므로 멀쩡한 것을 끝낸다', function () {
    const schema = require('../mobius/conf_schema');
    const latch = require('../mobius/latch');
    const ok = (v) => schema.validate('latchStaleMs', v).ok;
    assert.strictEqual(ok(0), true, '0 은 감시 끔');
    assert.strictEqual(ok(latch.MIN_STALE_MS), true);
    assert.strictEqual(ok(latch.MIN_STALE_MS - 1), false);
    assert.strictEqual(ok(1000), false);
});

test('실물 — 깨진 conf.json 이면 기본값으로 진행하지 않고 1 로 끝낸다 (다른 DB 에 붙지 않는다)', async function () {
    const bad = path.join(DIR, 'bad.json');
    fs.writeFileSync(bad, '{"db": "mys', 'utf8');
    const child = spawn(wrapper('bad.js', { file: bad }));
    const r = await Promise.race([child.exited, wait(15000).then(() => 'timeout')]);
    child.kill('SIGKILL');
    assert.strictEqual(r.code, 1, child.out);
    assert.strictEqual(fs.readFileSync(bad, 'utf8'), '{"db": "mys', '파일을 건드렸다');
});

test('실물 — 데이터 스위치를 못 읽으면 돌지 않고 1 로 끝낸다 (카운터를 두 번 세지 않는다)', async function () {
    const file = wrapper('noswitch.js', {},
        "var db = require(" + JSON.stringify(path.join(ROOT, 'mobius', 'db')) + ");\n" +
        "db.getConnection = function (cb) { setImmediate(function () { cb('500-5'); }); };");
    const child = spawn(file);
    const r = await Promise.race([child.exited, wait(15000).then(() => 'timeout')]);
    child.kill('SIGKILL');
    assert.notStrictEqual(r, 'timeout', child.out);
    assert.strictEqual(r.code, 1, child.out);
});

test('실물 — 사람이 직접 띄우면(부모 없음) 돌지 않고 끝난다 — 주기 작업이 둘이 되지 않게', function () {
    const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'mobius', 'jobs_process.js')],
        { cwd: ROOT, encoding: 'utf8', timeout: 15000, windowsHide: true });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /마스터가 띄운다/);
});
