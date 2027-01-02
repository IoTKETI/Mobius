'use strict';
// 지우기 · 다시 만들기를 실제 MySQL 위의 라우트로 본다 — test/trash-recreate.test.js 와 test/trash-delete.test.js(SQLite)의 짝이다.
// 스텁과 SQLite 가 못 보는 것: 트랜잭션 안의 스냅숏(REPEATABLE READ)이 방금 끝난 삭제를 보는가, 문장을 MySQL 이 받고 인덱스를 타는가.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');
const lib = require('../lib/trash_tree');
const http_cse = require('../lib/http_cse');
const p = lib.p;

lib.stub_sgn();
let f = null, cse = null, T = null, env = null, trash = null;
const M = (n) => require(path.join(lane.ROOT, 'mobius', n));
const log = console.log;
const all = async (s, a) => JSON.parse(JSON.stringify(await T.raw(s, a)));
const move = async (ri, conn) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(conn || env.conn, row, { fr: 'CAE1' }, cb));
};
const made = async (pi, ty, body) => { const r = await cse.post(pi, ty, body); return [r.status, r.rsc]; };
const shown = async (ri) => { const b = (await cse.get(ri)).body['m2m:cnt']; return { cni: b.cni, cbs: b.cbs }; };
async function counted(ri) {
    const c = await T.one('select count(*) n, coalesce(sum(cs), 0) b from cin where pi = ?', [ri]);
    const s = await T.one('select cni, cbs from cnt where ri = ?', [ri]);
    assert.deepStrictEqual([Number(s.cni), Number(s.cbs)], [Number(c.n), Number(c.b)], ri);
}

test.before(async () => {
    console.log = () => {};
    await http_cse.globals({ db: 'mysql' });
    await lane.fresh();
    f = await lane.facade();
    env = { db: f.db, conn: f.conn, sql: M('sql_action.js') };
    trash = M('trash.js');
    await new Promise((res) => M('db_bootstrap.js').readDataSwitches(res));
    cse = await http_cse.serve(env);
    T = cse.T;
    await T.seed();
});
test.after(async () => { console.log = log; if (cse) { await cse.stop(); } if (f) { await f.close(); } });

// 새로 설치한 서버의 표는 몇 줄뿐이다. 그때 MySQL 은 `ri in (…)` 를 인덱스로 찾지 않고 표를 다 훑는 쪽을 고르고, 잠그는 문장이면 훑은
// 행까지 잠그거나 남이 잠근 행을 기다린다 — 상관없는 요청과 교착한다.
test('잠그는 문장은 표가 작아도 전체를 훑지 않는다', async () => {
    const A = '/Mobius/tiny', c = A + '/c', adapter = M('db/mysql.js'), real = adapter.execute, bad = [], seen = new Set();
    adapter.execute = function (conn, s, b, cb, opts) {
        if (!/^(update|delete) | for update$/.test(s)) { return real.apply(adapter, arguments); }
        real.call(adapter, conn, 'explain ' + s, b, (e, plan) => {
            const shape = s.replace(/\(\?(, \?)*\)/g, '(…)').slice(0, 110);
            seen.add(shape);
            (plan || []).forEach((r) => { if (r.type === 'ALL' || r.type === 'index') { bad.push(r.table + ' ' + r.type + ' ' + shape); } });
            real.call(adapter, conn, s, b, cb, opts);
        });
    };
    try {
        await T.ae('/Mobius', 'tiny', 'CTINY'); await T.cnt(A, 'c');
        for (let i = 0; i < 25; i++) { await T.cnt(c, 'k' + i); await T.sub(c, 's' + i); }
        const later = new Date(Date.now() + 5000).toISOString().replace(/[-:]/g, '').slice(0, 15);
        for (let i = 0; i < 60; i++) { await T.cin(c, 'i' + i, '0123456789', { ct: later }); }
        await T.smd(c + '/i1', 'd');
        const gone = async (ri) => { assert.strictEqual((await cse.del(ri)).status, 200); return Number((await T.one('select max(tid) n from trash')).n); };
        const back = async (tid) => { const r = await p((cb) => trash.restore(env.conn, tid, cb)); assert.ok(r.restored, JSON.stringify(r)); await p((cb) => trash.finish_restore(env.conn, r, cb)); };
        const first = await gone(c);
        assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c' } }), [201, 2001]);
        await back(first);
        await back(await gone(A));
        await gone(A);
        while ((await p((cb) => trash.purge_tick(env.conn, { now: '20990101T000000' }, cb))).more) { /* 끝까지 */ }
        const days = global.trash_days; global.trash_days = 0;       // 바로 지우는 길
        try {
            await T.ae('/Mobius', 'tiny', 'CTINY'); await T.cnt(A, 'c'); await T.cnt(A, 'c2');
            assert.strictEqual((await cse.del(A)).status, 200);
        } finally { global.trash_days = days; }
    } finally { adapter.execute = real; }
    assert.ok(seen.size > 15, '문장이 ' + seen.size + '종류뿐이다');
    assert.deepStrictEqual([...new Set(bad)], []);
});

