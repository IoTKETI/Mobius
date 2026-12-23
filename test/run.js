#!/usr/bin/env node
/**
 * 시험 실행기 — `node --test <인자>` 를 새 임시 폴더 안에서 돌리고, 끝나면 그 폴더를 지운다.
 *
 *   node test/run.js test/*.test.js                 (npm test)
 *   node test/run.js --test-concurrency=1 test/mysql/*.test.js   (npm run test:mysql)
 *
 * 시험들이 os.tmpdir() 에 만든 폴더(mkdtemp)와 SQLite 파일을 지우지 않아 `npm test` 한 번에
 * 159개가 남았다(2026-12-24 실측). 시험 파일 안에서 지우게 하면 Windows 는 아직 열려 있는
 * SQLite 파일을 지우지 못한다. 그래서 시험 프로세스가 모두 끝난 뒤 이 실행기가 지운다.
 *
 * os.tmpdir() 는 Windows 에서 TEMP · TMP, 그 밖에서 TMPDIR 를 읽는다 — 셋 다 새 폴더로 바꾼다.
 * 시험 프로세스와 그들이 띄우는 자식 프로세스가 이 환경을 물려받는다.
 *
 * 글롭은 셸이 아니라 `node --test` 가 푼다(Windows 의 npm 은 cmd.exe 로 돌려 글롭을 풀지 않는다).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const run_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-test-'));
const env = Object.assign({}, process.env, { TEMP: run_dir, TMP: run_dir, TMPDIR: run_dir });
// 시험 안에서 이 실행기를 부르면(test/test-runner-tmp) Node 가 시험 프로세스에 넣는 이 표시가 넘어와,
// 안쪽 `node --test` 가 자기를 자식으로 여기고 파일을 돌리지 않는다. 이 실행기는 언제나 맨 위다.
delete env.NODE_TEST_CONTEXT;

// Ctrl+C 는 같은 콘솔의 시험 프로세스도 받는다. 여기서는 받기만 하고 그들이 끝나기를 기다려
// 임시 폴더를 지운다(리스너가 있으면 Node 가 기본 동작인 즉시 종료를 하지 않는다).
process.on('SIGINT', function () {});
process.on('SIGTERM', function () {});

const r = spawnSync(process.execPath, ['--test'].concat(process.argv.slice(2)), {
    stdio: 'inherit',
    env: env
});

try {
    fs.rmSync(run_dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch (e) {
    // 시험이 띄운 프로세스가 아직 파일을 쥐고 있으면 남는다 — 결과는 바꾸지 않고 알리기만 한다
    console.error('[test/run] 임시 폴더를 지우지 못했다: ' + run_dir + ' (' + e.code + ')');
}

if (r.error) {
    console.error('[test/run] node --test 를 띄우지 못했다: ' + r.error.message);
    process.exit(1);
}
process.exit(r.status === null ? 1 : r.status);
