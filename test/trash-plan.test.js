'use strict';
// 휴지통 항목을 되돌릴 때 무엇을 되돌리고, 합치고, 버릴지 정한다(mobius/trash_plan.js) — DB 를 모르는 값 → 값이다.
// 새로 만든 리소스가 있으면 그것을 두고, 비어 있는 경로만 되돌린다.
const test = require('node:test');
const assert = require('node:assert');
const trash_plan = require('../mobius/trash_plan');

const ENTRY = { tid: 7, path: '/Mobius/ae1', pi: '/Mobius', ty: 2 };
// 휴지통: AE · c1 · c1/deep · c1/s1 · c1 의 cinA 아래 semanticDescriptor d 와 그 구독 s
const R = (ri, pi, ty) => ({ ri, pi, ty, sri: '~7~' + ty + '-' + ri.slice(3) });
const ROWS = [R('~7', '~', 2), R('~7/c1', '~7', 3), R('~7/c1/deep', '~7/c1', 3), R('~7/c1/s1', '~7/c1', 23),
    R('~7/c1/cinA/d', '~7/c1/cinA', 24), R('~7/c1/cinA/d/s', '~7/c1/cinA/d', 23)];
const LIVE = (list) => new Map([['/Mobius', { ri: '/Mobius', pi: '', ty: 5, sri: 'Mobius' }]].concat(list.map((x) => [x.ri, x])));
const CIN = { ri: '/Mobius/ae1/c1/cinA', pi: '/Mobius/ae1/c1', ty: 4, sri: '4-A' };
const ALL = ROWS.map((r) => r.ri);
const plan = (live, rows, entry) => {
    const p = trash_plan.plan(entry || ENTRY, rows || ROWS, LIVE(live));
    return p.refuse ? p.refuse : { restore: p.restore.map((r) => r.to), merge: p.merge.map((m) => m.ri), drop: p.drop };
};

test('자리가 모두 비어 있으면 모두 되돌린다', () => {
    const p = trash_plan.plan(ENTRY, ROWS, LIVE([CIN]));
    assert.deepStrictEqual([p.refuse, p.merge, p.drop], [null, [], []]);
    assert.deepStrictEqual(p.restore.map((r) => [r.ri, r.to, r.ty]), [
        ['~7', '/Mobius/ae1', 2], ['~7/c1', '/Mobius/ae1/c1', 3], ['~7/c1/deep', '/Mobius/ae1/c1/deep', 3], ['~7/c1/s1', '/Mobius/ae1/c1/s1', 23],
        ['~7/c1/cinA/d', '/Mobius/ae1/c1/cinA/d', 24], ['~7/c1/cinA/d/s', '/Mobius/ae1/c1/cinA/d/s', 23]]);
});

test('부모가 살아 있는 리소스인 것만 spi 를 그 sri 로 정한다', () => {
    const p = trash_plan.plan(ENTRY, ROWS, LIVE([CIN]));
    assert.deepStrictEqual(p.restore.map((r) => r.spi), ['Mobius', null, null, null, '4-A', null]);
    const q = trash_plan.plan(ENTRY, ROWS, LIVE([{ ri: '/Mobius/ae1', pi: '/Mobius', ty: 2, sri: 'CNEW' }, CIN]));
    assert.deepStrictEqual(q.restore.map((r) => [r.to, r.spi])[0], ['/Mobius/ae1/c1', 'CNEW']);
});

test('부모가 없으면 NO_PARENT', () => {
    assert.strictEqual(trash_plan.plan(ENTRY, ROWS, new Map()).refuse, 'NO_PARENT');
});

test('부모 자리에 그 자식을 둘 수 없는 리소스가 있으면 NO_PARENT', () => {
    const entry = { tid: 7, path: '/Mobius/x/c', pi: '/Mobius/x', ty: 3 };
    const live = [{ ri: '/Mobius/x', pi: '/Mobius', ty: 23, sri: 's' }];       // 구독 아래에는 컨테이너를 둘 수 없다
    assert.strictEqual(plan(live, [R('~7', '~', 3)], entry), 'NO_PARENT');
});