test('다시 만든 컨테이너는 비어 보이고, 옛 cin 의 이름을 다시 쓸 수 있다', async () => {
    const A = '/Mobius/ae1', C1 = A + '/c1';
    await move(C1);
    assert.strictEqual((await cse.get(C1 + '/cinA')).status, 404);
    assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c1' } }), [201, 2001]);
    assert.deepStrictEqual(await shown(C1), { cni: 0, cbs: 0 });
    for (const u of ['/la', '/ol', '/cinA', '/cinC']) { assert.strictEqual((await cse.get(C1 + u)).status, 404, u); }
    assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'new' } }), [201, 2001]);
    assert.deepStrictEqual(await made(C1, 23, { 'm2m:sub': { rn: 'cinB', nu: ['http://127.0.0.1:1/n'] } }), [201, 2001]);
    assert.deepStrictEqual(await made(C1, 4, { 'm2m:cin': { rn: 'cinA', con: 'z' } }), [409, 4105]);
    assert.deepStrictEqual(await shown(C1), { cni: 1, cbs: 3 });
    assert.deepStrictEqual(await T.one('select cri, hn, hb from cnt_hide where ri = ?', [C1]), { cri: C1 + '/cinC', hn: 1, hb: 10 });
    assert.deepStrictEqual(await T.one('select cni, cbs from trash_cnt where ri = ?', [C1]), { cni: 1, cbs: 10 });
    await counted(C1);
});

test('같은 초의 옛 cin 은 1초 앞으로 옮기고, 컨테이너의 cin 을 다 훑지 않는다', async () => {
    const A = '/Mobius/ae1', c = A + '/fast';
    await T.cnt(A, 'fast');
    const later = new Date(Date.now() + 5000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    for (const n of ['mm', 'zz']) { await T.cin(c, n, '0123456789', { ct: later }); }
    await move(c);
    const tap = lane.recordingTap();
    try { assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'fast' } }), [201, 2001]); } finally { tap.restore(); }
    assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { rn: 'aa', con: '12' } }), [201, 2001]);
    assert.strictEqual((await cse.get(c + '/aa')).status, 200);
    assert.deepStrictEqual(await shown(c), { cni: 1, cbs: 2 });
    await counted(c);
    const plan_of = async (re) => { const hit = tap.seen.filter((s) => re.test(s.sql)).pop(); return (await all('explain ' + hit.sql, hit.bindings))[0]; };
    const pick = await plan_of(/^select `ri` from lookup .* and `ct` >= \?/);
    assert.strictEqual(pick.key, 'idx_lookup_pi_ty_ct', JSON.stringify(pick));
    const write = await plan_of(/^update lookup force index \(ri_UNIQUE\) set `ct`/);
    assert.ok(write.type !== 'ALL' && write.key === 'ri_UNIQUE', JSON.stringify(write));
});

test('지우는 트랜잭션이 끝나기 전에 온 생성은 기다렸다가 그 기록을 본다', async () => {
    const A = '/Mobius/ae1', c = A + '/race';
    await T.cnt(A, 'race');
    for (const n of ['a', 'b']) { await T.cin(c, n); }
    const other = await new Promise((res, rej) => f.db.getConnection((code, cn) => (code === '200' ? res(cn) : rej(new Error(code)))));
    let create = null;
    try {
        await p((cb) => f.db.transaction(other, (t, done) => {
            T.one('select ri, pi, ty from lookup where ri = ?', [c]).then((row) => trash.move(t, row, { fr: 'CAE1' }, (e, r) => {
                if (e) { return done(e, r); }
                create = made(A, 3, { 'm2m:cnt': { rn: 'race' } });       // 아직 커밋하지 않았다 — 이름은 옛 행이 쥐고 있다
                setTimeout(() => done(null, r), 300);
            }));
        }, cb));
    } finally { f.db.release(other); }
    assert.deepStrictEqual(await create, [201, 2001]);
    assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
    assert.strictEqual((await T.one('select hn from cnt_hide where ri = ?', [c])).hn, 2);
    await counted(c);
});

