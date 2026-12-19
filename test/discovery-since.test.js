'use strict';
// "이 시각 뒤에 생긴 cin" discovery(fu=1 & ty=4 & cra=…)의 부모 찾기 (2026-12-19).
//
// 배포 discovery 시간의 88.7% 가 이 모양 하나였다 — 한 클라이언트가 AE 26개에 1분마다 묻고 거의 늘 0건을
// 받는다(접근 로그 하루, 2026-12-18). 예전에는 대상 아래 노드를 재귀로 다 모으고(KETI_MUV 2,851개) 그
// 전부를 `pi in (…)` 로 넘겨 부모마다 범위를 하나씩 찾았다. cin 의 부모는 컨테이너뿐이고, 가장 새 cin 이
// cra 보다 오래된 컨테이너에는 답이 없다 — 그래서 문장 하나가 컨테이너마다 가장 새 cin 한 건만 보고
// 새것이 있는 컨테이너만 남긴다.
//
// 이 파일이 지키는 것:
//   1) 답은 재귀로 모았을 때와 **같다** — 고아(부모 행이 없는 리소스)를 빼는 것과 이름에 빗금이 든 리소스까지.
//      시험의 정답은 SQL 이 아니라 트리를 따라 걷는 JS 가 낸다
//   2) 그 모양의 요청만 이 길로 간다 — 깊이 제한(lvl) · la · 다른 타입 · cra 없음은 재귀 그대로다
//   3) 왕복은 많아야 셋이다(부모 · 조상 확인 · 자식). 새것이 없으면 조상을 묻지 않는다

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

const FILE = path.join(os.tmpdir(), 'mobius-since-' + process.pid + '.db');
process.env.MOBIUS_SQLITE_PATH = FILE;
global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//sp.test'; global.uservi = '3';
global.usedb = 'sqlite';
global.lookup_has_cin_attrs = true;

const wipe = () => ['', '-wal', '-shm', '-journal'].forEach((s) => { try { fs.unlinkSync(FILE + s); } catch (e) { /* 없으면 그만 */ } });

let db = null, conn = null, sql = null, adapter = null;
const seen = [];
const ROWS = [];                       // 심은 행 그대로 — 정답은 여기서 낸다

const run = (s, b) => new Promise((res, rej) => db.run(db.raw(s, b || []), conn, (e, r) => (e ? rej(new Error(JSON.stringify(r))) : res(r))));

function add(pi, rn, ty, ct, extra) {
    const row = Object.assign({ pi, ri: pi + '/' + rn, ty, ct, rn, lbl: '[]', cs: ty === 4 ? 1 : null }, extra);
    ROWS.push(row);
    return row.ri;
}
const at = (sec) => '20261219T' + String(Math.floor(sec / 3600)).padStart(2, '0') + String(Math.floor(sec / 60) % 60).padStart(2, '0') + String(sec % 60).padStart(2, '0');

// 되풀이되는 난수 — 실패하면 같은 트리가 다시 나온다
let seed = 20261219;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

function plant() {
    ROWS.push({ pi: '', ri: '/Mobius', ty: 5, ct: at(0), rn: 'Mobius', lbl: '[]', cs: null });
    let serial = 0;
    const cins = (c, n, from) => { for (let i = 0; i < n; i++) { add(c, 'i' + (serial++), 4, at(from + rnd(3000)), { cs: rnd(50), lbl: rnd(4) ? '[]' : '["hot"]' }); } };
    for (let a = 0; a < 6; a++) {
        const ae = add('/Mobius', 'ae' + a, 2, at(1));
        add(ae, 'sub', 23, at(1));
        for (let c = 0; c < 5; c++) {
            const c1 = add(ae, 'c' + c, 3, at(2));
            if (rnd(3)) { cins(c1, 1 + rnd(12), rnd(6000)); }
            for (let d = 0; d < rnd(4); d++) {
                const c2 = add(c1, 'd' + d, 3, at(3));
                if (rnd(3)) { cins(c2, 1 + rnd(8), rnd(6000)); }
                if (!rnd(2)) { cins(add(c2, 'e', 3, at(4)), 3, 4000); }
            }
        }
    }
    // 대상 이름으로 시작하지만 그 아래가 아닌 형제 — '/' 앞뒤 글자('-' · '0')와 숫자 붙은 이름
    ['ae0-x', 'ae00', 'ae0.y'].forEach((n) => cins(add(add('/Mobius', n, 2, at(1)), 'c', 3, at(2)), 4, 5000));
    // 고아 — 부모 행이 없다. 재귀는 닿지 못하므로 답에 나오지 않는다
    cins(add('/Mobius/ae0/gone', 'c', 3, at(2)), 5, 5000);
    cins(add('/Mobius/ae0/gone/c', 'deep', 3, at(2)), 5, 5000);
    cins(add('/Mobius/lost', 'c', 3, at(2)), 5, 5000);
    // 이름에 빗금이 든 AE — 만들 수 있고 배포에 하나 있다. `/Mobius/ae1` 의 자손이 아니라 형제다
    cins(add(add('/Mobius', 'ae1/odd', 2, at(1)), 'c', 3, at(2)), 5, 5000);
    // 이름에 빗금이 든 컨테이너 — 중간 경로 `/Mobius/ae2/x` 라는 행은 없지만 고아가 아니다
    cins(add(add('/Mobius/ae2', 'x/y', 3, at(2)), 'c', 3, at(2)), 5, 5000);
}

