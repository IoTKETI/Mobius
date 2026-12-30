'use strict';
// 속성 목록에 있는 속성은 저장되어야 한다 (2026-12-10).
//
// 응답은 받은 속성을 그대로 돌려주므로, 저장하지 않는 속성은 "바뀌었다" 고 말한 뒤 다시
// 읽으면 사라지거나 옛 값이다. 실측으로 두 갈래가 있었다.
//   가. 컬럼이 있는데 SQL 이 쓰지 않았다 — ae 의 nl·csz·srv 와 csr 의 srv 갱신(PUT 200, 다시
//       읽으면 옛 값), ae 의 nl 생성(빌더가 '' 로 덮었다), ae 의 csz(배열을 그대로 바인딩해
//       SQLite 는 "[object Object]", MySQL 은 첫 원소만 남았다).
//   나. 컬럼이 없다 — cmlk. 목록에서 뺐다(사용자 결정, 400-25). 같이 뺐던 daci·esi·conr 은 Release 3
//       맞추기 2단계에서 컬럼(migrations/024)을 만들어 되살렸다(사용자 결정 E6, 2026-12-15).
//
// 그물 넷: 목록의 속성은 두 스키마에 컬럼이 있다 · 생성 SQL 이 쓴다 · 갱신 SQL 이 쓴다 ·
// 읽을 때 목록으로 푼다. 실제 저장·재조회는 두 백엔드 실물 프로브로 봤다(이 파일 밖).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

require(M('attr_lists.js'));
require(M('resource.js'));   // global.makeObject

const MGO = ['fwr', 'bat', 'dvi', 'dvc', 'rbo'];
function table_of(t) {
    if (MGO.indexOf(t) >= 0) { return 'mgo'; }
    if (t.indexOf('hd_') === 0) { return 'fcnt'; }
    return t;
}

// 알고 남긴 것. 늘리지 않는다 — 늘려야 하면 그 속성을 저장하거나 목록에서 뺀다.
// 마지막 하나였던 dvi 의 dlb(컬럼 이름이 오타 dbl 이었다)는 022 로 맞췄다(2026-12-10).
const KNOWN = {};
function known(t, a) { return (KNOWN[t] || []).indexOf(a) >= 0; }

function mysql_columns(table) {
    const ddl = fs.readFileSync(M('db/mobiusdb.sql'), 'utf8');
    const m = new RegExp('CREATE TABLE `' + table + '` \\(([\\s\\S]*?)\\n\\)').exec(ddl);
    assert.ok(m, 'mobiusdb.sql 에 ' + table + ' 이 없다');
    return m[1].split('\n').map((l) => (/^\s*`(\w+)`/.exec(l) || [])[1]).filter(Boolean);
}
function sqlite_columns(table) {
    const ddl = fs.readFileSync(M('db/mobiusdb_sqlite.sql'), 'utf8');
    const m = new RegExp('CREATE TABLE IF NOT EXISTS ' + table + ' \\(([\\s\\S]*?)\\n\\);').exec(ddl);
    assert.ok(m, 'mobiusdb_sqlite.sql 에 ' + table + ' 이 없다');
    return m[1].split('\n')
        .map((l) => (/^\s*"?([A-Za-z_]\w*)"?\s+(TEXT|INTEGER|REAL|BLOB|NUMERIC|INT|CHAR|VARCHAR)\b/i.exec(l) || [])[1])
        .filter(Boolean);
}

function listed(kind, t) {
    if (kind === 'create') { return create_m_attr_list[t].concat(create_opt_attr_list[t]); }
    return (update_m_attr_list[t] || []).concat(update_opt_attr_list[t] || []);
}
const TYPES = Object.keys(create_opt_attr_list);

test('목록의 속성은 두 스키마 모두에 컬럼이 있다 (lookup 또는 그 타입의 표)', function () {
    const missing = [];
    TYPES.forEach(function (t) {
        [['mysql', mysql_columns], ['sqlite', sqlite_columns]].forEach(function ([db, cols]) {
            const have = cols('lookup').concat(cols(table_of(t)));
            ['create', 'update'].forEach(function (kind) {
                listed(kind, t).forEach(function (a) {
                    if (have.indexOf(a) < 0 && !known(t, a)) { missing.push(db + ' ' + kind + ' ' + t + '.' + a); }
                });
            });
        });
    });
    assert.deepStrictEqual(missing, []);
});

test('저장할 곳이 없는 속성은 목록에 없다 — cmlk (사용자 결정 2026-12-10 · daci·esi·conr 은 024 로 되살림)', function () {
    const back = [];
    TYPES.forEach(function (t) {
        ['create', 'update'].forEach(function (kind) {
            listed(kind, t).forEach(function (a) {
                if (['cmlk'].indexOf(a) >= 0) { back.push(kind + ' ' + t + '.' + a); }
            });
        });
    });
    assert.deepStrictEqual(back, []);
});

