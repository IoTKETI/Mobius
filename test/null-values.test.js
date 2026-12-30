'use strict';
// 본문의 null 이 워커를 죽이지 않는다.
//
// JSON 은 null 을 실어 나른다. 그것을 "값이 있다" 로 세고 안을 들여다보면 TypeError 가
// 나는데, 그 자리가 db.getConnection 콜백 안이라 잡을 곳이 없다 — 워커가 죽고 빌린
// 커넥션도 돌아오지 않는다. 2026-12-08 에 모든 타입의 속성을 하나씩 null 로 보내
// 실측했더니 요청 한 건으로 워커가 죽는 자리가 열한 곳이었다:
//
//   생성  cin.con · fcnt.cnd                  build_resource 가 필수로 센 뒤 핸들러에서 역참조
//   생성  acp.pv · acp.pvs · sub.enc            app.js 의 parse_body_format 이 모양을 보다 역참조
//   갱신  acp.pv · acp.pvs · sub.enc            같은 자리
//   생성  sub.nu=[null] · grp.mid=[null]        원소를 문자열로 읽다가(url.parse · charAt)
//
// 죽지 않고 망가지던 것도 막는다 — ae.api·rr=null 은 DB 에서 500, acop=null 은 "권한 0"
// 으로 저장된 뒤 그 ACP 가 붙은 리소스에 남이 올 때마다 500 이었다(acp-validate 시험).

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

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));
const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));

// 생성 경로를 실제로 돈다. 필수 속성 검사는 DB 를 부르기 전이라 커넥션이 필요 없다.
function create(rootnm, ty, body) {
    return new Promise(function (resolve) {
        const request = {
            ty: ty, to: '/Mobius/ae/c',
            pc: { [rootnm]: body },
            rootnm: rootnm, fr: 'Ctest',
            targetObject: { 'm2m:cnt': { sri: 'x' } }
        };
        const timer = setTimeout(function () { resolve('콜백 없음'); }, 2000);
        try {
            resource.create(request, function (code) { clearTimeout(timer); resolve(code); });
        }
        catch (e) {
            clearTimeout(timer);
            resolve('던짐: ' + e.message);
        }
    });
}

// create_m_attr_list 의 키 → Content-Type 의 ty. fwr·bat·dvi·dvc·rbo(13)는 ty 해석이 막아
// 여기까지 오지 않지만 검사 자체는 같은 자리라 함께 본다.
const TY = {
    acp: '1', ae: '2', cnt: '3', cin: '4', sub: '23', lcp: '10', grp: '9', nod: '14', smd: '24', mms: '46', csr: '16',
    fwr: '13', bat: '13', dvi: '13', dvc: '13', rbo: '13', fcnt: '28'
};

test('필수 속성을 null 로 보내면 모든 타입에서 400-26 이다 — 던지지 않는다', async function () {
    const lists = global.create_m_attr_list;
    let seen = 0;
    for (const rootnm of Object.keys(lists)) {
        const ty = TY[rootnm] || (rootnm.indexOf('hd_') === 0 ? '28' : null);
        assert.ok(ty, rootnm + ' 의 ty 를 시험이 모른다 — TY 표에 더한다');
        for (const attr of lists[rootnm]) {
            const got = await create(rootnm, ty, { [attr]: null });
            assert.strictEqual(got, '400-26', rootnm + '.' + attr + '=null');
            seen++;
        }
    }
    // cin.con · fcnt.cnd · acp.pv/pvs · ae.api/rr 이 실측에서 죽거나 500 이던 것들이다
    assert.ok(seen >= 40, '필수 속성이 ' + seen + '개뿐이다 — 표를 못 읽었나');
});

test('400-26 은 BAD_REQUEST 이고 필수 속성이라고 말한다', function () {
    assert.strictEqual(reason.REASON['400-26'].code, rsc.RSC.BAD_REQUEST);
    assert.match(reason.REASON['400-26'].msg, /Mandatory/);
});

