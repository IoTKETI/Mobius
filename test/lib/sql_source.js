'use strict';
// sql_action 의 소스 글자 — mobius/sql_action.js(모아 내보내기)와 mobius/sql/*.js(영역별 파일).
//
// SQL 을 만드는 함수가 한 파일에서 영역별 파일로 나뉘었다(2026-12-23). 소스 글자를 읽는 시험은 sql_action.js 하나를
// 열지 말고 여기서 읽는다 — 파일 하나만 열면 그 함수가 다른 영역 파일로 옮겨 갔을 때 "없다" 를 조용히 통과한다.
//
//   read()         모든 파일을 이름 순으로 이은 글자(주석 그대로)
//   files()        그 파일들의 저장소 상대 경로(이름 순)
//   file_of(name)  exports.<name> = 으로 그 이름을 정의한 파일의 저장소 상대 경로. 없거나 둘이면 던진다 —
//                  표로 만든 것(BODY_TABLES · BODY_UPDATES · HD_UPDATES 의 키)은 그 꼴로 정의하지 않으므로 못 찾는다

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function files() {
    const dir = path.join(ROOT, 'mobius', 'sql');
    const parts = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => 'mobius/sql/' + f)
        : [];
    return parts.concat(['mobius/sql_action.js']).sort();
}

function text(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function read() {
    return files().map(text).join('\n');
}

function file_of(name) {
    const re = new RegExp('^exports\\.' + name + '\\s*=', 'm');
    const hits = files().filter((f) => re.test(text(f)));
    if (hits.length !== 1) {
        throw new Error('exports.' + name + ' = 을 ' + hits.length + '개 파일에서 찾았다' + (hits.length ? ': ' + hits.join(', ') : ''));
    }
    return hits[0];
}

module.exports = { ROOT, files, read, file_of };
