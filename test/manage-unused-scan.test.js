'use strict';
/**
 * 오래 쓰지 않은 리소스 찾기(mobius/manage/unused_scan.js) — 실제 SQLite 에 트리를 심고 작업을 돌린다.
 *
 * 마지막 활동은 자신과 자손의 ct · lt · 마지막 cin 의 ct 가운데 가장 늦은 것이고, 목록에는 안 쓰는 가지의 맨 위만 나온다.
 * 설계: docs/superpowers/specs/2026-12-30-unused-resources-design.md
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./manage_app_helper');
const unused_scan = require('../mobius/manage/unused_scan');

const OLD = '20200101T000000';
const NOW = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

let h, cookie;

const run = (sql, args) => new Promise((resolve, reject) =>
    h.db.run(h.db.raw(sql, args || []), h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r))));

let seq = 0;
async function put(ty, ri, ct, extra) {
    const x = extra || {};
    const cut = ri.lastIndexOf('/');
    await run("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values (?, ?, ?, ?, 0, ?, ?, '20991231T000000', '[]', '[]', '[]', '[]', ?, '')",
        [x.pi || ri.slice(0, cut) || '/', ri, ty, ct, ri.slice(cut + 1), x.lt || ct, 'sri-' + (++seq)]);
    if (ty === 3) {
        await run(`insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, "or", disr) values (?, 'C', '100', '100', '100', ?, ?, '', '', 'false')`,
            [ri, String(x.cni || 0), String(x.cbs || 0)]);
    }
}

test.before(async () => {
    h = await boot({ cse: null });
    await h.seed('root', 'pw-for-test-1', 'admin');
    cookie = await h.login('root', 'pw-for-test-1');
});
test.after(async () => { await h.close(); });

async function wait_job(id) {
    for (let i = 0; i < 500; i++) {
        const j = (await h.request('GET', '/api/jobs/' + id, undefined, { Cookie: cookie })).body;
        if (j.state !== 'running') { return j; }
        await settle(10);
    }
    throw new Error('작업이 끝나지 않는다');
}

async function fresh_dir() { h.ctx.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unused-data-')); }

async function scan(body) {
    const r = await h.request('POST', '/api/jobs/unused-scan', body || {}, { Cookie: cookie });
    assert.strictEqual(r.status, 202, JSON.stringify(r.body));
    return wait_job(r.body.id);
}
const last = async () => (await h.request('GET', '/api/unused/last', undefined, { Cookie: cookie })).body;

async function tree() {
    await run('delete from lookup'); await run('delete from cnt');
    await put(5, '/Mobius', OLD, { pi: '/' });
    // 통째로 안 쓰는 AE — 아래 컨테이너 둘, 데이터는 오래된 것뿐
    await put(2, '/Mobius/dead', OLD);
    await put(3, '/Mobius/dead/a', OLD, { cni: 2, cbs: 30 });
    await put(4, '/Mobius/dead/a/i1', '20200301T000000');
    await put(4, '/Mobius/dead/a/i2', '20200401T000000');
    await put(3, '/Mobius/dead/a/b', OLD, { cni: 1, cbs: 5 });
    await put(4, '/Mobius/dead/a/b/i1', '20200501T000000');
    // 쓰는 AE — live 는 오늘 데이터가 있고, old1 · old2 는 안 쓴다
    await put(2, '/Mobius/used', OLD);
    await put(3, '/Mobius/used/live', OLD, { cni: 2, cbs: 9 });
    await put(4, '/Mobius/used/live/i1', OLD);
    await put(4, '/Mobius/used/live/i2', NOW);
    await put(3, '/Mobius/used/box', NOW);
    await put(3, '/Mobius/used/box/old1', OLD, { cni: 7, cbs: 700 });
    await put(3, '/Mobius/used/box/old2', OLD, { cni: 0, cbs: 0 });
}

test('안 쓰는 AE 는 한 줄, 쓰는 AE 안의 안 쓰는 컨테이너는 부모별로 나온다', async () => {
    await tree(); await fresh_dir();
    const job = await scan({ months: 12 });
    assert.strictEqual(job.state, 'done', JSON.stringify(job));
    assert.strictEqual(job.failed, 0, JSON.stringify(job.failures));
    assert.strictEqual(job.kind, 'unused-scan');
    assert.strictEqual(job.by, 'root');
    assert.deepStrictEqual(job.progress, { label: '확인한 컨테이너', done: 6, total: 6 });

    const r = await last();
    assert.strictEqual(r.months, 12);
    assert.deepStrictEqual(r.checked, { ae: 2, cnt: 6 });
    assert.strictEqual(r.unreached, 0);
    assert.strictEqual(r.truncated, false);
    // AE — 아래 컨테이너 둘의 건수와 크기를 더하고, 마지막 활동은 가장 깊은 cin 의 것이다
    assert.deepStrictEqual(r.ae, { count: 1, cni: 3, cbs: 35, rows: [
        { ri: '/Mobius/dead', ct: OLD, last: '20200501T000000', cni: 3, cbs: 35, below: 2 }] });
    // 컨테이너 — 안 쓰는 AE 아래의 것은 다시 적지 않는다
    assert.deepStrictEqual(r.cnt, { count: 2, cni: 7, cbs: 700, groups: [
        { pi: '/Mobius/used/box', count: 2, cni: 7, cbs: 700, rows: [
            { ri: '/Mobius/used/box/old1', ct: OLD, last: OLD, cni: 7, cbs: 700, below: 0 },
            { ri: '/Mobius/used/box/old2', ct: OLD, last: OLD, cni: 0, cbs: 0, below: 0 }] }] });
    assert.match(job.summary, /AE 1개, 컨테이너 2개/);
});

test('자손의 구독이 최근에 바뀌었으면 쓰는 것이다', async () => {
    await tree(); await fresh_dir();
    await put(23, '/Mobius/dead/a/b/sub1', OLD, { lt: NOW });
    await scan({ months: 12 });
    const r = await last();
    assert.strictEqual(r.ae.count, 0);
    assert.strictEqual(r.cnt.count, 2);
});

test('기간을 바꾸면 기준 시각이 달라진다', async () => {
    await tree(); await fresh_dir();
    const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 18);
    const y18 = d.toISOString().replace(/[-:]/g, '').slice(0, 15);
    await put(4, '/Mobius/used/box/old1/i9', y18);
    await scan({ months: 12 });
    assert.deepStrictEqual((await last()).cnt.groups[0].rows.map((x) => x.last), [y18, OLD]);
    await scan({ months: 24 });
    assert.deepStrictEqual((await last()).cnt.groups[0].rows.map((x) => x.ri), ['/Mobius/used/box/old2']);
});

test('부모 행이 없는 것은 목록에 넣지 않고 센다', async () => {
    await tree(); await fresh_dir();
    await put(3, '/Mobius/gone/c', OLD, { cni: 1, cbs: 1 });
    await put(3, '/Mobius/gone/c/d', OLD);
    await scan({ months: 12 });
    const r = await last();
    assert.strictEqual(r.unreached, 2);
    assert.deepStrictEqual(r.checked, { ae: 2, cnt: 8 });
    assert.ok(!JSON.stringify(r).includes('/Mobius/gone/'));
});

test('CSEBase 바로 아래 컨테이너도 부모별 묶음에 나온다', async () => {
    await tree(); await fresh_dir();
    await put(3, '/Mobius/rootcnt', OLD, { cni: 1, cbs: 9000 });
    await scan({ months: 12 });
    const r = await last();
    // 큰 묶음이 앞이다
    assert.deepStrictEqual(r.cnt.groups.map((g) => [g.pi, g.count]), [['/Mobius', 1], ['/Mobius/used/box', 2]]);
});

test('컨테이너가 한 묶음(500)을 넘어도 빠짐없이 본다', async () => {
    await tree(); await fresh_dir();
    await run('begin');
    for (let i = 0; i < 620; i++) { await put(3, '/Mobius/used/box/m' + i, OLD, { cni: 1, cbs: 2 }); }
    await run('commit');
    const job = await scan({ months: 12 });
    assert.strictEqual(job.progress.done, 626);
    assert.strictEqual((await last()).cnt.count, 622);
});

test('돌린 적이 없으면 none, 기간이 정한 값이 아니면 400, 세션이 없으면 401', async () => {
    await fresh_dir();
    assert.deepStrictEqual(await last(), { none: true });
    for (const months of [0, 5, 'abc', -12]) {
        const r = await h.request('POST', '/api/jobs/unused-scan', { months }, { Cookie: cookie });
        assert.strictEqual(r.status, 400, String(months));
    }
    assert.strictEqual((await h.request('GET', '/api/unused/last')).status, 401);
    assert.strictEqual((await h.request('POST', '/api/jobs/unused-scan', {})).status, 401);
});

// 못 읽은 컨테이너의 마지막 cin 이 빠지면 쓰는 것이 안 쓰는 것으로 보인다 — 반쪽 결과는 남기지 않는다
test('읽기가 하나라도 실패하면 앞의 결과를 그대로 둔다', async () => {
    await tree(); await fresh_dir();
    await scan({ months: 12 });
    const before = await last();
    const real = h.db_sql.select_containers_last_cin;
    h.db_sql.select_containers_last_cin = (conn, ris, cb) => cb({ code: 'STATEMENT_TIMEOUT' }, { message: '시간 초과' });
    try {
        const job = await scan({ months: 12 });
        assert.strictEqual(job.failed, 1);
        assert.match(job.failures[0].reason, /시간 초과/);
        assert.match(job.summary, /저장하지 않았습니다/);
    } finally { h.db_sql.select_containers_last_cin = real; }
    assert.deepStrictEqual(await last(), before);
});

test('취소하면 멈추고 결과를 남기지 않는다', async () => {
    await tree(); await fresh_dir();
    const real = h.db_sql.select_containers_last_cin;
    let release = null;
    h.db_sql.select_containers_last_cin = (conn, ris, cb) => { release = () => real(conn, ris, cb); };
    try {
        const r = await h.request('POST', '/api/jobs/unused-scan', { months: 12 }, { Cookie: cookie });
        while (!release) { await settle(5); }
        assert.strictEqual((await h.request('POST', '/api/jobs/unused-scan', { months: 12 }, { Cookie: cookie })).status, 409);
        await h.request('POST', '/api/jobs/' + r.body.id + '/cancel', {}, { Cookie: cookie });
        release();
        const job = await wait_job(r.body.id);
        assert.strictEqual(job.state, 'cancelled');
        assert.strictEqual(job.unresolved, 0);
    } finally { h.db_sql.select_containers_last_cin = real; }
    assert.deepStrictEqual(await last(), { none: true });
});

test('결과 파일을 못 쓰면 실패로 말한다', async () => {
    await tree();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'unused-data-')), 'not-a-folder');
    fs.writeFileSync(file, '');
    h.ctx.dataDir = file;
    const job = await scan({ months: 12 });
    assert.strictEqual(job.failed, 1);
    assert.match(job.failures[0].reason, /결과를 저장하지 못했습니다/);
    assert.match(job.summary, /저장하지 않았습니다/);
});

// ── find — 값 → 값 ───────────────────────────────────────────────────────────
const node = (ty, ri, ct, x) => Object.assign({ ty, ri, pi: ri.slice(0, ri.lastIndexOf('/')) || '/', ct, lt: ct }, x || {});

test('find — 활동 시각을 하나도 모르면 안 쓰는 것으로 보지 않는다', () => {
    const r = unused_scan.find([node(5, '/M', OLD), node(2, '/M/x', null)], '20250101T000000');
    assert.strictEqual(r.ae.count, 0);
});

test('find — 저장하는 행은 큰 것부터 상한까지이고 합계는 자르지 않는다', () => {
    const rows = [node(5, '/M', OLD), node(2, '/M/u', OLD), node(3, '/M/u/live', '20260101T000000')];
    for (let i = 0; i < 10; i++) { rows.push(node(3, '/M/u/c' + i, OLD, { cni: 1, cbs: i })); }
    for (let i = 0; i < 4; i++) { rows.push(node(2, '/M/a' + i, OLD)); }
    rows.push(node(3, '/M/a2/big', OLD, { cni: 1, cbs: 100 }));
    const r = unused_scan.find(rows, '20250101T000000', 8);
    assert.strictEqual(r.truncated, true);
    assert.deepStrictEqual([r.ae.count, r.ae.cbs, r.ae.rows.map((x) => x.ri)], [4, 100, ['/M/a2']]);
    assert.deepStrictEqual([r.cnt.count, r.cnt.cni, r.cnt.cbs, r.cnt.groups[0].count], [10, 10, 45, 10]);
    assert.deepStrictEqual(r.cnt.groups[0].rows.map((x) => x.cbs), [9, 8, 7, 6, 5, 4, 3]);
});
