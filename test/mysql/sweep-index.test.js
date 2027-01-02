'use strict';
// 보존 스윕의 함수 인덱스(027)를 실제 MySQL 에서 본다 (2026-12-19).
//
// 글자만 보는 시험이 못 보는 것:
//   - 옵티마이저가 정말 그 인덱스로 넘은 행만 읽는가 — lookup 과 조인한 채로, 통계가 있는 크기에서
//   - 함수 인덱스의 숨은 컬럼이 `select *` 에 새지 않는가(생성 컬럼은 샜다 — migrations/004)
//   - 카운터 트리거(026 · 028)와 FK CASCADE 가 인덱스를 같이 바꾸는가
//   - ALTER 를 서버가 받아들이는가 — LOCK=NONE 은 거절한다(함수 인덱스는 숨은 컬럼을 같이 더한다)

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const lane = require('./_lane');

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//lane.test'; global.uservi = '3';

let f = null, sql = null, tap = null;
const N = 6000, OVER = 7;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));

test.before(async () => {
    await lane.fresh();
    f = await lane.facade();
    sql = require(path.join(lane.ROOT, 'mobius', 'sql_action'));
    tap = lane.recordingTap();
    const c = lane.rawConnection(lane.DB_NAME);
    try {
        const L = [], C = [];
        for (let i = 0; i < N; i++) {
            const ri = '/Mobius/ae' + (i % 20) + '/c' + i;
            L.push(['/Mobius/ae' + (i % 20), ri, 3, '20261219T000000', 0, 'c' + i, '20261219T000000', '20991231T000000', '[]', '[]', '[]', '[]', '3-' + i, '2-' + (i % 20)]);
            C.push([ri, 'C', 100, 1000, 0, i < OVER ? 101 : i % 101, 0, '', '']);
        }
        await lane.q(c, 'insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, `at`, aa, sri, spi) values ?', [L]);
        await lane.q(c, 'insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, `or`) values ?', [C]);
        await lane.q(c, 'analyze table cnt, lookup');
    } finally { c.end(); }
});
test.after(async () => { if (tap) { tap.restore(); } if (f) { await f.close(); } });

const find = () => p((cb) => sql.select_over_limit(f.conn, 100, cb));

test('넘은 컨테이너만 읽는다 — cnt 는 idx_cnt_over_limit(ref), lookup 은 고유 열쇠', async () => {
    tap.seen.length = 0;
    const rows = await find();
    assert.strictEqual(rows.length, OVER);
    const hit = tap.seen.filter((s) => /from `cnt`/.test(s.sql)).pop();
    const plan = await raw('explain ' + hit.sql, hit.bindings);
    const c = plan.find((r) => r.table === 'cnt'), l = plan.find((r) => r.table === 'lookup');
    assert.strictEqual(c.type, 'ref', JSON.stringify(plan));
    assert.strictEqual(c.key, 'idx_cnt_over_limit', JSON.stringify(plan));
    assert.strictEqual(l.type, 'eq_ref', JSON.stringify(plan));
    // 휴지통이 쥔 경로를 빼는 조건 — 작은 표이고 컨테이너마다 고유 열쇠로 본다
    assert.ok(plan.every((r) => r.table !== 'trash_cnt' || r.type !== 'ALL' || Number(r.rows) <= 1), JSON.stringify(plan));

    await raw('flush status');
    await find();
    const st = await raw("show session status where variable_name like 'Handler_read%'");
    const reads = st.reduce((s, r) => s + Number(r.Value), 0);
    assert.ok(reads <= OVER * 4 + 10, '컨테이너 ' + N + '개 중 ' + OVER + '개를 찾는데 ' + reads + '번 읽었다');
});

test('함수 인덱스는 select * 에 컬럼을 더하지 않는다', async () => {
    const row = (await raw('select * from cnt limit 1'))[0];
    assert.deepStrictEqual(Object.keys(row).sort(), ['cbs', 'cni', 'cr', 'disr', 'li', 'mbs', 'mia', 'mni', 'or', 'ri']);
});

test('트리거가 올린 카운터와 FK CASCADE 삭제가 인덱스에 반영된다', async () => {
    const ri = '/Mobius/ae0/c' + 100;                    // cni 100, mni 100 — 꼭 맞다
    const has = async () => (await find()).some((r) => r.ri === ri);
    assert.strictEqual(await has(), false);
    await raw("insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, `at`, aa, sri, spi, cs) values " +
        "(?, ?, 4, '20261219T000001', 0, 'x', '20261219T000001', '20991231T000000', '[]', '[]', '[]', '[]', '4-x', '', 1)", [ri, ri + '/x']);
    // cni 는 cin 행이 들어갈 때 오른다(028 의 cin 삽입 트리거)
    await raw("insert into cin (ri, pi, cr, cnf, cs, `or`, con) values (?, ?, 'C', '', 1, '', 'v')", [ri + '/x', ri]);
    assert.strictEqual(await has(), true, '트리거가 cni 를 101 로 올렸는데 스윕이 못 찾는다');
    await raw('delete from lookup where ri = ?', [ri]);   // cnt 행은 FK 가 지운다
    assert.strictEqual(await has(), false);
    const chk = await raw('check table cnt extended');
    assert.strictEqual(chk[chk.length - 1].Msg_text, 'OK', JSON.stringify(chk));
});

test('마이그레이션 027: 없는 DB 에 만들고, 두 번째는 이력만 남긴다 — 결과는 mobiusdb.sql 과 같다', async () => {
    const mig = require(path.join(lane.ROOT, 'migrations', '027-cnt-over-limit-index.js'));
    const def = async () => {
        const r = await raw("select expression e, seq_in_index s from information_schema.statistics where table_schema = database() and table_name = 'cnt' and index_name = 'idx_cnt_over_limit'");
        return r.map((x) => [String(x.e || x.E), Number(x.s || x.S)]);
    };
    const want = await def();
    assert.strictEqual(want.length, 1, 'mobiusdb.sql 이 인덱스를 만들지 않았다');
    await raw('alter table cnt drop index idx_cnt_over_limit');
    const ctx = { db: f.db, conn: f.conn, backend: 'mysql' };
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /없음/);
    // 인덱스가 없어도 스윕은 같은 답을 준다 — 코드와 적용의 순서가 상관없다
    assert.strictEqual((await find()).length, OVER);
    await p((cb) => mig.up(ctx, cb));
    assert.deepStrictEqual(await def(), want);
    assert.match(await p((cb) => mig.inspect(ctx, cb)), /이미/);
    await p((cb) => mig.up(ctx, cb));
    assert.deepStrictEqual(await def(), want);
});
