'use strict';
// 생성·갱신의 타입별 쓰기 — 어느 타입(과 mgd · moduleclass)이 어느 sql_action 함수로 가고, 아니면 어느 코드를 내는가.
//
// create_action · update_action 은 ty 로 쓰기 함수를 고른다. 2026-12-24 에 if-else 사슬을 표(mobius/type_writers.js)로
// 옮겼다 — 이 시험은 옮기기 전의 사슬에서 그대로 통과하게 적었고, 옮긴 뒤에도 같아야 한다(3단계 구조 개편 1번).
// ty 0~100 전부와 mgd · moduleclass 갈래를 돈다. DB 는 쓰지 않는다 — sql_action 의 쓰기 함수를 기록하는 대역으로 바꾼다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '3';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));
const db_sql = require(M('sql_action.js'));
const db = require(M('db'));
const cin_window = require(M('cin_window.js'));
const shape = require(M('shape.js'));

let calls = [];
let fail = null;      // 이 이름의 쓰기는 실패로 답한다
let gone = false;     // 부모 행이 없다고 답한다
const CONN = { conn: 'request' };
const FREEZE = { conn: 'freeze' };   // cin_window.freeze 가 연 트랜잭션의 커넥션

function recorder(name) {
    return function () {
        const args = Array.prototype.slice.call(arguments);
        const cb = args[args.length - 1];
        calls.push({ name: name, args: args.slice(0, -1) });
        if (name === 'get_cni_count') { return cb(5, 100, 7); }
        if (fail === name) { return cb(true, { code: 'ER_X', message: 'm' }); }
        cb(null, {});
    };
}

const WRITES = Object.keys(db_sql).filter((n) => /^(insert_|update_)/.test(n) && typeof db_sql[n] === 'function')
    .concat(['create_cin', 'get_cni_count']);
const saved = {};

test.before(() => {
    WRITES.forEach((n) => { saved[n] = db_sql[n]; db_sql[n] = recorder(n); });
    ['select_cin_side', 'select_trash_cnt'].forEach((n) => {      // 새 컨테이너의 경로에 옛 cin 도 그 기록도 없다(mobius/trash.js 의 hide_old_cins)
        saved[n] = db_sql[n];
        db_sql[n] = function () { calls.push({ name: n, args: [arguments[0], arguments[1]] }); arguments[arguments.length - 1](null, []); };
    });
    // 생성은 부모 행을 먼저 잠근다(cin 은 빼고 — cin 삽입이 부모 st 를 올리며 잠근다)
    saved.lock_lookup_row = db_sql.lock_lookup_row;
    db_sql.lock_lookup_row = function (conn, ri, cb) { calls.push({ name: 'lock', args: [conn, ri] }); cb(null, gone ? [] : [{ ri: ri }]); };
    saved.transaction = db.transaction;
    saved.supported = db.supportedResourceTypes;
    db.transaction = function (conn, write, cb) { calls.push({ name: 'transaction', args: [conn] }); write('TX', cb); };
    db.supportedResourceTypes = function () { return null; };
    saved.freeze = cin_window.freeze; saved.present = cin_window.present;
    // 경계를 세우는 트랜잭션 — 잠금 · 경계는 test/cin-hide 가 실제 DB 로 본다. 여기서는 쓰기를 그 안에서 돌리는지만
    cin_window.freeze = function (conn, pi, target, act, cb) {
        calls.push({ name: 'cin_window.freeze', args: [conn, pi, target] });
        if (fail === 'cin_window.freeze') { return cb(true, { code: 'ER_LOCK', message: 'm' }); }
        act(FREEZE, function (err, res) { return err ? cb(err, res) : cb(null, { hidden: false, res: res }); });
    };
    cin_window.present = function (conn, obj, cb) { calls.push({ name: 'cin_window.present', args: [conn] }); cb(null); };
});

test.after(() => {
    WRITES.concat(['select_cin_side', 'select_trash_cnt', 'lock_lookup_row']).forEach((n) => { db_sql[n] = saved[n]; });
    db.transaction = saved.transaction;
    db.supportedResourceTypes = saved.supported;
    cin_window.freeze = saved.freeze; cin_window.present = saved.present;
});