test('지우는 트랜잭션이 끝나기 전에 온 자식 생성은 기다렸다가 404 이고, 부모 없는 리소스를 남기지 않는다', async () => {
    const A = '/Mobius/ae1', c = A + '/going';
    await T.cnt(A, 'going');
    const other = await new Promise((res, rej) => f.db.getConnection((code, cn) => (code === '200' ? res(cn) : rej(new Error(code)))));
    let kids = null;
    try {
        await p((cb) => f.db.transaction(other, (t, done) => {
            T.one('select ri, pi, ty from lookup where ri = ?', [c]).then((row) => trash.move(t, row, { fr: 'CAE1' }, (e, r) => {
                if (e) { return done(e, r); }
                // 대상 조회와 권한 검사는 아직 커밋하지 않은 옛 행을 보고 지나간다
                kids = Promise.all([made(c, 3, { 'm2m:cnt': { rn: 'kid' } }), made(c, 23, { 'm2m:sub': { rn: 'ks', nu: ['http://127.0.0.1:1/n'] } })]);
                setTimeout(() => done(null, r), 300);
            }));
        }, cb));
    } finally { f.db.release(other); }
    assert.deepStrictEqual(await kids, [[404, 4004], [404, 4004]]);
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/ae1/going%'"), []);
});

test('라우트로 지운다 — 자손까지 휴지통에 있고, cin 아래 semanticDescriptor 는 cin 과 함께 지워진다', async () => {
    await T.ae('/Mobius', 'del', 'CDEL'); await T.cnt('/Mobius/del', 'c'); await T.cin('/Mobius/del/c', 'x'); await T.smd('/Mobius/del/c/x', 'd');
    await T.cin('/Mobius/del/c', 'y'); await T.smd('/Mobius/del/c/y', 'd'); await T.sub('/Mobius/del/c/y/d', 's');
    assert.strictEqual((await cse.del('/Mobius/del/c/y')).status, 200);
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/del/c/y%'"), []);
    assert.strictEqual((await cse.del('/Mobius/del', 'CDEL')).status, 200);
    const t = await T.one("select tid, fr, n from trash where path = '/Mobius/del'");
    assert.deepStrictEqual([t.fr, t.n], ['CDEL', 3]);
    assert.deepStrictEqual(await T.ris('ri = ? or ri like ?', ['~' + t.tid, '~' + t.tid + '/%']), ['~' + t.tid, '~' + t.tid + '/c', '~' + t.tid + '/c/x/d']);
    for (const u of ['/Mobius/del', '/CDEL', '/Mobius/del/c/x', '/Mobius/del/c/x/d']) { assert.strictEqual((await cse.get(u)).status, 404, u); }
});

