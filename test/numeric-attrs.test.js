'use strict';
// 숫자 속성의 입구 검사(mobius/numeric_attrs.js). 받아 두면 백엔드마다 다르게 끝났다
// (2026-12-09 실측) — SQLite 는 cnt mni:"abc" 를 201 로 저장하고 응답에 mni:null 을 냈고,
// MySQL 은 같은 요청과 갱신 mni:"" · -5 에 500 을 냈다. grp mnm:"" 는 필수인데 201 이었다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);
const numeric = require(M('numeric_attrs.js'));
const attr_lists = require(M('attr_lists.js'));
const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));

function run(rootnm, body) {
    const b = Object.assign({}, body);
    return { code: numeric.check(rootnm, b), body: b };
}

test('0 이상의 정수와 그것을 적은 문자열은 통과한다', function () {
    [['cnt', 'mni', '10'], ['cnt', 'mni', '0'], ['cnt', 'mbs', '007'], ['cnt', 'mni', 5],
     ['grp', 'mnm', '3'], ['sub', 'nct', '2'], ['sub', 'exc', '100'], ['lcp', 'los', '1'],
     ['csr', 'cst', '1'], ['grp', 'mt', '3'], ['grp', 'csy', '1'],
     ['cnt', 'mbs', String(numeric.MAX_SAFE)], ['cnt', 'mia', '4294967295'],
     ['sub', 'psn', '1'], ['sub', 'pn', '2'], ['sub', 'nsp', '3'], ['sub', 'nec', '2'], ['sub', 'nec', 100]]
        .forEach(function ([t, a, v]) {
            assert.strictEqual(run(t, { [a]: v }).code, null, t + '.' + a + '=' + JSON.stringify(v));
        });
});

test('정수가 아니거나 저장할 수 없는 값은 400-73', function () {
    [['cnt', 'mni', 'abc'], ['cnt', 'mni', '-5'], ['cnt', 'mni', -5], ['grp', 'mnm', '1.5'],
     ['grp', 'mnm', 1.5], ['cnt', 'mia', 'true'], ['cnt', 'mbs', '1e3'], ['cnt', 'mni', ' 5'],
     ['cnt', 'mni', '5 '], ['sub', 'nct', 'abc'], ['sub', 'exc', []], ['sub', 'exc', {}],
     ['cnt', 'mbs', String(numeric.MAX_SAFE + 1)], ['cnt', 'mbs', '1' + '0'.repeat(30)],
     ['cnt', 'mia', '4294967296'], ['lcp', 'los', 'x'],
     ['sub', 'psn', 'abc'], ['sub', 'pn', '1.5'], ['sub', 'nsp', '-1'], ['sub', 'nec', 'immediate']]
        .forEach(function ([t, a, v]) {
            assert.strictEqual(run(t, { [a]: v }).code, '400-73', t + '.' + a + '=' + JSON.stringify(v));
        });
});

test('빈 문자열은 값 없음 — null 로 바꿔 null 과 같은 길(기본값 · 400-26 · null_on_update)로 보낸다', function () {
    const r = run('cnt', { mni: '', mbs: '5' });
    assert.strictEqual(r.code, null);
    assert.strictEqual(r.body.mni, null);
    assert.strictEqual(r.body.mbs, '5');
    const g = run('grp', { mnm: '' });
    assert.strictEqual(g.code, null);
    assert.strictEqual(g.body.mnm, null, '필수 속성도 null 로 — 400-26 은 build_resource 가 낸다');
});

test('null 은 건드리지 않는다 — 판단은 뒤 단계', function () {
    const r = run('cnt', { mni: null });
    assert.strictEqual(r.code, null);
    assert.strictEqual(r.body.mni, null);
});

