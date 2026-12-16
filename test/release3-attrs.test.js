'use strict';
// Release 3 맞추기 2단계 — 속성 맞추기 (2026-12-15, 사용자 결정 E6 (가)).
//
// TS-0004 V3.11.2 의 리소스별 속성 표(생성/갱신 O·M·NP)와 ATS 의 OneM2M_Types.ttcn 형을 기준으로 한다.
//
//   가. 표준 선택 속성을 되살린다 — 컬럼을 만들고 저장·반환만 한다(평가하지 않는다).
//       daci(acpi 를 가진 타입) · esi(ae·csr) · conr(cin) · trn(csr)
//   나. 생성·갱신 허용을 규격대로 — sub nfu · nod hcl · fcnt aa·at · cnt disr 갱신,
//       fcnt or(생성·갱신) · grp cr(생성), cnt li 는 생성·갱신 모두 불가(NP NP)
//   다. 새 속성(저장·반환만) — 표 NEW 참고. cb 의 csz 는 CSE 가 ["application/json"] 으로 채운다
//   라. mms 생성 — 부모 AE 에 sessionCapabilities(scp)가 없으면 5214(TS-0004 7.4.56.2.1)
//
// 새 컬럼은 마이그레이션 024 가 만든다(autoApply, ALGORITHM=INSTANT). 그 이력이 있을 때만 새 속성을
// 받는다 — 데이터 스위치 global.r3_attr_columns(020 의 cin_has_con_type 과 같은 방식). 컬럼이 없는
// DB 에서 그 컬럼에 쓰면 생성이 전부 실패한다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-r3-attrs-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'sqlite';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const attr_lists = require(M('attr_lists.js'));
const resource = require(M('resource.js'));
const responder = require(M('responder.js'));
const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));
const numeric_attrs = require(M('numeric_attrs.js'));

const code = (f) => fs.readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ').split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');

const HD = ['hd_dooLk', 'hd_bat', 'hd_tempe', 'hd_binSh', 'hd_fauDn', 'hd_colSn', 'hd_color', 'hd_brigs'];

// 새 컬럼에 저장하는 속성 — 024 가 만든다
const NEW = {
    acp: ['adri', 'apri', 'airi'],
    ae: ['daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'],
    csr: ['daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'],
    cnt: ['daci'],
    cin: ['conr'],
    sub: ['daci'],
    lcp: ['daci', 'lit', 'gta', 'gec', 'aid', 'rlkl', 'luec'],
    grp: ['daci', 'spty', 'nar'],
    nod: ['daci', 'hael', 'hsl'],
    smd: ['daci', 'vlde'],
    mms: ['daci'],
    fcnt: ['daci', 'or', 'nl']
};
HD.forEach((t) => { NEW[t] = NEW.fcnt; });

// 생성은 되고 갱신은 안 되는 것(O NP)
const CREATE_ONLY = { lcp: ['aid'], grp: ['spty'], nod: ['hsl'], cin: ['conr'] };
const create_only = (t, a) => (CREATE_ONLY[t] || []).indexOf(a) >= 0;

// ── 가·다. 속성 표 ───────────────────────────────────────────────────────

test('새 속성은 생성 선택 목록에 있고, 갱신 불가가 아니면 갱신 선택 목록에도 있다', function () {
    const miss = [];
    Object.keys(NEW).forEach(function (t) {
        NEW[t].forEach(function (a) {
            if (global.create_opt_attr_list[t].indexOf(a) < 0) { miss.push('create_opt ' + t + '.' + a); }
            if (t === 'cin') { return; }   // cin 은 갱신이 없다
            if (create_only(t, a)) {
                if (global.update_np_attr_list[t].indexOf(a) < 0) { miss.push('update_np ' + t + '.' + a); }
                if (global.update_opt_attr_list[t].indexOf(a) >= 0) { miss.push('update_opt 에 있으면 안 된다 ' + t + '.' + a); }
            }
            else if (global.update_opt_attr_list[t].indexOf(a) < 0) { miss.push('update_opt ' + t + '.' + a); }
        });
    });
    assert.deepStrictEqual(miss, []);
});

test('attr_lists.R3_COLUMNS 는 024 가 만든 컬럼에 저장하는 속성이다', function () {
    assert.deepStrictEqual(attr_lists.R3_COLUMNS, NEW);
});

