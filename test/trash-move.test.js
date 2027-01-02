'use strict';
// 리소스를 휴지통으로 옮긴다 — trash.move(SQLite). 지운 리소스와 그 아래 cin 이 아닌 행의 경로를 트랜잭션 하나로 `~번호` 로 바꾼다.
// cin 은 그 자리에 둔다. MySQL 쪽은 test/mysql/trash.test.js 다.
const test = require('node:test');
const assert = require('node:assert');
const lib = require('./lib/trash_tree');
const p = lib.p;

let env = null, T = null, trash = null;
const move = async (ri, meta) => {
    const row = await T.one('select ri, pi, ty from lookup where ri = ?', [ri]);
    return p((cb) => trash.move(env.conn, row, Object.assign({ fr: 'CAE1' }, meta || {}), cb));
};
const all = async (s, a) => JSON.parse(JSON.stringify(await T.raw(s, a)));

test.before(async () => {
    env = await lib.open_sqlite('trash-move');
    T = lib.tree(env);
    trash = require(lib.M('trash.js'));
    await T.seed();
});
test.after(async () => { await env.close(); });

let st0 = 0;
test('cin 이 아닌 행만 옮긴다 — 경로 · 부모 · sri · aei · 구독의 pi 가 한꺼번에 바뀐다', async () => {
    st0 = Number((await T.one("select st from lookup where ri = '/Mobius'")).st);
    const r = await move('/Mobius/ae1', { fr: 'CAE1', days: 7 });
    assert.deepStrictEqual(r, { tid: 1, n: 6 });                   // ae1 · c1 · deep · s1 · smd · smd 의 구독
    assert.deepStrictEqual(await T.ris("ri = '~1' or ri like '~1/%'"), ['~1', '~1/c1', '~1/c1/cinA/d', '~1/c1/cinA/d/s', '~1/c1/deep', '~1/c1/s1']);
    assert.deepStrictEqual(await T.one("select pi, sri from lookup where ri = '~1'"), { pi: '~', sri: '~1~CAE1' });
    assert.strictEqual((await T.one("select pi from lookup where ri = '~1/c1'")).pi, '~1');
    assert.strictEqual((await T.one("select aei from ae where ri = '~1'")).aei, '~1~CAE1');
    assert.strictEqual((await T.one("select pi from sub where ri = '~1/c1/s1'")).pi, '~1/c1');
    assert.strictEqual(Number((await T.one("select count(*) n from cin where pi = '/Mobius/ae1/c1'")).n), 3);
    assert.strictEqual((await T.ris("pi = '/Mobius/ae1/c1' and ty = 4")).length, 3);
    // 타입 표가 모두 따라왔다 — 짝 없는 행이 없다
    for (const t of ['ae', 'cnt', 'sub', 'smd', 'cin']) {
        assert.deepStrictEqual(await all('select ri from ' + t + ' where ri not in (select ri from lookup)'), [], t);
    }
    assert.deepStrictEqual(await all('pragma foreign_key_check'), []);
});

test('휴지통에 한 줄과 컨테이너마다 한 줄을 적는다', async () => {
    assert.deepStrictEqual(await T.one('select path, pi, ty, fr, state, n from trash'),
        { path: '/Mobius/ae1', pi: '/Mobius', ty: 2, fr: 'CAE1', state: 'kept', n: 6 });
    assert.deepStrictEqual(await T.one("select tid, cni, cbs from trash_cnt where ri = '/Mobius/ae1/c1'"), { tid: 1, cni: 3, cbs: 30 });
    assert.deepStrictEqual(await T.one("select tid, cni, cbs from trash_cnt where ri = '/Mobius/ae1/c1/deep'"), { tid: 1, cni: 0, cbs: 0 });
});

test('이름에 빗금이 든 형제는 그대로다', async () => assert.strictEqual(await T.has('/Mobius/ae1/x'), true));

test('부모의 st 가 1 오른다', async () => {
    assert.strictEqual(Number((await T.one("select st from lookup where ri = '/Mobius'")).st), st0 + 1);
});

test('수퍼유저가 지우면 fr 은 <superuser> 다 — 마스터 키를 표에 적지 않는다', async () => {
    await T.cnt('/Mobius', 'su1');
    await T.cnt('/Mobius', 'su2');
    for (const [name, fr] of [['su1', 'Sroot'], ['su2', '/Sroot']]) {
        const r = await move('/Mobius/' + name, { fr: fr });
        assert.strictEqual((await T.one('select fr from trash where tid = ?', [r.tid])).fr, '<superuser>');
    }
});

