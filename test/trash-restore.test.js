'use strict';
// 휴지통에서 되돌린다(trash.restore · finish_restore). oneM2M 에 없는 동작이라 7579 에는 없고 관리 콘솔만 부른다.
// 원래 경로가 비어 있으면 지우기 전 그대로 돌아오고, 그 사이 같은 이름으로 다시 만든 것이 있으면 새 것을 둔 채 비어 있는 것만 되돌린다.
// 컨테이너는 옛 cin 을 새 컨테이너에 합친다.
// 같은 장면을 두 모드로 돈다 — trigger(카운터를 트리거가 센다) · app(트리거가 없는 DB, 앱이 센다).
const test = require('node:test');
const { describe, before, beforeEach } = test;
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const http_cse = require('./lib/http_cse');
const p = lib.p;

let cse = null, env = null, T = null, trash = null, sql = null;
const log = [console.log, console.error, console.time, console.timeEnd];
test.before(async () => {
    console.log = console.error = console.time = console.timeEnd = () => {};
    cse = await http_cse.boot({ name: 'trash-restore' });
    env = cse.env; T = cse.T; sql = env.sql; trash = require(lib.M('trash.js'));
    await T.cse();
});
test.after(async () => { [console.log, console.error, console.time, console.timeEnd] = log; await cse.close(); });

const LATER = '20990101T000000';
const n_of = async (s, a) => Number((await T.one(s, a)).n);
const num = async (s, a) => { const r = await T.one(s, a); return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^\d+$/.test(String(v)) ? Number(v) : v])); };
async function counts() {
    return { trash: await n_of('select count(*) n from trash'), trash_cnt: await n_of('select count(*) n from trash_cnt'),
        lookup_trash: await n_of("select count(*) n from lookup where ri like '~%'") };
}
const NONE = { trash: 0, trash_cnt: 0, lookup_trash: 0 };
const del = async (ri) => { const r = await cse.del(ri); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return Number((await T.one('select max(tid) n from trash')).n); };
const start = (tid) => p((cb) => trash.restore(env.conn, tid, cb));
async function restore(tid) {
    const r = await start(tid);
    assert.strictEqual(r.refuse, undefined, JSON.stringify(r));
    await p((cb) => trash.finish_restore(env.conn, r, cb));
    return r;
}
const tick = () => p((cb) => trash.purge_tick(env.conn, { now: LATER }, cb));
const early = () => p((cb) => trash.purge_tick(env.conn, { now: '20200101T000000' }, cb));      // 비울 때가 된 항목이 없다
const shown = async (ri) => { const r = await cse.get(ri); assert.strictEqual(r.status, 200, ri + ' ' + JSON.stringify(r.body)); const b = r.body['m2m:cnt']; return [b.cni, b.cbs]; };
const status = async (u) => (await cse.get(u)).status;
const made = async (pi, ty, body, origin) => { const r = await cse.post(pi, ty, body, origin); assert.strictEqual(r.status, 201, JSON.stringify(r.body)); return r; };
// 저장된 개수는 그 자리의 cin 행 수다
async function counted(ri) {
    const c = await num('select count(*) n, coalesce(sum(cs), 0) b from cin where pi = ?', [ri]);
    assert.deepStrictEqual(await num('select cni, cbs from cnt where ri = ?', [ri]), { cni: c.n, cbs: c.b }, ri);
}
// 모든 표의 내용 — 실패한 되돌리기가 아무것도 바꾸지 않았는지 본다
async function dump() {
    const out = {};
    for (const t of ['lookup', 'ae', 'cnt', 'sub', 'cin', 'smd', 'cnt_hide', 'trash', 'trash_cnt']) {
        out[t] = JSON.parse(JSON.stringify(await T.raw('select * from ' + t))).map((r) => JSON.stringify(r)).sort();
    }
    return out;
}

