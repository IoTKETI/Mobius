'use strict';
// app.js 의 소스 글자 — app.js(기동)와 mobius/http/*.js(요청 처리: 라우트 · 헤더 검사 · 본문 · 대상 · 전달).
//
// 요청 처리 코드가 app.js 에서 mobius/http/ 로 나뉘었다(2026-12-24). 소스 글자를 읽는 시험은 app.js 하나를
// 열지 말고 여기서 읽는다 — 파일 하나만 열면 그 함수가 다른 파일로 옮겨 갔을 때 "없다" 를 조용히 통과한다
// (test/lib/sql_source.js 와 같은 사정).
//
//   read()      app.js 뒤에 mobius/http/*.js 를 이름 순으로 이은 글자(주석 그대로)
//   files()     그 파일들의 저장소 상대 경로(app.js 가 먼저, 나머지는 이름 순)
//   file_of(re) re 가 맞는 파일의 저장소 상대 경로. 없거나 둘 이상이면 던진다
//   fn(name, text_of)
//               최상위 함수 name 의 글자 — 앞의 줄바꿈부터 그 함수를 닫는 0열의 } 까지(그 파일 안에서).
//               text_of(rel) 를 주면 그 글자에서 찾는다(sources.code 처럼 주석을 걷은 것). 못 찾거나 둘이면 던진다.
//               "다음 \nfunction 까지 자르기" 는 그 함수가 파일 끝에 있으면 다음 파일 머리(require 들)까지 딸려 온다
//   span(first, last, text_of)
//               최상위 함수 first 의 시작부터 last 의 끝까지(같은 파일 안). 사이의 다른 문장도 든다

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function files() {
    const dir = path.join(ROOT, 'mobius', 'http');
    const parts = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => 'mobius/http/' + f)
        : [];
    return ['app.js'].concat(parts);
}

function text(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function read() {
    return files().map(text).join('\n');
}

function file_of(re) {
    const hits = files().filter((f) => re.test(text(f)));
    if (hits.length !== 1) {
        throw new Error(re + ' 를 ' + hits.length + '개 파일에서 찾았다' + (hits.length ? ': ' + hits.join(', ') : ''));
    }
    return hits[0];
}

// [{ rel, text, start, end }] — start 는 '\nfunction name(' 의 줄바꿈, end 는 닫는 '}' 줄의 끝(줄바꿈 앞)
function find_fn(name, text_of) {
    const read_one = text_of || text;
    const out = [];
    for (const rel of files()) {
        const t = read_one(rel);
        const head = '\nfunction ' + name + '(';
        let at = t.indexOf(head);
        while (at >= 0) {
            const close = /\n\}[ \t]*(\r?\n|$)/g;
            close.lastIndex = at + head.length;
            const m = close.exec(t);
            if (!m) { throw new Error(rel + ' 의 ' + name + ' 를 닫는 0열 } 를 못 찾았다'); }
            out.push({ rel: rel, text: t, start: at, end: m.index + 2 });
            at = t.indexOf(head, at + 1);
        }
    }
    if (out.length !== 1) {
        throw new Error('function ' + name + '( 를 ' + out.length + '번 찾았다' + (out.length ? ': ' + out.map((o) => o.rel).join(', ') : ''));
    }
    return out[0];
}

function fn(name, text_of) {
    const f = find_fn(name, text_of);
    return f.text.slice(f.start, f.end);
}

function span(first, last, text_of) {
    const a = find_fn(first, text_of);
    const b = find_fn(last, text_of);
    if (a.rel !== b.rel || b.end < a.start) {
        throw new Error(first + ' 부터 ' + last + ' 까지가 한 파일에 차례로 있지 않다: ' + a.rel + ' · ' + b.rel);
    }
    return a.text.slice(a.start, b.end);
}

module.exports = { ROOT, files, read, file_of, fn, span };