test('한 AE 를 지우고 다시 만들고 그 아래를 만드는 일이 겹쳐도 교착이 없고, 부모 없는 리소스가 없고, 개수가 맞다', async () => {
    const A = '/Mobius/hot', C = A + '/c', adapter = M('db/mysql.js');
    const errors = [], real = adapter.execute;
    adapter.execute = function (conn, s, b, cb, opts) {
        return real.call(adapter, conn, s, b, (e, r) => { if (e && e.code !== 'ER_DUP_ENTRY') { errors.push(e.code + ' ' + s.slice(0, 160)); } cb(e, r); }, opts);
    };
    let n = 0;
    const seen = {};
    const ops = [
        () => cse.del(A), () => cse.del(C),
        () => cse.post('/Mobius', 2, { 'm2m:ae': { rn: 'hot', api: 'N1', rr: true } }, 'CHOT'),
        () => cse.post(A, 3, { 'm2m:cnt': { rn: 'c' } }), () => cse.post(C, 3, { 'm2m:cnt': { rn: 'k' + (n++ % 5) } }),
        () => cse.post(C, 23, { 'm2m:sub': { rn: 's' + (n++ % 5), nu: ['http://127.0.0.1:1/n'] } }),
        // 이름이 번호 순이라 같은 초에 만든 것끼리도 나중 것이 뒤다
        () => cse.post(C, 4, { 'm2m:cin': { rn: 'i' + String(1e6 + n++), con: '0123456789' } }),
        () => cse.post(C, 4, { 'm2m:cin': { rn: 'i' + String(1e6 + n++), con: '0123456789' } })
    ];
    // 지우기가 너무 잦으면 만들기가 모두 404 다 — 지우기는 세 바퀴에 한 번
    const want = ['0:200', '2:201', '3:201', '4:201', '5:201', '6:201'];
    const round = () => Promise.all(ops.map(async (op, k) => {
        for (let i = 0; i < 40; i++) {
            if (k < 2 && i % 3) { await new Promise((r) => setTimeout(r, 12)); continue; }
            const r = await op();
            const key = k + ':' + r.status; seen[key] = (seen[key] || 0) + 1;
            assert.ok([200, 201, 403, 404, 409].includes(r.status), k + ' ' + r.status + ' ' + JSON.stringify(r.body) + ' ' + errors.join('\n'));
        }
    }));
    // 요구한 결과가 모두 나올 때까지 세 번까지 더 돈다 — 겹치는 순서는 그때그때 다르다
    try {
        for (let turn = 0; turn < 3 && want.some((k) => !seen[k]); turn++) { await round(); }
    } finally { adapter.execute = real; }
    assert.deepStrictEqual(errors, []);
    for (const k of want) { assert.ok(seen[k] > 0, k + ' 이 한 번도 없다 ' + JSON.stringify(seen)); }

    // cin 이 아닌 행은 모두 부모가 있다(휴지통 안은 cin 이 옮겨 오지 않아 그 아래 semanticDescriptor 의 부모가 없다)
    assert.deepStrictEqual(await all("select l.ri from lookup l left join lookup q on q.ri = l.pi where l.ty <> 4 and q.ri is null and l.pi <> '' and l.ri not like '~%'"), []);
    // 살아 있으면 보이는 개수는 경계 위에 실제로 있는 cin 수다
    await made('/Mobius', 2, { 'm2m:ae': { rn: 'hot', api: 'N1', rr: true } });
    await made(A, 3, { 'm2m:cnt': { rn: 'c' } });
    const h = await T.one('select ct, cri from cnt_hide where ri = ?', [C]) || { ct: '', cri: '' };
    const real_n = Number((await T.one('select count(*) n from lookup where pi = ? and ty = 4 and (ct > ? or (ct = ? and ri > ?))', [C, h.ct, h.ct, h.cri])).n);
    assert.strictEqual((await shown(C)).cni, real_n);
    assert.strictEqual((await cse.get('/Mobius?fu=1&ty=4')).body['m2m:uril'].filter((u) => u.indexOf('Mobius/hot/c/') === 0).length, real_n);
});

// ── 비우는 배치 ─────────────────────────────────────────────────────────────
const LATER = '20990101T000000';
const empty_all = async (conn) => { while ((await p((cb) => trash.purge_tick(conn || env.conn, { now: LATER }, cb))).more) { /* 끝까지 */ } };
// 누가 잠금을 기다릴 때까지(5초까지) — 정해 둔 시간만 기다리면 바쁜 컴퓨터에서는 그 요청이 아직 거기 닿지 않았다
const waiting = async () => {
    for (let i = 0; i < 500; i++) {
        if (Number((await T.one("select count(*) n from performance_schema.data_locks where object_schema = database() and lock_status = 'WAITING'")).n)) { return; }
        await new Promise((r) => setTimeout(r, 10));
    }
};
const borrow = () => new Promise((res, rej) => f.db.getConnection((code, cn) => (code === '200' ? res(cn) : rej(new Error(code)))));

