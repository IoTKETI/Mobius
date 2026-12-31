'use strict';
// pv / pvs 쓰기 가드레일.
//
// 잘못된 ACP 는 조용히 저장됐다가 나중에 403 이나 500 으로 나타난다. 그때는
// 어느 값이 문제였는지 알 방법이 없으므로 쓰는 시점에 막는다.
//
// 거부와 경고를 나눈다. 거부는 "이대로 두면 나중에 못 고친다" 인 것들이고,
// 경고는 "의도한 게 맞는지" 인 것들이다. 경고로 거부하면 대원칙("잠글 곳만
// 명시적으로 잠근다")을 어기고 기존 클라이언트를 깨뜨린다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

global.usesuperuser = 'Sponde';
const acp = require('../mobius/acp');

const ok = (acr) => ({ acr: acr });
const rule = (extra) => Object.assign({ acor: ['Cteam'], acop: 63 }, extra || {});

// ── 거부 ──────────────────────────────────────────────────────────────

const DENY = [
    ['객체가 아니다',            'nope',                             '400-56', 'pv'],
    ['배열이다',                 [],                                 '400-56', 'pv'],
    ['null 이다',                null,                               '400-56', 'pv'],
    ['acr 키가 없다 (pv:{})',    {},                                 '400-23', 'pv.acr'],
    ['acr 이 배열이 아니다',      { acr: 'x' },                       '400-12', 'pv.acr'],
    ['규칙이 객체가 아니다',      ok(['x']),                          '400-56', 'pv.acr[0]'],
    ['acop 이 없다',             ok([{ acor: ['C'] }]),              '400-57', 'pv.acr[0].acop'],
    ['acop 이 64 다',            ok([rule({ acop: 64 })]),           '400-57', 'pv.acr[0].acop'],
    ['acop 이 음수다',           ok([rule({ acop: -1 })]),           '400-57', 'pv.acr[0].acop'],
    ['acop 이 소수다',           ok([rule({ acop: 1.5 })]),          '400-57', 'pv.acr[0].acop'],
    ['acop 이 숫자가 아니다',     ok([rule({ acop: 'all' })]),        '400-57', 'pv.acr[0].acop'],
    // Number() 가 0·1 로 읽어 "권한 0/1" 로 통과하던 값들. null 은 저장된 뒤 평가에서
    // null.toString() 으로 500 을 냈다(2026-12-08 실측).
    ['acop 이 null 이다',        ok([rule({ acop: null })]),         '400-57', 'pv.acr[0].acop'],
    ["acop 이 '' 이다",          ok([rule({ acop: '' })]),           '400-57', 'pv.acr[0].acop'],
    ['acop 이 false 다',         ok([rule({ acop: false })]),        '400-57', 'pv.acr[0].acop'],
    ['acop 이 true 다',          ok([rule({ acop: true })]),         '400-57', 'pv.acr[0].acop'],
    ['acop 이 [] 다',            ok([rule({ acop: [] })]),           '400-57', 'pv.acr[0].acop'],
    ['acor 이 배열이 아니다',     ok([rule({ acor: 'C' })]),          '400-13', 'pv.acr[0].acor'],
    ['acor 원소가 숫자다',        ok([rule({ acor: [7] })]),          '400-58', 'pv.acr[0].acor[0]'],
    ['acco 가 배열이 아니다',     ok([rule({ acco: {} })]),           '400-14', 'pv.acr[0].acco'],
    ['actw 가 5자리다',          ok([rule({ acco: [{ actw: ['* * * * *'] }] })]),
                                                                     '400-59', 'pv.acr[0].acco[0].actw[0]'],
    ['actw 가 8자리다',          ok([rule({ acco: [{ actw: ['* * * * * * * *'] }] })]),
                                                                     '400-59', 'pv.acr[0].acco[0].actw[0]'],
    ['actw 의 월이 13 이다',      ok([rule({ acco: [{ actw: ['* * * * 13 * *'] }] })]),
                                                                     '400-59', 'pv.acr[0].acco[0].actw[0]'],
    ['actw 의 범위가 거꾸로다',   ok([rule({ acco: [{ actw: ['* * 20-8 * * * *'] }] })]),
                                                                     '400-59', 'pv.acr[0].acco[0].actw[0]'],
    ['actw 가 배열이 아니다',     ok([rule({ acco: [{ actw: '* * * * * *' }] })]),
                                                                     '400-59', 'pv.acr[0].acco[0].actw'],
    ['acip 에 두 계열이 동시에',  ok([rule({ acco: [{ acip: { ipv4: ['1.2.3.4'], ipv6: ['::1'] } }] })]),
                                                                     '400-60', 'pv.acr[0].acco[0].acip']
].concat(
    // 객체가 아닌 acip 을 받아 두면 평가가 ipv4 도 ipv6 도 못 찾아 "IP 제한 없음" 으로 읽는다 — 잠그려던 ACP 가 열린다.
    ['10.0.0.1', '', ['10.0.0.1'], [], [{ ipv4: ['10.0.0.1'] }], 167772161, 0, true, false, null].map((v) =>
        ['acip 이 객체가 아니다: ' + JSON.stringify(v), ok([rule({ acco: [{ acip: v }] })]),
            '400-90', 'pv.acr[0].acco[0].acip']),
    // 이름이 틀려도 같다 — 평가는 ipv4 · ipv6 만 읽으므로 {"ip": […]} 는 IP 제한이 없는 것이 된다.
    ['{"ip":["10.0.0.1"]}', '{"IPv4":["10.0.0.1"]}', '{"ipv4 ":["10.0.0.1"]}', '{"ipv4":["10.0.0.1"],"ip":["10.0.0.2"]}',
        '{"ipv6":["::1"],"note":"x"}', '{"0":"10.0.0.1"}', '{"__proto__":{"ipv4":["10.0.0.1"]}}'].map((json) =>
        ['acip 에 ipv4 · ipv6 가 아닌 이름이 있다: ' + json, ok([rule({ acco: [{ acip: JSON.parse(json) }] })]),
            '400-90', 'pv.acr[0].acco[0].acip']),
    // ipv4 · ipv6 의 값은 목록이어야 한다. null · '' · false · 0 은 평가가 빈 목록(제한 없음)으로 읽어 모든 주소에 열렸다.
    ['ipv4', 'ipv6'].flatMap((family) =>
        ['10.0.0.1', '::1', '', null, 1, 0, true, false, {}, { a: '10.0.0.1' }].map((v) =>
            ['acip.' + family + ' 가 목록이 아니다: ' + JSON.stringify(v), ok([rule({ acco: [{ acip: { [family]: v } }] })]),
                '400-90', 'pv.acr[0].acco[0].acip.' + family])),
    // 읽을 수 없는 대역은 어느 주소와도 맞지 않는다 — 받아 두면 허용하려던 쪽이 까닭 없이 막힌다.
    [['ipv4', '10.0.0.0/33'], ['ipv4', '10.0.0.0/'], ['ipv4', '10.0.0.0/255.0.0.0'], ['ipv4', '10.0.0/8'], ['ipv4', '2001:db8::/32'],
        ['ipv6', '2001:db8::/129'], ['ipv6', '10.0.0.0/8']].map(([k, v]) =>
        ['acip 의 대역을 읽을 수 없다: ' + k + ' ' + v, ok([rule({ acco: [{ acip: { [k]: ['0.0.0.1', v] } }] })]),
            '400-90', 'pv.acr[0].acco[0].acip.' + k + '[1]']),
    // 규칙과 acco 원소의 이름이 틀리면 평가가 그 조건을 없는 것으로 읽는다 — acro 면 누구에게나, atcw 면 언제나 열린다.
    ['{"acro":["Ca"],"acop":63}', '{"acor":["Ca"],"acop":63,"acoo":[{"acip":{"ipv4":["10.0.0.1"]}}]}',
        '{"acor":["Ca"],"acop":63,"note":"x"}', '{"acor":["Ca"],"ACOP":63}', '{"acor":["Ca"],"acop":63,"__proto__":{}}'].map((json) =>
        ['규칙에 규격에 없는 이름이 있다: ' + json, ok([JSON.parse(json)]), '400-91', 'pv.acr[0]']),
    ['{"acIp":{"ipv4":["10.0.0.1"]}}', '{"atcw":["* * * * * * *"]}', '{"actw":["* * * * * * *"],"ipv4":["10.0.0.1"]}',
        '{"acor":["Ca"]}'].map((json) =>
        ['acco 에 규격에 없는 이름이 있다: ' + json, ok([rule({ acco: [{}, JSON.parse(json)] })]), '400-91', 'pv.acr[0].acco[1]'])
);

