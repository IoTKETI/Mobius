'use strict';
// 마이그레이션 032 의 SQLite 쪽 — 휴지통 표 둘과, 옛 DB 의 cin 표에서 외래키 cin_pi 를 떼는 일.
// 컨테이너를 휴지통으로 옮기면 cnt 행의 경로가 바뀌는데, cin_pi(cin.pi → cnt.ri ON DELETE CASCADE)가 있으면 cin 이 막거나 같이 지워진다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');

const mig = require('../migrations/032-trash');
const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'mobius', 'db', 'mobiusdb_sqlite.sql'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-trash-mig-'));

// 032 앞의 cin 표(beaa491 의 스키마 파일 그대로)
const OLD_CIN = `CREATE TABLE cin (
  ri TEXT PRIMARY KEY,
  pi TEXT NOT NULL,
  cr TEXT NOT NULL,
  cnf TEXT NOT NULL,
  cs TEXT NOT NULL,
  "or" TEXT NOT NULL,
  con TEXT NOT NULL,
  -- con 의 타입 한 글자(s · n · b · j). NULL 은 020 전에 만든 행 — mobius/con_value.js
  con_type TEXT,
  -- contentRef(Release 3, 마이그레이션 024) — JSON
  conr TEXT,
  CONSTRAINT cin_ri FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE,
  CONSTRAINT cin_pi FOREIGN KEY (pi) REFERENCES cnt(ri) ON DELETE CASCADE
)`;

const exec = (d, s) => new Promise((res, rej) => d.exec(s, (e) => (e ? rej(e) : res())));
const all = (d, s, a) => new Promise((res, rej) => d.all(s, a || [], (e, r) => (e ? rej(e) : res(r))));
const open = (name) => new sqlite3.Database(path.join(dir, name));
const close = (d) => new Promise((res) => d.close(() => res()));