test('배치의 조각이 열려 있는 동안 온 같은 이름의 컨테이너 생성은 기다렸다가, 남은 것만 경계 아래에 둔다', async () => {
    const A = '/Mobius/pg', c = A + '/c', sql = env.sql;
    await empty_all();
    await T.ae('/Mobius', 'pg', 'CPG'); await T.cnt(A, 'c');
    for (let i = 0; i < 25; i++) { await T.cin(c, 'i' + String(i).padStart(2, '0')); }
    await move(c);
    const other = await borrow(), real = sql.delete_cin_one;
    let k = 0, create = null, done_early = false, r = null;
    sql.delete_cin_one = function (conn, ri, cb) {
        if (++k !== 5) { return real(conn, ri, cb); }
        create = made(A, 3, { 'm2m:cnt': { rn: 'c' } });
        create.then(() => { done_early = done_early || !open; });
        waiting().then(() => { open = true; real(conn, ri, cb); });
    };
    let open = false;
    try { r = await p((cb) => trash.purge_tick(other, { now: LATER }, cb)); } finally { sql.delete_cin_one = real; f.db.release(other); }
    assert.deepStrictEqual(await create, [201, 2001]);
    assert.strictEqual(done_early, false, '조각이 끝나기 전에 만들어졌다');
    assert.deepStrictEqual([r.entries, r.cins, r.more], [1, 10, false]);
    assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
    assert.deepStrictEqual(await T.one('select hn, hb from cnt_hide where ri = ?', [c]), { hn: 15, hb: 150 });
    await counted(c);
    assert.deepStrictEqual(await all('select * from trash'), []);
    assert.deepStrictEqual(await all('select * from trash_cnt'), []);
});

test('비우는 문장은 표를 전수로 읽지 않는다', async () => {
    const A = '/Mobius/pg';
    await T.sub(A + '/c', 's');
    await move(A + '/c');
    const tap = lane.recordingTap();
    try { await empty_all(); } finally { tap.restore(); }
    const plan_of = async (re) => { const hit = tap.seen.filter((s) => re.test(s.sql)).pop(); assert.ok(hit, '' + re); return (await all('explain ' + hit.sql, hit.bindings))[0]; };
    const rows = await plan_of(/^select `ri`, `pi`, `ty`, `sri` from `lookup` where `ri` = \? or/);
    assert.ok(rows.key === 'ri_UNIQUE' && rows.type === 'range', JSON.stringify(rows));
    for (const re of [/^delete from `lookup` where `ri` = \?/, /^select `ri` from `cnt` where `ri` = \? for update/, /^update `trash_cnt`/]) { assert.notStrictEqual((await plan_of(re)).type, 'ALL', '' + re); }
});

test('지우기 · 다시 만들기 · cin 생성 · 비우기 · 스윕이 겹쳐도 교착이 없고, 다 비운 뒤 개수가 맞다', async () => {
    const A = '/Mobius/mix', C = A + '/c', adapter = M('db/mysql.js'), sql = env.sql;
    await T.ae('/Mobius', 'mix', 'CMIX');
    const errors = [], real = adapter.execute;
    adapter.execute = function (conn, s, b, cb, opts) {
        return real.call(adapter, conn, s, b, (e, r) => { if (e && e.code !== 'ER_DUP_ENTRY') { errors.push(e.code + ' ' + s.slice(0, 160)); } cb(e, r); }, opts);
    };
    const jobs = [await borrow(), await borrow()];
    const quiet = [console.error, console.time, console.timeEnd]; console.error = console.time = console.timeEnd = () => {};
    let n = 0, purged = 0, hidden = 0, made_n = 0, going = true;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ok = (r, want) => assert.ok(want.includes(r.status), r.status + ' ' + JSON.stringify(r.body) + ' ' + errors.join('\n'));
    const cin = async () => { for (let i = 0; i < 60; i++) { const r = await cse.post(C, 4, { 'm2m:cin': { rn: 'i' + String(1e6 + n++), con: '0123456789' } }); ok(r, [201, 404]); made_n += r.status === 201; } };
    const box = async () => { for (let i = 0; i < 60; i++) { ok(await cse.post(A, 3, { 'm2m:cnt': { rn: 'c', mni: 2 } }), [201, 409]); } };
    const del = async () => { for (let i = 0; i < 6; i++) { await wait(60); ok(await cse.del(C), [200, 404]); } };
    const empty = async () => { while (going) { purged += (await p((cb) => trash.purge_tick(jobs[0], { now: LATER, budgetMs: 20 }, cb))).cins; await wait(2); } };
    const sweep = async () => { while (going) { hidden += (await p((cb) => sql.purge_sweep(jobs[1], { budgetMs: 20 }, cb))).deleted; await wait(5); } };
    try {
        const bg = Promise.all([empty(), sweep()]);
        bg.catch(() => {});
        // 겹치는 순서는 그때그때 다르다 — 비우기와 스윕이 모두 지울 때까지 세 번까지 돈다
        try { for (let turn = 0; turn < 3 && !(purged && hidden && made_n); turn++) { await Promise.all([cin(), cin(), cin(), box(), del()]); } } finally { going = false; }
        await bg;
        assert.deepStrictEqual(errors, []);
        assert.ok(purged > 0 && hidden > 0 && made_n > 0, '겹치지 않았다 ' + [purged, hidden, made_n]);

        // 모두 비우고 한 번 쓸면 — 기록도 경계도 없고, 남은 cin 은 살아 있는 컨테이너의 것이고, 개수가 맞다
        await made(A, 3, { 'm2m:cnt': { rn: 'c', mni: 2 } });
        await empty_all(jobs[0]);
        await p((cb) => sql.purge_sweep(jobs[1], {}, cb));
        await p((cb) => sql.reconcile_cnt_counters(jobs[1], { limit: 1000 }, cb));
        for (const t of ['trash', 'trash_cnt', 'cnt_hide']) { assert.deepStrictEqual(await all('select * from ' + t), [], t); }
        assert.deepStrictEqual(await all("select ri from lookup where ri like '~%'"), []);
        await counted(C);
        assert.ok((await shown(C)).cni <= 2);
    } finally {
        adapter.execute = real; jobs.forEach((c) => f.db.release(c));
        [console.error, console.time, console.timeEnd] = quiet;
    }
});