for (const mode of ['trigger', 'app']) {
    describe('모드 ' + mode, () => {
        let seq = 0, A = null, C1 = null, AEI = null;
        before(async () => {
            if (mode === 'app') {
                for (const t of ['cin_counter_ins', 'cin_counter_del']) { await T.raw('drop trigger if exists ' + t); }
            }
            global.cnt_counter_trigger = (mode === 'trigger');
            global.cin_insert_trigger = (mode === 'trigger');
        });
        // AE · c1(cin 3건, 30바이트) · c1/deep · 구독 둘 · cinA 아래 semanticDescriptor
        beforeEach(async () => {
            for (const r of await T.raw('select tid from trash')) { await T.raw("update trash set due = '20000101T000000' where tid = ?", [r.tid]); }
            await tick();
            assert.deepStrictEqual(await counts(), NONE);
            const rn = mode + (++seq);
            A = '/Mobius/' + rn; C1 = A + '/c1'; AEI = 'C' + rn;
            await T.ae('/Mobius', rn, AEI);
            await T.cnt(A, 'c1');
            await T.cnt(C1, 'deep');
            await T.sub(C1, 's1');
            for (const n of ['cinA', 'cinB', 'cinC']) { await T.cin(C1, n); }
            await T.smd(C1 + '/cinA', 'd');
            await T.cin(C1 + '/deep', 'k');
            cse.sent.length = 0;
        });
        async function snapshot() {
            const out = [];
            for (const u of [A, C1, C1 + '/deep', C1 + '/s1', C1 + '/la', C1 + '/ol', C1 + '/cinA/d', A + '?fu=1', '/' + AEI, C1 + '?rcn=4']) {
                const r = await cse.get(u);
                out.push([u, r.status, r.body]);
            }
            return out;
        }

        test('이름이 비어 있으면 되돌린 응답이 지우기 전과 글자까지 같다', async () => {
            const was = await snapshot();
            assert.ok(was.every((x) => x[1] === 200), JSON.stringify(was.map((x) => [x[0], x[1]])));
            const tid = await del(A);
            assert.strictEqual(await status(C1), 404);
            const r = await restore(tid);
            assert.deepStrictEqual([r.restored, r.merged, r.dropped], [5, 0, 0]);
            assert.deepStrictEqual(await snapshot(), was);
            assert.deepStrictEqual(await counts(), NONE);
            await counted(C1);
            // 표의 줄도 그대로다 — AE 만 st 밖에서 다시 읽는다
            assert.strictEqual((await T.one('select aei from ae where ri = ?', [A])).aei, AEI);
            assert.strictEqual((await T.one('select pi from sub where ri = ?', [C1 + '/s1'])).pi, C1);
        });

        test('한도 밖으로 숨은 cin 은 되돌려도 숨어 있다', async () => {
            assert.strictEqual((await cse.put(C1, { 'm2m:cnt': { mni: 2 } })).status, 200);
            assert.strictEqual((await cse.put(C1, { 'm2m:cnt': { mni: 9 } })).status, 200);      // 경계가 선다 — cinA 는 계속 숨는다
            assert.deepStrictEqual(await shown(C1), [2, 20]);
            await restore(await del(C1));
            assert.deepStrictEqual(await shown(C1), [2, 20]);
            assert.strictEqual(await status(C1 + '/cinA'), 404);
            await counted(C1);
        });

        test('되돌린 구독이 다시 알림을 보내고, 되돌리기 자체는 알리지 않는다', async () => {
            const tid = await del(A);
            cse.sent.length = 0;
            await restore(tid);
            assert.strictEqual(cse.sent.length, 0);
            await made(C1, 4, { 'm2m:cin': { rn: 'after', con: 'x' } });
            await new Promise((r) => setTimeout(r, 50));
            assert.strictEqual(cse.sent.length, 1);
        });

        test('새 컨테이너가 있으면 옛 cin 을 합친다 — 개수가 더해지고 새 것의 mni 를 지킨다', async () => {
            const tid = await del(C1);
            await made(A, 3, { 'm2m:cnt': { rn: 'c1', lbl: ['new'], mni: 100 } });
            await made(C1, 4, { 'm2m:cin': { rn: 'new1', con: 'x'.repeat(5) } });
            assert.deepStrictEqual(await shown(C1), [1, 5]);
            const r = await restore(tid);
            assert.deepStrictEqual([r.restored, r.merged, r.dropped], [3, 1, 1]);      // deep · s1 · cinA/d 는 비어 있었다
            const box = (await cse.get(C1)).body['m2m:cnt'];
            assert.deepStrictEqual([box.cni, box.cbs, box.lbl, box.mni], [4, 35, ['new'], 100]);
            assert.deepStrictEqual([await status(C1 + '/cinA'), await status(C1 + '/cinA/d'), await status(C1 + '/deep/la')], [200, 200, 200]);
            assert.strictEqual((await cse.get(C1 + '/la')).body['m2m:cin'].rn, 'new1');
            await counted(C1);
            await tick();
            assert.deepStrictEqual(await counts(), NONE);
            assert.deepStrictEqual(await shown(C1), [4, 35]);
        });

        test('합친 뒤에는 새 컨테이너의 한도로 숨는다', async () => {
            const tid = await del(C1);
            await made(A, 3, { 'm2m:cnt': { rn: 'c1', mni: 2 } });
            await made(C1, 4, { 'm2m:cin': { rn: 'new1', con: 'x'.repeat(5) } });
            await restore(tid);
            assert.deepStrictEqual(await shown(C1), [2, 15]);
            assert.deepStrictEqual([await status(C1 + '/cinA'), await status(C1 + '/cinC')], [404, 200]);
        });

        test('합친 옛 cin 의 pi 는 새 컨테이너의 ri 다 — 되돌린 하위 리소스도', async () => {
            const tid = await del(C1);
            const was = (await made(A, 3, { 'm2m:cnt': { rn: 'c1' } })).body['m2m:cnt'].ri;
            await restore(tid);
            await early();
            for (const [u, k] of [['/cinA', 'm2m:cin'], ['/cinC', 'm2m:cin'], ['/deep', 'm2m:cnt'], ['/s1', 'm2m:sub']]) {
                assert.strictEqual((await cse.get(C1 + u)).body[k].pi, was, u);
            }
        });

        test('새 AE 가 있으면 새 것을 두고 비어 있는 하위만 되돌린다', async () => {
            const tid = await del(A);
            const rn = A.slice('/Mobius/'.length);
            await made('/Mobius', 2, { 'm2m:ae': { rn: rn, api: 'N.new', rr: true } }, 'Cnew' + rn);
            const fresh = (await cse.get(A)).body;
            const r = await restore(tid);
            assert.deepStrictEqual([r.restored, r.merged, r.dropped], [4, 0, 1]);
            assert.deepStrictEqual((await cse.get(A)).body, fresh);
            assert.deepStrictEqual(await shown(C1), [3, 30]);
            assert.strictEqual((await cse.get(C1)).body['m2m:cnt'].pi, fresh['m2m:ae'].ri);
            await tick();
            assert.deepStrictEqual(await counts(), NONE);
            assert.deepStrictEqual(await shown(C1), [3, 30]);
        });

        // 거절 — 아무것도 바뀌지 않는다
        async function refused(tid, want) {
            const was = await dump();
            assert.deepStrictEqual(await start(tid), want);
            assert.deepStrictEqual(await dump(), was);
        }
        test('부모가 없으면 NO_PARENT 이고 아무것도 바뀌지 않는다', async () => {
            const one = await del(C1);
            await del(A);
            await refused(one, { refuse: 'NO_PARENT' });
        });
        test('같은 이름에 다른 타입이 있으면 TYPE_CHANGED', async () => {
            const tid = await del(C1);
            await made(A, 23, { 'm2m:sub': { rn: 'c1', nu: ['http://127.0.0.1:1/n'] } });
            await refused(tid, { refuse: 'TYPE_CHANGED' });
        });
        test('같은 AE-ID 가 다른 이름으로 등록되어 있으면 AEID_TAKEN 과 그 경로를 준다', async () => {
            const tid = await del(A);
            await T.ae('/Mobius', 'other' + mode, AEI);
            await refused(tid, { refuse: 'AEID_TAKEN', holder: '/Mobius/other' + mode });
            await T.raw('delete from lookup where ri = ?', ['/Mobius/other' + mode]);
        });
        test('없는 번호는 NOT_FOUND, 비우기를 시작한 항목은 PURGING 이다', async () => {
            const tid = await del(A);
            await refused(99999, { refuse: 'NOT_FOUND' });
            await T.raw("update trash set state = 'purging' where tid = ?", [tid]);
            await refused(tid, { refuse: 'PURGING' });
        });

        test('두 번 지운 컨테이너 — 앞의 것을 되돌리면 빈 컨테이너이고, 그 뒤 나중 것을 되돌리면 데이터가 돌아온다', async () => {
            const one = await del(C1);
            await made(A, 3, { 'm2m:cnt': { rn: 'c1', lbl: ['second'] } });
            await made(C1, 4, { 'm2m:cin': { rn: 'n1', con: 'x'.repeat(7) } });
            const two = await del(C1);
            const cts = async () => (await T.raw('select ri, ct from lookup where pi = ? and ty = 4 order by ri', [C1])).map((r) => r.ri + ' ' + r.ct);
            const was = await cts();

            await restore(one);
            assert.deepStrictEqual(await shown(C1), [0, 0]);
            assert.deepStrictEqual([await status(C1 + '/la'), await status(C1 + '/n1'), await status(C1 + '/cinA')], [404, 404, 404]);
            assert.strictEqual(await n_of('select tid n from trash_cnt where ri = ?', [C1]), two);
            await counted(C1);
            await made(C1, 4, { 'm2m:cin': { rn: 'n2', con: 'x' } });
            assert.deepStrictEqual(await shown(C1), [1, 1]);

            await restore(two);
            assert.deepStrictEqual(await shown(C1), [5, 38]);
            assert.deepStrictEqual([await status(C1 + '/n1'), await status(C1 + '/cinA'), await status(C1 + '/n2')], [200, 200, 200]);
            await counted(C1);
            // 옛 cin 의 생성 시각은 그대로다
            const old = was.filter((x) => x.indexOf('/n1 ') < 0);
            assert.deepStrictEqual((await cts()).filter((x) => old.indexOf(x) >= 0), old);
            await tick();
            assert.deepStrictEqual(await counts(), NONE);
            assert.deepStrictEqual(await shown(C1), [5, 38]);
        });

        test('다른 타입에 자리를 내준 컨테이너의 cin 은 다음 배치가 지운다', async () => {
            const tid = await del(A);
            await made('/Mobius', 2, { 'm2m:ae': { rn: A.slice('/Mobius/'.length), api: 'N.new', rr: true } }, 'Cnew' + AEI);
            await made(A, 23, { 'm2m:sub': { rn: 'c1', nu: ['http://127.0.0.1:1/n'] } });
            const r = await restore(tid);
            assert.deepStrictEqual([r.restored, r.merged, r.dropped], [0, 0, 5]);
            assert.strictEqual((await T.one('select state from trash where tid = ?', [tid])).state, 'restored');
            await early();      // 비울 때를 기다리지 않는다
            assert.deepStrictEqual(await counts(), NONE);
            assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [C1]), 0);
            assert.strictEqual(await status(C1), 200);       // 새 구독은 그대로다
        });

        test('도중에 실패하면 휴지통이 그대로이고 다시 하면 된다', async () => {
            const tid = await del(C1);
            await made(A, 3, { 'm2m:cnt': { rn: 'c1' } });
            await made(C1, 4, { 'm2m:cin': { rn: 'n1', con: 'x' } });
            const was = await dump();
            const real = sql.set_trash_state;
            sql.set_trash_state = function (c, t, s, cb) { cb(true, { message: '끊겼다' }); };      // 되돌리기의 마지막 문장
            try { await assert.rejects(start(tid), /끊겼다/); } finally { sql.set_trash_state = real; }
            assert.deepStrictEqual(await dump(), was);
            await restore(tid);
            assert.deepStrictEqual(await shown(C1), [4, 31]);
        });

        // 합친 cin 의 부모 칸(pi)과 개수는 배치가 고친다 — 관리 프로세스가 다시 떠도 끊기지 않는다
        test('합친 것은 배치가 마무리한다 — pi 와 개수를 맞추고 항목을 지운다', async () => {
            const tid = await del(C1);
            const was = (await made(A, 3, { 'm2m:cnt': { rn: 'c1' } })).body['m2m:cnt'].ri;
            await made(C1, 4, { 'm2m:cin': { rn: 'n1', con: 'x' } });
            const r = await start(tid);
            assert.strictEqual(r.merged, 1);
            assert.strictEqual((await T.one('select state from trash where tid = ?', [tid])).state, 'restored');
            assert.deepStrictEqual(await shown(C1), [4, 31]);                          // 되돌린 것은 벌써 보인다
            await refused(tid, { refuse: 'PURGING' });
            await p((cb) => sql.adjust_cnt_counters(env.conn, C1, 2, 0, cb));          // 옮기는 사이에 어긋난 몫
            assert.deepStrictEqual(await early(), { entries: 1, cins: 0, rows: 1, more: false });
            for (const u of ['/cinA', '/cinC', '/n1']) { assert.strictEqual((await cse.get(C1 + u)).body['m2m:cin'].pi, was, u); }
            assert.deepStrictEqual(await shown(C1), [4, 31]);
            await counted(C1);
            assert.deepStrictEqual(await counts(), NONE);
        });

        test('마무리가 도중에 실패하면 다음 배치가 다시 한다', async () => {
            const tid = await del(C1);
            const was = (await made(A, 3, { 'm2m:cnt': { rn: 'c1' } })).body['m2m:cnt'].ri;
            await restore(tid);
            const real = sql.set_lookup_spi;
            sql.set_lookup_spi = function (c, ris, spi, cb) { cb(true, { message: '끊겼다' }); };
            try { await assert.rejects(early(), /끊겼다/); } finally { sql.set_lookup_spi = real; }
            assert.strictEqual((await T.one('select state from trash where tid = ?', [tid])).state, 'restored');
            await early();
            assert.strictEqual((await cse.get(C1 + '/cinB')).body['m2m:cin'].pi, was);
            assert.deepStrictEqual(await shown(C1), [3, 30]);
            assert.deepStrictEqual(await counts(), NONE);
        });

        test('합친 컨테이너는 마무리가 끝난 뒤에 스윕한다', async () => {
            const tid = await del(C1);
            await made(A, 3, { 'm2m:cnt': { rn: 'c1', mni: 1 } });
            await restore(tid);
            await p((cb) => sql.purge_sweep(env.conn, {}, cb));
            assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [C1]), 3);
            await early();
            await p((cb) => sql.purge_sweep(env.conn, {}, cb));
            assert.deepStrictEqual(await T.ris("pi = ? and ty = '4'", [C1]), [C1 + '/cinC']);
            await counted(C1);
        });

        test('데이터의 주인은 경로를 모두 잠근 뒤에 읽는다', async () => {
            const tid = await del(A);
            const seen = [], real = [sql.select_rows_in, sql.select_trash_cnts];
            sql.select_rows_in = function (c, ris, lock, cb) { if (lock) { seen.push('잠금'); } real[0](c, ris, lock, cb); };
            sql.select_trash_cnts = function () { seen.push('주인'); real[1].apply(null, arguments); };
            try { await start(tid); } finally { sql.select_rows_in = real[0]; sql.select_trash_cnts = real[1]; }
            assert.ok(seen.length > 3 && seen.lastIndexOf('잠금') < seen.indexOf('주인'), seen.join());
        });

        // ── 지우고 다시 만들기를 되풀이할 때 ── 그 경로의 cin 은 언제나 마지막 항목의 것이다. 먼저 지운 데이터도 그 항목의 비울 때가
        // 되면 지운다. 그때의 데이터인지는 지운 때(trash.dt)보다 앞에 생겼는지로 안다
        const expire = (tid) => T.raw("update trash set due = '20000101T000000' where tid = ?", [tid]);
        // 지운 때를 심은 cin 의 시각에 맞춘다(T.stamp 는 부를 때마다 1초씩 뒤다)
        async function del_then(ri) { const tid = await del(ri); await T.raw('update trash set dt = ? where tid = ?', [T.stamp(), tid]); return tid; }
        const again = (rn, more) => made(A, 3, { 'm2m:cnt': Object.assign({ rn: rn }, more) });

        test('지우고 다시 만들기를 되풀이해도 비울 때가 지난 데이터는 남지 않는다', async () => {
            const tids = [];
            for (let i = 1; i <= 4; i++) {
                tids.push(await del_then(C1));
                await again('c1');
                for (const x of ['x', 'y', 'z']) { await T.cin(C1, x + i); }
                if (i >= 3) {
                    await expire(tids[i - 3]);
                    const out = await early();
                    assert.deepStrictEqual([out.entries, out.cins], [1, i === 3 ? 4 : 3], '' + i);      // 첫 항목에는 deep 의 cin 도 있다
                }
                assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [C1]), Math.min(3 + 3 * i, 9), '' + i);      // 비울 때가 안 된 둘과 지금 것
                assert.deepStrictEqual(await shown(C1), [3, 30]);
                await counted(C1);
            }
            assert.deepStrictEqual(await num('select hn, hb from cnt_hide where ri = ?', [C1]), { hn: 6, hb: 60 });
            assert.deepStrictEqual(await num('select tid, cni, cbs from trash_cnt where ri = ?', [C1]), { tid: tids[3], cni: 6, cbs: 60 });
            await restore(tids[3]);      // 남은 것은 그대로 되돌릴 수 있다
            assert.deepStrictEqual(await shown(C1), [9, 90]);
            await early();
            await counted(C1);
        });

        test('다시 만든 컨테이너에 cin 이 없었어도 앞 항목의 데이터를 지운다', async () => {
            const one = await del_then(C1);
            await again('c1');
            await del_then(C1);
            await again('c1');
            await T.cin(C1, 'y1');
            await expire(one);
            assert.strictEqual((await early()).cins, 4);      // c1 의 셋과 deep 의 하나
            assert.deepStrictEqual(await shown(C1), [1, 10]);
            assert.deepStrictEqual(await num('select hn, hb from cnt_hide where ri = ?', [C1]), { hn: 0, hb: 0 });
            await counted(C1);
            await tick();                                     // 나중 항목까지 비우면 스윕이 빈 경계를 걷는다
            await p((cb) => sql.purge_sweep(env.conn, {}, cb));
            assert.strictEqual(await n_of('select count(*) n from cnt_hide where ri = ?', [C1]), 0);
            assert.deepStrictEqual(await shown(C1), [1, 10]);
        });

        test('자리를 넘긴 데이터를 지울 때 보이는 cin 은 지우지 않는다', async () => {
            const one = await del(C1);
            await again('c1');
            await T.cin(C1, 'x1');
            const two = await del_then(C1);
            await again('c1');
            await T.cin(C1, 'y1');
            await T.raw("update trash set dt = '20990101T000000' where tid = ?", [one]);      // 시계가 뒤로 갔다
            await expire(one);
            await early();
            assert.deepStrictEqual(await shown(C1), [1, 10]);
            assert.strictEqual(await status(C1 + '/y1'), 200);
            assert.strictEqual((await T.one('select tid from trash')).tid, two);
            await counted(C1);
        });

        test('자리를 넘긴 데이터를 지우려는 사이 되돌려 합쳤으면 지우지 않는다', async () => {
            const one = await del_then(C1);
            await again('c1');
            await T.cin(C1, 'x1');
            const two = await del_then(C1);
            await again('c1');
            await expire(one);
            const real = sql.select_trash_passed;
            let found = 0;
            sql.select_trash_passed = function (c, t, ris, cb) { real(c, t, ris, (e, rows) => { found = rows.length; start(two).then(() => cb(e, rows), cb); }); };
            try { await early(); } finally { sql.select_trash_passed = real; }
            assert.strictEqual(found, 1);
            await early();
            assert.deepStrictEqual(await shown(C1), [4, 40]);
            await counted(C1);
        });

        test('되돌려 합친 데이터는 그 뒤 다시 지운 항목의 것이다 — 앞 항목의 정리가 지우지 않는다', async () => {
            const one = await del(C1);
            await again('c1');
            await restore(one);                       // one 은 restored — 배치가 아직 안 돌았다
            const two = await del(C1);
            await T.raw("update trash set dt = '20990101T000000' where tid = ?", [one]);
            await again('c1');
            await early();
            assert.deepStrictEqual(await num('select tid, cni, cbs from trash_cnt where ri = ?', [C1]), { tid: two, cni: 3, cbs: 30 });
            await restore(two);
            assert.deepStrictEqual(await shown(C1), [3, 30]);
        });

        test('지금 컨테이너가 없으면 자리를 넘긴 데이터를 건드리지 않는다 — 나중 항목이 비울 때 지운다', async () => {
            const one = await del_then(C1);
            await again('c1');
            await T.cin(C1, 'x1');
            const two = await del_then(C1);
            await expire(one);
            assert.strictEqual((await early()).cins, 1);      // deep 의 cin 하나 — c1 은 나중 항목의 것이다
            assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [C1]), 4);
            await expire(two);
            assert.strictEqual((await early()).cins, 4);
            assert.deepStrictEqual(await counts(), NONE);
        });

        test('빈 컨테이너를 지우고 다시 만들면 스윕이 바로 돌본다', async () => {
            await T.cnt(A, 'e');
            const E = A + '/e';
            await del(E);
            await again('e', { mni: 2 });
            assert.strictEqual(await n_of('select count(*) n from trash_cnt where ri = ?', [E]), 0);
            for (const x of ['a', 'b', 'c', 'd']) { await made(E, 4, { 'm2m:cin': { rn: x, con: 'x' } }); }
            await p((cb) => sql.purge_sweep(env.conn, {}, cb));
            assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [E]), 2);
        });

        test('되돌린 것을 다시 지우고 다시 되돌릴 수 있다', async () => {
            const was = await snapshot();
            for (let i = 0; i < 2; i++) { await restore(await del(A)); }
            assert.deepStrictEqual(await snapshot(), was);
        });
    });
}