test('나. 갱신 허용 — sub nfu · nod hcl · fcnt(와 hd_*) aa·at · cnt disr', function () {
    const opt = global.update_opt_attr_list, np = global.update_np_attr_list;
    assert.ok(opt.sub.indexOf('nfu') >= 0, 'sub nfu');
    assert.ok(opt.nod.indexOf('hcl') >= 0 && np.nod.indexOf('hcl') < 0, 'nod hcl');
    assert.ok(opt.cnt.indexOf('disr') >= 0 && np.cnt.indexOf('disr') < 0, 'cnt disr');
    ['fcnt'].concat(HD).forEach(function (t) {
        ['aa', 'at'].forEach((a) => assert.ok(opt[t].indexOf(a) >= 0, t + ' ' + a));
    });
});

test('나. 생성 허용 — grp cr', function () {
    assert.ok(global.create_opt_attr_list.grp.indexOf('cr') >= 0);
});

test('나. cnt li 는 생성·갱신 모두 불가(NP NP)', function () {
    assert.strictEqual(global.create_opt_attr_list.cnt.indexOf('li'), -1);
    assert.strictEqual(global.update_opt_attr_list.cnt.indexOf('li'), -1);
    assert.ok(global.update_np_attr_list.cnt.indexOf('li') >= 0);
    const np = /create_np_attr_list\.cnt\s*=\s*\[([^\]]*)\]/.exec(code(M('resource.js')));
    assert.ok(np && /'li'/.test(np[1]), 'create_np_attr_list.cnt 에 li 가 없다');
});

// ── 스위치와 생성·갱신 검사 ──────────────────────────────────────────────

function build(ty, rootnm, body, parent) {
    return new Promise(function (resolve) {
        const request = { ty: ty, url: '/Mobius/a', method: 'POST', bodyObj: {},
            headers: { rootnm: rootnm, 'x-m2m-origin': 'Ca' },
            targetObject: parent || { 'm2m:ae': { ty: 2, sri: 'x', ri: '/Mobius/a' } } };
        request.bodyObj[rootnm] = body;
        const timer = setTimeout(() => resolve({ code: '콜백 없음' }), 2000);
        try {
            resource._build_resource(request, {}, (c) => {
                clearTimeout(timer);
                resolve({ code: c, obj: request.resourceObj && request.resourceObj[rootnm] });
            });
        }
        catch (e) { clearTimeout(timer); resolve({ code: '던짐: ' + e.message }); }
    });
}

function update(rootnm, ty, stored, body) {
    const request = { ty: ty, method: 'PUT', url: stored.ri, headers: { rootnm: rootnm, 'x-m2m-origin': 'Ca' },
        bodyObj: {}, targetObject: {} };
    request.bodyObj[rootnm] = body;
    request.targetObject['m2m:' + rootnm] = Object.assign({ ri: '/Mobius/a/x', pi: '/Mobius/a', rn: 'x', ct: '20261215T000000',
        lt: '20261215T000000', et: '20291215T000000', st: '0', acpi: [], lbl: [], at: [], aa: [], sri: 'x', cr: 'Ca' }, stored);
    let got = '콜백 없음';
    resource._update_resource(request, {}, (c) => { got = c; });
    return got;
}

const AE = { api: 'Nr3', rr: 'true' };

test('스위치가 꺼져 있으면(024 전) 새 속성은 400-25 — 생성·갱신', async function () {
    global.r3_attr_columns = false;
    try {
        assert.strictEqual((await build('2', 'ae', Object.assign({ scp: ['audio'] }, AE))).code, '400-25');
        assert.strictEqual(update('ae', 2, { ty: 2, api: 'N', aei: 'Ca', rr: 'true' }, { tren: 'true' }), '400-25');
        assert.strictEqual(update('cnt', 3, { ty: 3 }, { daci: ['/Mobius/d'] }), '400-25');
    }
    finally { delete global.r3_attr_columns; }
});

test('스위치가 켜져 있으면 새 속성을 받아 그대로 옮긴다 — ae', async function () {
    global.r3_attr_columns = true;
    try {
        const body = Object.assign({ daci: ['/Mobius/dac'], esi: { sef: ['1'] }, mei: 'ext-1', regs: '1', trps: 'true',
            scp: ['audio/AVP'], tren: 'false', ape: { actp: [] } }, AE);
        const r = await build('2', 'ae', body);
        assert.strictEqual(r.code, '200');
        NEW.ae.forEach((a) => assert.deepStrictEqual(r.obj[a], body[a], a));
        assert.strictEqual(update('ae', 2, { ty: 2, api: 'N', aei: 'Ca', rr: 'true' }, { tren: 'true', scp: ['video/RTP'] }), '200');
    }
    finally { delete global.r3_attr_columns; }
});