// ── 되돌리기 ───────────────────────────────────────────────────────────────
const back = async (tid, conn) => {
    const r = await p((cb) => trash.restore(conn || env.conn, tid, cb));
    if (!r.refuse) { await p((cb) => trash.finish_restore(conn || env.conn, r, cb)); }
    return r;
};
const removed = async (ri) => { assert.strictEqual((await cse.del(ri)).status, 200); return Number((await T.one('select max(tid) n from trash')).n); };

test('되돌리면 지우기 전 그대로이고, 다시 만든 컨테이너에는 합친다. 남은 것은 다음 배치가 지운다', async () => {
    const A = '/Mobius/rs', c = A + '/c';
    await empty_all();
    await T.ae('/Mobius', 'rs', 'CRS'); await T.cnt(A, 'c'); await T.cnt(c, 'deep'); await T.sub(c, 's');
    for (const n of ['i1', 'i2', 'i3']) { await T.cin(c, n); }
    await T.smd(c + '/i1', 'd');
    const look = async () => { const out = []; for (const u of [A, '/CRS', c, c + '/deep', c + '/s', c + '/la', c + '/ol', c + '/i1/d', A + '?fu=1']) { const r = await cse.get(u); out.push([u, r.status, r.body]); } return out; };
    const was = await look();
    assert.ok(was.every((x) => x[1] === 200), JSON.stringify(was.map((x) => x.slice(0, 2))));
    const tap = lane.recordingTap();
    let r = null;
    const tid = await removed(A);
    try { r = await back(tid); } finally { tap.restore(); }
    assert.deepStrictEqual([r.restored, r.merged, r.dropped], [5, 0, 0]);
    assert.deepStrictEqual(await look(), was);
    for (const t of ['ae', 'cnt', 'sub', 'smd', 'cin']) { assert.deepStrictEqual(await all('select ri from ' + t + ' where ri not in (select ri from lookup)'), [], t); }
    for (const t of ['trash', 'trash_cnt']) { assert.deepStrictEqual(await all('select * from ' + t), [], t); }
    await counted(c);
    const plan_of = async (re) => { const hit = tap.seen.filter((s) => re.test(s.sql)).pop(); assert.ok(hit, '' + re); return (await all('explain ' + hit.sql, hit.bindings))[0]; };
    for (const re of [/^select `ri`, `pi`, `ty`, `sri` from `lookup` where `ri` = \? or/, /^select `ri`, `pi`, `ty`, `sri` from lookup force index \(ri_UNIQUE\) where `ri` in .* for update/,
        /^select `ri`, `sri` from `lookup` where `sri` in/, /^update lookup force index \(ri_UNIQUE\) set `spi`/]) {
        const plan = await plan_of(re);
        assert.ok(plan.type !== 'ALL' && plan.type !== 'index', re + ' ' + JSON.stringify(plan));
    }

    // 같은 이름의 컨테이너가 다시 만들어졌다 — 새 것을 두고 옛 cin 을 합친다
    const again = await removed(c);
    const page = await p((cb) => env.sql.select_trash_page(env.conn, { before: null, limit: 1 }, cb));
    assert.deepStrictEqual(page.rows.map((e) => [e.tid, e.path, e.ty, e.state, e.rows, e.cins, e.bytes, e.exists, e.parent]), [[again, c, 3, 'kept', 4, 3, 30, false, true]]);
    assert.strictEqual(await p((cb) => env.sql.expire_trash(env.conn, again, page.rows[0].due, cb)), 1);      // 값이 같아도 항목이 있으면 1 이다
    assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c', mni: 100 } }), [201, 2001]);
    assert.deepStrictEqual(await made(c, 4, { 'm2m:cin': { rn: 'n1', con: '12345' } }), [201, 2001]);
    r = await back(again);
    assert.deepStrictEqual([r.restored, r.merged, r.dropped], [3, 1, 1]);
    assert.deepStrictEqual(await shown(c), { cni: 4, cbs: 35 });
    const box = (await cse.get(c)).body['m2m:cnt'];
    assert.strictEqual(box.mni, 100);
    await counted(c);
    assert.deepStrictEqual(await all('select state from trash'), [{ state: 'restored' }]);
    const seen = await recorded(() => p((cb) => trash.purge_tick(env.conn, { now: '20200101T000000' }, cb)));
    await indexed(seen, [/^select `lookup`.`ri`, `lookup`.`sri` from `trash_cnt` inner join `lookup`/, /^update lookup force index \(ri_UNIQUE\) set `spi`/]);
    for (const u of ['/i1', '/n1', '/deep', '/s']) { assert.strictEqual(Object.values((await cse.get(c + u)).body)[0].pi, box.ri, u); }
    await counted(c);
    for (const t of ['trash', 'trash_cnt', 'cnt_hide']) { assert.deepStrictEqual(await all('select * from ' + t), [], t); }
    assert.deepStrictEqual(await shown(c), { cni: 4, cbs: 35 });
});