// ── SQL 을 잡아 어느 컬럼을 쓰는지 본다 ─────────────────────────────────
function capture(fn_name, obj) {
    const DB = M('db');
    for (const m of [DB, path.join(DB, 'mysql.js'), path.join(DB, 'sqlite.js'), M('sql_action.js')]) {
        delete require.cache[require.resolve(m)];
    }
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
        assert.strictEqual(typeof sa[fn_name], 'function', fn_name + ' 이 없다');
        // 트랜잭션 갈래는 커넥션의 begin/commit 을 부른다 — 대역이 바로 끝낸다
        const conn = {
            beginTransaction: (cb) => cb(null), commit: (cb) => cb(null), rollback: (cb) => cb && cb(null),
            query: (sql, b, cb) => { seen.push({ sql: String(sql), bindings: [] }); (cb || b)(null, []); }
        };
        try { sa[fn_name](conn, obj, function () {}); }
        catch (e) { seen.push({ sql: 'THROW ' + e.message, bindings: [] }); }
    }
    finally { console.log = quiet; }
    return seen;
}
function insert_cols(seen, table) {
    const s = (seen.find((x) => new RegExp('^insert into `' + table + '`').test(x.sql)) || {}).sql;
    if (!s) { return null; }
    return /\(([^)]*)\) values/.exec(s)[1].split(',').map((c) => c.trim().replace(/`/g, ''));
}
function update_cols(seen, table) {
    const s = (seen.find((x) => new RegExp('^update `' + table + '` set').test(x.sql)) || {}).sql;
    if (!s) { return null; }
    return (s.slice(0, s.indexOf(' where ')).match(/`(\w+)` = /g) || []).map((c) => c.replace(/[`= ]/g, ''));
}

const LISTS = ['acpi', 'lbl', 'aa', 'at', 'poa', 'srv', 'csz', 'nu', 'mid', 'macp', 'rels', 'uds', 'srt', 'osd', 'asd',
    'daci', 'scp', 'dcse', 'adri', 'apri', 'airi', 'hael', 'hsl'];
const OBJS = ['enc', 'bn', 'rl', 'pv', 'pvs', 'cas', 'esi', 'ape', 'spty', 'nar', 'conr'];
// 드라이버는 배열·객체 바인딩을 저마다 다르게 다룬다 — SQLite 는 "[object Object]", MySQL 은 원소를
// 펼쳐 자리를 밀거나 첫 값만 남겼다(ae csz, 2026-12-10 실측). 쓰는 값은 전부 문자열·숫자·null 이어야 한다.
function object_bindings(fn_name, seen) {
    const bad = [];
    seen.forEach(function (x) {
        if (!/^(insert|update) /.test(x.sql)) { return; }
        x.bindings.forEach(function (b, i) {
            if (b !== null && typeof b === 'object') { bad.push(fn_name + ' ' + x.sql.slice(0, 30) + '… 바인딩 #' + i + ' ' + JSON.stringify(b)); }
        });
    });
    return bad;
}

function sample(t) {
    const o = { ri: '/Mobius/a/x', pi: '/Mobius/a', ty: '2', ct: '20260101T000000', lt: '20260101T000000',
                et: '20270101T000000', st: '1', rn: 'x', sri: '2-x', spi: '2-a', cs: '1', cr: 'Ca', cni: '0', cbs: '0' };
    if (t.indexOf('hd_') === 0 || t === 'fcnt') { o.cnd = 'org.onem2m.home.device.deviceLight'; }
    ['create', 'update'].forEach(function (kind) {
        listed(kind, t).forEach(function (a) {
            if (o[a] !== undefined) { return; }
            o[a] = LISTS.indexOf(a) >= 0 ? ['v'] : OBJS.indexOf(a) >= 0 ? { acr: [], net: ['1'] } : 'v';
        });
    });
    return o;
}

test('생성 SQL 이 목록의 속성을 전부 쓴다 (lookup 은 insert_lookup, 나머지는 그 타입의 표)', function () {
    const lookup = mysql_columns('lookup');
    const missing = [];
    TYPES.forEach(function (t) {
        const table = table_of(t);
        const seen = capture('insert_' + t, sample(t));
        missing.push.apply(missing, object_bindings('insert_' + t, seen));
        const body = insert_cols(seen, table) || [];
        const look = insert_cols(seen, 'lookup') || [];
        assert.ok(look.length, 'insert_' + t + ' 가 lookup 을 쓰지 않았다: ' + seen.map((x) => x.sql).join(' | '));
        assert.ok(body.length, 'insert_' + t + ' 가 ' + table + ' 을 쓰지 않았다: ' + seen.map((x) => x.sql).join(' | '));
        listed('create', t).forEach(function (a) {
            if (known(t, a)) { return; }
            const where = mysql_columns(table).indexOf(a) >= 0 ? body : (lookup.indexOf(a) >= 0 ? look : null);
            if (!where || where.indexOf(a) < 0) { missing.push('insert_' + t + ' ' + a); }
        });
    });
    assert.deepStrictEqual(missing, []);
});

