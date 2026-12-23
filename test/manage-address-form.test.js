'use strict';
// 관리 프로세스가 한글·특수문자 이름의 리소스를 7579 로 보낼 때 쓰는 주소 형태('/<sri>')를 7579 의 실제 코드로 확인한다.
// app.js 의 get_target_url 을 그대로 떼어 와(test/address-shortcut.test.js 와 같은 방식) 요청 줄 '/<sri>' 가 어떤 (ri, sri) 질의로
// 바뀌는지 보고, 그 질의를 실제 SQLite 에 던져 이름이 한글인 행이 나오는지 본다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./manage_app_helper');

const ROOT = path.join(__dirname, '..');
const T0 = '20260101T000000';

function app_fn(name) {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const s = src.indexOf('\nfunction ' + name + '(');
    const e = src.indexOf('\nfunction ', s + 10);
    const tmp = path.join(os.tmpdir(), 'mobius-addr-form-' + name + '-' + process.pid + '.js');
    fs.writeFileSync(tmp, src.slice(s, e) + '\nmodule.exports = ' + name + ';\n', 'utf8');
    try { return require(tmp); } finally { fs.unlinkSync(tmp); }
}

test("요청 줄 '/<sri>' 는 비구조 주소로 읽혀 한글 이름의 행을 찾는다", async () => {
    const h = await boot({ cse: null });
    try {
        global.url = require('node:url');
        const get_target_url = app_fn('get_target_url');
        const o = { ae: { pi: '/Mobius', ri: '/Mobius/ae1', ty: 2, ct: T0, st: 0, rn: 'ae1', lt: T0, et: '20990101T000000', acpi: [], lbl: [], at: [], aa: [], sri: 'Cae1', spi: '/Mobius', cr: 'Cae1', or: '', apn: '', api: 'Napp', aei: 'Cae1', poa: [], nl: '', rr: 'true', csz: [], srv: [] } };
        await new Promise((res, rej) => h.db.execRaw("delete from cnt", h.conn, () => h.db.execRaw("delete from ae", h.conn, () => h.db.execRaw("delete from lookup", h.conn, () => res()))));
        await new Promise((res, rej) => h.db_sql.insert_ae(h.conn, o.ae, (e) => (e ? rej(new Error('ae')) : res())));
        const cnt = Object.assign({}, o.ae, { pi: '/Mobius/ae1', ri: '/Mobius/ae1/온도?', ty: 3, rn: '온도?', sri: 'sKo1', mni: '10', mbs: '1000', mia: '0', cni: 0, cbs: 0, li: '', disr: 'false' });
        await new Promise((res, rej) => h.db_sql.insert_cnt(h.conn, cnt, (e) => (e ? rej(new Error('cnt')) : res())));

        const seen = {};
        global.get_resource_from_url = (conn, ri, sri, option) => { seen.ri = ri; seen.sri = sri; seen.option = option; };
        get_target_url({ method: 'DELETE', url: '/sKo1', headers: {}, query: {} }, {}, () => {});
        assert.deepStrictEqual(seen, { ri: '/sKo1', sri: 'sKo1', option: '' });

        const rows = await new Promise((res, rej) => h.db_sql.select_resource_from_url(h.conn, seen.ri, seen.sri, (e, r) => (e ? rej(new Error('q')) : res(r))));
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(rows[0].rn, '온도?');
        assert.strictEqual(rows[0].ri, '/Mobius/ae1/온도?');
    } finally { await h.close(); }
});