test('스위치가 켜져 있어도 보내지 않은 새 속성은 채우지 않는다 — 컬럼은 NULL 로 남는다', async function () {
    global.r3_attr_columns = true;
    try {
        const r = await build('2', 'ae', Object.assign({}, AE));
        assert.strictEqual(r.code, '200');
        NEW.ae.forEach((a) => assert.ok(!(a in r.obj), a + ' 를 채웠다: ' + JSON.stringify(r.obj[a])));
    }
    finally { delete global.r3_attr_columns; }
});

test('나. 갱신 — cnt disr · sub nfu · nod hcl · fcnt aa 는 200, cnt li 는 400-22', function () {
    assert.strictEqual(update('cnt', 3, { ty: 3, disr: 'false' }, { disr: 'true' }), '200');
    assert.strictEqual(update('sub', 23, { ty: 23, nu: ['http://x'] }, { nfu: ['http://y'] }), '200');
    assert.strictEqual(update('nod', 14, { ty: 14, ni: 'n1' }, { hcl: '/Mobius/csr' }), '200');
    assert.strictEqual(update('fcnt', 28, { ty: 28, cnd: 'x' }, { aa: ['lbl'] }), '200');
    assert.strictEqual(update('cnt', 3, { ty: 3 }, { li: '/Mobius/lcp' }), '400-22');
});

test('나. 생성 — cnt li 는 400-22', async function () {
    assert.strictEqual((await build('3', 'cnt', { li: '/Mobius/lcp' })).code, '400-22');
});

test('갱신 불가인 새 속성(lcp aid · grp spty · nod hsl)은 갱신에서 400-22', function () {
    global.r3_attr_columns = true;
    try {
        assert.strictEqual(update('lcp', 10, { ty: 10, los: '1' }, { aid: 'x' }), '400-22');
        assert.strictEqual(update('grp', 9, { ty: 9, mnm: '3', mid: [] }, { spty: { cnd: 'x' } }), '400-22');
        assert.strictEqual(update('nod', 14, { ty: 14, ni: 'n1' }, { hsl: ['x'] }), '400-22');
    }
    finally { delete global.r3_attr_columns; }
});

// ── 입구(app.js parse_body_format) ───────────────────────────────────────

const parse_body_format = (function () {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('function has_null_entry(');
    const e = src.indexOf('\nfunction check_request_query_rt(', s);
    assert.ok(s > 0 && e > s, 'app.js 에서 parse_body_format 구간을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-r3-parse-' + process.pid + '.js');
    fs.writeFileSync(tmp,
        'function parse_to_json(request, response, callback) { callback(\'200\'); }\n' +
        'var numeric_attrs = require(' + JSON.stringify(M('numeric_attrs.js')) + ');\n' +
        'var name_limits = require(' + JSON.stringify(M('name_limits.js')) + ');\n' +
        'var sub_enc = require(' + JSON.stringify(M('sub_enc.js')) + ');\n' +
        src.slice(s, e) + '\nmodule.exports = parse_body_format;\n', 'utf8');
    try { return require(tmp); }
    finally { fs.unlinkSync(tmp); }
})();

function parse(body, method) {
    let c = '콜백 없음';
    parse_body_format({ bodyObj: body, method: method || 'POST' }, {}, (x) => { c = x; });
    return c;
}
const one = (root, attr, v, method) => { const b = {}; b[root] = {}; b[root][attr] = v; return parse(b, method); };

const STRING_LISTS = [['ae', 'daci'], ['ae', 'scp'], ['csr', 'dcse'], ['csr', 'csz'], ['acp', 'adri'], ['acp', 'apri'],
                      ['acp', 'airi'], ['nod', 'hael'], ['nod', 'hsl'], ['cnt', 'daci']];

test('입구 — 문자열 목록(daci·scp·dcse·csz·adri·apri·airi·hael·hsl): 목록 아님 400-8 · null 원소 400-71 · 문자열 아님 400-77', function () {
    STRING_LISTS.forEach(function ([r, a]) {
        assert.strictEqual(one(r, a, 'x'), '400-8', r + '.' + a + ' 문자열');
        assert.strictEqual(one(r, a, [null]), '400-71', r + '.' + a + ' [null]');
        assert.strictEqual(one(r, a, [1]), '400-77', r + '.' + a + ' [1]');
        assert.strictEqual(one(r, a, [{}]), '400-77', r + '.' + a + ' [{}]');
        assert.strictEqual(one(r, a, ['x']), '200', r + '.' + a + ' ["x"]');
        assert.strictEqual(one(r, a, null, 'PUT'), '200', r + '.' + a + ' 갱신의 null');
    });
});

