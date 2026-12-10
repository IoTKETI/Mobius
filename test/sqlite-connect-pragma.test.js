'use strict';
// SQLite 어댑터의 connect 는 PRAGMA 를 하나씩, 앞 것이 끝난 뒤에 건다.
//
// PRAGMA case_sensitive_like 는 **에러 없이 무시될 수 있다.** 같은 커넥션에 실행 중인 문장
// (행을 내고 아직 finalize 되지 않은 문장)이 있으면 SQLite 가 LIKE 함수를 바꾸지 못하는데,
// 그래도 성공을 돌려준다. 그 커넥션은 닫힐 때까지 대소문자를 무시한다.
//
// journal_mode 가 그런 문장이다 — 행을 하나 내는 PRAGMA 라, db.run 이 한 번 step 하고
// finalize 를 콜백 뒤로 미룬다. 네 PRAGMA 를 기다리지 않고 한꺼번에 던지던 connect 는
// 그 틈에 case_sensitive_like 가 끼면 조용히 대소문자를 무시하는 워커를 만들었다.
// 실측(2026-12-10): 새 DB 에 18개 프로세스가 동시에 붙는 기동 10회에서 180개 중 4개.
// parity 대조에서 ?lbl= 이 5번에 1번꼴로 MySQL 과 갈리던 원인이다.
//
// 동시성은 시험에서 매번 재현되지 않는다. 그래서 진짜 드라이버를 쓰되 **순서만 최악으로**
// 몬다 — 드라이버가 실제로 허용하는 순서다(콜백 → 다음 연산 → finalize).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADAPTER = path.join(__dirname, '..', 'mobius', 'db', 'sqlite.js');
const real = require('sqlite3');
const DRIVER = require.resolve('sqlite3');

