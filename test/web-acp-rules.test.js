'use strict';
// 화면의 ACP 규칙 편집 — 저장된 pv/pvs 를 편집 규칙으로 읽고(fromPrivileges) 다시 보낼 때(toPrivileges) acor · acop 밖의
// 항목(acco 의 시간 · IP 조건 등)을 그대로 붙인다. 빠뜨리면 관리자 · 사용자가 저장할 때 조건이 사라져 권한이 넓어진다.
// admin/web/src/components/acp_templates.ts 를 Node 의 타입 지우기로 직접 읽는다(Node 22.18+ · 24).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SRC = pathToFileURL(path.join(__dirname, '..', 'admin', 'web', 'src', 'components', 'acp_templates.ts')).href;

test('acco 가 든 규칙은 읽고 되돌려 보내면 acco 가 그대로다 — acor · acop 만 바뀐다', async () => {
    const t = await import(SRC);
    const acco = [{ actw: ['* * 9-18 * * * *'], acip: { ipv4: ['10.0.0.0/8'] } }];
    const stored = { acr: [{ acor: ['Cae1', 'Cme'], acop: 63, acco: acco }, { acor: ['all'], acop: 2 }] };
    const rules = t.fromPrivileges(stored);
    assert.deepStrictEqual(rules.map((r) => [r.acor, r.acop]), [['Cae1, Cme', 63], ['all', 2]]);
    assert.deepStrictEqual(rules[0].extra, { acco: acco });
    assert.strictEqual(rules[1].extra, undefined);

    rules[0].acop = 3;
    rules[0].acor = 'Cae1';
    const out = t.toPrivileges(rules);
    assert.deepStrictEqual(out, { acr: [{ acco: acco, acor: ['Cae1'], acop: 3 }, { acor: ['all'], acop: 2 }] });
});

test('모르는 항목도 그대로 — acor · acop 는 extra 에 들지 않고, 비거나 없는 pv 는 빈 목록', async () => {
    const t = await import(SRC);
    const rules = t.fromPrivileges({ acr: [{ acor: ['x'], acop: '6', zz: 1 }] });
    assert.deepStrictEqual(rules, [{ acor: 'x', acop: 6, extra: { zz: 1 } }]);
    assert.deepStrictEqual(t.toPrivileges(rules), { acr: [{ zz: 1, acor: ['x'], acop: 6 }] });
    assert.deepStrictEqual(t.fromPrivileges(null), []);
    assert.deepStrictEqual(t.fromPrivileges({}), []);
    assert.deepStrictEqual(t.fromPrivileges({ acr: [{}] }), [{ acor: '', acop: 0 }]);
});

test('withAei 는 첫 규칙의 extra 를 지우지 않는다', async () => {
    const t = await import(SRC);
    const rules = t.withAei(t.fromPrivileges({ acr: [{ acor: ['Cme'], acop: 63, acco: [{ actw: ['* * * * * * *'] }] }] }), 'Cae1');
    assert.deepStrictEqual(t.toPrivileges(rules), { acr: [{ acco: [{ actw: ['* * * * * * *'] }], acor: ['Cae1', 'Cme'], acop: 63 }] });
});
