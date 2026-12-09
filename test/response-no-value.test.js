'use strict';
// 응답에서 지우는 것은 "값 없음" 표시뿐이다 — 0 · false · 원소 있는 목록 · 필수 속성의 '' 와 [] 는 값이다.
//
// 저장소는 값이 없는 속성을 '' · '[]' · 'undefined' · '""' 로 적어 두고, 응답 직전에
// responder 의 typeCheckAction 과 resource 의 remove_no_value 가 그것을 지운다. 그 판정이
// 느슨한 `==` 였다. `0 == ''` · `false == ''` · `[] == ''` · `[""] == ''` 가 모두 참이라
// 실제 값까지 지웠다 — 2026-12-08 실측:
//
//   MySQL rcn=4    빈 컨테이너의 cni:0 · cbs:0 · st:0 이 빠졌다(단건 조회에는 나왔다).
//                  SQLite 는 cni·cbs 가 TEXT '0' 이라 남아 두 백엔드 응답이 갈렸다
//   cin con:""     필수 속성인데 응답에 없었다. con:[] 도 그랬다
//   grp mid:[]     필수 속성인데 응답에 없었다
//   lbl:[""]       원소가 하나 있는 목록인데 사라졌다
//
// 판정은 responder.is_no_value 한 곳이다. 필수 속성 표는 생성 검사가 쓰는
// create_m_attr_list(attr_lists.js) 를 그대로 쓴다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const responder = require(M('responder.js'));
const resource = require(M('resource.js'));
const shape = require(M('shape.js'));

const no = responder.is_no_value;

test('is_no_value — null · undefined 는 언제나 값 없음', function () {
    for (const k of ['m2m:cin', 'm2m:cnt', 'hd:bat']) {
        assert.strictEqual(no(k, 'con', null), true);
        assert.strictEqual(no(k, 'con', undefined), true);
    }
});

test('is_no_value — 0 · false · 원소 있는 목록 · 객체는 값이다', function () {
    const VALUES = [0, false, '0', 'false', 'a', [''], ['[]'], ['undefined'], [0], {}, { a: 1 }];
    for (const v of VALUES) {
        assert.strictEqual(no('m2m:cnt', 'lbl', v), false, JSON.stringify(v) + ' 를 값 없음으로 봤다');
        assert.strictEqual(no('m2m:cnt', 'cni', v), false, JSON.stringify(v) + ' 를 값 없음으로 봤다');
    }
});

test('is_no_value — 선택 속성의 저장 표시와 빈 목록은 값 없음', function () {
    for (const v of ['', 'undefined', '[]', '""', []]) {
        assert.strictEqual(no('m2m:cnt', 'lbl', v), true, JSON.stringify(v));
        assert.strictEqual(no('m2m:cnt', 'or', v), true, JSON.stringify(v));
        assert.strictEqual(no('m2m:cin', 'cnf', v), true, JSON.stringify(v));
    }
});

test('is_no_value — 필수 속성의 저장 표시와 빈 목록은 값이다 (create_m_attr_list)', function () {
    for (const v of ['', 'undefined', '[]', '""', []]) {
        assert.strictEqual(no('m2m:cin', 'con', v), false, 'cin con ' + JSON.stringify(v));
        assert.strictEqual(no('m2m:grp', 'mid', v), false, 'grp mid ' + JSON.stringify(v));
    }
    // 루트 키의 접두가 표의 키로 바뀐다 — hd: 는 hd_, mgo 는 mgd 로 고른 이름
    assert.strictEqual(no('hd:bat', 'lvl', ''), false);
    assert.strictEqual(no('m2m:fwr', 'vr', ''), false);
    assert.strictEqual(no('m2m:fcnt', 'cnd', ''), false);
    // 표에 없는 루트 키는 전부 선택으로 본다
    assert.strictEqual(no('m2m:undefined', 'con', ''), true);
    assert.strictEqual(no(undefined, 'con', ''), true);
});

// 응답 직전 정규화 — 단건(rcn=1)·묶음(rcn=4)·알림이 모두 이 함수를 지난다
function normalize(root, attrs) {
    const o = { [root]: JSON.parse(JSON.stringify(attrs)) };
    responder.typeCheckforJson(o);
    return o[root];
}

test('묶음 응답의 숫자 0 이 남는다 — MySQL 이 숫자로 돌려주는 cni · cbs · st', function () {
    const r = normalize('m2m:cnt', { rn: 'z1', ty: 3, cni: 0, cbs: 0, st: 0, mni: 0, mbs: 3153600000, lbl: [], or: '' });
    assert.strictEqual(r.cni, 0);
    assert.strictEqual(r.cbs, 0);
    assert.strictEqual(r.st, 0);
    assert.strictEqual(r.mni, 0);
    assert.ok(!('lbl' in r), '선택 속성의 빈 목록은 빠진다');
    assert.ok(!('or' in r), '선택 속성의 빈 문자열은 빠진다');
});