const quietly = (fn) => { const q = console.log; console.log = () => {}; try { return fn(); } finally { console.log = q; } };

function run(action, ty, rootnm, obj, extra) {
    calls = [];
    const request = Object.assign({
        ty: ty, rootnm: rootnm, resourceObj: {}, db_connection: CONN,
        targetObject: { cnt: { ri: '/Mobius/ae/cnt', st: '3', mni: '10', mbs: '100' } }
    }, extra || {});
    request.resourceObj[rootnm] = Object.assign({ cr: 'Ctest', pi: '/Mobius/ae', ri: '/Mobius/ae/x' }, obj || {});
    let code;
    quietly(() => action(request, function (c) { code = c; }));
    return { code: code, names: calls.map((c) => c.name), calls: calls, request: request };
}

const create = (ty, rootnm, obj, extra) => run(resource._create_action, ty, rootnm, obj, extra);
const update = (ty, rootnm, obj, extra) => run(resource._update_action, ty, rootnm, obj, extra);

const HD = Object.keys(shape.MODULE_CLASS).map((cnd) => ({ cnd: cnd, short: shape.MODULE_CLASS[cnd] }));
const FCNT_TY = ['28', '91', '92', '93', '94', '95', '96', '97', '98'];
const DEVICE_CND = 'org.onem2m.home.device.deviceLight';

// ── 생성 ────────────────────────────────────────────────────────────────────────────

const CREATE_SIMPLE = {
    '1': ['acp', 'insert_acp'], '2': ['ae', 'insert_ae'], '9': ['grp', 'insert_grp'], '10': ['lcp', 'insert_lcp'],
    '14': ['nod', 'insert_nod'], '16': ['csr', 'insert_csr'], '23': ['sub', 'insert_sub'], '24': ['smd', 'insert_smd'],
    '46': ['mms', 'insert_mms']
};

test('생성 — 한 문장 타입은 그 insert 하나를 트랜잭션의 커넥션으로 부르고 200', () => {
    for (const ty of Object.keys(CREATE_SIMPLE)) {
        const [rootnm, fn] = CREATE_SIMPLE[ty];
        const r = create(ty, rootnm);
        assert.strictEqual(r.code, '200', 'ty ' + ty);
        assert.deepStrictEqual(r.names, ['transaction', 'lock', fn], 'ty ' + ty);
        assert.deepStrictEqual(r.calls[1].args, ['TX', '/Mobius/ae'], 'ty ' + ty + ' 가 부모를 잠그지 않는다');
        assert.strictEqual(r.calls[2].args[0], 'TX', 'ty ' + ty + ' 의 쓰기가 트랜잭션 밖이다');
        assert.strictEqual(r.calls[2].args[1], r.request.resourceObj[rootnm], 'ty ' + ty);
        // 숫자 ty 도 같은 갈래다
        assert.deepStrictEqual(create(Number(ty), rootnm).names, ['transaction', 'lock', fn], 'ty ' + ty + ' (숫자)');
    }
});

test('생성 — cnt 는 insert_cnt 뒤 부모 st 를 같은 트랜잭션에서 올린다', () => {
    const r = create('3', 'cnt');
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.names, ['transaction', 'lock', 'insert_cnt', 'select_cin_side', 'select_trash_cnt', 'update_parent_st']);
    assert.deepStrictEqual(r.calls[3].args, ['TX', '/Mobius/ae/x']);
    assert.deepStrictEqual(r.calls[4].args, ['TX', '/Mobius/ae/x']);
    assert.strictEqual(r.calls[5].args[0], 'TX');
    assert.strictEqual(r.calls[5].args[1], r.request.targetObject.cnt);
});

test('생성 — 잠그고 보니 부모가 없으면(그 사이 지워졌다) 쓰지 않고 404-1', () => {
    gone = true;
    try {
        for (const ty of Object.keys(CREATE_SIMPLE)) {
            const r = create(ty, CREATE_SIMPLE[ty][0]);
            assert.deepStrictEqual([r.code, r.names], ['404-1', ['transaction', 'lock']], 'ty ' + ty);
        }
    } finally { gone = false; }
});

