'use strict';
// 오래 쓰지 않은 리소스 찾기(mobius/manage/unused_scan.js)와 만료 목록의 질의를 실제 MySQL 에서 돌린다.
//
// SQLite 시험(test/manage-unused-scan · manage-expired-list)이 못 보는 것: 컨테이너의 마지막 cin 을 인덱스에서 한 칸만
// 읽는가(filesort 면 컨테이너의 cin 을 전부 읽는다), cin 을 뺀 질의가 idx_lookup_ty 를 타는가, bigint 합이 숫자로 오는가.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

const OLD = '20200101T000000';
const NOW = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
let f = null, sql = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

async function plan_of(re, call) {
    tap.seen.length = 0;
    const rows = await p(call);
    const hit = tap.seen.filter((s) => re.test(s.sql)).pop();
    assert.ok(hit, '질의가 기록되지 않았다: ' + re);
    return { rows, plan: await raw('explain ' + hit.sql, hit.bindings) };
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    const rows = [['/', '/Mobius', 5, OLD], ['/Mobius', '/Mobius/used', 2, OLD], ['/Mobius', '/Mobius/dead', 2, OLD],
        ['/Mobius/used', '/Mobius/used/live', 3, OLD], ['/Mobius/used', '/Mobius/used/old', 3, OLD],
        ['/Mobius/used', '/Mobius/used/empty', 3, OLD], ['/Mobius/dead', '/Mobius/dead/c', 3, OLD]];
    for (let i = 0; i < 4000; i++) {
        const n = String(i).padStart(4, '0');
        rows.push(['/Mobius/used/live', '/Mobius/used/live/i' + n, 4, i === 3999 ? NOW : OLD]);
        rows.push(['/Mobius/used/old', '/Mobius/used/old/i' + n, 4, '2021010' + (1 + i % 9) + 'T000000']);
    }
    for (let b = 0; b < rows.length; b += 500) {
        const chunk = rows.slice(b, b + 500);
        await raw('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi) values ' +
            chunk.map(() => "(?, ?, ?, ?, 0, 'n', ?, '20210101T000000', '[]', '[]', '[]', '[]', ?, '')").join(', '),
            [].concat(...chunk.map((r) => [r[0], r[1], r[2], r[3], r[3], 'sri-' + r[1]])));
    }
    // cbs 의 합이 2^31 을 넘게 둔다
    for (const [ri, cni, cbs] of [['live', 4000, 10], ['old', 4000, 3000000000], ['empty', 0, 0]]) {
        await raw("insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, `or`, disr) values (?, 'C', 100, 100, 100, ?, ?, '', '', 'false')", ['/Mobius/used/' + ri, cni, cbs]);
    }
    await raw("insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, `or`, disr) values ('/Mobius/dead/c', 'C', 100, 100, 100, 1, 2000000000, '', '', 'false')");
    await raw('analyze table lookup, cnt');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('컨테이너의 마지막 cin 은 인덱스를 거꾸로 한 칸 읽는다 — filesort 가 없다', async () => {
    const ris = ['live', 'old', 'empty'].map((n) => '/Mobius/used/' + n);
    const { rows, plan } = await plan_of(/from `lookup` as `p`/, (cb) => sql.select_containers_last_cin(f.conn, ris, cb));
    assert.deepStrictEqual(Object.fromEntries(rows.map((r) => [r.ri, r.last_cin])),
        { '/Mobius/used/live': NOW, '/Mobius/used/old': '20210109T000000', '/Mobius/used/empty': null });
    const c = plan.find((r) => r.table === 'c'), l = plan.find((r) => r.table === 'p');
    assert.strictEqual(c.key, 'idx_lookup_pi_ty_ct', JSON.stringify(plan));
    assert.doesNotMatch(String(c.Extra), /filesort/i, JSON.stringify(plan));
    assert.ok(l.type !== 'ALL' && l.type !== 'index', JSON.stringify(plan));
});

test('cin 을 뺀 질의 넷은 idx_lookup_ty 를 탄다', async () => {
    const calls = [
        [/select `ri` from `lookup` where `ty` = \?/, (cb) => sql.select_container_ris(f.conn, cb), (r) => r.length, 4],
        [/from `lookup` where `ty` in/, (cb) => sql.select_non_cin_rows(f.conn, cb), (r) => r.length, 3],
        [/from `lookup` where `et` < \?/, (cb) => sql.select_expired_page(f.conn, NOW, { limit: 50 }, cb), (r) => r.rows.length, 7],
        [/group by `ty`/, (cb) => sql.count_expired_by_type(f.conn, NOW, cb), (r) => JSON.stringify(r), '{"byType":{"2":2,"3":4,"5":1},"count":7}']
    ];
    for (const [re, call, value, expect] of calls) {
        const { rows, plan } = await plan_of(re, call);
        assert.strictEqual(value(rows), expect, String(re));
        assert.match(String(plan[0].key), /idx_lookup_ty|idx_lookup_pi_notcin/, re + ' ' + JSON.stringify(plan));
    }
});

test('작업을 끝까지 돌리면 안 쓰는 것이 크기와 함께 남는다', async () => {
    const jobs = require(path.join(lane.ROOT, 'mobius', 'manage', 'jobs.js'));
    const scan = require(path.join(lane.ROOT, 'mobius', 'manage', 'unused_scan.js'));
    const ctx = { db: f.db, db_sql: sql, jobs, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'unused-lane-')) };
    const job = scan.start(ctx, { months: 12, by: 'lane' });
    while (job.state === 'running') { await new Promise((r) => setTimeout(r, 10)); }
    assert.strictEqual(job.failed, 0, JSON.stringify(job.failures));
    const r = scan.last_result(ctx);
    assert.deepStrictEqual(r.ae, { count: 1, cni: 1, cbs: 2000000000, rows: [
        { ri: '/Mobius/dead', ct: OLD, last: OLD, cni: 1, cbs: 2000000000, below: 1 }] });
    assert.deepStrictEqual([r.cnt.count, r.cnt.cbs, r.cnt.groups.length], [2, 3000000000, 1]);
    assert.deepStrictEqual(r.cnt.groups[0].rows.map((x) => [x.ri, x.last]),
        [['/Mobius/used/old', '20210109T000000'], ['/Mobius/used/empty', OLD]]);
});
