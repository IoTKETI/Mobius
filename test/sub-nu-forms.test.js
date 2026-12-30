'use strict';
// 구독 nu 를 적는 방식마다 — 구독이 만들어지고, 알림이 그 주소로 간다 (2026-12-30).
//
// TS-0001 표 9.6.8-2 의 notificationURI 는 두 갈래다. 바인딩이 정한 주소(http · coap · mqtt)거나, <AE> · <CSEBase> 의 리소스 ID
// (CSE 상대 · SP 상대 · 절대, 저마다 구조 · 비구조)다. ID 로 적으면 그 AE 의 poa 로 보낸다.
//
// 생성과 갱신(PUT)은 같은 확인을 지난다 — 발송이 쓰는 규칙(nu_resolve)으로 찾아 없으면 5204 다. 그래서 받은 nu 는 발송 때도
// 풀린다. 그 앞은 생성이 규칙을 따로 두어 발송되는 형태(/Mobius/ae · ?ct=json)를 거절했고, 갱신은 확인하지 않아 없는 리소스를
// 받은 뒤 알림만 안 갔다.
//
// 생성은 resource.create, 갱신은 resource._update_resource · _update_action 으로 실제 SQLite 에 태운다. 사건은 "같은 컨테이너에 다른
// 구독을 만든다"(net 3)이고, 발송기(sgn_man.post)가 받은 주소를 본다. 소켓까지 가는 것은 실서버로 봤다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

process.env.MOBIUS_SQLITE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-nuforms-')), 't.db');
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const sent = [];
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = {
    id: smPath, filename: smPath, loaded: true,
    exports: { post: (nu, ri, body, ss_ri) => { sent.push({ nu: nu, sub: ss_ri }); } }
};

let db = null, conn = null, resource = null, db_sql = null, seq = 0;
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const quietly = async (fn) => { const q = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = q; } };
const base = (rn, ty, extra) => Object.assign({
    pi: '/Mobius', ri: '/Mobius/' + rn, ty: ty, ct: '20261230T000000', st: 0, rn: rn, lt: '20261230T000000', et: '20991231T235959',
    acpi: [], lbl: [], at: [], aa: [], sri: 'nf-' + rn, spi: 'sp', cr: 'Ctest'
}, extra);

const ae = (rn, aei, poa) => p((cb) => db_sql.insert_ae(conn, base(rn, 2, { sri: aei, aei: aei, apn: '', api: 'N.t', poa: poa, or: '', nl: '', rr: 'true', csz: [], srv: ['3'] }), cb));
async function make_cnt(rn) {
    await p((cb) => db_sql.insert_cnt(conn, base(rn, 3, { mni: '3153600000', mbs: '3153600000', mia: '0', cni: 0, cbs: 0, li: '', or: '', disr: 'false' }), cb));
    return (await p((cb) => db.run(db.raw('select l.*, c.cni, c.cbs, c.mni, c.mbs from lookup l join cnt c on c.ri = l.ri where l.ri = ?', ['/Mobius/' + rn]), conn, cb)))[0];
}
const make_sub = (parent, nm, attrs) => new Promise((resolve) => resource.create({
    fr: 'Ctest', rqi: 'r1', nm: nm, to: parent.ri, ty: '23', rootnm: 'sub', pc: { sub: attrs },
    query: { rcn: 1, rt: 3 }, headers: {}, db_connection: conn, targetObject: { cnt: parent }
}, (c, out) => resolve(c || out.rsc)));

// 알림은 응답 뒤에 자기 커넥션을 빌려 나간다. 정해진 시간만 기다리면 바쁜 컴퓨터에서 모자라므로, 빌린 것을 모두 돌려줄 때까지 기다린다.
let borrowed = 0;
function count_connections() {
    const get = db.getConnection, release = db.release;
    db.getConnection = (cb) => { borrowed++; get((code, c) => { if (code !== '200') { borrowed--; } cb(code, c); }); };
    db.release = (c) => { borrowed--; return release(c); };
}
async function notified() {
    const end = Date.now() + 5000;
    do { await new Promise((r) => setTimeout(r, 20)); } while (borrowed > 0 && Date.now() < end);
}

test.before(async () => {
    resource = require(M('resource.js'));
    db_sql = require(M('sql_action.js'));
    db = require(M('db'));
    await quietly(async () => {
        conn = await new Promise((resolve, reject) => {
            db.connect((r) => {
                if (r !== '1') { return reject(new Error('connect ' + r)); }
                db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
            });
        });
        await new Promise((r) => require(M('db_bootstrap.js')).readDataSwitches(r));
        count_connections();
    });
    await ae('app', 'Capp', ['http://10.0.0.1:9000/in']);
    await ae('two', 'Ctwo', ['http://10.0.0.2/a', 'mqtt://10.0.0.2/b']);
    await ae('slash', 'Cslash', ['http://10.0.0.3/in/']);
});

test.after(async () => {
    try { db.release(conn); } catch (e) { /* */ }
    await new Promise((r) => require(M('db/sqlite.js')).end(r));
});

// nu 를 단 구독 하나를 만들고, 다른 구독을 만들어 알림을 일으킨다 — 어느 주소로 보냈는가
async function delivered(nu) {
    return quietly(async () => {
        const cnt = await make_cnt('nu' + (++seq));
        const code = await make_sub(cnt, 'watch', { nu: nu, enc: { net: [3] } });
        await notified();
        sent.length = 0;
        await make_sub(cnt, 'event', { nu: ['http://127.0.0.1:9/event'], enc: { net: [1] } });
        await notified();
        return { code: code, to: sent.map((s) => s.nu) };
    });
}