// 정답: 대상에서 pi 를 따라 내려간 (cin 아닌) 노드의 자식 가운데 조건에 맞는 것
function oracle(root, q) {
    const kids = new Map();
    ROWS.forEach((r) => { if (!kids.has(r.pi)) { kids.set(r.pi, []); } kids.get(r.pi).push(r); });
    const out = [], todo = [root];
    while (todo.length) {
        (kids.get(todo.pop()) || []).forEach((r) => {
            if (r.ty !== 4) { todo.push(r.ri); }
            if (q.ty && String(r.ty) !== String(q.ty)) { return; }
            if ((q.sza || q.szb) && r.ty !== 4) { return; }
            if (q.sza && !(Number(q.sza) <= r.cs)) { return; }
            if (q.szb && !(r.cs < Number(q.szb))) { return; }
            if (q.cra && !(q.cra <= r.ct)) { return; }
            if (q.crb && !(r.ct < q.crb)) { return; }
            if (q.rn && r.rn !== q.rn) { return; }
            if (q.lbl && r.lbl.indexOf('"' + q.lbl + '"') < 0) { return; }
            out.push(r.ri);
        });
    }
    return out.sort();
}

function search(root, query, lim) {
    return new Promise((resolve, reject) => {
        seen.length = 0;
        const found = {};
        const q = Object.assign({ fu: '1' }, query);
        let calls = 0;
        sql.search_lookup(conn, root, q, lim || 5000, [root], 0, found, 0, 0, '', 0, (code, info) => {
            assert.strictEqual(++calls, 1, '콜백이 두 번 불렸다');
            if (code !== '200') { return reject(new Error(code)); }
            resolve({ ris: Object.keys(found), info, stmts: seen.slice() });
        });
    });
}
const recursive = (stmts) => stmts.some((s) => /with recursive/i.test(s.sql));

test.before(async () => {
    wipe();
    db = require(M('db'));
    const quiet = console.log; console.log = () => {};
    try {
        await new Promise((res, rej) => db.connect((r) => (r === '1' ? res() : rej(new Error('connect ' + r)))));
        conn = await new Promise((res, rej) => db.getConnection((c, x) => (c === '200' ? res(x) : rej(new Error(c)))));
    } finally { console.log = quiet; }
    plant();
    for (let i = 0; i < ROWS.length; i++) {
        const r = ROWS[i];
        await run('insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, "at", aa, sri, spi, cs) values (?, ?, ?, ?, 0, ?, ?, ?, \'[]\', ?, \'[]\', \'[]\', ?, \'\', ?)',
            [r.pi, r.ri, r.ty, r.ct, r.rn, r.ct, '20991231T000000', r.lbl, 's' + i, r.cs]);
    }
    adapter = require(path.join(ROOT, 'mobius', 'db', 'sqlite.js'));
    const real = adapter.execute;
    adapter.execute = function (c, s, b, cb, o) { seen.push({ sql: s, bindings: b }); return real.call(adapter, c, s, b, cb, o); };
    sql = require(M('sql_action.js'));
});
test.after(() => { try { conn.close(); } catch (e) { /* 이미 닫혔다 */ } wipe(); });

const TARGETS = ['/Mobius', '/Mobius/ae0', '/Mobius/ae1', '/Mobius/ae1/odd', '/Mobius/ae2', '/Mobius/ae0/c0', '/Mobius/ae3/c1', '/Mobius/ae2/x/y', '/Mobius/ae4/sub'];
const CRAS = [at(0), at(3000), at(5000), at(6500), at(7900), '20991231T000000'];

