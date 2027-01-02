'use strict';
// 관리 콘솔의 목록 · 건수와 정리 작업에서 휴지통에 든 것을 뺀다.
//
// 휴지통의 행은 경로가 `~번호…` 로 바뀌어 lookup 에 그대로 있고, cin 은 옮기지 않아 원래 경로에 부모 없이 남아 있다 — 표를 훑는
// 질의는 둘 다 만난다. 만료 · 미연결 목록에 나오면 관리자가 지우고, 그러면 되돌릴 것이 없어진다.
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./manage_app_helper');
const lib = require('./lib/trash_tree');
const p = lib.p;
lib.stub_sgn();

const PAST = '20200101T000000', NOW = '20270101T000000';
let h = null, T = null, sql = null, trash = null, cookie = null;
const log = [console.log, console.error, console.time, console.timeEnd];
test.before(async () => {
    console.log = console.error = console.time = console.timeEnd = () => {};
    h = await boot({});
    global.trash_days = 7;
    sql = h.db_sql; trash = require(lib.M('trash.js'));
    await new Promise((res) => require(lib.M('db_bootstrap.js')).readDataSwitches(res));
    T = lib.tree({ db: h.db, sql: sql, conn: h.conn });
    await h.seed('root', 'pw-for-test-1', 'admin');
    cookie = await h.login('root', 'pw-for-test-1');
    await T.cse();
});
test.after(async () => { [console.log, console.error, console.time, console.timeEnd] = log; await h.close(); });

const n_of = async (s, a) => Number((await T.one(s, a)).n);
async function move(ri) {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(h.conn, row, { fr: 'Croot' }, cb));
}
// 만료됐고, ACP 를 가리키고, 구독이 있는 AE 하나와 그 아래
async function plant(rn) {
    const ae = '/Mobius/' + rn, old = { et: PAST };
    await T.ae('/Mobius', rn, 'C' + rn, old);
    await p((cb) => sql.insert_acp(h.conn, T.base(ae, 'acp', 1, { pv: { acr: [] }, pvs: { acr: [] }, et: PAST }), cb));
    await T.cnt(ae, 'c', { et: PAST, acpi: [ae + '/acp'] });
    for (const n of ['i1', 'i2', 'i3']) { await T.cin(ae + '/c', n, undefined, old); }
    await T.sub(ae + '/c', 's', { et: PAST, nu: ['http://' + rn + '.test:1/n'] });
    await T.smd(ae + '/c/i1', 'd', old);
    await p((cb) => sql.insert_grp(h.conn, T.base(ae, 'g', 9, { mt: '0', cnm: 1, mnm: 9, mid: [ae], macp: [ae + '/acp'], mtv: 'true', csy: '1', gn: '', et: PAST }), cb));
    return ae;
}

// 관리 화면과 정리 작업이 쓰는 질의 전부
const drop = (o, k) => { const c = Object.assign({}, o); k.forEach((x) => { delete c[x]; }); return c; };
const QUERIES = {
    '만료 목록':                 () => p((cb) => sql.select_expired_page(h.conn, NOW, { limit: 500 }, cb)),
    '만료 목록 (cin 을 고름)':   () => p((cb) => sql.select_expired_page(h.conn, NOW, { limit: 500, types: [4, 23] }, cb)),
    '만료 건수':                 () => p((cb) => sql.count_expired_by_type(h.conn, NOW, cb)),
    '만료 정리 대상':            () => p((cb) => sql.select_expired_resources(h.conn, NOW, 500, cb)),
    '오래 쓰지 않은 리소스: 컨테이너': () => p((cb) => sql.select_container_ris(h.conn, cb)),
    '오래 쓰지 않은 리소스: 그 밖':    () => p((cb) => sql.select_non_cin_rows(h.conn, cb)),
    'ACP 목록':                  () => p((cb) => sql.select_acp_list(h.conn, {}, cb)),
    'ACP 참조 (acpi)':           () => p((cb) => sql.scan_acpi_refs(h.conn, {}, cb)),
    'ACP 참조 (macp)':           () => p((cb) => sql.scan_macp_refs(h.conn, {}, cb)),
    'AE 수':                     () => p((cb) => sql.select_sum_ae(h.conn, cb)),
    '바이트 합':                 () => p((cb) => sql.select_sum_cbs(h.conn, cb)),
    '구독 엔드포인트':           () => p((cb) => sql.select_sub_endpoint_rollup(h.conn, {}, cb)),
    '구독 점검':                 () => p((cb) => sql.audit_subscriptions(h.conn, {}, cb)),
    'AE 목록':                   () => p((cb) => sql.select_all_ae_rows(h.conn, cb))
};
async function ask() {
    const out = {};
    for (const k of Object.keys(QUERIES)) { out[k] = JSON.parse(JSON.stringify(await QUERIES[k]())); }
    return out;
}

