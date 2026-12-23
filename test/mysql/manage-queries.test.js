'use strict';
// 사용자 화면의 조회 질의(select_children_page · select_cin_page · select_ancestor_rows)를 실제 MySQL 에서 돌린다.
//
// 스텁과 SQLite 가 못 보는 것: 열쇠 쪽 나누기가 (pi, ty, ct) 인덱스를 정렬 없이 타는가 —
// filesort 면 컨테이너의 자식 전부를 읽는다(배포에 수백만 건짜리 컨테이너가 있다).
// 결과 순서는 test/manage-read.test.js(SQLite)와 같아야 한다 — ty, ct, ri 오름차순 · ct, ri 내림차순.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

let f = null, sql = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

const COLS = '(pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs)';

async function insert_lookup(rows) {
    for (let b = 0; b < rows.length; b += 500) {
        const chunk = rows.slice(b, b + 500);
        await raw('insert into lookup ' + COLS + ' values ' +
            chunk.map(() => "(?, ?, ?, ?, 0, ?, ?, '99991231T235959', '[]', '[]', '[]', '[]', ?, '', ?)").join(', '),
            [].concat(...chunk.map((r) => [r.pi, r.ri, r.ty, r.ct, r.rn, r.ct, 'sri-' + r.ri, r.ty === 4 ? 1 : null])));
    }
}

function seconds(i) {
    const sec = String(i % 60).padStart(2, '0'), min = String(Math.floor(i / 60) % 60).padStart(2, '0');
    return '20170101T00' + min + sec;
}

async function last_plan(re) {
    const hit = tap.seen.filter((s) => re.test(s.sql)).pop();
    assert.ok(hit, '질의가 기록되지 않았다: ' + re);
    return raw('explain ' + hit.sql, hit.bindings);
}

function on_index(plan, key) {
    const l = plan.find((r) => r.table === 'lookup');
    assert.ok(l, JSON.stringify(plan));
    assert.notStrictEqual(l.type, 'ALL', JSON.stringify(plan));
    assert.match(String(l.key), new RegExp(key), JSON.stringify(plan));
    assert.doesNotMatch(String(l.Extra), /filesort/i, '정렬이 filesort 다 — 자식 전부를 읽는다: ' + JSON.stringify(plan));
}

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    tap = lane.recordingTap();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    const rows = [{ pi: '/', ri: '/Mobius', ty: 5, ct: '20170101T000000', rn: 'Mobius' },
        { pi: '/Mobius', ri: '/Mobius/big', ty: 3, ct: '20170101T000000', rn: 'big' },
        { pi: '/Mobius', ri: '/Mobius/other', ty: 3, ct: '20170101T000000', rn: 'other' }];
    // cin 2,000 — 같은 초가 여럿 겹치게 한다(ri 로 줄을 세운다)
    for (let i = 0; i < 2000; i++) {
        rows.push({ pi: '/Mobius/big', ri: '/Mobius/big/i' + String(i).padStart(4, '0'), ty: 4, ct: seconds(Math.floor(i / 2)), rn: 'i' + i });
    }
    // 하위 cnt 30 — 열 개는 같은 ct
    for (let i = 0; i < 30; i++) {
        rows.push({ pi: '/Mobius/big', ri: '/Mobius/big/c' + String(i).padStart(2, '0'), ty: 3, ct: seconds(Math.floor(i / 10)), rn: 'c' + i });
    }
    // 다른 컨테이너의 자식 — 같은 인덱스 범위를 나눠 쓴다
    for (let i = 0; i < 40; i++) {
        rows.push({ pi: '/Mobius/other', ri: '/Mobius/other/i' + String(i).padStart(2, '0'), ty: 4, ct: seconds(i), rn: 'o' + i });
    }
    await insert_lookup(rows);
    await raw('analyze table lookup');
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

test('select_children_page — cin 을 빼고 ty, ct, ri 순서로 열쇠를 넘기며 전부 읽는다', async () => {
    const seen = [];
    let after = null, pages = 0;
    do {
        tap.seen.length = 0;
        const page = await p((cb) => sql.select_children_page(f.conn, '/Mobius/big', { after: after, limit: 7 }, cb));
        page.rows.forEach((r) => seen.push(r.ri));
        after = page.next;
        pages++;
    } while (after && pages < 20);
    assert.strictEqual(seen.length, 30);
    assert.strictEqual(pages, 5);
    // 같은 ct 의 열 개는 ri 순서
    const expect = []; for (let i = 0; i < 30; i++) { expect.push('/Mobius/big/c' + String(i).padStart(2, '0')); }
    assert.deepStrictEqual(seen, expect);
});