// sub nfu 는 갱신할 수 있게 되면서 같이 막는다 — 목록·객체가 그대로 SQL 바인딩으로 가면 MySQL 이 500 이다(nfu 는 varchar(45))
test('입구 — 문자열 속성(mei·egid·aid·or·nfu): 객체·목록이면 400-77', function () {
    [['ae', 'mei'], ['csr', 'egid'], ['lcp', 'aid'], ['fcnt', 'or'], ['fcnt', 'nl'], ['sub', 'nfu']].forEach(function ([r, a]) {
        assert.strictEqual(one(r, a, { x: 1 }), '400-77', r + '.' + a + ' 객체');
        assert.strictEqual(one(r, a, ['x']), '400-77', r + '.' + a + ' 목록');
        assert.strictEqual(one(r, a, 'x'), '200', r + '.' + a + ' 문자열');
    });
});

test('입구 — 복합 속성(esi·ape·spty·nar·conr)은 객체만: 문자열·목록·숫자는 400-79', function () {
    [['ae', 'esi'], ['csr', 'ape'], ['grp', 'spty'], ['grp', 'nar'], ['cin', 'conr']].forEach(function ([r, a]) {
        assert.strictEqual(one(r, a, 'x'), '400-79', r + '.' + a + ' 문자열');
        assert.strictEqual(one(r, a, ['x']), '400-79', r + '.' + a + ' 목록');
        assert.strictEqual(one(r, a, 5), '400-79', r + '.' + a + ' 숫자');
        assert.strictEqual(one(r, a, { k: 'v' }), '200', r + '.' + a + ' 객체');
        assert.strictEqual(one(r, a, null, 'PUT'), '200', r + '.' + a + ' 갱신의 null');
    });
    const r = reason.get('400-79');
    assert.strictEqual(r.code, rsc.RSC.BAD_REQUEST);
    ['esi', 'ape', 'spty', 'nar', 'conr'].forEach((a) => assert.ok(r.msg.indexOf(a) >= 0, a + ' 가 문구에 없다'));
});

test('입구 — gta(anyType)는 모양을 보지 않는다', function () {
    ['x', { type: 1 }, [1, 2], '37.5'].forEach((v) => assert.strictEqual(one('lcp', 'gta', v), '200', JSON.stringify(v)));
});

test('숫자(regs·trn·mtcc·lit·gec·luec)와 불리언(trps·tren·rlkl·vlde)', function () {
    [['ae', 'regs'], ['csr', 'trn'], ['csr', 'mtcc'], ['lcp', 'lit'], ['lcp', 'gec'], ['lcp', 'luec']].forEach(function ([r, a]) {
        assert.ok(numeric_attrs.NUMERIC.indexOf(a) >= 0, a + ' 가 숫자 목록에 없다');
        assert.strictEqual(one(r, a, 'abc'), '400-73', r + '.' + a);
        assert.strictEqual(one(r, a, '2'), '200', r + '.' + a);
    });
    [['ae', 'trps'], ['ae', 'tren'], ['csr', 'tren'], ['lcp', 'rlkl'], ['smd', 'vlde']].forEach(function ([r, a]) {
        assert.ok(numeric_attrs.BOOLEAN.indexOf(a) >= 0, a + ' 가 불리언 목록에 없다');
        assert.strictEqual(one(r, a, 'yes'), '400-76', r + '.' + a);
        assert.strictEqual(one(r, a, 'true'), '200', r + '.' + a);
    });
});

// ── 읽기·응답 ────────────────────────────────────────────────────────────