test('관리 질의에 휴지통에 든 것이 나오지 않고, 지우지 않은 것은 글자까지 같다', async () => {
    await plant('stay');
    const before = await ask();
    const ae = await plant('gone');
    const both = await ask();
    for (const k of Object.keys(QUERIES)) { assert.notDeepStrictEqual(both[k], before[k], k + ' — 심은 것이 안 잡히면 이 시험이 뜻이 없다'); }
    await move(ae);
    const after = await ask();
    for (const k of Object.keys(QUERIES)) { assert.deepStrictEqual(after[k], before[k], k); }
    assert.strictEqual((await p((cb) => sql.select_subs_by_endpoint(h.conn, { endpoint: 'http://gone.test:1' }, cb))).rows.length, 0);
});

test('미연결 탐지는 휴지통 컨테이너의 cin 을 미연결로 세지 않는다', async () => {
    const ae = await plant('o1');
    await move(ae + '/c');                                                   // 부모 AE 는 있고 컨테이너만 지웠다
    const count = () => p((cb) => sql.count_orphan_lookup(h.conn, cb));
    const page = async () => (await p((cb) => sql.select_orphan_page(h.conn, { limit: 50 }, cb))).rows.map((r) => r.ri);
    assert.deepStrictEqual([await count(), await page()], [{ count: 0, capped: false }, []]);
    // 진짜 미연결은 그대로 잡힌다
    await p((cb) => sql.insert_lookup(h.conn, T.base('/Mobius/o1/none', 'x', 23), cb));
    assert.deepStrictEqual([await count(), await page()], [{ count: 1, capped: false }, ['/Mobius/o1/none/x']]);
    await T.raw("delete from lookup where ri = '/Mobius/o1/none/x'");
});

test('미연결 일괄 정리와 만료 정리가 휴지통의 cin 을 지우지 않는다', async () => {
    const ae = await plant('o2');
    const { tid } = await move(ae);
    const live = '/Mobius/o3';
    await T.ae('/Mobius', 'o3', 'Co3'); await T.cnt(live, 'c'); await T.cin(live + '/c', 'i');
    await p((cb) => sql.insert_lookup(h.conn, T.base('/Mobius/o3/none', 'x', 23), cb));
    await new Promise((res) => sql.delete_orphan_lookup(h.conn, res));
    await p((cb) => sql.delete_lookup_et(h.conn, NOW, 500, cb));
    assert.strictEqual(await n_of('select count(*) n from cin where pi = ?', [ae + '/c']), 3);
    assert.strictEqual(await n_of("select count(*) n from lookup where ri = '~" + tid + "' or ri like '~" + tid + "/%'"), 6);
    assert.strictEqual(await T.has('/Mobius/o3/none/x'), false);
    assert.strictEqual(await T.has(live + '/c/i'), true);
});

test('내용이 없는 데이터 목록에 휴지통의 것이 없다', async () => {
    const ae = '/Mobius/o4';
    await T.ae('/Mobius', 'o4', 'Co4'); await T.cnt(ae, 'c'); await T.cnt(ae, 'd');
    for (const c of ['c', 'd']) { await p((cb) => sql.insert_lookup(h.conn, T.base(ae + '/' + c, 'hollow', 4), cb)); }
    const list = async () => (await p((cb) => sql.select_lookup_only_cin_page(h.conn, { limit: 50 }, cb))).rows.map((r) => r.ri);
    assert.deepStrictEqual(await list(), [ae + '/c/hollow', ae + '/d/hollow']);
    await move(ae + '/c');
    assert.deepStrictEqual(await list(), [ae + '/d/hollow']);
    await T.raw('delete from lookup where ri = ?', [ae + '/d/hollow']);
});

