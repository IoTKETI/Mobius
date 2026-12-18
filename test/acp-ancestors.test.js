'use strict';
// 조상 acpi 탐색을 질의 하나로 (A1, 성능 1단계, 2026-12-18) — sql_action.select_acp_cnt.
//
// 예전에는 부모부터 한 단계씩 `select acpi, ty from lookup where ri = ?` 를 순차로 냈다.
// 배포 실측(12-18, 910초 창)으로 요청당 1.5번이었다. 지금은 조상 경로를 요청 경로에서
// 모두 만들어 where ri in (…) 한 번에 읽고, 같은 규칙을 메모리에서 적용한다.
//
// 판정이 바뀌면 안 된다. 그래서 옛 재귀를 **그대로** 아래 old_walk 로 옮겨 두고,
// 경로 모양(빈 조각 · 끝 빗금 · 비구조 주소 · 없는 조상)과 행 모양(acpi 있음 · 비어 있음 ·
// 깨진 JSON · 컨테이너가 아닌 조상)을 엮어 두 결과(acpi, 찾은 조상)를 대조한다.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const DB = path.join(__dirname, '..', 'mobius', 'db');
global.NOPRINT = 'true';
global.usedb = 'mysql';

const ROWS = {
    '/Mobius':                 { ty: 5, acpi: '[]' },
    '/Mobius/ae':              { ty: 2, acpi: '[]' },
    '/Mobius/ae/c1':           { ty: 3, acpi: '[]' },
    '/Mobius/ae/c1/c2':        { ty: 3, acpi: '["/Mobius/acp1"]' },
    '/Mobius/ae/c1/c2/c3':     { ty: 3, acpi: '[]' },
    '/Mobius/ae/g':            { ty: 9, acpi: '[]' },
    '/Mobius/ae2':             { ty: 2, acpi: '["/Mobius/acpAE","/Mobius/acpB"]' },
    '/Mobius/ae2/c':           { ty: 3, acpi: '[]' },
    '/Mobius/ae2/c/d':         { ty: 3, acpi: '[]' },
    '/Mobius/ae2/c/d/e':       { ty: 3, acpi: '[]' },
    '/Mobius/ae3':             { ty: '2', acpi: '[]' },
    '/Mobius/ae3/c':           { ty: '3', acpi: '{not json' },
    '/Mobius/ae3/c/d':         { ty: '3', acpi: '[]' },
    '/Mobius/ae4/c':           { ty: 3, acpi: '[]' },          // 부모 AE 행이 없다
    '/Mobius/ae5':             { ty: 2, acpi: '[]' },
    '/Mobius/ae5/x':           { ty: 3, acpi: '["/Mobius/acpX"]' }
};

// ── 옛 재귀 그대로 (lite 69573ca 의 sql_action.select_acp_cnt) ─────────────
// 질의 `select acpi, ty from lookup where ri = ?` 를 ROWS 조회로 바꾼 것만 다르다.
function old_walk(loop, uri_arr, callback) {
    var pi = '';
    for (var idx in uri_arr) {
        if (uri_arr.hasOwnProperty(idx)) {
            if (uri_arr[idx] != '') {
                if (idx < uri_arr.length - (loop + 1)) {
                    pi += '/' + uri_arr[idx];
                }
            }
        }
    }
    var results = ROWS[pi] ? [Object.assign({}, ROWS[pi])] : [];
    if (results.length === 0) { callback(null, results); return; }
    try { results[0].acpi = JSON.parse(results[0].acpi); } catch (e) { results[0].acpi = []; }
    if (results[0].acpi.length === 0 && results[0].ty == '3') {
        old_walk(++loop, uri_arr, callback);
        return;
    }
    callback(null, results[0].acpi, pi);
}

// ── 새 함수 — 어댑터를 가로채 ROWS 로 답한다 ───────────────────────────
for (const m of [DB, path.join(DB, 'mysql.js'), path.join(__dirname, '..', 'mobius', 'sql_action.js')]) {
    delete require.cache[require.resolve(m)];
}
const db = require(DB);
const adapter = require(path.join(DB, 'mysql.js'));
const seen = [];
adapter.execute = function (conn, sql, bindings, cb) {
    seen.push({ sql: sql, bindings: bindings });
    const out = bindings.filter((b) => ROWS[b]).map((b) => Object.assign({ ri: b }, ROWS[b]));
    setImmediate(() => cb(null, out));
};
db.connect(function () {});
const sql_action = require(path.join(__dirname, '..', 'mobius', 'sql_action.js'));

