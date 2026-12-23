'use strict';
// cin con 의 타입(mobius/con_value.js · migrations/020). con 은 아무 타입이나 담는데 컬럼이
// 문자열이라, 2026-12-09 실측으로 숫자 0 · true 가 생성 응답·조회·rcn=4·알림에서 전부 "0" ·
// "true" 로 나갔고, 문자열 "null" 은 응답에서 con 이 통째로 사라졌다(필수 속성이다).
//
// cin.con_type 에 타입 한 글자를 적고 읽을 때 되돌린다. 020 을 적용하기 전(데이터 스위치
// global.cin_has_con_type 이 false)에는 지금까지와 똑같이 동작해야 한다 — 컬럼이 없는 DB 에
// 그 컬럼을 쓰면 cin 쓰기가 전부 실패한다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const con_value = require(M('con_value.js'));
const resource = require(M('resource.js'));

// 보낸 값 → 되돌아와야 할 값. JSON 모양 문자열은 객체로 받는다(사용자 결정 2026-12-10).
const CASES = [
    ['숫자 0', 0, 0], ['숫자 1.5', 1.5, 1.5], ['true', true, true], ['false', false, false],
    ['문자열 "0"', '0', '0'], ['문자열 "true"', 'true', 'true'], ['문자열 "null"', 'null', 'null'],
    ['문자열 "hello"', 'hello', 'hello'], ['빈 문자열', '', ''], ['JSON 문자열 리터럴', '"a"', '"a"'],
    ['JSON 모양 객체 문자열', '{"a":1}', { a: 1 }], ['JSON 모양 배열 문자열', '[1,2]', [1, 2]],
    ['객체', { a: 1 }, { a: 1 }], ['배열', [1, 2], [1, 2]], ['빈 객체', {}, {}], ['빈 배열', [], []]
];

test('받은 값이 저장·복원을 거쳐 같은 타입으로 돌아온다', function () {
    CASES.forEach(function ([label, sent, want]) {
        const stored = con_value.encode(con_value.normalize(sent));
        assert.strictEqual(typeof stored.text, 'string', label + ': 컬럼에는 문자열을 쓴다');
        assert.deepStrictEqual(con_value.decode(stored.text, stored.type), want, label);
    });
});

test('타입 표시는 한 글자 넷이다 — 컬럼이 char(1) 이다', function () {
    assert.deepStrictEqual(CASES.map(([, sent]) => con_value.encode(con_value.normalize(sent)).type)
        .filter((t, i, a) => a.indexOf(t) === i).sort(), ['b', 'j', 'n', 's']);
});

test('표시가 없는 옛 행은 지금까지처럼 읽는다 — JSON 모양이면 객체, 아니면 문자열. "null" 은 문자열', function () {
    [['0', '0'], ['1.5', '1.5'], ['true', 'true'], ['hello', 'hello'], ['', ''], ['null', 'null'],
     ['{"a":1}', { a: 1 }], ['[1,2]', [1, 2]], ['{}', {}], ['[]', []]]
        .forEach(function ([text, want]) {
            assert.deepStrictEqual(con_value.decode(text, null), want, JSON.stringify(text));
            assert.deepStrictEqual(con_value.decode(text, undefined), want, JSON.stringify(text));
        });
});

test('이미 풀린 값은 그대로 — 같은 행에 두 번 불려도 바뀌지 않는다', function () {
    [0, true, false, { a: 1 }, [1]].forEach(function (v) {
        assert.deepStrictEqual(con_value.decode(v, 'n'), v);
        assert.deepStrictEqual(con_value.decode(v, null), v);
    });
});

test('깨진 표시·값은 문자열로 둔다 — 던지지 않는다', function () {
    assert.strictEqual(con_value.decode('abc', 'n'), 'abc');
    assert.strictEqual(con_value.decode('', 'n'), '');
    assert.strictEqual(con_value.decode('yes', 'b'), 'yes');
    assert.strictEqual(con_value.decode('{bad', 'j'), '{bad');
});

test('makeObject 가 con 을 되돌리고 con_type 을 응답에서 뺀다 (select * 로 읽는다)', function () {
    const row = { ri: '/Mobius/a/c/x', ty: 4, con: '0', con_type: 'n', cs: 1 };
    makeObject(row);
    assert.strictEqual(row.con, 0);
    assert.ok(!row.hasOwnProperty('con_type'), 'con_type 이 남았다 — 응답으로 샌다');
    const old = { ri: '/Mobius/a/c/y', ty: 4, con: 'null', con_type: null };
    makeObject(old);
    assert.strictEqual(old.con, 'null');
    assert.ok(!old.hasOwnProperty('con_type'));
    const legacy = { ri: '/Mobius/a/c/z', ty: 4, con: '{"a":1}' };
    makeObject(legacy);
    assert.deepStrictEqual(legacy.con, { a: 1 });
});

test('remove_no_value 는 con 의 숫자·불리언을 문자열로 바꾸지 않는다 — 다른 속성은 그대로', function () {
    const obj = { cin: { con: 0, st: 3, cs: 1 } };
    resource.remove_no_value({ headers: { rootnm: 'cin' } }, obj);
    assert.strictEqual(obj.cin.con, 0);
    assert.strictEqual(obj.cin.st, '3');
    const b = { cin: { con: false } };
    resource.remove_no_value({ headers: { rootnm: 'cin' } }, b);
    assert.strictEqual(b.cin.con, false);
    const e = { cin: { con: '' } };
    resource.remove_no_value({ headers: { rootnm: 'cin' } }, e);
    assert.strictEqual(e.cin.con, '', '필수 속성의 "" 는 값이다(2번 규칙)');
});

