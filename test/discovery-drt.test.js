'use strict';
// discovery(fu=1)의 drt(Desired Identifier Result Type) — 1 은 구조 주소, 2 는 비구조 주소(ri).
// 주지 않으면 1 이다(TS-0004 표 7.3.3.12.1-1 의 desIdResType, 7.3.3.17.11 NOTE 2 "For discovery,
// the format of the address (structured, unstructured) depends on the Desired Identifier Result Type").
// 둘 다 CSE 상대 형식이다 — 구조는 `Mobius/ae/c`, 비구조는 sri 그대로(빗금이 없다).
//
// ATS(IN 프로파일) DIS_004 가 drt=2 로 uril[0] 에 빗금이 없는지, DIS_010 · DIS_011 이 drt=1 · drt 없음으로
// 구조 주소인지 본다. 셋 다 자식 컨테이너가 하나인 컨테이너를 찾아 결과가 **정확히 하나**여야 한다
// (mw_responseDiscovery({?})) — 대상 자신은 결과에 없다.
//
// 1·2 가 아닌 값은 주지 않은 것과 같다(1). 다른 discovery 인자(la · lvl · ofst …)도 잘못된 값을
// 거절하지 않고 버린다(sql_action.sanitize_discovery_query) — ATS 는 잘못된 drt 를 시험하지 않는다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-drt-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite'; global.usesuperuser = 'Sponde';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

function wipe() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

function open_sqlite() {
    const db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { console.log = quiet; return reject(new Error('connect ' + r)); }
            db.getConnection((code, conn) => {
                console.log = quiet;
                if (code !== '200') { return reject(new Error('getConnection ' + code)); }
                resolve({ db, conn });
            });
        });
    });
}

function cnt_row(pi, rn, sri, spi) {
    return {
        pi: pi, ri: pi + '/' + rn, ty: 3, ct: '20261217T000000', st: 0, rn: rn,
        lt: '20261217T000000', et: '20991231T235959', acpi: [], lbl: [], at: [], aa: [],
        sri: sri, spi: spi, cr: 'Ctest', mni: '3153600000', mbs: '3153600000', mia: '0',
        cni: 0, cbs: 0, li: '', or: '', disr: 'false'
    };
}

function insert_cnt(db_sql, conn, row) {
    return new Promise((resolve, reject) => {
        db_sql.insert_cnt(conn, row, (err, res) => (err ? reject(new Error(JSON.stringify(res))) : resolve()));
    });
}

// app.js 의 lookup_retrieve 가 discovery 에 넘기는 것과 같은 모양 — 대상은 컨테이너 c1
function discover(resource, conn, query) {
    return new Promise((resolve) => {
        const request = {
            url: '/Mobius/ae1/c1',
            headers: { 'x-m2m-origin': 'Sponde' },
            query: Object.assign({ fu: '1' }, query),
            db_connection: conn,
            targetObject: { cnt: { ty: 3, ri: '/Mobius/ae1/c1', pi: '/Mobius/ae1', cni: 0, sri: 'cnt-c1' } }
        };
        const response = { header: function () {} };
        let calls = 0;
        resource.retrieve(request, response, function (code, out) {
            calls++;
            resolve({ code, out, calls });
        });
    });
}

test('discovery 의 drt — 없음·1 은 구조 주소, 2 는 비구조 주소(sri), 대상 자신은 없다 — SQLite 실물', async () => {
    wipe();
    const resource = require(M('resource.js'));
    const db_sql = require(M('sql_action.js'));
    const { db, conn } = await open_sqlite();
    try {
        await insert_cnt(db_sql, conn, cnt_row('/Mobius/ae1', 'c1', 'cnt-c1', 'ae-1'));
        await insert_cnt(db_sql, conn, cnt_row('/Mobius/ae1/c1', 'c2', 'cnt-c2', 'cnt-c1'));

        const cases = [
            [{},              ['Mobius/ae1/c1/c2'], 'drt 없음'],
            [{ drt: '1' },    ['Mobius/ae1/c1/c2'], 'drt=1'],
            [{ drt: '2' },    ['cnt-c2'],           'drt=2'],
            [{ drt: '3' },    ['Mobius/ae1/c1/c2'], 'drt=3 은 없는 값 — 주지 않은 것과 같다'],
            [{ drt: 'abc' },  ['Mobius/ae1/c1/c2'], 'drt=abc 도 같다']
        ];
        for (const [query, want, label] of cases) {
            const got = await discover(resource, conn, query);
            assert.strictEqual(got.calls, 1, label + ' — 콜백이 ' + got.calls + '번');
            assert.strictEqual(got.code, null, label + ' — 코드 ' + got.code);
            assert.strictEqual(got.out.shape, 'uril', label);
            assert.deepStrictEqual(got.out.body.uril, want, label);
        }
    }
    finally {
        try { db.release(conn); } catch (e) { /* */ }
        await new Promise((r) => require(M('db/sqlite.js')).end(r));
        wipe();
    }
});