test('답이 트리를 걸어 낸 정답과 같다 — 대상 · 시각 · 다른 필터를 섞어서', async () => {
    let nonempty = 0;
    for (const root of TARGETS) {
        for (const cra of CRAS) {
            for (const extra of [{ ty: '4' }, { ty: '4', crb: at(7000) }, { ty: '4', lbl: 'hot' }, { ty: '4', sza: '20' }, { sza: '10', szb: '30' }, { ty: '4', rn: 'i7' }]) {
                const q = Object.assign({ cra }, extra);
                const want = oracle(root, q);
                const got = await search(root, q);
                assert.deepStrictEqual(got.ris.sort(), want, root + ' ' + JSON.stringify(q));
                assert.ok(!recursive(got.stmts), '재귀로 골격을 만들었다: ' + root + ' ' + JSON.stringify(q));
                if (want.length) { nonempty++; }
            }
        }
    }
    assert.ok(nonempty > 60, '답이 있는 조합이 ' + nonempty + '개뿐이다 — 시험이 빈 트리를 보고 있다');
});

test('cra 와 꼭 같은 시각의 cin 도 나온다 — 경계는 포함이다(TS-0004 createdAfter 의 이 CSE 구현)', async () => {
    const cin = ROWS.filter((r) => r.ty === 4 && r.pi === '/Mobius/ae2/x/y/c').sort((a, b) => (a.ct < b.ct ? 1 : -1))[0];
    const got = await search('/Mobius/ae2', { ty: '4', cra: cin.ct });
    assert.ok(got.ris.indexOf(cin.ri) >= 0, '가장 새 cin 의 ct 가 cra 와 같은데 빠졌다');
});

test('lim 과 ofst 로 나눠 받아도 빠지거나 겹치지 않는다', async () => {
    const q = { ty: '4', cra: at(3000) };
    const want = oracle('/Mobius', q);
    assert.ok(want.length > 40, '한 쪽에 다 들어간다: ' + want.length);
    const all = [];
    for (let ofst = 0; ; ofst += 17) {
        const page = await search('/Mobius', Object.assign({ ofst: String(ofst) }, q), 17);
        all.push(...page.ris);
        if (page.ris.length < 17) { break; }
    }
    assert.strictEqual(new Set(all).size, all.length, '겹쳤다');
    assert.deepStrictEqual(all.sort(), want);
});

test('새것이 없으면 문장은 둘이고, 자식 질의의 부모는 대상 하나다', async () => {
    const { ris, stmts } = await search('/Mobius/ae0', { ty: '4', cra: '20991231T000000' });
    assert.strictEqual(ris.length, 0);
    assert.strictEqual(stmts.length, 2, stmts.map((s) => s.sql.slice(0, 80)).join('\n'));
    assert.strictEqual((stmts[1].sql.match(/pi in \(([^)]*)\)/) || [])[1], '?', stmts[1].sql.slice(0, 200));
});

test('자식 질의에는 새 cin 이 있는 컨테이너와 대상만 넘긴다', async () => {
    const cra = at(7000);
    const { stmts } = await search('/Mobius', { ty: '4', cra });
    assert.ok(stmts.length <= 3, '왕복이 ' + stmts.length + '번이다');
    const parents = new Set(oracle('/Mobius', { ty: '4', cra }).map((ri) => ri.slice(0, ri.lastIndexOf('/'))));
    parents.add('/Mobius');
    const child = stmts[stmts.length - 1];
    const n = (child.sql.match(/pi in \(([^)]*)\)/) || [])[1].split(',').length;
    assert.strictEqual(n, parents.size);
});

test('그 밖의 모양은 재귀 그대로다 — lvl · la · 다른 타입 · 타입 없음 · crb 만', async () => {
    const cra = at(3000);
    const shapes = [{ ty: '4', cra, lvl: '2' }, { ty: '4', lvl: '1', la: '3', cra }, { ty: '3', cra }, { cra }, { ty: ['4', '3'], cra }, { ty: '4,3', cra }, { ty: '4', crb: at(5000) }];
    for (const q of shapes) {
        const { stmts } = await search('/Mobius/ae0', q);
        assert.ok(recursive(stmts), '재귀가 아니다: ' + JSON.stringify(q));
    }
});

test('전제: cin 을 자식으로 둘 수 있는 타입은 컨테이너(3) 하나다', () => {
    // 이 길은 lookup 에서 ty = 3 인 행만 부모 후보로 본다. 다른 타입이 cin 을 갖게 되면 여기도 고친다.
    const ct = require(M('child_types.js'));
    const parents = [];
    for (let ty = 0; ty <= 100; ty++) { if (ct.allowed(4, ty)) { parents.push(ty); } }
    assert.deepStrictEqual(parents, [3]);
});