// NULL 은 NULL 그대로다. 옛 목록 속성처럼 빈 목록으로 바꾸면 갱신이 읽은 행(targetObject)을 그대로 SQL 에 넘기므로
// 보내지 않은 새 속성이 PUT 마다 NULL → '[]' 로 바뀐다(응답에서는 둘 다 빠져 보이지 않는다).
test('읽을 때 목록·복합 속성을 JSON 에서 푼다 — 저장된 적 없는 NULL 은 NULL 그대로', function () {
    const row = { ri: '/Mobius/a', ty: 2, daci: '["/Mobius/d"]', scp: '["audio"]', esi: '{"sef":["1"]}',
        ape: '{"actp":[]}', dcse: '["/m1"]', adri: '["/x"]', apri: '[]', airi: null, hael: '["/a"]', hsl: '',
        spty: '{"cnd":"x"}', nar: '{"num":"2","dur":"PT1S"}', conr: '{"URIReference":[]}', gta: '"area-1"' };
    global.makeObject(row);
    assert.deepStrictEqual(row.daci, ['/Mobius/d']);
    assert.deepStrictEqual(row.scp, ['audio']);
    assert.deepStrictEqual(row.esi, { sef: ['1'] });
    assert.deepStrictEqual(row.ape, { actp: [] });
    assert.deepStrictEqual(row.dcse, ['/m1']);
    assert.strictEqual(row.airi, null);
    assert.deepStrictEqual(row.hsl, []);
    assert.deepStrictEqual(row.spty, { cnd: 'x' });
    assert.deepStrictEqual(row.nar, { num: '2', dur: 'PT1S' });
    assert.deepStrictEqual(row.conr, { URIReference: [] });
    assert.strictEqual(row.gta, 'area-1');
});

// gta(anyType)는 푼 값이 다시 문자열일 수 있다 — "123" · "true" · "null" · '{"a":1}' 를 한 번 더 풀면
// 숫자·불리언·null·객체가 된다. 저장된 글과 푼 문자열은 모양으로 가를 수 없으므로, makeObject 가
// 같은 행을 두 번 고치지 않아야 한다. 표시는 응답(JSON)에 실리지 않는다.
test('makeObject 를 같은 행에 두 번 불러도 gta 는 한 번 푼 값 그대로다', function () {
    ['123', 'true', 'null', '{"a":1}', '"x"', 'area-1'].forEach(function (v) {
        const row = { ri: '/Mobius/l', ty: 10, gta: JSON.stringify(v) };
        global.makeObject(row);
        global.makeObject(row);
        assert.strictEqual(row.gta, v, JSON.stringify(v));
        assert.deepStrictEqual(JSON.parse(JSON.stringify(row)), { ri: '/Mobius/l', ty: 10, gta: v });
    });
});

test('응답 — 숫자·불리언으로 되돌리고, 목록·복합 속성은 문자열로 와도 푼다', function () {
    const body = { 'm2m:ae': { ri: 'x', regs: '1', trps: 'true', tren: 'false', daci: '["/d"]', scp: ['audio'],
        esi: '{"sef":["1"]}', mei: 'ext' } };
    responder.typeCheckforJson(body);
    const o = body['m2m:ae'];
    assert.strictEqual(o.regs, 1);
    assert.strictEqual(o.trps, true);
    assert.strictEqual(o.tren, false);
    assert.deepStrictEqual(o.daci, ['/d']);
    assert.deepStrictEqual(o.esi, { sef: ['1'] });
    assert.strictEqual(o.mei, 'ext');
    // gta(anyType)는 makeObject 가 푼 뒤의 값이다 — 문자열 "123" 을 응답이 숫자로 다시 풀면 안 된다
    const l = { 'm2m:lcp': { ri: 'y', lit: '2', gec: '3', luec: '1', rlkl: 'true', gta: '123' } };
    responder.typeCheckforJson(l);
    assert.deepStrictEqual(l['m2m:lcp'], { ri: 'y', lit: 2, gec: 3, luec: 1, rlkl: true, gta: '123' });
    const c = { 'm2m:csr': { ri: 'z', trn: '7', mtcc: '1', dcse: '["/m"]' } };
    responder.typeCheckforJson(c);
    assert.deepStrictEqual(c['m2m:csr'], { ri: 'z', trn: 7, mtcc: 1, dcse: ['/m'] });
    const s = { 'm2m:smd': { ri: 'w', vlde: 'false' } };
    responder.typeCheckforJson(s);
    assert.strictEqual(s['m2m:smd'].vlde, false);
});

test('저장된 적 없는 새 속성은 응답에 나오지 않는다', function () {
    const row = { ri: '/Mobius/a', ty: 2, daci: null, esi: null, scp: null, mei: null, regs: null };
    global.makeObject(row);
    const body = { 'm2m:ae': row };
    responder.typeCheckforJson(body);
    ['daci', 'esi', 'scp', 'mei', 'regs'].forEach((a) => assert.ok(!(a in body['m2m:ae']), a + ' 가 나왔다'));
});

