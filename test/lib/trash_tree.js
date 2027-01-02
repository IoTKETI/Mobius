'use strict';
// 휴지통 시험의 공통 조각 — SQLite 를 새 파일로 띄우고(open_sqlite), 두 백엔드에서 같은 트리를 심는다(tree).
// SQLite 시험 파일은 DB 모듈을 읽기 전에 open_sqlite 를 부른다 — 파일 경로와 전역을 여기서 세운다.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
exports.p = p;
exports.M = M;

const sent = [];
exports.sent = sent;
// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다. 보낸 알림은 sent 에 쌓인다
exports.stub_sgn = function () {
    const sm = require.resolve(M('sgn_man.js'));
    require.cache[sm] = { id: sm, filename: sm, loaded: true, exports: {
        post: function () { sent.push(Array.prototype.slice.call(arguments)); },
        start_mqtt: function () {}
    } };
};

// 쓸 DB 파일을 정한다. 어댑터는 읽히는 순간의 환경 변수를 쓴다 — 이미 읽혔으면 개발 DB(mobius.db)에 쓰게 되므로 던진다
let db_file = null;
exports.use_file = function (name) {
    if (db_file) { return db_file; }
    if (require.cache[require.resolve(M('db/sqlite.js'))]) { throw new Error('SQLite 어댑터가 먼저 읽혔다 — 시험 파일이 개발 DB 에 쓰게 된다'); }
    db_file = path.join(os.tmpdir(), 'mobius-' + name + '-' + process.pid + '.db');
    process.env.MOBIUS_SQLITE_PATH = db_file;
    return db_file;
};