async function recorded(fn) { const tap = lane.recordingTap(); try { await fn(); } finally { tap.restore(); } return tap.seen; }
async function indexed(seen, shapes) {
    for (const re of shapes) {
        const hit = seen.filter((s) => re.test(s.sql)).pop();
        assert.ok(hit, '' + re);
        (await all('explain ' + hit.sql, hit.bindings)).forEach((plan) => assert.ok(plan.type !== 'ALL' && plan.type !== 'index', re + ' ' + JSON.stringify(plan)));
    }
}

test('같은 컨테이너를 지우고 다시 만들기를 되풀이해도 비울 때가 지난 데이터는 남지 않는다', async () => {
    const A = '/Mobius/rep', c = A + '/c', now = '20200101T000000';
    await empty_all();
    await T.ae('/Mobius', 'rep', 'CREP'); await T.cnt(A, 'c');
    // 다른 컨테이너 — 표가 몇 줄뿐이면 어느 문장이든 표를 훑는다
    for (let i = 0; i < 30; i++) { await T.cnt(A, 'o' + i); await T.cin(A + '/o' + i, 'x'); await removed(A + '/o' + i); await T.cnt(A, 'o' + i); }
    const tids = [];
    let seen = [];
    for (let i = 1; i <= 4; i++) {
        for (const x of ['x', 'y', 'z']) { await T.cin(c, x + i); }
        tids.push(await removed(c));
        await T.raw('update trash set dt = ? where tid = ?', [T.stamp(), tids[i - 1]]);
        assert.deepStrictEqual(await made(A, 3, { 'm2m:cnt': { rn: 'c' } }), [201, 2001]);
        if (i < 3) { continue; }
        await T.raw("update trash set due = '20000101T000000' where tid = ?", [tids[i - 3]]);
        let out = null;
        seen = await recorded(async () => { out = await p((cb) => trash.purge_tick(env.conn, { now: now }, cb)); });
        assert.deepStrictEqual([out.entries, out.cins], [1, 3]);
        assert.deepStrictEqual(await shown(c), { cni: 0, cbs: 0 });
        assert.strictEqual(Number((await T.one('select count(*) n from cin where pi = ?', [c])).n), 6);
        await counted(c);
    }
    await indexed(seen, [/^select `cnt_hide`.`ri`.* from `trash_cnt` inner join `cnt_hide`/, /^select `ri`, `cs` from `lookup` where `pi` = /]);
    const r = await back(tids[3]);
    assert.strictEqual(r.merged, 1);
    assert.deepStrictEqual(await shown(c), { cni: 6, cbs: 60 });
    await empty_all();
    for (const t of ['trash', 'trash_cnt']) { assert.deepStrictEqual(await all('select * from ' + t), [], t); }
    await counted(c);
});