// ── SQL — 새 컬럼은 값이 있을 때만 쓴다 ──────────────────────────────────

function capture(fn_name, obj) {
    const DB = M('db');
    for (const m of [DB, path.join(DB, 'mysql.js'), path.join(DB, 'sqlite.js'), M('sql_action.js')]) {
        delete require.cache[require.resolve(m)];
    }
    const saved = global.usedb;
    global.usedb = 'mysql';
    const db = require(DB);
    const adapter = require(path.join(DB, 'mysql.js'));
    const seen = [];
    adapter.execute = function (conn, sql, bindings, cb) {
        seen.push({ sql: sql, bindings: bindings || [] });
        cb(null, Object.assign([], { affectedRows: 1, insertId: 0 }));
    };
    const quiet = console.log; console.log = () => {};
    try {
        db.connect(function () {});
        const sa = require(M('sql_action.js'));
        const conn = { beginTransaction: (cb) => cb(null), commit: (cb) => cb(null), rollback: (cb) => cb && cb(null) };
        sa[fn_name](conn, obj, function () {});
    }
    finally {
        console.log = quiet;
        global.usedb = saved;
        for (const m of [DB, path.join(DB, 'mysql.js'), path.join(DB, 'sqlite.js'), M('sql_action.js')]) {
            delete require.cache[require.resolve(m)];
        }
    }
    return seen.map((x) => x.sql).join(' | ');
}

const BASE = { ri: '/Mobius/a/x', pi: '/Mobius/a', ty: '2', ct: '20261215T000000', lt: '20261215T000000', et: '20291215T000000',
    st: '0', rn: 'x', sri: '2-x', spi: '5-a', acpi: [], lbl: [], at: [], aa: [], cr: 'Ca' };

test('새 컬럼은 값이 있을 때만 SQL 에 나온다 — 024 전의 DB 에서도 생성·갱신이 깨지지 않는다', function () {
    const cases = [
        ['insert_ae', { api: 'N', aei: 'Ca', rr: 'true', poa: [], csz: [], srv: [] }, ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape', 'daci']],
        ['update_ae', { api: 'N', rr: 'true' }, ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape', 'daci']],
        ['insert_csr', { cb: '/x', csi: '/x', rr: 'true', poa: [], srv: [] }, ['esi', 'trn', 'dcse', 'mtcc', 'egid', 'tren', 'ape']],
        ['update_csr', { rr: 'true', poa: [], srv: [] }, ['esi', 'trn', 'dcse', 'mtcc', 'egid', 'tren', 'ape']],
        ['insert_cin', { ty: '4', con: 'v', cs: '1', cnf: '', or: '' }, ['conr']],
        ['insert_acp', { ty: '1', pv: {}, pvs: {} }, ['adri', 'apri', 'airi']],
        ['update_acp', { pv: {}, pvs: {} }, ['adri', 'apri', 'airi']],
        ['insert_grp', { mid: [], macp: [] }, ['spty', 'nar']],
        ['update_grp', { mid: [], macp: [] }, ['nar']],
        ['insert_lcp', { los: '1' }, ['lit', 'gta', 'gec', 'aid', 'rlkl', 'luec']],
        ['update_lcp', {}, ['lit', 'gta', 'gec', 'rlkl', 'luec']],
        ['insert_nod', { ni: 'n' }, ['hael', 'hsl']],
        ['update_nod', { ni: 'n' }, ['hael']],
        ['insert_smd', { dsp: 'x', dcrp: 'x', rels: [] }, ['vlde']],
        ['update_smd', { dsp: 'x', dcrp: 'x', rels: [] }, ['vlde']],
        ['insert_fcnt', { cnd: 'x' }, ['or', 'nl']],
        ['insert_hd_bat', { cnd: 'x', lvl: '1' }, ['or', 'nl']],
        ['update_fcnt', {}, ['or', 'nl']]
    ];
    const bad = [];
    cases.forEach(function ([fn, extra, cols]) {
        const sql = capture(fn, Object.assign({}, BASE, extra));
        cols.forEach((c) => { if (sql.indexOf('`' + c + '`') >= 0) { bad.push(fn + ' 이 값 없는 ' + c + ' 를 썼다'); } });
    });
    assert.deepStrictEqual(bad, []);
});

test('새 컬럼에 값이 있으면 쓴다 — 목록·복합 속성은 JSON 문자열, daci 는 lookup', function () {
    const sql = capture('insert_ae', Object.assign({}, BASE, { api: 'N', aei: 'Ca', rr: 'true', poa: [], csz: [], srv: [],
        daci: ['/d'], esi: { sef: ['1'] }, regs: '1' }));
    assert.match(sql, /insert into `lookup` \([^)]*`daci`/);
    assert.match(sql, /insert into `ae` \([^)]*`esi`[^)]*\)/);
    assert.match(sql, /insert into `ae` \([^)]*`regs`[^)]*\)/);
    const up = capture('update_lookup', Object.assign({}, BASE, { daci: ['/d'] }));
    assert.match(up, /update `lookup` set [^|]*`daci` = \?/);
    const no = capture('update_lookup', Object.assign({}, BASE));
    assert.doesNotMatch(no, /`daci`/);
});