DENY.forEach(function ([label, value, code, at]) {
    test('거부: ' + label, function () {
        const r = acp.validate_privileges(value, 'pv');
        assert.strictEqual(r.code, code, label);
        assert.strictEqual(r.path, at, label + ' 의 위치');
    });
});

// ── 통과 ──────────────────────────────────────────────────────────────

// TS-0004 6.3.5.26 m2m:setOfAcrs 의 accessControlRule 은 0..n 이다. ATS SEC_ACP_CRE_003 은 pv 의 빈 acr 을 2001 로,
// SEC_ACP_CRE_004 는 pvs 의 빈 acr 을 4000 으로 본다 — 빈 pvs 면 아무도 그 ACP 를 고칠 수 없게 된다.
// 빈 pv 는 평가에서 규칙 0개라 다음 ACP 로 넘어간다(security.evaluate_acp_rows).
test('pv 의 빈 acr 은 받고, pvs 의 빈 acr 은 400-23 이다', function () {
    const r = acp.validate_privileges(ok([]), 'pv');
    assert.strictEqual(r.code, null);
    const s = acp.validate_privileges(ok([]), 'pvs');
    assert.strictEqual(s.code, '400-23');
    assert.strictEqual(s.path, 'pvs.acr');
});

test('정상 pv 는 경고 없이 통과한다', function () {
    const r = acp.validate_privileges(ok([rule()]), 'pv');
    assert.strictEqual(r.code, null);
    assert.deepStrictEqual(r.warnings, []);
});