test('대상 자리에 다른 타입이 있으면 TYPE_CHANGED', () => {
    assert.strictEqual(plan([{ ri: '/Mobius/ae1', pi: '/Mobius', ty: 3, sri: 'x' }]), 'TYPE_CHANGED');
});

test('대상 자리에 같은 타입이 있으면 새 것을 두고 비어 있는 하위만 되돌린다', () => {
    assert.deepStrictEqual(plan([{ ri: '/Mobius/ae1', pi: '/Mobius', ty: 2, sri: 'CNEW' }, CIN]),
        { restore: ALL.slice(1).map((r) => r.replace('~7', '/Mobius/ae1')), merge: [], drop: ['~7'] });
});

test('중간 컨테이너만 새로 있으면 그 컨테이너에 합친다', () => {
    const live = [{ ri: '/Mobius/ae1', pi: '/Mobius', ty: 2, sri: 'CNEW' }, { ri: '/Mobius/ae1/c1', pi: '/Mobius/ae1', ty: 3, sri: '3-new' }, CIN];
    const p = trash_plan.plan(ENTRY, ROWS, LIVE(live));
    assert.deepStrictEqual(p.merge, [{ ri: '/Mobius/ae1/c1', sri: '3-new' }]);
    assert.deepStrictEqual(p.drop, ['~7', '~7/c1']);
    assert.deepStrictEqual(p.restore.map((r) => [r.to, r.spi]), [['/Mobius/ae1/c1/deep', '3-new'], ['/Mobius/ae1/c1/s1', '3-new'],
        ['/Mobius/ae1/c1/cinA/d', '4-A'], ['/Mobius/ae1/c1/cinA/d/s', null]]);
});

test('중간 자리에 다른 타입이 있으면 그 아래를 모두 버린다 — cin 아래의 것도', () => {
    const live = [{ ri: '/Mobius/ae1', pi: '/Mobius', ty: 2, sri: 'CNEW' }, { ri: '/Mobius/ae1/c1', pi: '/Mobius/ae1', ty: 23, sri: 's' }, CIN];
    assert.deepStrictEqual(plan(live), { restore: [], merge: [], drop: ALL });
});

test('부모 cin 이 없는 semanticDescriptor 는 그 아래와 함께 버린다', () => {
    assert.deepStrictEqual(plan([]), { restore: ALL.slice(0, 4).map((r) => r.replace('~7', '/Mobius/ae1')), merge: [], drop: ['~7/c1/cinA/d', '~7/c1/cinA/d/s'] });
});

test('이름에 빗금이 든 자식도 pi 를 따라 찾는다', () => {
    const rows = [R('~7', '~', 2), R('~7/a/b', '~7', 3), R('~7/a/b/c', '~7/a/b', 3)];
    assert.deepStrictEqual(plan([{ ri: '/Mobius/ae1/a/b', pi: '/Mobius/ae1', ty: 23, sri: 's' }], rows),
        { restore: ['/Mobius/ae1'], merge: [], drop: ['~7/a/b', '~7/a/b/c'] });
});

test('levels 는 부모가 자식보다 먼저 오게 원래 경로를 단계로 나눈다', () => {
    assert.deepStrictEqual(trash_plan.levels(ENTRY, ROWS), [['/Mobius/ae1'], ['/Mobius/ae1/c1'], ['/Mobius/ae1/c1/deep', '/Mobius/ae1/c1/s1'],
        ['/Mobius/ae1/c1/cinA/d'], ['/Mobius/ae1/c1/cinA/d/s']]);
    // cin 아래에 있어 부모 행이 휴지통에 없는 것 — 그 부모 cin 의 경로
    assert.deepStrictEqual(trash_plan.cin_parents(ENTRY, ROWS), ['/Mobius/ae1/c1/cinA']);
});