function tmp(tag) { return path.join(os.tmpdir(), 'mobius-pragma-' + tag + '-' + process.pid + '.db'); }
function wipe(f) { ['', '-wal', '-shm', '-journal'].forEach((s) => { try { fs.unlinkSync(f + s); } catch (e) { /* 없으면 그만 */ } }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ci_of(run_get) {
    return new Promise((resolve, reject) => run_get("select 'abc' like 'ABC' as ci", (e, row) => (e ? reject(e) : resolve(row.ci))));
}

// ── 전제: SQLite 가 그렇게 동작한다 ──────────────────────────────────────────
// 이 시험이 깨지면(드라이버·SQLite 를 올려서 무시하지 않게 됐다면) 아래 connect 의 주석과
// 이 파일의 근거가 낡은 것이다. 고칠 곳은 주석이지 connect 의 순서가 아니다.
test('전제 — 행을 낸 채 끝나지 않은 문장이 있으면 case_sensitive_like 가 에러 없이 무시된다', async () => {
    const f = tmp('premise');
    wipe(f);
    const d = new real.Database(f);
    try {
        const st = d.prepare('PRAGMA journal_mode = WAL');
        await new Promise((r, j) => st.get((e) => (e ? j(e) : r())));          // 한 번 step — 행을 냈다, 아직 실행 중
        const err = await new Promise((r) => d.run('PRAGMA case_sensitive_like = ON', (e) => r(e)));
        assert.strictEqual(err, null, '에러가 났다 — 그렇다면 무시가 아니라 실패라 로그로 보인다');
        assert.strictEqual(await ci_of((s, cb) => d.get(s, cb)), 1, '실행 중인 문장이 있어도 걸렸다 — 전제가 바뀌었다');
        await new Promise((r) => st.finalize(r));
        assert.strictEqual(await ci_of((s, cb) => d.get(s, cb)), 1, 'finalize 뒤에 저절로 걸렸다 — 전제가 바뀌었다');

        await new Promise((r) => d.run('PRAGMA case_sensitive_like = ON', r));  // 실행 중인 문장이 없을 때
        assert.strictEqual(await ci_of((s, cb) => d.get(s, cb)), 0);
    } finally {
        await new Promise((r) => d.close(r));
        wipe(f);
    }
});

// ── 순서를 최악으로 모는 드라이버 ────────────────────────────────────────────
// 진짜 sqlite3 위에 얹는다. 연산은 하나씩 내보내되, 앞 연산의 콜백이 끝나면 **finalize 보다
// 먼저** 다음 연산을 내보낸다. node-sqlite3 의 db.run / db.get 도 콜백 뒤에 finalize 한다 —
// 그 틈을 넓힐 뿐 없는 순서를 만들지 않는다. exec 와 all 은 드라이버가 콜백 전에 문장을
// 끝내므로(exec 는 finalize, all 은 DONE 까지 step) 그대로 둔다.
//
// 어댑터 쪽에서 본 것도 센다 — 콜백을 받기 전에 다음 연산을 던진 적이 있는가(inflight).
function gated_driver(opts) {
    const FINALIZE_LAG = 300;
    const queue = [];
    const seen = { issued: [], maxInflight: 0, inflightAtConnect: null };
    let busy = false, inflight = 0;

    function pump() { if (busy || queue.length === 0) { return; } busy = true; queue.shift()(); }
    function settle() { busy = false; pump(); }

    function wrap(d) {
        function issue(kind, sql, rest) {
            const cb = (typeof rest[rest.length - 1] === 'function') ? rest.pop() : null;
            seen.issued.push(sql);
            inflight++;
            seen.maxInflight = Math.max(seen.maxInflight, inflight);
            queue.push(function go() {
                function back(e, x) {
                    inflight--;
                    if (cb) { cb.call(this, e, x); }
                }
                if (opts && opts.drop && opts.drop.test(sql)) {     // 걸리지 않은 것처럼 — 에러 없이 지나간다
                    back(null);
                    return settle();
                }
                if (kind === 'exec' || kind === 'all') {
                    return real.Database.prototype[kind].call(d, sql, ...rest, function (e, x) { back.call(this, e, x); settle(); });
                }
                const st = real.Database.prototype.prepare.call(d, sql);
                st[kind](...rest, function (e, x) {
                    back.call(this, e, x);
                    settle();                                           // 다음 연산이 먼저 나간다
                    setTimeout(() => st.finalize(), FINALIZE_LAG);      // 그 뒤에 finalize
                });
            });
            pump();
            return d;
        }
        d.run = function (sql, ...rest) { return issue('run', sql, rest); };
        d.get = function (sql, ...rest) { return issue('get', sql, rest); };
        d.all = function (sql, ...rest) { return issue('all', sql, rest); };
        d.exec = function (sql, ...rest) { return issue('exec', sql, rest); };
        return d;
    }

    function Database(file, cb) { return wrap(new real.Database(file, cb)); }
    const mod = Object.assign({}, real, { Database: Database });
    mod.verbose = function () { return mod; };
    return { mod, seen, inflight: () => inflight, lag: FINALIZE_LAG };
}

// 어댑터를 그 드라이버로 새로 읽어 connect 한다. 끝나면 드라이버·환경·캐시를 되돌린다.
async function connect_with(driver, tag, after) {
    const f = tmp(tag);
    wipe(f);
    const savedDriver = require.cache[DRIVER];
    const savedPath = process.env.MOBIUS_SQLITE_PATH;
    require.cache[DRIVER] = { id: DRIVER, filename: DRIVER, loaded: true, exports: driver.mod };
    delete require.cache[ADAPTER];
    process.env.MOBIUS_SQLITE_PATH = f;
    const adapter = require(ADAPTER);
    adapter.applyConf({});
    const quiet = console.log; console.log = () => {};
    const errs = [];
    const origErr = console.error; console.error = (m) => errs.push(String(m));
    try {
        const rsc = await new Promise((r) => adapter.connect((x) => { driver.seen.inflightAtConnect = driver.inflight(); r(x); }));
        assert.strictEqual(rsc, '1');
        const ci = await ci_of((s, cb) => adapter.execute(null, s, [], (e, rows) => cb(e, rows && rows[0])));
        await after({ ci, errs, seen: driver.seen });
    } finally {
        console.log = quiet;
        console.error = origErr;
        await sleep(driver.lag + 50);                                // 미뤄 둔 finalize 가 끝나야 닫힌다
        await new Promise((r) => adapter.end(r));
        if (savedDriver) { require.cache[DRIVER] = savedDriver; } else { delete require.cache[DRIVER]; }
        delete require.cache[ADAPTER];
        if (savedPath === undefined) { delete process.env.MOBIUS_SQLITE_PATH; } else { process.env.MOBIUS_SQLITE_PATH = savedPath; }
        wipe(f);
    }
}

test('connect 는 PRAGMA 를 하나씩 끝내고 — 최악의 순서에서도 LIKE 가 대소문자를 구분한다', async () => {
    const driver = gated_driver();
    await connect_with(driver, 'order', async ({ ci, errs, seen }) => {
        const head = seen.issued.map((s) => s.split('\n')[0].slice(0, 40));
        assert.strictEqual(ci, 0, 'ABC 가 abc 에 걸린다 — case_sensitive_like 가 조용히 무시됐다: ' + JSON.stringify(head));
        // 순서는 묻지 않는다 — 하나씩 끝내면 어느 순서든 같다.
        const pragmas = seen.issued.filter((s) => /^PRAGMA /i.test(s));
        assert.deepStrictEqual(pragmas.map((s) => s.split('=')[0].trim()).sort(),
            ['PRAGMA case_sensitive_like', 'PRAGMA foreign_keys', 'PRAGMA journal_mode', 'PRAGMA synchronous'],
            'PRAGMA 넷이 다 나가야 한다');
        assert.strictEqual(seen.maxInflight, 1,
            '앞 연산의 콜백을 받기 전에 다음 연산을 던졌다 — 순서가 드라이버에 맡겨진다: ' + JSON.stringify(head));
        assert.strictEqual(seen.inflightAtConnect, 0, '끝나지 않은 연산이 있는데 연결 완료를 알렸다');
        assert.deepStrictEqual(errs.filter((m) => /LIKE|case_sensitive_like/.test(m)), [], '걸렸는데 안 걸렸다고 찍었다');
    });
});

test('case_sensitive_like 가 안 걸렸으면 기동은 계속하되 그 사실을 찍는다', async () => {
    // SQLite 는 무시해도 성공을 돌려주므로, 연결이 끝날 때 한 번 묻는 것이 유일한 신호다.
    const driver = gated_driver({ drop: /case_sensitive_like/i });
    await connect_with(driver, 'dropped', async ({ ci, errs }) => {
        assert.strictEqual(ci, 1, '시험 전제 — PRAGMA 를 떨궜으니 대소문자를 무시해야 한다');
        assert.ok(errs.some((m) => /LIKE 가 대소문자를 구분하지 않는다/.test(m) && /case_sensitive_like/.test(m)),
            '조용히 지나갔다: ' + JSON.stringify(errs));
    });
});
