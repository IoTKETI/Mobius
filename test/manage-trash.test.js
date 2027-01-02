'use strict';
// 콘솔의 휴지통 — 관리자가 지운 리소스를 보고, 되돌리고, 보관 기간을 기다리지 않고 비운다(mobius/manage/routes_trash.js).
// 실제 SQLite 에 리소스를 심고 trash.move 로 지운다 — 7579 는 쓰지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./manage_app_helper');
const lib = require('./lib/trash_tree');
const p = lib.p;
lib.stub_sgn();

const SUPER = 'Ssuper-value', ORIGIN = 'Cconsole-origin';
let h = null, T = null, sql = null, trash = null, admin = null, user = null;
const log = [console.log, console.error, console.time, console.timeEnd];
const errors = [];
test.before(async () => {
    console.log = console.time = console.timeEnd = () => {};
    console.error = (...a) => { errors.push(a.join(' ')); };
    h = await boot({ superUser: SUPER, adminOrigin: ORIGIN });
    global.trash_days = 7;
    sql = h.db_sql; trash = require(lib.M('trash.js'));
    await new Promise((res) => require(lib.M('db_bootstrap.js')).readDataSwitches(res));
    T = lib.tree({ db: h.db, sql: sql, conn: h.conn });
    await h.seed('root', 'pw-for-test-1', 'admin');
    await h.seed('kim', 'pw-for-test-2', 'user');
    admin = { Cookie: await h.login('root', 'pw-for-test-1') };
    user = { Cookie: await h.login('kim', 'pw-for-test-2') };
    await T.cse();
});
test.after(async () => { [console.log, console.error, console.time, console.timeEnd] = log; await h.close(); });