// 파사드 모양의 대역 — 진짜 드라이버로 보낸다
function ctx_of(d) {
    return {
        backend: 'sqlite', conn: {},
        db: {
            raw: (sql, bindings) => ({ sql, bindings: bindings || [] }),
            run: (q, conn, cb) => {
                if (/^\s*(select|pragma)/i.test(q.sql)) { return d.all(q.sql, q.bindings, (e, r) => (e ? cb(true, e) : cb(null, r))); }
                d.run(q.sql, q.bindings, function (e) { if (e) { return cb(true, e); } cb(null, { affectedRows: this.changes }); });
            }
        }
    };
}
const up = (d) => new Promise((res, rej) => mig.up(ctx_of(d), (e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
const inspect = (d) => new Promise((res, rej) => mig.inspect(ctx_of(d), (e, r) => (e ? rej(new Error('inspect')) : res(r))));

async function insert(d, table, row) {
    const cols = await all(d, 'pragma table_info("' + table + '")');
    const full = {};
    cols.forEach((c) => { if ((c.notnull === 1 || c.pk === 1) && c.dflt_value === null) { full[c.name] = '0'; } });
    Object.assign(full, row);
    const names = Object.keys(full);
    await all(d, 'insert into ' + table + ' (' + names.map((n) => '"' + n + '"').join(',') + ') values (' + names.map(() => '?').join(',') + ')', names.map((n) => full[n]));
}

// 옛 DB — 지금 스키마로 만든 뒤 cin 만 옛 모양으로 바꾸고 표 둘과 이력을 지운다
async function old_db(name) {
    const d = open(name);
    await exec(d, SCHEMA);
    await exec(d, 'drop table cin; ' + OLD_CIN + '; drop table if exists trash; drop table if exists trash_cnt; ' +
        "delete from schema_migrations where id = '032-trash'");
    await exec(d, 'pragma foreign_keys = ON');
    await insert(d, 'lookup', { ri: '/Mobius/c1', pi: '/Mobius', ty: 3, rn: 'c1', sri: '3-c1' });
    await insert(d, 'cnt', { ri: '/Mobius/c1' });
    for (const n of ['i1', 'i2', 'i3']) {
        await insert(d, 'lookup', { ri: '/Mobius/c1/' + n, pi: '/Mobius/c1', ty: 4, rn: n, sri: '4-' + n, cs: 1 });
        await insert(d, 'cin', { ri: '/Mobius/c1/' + n, pi: '/Mobius/c1', cs: '1', con: 'x' });
    }
    return d;
}

test('옛 SQLite DB — up 이 표 둘을 만들고 cin_pi 만 뗀다. cin 행과 cin_ri 는 그대로다', async () => {
    const d = await old_db('old.db');
    try {
        assert.ok(!/^이미/.test(await inspect(d)), '적용 전인데 이미 되었다고 한다');
        await up(d);
        const sql = (await all(d, "select sql from sqlite_master where name = 'cin'"))[0].sql;
        assert.ok(!/cin_pi/.test(sql), sql);
        assert.ok(/CONSTRAINT cin_ri FOREIGN KEY \(ri\) REFERENCES lookup\(ri\) ON DELETE CASCADE/.test(sql), sql);
        assert.strictEqual((await all(d, 'select * from cin')).length, 3);
        assert.deepStrictEqual(await all(d, 'pragma integrity_check'), [{ integrity_check: 'ok' }]);
        const fks = (await all(d, 'pragma foreign_key_list(cin)')).map((r) => r.table);
        assert.deepStrictEqual(fks, ['lookup']);
        for (const t of ['trash', 'trash_cnt']) {
            assert.strictEqual((await all(d, "select count(*) n from sqlite_master where type = 'table' and name = ?", [t]))[0].n, 1, t);
        }
        // 같은 연결에서 바로 효과가 있다 — cnt 행을 지워도 cin 은 남는다
        await all(d, "delete from cnt where ri = '/Mobius/c1'");
        assert.strictEqual((await all(d, 'select * from cin')).length, 3);
        // cin_ri 는 살아 있다 — lookup 행을 지우면 그 cin 이 지워진다
        await all(d, "delete from lookup where ri = '/Mobius/c1/i1'");
        assert.strictEqual((await all(d, 'select * from cin')).length, 2);
        assert.match(await inspect(d), /^이미/);
        await up(d);
        assert.strictEqual((await all(d, 'select * from cin')).length, 2);
    } finally { await close(d); }
});

test('뗀 뒤에는 다른 연결도 새 모양을 본다', async () => {
    const d = await old_db('two.db');
    const other = open('two.db');
    try {
        await exec(other, 'pragma foreign_keys = ON');
        assert.strictEqual((await all(other, 'pragma foreign_key_list(cin)')).length, 2);
        await up(d);
        assert.strictEqual((await all(other, 'pragma foreign_key_list(cin)')).length, 1);
    } finally { await close(other); await close(d); }
});

test('새 SQLite DB 는 스키마 파일이 이미 그 모양이다', async () => {
    const d = open('new.db');
    try {
        await exec(d, SCHEMA);
        assert.match(await inspect(d), /^이미/);
        assert.ok(!/cin_pi/.test((await all(d, "select sql from sqlite_master where name = 'cin'"))[0].sql));
        const cols = async (t) => (await all(d, 'pragma table_info(' + t + ')')).map((r) => r.name);
        assert.deepStrictEqual(await cols('trash'), ['tid', 'path', 'pi', 'ty', 'fr', 'dt', 'due', 'state', 'n']);
        assert.deepStrictEqual(await cols('trash_cnt'), ['ri', 'tid', 'cni', 'cbs']);
    } finally { await close(d); }
});

test('SQLite 의 tid 는 지운 번호를 다시 쓰지 않는다 — 번호가 곧 경로라 겹치면 안 된다', async () => {
    const d = open('tid.db');
    try {
        await exec(d, SCHEMA);
        const ins = "insert into trash (path, pi, ty, fr, dt, due, state, n) values ('/Mobius/a','/Mobius',2,'C','20270102T000000','20270109T000000','kept',1)";
        await all(d, ins);
        await all(d, ins);
        await all(d, 'delete from trash');
        await all(d, ins);
        assert.deepStrictEqual(await all(d, 'select tid from trash'), [{ tid: 3 }]);
    } finally { await close(d); }
});