test('false 와 MySQL 의 0 은 불리언 속성에서 false 로 남는다', function () {
    assert.strictEqual(normalize('m2m:ae', { rr: false }).rr, false);
    assert.strictEqual(normalize('m2m:ae', { rr: 0 }).rr, false);
    assert.strictEqual(normalize('m2m:ae', { rr: 'false' }).rr, false);
});

test('필수 속성의 "" 와 [] 는 나간다 — cin con · grp mid', function () {
    assert.strictEqual(normalize('m2m:cin', { con: '', cs: 0 }).con, '');
    assert.strictEqual(normalize('m2m:cin', { con: '', cs: 0 }).cs, 0);
    assert.deepStrictEqual(normalize('m2m:cin', { con: [] }).con, []);
    assert.deepStrictEqual(normalize('m2m:grp', { mid: [] }).mid, []);
    assert.deepStrictEqual(normalize('m2m:grp', { mid: '[]' }).mid, [], '저장 문자열 그대로 와도 목록으로 나간다');
});

test('원소가 있는 목록은 원소가 빈 문자열이어도 나간다', function () {
    assert.deepStrictEqual(normalize('m2m:cnt', { lbl: [''] }).lbl, ['']);
    assert.deepStrictEqual(normalize('m2m:cnt', { lbl: '[""]' }).lbl, ['']);
});

test('숫자·불리언 필수 속성의 저장 표시는 null 이나 false 로 나가지 않고 빠진다', function () {
    // parseInt('') 는 NaN — JSON 에서 null 이다. '' 는 불리언 변환에서 false 가 된다
    const g = normalize('m2m:grp', { mnm: '', mid: [] });
    assert.ok(!('mnm' in g), 'mnm:"" 가 ' + JSON.stringify(g.mnm) + ' 로 나갔다');
    const b = normalize('hd:bat', { lvl: '' });
    assert.ok(!('lvl' in b), 'lvl:"" 가 ' + JSON.stringify(b.lvl) + ' 로 나갔다');
    const d = normalize('hd:dooLk', { lock: '' });
    assert.ok(!('lock' in d), 'lock:"" 가 ' + JSON.stringify(d.lock) + ' 로 나갔다');
});

test('pi 와 pv 는 비어 있어도 남는다 (그대로 둔 예외)', function () {
    assert.ok('pi' in normalize('m2m:cb', { pi: '' }));
    assert.ok('pv' in normalize('m2m:acp', { pv: '' }));
});

// 단건 조회는 remove_no_value 를 먼저 지난다. 같은 리소스가 단건과 묶음에서 같아야 한다
function single(rootnm, attrs) {
    const request = { headers: { rootnm: rootnm } };
    const obj = { [rootnm]: JSON.parse(JSON.stringify(attrs)) };
    resource.remove_no_value(request, obj);
    const body = shape.single(obj, undefined, responder.typeCheckforJson);
    return body[Object.keys(body)[0]];
}

test('같은 리소스는 단건과 묶음에서 같은 속성으로 나간다', function () {
    const CASES = [
        ['cnt', 'm2m:cnt', { rn: 'z1', ty: 3, cni: 0, cbs: 0, st: 0, lbl: [], or: '', mni: 5 }],
        ['cin', 'm2m:cin', { rn: 'x', ty: 4, con: '', cs: 0, st: 1, cnf: '' }],
        ['cin', 'm2m:cin', { rn: 'x', ty: 4, con: [], cs: 2 }],
        ['grp', 'm2m:grp', { rn: 'g', ty: 9, mid: [], mnm: 5, cnm: 0, lbl: [''] }],
        ['ae', 'm2m:ae', { rn: 'a', ty: 2, rr: false, api: 'N', poa: [] }]
    ];
    for (const [rootnm, key, attrs] of CASES) {
        assert.deepStrictEqual(single(rootnm, attrs), normalize(key, attrs), rootnm + ' ' + JSON.stringify(attrs));
    }
});

test('remove_no_value 는 필수 속성의 "" 를 지우지 않는다 — 판정을 responder 와 같이 쓴다', function () {
    const obj = { cin: { con: '', cnf: '', or: 'undefined' } };
    resource.remove_no_value({ headers: { rootnm: 'cin' } }, obj);
    assert.strictEqual(obj.cin.con, '');
    assert.ok(!('cnf' in obj.cin));
    assert.ok(!('or' in obj.cin));
});