const URLS = [
    '/Mobius/ae/c1/cin', '/Mobius/ae/c1/c2/cin', '/Mobius/ae/c1/c2/c3/cin', '/Mobius/ae/c1/c2/c3/c4',
    '/Mobius/ae/c1/c2/c3', '/Mobius/ae/c1', '/Mobius/ae', '/Mobius', '/', '',
    '/Mobius/ae/c1/', '/Mobius/ae/c1/c2/c3/', '/Mobius//ae/c1/cin', '/Mobius/ae//c1/cin', '//Mobius/ae/c1/cin',
    '/Mobius/ae2/c/d/e/cin', '/Mobius/ae2/c/d/cin', '/Mobius/ae2/c', '/Mobius/ae2/c/',
    '/Mobius/ae3/c/d/cin', '/Mobius/ae3/c/cin', '/Mobius/ae4/c/cin', '/Mobius/ae4/c/d/cin',
    '/Mobius/ae5/x/cin', '/Mobius/ae5/x/y/z', '/Mobius/ae/g/sub1', '/Mobius/ae/g/x/sub1',
    '/Mobius/nope/x/y', '/Mobius/4-20261218010203123abc', '/~/Mobius2/4-2026', '/_/sp/Mobius2/ae/c',
    'Mobius/ae/c1/cin'
];

function run_new(loop, uri_arr) {
    return new Promise((resolve) => sql_action.select_acp_cnt({}, loop, uri_arr, (err, acpi, found) => resolve({ err, acpi, found })));
}
function run_old(loop, uri_arr) {
    return new Promise((resolve) => old_walk(loop, uri_arr, (err, acpi, found) => resolve({ err, acpi, found })));
}

test('옛 재귀와 같은 acpi · 같은 조상을 낸다 — 경로 32개 x 시작 단계 3개', async () => {
    let compared = 0;
    for (const u of URLS) {
        for (const loop of [0, 1, 2]) {
            const arr = u.split('/');
            const a = await run_old(loop, arr);
            const b = await run_new(loop, arr);
            assert.deepStrictEqual({ acpi: b.acpi, found: b.found }, { acpi: a.acpi, found: a.found },
                u + ' (loop ' + loop + ')');
            assert.strictEqual(b.err, null);
            compared++;
        }
    }
    assert.strictEqual(compared, URLS.length * 3);
});

test('질의는 하나다 — 조상이 없으면 묻지 않는다', async () => {
    seen.length = 0;
    await run_new(0, '/Mobius/ae2/c/d/e/cin'.split('/'));
    assert.strictEqual(seen.length, 1, '질의가 ' + seen.length + '번이다');
    assert.match(seen[0].sql, /^select `ri`, `acpi`, `ty` from `lookup` where `ri` in \(\?, \?, \?, \?, \?\)$/, seen[0].sql);
    assert.deepStrictEqual(seen[0].bindings,
        ['/Mobius/ae2/c/d/e', '/Mobius/ae2/c/d', '/Mobius/ae2/c', '/Mobius/ae2', '/Mobius']);

    seen.length = 0;
    const r = await run_new(0, '/Mobius'.split('/'));
    assert.strictEqual(seen.length, 0, '조상이 없는데 물었다');
    assert.deepStrictEqual(r.acpi, []);
});

test('같은 경로가 두 번 나오면 한 번만 묻는다', async () => {
    seen.length = 0;
    await run_new(0, '/Mobius//ae/c1/cin'.split('/'));
    const b = seen[0].bindings;
    assert.strictEqual(new Set(b).size, b.length, '중복 바인딩: ' + JSON.stringify(b));
});

test('acpi 가 NULL 인 행은 빈 목록이다 — 옛 재귀는 여기서 던졌다', async () => {
    ROWS['/Mobius/n'] = { ty: 2, acpi: null };
    ROWS['/Mobius/n/c'] = { ty: 3, acpi: null };
    try {
        const r = await run_new(0, '/Mobius/n/c/cin'.split('/'));
        assert.deepStrictEqual({ acpi: r.acpi, found: r.found }, { acpi: [], found: '/Mobius/n' });
    } finally {
        delete ROWS['/Mobius/n'];
        delete ROWS['/Mobius/n/c'];
    }
});

test('DB 오류는 옛 계약대로 (err, message) 로 넘긴다', async () => {
    const orig = adapter.execute;
    adapter.execute = (conn, sql, bindings, cb) => setImmediate(() => cb({ code: 'X', message: 'boom' }, { message: 'boom' }));
    try {
        const r = await run_new(0, '/Mobius/ae/c1/cin'.split('/'));
        assert.ok(r.err, '오류를 넘기지 않았다');
    } finally {
        adapter.execute = orig;
    }
});