test('지우기 · 되돌리기 · 다시 만들기 · cin 생성 · 비우기가 겹쳐도 교착이 없고, 부모 없는 리소스가 없고, 개수가 맞다', async () => {
    const A = '/Mobius/rb', C = A + '/c', adapter = M('db/mysql.js'), sql = env.sql;
    await empty_all();
    await T.ae('/Mobius', 'rb', 'CRB');
    const errors = [], real = adapter.execute;
    adapter.execute = function (conn, s, b, cb, opts) {
        return real.call(adapter, conn, s, b, (e, r) => { if (e && e.code !== 'ER_DUP_ENTRY') { errors.push(e.code + ' ' + s.slice(0, 160)); } cb(e, r); }, opts);
    };
    const jobs = [await borrow(), await borrow()];
    let n = 0, pick = 0, going = true;
    const seen = { restored: 0, merged: 0, purged: 0, made: 0 };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ok = (r, want) => { assert.ok(want.includes(r.status), r.status + ' ' + JSON.stringify(r.body) + ' ' + errors.join('\n')); return r.status; };
    const cin = async () => { for (let i = 0; i < 60; i++) { seen.made += ok(await cse.post(C, 4, { 'm2m:cin': { rn: 'i' + String(1e6 + n++), con: '0123456789' } }), [201, 404]) === 201; } };
    const box = async () => { for (let i = 0; i < 30; i++) { ok(await cse.post(A, 3, { 'm2m:cnt': { rn: 'c' } }), [201, 404, 409]); ok(await cse.post(C, 3, { 'm2m:cnt': { rn: 'k' + (i % 3) } }), [201, 404, 409]); await wait(8); } };
    const del = async () => { for (let i = 0; i < 10; i++) { await wait(25); ok(await cse.del(i % 4 === 3 ? A : C), [200, 404]); } };
    const ae = async () => { for (let i = 0; i < 20; i++) { await wait(15); ok(await cse.post('/Mobius', 2, { 'm2m:ae': { rn: 'rb', api: 'N1', rr: true } }, 'CRB'), [201, 403, 409]); } };
    const restore = async () => {
        while (going) {
            const kept = await all("select tid from trash where state = 'kept' order by tid desc limit 3");
            const e = kept[pick++ % (kept.length || 1)];       // 맨 뒤의 것은 비우기와 다툰다
            const r = e ? await back(e.tid, jobs[0]) : {};
            seen.restored += r.restored || 0; seen.merged += r.merged || 0;
            await wait(35);
        }
    };
    const empty = async () => { while (going) { seen.purged += (await p((cb) => trash.purge_tick(jobs[1], { now: LATER, budgetMs: 20 }, cb))).cins; await wait(25); } };
    try {
        const bg = Promise.all([restore(), empty()]);
        bg.catch(() => {});
        // 겹치는 순서는 그때그때 다르다 — 네 일이 모두 일어날 때까지 열 번까지 돈다
        try { for (let turn = 0; turn < 10 && Object.values(seen).some((v) => !v); turn++) { await Promise.all([cin(), cin(), box(), del(), ae()]); } } finally { going = false; }
        await bg;
        assert.deepStrictEqual(errors, []);
        assert.ok(Object.values(seen).every((v) => v > 0), '겹치지 않았다 ' + JSON.stringify(seen));

        await made('/Mobius', 2, { 'm2m:ae': { rn: 'rb', api: 'N1', rr: true } });
        await made(A, 3, { 'm2m:cnt': { rn: 'c' } });
        await empty_all(jobs[1]);
        await p((cb) => sql.purge_sweep(jobs[1], {}, cb));
        await p((cb) => sql.reconcile_cnt_counters(jobs[1], { limit: 1000 }, cb));
        for (const t of ['trash', 'trash_cnt', 'cnt_hide']) { assert.deepStrictEqual(await all('select * from ' + t), [], t); }
        assert.deepStrictEqual(await all("select l.ri from lookup l left join lookup q on q.ri = l.pi where q.ri is null and l.pi <> ''"), []);
        await counted(C);
        assert.strictEqual((await cse.get(C + '?fu=1&ty=4')).body['m2m:uril'].length, (await shown(C)).cni);
    } finally {
        adapter.execute = real; jobs.forEach((c) => f.db.release(c));
    }
});
