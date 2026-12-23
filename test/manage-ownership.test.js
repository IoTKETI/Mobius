'use strict';
// 소유 확인 — 순수 부분(ancestor_paths · owning_ae)과 실제 SQLite 의 select_ancestor_rows.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const ROOT = path.join(__dirname, '..');
const ownership = require(path.join(ROOT, 'mobius', 'manage', 'ownership.js'));

function lookup(h, row) {
    const r = Object.assign({ ct: '20260101T000000', st: 0, lt: '20260101T000000', et: '20990101T000000', acpi: null, lbl: null }, row);
    return new Promise((resolve, reject) => {
        h.db.execRaw(
            'insert into lookup (pi, ri, ty, ct, st, rn, lt, et, sri) values (' +
            [r.pi, r.ri, r.ty, r.ct, r.st, r.rn, r.lt, r.et, r.sri].map((v) => (v === null || v === undefined ? 'null' : (typeof v === 'number' ? v : "'" + String(v).replace(/'/g, "''") + "'"))).join(',') + ')',
            h.conn, (e) => (e ? reject(new Error(JSON.stringify(e))) : resolve()));
    });
}

function ancestors(h, ri) {
    return new Promise((resolve, reject) => {
        h.db_sql.select_ancestor_rows(h.conn, ri, (e, rows) => (e ? reject(e) : resolve(rows)));
    });
}

test('ancestor_paths — 빗금마다 자른 접두 전부, 자기 포함', () => {
    assert.deepStrictEqual(ownership.ancestor_paths('/Mobius/a/b/c'), ['/Mobius', '/Mobius/a', '/Mobius/a/b', '/Mobius/a/b/c']);
});

test('이름에 빗금이 든 형제 AE 의 자손은 그 형제가 주인이다', async () => {
    const h = await boot({ cse: null });
    try {
        await lookup(h, { pi: '/', ri: '/Mobius', ty: 5, rn: 'Mobius', sri: 'cb1' });
        await lookup(h, { pi: '/Mobius', ri: '/Mobius/a', ty: 2, rn: 'a', sri: 'Sa' });
        await lookup(h, { pi: '/Mobius', ri: '/Mobius/a/b', ty: 2, rn: 'a/b', sri: 'Sab' });
        await lookup(h, { pi: '/Mobius/a/b', ri: '/Mobius/a/b/cnt', ty: 3, rn: 'cnt', sri: 'c1' });
        const rows = await ancestors(h, '/Mobius/a/b/cnt');
        const owner = ownership.owning_ae(rows, '/Mobius/a/b/cnt');
        assert.strictEqual(owner.sri, 'Sab');
    } finally { await h.close(); }
});

test('AE 자신의 주인은 자신', async () => {
    const h = await boot({ cse: null });
    try {
        await lookup(h, { pi: '/', ri: '/Mobius', ty: 5, rn: 'Mobius', sri: 'cb1' });
        await lookup(h, { pi: '/Mobius', ri: '/Mobius/ae1', ty: 2, rn: 'ae1', sri: 'Cae1' });
        const rows = await ancestors(h, '/Mobius/ae1');
        assert.strictEqual(ownership.owning_ae(rows, '/Mobius/ae1').sri, 'Cae1');
    } finally { await h.close(); }
});

test('부모 없는 행은 주인이 없다', async () => {
    const h = await boot({ cse: null });
    try {
        // 부모 행(/Mobius/ghost)이 lookup 에 없다
        await lookup(h, { pi: '/Mobius/ghost', ri: '/Mobius/ghost/cnt', ty: 3, rn: 'cnt', sri: 'c2' });
        const rows = await ancestors(h, '/Mobius/ghost/cnt');
        assert.strictEqual(ownership.owning_ae(rows, '/Mobius/ghost/cnt'), null);
        assert.strictEqual(ownership.owning_ae([], '/x'), null);
    } finally { await h.close(); }
});

test('pi 순환은 단계 수 상한에서 null', () => {
    const rows = [{ ri: '/a', pi: '/b', ty: 3, sri: '1' }, { ri: '/b', pi: '/a', ty: 3, sri: '2' }];
    assert.strictEqual(ownership.owning_ae(rows, '/a'), null);
});