// ── 라. mms 생성 — 부모 AE 의 scp (5214) ─────────────────────────────────

test('5214 TARGET_HAS_NO_SESSION_CAPABILITY 는 HTTP 403 이다 — 사유 403-9', function () {
    const c = reason.get('403-9').code;
    assert.strictEqual(c.rsc, '5214');
    assert.strictEqual(c.http, 403);
    assert.strictEqual(c.name, 'TARGET_HAS_NO_SESSION_CAPABILITY');
});

function build_mms(parent) {
    const mms = require(M('mms.js'));
    const request = { headers: { rootnm: 'mms', 'x-m2m-origin': 'Cm' }, targetObject: parent };
    let got = '콜백 없음';
    mms.build_mms(request, {}, { mms: {} }, { mms: { soi: 'Cm', osd: ['v=0'] } }, (x) => { got = x; });
    return got;
}

test('mms 생성 — 부모 AE 에 scp 가 없으면 403-9, 있으면 통과 (024 뒤)', function () {
    global.r3_attr_columns = true;
    try {
        assert.strictEqual(build_mms({ 'm2m:ae': { ty: 2, ri: '/Mobius/a' } }), '403-9');
        assert.strictEqual(build_mms({ 'm2m:ae': { ty: 2, ri: '/Mobius/a', scp: [] } }), '403-9');
        assert.strictEqual(build_mms({ 'm2m:ae': { ty: 2, ri: '/Mobius/a', scp: ['audio'] } }), '200');
        assert.strictEqual(build_mms({ 'm2m:csr': { ty: 16, ri: '/Mobius/c' } }), '200', 'remoteCSE 에는 scp 가 없다 — 규격은 AE 만 말한다');
    }
    finally { delete global.r3_attr_columns; }
    assert.strictEqual(build_mms({ 'm2m:ae': { ty: 2, ri: '/Mobius/a' } }), '200', '024 전에는 scp 를 저장할 곳이 없다 — 보지 않는다');
});

// ── 라. cb 의 csz ────────────────────────────────────────────────────────

test('CSEBase 의 csz 는 ["application/json"] 이다 — 024 뒤 기동이 쓴다', function () {
    const src = code(M('cb.js'));
    assert.match(src, /csz\s*=\s*\['application\/json'\]/);
    assert.match(src, /global\.r3_attr_columns/);
    assert.match(src, /update_cb_csz\(/);
    const sql = capture('insert_cb', Object.assign({}, BASE, { ty: '5', cst: '1', csi: '/Mobius', srt: [], poa: [], nl: '', ncp: '',
        srv: [], csz: ['application/json'] }));
    assert.match(sql, /insert into `cb` \([^)]*`csz`/);
    const old = capture('insert_cb', Object.assign({}, BASE, { ty: '5', cst: '1', csi: '/Mobius', srt: [], poa: [], nl: '', ncp: '', srv: [] }));
    assert.doesNotMatch(old, /`csz`/);
    assert.match(capture('update_cb_csz', { csz: ['application/json'], ri: '/Mobius' }), /update `cb` set `csz` = \? where `ri` = \?/);
});

// ── 마이그레이션 024 (실제 SQLite) ───────────────────────────────────────

function cleanup() {
    [FILE, FILE + '-wal', FILE + '-shm', FILE + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
}

function open_sqlite() {
    for (const m of [M('db'), path.join(M('db'), 'mysql.js'), path.join(M('db'), 'sqlite.js')]) {
        delete require.cache[require.resolve(m)];
    }
    global.usedb = 'sqlite';
    const db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    return new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { console.log = quiet; return reject(new Error('connect ' + r)); }
            db.getConnection((c, conn) => {
                console.log = quiet;
                if (c !== '200') { return reject(new Error('getConnection ' + c)); }
                resolve({ db, conn });
            });
        });
    });
}