test('select_children_page 의 계획은 idx_lookup_pi_ty_ct 이고 filesort 가 없다', async () => {
    tap.seen.length = 0;
    await p((cb) => sql.select_children_page(f.conn, '/Mobius/big', { limit: 50 }, cb));
    on_index(await last_plan(/from `lookup` where `pi` = \?/), 'idx_lookup_pi_ty_ct');
    tap.seen.length = 0;
    await p((cb) => sql.select_children_page(f.conn, '/Mobius/big', { after: [3, '20170101T000100', '/Mobius/big/c15'], limit: 50 }, cb));
    on_index(await last_plan(/from `lookup` where `pi` = \?/), 'idx_lookup_pi_ty_ct');
});

test('select_cin_page — 최신부터 ct, ri 내림차순, 경계 위의 것만, 쪽이 겹치지 않는다', async () => {
    const all = (await raw("select ri from lookup where pi = '/Mobius/big' and ty = 4 order by ct desc, ri desc")).map((r) => r.ri);
    assert.strictEqual(all.length, 2000);
    const seen = [];
    let before = null, pages = 0;
    do {
        const page = await p((cb) => sql.select_cin_page(f.conn, '/Mobius/big', { before: before, limit: 200 }, cb));
        page.rows.forEach((r) => seen.push(r.ri));
        before = page.next;
        pages++;
    } while (before && pages < 20);
    assert.strictEqual(pages, 10);
    assert.deepStrictEqual(seen, all);
    // 숨는 경계 — (ct, ri) 이하는 나오지 않는다. 앞에서 1,500 번째 행을 경계로 삼는다
    const edge = (await raw("select ct, ri from lookup where pi = '/Mobius/big' and ty = 4 order by ct desc, ri desc limit 1 offset 1499"))[0];
    const cut = await p((cb) => sql.select_cin_page(f.conn, '/Mobius/big', { upto: [edge.ct, edge.ri], limit: 200 }, cb));
    assert.strictEqual(cut.rows.length, 200);
    let n = 0, b2 = null;
    do {
        const page = await p((cb) => sql.select_cin_page(f.conn, '/Mobius/big', { upto: [edge.ct, edge.ri], before: b2, limit: 200 }, cb));
        n += page.rows.length;
        b2 = page.next;
    } while (b2);
    assert.strictEqual(n, 1499);
});

test('select_cin_page 의 계획은 idx_lookup_pi_ty_ct 이고 filesort 가 없다', async () => {
    tap.seen.length = 0;
    await p((cb) => sql.select_cin_page(f.conn, '/Mobius/big', { limit: 50 }, cb));
    on_index(await last_plan(/from `lookup` where `pi` = \?/), 'idx_lookup_pi_ty_ct');
    tap.seen.length = 0;
    await p((cb) => sql.select_cin_page(f.conn, '/Mobius/big', { before: ['20170101T000500', '/Mobius/big/i0500'], upto: ['20170101T000100', '/Mobius/big/i0100'], limit: 50 }, cb));
    on_index(await last_plan(/from `lookup` where `pi` = \?/), 'idx_lookup_pi_ty_ct');
});

test('select_ancestor_rows 는 ri 의 유일 인덱스를 탄다(풀스캔이 아니다)', async () => {
    tap.seen.length = 0;
    const rows = await p((cb) => sql.select_ancestor_rows(f.conn, '/Mobius/big/i0001', cb));
    assert.deepStrictEqual(rows.map((r) => r.ri).sort(), ['/Mobius', '/Mobius/big', '/Mobius/big/i0001']);
    const plan = await last_plan(/from `lookup` where `ri` in/);
    const l = plan.find((r) => r.table === 'lookup');
    assert.ok(l, JSON.stringify(plan));
    assert.notStrictEqual(l.type, 'ALL', JSON.stringify(plan));
    assert.match(String(l.key), /ri_UNIQUE/, JSON.stringify(plan));
});

test('select_creators_under 의 침입자 뿌리 질의는 PRIMARY 범위를 탄다(풀스캔이 아니다)', async () => {
    tap.seen.length = 0;
    await p((cb) => sql.select_creators_under(f.conn, '/Mobius/big', cb));
    const plan = await last_plan(/from `lookup` where `pi` in/);
    const l = plan.find((r) => r.table === 'lookup');
    assert.ok(l, JSON.stringify(plan));
    assert.notStrictEqual(l.type, 'ALL', JSON.stringify(plan));
    assert.match(String(l.key), /PRIMARY/, JSON.stringify(plan));
});
