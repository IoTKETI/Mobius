/**
 * fanOutPoint 의 권한 — 그룹의 macp(membersAccessControlPolicyIDs), 없으면 그룹의 acpi(2026-12-18).
 *
 * TS-0004 7.4.14.2.1~4: "The Group Hosting CSE shall check the authorization of the Originator based on the
 * membersAccessControlPolicyIDs of the parent <group> resource. In the case the membersAccessControlPolicyIDs is
 * not provided, the accessControlPolicyIDs of the parent <group> resource shall be used."
 *
 * run_fanout 은 macp 만 넘겨서, macp 가 없는 그룹은 그룹의 acpi 와 상관없이 기본 정책(생성자 전권)으로
 * 판정했다. 생성자 통과가 있던 동안에는 드러나지 않았고, 지운 날 ATS GMG_004(그룹 acpi 가 그 연산을
 * 막음 → 4103)가 2000 으로 잡았다.
 *
 * 무엇이 이 시험을 깨뜨리나:
 *   - macp 가 비었을 때 acpi 로 떨어지지 않음   → 대체 목록이 [] 다
 *   - macp 가 있는데 acpi 를 봄                  → macp 가 무시된다
 *   - run_fanout 이 대체 목록을 안 씀            → security.check 가 [] 를 받는다
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
global.NOPRINT = 'true';
const fanout = require('../mobius/fanout');

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    assert.ok(s >= 0, 'app.js 에서 ' + name + ' 를 못 찾았다');
    const e = src.indexOf('\nfunction ', s + 10);
    assert.ok(e > s, name + ' 의 끝을 못 찾았다');
    const tmp = path.join(os.tmpdir(), 'mobius-fopt-macp-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

test('macp 가 있으면 macp 다', function () {
    assert.deepStrictEqual(fanout.members_acpi({ macp: ['/Mobius/m'], acpi: ['/Mobius/a'] }), ['/Mobius/m']);
});

test('macp 가 없거나 비었으면 그룹의 acpi 다', function () {
    assert.deepStrictEqual(fanout.members_acpi({ macp: [], acpi: ['/Mobius/a'] }), ['/Mobius/a']);
    assert.deepStrictEqual(fanout.members_acpi({ acpi: ['/Mobius/a'] }), ['/Mobius/a']);
    assert.deepStrictEqual(fanout.members_acpi({ macp: null, acpi: ['/Mobius/a'] }), ['/Mobius/a']);
});

test('둘 다 없으면 빈 목록 — 기본 정책이 정한다', function () {
    assert.deepStrictEqual(fanout.members_acpi({ macp: [], acpi: [] }), []);
    assert.deepStrictEqual(fanout.members_acpi({}), []);
});

// ── run_fanout 이 그 목록으로 권한을 본다 ────────────────────────────────

const run_fanout = app_fn('run_fanout');
global.check_request_query_rt = app_fn('check_request_query_rt');
global.fanout = fanout;
global.usecseid = '/Mobius2';

function asked_list(grp) {
    let asked;
    global.check_grp = (req, res, cb) => cb('1', Object.assign({ ri: '/Mobius/g1', cr: 'Cowner', mid: ['m'] }, grp));
    global.security = { check: (req, res, ty, list, acc, cr, cb) => { asked = list; cb('0'); } };
    const settle = { error: function () {}, done: function () {} };
    const request = { query: { rt: '3' }, headers: {}, targetObject: { 'm2m:grp': { ty: 9, ri: '/Mobius/g1' } } };
    run_fanout(request, {}, settle, '2', false);
    return asked;
}

test('run_fanout — macp 가 없는 그룹은 그룹의 acpi 로 권한을 본다', function () {
    assert.deepStrictEqual(asked_list({ macp: [], acpi: ['/Mobius/acp1'] }), ['/Mobius/acp1']);
    assert.deepStrictEqual(asked_list({ macp: ['/Mobius/m1'], acpi: ['/Mobius/acp1'] }), ['/Mobius/m1']);
});