const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));

const TABLE_OF = { fcnt: 'fcnt' };
function columns_024() {
    const want = { lookup: ['daci'], cb: ['csz'] };
    Object.keys(NEW).forEach(function (t) {
        if (t.indexOf('hd_') === 0) { return; }
        NEW[t].filter((a) => a !== 'daci').forEach(function (a) {
            const table = TABLE_OF[t] || t;
            want[table] = want[table] || [];
            if (want[table].indexOf(a) < 0) { want[table].push(a); }
        });
    });
    return want;
}

test('024 는 autoApply 이고, 옛 DB 에 빠진 컬럼만 더한다 — 두 번째는 이력만 (실제 SQLite)', async () => {
    cleanup();
    const f = await open_sqlite();
    const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
    try {
        const want = columns_024();
        // 새 DB 는 024 가 된 모양이다 — 옛 모양으로 되돌린다(컬럼을 뺀다)
        for (const t of Object.keys(want)) {
            for (const c of want[t]) { await raw('ALTER TABLE ' + t + ' DROP COLUMN "' + c + '"'); }
        }
        await raw("delete from schema_migrations where id = '024-release3-attrs'");

        const mig = require(path.join(ROOT, 'migrations', '024-release3-attrs.js'));
        assert.strictEqual(mig.autoApply, true, '컬럼을 더하기만 한다(INSTANT) — 기동이 적용한다');
        const c = { db: f.db, conn: f.conn, backend: 'sqlite' };
        assert.match(String(await p((cb) => mig.inspect(c, cb))), /ae\.esi/);
        const quiet = console.log; console.log = () => {};
        try { await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }

        for (const t of Object.keys(want)) {
            const have = (await raw("select name from pragma_table_info('" + t + "')")).map((r) => r.name);
            want[t].forEach((col) => assert.ok(have.indexOf(col) >= 0, t + '.' + col + ' 가 없다'));
        }
        assert.match(String(await p((cb) => mig.inspect(c, cb))), /이미/);
        console.log = () => {};
        let again;
        try { again = await p((cb) => mig.up(c, cb)); } finally { console.log = quiet; }
        assert.strictEqual(again.affectedRows, 0);
    }
    finally {
        await new Promise((res) => { try { f.db.close ? f.db.close(res) : res(); } catch (e) { res(); } });
        cleanup();
    }
});

test('기동(db_bootstrap)이 024 를 자동 적용하면 같은 기동에서 스위치가 켜진다', async () => {
    cleanup();
    const f = await open_sqlite();
    const raw = (s, a) => p((cb) => f.db.run(f.db.raw(s, a || []), f.conn, cb));
    try {
        await raw('ALTER TABLE ae DROP COLUMN esi');
        await raw("delete from schema_migrations where id = '024-release3-attrs'");
        f.db.release(f.conn);
        delete require.cache[require.resolve(M('db_bootstrap.js'))];
        const boot = require(M('db_bootstrap.js'));
        global.r3_attr_columns = false;
        const quiet = console.log; console.log = () => {};
        try { await new Promise((res) => boot.run(res)); } finally { console.log = quiet; }
        assert.strictEqual(global.r3_attr_columns, true, '적용한 뒤 이력을 다시 읽지 않았다');
    }
    finally {
        delete global.r3_attr_columns;
        await new Promise((res) => { try { f.db.close ? f.db.close(res) : res(); } catch (e) { res(); } });
        cleanup();
    }
});

test('새 SQLite DB 는 첫 기동부터 스위치가 켜진다 — 스키마의 024 이력 행', async () => {
    cleanup();
    const f = await open_sqlite();
    try {
        f.db.release(f.conn);
        delete require.cache[require.resolve(M('db_bootstrap.js'))];
        const boot = require(M('db_bootstrap.js'));
        global.r3_attr_columns = false;
        await new Promise((res) => boot.readDataSwitches(res));
        assert.strictEqual(global.r3_attr_columns, true);
    }
    finally {
        delete global.r3_attr_columns;
        await new Promise((res) => { try { f.db.close ? f.db.close(res) : res(); } catch (e) { res(); } });
        cleanup();
    }
});