test('생성 — cnt 의 insert 가 실패하면 부모 st 를 올리지 않고 500-4', () => {
    fail = 'insert_cnt';
    try {
        const r = create('3', 'cnt');
        assert.strictEqual(r.code, '500-4');
        assert.deepStrictEqual(r.names, ['transaction', 'lock', 'insert_cnt']);
    } finally { fail = null; }
});

test('생성 — cin 은 부모 st + 1 을 자기 st 로 두고 create_cin 에 부모 ri 를 넘긴다', () => {
    const r = create('4', 'cin');
    assert.strictEqual(r.code, '200');
    assert.deepStrictEqual(r.names, ['transaction', 'create_cin']);
    assert.strictEqual(r.calls[1].args[0], 'TX');
    assert.strictEqual(r.calls[1].args[2], '/Mobius/ae/cnt');
    assert.strictEqual(r.request.resourceObj.cin.st, 4);
    assert.strictEqual(r.request.targetObject.cnt.st, 4);
});

test('생성 — mgmtObj 는 mgd 로 고르고, 모르는 mgd 는 쓰지 않고 400-53', () => {
    const MGD = { 1001: 'insert_fwr', 1006: 'insert_bat', 1007: 'insert_dvi', 1008: 'insert_dvc', 1009: 'insert_rbo' };
    for (const mgd of Object.keys(MGD)) {
        const r = create('13', shape.mgoType[mgd], { mgd: Number(mgd) });
        assert.strictEqual(r.code, '200', 'mgd ' + mgd);
        assert.deepStrictEqual(r.names, ['transaction', 'lock', MGD[mgd]], 'mgd ' + mgd);
        // 문자열 mgd 도 같다(== 비교)
        assert.deepStrictEqual(create('13', 'mgo', { mgd: mgd }).names, ['transaction', 'lock', MGD[mgd]], 'mgd "' + mgd + '"');
    }
    // 느슨한 비교(obj.mgd == 1001) — 앞뒤 공백 · 소수점 표기도 숫자로 맞는다
    assert.deepStrictEqual(create('13', 'mgo', { mgd: ' 1001' }).names, ['transaction', 'lock', 'insert_fwr']);
    assert.deepStrictEqual(create('13', 'mgo', { mgd: '1006.0' }).names, ['transaction', 'lock', 'insert_bat']);
    for (const mgd of [1002, 1005, undefined, 'x', '', null]) {
        const r = create('13', 'mgo', { mgd: mgd });
        assert.strictEqual(r.code, '400-53', 'mgd ' + mgd);
        assert.deepStrictEqual(r.names, [], 'mgd ' + mgd);
    }
});

test('생성 — flexContainer 갈래: fcnt + 기기 cnd 는 insert_fcnt, 짝이 맞는 hd 는 insert_hd_*, 그 밖은 쓰지 않고 405-15', () => {
    for (const ty of FCNT_TY) {
        let r = create(ty, 'fcnt', { cnd: DEVICE_CND });
        assert.deepStrictEqual([r.code, r.names], ['200', ['transaction', 'lock', 'insert_fcnt']], 'ty ' + ty + ' fcnt');
        for (const h of HD) {
            r = create(ty, 'hd_' + h.short, { cnd: h.cnd });
            assert.deepStrictEqual([r.code, r.names], ['200', ['transaction', 'lock', 'insert_hd_' + h.short]], 'ty ' + ty + ' ' + h.short);
        }
        // 짝이 어긋난 hd, 기기 cnd 가 아닌 fcnt, 모르는 cnd
        r = create(ty, 'hd_bat', { cnd: HD.find((h) => h.short === 'tempe').cnd });
        assert.deepStrictEqual([r.code, r.names], ['405-15', []], 'ty ' + ty + ' 어긋난 짝');
        r = create(ty, 'fcnt', { cnd: HD[0].cnd });
        assert.deepStrictEqual([r.code, r.names], ['405-15', []], 'ty ' + ty + ' fcnt + moduleclass');
        r = create(ty, 'hd_bat', { cnd: 'org.example.x' });
        assert.deepStrictEqual([r.code, r.names], ['405-15', []], 'ty ' + ty + ' 모르는 cnd');
    }
});