// 구독을 주소 하나로 만들어 두고 PUT 으로 nu 를 바꾼 뒤 같은 사건을 일으킨다
async function delivered_after_put(nu) {
    return quietly(async () => {
        const cnt = await make_cnt('nu' + (++seq));
        await make_sub(cnt, 'watch', { nu: ['http://127.0.0.1:9/old'], enc: { net: [3] } });
        const row = (await p((cb) => db.run(db.raw('select * from lookup l join sub s on s.ri = l.ri where l.ri = ?', [cnt.ri + '/watch']), conn, cb)))[0];
        global.makeObject(row);
        const request = { fr: 'Ctest', rqi: 'r2', to: row.ri, ty: '23', rootnm: 'sub', pc: { sub: { nu: nu } }, query: { rcn: 1 },
            db_connection: conn, targetObject: { sub: row } };
        let code = await new Promise((r) => resource._update_resource(request, r));
        if (code === '200') { code = await new Promise((r) => resource._update_action(request, r)); }
        await notified();
        sent.length = 0;
        await make_sub(cnt, 'event', { nu: ['http://127.0.0.1:9/event'], enc: { net: [1] } });
        await notified();
        return { code: code, to: sent.map((s) => s.nu) };
    });
}

const APP = ['http://10.0.0.1:9000/in'];
const FORMS = [
    ['http 주소', ['http://h:80/p'], ['http://h:80/p']],
    ['http 주소 — 경로 없음', ['http://h:80'], ['http://h:80']],
    ['http 주소 — ?ct=json', ['http://h/p?ct=json'], ['http://h/p?ct=json']],
    ['https 주소', ['https://h/p'], ['https://h/p']],
    ['coap 주소', ['coap://h:5683/p'], ['coap://h:5683/p']],
    ['mqtt 주소', ['mqtt://h/topic'], ['mqtt://h/topic']],
    ['mqtt 주소 — 포트와 ?ct=json', ['mqtt://h:1883/topic?ct=json'], ['mqtt://h:1883/topic?ct=json']],
    ['AE — CSE 상대 구조', ['Mobius/app'], APP],
    ['AE — CSE 상대 비구조(AE-ID)', ['Capp'], APP],
    ['AE — SP 상대 구조', ['/Mobius2/Mobius/app'], APP],
    ['AE — SP 상대 비구조', ['/Mobius2/Capp'], APP],
    ['AE — 절대 구조', ['//sp.test/Mobius2/Mobius/app'], APP],
    ['AE — 절대 비구조', ['//sp.test/Mobius2/Capp'], APP],
    ['AE — 이 CSE 안의 경로(/ 로 시작)', ['/Mobius/app'], APP],
    ['AE — /AE-ID', ['/Capp'], APP],
    ['AE — 구조 주소에 ?ct=json', ['Mobius/app?ct=json'], APP],
    ['AE — AE-ID 에 ?ct=json', ['Capp?ct=json'], APP],
    ['AE — poa 가 둘이면 둘 다', ['Mobius/two'], ['http://10.0.0.2/a', 'mqtt://10.0.0.2/b']],
    ['AE — poa 끝의 / 는 뗀다', ['Mobius/slash'], ['http://10.0.0.3/in']],
    ['여럿 — 적은 순서대로', ['http://h/1', 'Capp', 'mqtt://h/2'], ['http://h/1', APP[0], 'mqtt://h/2']]
];

for (const [name, nu, want] of FORMS) {
    test('nu ' + name, async () => {
        const r = await delivered(nu);
        assert.strictEqual(r.code, 'CREATED');
        assert.deepStrictEqual(r.to, want);
        const u = await delivered_after_put(nu);
        assert.strictEqual(u.code, '200', '갱신');
        assert.deepStrictEqual(u.to, want, '갱신');
    });
}

test('없는 리소스를 가리키는 nu 는 생성도 갱신도 5204 로 거절한다 — 여럿 중 하나여도. 갱신이면 앞의 nu 가 남는다', async () => {
    // /OtherCSE/Capp — 이 CSE 에 같은 AE-ID 가 있어도 남의 CSE 의 AE 다
    for (const nu of [['Mobius/none'], ['Capp/none'], ['/OtherCSE/app'], ['/OtherCSE/Capp'], ['//other.sp/cse/app'], [''], ['http://h/1', 'Mobius/none']]) {
        const r = await delivered(nu);
        assert.strictEqual(r.code, '500-2', JSON.stringify(nu));
        assert.deepStrictEqual(r.to, []);
        const u = await delivered_after_put(nu);
        assert.strictEqual(u.code, '500-2', '갱신 ' + JSON.stringify(nu));
        assert.deepStrictEqual(u.to, ['http://127.0.0.1:9/old']);
    }
});

test('구독 점검(관리 콘솔)은 저장된 nu 를 주소로 읽을 수 없어도 끝까지 돌고 그 구독을 알린다', async () => {
    await quietly(() => p((cb) => db_sql.insert_sub(conn, base('badnu', 23, {
        nu: ['http://[abc'], enc: { net: [3] }, exc: '', gpi: '', nfu: '', bn: '', rl: '', psn: '', pn: '', nsp: '', ln: '', nct: '1', nec: '', su: ''
    }), cb)));
    const r = await quietly(() => p((cb) => db_sql.audit_subscriptions(conn, {}, cb)));
    const hit = r.findings.filter((x) => x.ri === '/Mobius/badnu');
    assert.strictEqual(hit.length, 1);
    assert.strictEqual(hit[0].reason, db_sql.SUB_AUDIT_REASON.NU_EMPTY);
});