// ── 입구(app.js 의 make_short_nametype) ─────────────────────────────────
const make_short_nametype = (function () {
    const src = app_source.read();
    const s = src.indexOf('function make_short_nametype(');
    assert.ok(s > 0, 'make_short_nametype 을 못 찾았다');
    const end = /\r?\n\}\r?\n/g;               // 함수 끝 — app.js 는 CRLF 다
    end.lastIndex = s;
    const m = end.exec(src);
    assert.ok(m, 'make_short_nametype 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-short-nametype-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, m.index + m[0].length) + '\nmodule.exports = make_short_nametype;\n', 'utf8');
    try { return require(tmp); }
    finally { fs.unlinkSync(tmp); }
})();

test('입구: 스위치가 켜져 있으면 cin con 의 타입을 지키고, 다른 속성은 지금처럼 문자열로', function () {
    global.cin_has_con_type = true;
    try {
        const b = { 'm2m:cin': { con: 0, cs: 5, cnf: 'x' } };
        make_short_nametype(b);
        assert.strictEqual(b.cin.con, 0);
        const t = { 'm2m:cin': { con: true } };
        make_short_nametype(t);
        assert.strictEqual(t.cin.con, true);
        const c = { 'm2m:cnt': { mni: 5, con: 1 } };
        make_short_nametype(c);
        assert.strictEqual(c.cnt.mni, '5');
        assert.strictEqual(c.cnt.con, '1', 'cin 이 아닌 본문은 건드리지 않는다');
    }
    finally { delete global.cin_has_con_type; }
});

test('입구: 스위치가 꺼져 있으면(020 전) 지금까지처럼 문자열로 — 생성 응답과 조회가 갈리지 않게', function () {
    global.cin_has_con_type = false;
    try {
        const b = { 'm2m:cin': { con: 0 } };
        make_short_nametype(b);
        assert.strictEqual(b.cin.con, '0');
        const t = { 'm2m:cin': { con: false } };
        make_short_nametype(t);
        assert.strictEqual(t.cin.con, 'false');
    }
    finally { delete global.cin_has_con_type; }
});

// ── 저장(sql_action.insert_cin) ────────────────────────────────────────
function capture_insert_cin(obj) {
    const DB = M('db');
    for (const m of [DB, path.join(DB, 'mysql.js'), path.join(DB, 'sqlite.js'), M('sql_action.js')]) {
        delete require.cache[require.resolve(m)];
    }
    global.usedb = 'mysql';
    const db = require(DB);
    const adapter = require(path.join(DB, 'mysql.js'));
    const seen = [];
    const real = adapter.execute;
    adapter.execute = function (conn, sql, bindings, cb) {
        seen.push({ sql: sql, bindings: bindings });
        cb(null, { affectedRows: 1, insertId: 0 });
    };
    const quiet = console.log; console.log = () => {};
    db.connect(function () {});
    console.log = quiet;
    try {
        require(M('sql_action.js')).insert_cin({}, obj, function () {});
    }
    finally { adapter.execute = real; }
    return seen.filter((x) => /insert into `cin`/.test(x.sql))[0];
}

function cin_obj(con) {
    return { ri: '/Mobius/a/c/x', pi: '/Mobius/a/c', ty: '4', ct: '20260101T000000', lt: '20260101T000000',
             et: '20270101T000000', st: 1, rn: 'x', sri: '4-x', spi: '3-c', acpi: [], lbl: [], at: [], aa: [],
             cr: 'Ca', cnf: '', cs: '1', or: '', con: con };
}

test('저장: 스위치가 켜져 있으면 con_type 을 함께 쓴다', function () {
    global.cin_has_con_type = true;
    try {
        const ins = capture_insert_cin(cin_obj(0));
        assert.ok(ins, 'cin INSERT 를 못 잡았다');
        assert.ok(/`con_type`/.test(ins.sql), ins.sql);
        assert.ok(ins.bindings.indexOf('n') !== -1 && ins.bindings.indexOf('0') !== -1, JSON.stringify(ins.bindings));
    }
    finally { delete global.cin_has_con_type; }
});

test('저장: 스위치가 꺼져 있으면 con_type 컬럼을 쓰지 않는다 — 컬럼이 없는 DB 에서 cin 쓰기가 깨지지 않는다', function () {
    global.cin_has_con_type = false;
    try {
        const ins = capture_insert_cin(cin_obj('{"a":1}'));
        assert.ok(ins, 'cin INSERT 를 못 잡았다');
        assert.ok(!/con_type/.test(ins.sql), ins.sql);
        assert.ok(ins.bindings.indexOf('{"a":1}') !== -1, '저장 문자열이 지금까지와 같아야 한다');
    }
    finally { delete global.cin_has_con_type; }
});

test('스위치는 020 의 이력 하나로 정한다 — 마이그레이션 id 와 같은 이름', function () {
    const m = require(path.join(ROOT, 'migrations', '020-cin-con-type.js'));
    assert.strictEqual(m.id, '020-cin-con-type');
    assert.ok(!m.autoApply, 'DDL 은 자동 적용하지 않는다');
    const src = fs.readFileSync(M('db_bootstrap.js'), 'utf8');
    assert.ok(src.indexOf("global.cin_has_con_type = has('" + m.id + "')") !== -1);
});

test('두 스키마 모두 cin.con_type 을 갖는다 — 새 설치는 처음부터 켜진다', function () {
    const my = fs.readFileSync(M('db/mobiusdb.sql'), 'utf8');
    const lite = fs.readFileSync(M('db/mobiusdb_sqlite.sql'), 'utf8');
    assert.ok(/`con_type` char\(1\) DEFAULT NULL/.test(my));
    assert.ok(/\n\s+con_type TEXT,/.test(lite));
});
