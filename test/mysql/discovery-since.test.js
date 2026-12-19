'use strict';
// "이 시각 뒤에 생긴 cin" discovery 의 부모 찾기를 실제 MySQL 에서 본다 (2026-12-19).
//
// 답의 모양은 test/discovery-since(SQLite)가 본다. 여기는 MySQL 에서만 드러나는 것이다:
//   - 바깥은 idx_lookup_ty 의 범위, 안쪽은 idx_lookup_pi_ty_ct 를 거꾸로 **한 칸** — filesort 가 붙으면
//     컨테이너마다 cin 을 전부 읽는다(정렬을 ct 만으로 썼을 때 배포에서 10초를 넘겼다)
//   - 읽은 열쇠 수가 cin 수가 아니라 컨테이너 수에 비례하는가
//   - 경로 범위('root/' 이상 'root0' 미만)가 utf8_bin 에서 맞는가 — 대소문자 · 한글 · '-' 로 이어진 형제
//
// 같은 DB 에서 재귀 경로와 맞대 본다 — lvl 을 주면 재귀로 간다(깊이를 재귀가 센다). 99 는 제한이 없는 것과 같다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';
global.lookup_has_cin_attrs = true;

const CNTS = 300, CINS = 30;                 // 큰 AE 하나: 컨테이너 300 × cin 30
const OLD = '20261201T000000', NEW = '20261219T120000', CRA = '20261219T000000';
let f = null, sql = null, tap = null;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    tap = lane.recordingTap();
    const L = [];
    const add = (pi, rn, ty, ct) => { L.push([pi, pi + '/' + rn, ty, ct, 0, rn, ct, '20991231T000000', '[]', '[]', '[]', '[]', 's' + L.length, '', ty === 4 ? 10 : null]); return pi + '/' + rn; };
    L.push(['', '/Mobius', 5, OLD, 0, 'Mobius', OLD, '20991231T000000', '[]', '[]', '[]', '[]', 'cb', '', null]);
    const fill = (c, n, last) => { for (let i = 0; i < n; i++) { add(c, 'i' + i, 4, i === n - 1 ? last : OLD); } };
    const big = add('/Mobius', 'big', 2, OLD);
    for (let i = 0; i < CNTS; i++) { fill(add(i % 3 ? big + '/c' + (i - i % 3) : big, 'c' + i, 3, OLD), CINS, i % 50 === 7 ? NEW : OLD); }
    // 이름이 비슷한 형제 — 대소문자 · 뒤에 붙은 글자 · 한글. 모두 새 cin 이 있다
    ['Big', 'big-2', 'big0', 'big.x', 'big가', 'big/odd'].forEach((n) => fill(add(add('/Mobius', n, 2, OLD), 'c', 3, OLD), 3, NEW));
    fill(add(add(big, '한글 이름', 3, OLD), '가/나', 3, OLD), 3, NEW);
    fill(add(big + '/gone', 'c', 3, OLD), 3, NEW);                          // 고아
    const c = lane.rawConnection(lane.DB_NAME);
    try {
        // 큰 AE 뒤로 다른 AE 의 컨테이너 — ty = 3 전체를 읽는 계획과 범위를 가르기 위해서다
        for (let i = 0; i < 3000; i++) { add('/Mobius/z' + (i % 30), 'c' + i, 3, OLD); }
        for (let i = 0; i < L.length; i += 2000) {
            await lane.q(c, 'insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, `at`, aa, sri, spi, cs) values ?', [L.slice(i, i + 2000)]);
        }
        await lane.q(c, 'analyze table lookup');
    } finally { c.end(); }
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

async function search(root, query) {
    const found = {};
    tap.seen.length = 0;
    await p((cb) => sql.search_lookup(f.conn, root, Object.assign({ fu: '1', ty: '4' }, query), 20000, [root], 0, found, 0, 0, '', 0, (code) => cb(code === '200' ? null : code, found)));
    return { ris: Object.keys(found).sort(), stmts: tap.seen.slice() };
}

test('재귀 경로와 답이 같다 — 대소문자 · 한글 · 비슷한 이름의 형제 · 고아', async () => {
    for (const root of ['/Mobius', '/Mobius/big', '/Mobius/Big', '/Mobius/big/odd', '/Mobius/big/한글 이름', '/Mobius/big/c0', '/Mobius/z1']) {
        for (const cra of [CRA, OLD, '20991231T000000']) {
            const now = await search(root, { cra }), rec = await search(root, { cra, lvl: '99' });
            assert.ok(rec.stmts.some((s) => /with recursive/i.test(s.sql)) && !now.stmts.some((s) => /with recursive/i.test(s.sql)), '두 경로가 갈리지 않았다');
            assert.deepStrictEqual(now.ris, rec.ris, root + ' ' + cra);
        }
    }
    const got = await search('/Mobius/big', { cra: CRA });
    assert.strictEqual(got.ris.length, CNTS / 50 + 1, got.ris.join('\n'));
});

test('실행 계획 — 바깥은 idx_lookup_ty 범위, 안쪽은 (pi, ty, ct) 를 거꾸로 한 칸(filesort 없음)', async () => {
    const { stmts } = await search('/Mobius/big', { cra: CRA });
    const plan = await raw('explain ' + stmts[0].sql, stmts[0].bindings);
    const l = plan.find((r) => r.table === 'l'), c = plan.find((r) => r.table === 'c');
    assert.strictEqual(l.type, 'range', JSON.stringify(plan));
    assert.strictEqual(l.key, 'idx_lookup_ty', JSON.stringify(plan));
    assert.ok(l.rows < CNTS * 2, 'ty = 3 전체를 읽는다: ' + l.rows);
    assert.strictEqual(c.key, 'idx_lookup_pi_ty_ct', JSON.stringify(plan));
    assert.match(String(c.Extra), /Backward index scan/);
    assert.ok(!/filesort/i.test(plan.map((r) => r.Extra).join()), JSON.stringify(plan));
    for (const s of stmts.slice(1)) {
        (await raw('explain ' + s.sql, s.bindings)).forEach((r) => assert.notStrictEqual(r.type, 'ALL', s.sql.slice(0, 120)));
    }
});

test('읽는 양은 cin 수가 아니라 컨테이너 수에 비례한다', async () => {
    const reads = async (q) => {
        await raw('flush status');
        await search('/Mobius/big', q);
        return (await raw("show session status where variable_name like 'Handler_read%'")).reduce((s, r) => s + Number(r.Value), 0);
    };
    const now = await reads({ cra: '20991231T000000' });
    assert.ok(now <= CNTS * 2 + 50, '컨테이너 ' + CNTS + '개(cin ' + CNTS * CINS + '개)에 ' + now + '번 읽었다');
    const rec = await reads({ cra: '20991231T000000', lvl: '99' });
    assert.ok(now < rec / 2, '재귀보다 덜 읽지 않는다: ' + now + ' / ' + rec);
});