let seq = 0;
// AE 하나 · c(cin 3건 30바이트) · c/k · 구독
async function plant() {
    const rn = 'x' + (++seq), ae = '/Mobius/' + rn;
    await T.ae('/Mobius', rn, 'C' + rn);
    await T.cnt(ae, 'c'); await T.cnt(ae + '/c', 'k'); await T.sub(ae + '/c', 's');
    for (const n of ['i1', 'i2', 'i3']) { await T.cin(ae + '/c', n); }
    return ae;
}
async function remove(ri, fr) {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return (await p((cb) => trash.move(h.conn, row, { fr: fr || 'Cowner' }, cb))).tid;
}
const get = async (q) => { const r = await h.request('GET', '/api/admin/trash' + (q || ''), undefined, admin); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
const entry = async (tid) => (await get()).entries.find((e) => e.tid === tid);
const post = (tid, what, who) => h.request('POST', '/api/admin/trash/' + tid + '/' + what, {}, who || admin);
// 기록은 응답 뒤에 남는다
async function logged(action) {
    for (let i = 0; i < 100; i++) {
        const r = await T.one('select login, action, target, result from console_log where action = ? order by lid desc limit 1', [action]);
        if (r) { await T.raw('delete from console_log'); return r; }
        await new Promise((res) => setTimeout(res, 10));
    }
    assert.fail(action + ' 기록이 없다');
}

test('관리자만 쓴다 — 사용자는 403 ADMIN_ONLY, 로그인 전은 401', async () => {
    const tid = await remove(await plant());
    for (const [m, u] of [['GET', ''], ['POST', '/' + tid + '/restore'], ['POST', '/' + tid + '/purge']]) {
        const body = m === 'POST' ? {} : undefined;
        const none = await h.request(m, '/api/admin/trash' + u, body);
        assert.deepStrictEqual([none.status, none.body.error], [401, 'NO_SESSION'], m + u);
        const mine = await h.request(m, '/api/admin/trash' + u, body, user);
        assert.deepStrictEqual([mine.status, mine.body.error], [403, 'ADMIN_ONLY'], m + u);
    }
    assert.strictEqual((await entry(tid)).state, 'kept');
});

test('목록의 모양', async () => {
    const ae = await plant();
    const tid = await remove(ae, 'Cowner');
    const list = await get();
    assert.strictEqual(list.days, 7);
    assert.strictEqual(list.next, null);
    const e = list.entries[0];
    assert.match(e.dt, /^\d{8}T\d{6}$/);
    assert.match(e.due, /^\d{8}T\d{6}$/);
    assert.ok(e.due > e.dt);
    assert.deepStrictEqual(Object.assign({}, e, { dt: '', due: '' }), { tid: tid, path: ae, ty: 2, fr: 'Cowner', dt: '', due: '', state: 'kept',
        rows: 4, cins: 3, bytes: 30, exists: false, parent: true });
});

test('같은 이름이 다시 있는지와 부모가 있는지를 알린다', async () => {
    const ae = await plant();
    const box = await remove(ae + '/c');
    await T.cnt(ae, 'c');
    await p((cb) => trash.hide_old_cins(h.conn, { ri: ae + '/c', ct: '20990101T000000' }, cb));      // 컨테이너 생성이 하는 일
    assert.deepStrictEqual([(await entry(box)).exists, (await entry(box)).parent], [true, true]);
    const whole = await remove(ae);
    assert.deepStrictEqual([(await entry(box)).exists, (await entry(box)).parent], [false, false]);
    assert.strictEqual((await entry(box)).cins, 0);       // 그 컨테이너의 옛 데이터는 나중에 지운 항목의 것이다
    assert.deepStrictEqual([(await entry(whole)).cins, (await entry(whole)).bytes], [3, 30]);
});

test('50개씩 최신부터이고 before 로 다음 쪽을 본다', async () => {
    const ae = '/Mobius/many';
    await T.ae('/Mobius', 'many', 'Cmany');
    for (let i = 0; i < 51; i++) { await T.cnt(ae, 'c' + i); await remove(ae + '/c' + i); }
    const first = await get();
    assert.strictEqual(first.entries.length, 50);
    assert.strictEqual(first.entries[0].path, ae + '/c50');
    assert.strictEqual(first.next, first.entries[49].tid);
    const second = await get('?before=' + first.next);
    assert.strictEqual(second.entries[0].path, ae + '/c0');
    assert.ok(second.entries.every((e) => e.tid < first.next));
    for (const bad of ['0', '-1', 'x', '1.5']) {
        const r = await h.request('GET', '/api/admin/trash?before=' + bad, undefined, admin);
        assert.deepStrictEqual([r.status, r.body.error], [400, 'BAD_CURSOR'], bad);
    }
    await T.raw('delete from trash where path like ?', [ae + '/%']);
    await T.raw("delete from lookup where ri like '~%' and sri like '%3-%' and pi = '~'");
});

test('adminOrigin 과 수퍼유저 값은 목록에 나오지 않는다 — fr 이 console 이다', async () => {
    const a = await remove(await plant(), SUPER), b = await remove(await plant(), ORIGIN), c = await remove(await plant(), 'Cother');
    assert.deepStrictEqual([(await entry(a)).fr, (await entry(b)).fr, (await entry(c)).fr], ['console', 'console', 'Cother']);
    const all = JSON.stringify(await get());
    assert.ok(!all.includes(SUPER) && !all.includes(ORIGIN) && !all.includes('superuser'));
});

test('되돌리면 원래대로이고 콘솔 기록에 남는다', async () => {
    const ae = await plant();
    const tid = await remove(ae);
    await T.raw('delete from console_log');
    const r = await post(tid, 'restore');
    assert.deepStrictEqual([r.status, r.body], [200, { ok: true, restored: 4, merged: 0, dropped: 0 }]);
    assert.strictEqual(await T.has(ae + '/c/k'), true);
    assert.strictEqual(await entry(tid), undefined);
    assert.deepStrictEqual(await logged('trash_restore'), { login: 'root', action: 'trash_restore', target: ae, result: 'ok' });
});

test('거절 코드와 상태가 표와 같고, 거절도 기록한다', async () => {
    const refused = async (tid, status, code, target) => {
        await T.raw('delete from console_log');
        const r = await post(tid, 'restore');
        assert.deepStrictEqual([r.status, r.body.error], [status, code]);
        assert.ok(r.body.message && !/undefined|null/.test(r.body.message), r.body.message);
        assert.deepStrictEqual(await logged('trash_restore'), { login: 'root', action: 'trash_restore', target: target, result: code });
        return r.body.message;
    };
    await refused(999999, 404, 'NOT_FOUND', '999999');

    const a = await plant(), box = await remove(a + '/c');
    await T.sub(a, 'c');
    await refused(box, 409, 'TYPE_CHANGED', a + '/c');
    const whole = await remove(a);
    await refused(box, 409, 'NO_PARENT', a + '/c');

    // 같은 AE-ID 를 다른 이름의 AE 가 쓰고 있다 — 어느 것인지 알려 준다
    await T.ae('/Mobius', 'holder', 'C' + a.slice('/Mobius/'.length));
    assert.match(await refused(whole, 409, 'AEID_TAKEN', a), /\/Mobius\/holder/);

    await T.raw("update trash set state = 'purging' where tid = ?", [whole]);
    await refused(whole, 409, 'PURGING', a);
});

test('새 컨테이너에 합친 항목은 배치가 정리할 때까지 restored 로 보이고, 다시 되돌리거나 비울 수 없다', async () => {
    const a = await plant(), tid = await remove(a + '/c');
    await T.cnt(a, 'c');
    const r = await post(tid, 'restore');
    assert.deepStrictEqual([r.status, r.body.merged], [200, 1]);
    assert.strictEqual((await entry(tid)).state, 'restored');
    for (const what of ['restore', 'purge']) {
        const no = await post(tid, what);
        assert.deepStrictEqual([no.status, no.body.error], [409, 'PURGING']);
        assert.match(no.body.message, /되돌렸거나/);
    }
});

test('번호가 아닌 것은 404 다', async () => {
    for (const bad of ['0', '-1', 'x', '1.5', '1e3']) {
        for (const what of ['restore', 'purge']) {
            const r = await post(bad, what);
            assert.deepStrictEqual([r.status, r.body.error], [404, 'NOT_FOUND'], bad + ' ' + what);
        }
    }
});

test('바로 비우기는 비울 때를 지금으로 바꾸고 기록한다. 지우는 것은 주기 작업이다', async () => {
    const ae = await plant();
    const tid = await remove(ae);
    await T.raw('delete from console_log');
    const r = await post(tid, 'purge');
    assert.deepStrictEqual([r.status, r.body], [202, { ok: true }]);
    const e = await entry(tid);
    assert.strictEqual(e.state, 'kept');
    const now = new Date(Date.now() + 1000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    assert.ok(e.due <= now, e.due + ' ' + now);
    assert.deepStrictEqual(await logged('trash_purge'), { login: 'root', action: 'trash_purge', target: ae, result: 'ok' });

    await T.raw("update trash set state = 'purging' where tid = ?", [tid]);
    const again = await post(tid, 'purge');
    assert.deepStrictEqual([again.status, again.body.error], [409, 'PURGING']);
    const none = await post(999999, 'purge');
    assert.deepStrictEqual([none.status, none.body.error], [404, 'NOT_FOUND']);
});

test('되돌리기 응답은 다시 세기를 기다리지 않고, 그 일은 다른 커넥션으로 한다', async () => {
    const tid = await remove(await plant());
    const real = trash.finish_restore;
    let held = null;
    trash.finish_restore = function (conn, r, cb) { held = { conn: conn, n: r.containers.length, cb: cb }; };
    try {
        const r = await post(tid, 'restore');
        assert.strictEqual(r.status, 200);
        for (let i = 0; i < 100 && !held; i++) { await new Promise((res) => setTimeout(res, 10)); }
        assert.strictEqual(held.n, 2);
        // 실패하면 로그만 남는다
        errors.length = 0;
        held.cb(true, { message: '끊겼다' });
        assert.ok(errors.some((e) => /끊겼다/.test(e)), errors.join('\n'));
    } finally { trash.finish_restore = real; }
});

test('세션은 보관 기간을 알린다 — 지우기 확인 문구가 그것으로 바뀐다', async () => {
    for (const who of [admin, user]) {
        assert.strictEqual((await h.request('GET', '/api/session', undefined, who)).body.trashDays, 7);
    }
});