test('생성 — 표에 없는 타입은 쓰지 않고 400-36 (ty 0~100 전수)', () => {
    const known = Object.keys(CREATE_SIMPLE).concat(['3', '4', '13']).concat(FCNT_TY);
    for (let i = 0; i <= 100; i++) {
        if (known.indexOf(String(i)) >= 0) { continue; }
        const r = create(String(i), 'x');
        assert.deepStrictEqual([r.code, r.names], ['400-36', []], 'ty ' + i);
    }
    for (const ty of ['01', ' 1', '3.0', '', undefined]) {
        const r = create(ty, 'x');
        assert.deepStrictEqual([r.code, r.names], ['400-36', []], 'ty ' + JSON.stringify(ty));
    }
});

test('생성 — 쓰기가 실패하면 500-4 (같은 키 충돌 409-5 · AE 중복은 test/release3-codes)', () => {
    fail = 'insert_acp';
    try {
        assert.strictEqual(create('1', 'acp').code, '500-4');
    } finally { fail = null; }
});

// ── 갱신 ────────────────────────────────────────────────────────────────────────────

const UPDATE_SIMPLE = {
    '1': ['acp', 'update_acp'], '2': ['ae', 'update_ae'], '9': ['grp', 'update_grp'], '10': ['lcp', 'update_lcp'],
    '14': ['nod', 'update_nod'], '16': ['csr', 'update_csr'], '23': ['sub', 'update_sub'], '24': ['smd', 'update_smd'],
    '46': ['mms', 'update_mms']
};

test('갱신 — 한 문장 타입은 그 update 하나를 요청의 커넥션으로 부르고 200, 실패하면 500-1', () => {
    for (const ty of Object.keys(UPDATE_SIMPLE)) {
        const [rootnm, fn] = UPDATE_SIMPLE[ty];
        let r = update(ty, rootnm);
        assert.deepStrictEqual([r.code, r.names], ['200', [fn]], 'ty ' + ty);
        assert.strictEqual(r.calls[0].args[0], CONN);
        assert.strictEqual(r.calls[0].args[1], r.request.resourceObj[rootnm]);
        assert.deepStrictEqual(update(Number(ty), rootnm).names, [fn], 'ty ' + ty + ' (숫자)');
        fail = fn;
        try {
            r = update(ty, rootnm);
            assert.deepStrictEqual([r.code, r.names], ['500-1', [fn]], 'ty ' + ty + ' 실패');
        } finally { fail = null; }
    }
});

test('갱신 — cnt 는 카운터를 읽어 st + 1 로 쓰고, 보이는 cin 으로 응답을 고친다. 본문에 mni · mbs 가 있으면 경계를 세우는 트랜잭션 안에서 쓴다', () => {
    const tgt = { targetObject: { cnt: { mni: '10', mbs: '100' } } };
    const body = (b) => Object.assign({ pc: { cnt: b } }, tgt);

    // 본문에 한도가 없으면 요청의 커넥션으로 바로 쓴다
    let r = update('3', 'cnt', { mni: '10', mbs: '100' }, body({ lbl: ['k'] }));
    assert.deepStrictEqual([r.code, r.names], ['200', ['get_cni_count', 'update_cnt', 'cin_window.present']]);
    assert.deepStrictEqual([r.request.resourceObj.cnt.cni, r.request.resourceObj.cnt.cbs, r.request.resourceObj.cnt.st], [5, 100, 8]);
    assert.deepStrictEqual(r.calls.map((c) => c.args[0]), [CONN, CONN, CONN]);

    // 본문이 없어도(해석 전 대역) 같다
    assert.deepStrictEqual(update('3', 'cnt', { mni: '11' }, tgt).names, ['get_cni_count', 'update_cnt', 'cin_window.present']);

    // 올리든 낮추든, mni 든 mbs 든, null 이든 본문에 있으면 — 컨테이너 ri 로 경계를 세우고 그 트랜잭션에서 쓴다
    for (const b of [{ mni: '11' }, { mni: '9' }, { mbs: '101' }, { mni: null }, { mni: '10', mbs: '100' }]) {
        r = update('3', 'cnt', { mni: '10', mbs: '100' }, body(b));
        assert.deepStrictEqual([r.code, r.names], ['200', ['cin_window.freeze', 'get_cni_count', 'update_cnt', 'cin_window.present']],
            JSON.stringify(b));
        assert.deepStrictEqual(r.calls[0].args, [CONN, '/Mobius/ae/x', null], JSON.stringify(b));
        assert.deepStrictEqual(r.calls.slice(1).map((c) => c.args[0]), [FREEZE, FREEZE, CONN],
            '쓰기는 경계의 트랜잭션 안, 응답의 present 는 커밋 뒤 요청 커넥션: ' + JSON.stringify(b));
        assert.strictEqual(r.request.resourceObj.cnt.st, 8);
    }

    // 상속된 속성은 본문의 속성이 아니다
    r = update('3', 'cnt', { mni: '10', mbs: '100' }, body(Object.create({ mni: '11' })));
    assert.strictEqual(r.names[0], 'get_cni_count');

    fail = 'update_cnt';
    try {
        r = update('3', 'cnt', { mni: '10', mbs: '100' }, body({ lbl: ['k'] }));
        assert.deepStrictEqual([r.code, r.names], ['500-1', ['get_cni_count', 'update_cnt']]);
        r = update('3', 'cnt', { mni: '11', mbs: '100' }, body({ mni: '11' }));
        assert.deepStrictEqual([r.code, r.names], ['500-1', ['cin_window.freeze', 'get_cni_count', 'update_cnt']]);
    } finally { fail = null; }

    // 경계를 세우지 못하면(잠금 · 경계 읽기 실패) 쓰지 않고 500-1
    fail = 'cin_window.freeze';
    try {
        r = update('3', 'cnt', { mni: '11', mbs: '100' }, body({ mni: '11' }));
        assert.deepStrictEqual([r.code, r.names], ['500-1', ['cin_window.freeze']]);
    } finally { fail = null; }
});