test('cin 은 con 을 그대로 옮긴다 — xml 시절의 con["$"] 분기가 없다', function () {
    const src = fs.readFileSync(M('cin.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ').split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.ok(src.indexOf("hasOwnProperty('$')") < 0, "con.hasOwnProperty('$') 가 돌아왔다 — con 이 null 이면 여기서 죽었다");
    assert.match(src, /resource_Obj\[rootnm\]\.con = body_Obj\[rootnm\]\.con;/);
});

// ── app.js 의 parse_body_format ─────────────────────────────────────────
//
// app.js 는 require 하면 cluster.fork() 와 listen 이 돈다. has_null_entry 부터
// parse_body_format 끝까지 소스로 떼어 내 parse_to_json 만 대역으로 준다.
const parse_body_format = (function () {
    const text = app_source.span('has_null_entry', 'parse_body_format');
    const tmp = path.join(os.tmpdir(), 'mobius-parse-body-' + process.pid + '.js');
    fs.writeFileSync(tmp,
        'function parse_to_json(request, callback) { callback(\'200\'); }\n' +
        'var numeric_attrs = require(' + JSON.stringify(M('numeric_attrs.js')) + ');\n' +
        'var name_limits = require(' + JSON.stringify(M('name_limits.js')) + ');\n' +
        'var sub_enc = require(' + JSON.stringify(M('sub_enc.js')) + ');\n' +
        'var poa_util = require(' + JSON.stringify(M('poa.js')) + ');\n' +
        text + '\nmodule.exports = parse_body_format;\n', 'utf8');
    try { return require(tmp); }
    finally { fs.unlinkSync(tmp); }
})();

function parse(body, method) {
    let code = '콜백 없음';
    let calls = 0;
    try {
        parse_body_format({ pc: body, method: method || 'POST' }, function (c) { code = c; calls++; });
    }
    catch (e) {
        return '던짐: ' + e.message;
    }
    assert.ok(calls <= 1, '콜백이 ' + calls + '번 불렸다');
    return code;
}

const ok_acr = (rule) => ({ acr: [Object.assign({ acor: ['all'], acop: 63 }, rule)] });

const PARSE = [
    // 최상위가 null — 모양을 볼 것이 없으니 통과시키고 뒤 단계(400-26 · 기본값)가 정한다
    ['enc=null',                  { sub: { enc: null } },                         '200'],
    ['pv=null',                   { acp: { pv: null } },                          '200'],
    ['pvs=null',                  { acp: { pvs: null } },                         '200'],
    ['uds=null',                  { cnt: { uds: null } },                         '200'],
    ['cas=null',                  { cnt: { cas: null } },                         '200'],
    ['lbl=null 은 빈 목록',       { cnt: { lbl: null } },                         '200'],
    // 안쪽이 null
    ['acr=[null]',                { acp: { pv: { acr: [null] } } },               '400-56'],
    ['acco=[null]',               { acp: { pv: ok_acr({ acco: [null] }) } },      '400-56'],
    ['enc.net=[null]',            { sub: { enc: { net: [null] } } },              '400-71'],
    // 목록의 원소가 null
    ['nu=[null]',                 { sub: { nu: [null] } },                        '400-71'],
    ['nu=[null, 주소]',           { sub: { nu: [null, 'http://h/x'] } },          '400-71'],
    ['mid=[null]',                { grp: { mid: [null] } },                       '400-71'],
    ['poa=[null]',                { ae: { poa: [null] } },                        '400-71'],
    ['acpi=[null]',               { cnt: { acpi: [null] } },                      '400-71'],
    ['lbl=[null]',                { cnt: { lbl: [null] } },                       '400-71'],
    ['srv=[null]',                { ae: { srv: [null] } },                        '400-71'],
    ['rels=[null]',               { smd: { rels: [null] } },                      '400-71'],
    // nu · poa · mid 의 원소가 문자열이 아니다 — 주소로 읽다가(url.parse · split) 워커가 죽었다(2026-12-30 실측).
    // nu 는 구독을 만들 때, poa 는 그 AE 로 알림을 보낼 때마다, mid 는 /fopt 를 부를 때다.
    ['nu=[123]',                  { sub: { nu: [123] } },                         '400-77'],
    ['nu=[주소, {}]',             { sub: { nu: ['http://h/x', {}] } },            '400-77'],
    ['nu=[["x"]]',                { sub: { nu: [['x']] } },                       '400-77'],
    ['갱신 nu=[true]',            { sub: { nu: [true] } },                        '400-77', 'PUT'],
    ['ae poa=[123]',              { ae: { poa: [123] } },                         '400-77'],
    ['갱신 ae poa=[{}]',          { ae: { poa: [{}] } },                          '400-77', 'PUT'],
    ['csr poa=[123]',             { csr: { poa: [123] } },                        '400-77'],
    ['mid=[123]',                 { grp: { mid: [123] } },                        '400-77'],
    ['갱신 mid=[["x"]]',          { grp: { mid: [['x']] } },                      '400-77', 'PUT'],
    // 문자열이어도 주소로 읽을 수 없으면(url.parse 가 던진다 · 포트가 65535 를 넘는다) 같은 자리에서 워커가 죽었다
    ['nu=["http://[abc"]',        { sub: { nu: ['http://[abc'] } },               '400-89'],
    ['갱신 nu=["http://[abc"]',   { sub: { nu: ['mqtt://h/t', 'http://[abc'] } }, '400-89', 'PUT'],
    ['ae poa=["http://[abc"]',    { ae: { poa: ['http://[abc'] } },               '400-89'],
    ['csr poa 포트 99999',        { csr: { poa: ['http://h:99999/x'] } },         '400-89'],
    ['갱신 csr poa 포트 99999',   { csr: { poa: ['http://h:99999/x'] } },         '400-89', 'PUT'],
    ['nu 정상 — IPv6 · 포트 · ID', { sub: { nu: ['http://[::1]:80/x', 'mqtt://h:65535/t?ct=json', 'Mobius/ae', '//sp/cse/ae'] } }, '200'],
    ['poa 정상',                  { ae: { poa: ['http://h/x', 'mqtt://h/t'] } },  '200'],
    ['mid 정상',                  { grp: { mid: ['Mobius/ae/c', '3-2026'] } },    '200'],
    // 정상 값은 그대로 통과한다
    ['lbl=[""] 는 원소가 있다',   { cnt: { lbl: [''] } },                         '200'],
    ['nu 정상',                   { sub: { nu: ['http://h/x'], enc: { net: [1] } } }, '200'],
    ['pv 정상',                   { acp: { pv: ok_acr({ acco: [{ actw: ['* * * * * *'] }] }) } }, '200'],
    // 목록 속성 자체가 null — 생성은 400-8, 갱신(PUT)은 '그 속성을 지워라' 라 통과시키고
    // resource.js 의 null_on_update 가 정한다(test/update-null.test.js)
    ['생성 poa=null',             { ae: { poa: null } },                          '400-8'],
    ['갱신 poa=null',             { ae: { poa: null } },                          '200', 'PUT'],
    ['갱신 acpi=null',            { cnt: { acpi: null } },                        '200', 'PUT'],
    ['갱신 mid=null',             { grp: { mid: null } },                         '200', 'PUT'],
    ['갱신 nu=[null] 은 그대로',  { sub: { nu: [null] } },                        '400-71', 'PUT'],
    ['갱신 poa 가 문자열',        { ae: { poa: 'x' } },                           '400-8', 'PUT'],
    // 숫자 속성 — 0 이상의 정수만(test/numeric-attrs.test.js). 빈 문자열은 null 로 넘긴다
    ['mni="abc"',                 { cnt: { mni: 'abc' } },                        '400-73'],
    ['갱신 mni=-5',               { cnt: { mni: '-5' } },                         '400-73', 'PUT'],
    ['mnm=1.5',                   { grp: { mnm: '1.5' } },                        '400-73'],
    ['mni="10"',                  { cnt: { mni: '10' } },                         '200'],
    ['mni=null 은 뒤 단계로',     { cnt: { mni: null } },                         '200'],
    // sub 의 psn·pn·nsp·nec 는 숫자, ln 은 불리언(true · false · "true" · "false")
    ['sub pn="abc"',              { sub: { pn: 'abc' } },                         '400-73'],
    ['갱신 sub nec="x"',          { sub: { nec: 'x' } },                          '400-73', 'PUT'],
    ['sub nsp="2"',               { sub: { nsp: '2' } },                          '200'],
    ['sub ln="yes"',              { sub: { ln: 'yes' } },                         '400-76'],
    ['갱신 sub ln=1',             { sub: { ln: 1 } },                             '400-76', 'PUT'],
    ['sub ln=true',               { sub: { ln: true } },                          '200'],
    ['sub ln="false"',            { sub: { ln: 'false' } },                       '200'],
    // ae·csr rr · cnt disr 도 같은 규칙. ae rr 은 필수라 빈 문자열은 뒤 단계가 400-26 · 400-72 로 낸다
    ['ae rr="yes"',               { ae: { rr: 'yes' } },                          '400-76'],
    ['갱신 ae rr=1',              { ae: { rr: 1 } },                              '400-76', 'PUT'],
    ['ae rr=true',                { ae: { rr: true } },                           '200'],
    ['ae rr="" 는 뒤 단계로',     { ae: { rr: '' } },                             '200'],
    ['csr rr="no"',               { csr: { rr: 'no' } },                          '400-76'],
    ['cnt disr=0',                { cnt: { disr: 0 } },                           '400-76'],
    ['cnt disr="false"',          { cnt: { disr: 'false' } },                     '200'],
    // 저장 폭 — ae nl·csz·srv · csr nl·srv 는 varchar(45). 목록은 JSON 문자열 길이
    ['ae nl 45자',                { ae: { nl: 'n'.repeat(45) } },                 '200'],
    ['ae nl 46자',                { ae: { nl: 'n'.repeat(46) } },                 '400-74'],
    ['갱신 ae csz 셋(57자)',      { ae: { csz: ['application/xml', 'application/json', 'application/cbor'] } }, '400-74', 'PUT'],
    ['ae csz 둘(39자)',           { ae: { csz: ['application/json', 'application/cbor'] } }, '200'],
    ['csr srv 열두 개(51자)',     { csr: { srv: Array.from({ length: 12 }, (_, i) => String(i)) } }, '400-74'],
    ['갱신 ae nl=null 은 뒤 단계로', { ae: { nl: null } },                         '200', 'PUT'],
    ['srv 가 문자열이면 모양이 먼저', { ae: { srv: 'x'.repeat(60) } },              '400-8'],
    // nl 은 문자열 하나(nodeLink), csz 는 문자열 목록이다. 그 밖의 모양을 받아 두면 MySQL 생성이 500
    // (드라이버가 배열을 펼쳐 열 수가 어긋난다), 갱신은 보낸 값을 돌려주고 "[object Object]" 를 저장했다.
    // nl 의 숫자·불리언은 입구(make_short_nametype)가 먼저 문자열로 바꾸므로 객체·배열만 본다.
    ['ae nl=["a","b"]',           { ae: { nl: ['a', 'b'] } },                     '400-77'],
    ['갱신 ae nl={x:1}',          { ae: { nl: { x: 1 } } },                       '400-77', 'PUT'],
    ['csr nl=["z"]',              { csr: { nl: ['z'] } },                         '400-77'],
    ['갱신 csr nl={}',            { csr: { nl: {} } },                            '400-77', 'PUT'],
    ['ae nl="http://n"',          { ae: { nl: 'http://n' } },                     '200'],
    ['ae nl="" 는 값 없음',       { ae: { nl: '' } },                             '200'],
    ['ae csz="application/json"', { ae: { csz: 'application/json' } },           '400-8'],
    ['생성 ae csz=null',          { ae: { csz: null } },                          '400-8'],
    ['갱신 ae csz=null 은 지우기', { ae: { csz: null } },                         '200', 'PUT'],
    ['ae csz=[null]',             { ae: { csz: [null] } },                        '400-71'],
    ['ae csz=[{}]',               { ae: { csz: [{}] } },                          '400-77'],
    ['갱신 ae csz=[1]',           { ae: { csz: [1] } },                           '400-77', 'PUT'],
    ['ae csz=[] 는 빈 목록',      { ae: { csz: [] } },                            '200'],
    // mms(46)의 osd·asd 는 SDP 문자열의 목록(m2m:sessionDescriptions), soi 는 ID 문자열 하나다.
    ['mms osd="v=0"',             { mms: { osd: 'v=0' } },                        '400-8'],
    ['mms osd=["v=0"]',           { mms: { osd: ['v=0'] } },                      '200'],
    ['갱신 mms asd=[1]',          { mms: { asd: [1] } },                          '400-77', 'PUT'],
    ['갱신 mms asd=null 은 지우기', { mms: { asd: null } },                        '200', 'PUT'],
    ['mms osd=[null]',            { mms: { osd: [null] } },                       '400-71'],
    ['mms soi={x:1}',             { mms: { soi: { x: 1 } } },                     '400-77'],
    // 구독 enc — mobius/sub_enc.js(Release 3 맞추기 4단계). net 이 없으면 1 이라 받는다(400-11 은 없다)
    ['enc 에 net 이 없음',        { sub: { enc: {} } },                           '200'],
    ['enc={chty:[4]}',            { sub: { enc: { chty: [4] } } },                '200'],
    ['enc="net"',                 { sub: { enc: 'net' } },                        '400-82'],
    ['enc=[1]',                   { sub: { enc: [1] } },                          '400-82'],
    ['enc.net=3',                 { sub: { enc: { net: 3 } } },                   '400-10'],
    ['enc.net=[9]',               { sub: { enc: { net: [9] } } },                 '400-83'],
    ['enc.cra 형식',              { sub: { enc: { cra: '2026-12-16' } } },        '400-83'],
    ['enc.om',                    { sub: { enc: { om: { ops: 1 } } } },           '501-8'],
    ['갱신 enc.net=[7]',          { sub: { enc: { net: [7] } } },                 '400-84', 'PUT'],
    ['생성 enc.net=[7]',          { sub: { enc: { net: [7] } } },                 '200']
];

PARSE.forEach(function ([label, body, want, method]) {
    test('parse_body_format: ' + label + ' → ' + want, function () {
        assert.strictEqual(parse(body, method), want);
    });
});

test('400-71 은 BAD_REQUEST 다', function () {
    assert.strictEqual(reason.REASON['400-71'].code, rsc.RSC.BAD_REQUEST);
    assert.match(reason.REASON['400-71'].msg, /null/);
});
