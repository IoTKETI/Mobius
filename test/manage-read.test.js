'use strict';
// 사용자 화면 조회 — tree · resource · cin. 실제 SQLite 와 실제 express 앱으로 본다.
// 리소스는 sql_action 의 insert 로 심는다(lookup + 타입 표 + 카운터 트리거가 운영과 같게 선다).
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./manage_app_helper');

const path = require('node:path');

// resource.js 는 sgn_man 을 거쳐 전역(MQTT 설정)을 읽는다 — 관리 프로세스는 conf_load 뒤에 부르지만 시험은 스텁을 심는다
const sm = require.resolve(path.join(__dirname, '..', 'mobius', 'sgn_man.js'));
require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: { post: function () {} } };

const T0 = '20260101T000000';

const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e instanceof Error ? e : new Error(JSON.stringify(r))) : res(r))));

function exec(h, sql) {
    return new Promise((resolve, reject) => {
        h.db.execRaw(sql, h.conn, (e, r) => (e ? reject(new Error(JSON.stringify(r))) : resolve(r)));
    });
}

async function wipe(h) {
    for (const t of ['cin', 'cnt', 'ae', 'lookup']) { await exec(h, 'delete from ' + t); }
}

function base(pi, rn, ty, extra) {
    return Object.assign({
        pi: pi, ri: pi + '/' + rn, ty: ty, ct: T0, st: 0, rn: rn, lt: T0, et: '20990101T000000',
        acpi: [], lbl: [], at: [], aa: [], sri: ty + '-' + pi + '/' + rn, spi: pi, cr: 'Cowner', or: ''
    }, extra || {});
}

async function seed_cb(h) {
    await exec(h, "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values ('/', '/Mobius', 5, '" + T0 + "', 0, 'Mobius', '" + T0 + "', '20990101T000000', 'cb1')");
}

async function seed_ae(h, rn, aei, pi) {
    const o = base(pi || '/Mobius', rn, 2, { sri: aei, cr: aei, apn: '', api: 'Napp', aei: aei, poa: [], nl: '', rr: 'true', csz: [], srv: [] });
    await p((cb) => h.db_sql.insert_ae(h.conn, o, cb));
    return o.ri;
}

async function seed_cnt(h, pi, rn, extra) {
    const o = base(pi, rn, 3, Object.assign({ mni: '3153600000', mbs: '3153600000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' }, extra || {}));
    await p((cb) => h.db_sql.insert_cnt(h.conn, o, cb));
    return o.ri;
}

let seq = 0;
async function seed_cin(h, pi, rn, con, ct, cr) {
    seq++;
    const text = typeof con === 'string' ? con : JSON.stringify(con);
    const o = base(pi, rn, 4, { ct: ct || ('20260102T' + String(100000 + seq).slice(-6)), cnf: '', con: con, cs: Buffer.byteLength(text), cr: cr || 'Cowner', sri: '4-' + seq });
    o.lt = o.ct;
    await p((cb) => h.db_sql.insert_cin(h.conn, o, cb));
    return o.ri;
}

async function link(h, aid, aei) {
    await p((cb) => h.db_sql.insert_console_link(h.conn, { aei: aei, aid: aid, via: 'admin', linked_at: T0 }, cb));
}

async function world(h) {
    h.cse && 0;
    await wipe(h);
    await seed_cb(h);
    const alice = await h.seed('alice', 'password-alice', 'user');
    const bob = await h.seed('bob', 'password-bob', 'user');
    await h.seed('root', 'password-root', 'admin');
    return {
        alice, bob,
        u: { Cookie: await h.login('alice', 'password-alice') },
        b: { Cookie: await h.login('bob', 'password-bob') },
        a: { Cookie: await h.login('root', 'password-root') }
    };
}

const enc = (a) => Buffer.from(JSON.stringify(a)).toString('base64url');
const q = (s) => encodeURIComponent(s);