test('그 타입이 받지 않는 속성은 보지 않는다 — 같은 이름이 다른 타입에서는 숫자가 아닐 수 있다', function () {
    assert.strictEqual(run('cnt', { mt: 'abc' }).code, null, 'mt 는 grp 의 속성이다');
    assert.strictEqual(run('cnt', { cni: 'abc' }).code, null, 'cni 는 CSE 가 채운다 — 뒤 단계가 거부한다');
    assert.strictEqual(run('ae', { mni: 'abc' }).code, null);
});

test('불리언(sub ln)은 true · false 와 그것을 적은 문자열만 받는다 — 그 밖은 400-76', function () {
    [true, false, 'true', 'false'].forEach(function (v) {
        assert.strictEqual(run('sub', { ln: v }).code, null, 'ln=' + JSON.stringify(v));
    });
    [1, 0, '1', '0', 'yes', 'TRUE', ' true', [], {}, [true]].forEach(function (v) {
        assert.strictEqual(run('sub', { ln: v }).code, '400-76', 'ln=' + JSON.stringify(v));
    });
    const e = run('sub', { ln: '' });
    assert.strictEqual(e.code, null);
    assert.strictEqual(e.body.ln, null, '빈 문자열은 숫자와 같이 값 없음(null)');
    assert.strictEqual(run('sub', { ln: null }).code, null);
    assert.strictEqual(run('cnt', { ln: 'yes' }).code, null, 'cnt 는 ln 을 받지 않는다 — 뒤 단계가 거부한다');
});

test('ae·csr rr · cnt disr · mgmtObj 의 불리언도 같은 규칙이다', function () {
    [['ae', 'rr'], ['csr', 'rr'], ['cnt', 'disr'], ['fwr', 'ud'], ['dvc', 'att'], ['dvc', 'cus'],
     ['dvc', 'ena'], ['dvc', 'dis'], ['rbo', 'rbo'], ['rbo', 'far']].forEach(function ([t, a]) {
        [true, false, 'true', 'false'].forEach(function (v) {
            assert.strictEqual(run(t, { [a]: v }).code, null, t + '.' + a + '=' + JSON.stringify(v));
        });
        [1, 0, 'yes', 'True', ['true']].forEach(function (v) {
            assert.strictEqual(run(t, { [a]: v }).code, '400-76', t + '.' + a + '=' + JSON.stringify(v));
        });
        const e = run(t, { [a]: '' });
        assert.strictEqual(e.code, null);
        assert.strictEqual(e.body[a], null, t + '.' + a + '="" 는 값 없음(null)');
    });
    assert.strictEqual(run('cnt', { rr: 'yes' }).code, null, 'cnt 는 rr 을 받지 않는다 — 뒤 단계가 거부한다');
});

test('smd dcrp 는 숫자 검사 대상이 아니다 — Release 2 계열은 문자열(application/rdf+xml), 뒤 판은 정수', function () {
    assert.strictEqual(numeric.NUMERIC.indexOf('dcrp'), -1);
    assert.strictEqual(run('smd', { dcrp: 'application/rdf+xml' }).code, null);
});

test('대상 목록 = 응답에서 숫자로 되돌리는 속성 중 클라이언트가 보내는 것', function () {
    // responder.typeCheckAction 의 parseInt 갈래 조건을 소스에서 읽는다
    const src = fs.readFileSync(M('responder.js'), 'utf8');
    const s = src.indexOf("else if (index2 == 'acp'");
    assert.ok(s > 0, 'typeCheckAction 의 숫자 갈래를 못 찾았다');
    const e = src.indexOf(') {', s);
    const names = Array.from(src.slice(s, e).matchAll(/index2 == '([a-zA-Z0-9]+)'/g), (m) => m[1]);
    const lists = [attr_lists.create_m_attr_list, attr_lists.create_opt_attr_list,
                   attr_lists.update_m_attr_list, attr_lists.update_opt_attr_list];
    const settable = names.filter((a) => lists.some((l) => Object.keys(l).some((t) => l[t].indexOf(a) !== -1)));
    assert.deepStrictEqual(numeric.NUMERIC.slice().sort(), settable.sort());
});