test("acop 을 문자열 '63' 으로 줘도 통과한다 — 기존 클라이언트가 그렇게 보낸다", function () {
    const r = acp.validate_privileges(ok([rule({ acop: '63' })]), 'pv');
    assert.strictEqual(r.code, null);
});

test('acor 이 없는 규칙도 통과한다 — 발신자 제한이 없다는 뜻이다', function () {
    const r = acp.validate_privileges(ok([{ acop: 2 }]), 'pv');
    assert.strictEqual(r.code, null);
});

test('acco 가 없거나 비어도 통과한다', function () {
    assert.strictEqual(acp.validate_privileges(ok([rule({ acco: [] })]), 'pv').code, null);
});

test('acip 이 없거나 비었거나(IP 제한 없음) 주소와 대역이 맞으면 통과한다', function () {
    [{}, { acip: {} }, { acip: { ipv4: [] } }, { acip: { ipv6: [] } }, { acip: { ipv4: ['10.0.0.1'] } }, { acip: { ipv6: ['::1'] } },
        { acip: { ipv4: ['10.0.0.0/8', '0.0.0.0/0'] } }, { acip: { ipv6: ['2001:db8::/32', '::/0'] } }].forEach((one) => {
        assert.strictEqual(acp.validate_privileges(ok([rule({ acco: [one] })]), 'pv').code, null, JSON.stringify(one));
    });
});

// TS-0004 표 6.3.5.27-1. acod · acaf · aclr 은 저장하고 돌려주지만 평가하지 않는다.
test('규격에 있는 이름은 모두 통과한다 — 규칙 acor acop acco acod acaf, acco 의 actw acip aclr', function () {
    const r = acp.validate_privileges(ok([{
        acor: ['Cteam'], acop: 63, acaf: false, acod: [{ chty: [4] }],
        acco: [{}, { actw: ['* * * * * * *'], acip: { ipv4: ['10.0.0.1'] }, aclr: { accc: ['KR'] } }]
    }]), 'pv');
    assert.deepStrictEqual([r.code, r.warnings], [null, []]);
});

test("actw 6자리(3.x 가 받던 값)는 통과한다", function () {
    const r = acp.validate_privileges(ok([rule({ acco: [{ actw: ['* * * * * *'] }] })]), 'pv');
    assert.strictEqual(r.code, null);
    assert.deepStrictEqual(r.warnings, []);
});

// m2m:scheduleEntry 는 7자리(연 포함)이고 자리마다 범위·주기·목록을 쓴다(TS-0004 표 7.4.9.1-4).
// ATS SEC_ACP_005·006 이 '* * * * <월> * *' 를 보낸다.
test('actw 7자리 · 범위 · 주기 · 목록은 경고 없이 통과한다', function () {
    const r = acp.validate_privileges(ok([rule({ acco: [{ actw: [
        '* * * * 12 * *', '* 0-5 2,6,10 * * * *', '*/10 * * * * * *', '0-59 0-59 8-20 * * 1-5 2026'
    ] }] })]), 'pv');
    assert.strictEqual(r.code, null);
    assert.deepStrictEqual(r.warnings, []);
});

