/**
 * 시험 실행기(test/run.js)는 한 번 돌 때마다 임시 폴더를 새로 만들어 시험 프로세스에 넘기고,
 * 시험 프로세스가 모두 끝난 뒤 그 폴더를 통째로 지운다.
 *
 * 시험들이 os.tmpdir() 에 만든 폴더(mkdtemp)와 SQLite 파일을 지우지 않아 `npm test` 한 번에
 * 159개가 남았다(2026-12-24 실측 — 로컬 %TEMP% 에 약 14,000개, 배포 서버 /tmp 에 1,049개).
 * 시험 파일 안에서 지우게 하면 Windows 는 열려 있는 SQLite 파일을 지우지 못한다(프로세스가
 * 끝나기 전에는 핸들이 열려 있다). 그래서 시험 프로세스 밖, 실행기가 지운다.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RUNNER = path.join(__dirname, 'run.js');

// 시험 안에서 시험을 돌린다 — 바깥 실행기가 있으면 이 폴더도 그 실행기의 임시 폴더 안이다.
function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-fixture-'));
    fs.writeFileSync(path.join(dir, 'leak.test.js'), [
        "const fs = require('fs'); const os = require('os'); const path = require('path');",
        "require('node:test')('leak', () => {",
        "  fs.writeFileSync(process.env.RUNNER_REPORT, os.tmpdir());",
        "  fs.mkdtempSync(path.join(os.tmpdir(), 'leak-'));",
        "  fs.writeFileSync(path.join(os.tmpdir(), 'leak.db'), 'x');",
        "  if (process.env.RUNNER_FAIL) { throw new Error('fail on purpose'); }",
        "});",
        ''
    ].join('\n'));
    return dir;
}

function run(dir, extra_env) {
    const report = path.join(dir, 'tmpdir.txt');
    const r = spawnSync(process.execPath, [RUNNER, path.join(dir, 'leak.test.js')], {
        cwd: ROOT,
        env: Object.assign({}, process.env, { RUNNER_REPORT: report }, extra_env || {}),
        encoding: 'utf8'
    });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), seen: fs.readFileSync(report, 'utf8') };
}

test('시험이 임시 폴더에 남긴 폴더와 파일은 실행기가 끝나면 없다', () => {
    const dir = fixture();
    try {
        const r = run(dir);
        assert.strictEqual(r.status, 0, r.out);
        // 시험 프로세스가 본 os.tmpdir() 는 실행기가 만든 새 폴더다 — 부른 쪽의 임시 폴더가 아니다
        assert.notStrictEqual(path.resolve(r.seen), path.resolve(os.tmpdir()));
        assert.strictEqual(path.resolve(path.dirname(r.seen)), path.resolve(os.tmpdir()));
        assert.strictEqual(fs.existsSync(r.seen), false, '실행기의 임시 폴더가 남았다: ' + r.seen);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('시험이 실패하면 실행기도 실패로 끝나고 임시 폴더는 지운다', () => {
    const dir = fixture();
    try {
        const r = run(dir, { RUNNER_FAIL: '1' });
        assert.strictEqual(r.status, 1, r.out);
        assert.strictEqual(fs.existsSync(r.seen), false, '실행기의 임시 폴더가 남았다: ' + r.seen);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('npm test · npm run test:mysql 은 실행기를 거친다', () => {
    const scripts = require('../package.json').scripts;
    assert.match(scripts.test, /^node test\/run\.js /);
    assert.match(scripts['test:mysql'], /^node test\/run\.js /);
});
