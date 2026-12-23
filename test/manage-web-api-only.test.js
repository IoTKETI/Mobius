'use strict';
// 콘솔 웹은 같은 주소의 /api/ 로만 말한다 — fetch 는 api.ts 한 곳에만 있고, 주소는 모두 /api/ 로 시작하며,
// 소스 어디에도 Mobius 포트(7579)나 절대 주소 리터럴이 없다. 화면이 7579 로 직접 가면 Origin 검사·세션·소유 확인을
// 모두 건너뛰게 되므로 이것이 사용자 경로의 경계다. 회귀 그물이다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'admin', 'web', 'src');

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { return walk(p); }
        return /\.(ts|vue)$/.test(e.name) ? [p] : [];
    });
}

// 주석을 걷는다 — 주석 속 낱말이 검사를 통과시키거나 실패시키지 않게. `://` 는 건드리지 않는다.
function strip_comments(text) {
    return text
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[\s;{}(,])\/\/.*$/gm, '$1');
}

const files = walk(SRC).map((p) => ({ rel: path.relative(SRC, p).replace(/\\/g, '/'), text: strip_comments(fs.readFileSync(p, 'utf8')) }));

test('소스를 읽었다', () => {
    assert.ok(files.length >= 10, 'admin/web/src 파일이 ' + files.length + '개뿐이다');
    assert.ok(files.some((f) => f.rel === 'api.ts'));
});

test('fetch( 는 api.ts 에만 있다', () => {
    const bad = files.filter((f) => f.rel !== 'api.ts' && /\bfetch\s*\(/.test(f.text)).map((f) => f.rel);
    assert.deepStrictEqual(bad, []);
});

test('api.ts 가 부르는 주소 리터럴은 모두 /api/ 로 시작한다', () => {
    const api = files.find((f) => f.rel === 'api.ts').text;
    const re = /\b(fetch|get|post|put|del)\s*(?:<[^>()]*>)?\s*\(\s*(['"`])([^'"`]*)\2?/g;
    let m;
    let n = 0;
    const bad = [];
    while ((m = re.exec(api)) !== null) {
        n++;
        if (m[3].indexOf('/api/') !== 0) { bad.push(m[1] + '(' + m[3] + ')'); }
    }
    assert.ok(n >= 20, '주소 호출을 ' + n + '개만 찾았다 — 정규식이 소스와 어긋났다');
    assert.deepStrictEqual(bad, []);
});

test('소스 어디에도 :7579 · http:// · https:// · ws:// 리터럴이 없다', () => {
    const hits = [];
    files.forEach((f) => {
        [/:7579/, /https?:\/\//, /wss?:\/\//].forEach((re) => { if (re.test(f.text)) { hits.push(f.rel + ' ' + re); } });
    });
    assert.deepStrictEqual(hits, []);
});