test('연결되지 않은 AE 아래는 tree·resource·cin 모두 404', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1');
        const cin = await seed_cin(h, cnt, 'i1', 'v');
        for (const url of ['/api/me/tree?ri=' + q(ae), '/api/me/resource?ri=' + q(cin), '/api/me/cin?pi=' + q(cnt), '/api/me/resource?ri=' + q('/Mobius/none')]) {
            const r = await h.request('GET', url, undefined, w.u);
            assert.strictEqual(r.status, 404, url);
            assert.strictEqual(r.body.error, 'NOT_FOUND', url);
        }
        await link(h, w.bob, 'Cae1');
        const other = await h.request('GET', '/api/me/tree?ri=' + q(ae), undefined, w.u);
        assert.strictEqual(other.status, 404);
        await link(h, w.alice, 'Cnothing');
        const mine = await h.request('GET', '/api/me/resource?ri=' + q(cin), undefined, w.b);
        assert.strictEqual(mine.status, 200);
    } finally { await h.close(); }
});

test('이름에 빗금이 든 형제 AE 의 자손은 그 형제의 주인에게만 보인다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const a = await seed_ae(h, 'a', 'Ca');
        const ab = await seed_ae(h, 'a/b', 'Cab');
        const c = await seed_cnt(h, ab, 'c');
        await seed_cnt(h, a, 'mine');
        await link(h, w.alice, 'Ca');
        await link(h, w.bob, 'Cab');
        let r = await h.request('GET', '/api/me/resource?ri=' + q(c), undefined, w.u);
        assert.strictEqual(r.status, 404);
        r = await h.request('GET', '/api/me/resource?ri=' + q(c), undefined, w.b);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.body['m2m:cnt'].rn, 'c');
        // a 의 자식 목록에 a/b 의 자손이 섞이지 않는다
        r = await h.request('GET', '/api/me/tree?ri=' + q(a), undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body.rows.map((x) => x.rn), ['mine']);
    } finally { await h.close(); }
});

test('부모 없는 행은 누구에게도 안 보인다(관리자 경로는 보인다)', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        await seed_ae(h, 'ae1', 'Cae1');
        await link(h, w.alice, 'Cae1');
        const orphan = await seed_cnt(h, '/Mobius/gone', 'orph');
        let r = await h.request('GET', '/api/me/resource?ri=' + q(orphan), undefined, w.u);
        assert.strictEqual(r.status, 404);
        r = await h.request('GET', '/api/admin/resource?ri=' + q(orphan), undefined, w.a);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.ty, 3);
        // 사용자는 관리자 경로에 닿지 못한다
        r = await h.request('GET', '/api/admin/resource?ri=' + q(orphan), undefined, w.u);
        assert.strictEqual(r.status, 403);
    } finally { await h.close(); }
});

test('cin con 은 받은 타입 그대로 — 0 은 숫자, "0" 은 문자열, con_type 은 없다', async () => {
    const h = await boot({ cse: null });
    try {
        global.cin_has_con_type = true;
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1');
        const n = await seed_cin(h, cnt, 'num', 0);
        const s = await seed_cin(h, cnt, 'str', '0');
        const j = await seed_cin(h, cnt, 'obj', { a: 1 });
        await link(h, w.alice, 'Cae1');
        const get = async (ri) => (await h.request('GET', '/api/me/resource?ri=' + q(ri), undefined, w.u));
        let r = await get(n);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.ty, 4);
        assert.strictEqual(r.body.body['m2m:cin'].con, 0);
        assert.ok(!('con_type' in r.body.body['m2m:cin']));
        r = await get(s);
        assert.strictEqual(r.body.body['m2m:cin'].con, '0');
        r = await get(j);
        assert.deepStrictEqual(r.body.body['m2m:cin'].con, { a: 1 });
    } finally { await h.close(); }
});