// ── 콘솔의 삭제 작업 ─────────────────────────────────────────────────────────
async function job(kind, ris) {
    const r = await h.request('POST', '/api/jobs/' + kind, { ris: ris }, { Cookie: cookie });
    assert.strictEqual(r.status, 202, JSON.stringify(r.body));
    for (let i = 0; i < 500; i++) {
        const j = (await h.request('GET', '/api/jobs/' + r.body.id, undefined, { Cookie: cookie })).body;
        if (j.state !== 'running') { return j; }
        await new Promise((res) => setTimeout(res, 5));
    }
    throw new Error('작업이 끝나지 않는다');
}
// 부모 컨테이너가 없는 cin — 컨테이너의 lookup 행만 지운다
async function orphan_cin(rn) {
    const ae = '/Mobius/' + rn;
    await T.ae('/Mobius', rn, 'C' + rn); await T.cnt(ae, 'c'); await T.cin(ae + '/c', 'i');
    await T.raw('delete from lookup where ri = ?', [ae + '/c']);
    assert.strictEqual(await T.has(ae + '/c/i'), true);
    return ae + '/c/i';
}

test('진짜 미연결 cin 은 콘솔 작업이 DB 에서 지운다 — 7579 에는 없는 리소스다', async () => {
    const ri = await orphan_cin('j1');
    h.cse.calls.length = 0;
    const j = await job('orphan-delete', [ri]);
    assert.deepStrictEqual([j.ok, j.failed, j.skipped], [1, 0, 0], JSON.stringify(j));
    assert.deepStrictEqual([await T.has(ri), await n_of('select count(*) n from cin where ri = ?', [ri]), h.cse.calls.length], [false, 0, 0]);
});

test('콘솔 작업은 휴지통이 갖고 있는 cin 을 지우지 않는다', async () => {
    const ae = await plant('j2');
    await move(ae);
    h.cse.calls.length = 0;
    for (const kind of ['orphan-delete', 'expired-delete']) {
        const j = await job(kind, [ae + '/c/i1']);
        assert.deepStrictEqual([j.ok, j.failed, j.skipped], [0, 0, 1], kind + ' ' + JSON.stringify(j));
    }
    assert.deepStrictEqual([await T.has(ae + '/c/i1'), h.cse.calls.length], [true, 0]);
});

test('부모가 있는 cin 과 cin 이 아닌 미연결은 7579 로 보낸다', async () => {
    const ae = await plant('j3');
    await p((cb) => sql.insert_lookup(h.conn, T.base('/Mobius/j3/none', 'x', 23), cb));
    h.cse.calls.length = 0;
    await job('expired-delete', [ae + '/c/i1']);
    await job('orphan-delete', ['/Mobius/j3/none/x']);
    assert.deepStrictEqual(h.cse.calls.map((c) => c.method + ' ' + c.path), ['DELETE ' + ae + '/c/i1', 'DELETE /Mobius/j3/none/x']);
});

test('지우기 직전에 컨테이너가 다시 생겼으면 그 cin 을 지우지 않는다', async () => {
    const ri = await orphan_cin('j4');
    const real = sql.delete_orphan_cin;
    assert.strictEqual(typeof real, 'function');
    sql.delete_orphan_cin = function (conn, row, cb) { T.cnt('/Mobius/j4', 'c').then(() => real(conn, row, cb), (e) => cb(true, e)); };
    try {
        const j = await job('orphan-delete', [ri]);
        assert.deepStrictEqual([j.ok, j.skipped], [0, 1], JSON.stringify(j));
    } finally { sql.delete_orphan_cin = real; }
    assert.strictEqual(await T.has(ri), true);
});

test('cin 목록을 읽는 사이에 컨테이너가 지워지면 404 다', async () => {
    const ae = await plant('k1');
    const cw = require(lib.M('cin_window.js'));
    const real = cw.window;
    cw.window = (conn, pi, cb) => cb(null, { gone: true });
    try {
        const r = await h.request('GET', '/api/admin/cin?pi=' + encodeURIComponent(ae + '/c'), undefined, { Cookie: cookie });
        assert.strictEqual(r.status, 404, JSON.stringify(r.body));
    } finally { cw.window = real; }
});