test('불리언 대상 = 응답에서 불리언으로 되돌리는 속성 중 클라이언트가 보내는 것', function () {
    const src = fs.readFileSync(M('responder.js'), 'utf8');
    const s = src.indexOf("else if (index2 == 'rr'");
    assert.ok(s > 0, 'typeCheckAction 의 불리언 갈래를 못 찾았다');
    const e = src.indexOf(') {', s);
    const names = Array.from(src.slice(s, e).matchAll(/index2 == '([a-zA-Z0-9]+)'/g), (m) => m[1]);
    const lists = [attr_lists.create_m_attr_list, attr_lists.create_opt_attr_list,
                   attr_lists.update_m_attr_list, attr_lists.update_opt_attr_list];
    const settable = names.filter((a) => lists.some((l) => Object.keys(l).some((t) => l[t].indexOf(a) !== -1)));
    assert.deepStrictEqual(numeric.BOOLEAN.slice().sort(), settable.sort());
    assert.ok(names.indexOf('mtv') !== -1 && settable.indexOf('mtv') === -1, 'grp mtv 는 CSE 가 채운다 — 대상이 아니다');
    numeric.BOOLEAN.forEach(function (a) {
        assert.strictEqual(numeric.NUMERIC.indexOf(a), -1, a + ' 가 숫자 목록에도 있다');
    });
});

test('상한이 저장 컬럼을 넘지 않는다 — 코드가 스키마보다 앞서면 MySQL 이 500 을 낸다', function () {
    const sql = fs.readFileSync(M('db/mobiusdb.sql'), 'utf8');
    const INT_MAX = { int: 4294967295, bigint: 18446744073709551615 };
    numeric.NUMERIC.forEach(function (a) {
        const limit = numeric.LIMIT[a] || numeric.MAX_SAFE;
        const cols = Array.from(sql.matchAll(new RegExp('^\\s+`' + a + '` (\\w+)(?:\\((\\d+)\\))?( unsigned)?', 'gm')));
        if (a === 'mgd' || a === 'btl' || a === 'bts') {
            assert.ok(cols.length >= 1, a + ' 컬럼을 못 찾았다');
        }
        cols.forEach(function (c) {
            const type = c[1];
            if (type === 'varchar') {
                assert.ok(String(limit).length <= Number(c[2]), a + ' 의 상한이 varchar(' + c[2] + ') 를 넘는다');
            }
            else {
                assert.ok(INT_MAX[type], a + ' 의 컬럼 타입 ' + type + ' 을 모른다');
                assert.ok(c[3], a + ' 컬럼이 unsigned 가 아니다 — 0 이상만 받는 근거가 사라진다');
                assert.ok(limit <= INT_MAX[type], a + ' 의 상한이 ' + type + ' unsigned 를 넘는다');
            }
        });
    });
});

test('400-73 은 BAD_REQUEST 이고 문구가 대상 속성을 모두 적는다', function () {
    const r = reason.REASON['400-73'];
    assert.strictEqual(r.code, rsc.RSC.BAD_REQUEST);
    numeric.NUMERIC.forEach(function (a) {
        assert.ok(r.msg.indexOf(a) !== -1, a + ' 가 문구에 없다');
    });
});

test('400-76 은 BAD_REQUEST 이고 문구가 불리언 대상을 모두 적는다', function () {
    const r = reason.REASON['400-76'];
    assert.strictEqual(r.code, rsc.RSC.BAD_REQUEST);
    numeric.BOOLEAN.forEach(function (a) {
        assert.ok(r.msg.indexOf(a) !== -1, a + ' 가 문구에 없다');
    });
});

test('입구가 부른다 — parse_body_format 이 numeric_attrs.check 를 거친다', function () {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('function parse_body_format(');
    const e = src.indexOf('\nfunction check_request_query_rt(', s);
    assert.ok(/numeric_attrs\.check\(prop, body_Obj\[prop\]\)/.test(src.slice(s, e)));
});