test('cnt 의 cni·cbs 는 보이는 cin 만 센다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1', { mni: '2' });
        for (const rn of ['i1', 'i2', 'i3', 'i4']) { await seed_cin(h, cnt, rn, 'xy'); }
        await link(h, w.alice, 'Cae1');
        const r = await h.request('GET', '/api/me/resource?ri=' + q(cnt), undefined, w.u);
        assert.strictEqual(r.status, 200);
        const c = r.body.body['m2m:cnt'];
        assert.strictEqual(Number(c.cni), 2);
        assert.strictEqual(Number(c.cbs), 4);
    } finally { await h.close(); }
});

test('한도 밖 cin 은 cin 목록에 없고 resource 로 읽으면 404 NOT_VISIBLE', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1', { mni: '2' });
        const ris = [];
        for (const rn of ['i1', 'i2', 'i3']) { ris.push(await seed_cin(h, cnt, rn, 'v')); }
        await link(h, w.alice, 'Cae1');
        let r = await h.request('GET', '/api/me/cin?pi=' + q(cnt), undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body.rows.map((x) => x.rn), ['i3', 'i2']);
        r = await h.request('GET', '/api/me/resource?ri=' + q(ris[0]), undefined, w.u);
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.body.error, 'NOT_VISIBLE');
        r = await h.request('GET', '/api/me/resource?ri=' + q(ris[2]), undefined, w.u);
        assert.strictEqual(r.status, 200);
    } finally { await h.close(); }
});

test('disr 참인 컨테이너는 cin 목록이 disabled 이고 cin 을 읽으면 405', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1', { disr: 'true' });
        const cin = await seed_cin(h, cnt, 'i1', 'v');
        await link(h, w.alice, 'Cae1');
        let r = await h.request('GET', '/api/me/cin?pi=' + q(cnt), undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body, { disabled: true, rows: [] });
        r = await h.request('GET', '/api/me/resource?ri=' + q(cin), undefined, w.u);
        assert.strictEqual(r.status, 405);
        assert.strictEqual(r.body.error, 'RETRIEVAL_DISABLED');
    } finally { await h.close(); }
});

test('cin 목록은 최신부터, cursor 로 다음 쪽이 겹치지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1');
        const names = [];
        for (let i = 1; i <= 7; i++) {
            const rn = 'i' + i;
            names.push(rn);
            // 같은 초의 cin 이 섞이게 — ri 로 줄을 세운다
            await seed_cin(h, cnt, rn, 'v' + i, i <= 4 ? '20260102T000001' : '20260102T00000' + i);
        }
        await link(h, w.alice, 'Cae1');
        const seen = [];
        let cursor = null;
        let pages = 0;
        do {
            const r = await h.request('GET', '/api/me/cin?pi=' + q(cnt) + '&limit=3' + (cursor ? '&cursor=' + q(cursor) : ''), undefined, w.u);
            assert.strictEqual(r.status, 200);
            assert.ok(r.body.rows.length <= 3);
            r.body.rows.forEach((x) => seen.push(x.rn));
            cursor = r.body.next;
            pages++;
        } while (cursor && pages < 10);
        assert.strictEqual(pages, 3);
        assert.strictEqual(new Set(seen).size, 7);
        assert.deepStrictEqual(seen, ['i7', 'i6', 'i5', 'i4', 'i3', 'i2', 'i1']);
        const bad = await h.request('GET', '/api/me/cin?pi=' + q(cnt) + '&cursor=' + q('zzz'), undefined, w.u);
        assert.strictEqual(bad.status, 400);
        assert.strictEqual(bad.body.error, 'BAD_CURSOR');
    } finally { await h.close(); }
});