// hd_* 의 고유 속성은 HTTP PUT 으로 갱신하지 않는다(400-42, 설계로 확정 2026-09-06) — update_action 도
// moduleclass 를 전부 update_fcnt 로 보낸다. 그래서 갱신 그물에서는 뺀다.
const UPDATE_TYPES = TYPES.filter((t) => t.indexOf('hd_') !== 0);

test('갱신 SQL 이 갱신할 수 있는 속성을 전부 쓴다 — 가: ae nl·csz·srv · csr srv 가 빠져 있었다', function () {
    const lookup = mysql_columns('lookup');
    const missing = [];
    UPDATE_TYPES.forEach(function (t) {
        const table = table_of(t);
        const attrs = listed('update', t).filter((a) => !known(t, a));
        if (!attrs.length) { return; }
        const seen = capture('update_' + t, sample(t));
        missing.push.apply(missing, object_bindings('update_' + t, seen));
        const body = update_cols(seen, table) || [];
        const look = update_cols(seen, 'lookup') || [];
        attrs.forEach(function (a) {
            const where = mysql_columns(table).indexOf(a) >= 0 ? body : (lookup.indexOf(a) >= 0 ? look : null);
            if (!where || where.indexOf(a) < 0) { missing.push('update_' + t + ' ' + a); }
        });
    });
    assert.deepStrictEqual(missing, []);
});

test('ae 의 csz 는 JSON 문자열로 저장한다 — 배열을 그대로 바인딩하지 않는다', function () {
    const o = sample('ae'); o.csz = ['application/json', 'application/cbor'];
    ['insert_ae', 'update_ae'].forEach(function (fn) {
        const seen = capture(fn, o);
        assert.deepStrictEqual(object_bindings(fn, seen), []);
        const st = seen.find((x) => /^(insert into|update) `ae`/.test(x.sql));
        assert.ok(st.bindings.indexOf('["application/json","application/cbor"]') >= 0, fn + ': ' + JSON.stringify(st.bindings));
    });
});

test('sub 의 rl 은 JSON 문자열로 저장하고 객체로 읽는다 — 안 보낸 행은 빈 값 그대로다', function () {
    const rl = { mnn: 2, tww: 'PT1S' };
    ['insert_sub', 'update_sub'].forEach(function (fn) {
        const wrote = (v) => capture(fn, Object.assign(sample('sub'), { rl: v })).find((x) => /^(insert into|update) `sub`/.test(x.sql));
        assert.ok(wrote(rl).bindings.indexOf('{"mnn":2,"tww":"PT1S"}') >= 0, fn + ': ' + JSON.stringify(wrote(rl).bindings));
        assert.ok(wrote('').bindings.indexOf('""') < 0, fn + ' 가 빈 rl 을 \'""\' 로 적었다');
    });
    const row = (v) => { const o = { rl: v }; makeObject(o); return o.rl; };
    assert.deepStrictEqual(row('{"mnn":2,"tww":"PT1S"}'), rl);
    assert.strictEqual(row(''), '');
    assert.strictEqual(row(null), null);
    assert.strictEqual(row('[object Object]'), '[object Object]');   // 고치기 전 PUT 이 남긴 값 — 그대로 둔다
});

test('build_ae 가 보낸 nl 을 받는다 — 안 보내면 기본값(빈 값)', function () {
    const ae = require(M('ae.js'));
    function build(body) {
        const request = { rootnm: 'ae', fr: 'Cnl' };
        const resource_Obj = { ae: {} };
        let code = null;
        ae.build_ae(request, resource_Obj, { ae: body }, function (c) { code = c; });
        assert.strictEqual(code, '200');
        return request.resourceObj.ae;
    }
    assert.strictEqual(build({ api: 'N', rr: true, nl: 'nod-1' }).nl, 'nod-1');
    assert.strictEqual(build({ api: 'N', rr: true }).nl, '');
});

test('build_mgo 가 dvi 의 dlb 를 받는다 — 규격 이름이 dlb(deviceLabel)이고 dbl 은 규격에 없다', function () {
    const mgo = require(M('mgo.js'));
    const request = { rootnm: 'dvi' };
    const resource_Obj = { dvi: {} };
    let code = null;
    mgo.build_mgo(request, resource_Obj, { dvi: { mgd: '1007', dlb: 'label-1', man: 'm', mod: 'x', dty: 't', fwv: '1', swv: '1', hwv: '1' } },
        function (c) { code = c; });
    assert.strictEqual(code, '200');
    assert.strictEqual(request.resourceObj.dvi.dlb, 'label-1', '클라이언트가 보낸 dlb 를 버렸다');
    assert.ok(!('dbl' in request.resourceObj.dvi), '오타 이름 dbl 이 남았다: ' + JSON.stringify(request.resourceObj.dvi));
});

test('읽을 때 csz 를 목록으로 푼다 — 저장된 적 없는 옛 행(빈 값)은 빈 목록', function () {
    const row = { csz: '["application/json"]' };
    makeObject(row);
    assert.deepStrictEqual(row.csz, ['application/json']);
    const old = { csz: '' };
    makeObject(old);
    assert.deepStrictEqual(old.csz, []);
});
