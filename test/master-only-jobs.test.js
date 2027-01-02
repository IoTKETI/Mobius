'use strict';
// 주기 작업 셋(보존 정책 스윕 · 카운터 정합 · 휴지통 비우기)은 **자식 프로세스 하나**에서만 돈다 (요청 흐름 남은 일 §7.4).
//
// 마스터가 그 프로세스를 띄우고(mobius/jobs_child.js), 그 프로세스의 진입점(mobius/jobs_process.js)만
// mobius/periodic_jobs.js 를 읽는다(2026-12-20 — 그전에는 마스터가 직접 돌렸다). 워커에서 돌기 시작하면 워커 수만큼
// 같은 컨테이너를 동시에 정리한다 — 카운터 정합은 트리거가 없는 DB 에서 절대값 덮어쓰기라(test/counter-increment)
// 워커 경쟁 아래서는 틀린 값을 쓴다. 마스터에서 돌면 멈춘 작업을 살리는 데 Mobius 재기동이 필요하다.
//
// 띄운 뒤의 행동(다시 띄우기 · 채널이 닫히면 끝나기 · 굳으면 끝내기)은 test/jobs-process.test.js 가 실물로 본다.

const test = require('node:test');
const assert = require('node:assert');
const sources = require('./lib/sources');

const APP = sources.code('app.js').split('\n');
const JOBS = sources.code('mobius/periodic_jobs.js').split('\n');

function find(lines, re, from, to) {
    const out = [];
    for (let i = from || 0; i < (to || lines.length); i++) { if (re.test(lines[i])) { out.push(i + 1); } }
    return out;
}

// 마스터 블록의 경계 — 같은 들여쓰기의 `if (cluster.isMaster) {` 와 그 짝 `else {`
const M = find(APP, /^    if \(cluster\.isMaster\) \{/)[0];
const W = find(APP, /^    else \{\r?$/, M)[0];

test('마스터 블록이 하나 있고 그 짝 else(워커 블록)가 뒤따른다', () => {
    assert.ok(M > 0 && W > M, 'isMaster 블록 경계를 못 찾았다: ' + M + ', ' + W);
    assert.strictEqual(find(APP, /cluster\.isMaster/).length, 1, 'isMaster 분기가 한 곳이 아니다');
    assert.ok(find(APP, /backstop\.install\('master'\)/, M, W).length === 1, '마스터 블록에 backstop(master) 가 없다');
    assert.ok(find(APP, /backstop\.install\('worker'\)/, W).length === 1, '워커 블록에 backstop(worker) 가 없다');
});

test('주기 작업 프로세스는 마스터 블록의 fork 에서 한 번 띄운다 — CSEBase 생성을 기다리지 않는다', () => {
    const at = find(APP, /jobs_child\.start\(/);
    assert.strictEqual(at.length, 1, 'jobs_child.start 가 한 번이 아니다: ' + at);
    assert.ok(at[0] > M && at[0] < W, at[0] + '행이 마스터 블록 밖이다 [' + M + ', ' + W + ']');
    const fork = find(APP, /^\s+fork: function \(\) \{/, M, W);
    const create_cb = find(APP, /^\s+create_cb: function \(/, M, W);
    assert.deepStrictEqual([fork.length, create_cb.length], [1, 1]);
    // create_cb 안이면 cb.create 의 콜백이 안 올 때 주기 작업이 영영 시작되지 않는다.
    assert.ok(at[0] > fork[0] && at[0] < create_cb[0], 'fork 안이 아니다');
    assert.match(APP.slice(at[0] - 1, at[0] + 2).join('\n'), /'mobius', 'jobs_process\.js'/, '띄우는 것이 주기 작업의 진입점이 아니다');
});

test('주기 작업 모듈은 그 프로세스의 진입점만 읽는다 — 워커도 마스터도 읽지 않는다', () => {
    const uses = (name) => sources.grep(new RegExp("require\\(\\s*['\"][^'\"]*\\b" + name + "(\\.js)?['\"]"), { scope: 'core' })
        .map((h) => h.file);
    assert.deepStrictEqual(uses('periodic_jobs'), ['mobius/jobs_process.js']);
    assert.deepStrictEqual(uses('jobs_child'), ['app.js']);
    assert.deepStrictEqual(uses('jobs_process'), [], '진입점을 require 하면 그 프로세스에서 주기 작업이 돈다');
});

test('스윕과 정합의 setInterval 은 한 번씩이고, start 를 불러야 걸린다', () => {
    const sweep = find(JOBS, /setInterval\(\s*purge_sweep_tick/);
    const recon = find(JOBS, /setInterval\(\s*reconcile_counters/);
    assert.deepStrictEqual([sweep.length, recon.length], [1, 1], 'setInterval 이 한 번씩이 아니다: ' + sweep + ' / ' + recon);
    const start = find(JOBS, /^exports\.start = function/)[0];
    assert.ok(start > 0 && sweep[0] > start && recon[0] > start, 'require 만으로 주기 작업이 걸린다');
});

test('db_sql.purge_sweep / reconcile_cnt_counters 는 각자의 tick 함수 안에서만 불린다', () => {
    function owner(lineNo) {
        let f = '(top)';
        for (let i = 0; i < lineNo; i++) {
            const m = /^function ([A-Za-z_]+)\s*\(/.exec(JOBS[i]);
            if (m) { f = m[1]; }
        }
        return f;
    }
    // 별칭이 무엇이든(db_sql. · require('./sql_action'). · 다른 이름) 메서드 호출 모양으로 본다 —
    // `db_sql\.` 만 보면 다른 별칭으로 부르는 변이가 살아남았다(2026-09-06 변이로 확인).
    assert.deepStrictEqual([...new Set(find(JOBS, /\.purge_sweep\s*\(/).map(owner))], ['purge_sweep_tick']);
    assert.deepStrictEqual([...new Set(find(JOBS, /\.reconcile_cnt_counters\s*\(/).map(owner))], ['reconcile_counters']);
    // 다른 모듈도 부르지 않는다 — 정의와 내부 호출이 있는 sql_action(영역별 파일 포함)만 뺀다
    const elsewhere = sources.grep(/\.(purge_sweep|reconcile_cnt_counters)\s*\(/, { scope: 'core', allow: ['mobius/periodic_jobs.js'].concat(require('./lib/sql_source').files()) });
    assert.deepStrictEqual(elsewhere.map((h) => h.file + ':' + h.line), []);
});

test('휴지통 비우기(trash.purge_tick)는 주기 작업 모듈의 자기 tick 안에서만 부른다 — 두 곳에서 돌면 같은 cin 을 서로 기다린다', () => {
    const at = find(JOBS, /\.purge_tick\s*\(/);
    assert.strictEqual(at.length, 1);
    const fn = find(JOBS, /^function trash_purge_tick\(/)[0];
    assert.ok(fn > 0 && at[0] > fn && find(JOBS, /^function /, fn, at[0]).length === 0, '자기 tick 밖이다');
    const elsewhere = sources.grep(/\.purge_tick\s*\(/, { scope: 'core', allow: ['mobius/periodic_jobs.js'] });
    assert.deepStrictEqual(elsewhere.map((h) => h.file + ':' + h.line), []);
});