test('tree 는 cin 을 내지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const c1 = await seed_cnt(h, ae, 'c1');
        await seed_cnt(h, ae, 'c2');
        await seed_cin(h, c1, 'i1', 'v');
        await seed_cin(h, c1, 'i2', 'v');
        await seed_cnt(h, c1, 'sub');
        await link(h, w.alice, 'Cae1');
        let r = await h.request('GET', '/api/me/tree?ri=' + q(c1), undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body.rows.map((x) => x.rn), ['sub']);
        assert.strictEqual(r.body.next, null);
        // 쪽 나누기 — ty, ct, ri 순서, 겹치지 않는다
        r = await h.request('GET', '/api/me/tree?ri=' + q(ae) + '&limit=1', undefined, w.u);
        assert.strictEqual(r.body.rows.length, 1);
        assert.ok(r.body.next);
        const r2 = await h.request('GET', '/api/me/tree?ri=' + q(ae) + '&limit=1&cursor=' + q(r.body.next), undefined, w.u);
        assert.strictEqual(r2.body.rows.length, 1);
        assert.notStrictEqual(r2.body.rows[0].ri, r.body.rows[0].ri);
        assert.strictEqual(r2.body.next, null);
        const cur = JSON.parse(Buffer.from(r.body.next, 'base64url').toString());
        assert.strictEqual(cur.length, 3);
        assert.ok(enc(cur) === r.body.next);
    } finally { await h.close(); }
});

test('AE 상세의 otherCreators 는 aei 가 아닌 원본별 개수', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const ae = await seed_ae(h, 'ae1', 'Cae1');
        const cnt = await seed_cnt(h, ae, 'c1', { cr: 'Cae1' });
        // cin 은 원본 집계 대상이 아니다(큰 표) — cnt·sub 등 본문 표의 cr 만 센다
        await seed_cnt(h, ae, 'c2', { cr: 'Cother' });
        await seed_cnt(h, cnt, 'c3', { cr: 'Cother' });
        await link(h, w.alice, 'Cae1');
        let r = await h.request('GET', '/api/me/resource?ri=' + q(ae), undefined, w.u);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.ty, 2);
        assert.deepStrictEqual(r.body.otherCreators, [{ cr: 'Cother', n: 2 }]);
        r = await h.request('GET', '/api/me/resource?ri=' + q(cnt), undefined, w.u);
        assert.ok(!('otherCreators' in r.body));
    } finally { await h.close(); }
});

test('otherCreators — 이름에 빗금이 든 형제 AE 의 생성자는 서로 보이지 않는다', async () => {
    const h = await boot({ cse: null });
    try {
        const w = await world(h);
        const a = await seed_ae(h, 'a', 'Ca');
        const ab = await seed_ae(h, 'a/b', 'Cab');
        await seed_cnt(h, ab, 'c', { cr: 'Cbob-dev' });          // Alice 의 범위 안, Bob 의 자손
        await seed_cnt(h, a, 'b/x', { cr: 'Calice-dev' });        // Bob 의 범위 안, Alice 의 자손
        await seed_cnt(h, a, 'mine', { cr: 'Cother' });           // 형제가 아닌 다른 생성자
        await link(h, w.alice, 'Ca');
        await link(h, w.bob, 'Cab');
        let r = await h.request('GET', '/api/me/resource?ri=' + q(a), undefined, w.u);
        assert.strictEqual(r.status, 200);
        const crs = r.body.otherCreators.map((x) => x.cr).sort();
        assert.ok(!crs.includes('Cbob-dev'), '남의 생성자가 보인다: ' + crs);
        assert.ok(crs.includes('Cother'));
        // Calice-dev(b/x)는 Bob 의 범위에도 걸려 세지 않는다 — 알려진 한계(모자라게 셀 뿐 남의 것을 보이지 않는다)
        r = await h.request('GET', '/api/me/resource?ri=' + q(ab), undefined, w.b);
        assert.strictEqual(r.status, 200);
        const bcrs = r.body.otherCreators.map((x) => x.cr);
        assert.ok(!bcrs.includes('Calice-dev'), '남의 생성자가 보인다: ' + bcrs);
        assert.ok(!bcrs.includes('Cother'));
        assert.deepStrictEqual(bcrs, ['Cbob-dev']);
    } finally { await h.close(); }
});
