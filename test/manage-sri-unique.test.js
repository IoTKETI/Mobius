'use strict';
// 관리 프로세스는 lookup.sri 에 유일 인덱스가 있을 때만 sri 로 만든 비구조 주소('/<sri>')를 쓴다.
// 7579 의 '/<sri>' 는 sri 가 같은 행 중 첫 행에 닿으므로, 019 를 적용하지 않은 MySQL 설치처럼 sri 가 겹칠 수 있는
// DB 에서는 다른 리소스를 고치거나 지울 수 있다. 기동 때 한 번 묻고(db.uniqueColumn) 없으면 그 길을 닫는다 — 400 BAD_PATH.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';
const KO = '온도';
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
function exec(h, sql) {
    return new Promise((resolve, reject) => { h.db.execRaw(sql, h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r))); });
}
const cse = require('../mobius/manage/cse.js');

test('SQLite — lookup.sri 는 유일 인덱스가 있고, 지우면 없다고 답한다. 한 컬럼짜리가 아닌 인덱스 · 없는 컬럼은 아니다', async () => {
    const h = await boot({ cse: null });
    try {
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'sri', cb)), true);
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'rn', cb)), false);
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'no_such_column', cb)), false);
        // ae 의 (aei) 는 한 컬럼 유일, console_ae_link 의 PK 는 aei 하나
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'console_ae_link', 'aei', cb)), true);
        await exec(h, 'drop index idx_lookup_sri_unique');
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'sri', cb)), false);
        await exec(h, 'create unique index idx_two on lookup (sri, rn)');
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'sri', cb)), false, '두 컬럼짜리는 sri 유일이 아니다');
    } finally { await h.close(); }
});

test('표·컬럼 이름이 식별자 모양이 아니면 오류다 — PRAGMA 에 그대로 들어가지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        await assert.rejects(p((cb) => h.db.uniqueColumn(h.conn, "lookup'); drop table lookup; --", 'sri', cb)));
        await assert.rejects(p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'sri x', cb)));
        assert.strictEqual(await p((cb) => h.db.uniqueColumn(h.conn, 'lookup', 'sri', cb)), true);
    } finally { await h.close(); }
});

test('기동 확인이 "유일 아님" 이면 한글 이름 리소스는 sri 로 가지 않고 400 BAD_PATH — 7579 로 가지 않는다', async () => {
    const h = await boot({ cse: { status: 200, rsc: '2002', body: {} } });
    try {
        for (const t of ['cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
        await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
        const alice = await h.seed('alice', 'password-alice', 'user');
        const ae = { pi: '/Mobius', ri: '/Mobius/ae1', ty: 2, ct: T0, st: 0, rn: 'ae1', lt: T0, et: '20990101T000000', acpi: [], lbl: [], at: [], aa: [], sri: 'Cae1', spi: '/Mobius', cr: 'Cae1', or: '', apn: '', api: 'Napp', aei: 'Cae1', poa: [], nl: '', rr: 'true', csz: [], srv: [] };
        await p((cb) => h.db_sql.insert_ae(h.conn, ae, cb));
        const cnt = { pi: '/Mobius/ae1', ri: '/Mobius/ae1/' + KO, ty: 3, ct: T0, st: 0, rn: KO, lt: T0, et: '20990101T000000', acpi: [], lbl: [], at: [], aa: [], sri: 'sKo1', spi: '/Mobius/ae1', cr: 'Cae1', or: '', mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' };
        await p((cb) => h.db_sql.insert_cnt(h.conn, cnt, cb));
        await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: 'Cae1', aid: alice, via: 'admin', linked_at: T0 }, cb));
        const u = { Cookie: await h.login('alice', 'password-alice') };

        await exec(h, 'drop index idx_lookup_sri_unique');
        assert.strictEqual(await p((cb) => cse.detect_sri_unique(h.db, h.conn, cb)), false);
        let r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(cnt.ri), undefined, u);
        assert.strictEqual(r.status, 400, JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'BAD_PATH');
        assert.strictEqual(h.cse.calls.length, 0);
        // ASCII 구조 경로는 sri 와 상관없이 그대로 간다
        r = await h.request('PUT', '/api/me/resources', { ri: '/Mobius/ae1', attrs: { lbl: ['z'] } }, u);
        assert.strictEqual(h.cse.calls.length, 1, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[0].path, '/Mobius/ae1');

        await exec(h, 'create unique index idx_lookup_sri_unique on lookup (sri)');
        assert.strictEqual(await p((cb) => cse.detect_sri_unique(h.db, h.conn, cb)), true);
        h.cse.set({ status: 200, rsc: '2002', body: {} });
        r = await h.request('DELETE', '/api/me/resources?ri=' + encodeURIComponent(cnt.ri), undefined, u);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(h.cse.calls[h.cse.calls.length - 1].path, '/sKo1');
    } finally { await h.close(); }
});

test('확인이 실패하면(어댑터 오류) 유일 아님으로 둔다', async () => {
    const fake = { uniqueColumn: (c, t, col, cb) => cb(true, { code: 'UNKNOWN', message: 'boom' }) };
    const r = await new Promise((resolve) => cse.detect_sri_unique(fake, null, (e, v) => resolve({ e, v })));
    assert.ok(r.e);
    assert.strictEqual(cse.address('/Mobius/ae1/' + KO, 'sK'), null);
    cse.set_sri_unique(true);
    assert.strictEqual(cse.address('/Mobius/ae1/' + KO, 'sK'), '/sK');
});