test('갱신 — mgmtObj 는 rootnm 이 mgd 의 이름일 때만 고르고(아니면 400-51), 모르는 mgd 는 400-53', () => {
    const MGD = { 1001: 'update_fwr', 1006: 'update_bat', 1007: 'update_dvi', 1008: 'update_dvc', 1009: 'update_rbo' };
    for (const mgd of Object.keys(MGD)) {
        let r = update('13', shape.mgoType[mgd], { mgd: mgd });
        assert.deepStrictEqual([r.code, r.names], ['200', [MGD[mgd]]], 'mgd ' + mgd);
        r = update('13', 'mgo', { mgd: mgd });
        assert.deepStrictEqual([r.code, r.names], ['400-51', []], 'mgd ' + mgd + ' + 다른 이름');
    }
    assert.deepStrictEqual((({ code, names }) => [code, names])(update('13', 'fwr', { mgd: 1002 })), ['400-51', []]);
});

test('갱신 — flexContainer 갈래는 cnd 만 본다: 기기 cnd 는 update_fcnt, 아는 moduleclass 는 update_hd_*, 그 밖은 400-53', () => {
    for (const ty of FCNT_TY) {
        let r = update(ty, 'fcnt', { cnd: DEVICE_CND });
        assert.deepStrictEqual([r.code, r.names], ['200', ['update_fcnt']], 'ty ' + ty);
        for (const h of HD) {
            // rootnm 이 어긋나도 cnd 로 고른다 — 생성과 다른 옛 비대칭을 그대로 둔다
            r = update(ty, 'hd_bat', { cnd: h.cnd });
            assert.deepStrictEqual([r.code, r.names], ['200', ['update_hd_' + h.short]], 'ty ' + ty + ' ' + h.short);
        }
        r = update(ty, 'fcnt', { cnd: 'org.example.x' });
        assert.deepStrictEqual([r.code, r.names], ['400-53', []], 'ty ' + ty + ' 모르는 cnd');
    }
});

test('갱신 — 표에 없는 타입은 쓰지 않고 400-52 (ty 0~100 전수)', () => {
    const known = Object.keys(UPDATE_SIMPLE).concat(['3', '13']).concat(FCNT_TY);
    for (let i = 0; i <= 100; i++) {
        if (known.indexOf(String(i)) >= 0) { continue; }
        const r = update(String(i), 'x');
        assert.deepStrictEqual([r.code, r.names], ['400-52', []], 'ty ' + i);
    }
});