// ── 경고 (거부하지 않는다) ────────────────────────────────────────────

function warnRules(value, attr) {
    const r = acp.validate_privileges(value, attr || 'pv');
    assert.strictEqual(r.code, null, '경고는 거부하면 안 된다');
    return r.warnings.map((w) => w.rule);
}

test('정규식처럼 보이는 acor 은 경고만 한다', function () {
    // 예전 코드가 발신자를 정규식으로 만들었던 잔재다. 지금은 문자열 등치라
    // 'S.*' 는 아무와도 맞지 않는다. 배포의 유일한 ACP 가 acor:["S"] 다.
    assert.ok(warnRules(ok([rule({ acor: ['S.*'] })])).includes('acor_looks_like_regex'));
    assert.ok(!warnRules(ok([rule({ acor: ['all'] })])).includes('acor_looks_like_regex'));
    assert.ok(!warnRules(ok([rule({ acor: ['*'] })])).includes('acor_looks_like_regex'));
});

test("'/' 로 시작하는 acor 은 경고만 한다", function () {
    assert.ok(warnRules(ok([rule({ acor: ['/Cteam'] })])).includes('acor_not_normalized'));
});

test('초·분이 한 값으로 고정된 actw 는 경고만 한다 — 그 순간에만 열린다', function () {
    assert.ok(warnRules(ok([rule({ acco: [{ actw: ['0 0 * * * *'] }] })])).includes('actw_second_pinned'));
    assert.ok(warnRules(ok([rule({ acco: [{ actw: ['* 0 * * * * *'] }] })])).includes('actw_second_pinned'));
    assert.ok(!warnRules(ok([rule({ acco: [{ actw: ['* * 9 * * *'] }] })])).includes('actw_second_pinned'));
});

test('acop 0 은 경고만 한다', function () {
    assert.ok(warnRules(ok([rule({ acop: 0 })])).includes('acop_zero'));
});

test('pvs 에 관리자가 없으면 경고한다 — 그러면 수퍼유저 말고는 못 고친다', function () {
    // acp 테이블에 cr 컬럼이 없어 생성자로 되돌릴 수도 없다.
    assert.ok(warnRules(ok([rule()]), 'pvs').includes('pvs_no_admin'));
    assert.ok(!warnRules(ok([rule({ acor: ['Cteam', 'Sponde'] })]), 'pvs').includes('pvs_no_admin'));
});

test('pv 에는 관리자 경고를 하지 않는다', function () {
    assert.ok(!warnRules(ok([rule()]), 'pv').includes('pvs_no_admin'));
});

test('거부하면서도 그때까지 모은 경고를 함께 준다', function () {
    const r = acp.validate_privileges(ok([rule({ acop: 0 }), { acor: ['C'] }]), 'pv');
    assert.strictEqual(r.code, '400-57');
    assert.deepStrictEqual(r.warnings.map((w) => w.rule), ['acop_zero']);
});

test('절대 던지지 않는다', function () {
    for (const v of [undefined, null, 0, '', [], { acr: [null] }, { acr: [{ acop: {} }] }]) {
        assert.doesNotThrow(() => acp.validate_privileges(v, 'pv'));
    }
});

// ── 배선 ──────────────────────────────────────────────────────────────

test('build_acp 이 pv 와 pvs 를 검증한다', function () {
    const src = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'acp.js'), 'utf8');
    const m = src.match(/exports\.build_acp = function[\s\S]*?\n\};/);
    assert.ok(m, 'build_acp 를 찾지 못했다');
    assert.ok(/validate_privileges/.test(m[0]), 'build_acp 이 검증을 부르지 않는다');
});

test('UPDATE 경로가 pv 와 pvs 를 검증한다', function () {
    // acp 의 pv/pvs 는 **옵션** 속성이라, mandatory 분기의 pvs 검사에
    // 영영 닿지 않았다(update_m_attr_list.acp 가 []). 옵션 분기에 있어야 한다.
    const src = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'resource.js'), 'utf8');
    const m = src.match(/if \(update_opt_attr_list\[rootnm\]\.includes\(attr\)\)[\s\S]{0,1400}/);
    assert.ok(m, '옵션 분기를 찾지 못했다');
    assert.ok(/attr === 'pv' \|\| attr === 'pvs'/.test(m[0]), 'UPDATE 옵션 분기에 pv/pvs 검증이 없다');
    assert.ok(/validate_privileges/.test(m[0]), 'UPDATE 분기가 검증을 부르지 않는다');
});