exports.open_sqlite = async function (name) {
    const file = exports.use_file(name);
    Object.assign(global, { NOPRINT: 'true', usecsebase: 'Mobius', usecseid: '/Mobius2', usespid: '//sp.test', uservi: '3',
        usecsebaseport: 7579, usedb: 'sqlite', usesuperuser: 'Sroot', trash_days: 7 });
    exports.stub_sgn();
    const db = require(M('db'));
    const sql = require(M('sql_action.js'));
    const quiet = console.log; console.log = () => {};
    let conn;
    try {
        conn = await new Promise((res, rej) => db.connect((r) => {
            if (r !== '1') { return rej(new Error('connect ' + r)); }
            db.getConnection((code, c) => (code === '200' ? res(c) : rej(new Error('getConnection ' + code))));
        }));
        await new Promise((res) => require(M('db_bootstrap.js')).readDataSwitches(res));   // 카운터 트리거 스위치 — 마스터 기동과 같다
    } finally { console.log = quiet; }
    const env = { db, conn, sql, file };
    env.close = async () => {
        try { db.release(conn); } catch (e) { /* 이미 반납 */ }
        await new Promise((r) => require(M('db/sqlite.js')).end(r));
        [file, file + '-wal', file + '-shm', file + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
    };
    return env;
};

const BIG = 3153600000;
let seq = 0;
exports.tree = function (env) {
    const { db, sql } = env;
    const raw = (s, a, conn) => p((cb) => db.run(db.raw(s, a || []), conn || env.conn, cb));
    const T = { raw, p };
    T.one = async (s, a) => { const r = await raw(s, a); return r[0] ? JSON.parse(JSON.stringify(r[0])) : undefined; };
    T.ris = async (where, a) => (await raw('select ri from lookup where ' + where, a)).map((r) => r.ri).sort();
    T.has = async (ri) => (await raw('select ri from lookup where ri = ?', [ri])).length === 1;
    // 같은 초에 여럿 만들어도 순서가 서게 ct 를 1초씩 올린다
    T.stamp = () => { seq++; return new Date(Date.UTC(2026, 11, 1) + seq * 1000).toISOString().replace(/[-:]/g, '').slice(0, 15); };
    function base(pi, rn, ty, extra) {
        const ct = (extra && extra.ct) || T.stamp();
        return Object.assign({ ri: pi + '/' + rn, pi: pi, ty: String(ty), rn: rn, ct: ct, lt: ct, et: '20991231T235959', st: 0, acpi: [], lbl: [],
            at: [], aa: [], sri: ty + '-' + String(++seq).padStart(8, '0'), spi: 'x', cr: 'Cowner', or: '' }, extra || {});
    }
    T.base = base;
    // 실제 생성처럼 spi 는 부모의 sri 다 — 응답의 pi 로 나간다
    async function child(pi, rn, ty, extra) {
        const up = await T.one('select sri from lookup where ri = ?', [pi]);
        return base(pi, rn, ty, Object.assign({ spi: up ? up.sri : 'x' }, extra));
    }
    T.cse = async () => {
        if (await T.has('/Mobius')) { return; }
        await p((cb) => sql.insert_lookup(env.conn, Object.assign(base('', 'Mobius', 5, { sri: 'Mobius' }), { pi: '' }), cb));
    };
    T.ae = async (pi, rn, aei, extra) => {
        const o = await child(pi, rn, 2, Object.assign({ aei: aei, sri: aei, api: 'N1', apn: '', csz: [], nl: '', poa: [], rr: 'true', srv: [] }, extra || {}));
        await p((cb) => sql.insert_ae(env.conn, o, cb));
        return pi + '/' + rn;
    };
    T.cnt = async (pi, rn, extra) => {
        const o = await child(pi, rn, 3, Object.assign({ cbs: 0, cni: 0, disr: 'false', li: '', mbs: BIG, mia: 0, mni: BIG }, extra || {}));
        await p((cb) => sql.insert_cnt(env.conn, o, cb));
        return pi + '/' + rn;
    };
    // 요청 경로와 같은 쓰기 — 부모 카운터까지 한 트랜잭션
    T.cin = async (pi, rn, con, extra) => {
        const text = con === undefined ? '0123456789' : con;
        const o = await child(pi, rn, 4, Object.assign({ cnf: '', cs: Buffer.byteLength(text), con: text }, extra || {}));
        await p((cb) => db.transaction(env.conn, (t, done) => sql.create_cin(t, o, pi, done), cb));
        return pi + '/' + rn;
    };
    T.sub = async (pi, rn, extra) => {
        const o = await child(pi, rn, 23, Object.assign({ enc: { net: [1, 2, 3, 4] }, exc: '', nu: ['http://127.0.0.1:1/n'], gpi: '', nfu: '', bn: {}, rl: '',
            psn: '', pn: '', nsp: '', ln: '', nct: '1', nec: '', su: '' }, extra || {}));
        await p((cb) => sql.insert_sub(env.conn, o, cb));
        return pi + '/' + rn;
    };
    T.smd = async (pi, rn, extra) => {
        const o = await child(pi, rn, 24, Object.assign({ dcrp: 'text/plain:0', soe: '', dsp: 'x' }, extra || {}));
        await p((cb) => sql.insert_smd(env.conn, o, cb));
        return pi + '/' + rn;
    };
    // AE CAE1(/Mobius/ae1) · c1 · c1/deep · c1/s1 · cin 3건(10바이트) · cinA 아래 semanticDescriptor 와 그 구독 · 이름에 빗금이 든 형제 AE
    T.seed = async () => {
        await T.cse();
        await T.ae('/Mobius', 'ae1', 'CAE1');
        await T.cnt('/Mobius/ae1', 'c1');
        await T.cnt('/Mobius/ae1/c1', 'deep');
        await T.sub('/Mobius/ae1/c1', 's1');
        for (const n of ['cinA', 'cinB', 'cinC']) { await T.cin('/Mobius/ae1/c1', n); }
        await T.smd('/Mobius/ae1/c1/cinA', 'd');
        await T.sub('/Mobius/ae1/c1/cinA/d', 's');
        await T.ae('/Mobius', 'ae1/x', 'CAEX');
    };
    return T;
};