test('due 는 dt 에서 days 일 뒤, days 0 이면 dt 와 같다. 안 주면 trashDays 다', async () => {
    const at = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15));
    for (const [name, days, want] of [['d3', 3, 3], ['d0', 0, 0], ['dd', undefined, 7]]) {
        await T.cnt('/Mobius', name);
        const r = await move('/Mobius/' + name, days === undefined ? {} : { days });
        const t = await T.one('select dt, due from trash where tid = ?', [r.tid]);
        assert.match(t.dt, /^\d{8}T\d{6}$/);
        assert.strictEqual(at(t.due) - at(t.dt), want * 86400000, name);
        assert.ok(Math.abs(at(t.dt) - Date.now()) < 5000, t.dt);
    }
});

test('같은 AE 를 다시 만들어 또 지워도 된다 — trash_cnt 는 나중 항목 것만 남는다', async () => {
    await T.ae('/Mobius', 'ae1', 'CAE1');
    await T.cnt('/Mobius/ae1', 'c1');
    await T.cin('/Mobius/ae1/c1', 'cinD', 'abcde');
    const r = await move('/Mobius/ae1');
    assert.strictEqual(r.n, 2);
    assert.strictEqual((await T.one('select sri from lookup where ri = ?', ['~' + r.tid])).sri, '~' + r.tid + '~CAE1');
    assert.deepStrictEqual(await all("select tid, cni, cbs from trash_cnt where ri = '/Mobius/ae1/c1'"), [{ tid: r.tid, cni: 1, cbs: 5 }]);
    assert.ok(await T.has('~1/c1'), '앞 항목의 행은 그대로다');
});

test('대상이 그 사이 없어졌으면 gone 이고 아무것도 적지 않는다', async () => {
    const n = (await all('select tid from trash')).length;
    const r = await p((cb) => trash.move(env.conn, { ri: '/Mobius/none', pi: '/Mobius', ty: 3 }, { fr: 'C' }, cb));
    assert.deepStrictEqual(r, { gone: true });
    assert.strictEqual((await all('select tid from trash')).length, n);
});

test('중간에 실패하면 아무것도 바뀌지 않는다', async () => {
    await T.cnt('/Mobius', 'f1');
    await T.cin('/Mobius/f1', 'i1');
    const before = JSON.stringify([await all('select * from lookup order by ri'), await all('select * from trash'), await all('select * from trash_cnt order by ri')]);
    for (const name of ['replace_trash_cnt', 'insert_trash', 'rename_rows']) {
        const real = env.sql[name];
        env.sql[name] = function () { const cb = arguments[arguments.length - 1]; cb(true, { code: 'TEST', message: name }); };
        try {
            await assert.rejects(move('/Mobius/f1'), new RegExp(name));
        } finally { env.sql[name] = real; }
        assert.strictEqual(JSON.stringify([await all('select * from lookup order by ri'), await all('select * from trash'), await all('select * from trash_cnt order by ri')]), before, name);
    }
});

test('cnt 행이 없는 컨테이너도 trash_cnt 에 cni 0 으로 적는다', async () => {
    await T.cnt('/Mobius', 'half');
    await T.raw("delete from cnt where ri = '/Mobius/half'");
    const r = await move('/Mobius/half');
    assert.deepStrictEqual(await T.one("select tid, cni, cbs from trash_cnt where ri = '/Mobius/half'"), { tid: r.tid, cni: 0, cbs: 0 });
});

test('부모가 없는 리소스도 옮긴다', async () => {
    await T.cnt('/Mobius/nowhere', 'o1');
    const r = await move('/Mobius/nowhere/o1');
    assert.strictEqual(await T.has('~' + r.tid), true);
});

test('이름에 UTF-16 으로 두 칸인 글자가 있어도 앞부분을 정확히 자른다', async () => {
    await T.cnt('/Mobius', '상자😀');
    await T.cnt('/Mobius/상자😀', '안쪽');
    const r = await move('/Mobius/상자😀');
    assert.deepStrictEqual(await T.ris('ri like ?', ['~' + r.tid + '%']), ['~' + r.tid, '~' + r.tid + '/안쪽']);
});

test('한 번에 500개가 넘는 자손도 옮긴다', async () => {
    await T.cnt('/Mobius', 'many');
    await T.raw('begin');
    for (let i = 0; i < 620; i++) { await T.cnt('/Mobius/many', 'k' + i); }
    await T.cnt('/Mobius/many/k619', 'leaf');
    await T.raw('commit');
    const r = await move('/Mobius/many');
    assert.strictEqual(r.n, 622);
    assert.strictEqual(await T.has('~' + r.tid + '/k619/leaf'), true);
    assert.deepStrictEqual(await T.ris("ri like '/Mobius/many%'"), []);
});
