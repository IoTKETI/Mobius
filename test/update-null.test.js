'use strict';
// 갱신에서 null 은 "그 속성을 지워라" 다(oneM2M).
//
// 지운 리소스는 처음부터 그 속성 없이 만든 리소스와 같아야 한다 — resource.js 의
// null_on_update 가 정한다:
//
//   생성 필수 속성(create_m_attr_list)       400-72 — 지울 수 없다
//   cnt 의 mni·mbs                           보존 정책 값(cnt.retention_default)
//   생성 기본값이 있는 속성(attr_defaults.js)  그 값
//   그 밖                                    null 그대로(생성 때도 아무것도 안 채운다)
//
// 2026-12-08 실측 — null 을 그대로 저장하려 했더니 NOT NULL 컬럼(et · apn · or · mni · mbs ·
// mia · li · gn · lou)은 DB 에서 500, 목록 속성은 400-8, 필수 속성(smd dcrp·dsp · nod ni ·
// csr rr · mms asd)은 200 으로 비었고, sub 의 enc 는 200 뒤에 그 구독의 알림이 조용히 끊겼다.
//
// 생성 빌더와 갱신이 같은 기본값 표(attr_defaults.js)를 읽는다 — 두 곳에 따로 적으면 한쪽만
// 바뀌어 어긋난다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const M = (n) => path.join(ROOT, 'mobius', n);

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius'; global.usespid = '//sp.test'; global.uservi = '2a';
global.usecsebaseport = 7579; global.usedb = 'mysql';

// sgn.js 는 require 만으로 sgn_man 을 통해 MQTT 클라이언트를 연다 — 스텁을 먼저 심는다
const smPath = require.resolve(M('sgn_man.js'));
require.cache[smPath] = { id: smPath, filename: smPath, loaded: true, exports: { post: function () {} } };

const resource = require(M('resource.js'));
const attr_defaults = require(M('attr_defaults.js'));
const defaults = require(M('defaults.js'));
const reason = require(M('reason.js'));
const rsc = require(M('rsc.js'));

const null_on_update = resource.null_on_update;

test('400-72 는 BAD_REQUEST 다', function () {
    assert.strictEqual(reason.REASON['400-72'].code, rsc.RSC.BAD_REQUEST);
    assert.match(reason.REASON['400-72'].msg, /mandatory/);
});

test('갱신할 수 있는 모든 속성의 null 은 400-72 · 기본값 · null 중 하나로 정해진다', function () {
    let seen = 0;
    for (const rootnm of Object.keys(global.update_opt_attr_list)) {
        const attrs = global.update_opt_attr_list[rootnm].concat(global.update_m_attr_list[rootnm] || []);
        const mandatory = global.create_m_attr_list[rootnm] || [];
        for (const attr of attrs) {
            const r = null_on_update(rootnm, attr, '/Mobius/ae/c');
            if (mandatory.indexOf(attr) !== -1) {
                assert.deepStrictEqual(r, { code: '400-72' }, rootnm + '.' + attr + ' 는 필수 — 지울 수 없다');
            }
            else if (attr_defaults.has(rootnm, attr)) {
                assert.deepStrictEqual(r, { value: attr_defaults.of(rootnm, attr) }, rootnm + '.' + attr);
            }
            else {
                assert.deepStrictEqual(r, { value: null }, rootnm + '.' + attr);
            }
            seen++;
        }
    }
    assert.ok(seen > 150, '훑은 속성이 ' + seen + '개뿐이다 — 표를 못 읽었다');
});

test('실측에서 깨졌던 자리 — 필수는 400-72, NOT NULL 컬럼은 기본값', function () {
    for (const [rootnm, attr] of [['smd', 'dcrp'], ['smd', 'dsp'], ['nod', 'ni'], ['csr', 'rr'], ['ae', 'rr'],
        ['mms', 'osd'], ['grp', 'mnm'], ['grp', 'mid'], ['sub', 'nu'], ['acp', 'pv'], ['acp', 'pvs'], ['hd_bat', 'lvl']]) {
        assert.deepStrictEqual(null_on_update(rootnm, attr, ''), { code: '400-72' }, rootnm + '.' + attr);
    }
    const v = (rootnm, attr) => null_on_update(rootnm, attr, '/Mobius/ae/c').value;
    assert.strictEqual(v('cnt', 'et'), defaults.DEFAULT_ET);
    assert.strictEqual(v('ae', 'apn'), '');
    assert.strictEqual(v('ae', 'or'), '');
    assert.strictEqual(v('cnt', 'mni'), '3153600000');
    assert.strictEqual(v('cnt', 'mbs'), '3153600000');
    assert.strictEqual(v('cnt', 'mia'), '31536000');
    // li 는 Release 3 에서 갱신 불가(update_np)라 null 이 여기까지 안 온다. 대신 갱신할 수 있게 된 disr —
    // SQLite 의 cnt.disr 는 NOT NULL 이다. sub nfu · nod hcl 도 같이 갱신할 수 있게 됐다(2026-12-15)
    assert.strictEqual(v('cnt', 'disr'), '');
    assert.strictEqual(v('sub', 'nfu'), '');
    assert.strictEqual(v('nod', 'hcl'), '');
    assert.strictEqual(v('grp', 'gn'), '');
    assert.strictEqual(v('lcp', 'lou'), '0');
    assert.deepStrictEqual(v('sub', 'enc'), { net: ['1'] }, 'enc 를 비워 두면 알림이 끊긴다');
    // nct 를 주지 않으면 all attributes(1) — TS-0004 7.4.8.2.1 Recv-6.5 3). 2 였다(2026-12-16 사용자 결정, migrations/025)
    assert.strictEqual(v('sub', 'nct'), '1');
    // exc(expirationCounter)는 선택 속성이고 기본값이 없다 — 주지 않으면 응답에 없다(ATS DMR_UPD_004_SUB_ET_LBL_EXC
    // 가 exc:null 갱신 뒤 없기를 본다). '100' 이었다(2026-12-18)
    assert.strictEqual(v('sub', 'exc'), '');
    assert.deepStrictEqual(v('ae', 'poa'), []);
    assert.deepStrictEqual(v('cnt', 'acpi'), []);
    assert.deepStrictEqual(v('cnt', 'lbl'), []);
});

// mms 의 sst 기본값이 빌더(mms.js)에만 리터럴로 있었다 — sst 없이 만들면 기본값인데 PUT sst:null 은
// NULL 을 저장해 sst 가 응답에서 빠졌다(2026-12-10 두 백엔드 실측). Release 3 로 옮긴 뒤(migrations/023)
// sst 는 1 OFFLINE · 2 ONLINE 이고, asd 는 생성 불가라 빈 목록에서 시작한다. osd 는 생성 필수다.
test('mms 의 sst 를 지우면 생성 기본값 1(OFFLINE), asd 는 빈 목록, osd 는 지울 수 없다', function () {
    const v = (attr) => null_on_update('mms', attr, '/Mobius/ae/m1');
    assert.deepStrictEqual(v('sst'), { value: '1' });
    assert.deepStrictEqual(v('asd'), { value: [] });
    assert.deepStrictEqual(v('osd'), { code: '400-72' }, 'osd 는 필수');
});

test('mms 빌더 — soi·osd 는 받은 대로, asd·sst 는 표의 값으로 채운다', function () {
    const mms = require(M('mms.js'));
    function build(body) {
        const request = { rootnm: 'mms', fr: 'Cm' };
        const resource_Obj = { mms: {} };
        let code = null;
        mms.build_mms(request, resource_Obj, { mms: body }, function (c) { code = c; });
        assert.strictEqual(code, '200');
        return request.resourceObj.mms;
    }
    const d = build({ soi: 's', osd: ['v=0'] });
    assert.strictEqual(d.sst, attr_defaults.of('mms', 'sst'));
    assert.deepStrictEqual(d.asd, attr_defaults.of('mms', 'asd'));
    assert.deepStrictEqual([d.soi, d.osd], ['s', ['v=0']]);
});

test('cnt 의 mni·mbs 는 보존 정책이 먼저다', function () {
    const saved = global.retention_policies;
    // cnt.js 가 규칙을 한 번 컴파일해 둔다 — 새 모듈로 읽어야 이 정책이 걸린다
    const cntPath = require.resolve(M('cnt.js'));
    const cached = require.cache[cntPath];
    delete require.cache[cntPath];
    global.retention_policies = [{ match: 'suffix', value: '/archive', mni: '100', mbs: '2048' }];
    try {
        const cnt = require(M('cnt.js'));
        assert.strictEqual(cnt.retention_default('/Mobius/ae/archive', 'mni'), '100');
        assert.strictEqual(cnt.retention_default('/Mobius/ae/archive', 'mbs'), '2048');
        assert.strictEqual(cnt.retention_default('/Mobius/ae/other', 'mni'), '3153600000');
    }
    finally {
        global.retention_policies = saved;
        require.cache[cntPath] = cached;
    }
});

test('null_on_update 는 cnt 의 mni·mbs 를 보존 정책 함수로 정한다', function () {
    const cnt = require(M('cnt.js'));   // resource.js 가 쥔 것과 같은 모듈 객체
    const orig = cnt.retention_default;
    cnt.retention_default = function (ri, attr) { return 'policy:' + ri + ':' + attr; };
    try {
        assert.strictEqual(null_on_update('cnt', 'mni', '/Mobius/ae/archive').value, 'policy:/Mobius/ae/archive:mni');
        assert.strictEqual(null_on_update('cnt', 'mbs', '/Mobius/ae/archive').value, 'policy:/Mobius/ae/archive:mbs');
    }
    finally { cnt.retention_default = orig; }
});

// 갱신 경로를 실제로 돈다 — DB 쓰기·알림만 대역이다. 본문의 null 이 저장 직전에 무엇이 되는가
// 본문에 mni · mbs 가 있는 cnt 갱신은 숨김 경계를 세우는 트랜잭션(cin_window.freeze) 안에서 쓴다 — 이 파일은 DB 가 없으니
// 쓰기를 그대로 돌리는 대역으로 바꾸고 불린 것만 센다(잠금 · 경계는 test/cin-hide 가 실제 DB 로 본다)
function update(rootnm, ty, target, body) {
    const sql = require(M('sql_action.js'));
    const sgn = require(M('sgn.js'));
    const cin_window = require(M('cin_window.js'));
    const fn = 'update_' + rootnm;
    const saved = { sql: sql[fn], sgn: sgn.check, audit: global.acp_audit, freeze: cin_window.freeze };
    let stored = null;
    const froze = [];
    sql[fn] = function (conn, obj, cb) { stored = JSON.parse(JSON.stringify(obj)); cb(null, {}); };
    sgn.check = function (r, o, n, cb) { cb('200'); };
    cin_window.freeze = function (conn, pi, tgt, act, cb) {
        froze.push(pi);
        act(conn, function (err, res) { return err ? cb(err, res) : cb(null, { hidden: false, res: res }); });
    };
    global.acp_audit = 'off';
    const request = {
        ty: ty, to: target.ri, query: {},
        pc: { [rootnm]: body },
        rootnm: rootnm, fr: global.usesuperuser || 'Sponde',
        targetObject: { [rootnm]: Object.assign({ ty: ty, st: '0', ct: '20260101T000000', cr: 'Ctest' }, target) },
        db_connection: {}
    };
    return new Promise(function (resolve) {
        const timer = setTimeout(function () { finish('콜백 없음'); }, 2000);
        function finish(code, out) {
            clearTimeout(timer);
            sql[fn] = saved.sql; sgn.check = saved.sgn; global.acp_audit = saved.audit; cin_window.freeze = saved.freeze;
            resolve({ code: code, stored: stored, out: out, froze: froze });
        }
        try { resource.update(request, finish); }
        catch (e) { finish('던짐: ' + e.message); }
    });
}

test('갱신 경로 — null 은 저장 직전에 기본값이 된다', async function () {
    const c = await update('cnt', '3', { ri: '/Mobius/ae/c', mni: '5', mbs: '100', mia: '60', li: 'l', or: 'o', et: '20270101T000000', lbl: ['k'] },
        { mni: null, mia: null, or: null, et: null, lbl: null });
    assert.strictEqual(c.code, null, '갱신이 실패했다: ' + c.code);
    assert.strictEqual(c.stored.mni, '3153600000');
    assert.strictEqual(c.stored.mia, '31536000');
    assert.strictEqual(c.stored.or, '');
    assert.strictEqual(c.stored.et, defaults.DEFAULT_ET);
    assert.deepStrictEqual(c.stored.lbl, []);
    assert.strictEqual(c.stored.mbs, '100', '보내지 않은 속성은 그대로다');
    // mni 를 null 로 보내 보존 정책 값으로 되돌려도 한도를 바꾸는 갱신이다 — 숨김 경계를 세운다
    assert.deepStrictEqual(c.froze, ['/Mobius/ae/c'], 'mni 가 null 인 갱신이 경계를 세우지 않았다');

    const s = await update('sub', '23', { ri: '/Mobius/ae/c/s', nu: ['http://h/x'], enc: { net: ['3'] }, nct: '3' },
        { enc: null, nct: null });
    assert.strictEqual(s.code, null, '갱신이 실패했다: ' + s.code);
    assert.deepStrictEqual(s.stored.enc, { net: ['1'] }, 'enc 를 비워 두면 그 구독의 알림이 끊긴다');
    assert.strictEqual(s.stored.nct, '1');
});

test('갱신 경로 — 필수 속성의 null 은 저장 전에 400-72 다', async function () {
    const g = await update('grp', '9', { ri: '/Mobius/ae/g', mnm: '3', mid: ['/Mobius/ae/c'] }, { mnm: null });
    assert.strictEqual(g.code, '400-72');
    assert.strictEqual(g.stored, null, '거절했는데 저장했다');
    const n = await update('sub', '23', { ri: '/Mobius/ae/c/s', nu: ['http://h/x'] }, { nu: null });
    assert.strictEqual(n.code, '400-72', 'nu 의 null 이 길이 검사에서 던지지 않고 거절된다');
});

test('기본값은 새 사본이다 — 한 리소스를 고쳐도 다른 리소스의 기본값이 안 바뀐다', function () {
    const a = attr_defaults.of('sub', 'enc');
    a.net.push('3');
    assert.deepStrictEqual(attr_defaults.of('sub', 'enc'), { net: ['1'] });
    const p = attr_defaults.of('ae', 'poa');
    p.push('x');
    assert.deepStrictEqual(attr_defaults.of('ae', 'poa'), []);
});

test('기본값 표에는 갱신으로 지울 수 있는 선택 속성만 있다', function () {
    const bad = [];
    for (const rootnm of Object.keys(attr_defaults.BY_TYPE)) {
        const opt = global.update_opt_attr_list[rootnm];
        const mandatory = global.create_m_attr_list[rootnm] || [];
        if (!opt) { bad.push(rootnm + ' 는 갱신 속성표가 없다'); continue; }
        for (const attr of Object.keys(attr_defaults.BY_TYPE[rootnm])) {
            if (opt.indexOf(attr) === -1) { bad.push(rootnm + '.' + attr + ' 는 갱신할 수 없다'); }
            if (mandatory.indexOf(attr) !== -1) { bad.push(rootnm + '.' + attr + ' 는 필수다'); }
        }
    }
    for (const attr of Object.keys(attr_defaults.COMMON)) {
        const any = Object.keys(global.update_opt_attr_list).some((t) => global.update_opt_attr_list[t].indexOf(attr) !== -1);
        if (!any) { bad.push('공통 ' + attr + ' 를 갱신하는 타입이 없다'); }
    }
    assert.deepStrictEqual(bad, []);
});

// 생성 빌더가 같은 표를 읽는지 — 기본값 리터럴이 빌더에 다시 적히면 표와 어긋난다
test('생성 빌더는 기본값을 표에서 읽는다', function () {
    const FILE = { ae: 'ae.js', csr: 'csr.js', cnt: 'cnt.js', grp: 'grp.js', lcp: 'lcp.js', nod: 'nod.js',
        smd: 'smd.js', sub: 'sub.js', fwr: 'mgo.js', bat: 'mgo.js', dvi: 'mgo.js', dvc: 'mgo.js', rbo: 'mgo.js',
        mms: 'mms.js' };
    // 표에 타입을 더했는데 여기 파일을 안 적으면 아래 readFileSync 가 undefined 로 던진다 — 먼저 알린다
    for (const rootnm of Object.keys(attr_defaults.BY_TYPE)) {
        assert.ok(FILE[rootnm], rootnm + ' 의 빌더 파일을 이 표에 적어야 한다');
    }
    // 표에 없는 빌더도 기본값 리터럴을 두면 안 된다 — mms.js 가 그랬다(sst 'OFFLINE')
    assert.ok(attr_defaults.BY_TYPE.mms, 'mms 의 기본값(asd·sst)이 표에 없다');
    const bad = [];
    for (const rootnm of Object.keys(attr_defaults.BY_TYPE)) {
        const src = fs.readFileSync(M(FILE[rootnm]), 'utf8');
        for (const attr of Object.keys(attr_defaults.BY_TYPE[rootnm])) {
            if (rootnm === 'cnt' && (attr === 'mni' || attr === 'mbs')) {
                if (src.indexOf("retention_default(resource_Obj[rootnm].ri, '" + attr + "')") === -1) {
                    bad.push('cnt.js 가 ' + attr + ' 를 retention_default 로 안 채운다');
                }
                continue;
            }
            // nct 의 기본값은 enc 의 net 에 달려 있다(net 6 은 4, 7 은 2) — sub_enc.default_nct 가 그 밖을 표에서 읽는다
            if (rootnm === 'sub' && attr === 'nct') {
                if (src.indexOf('sub_enc.default_nct(') === -1 ||
                    fs.readFileSync(M('sub_enc.js'), 'utf8').indexOf("attr_defaults.of('sub', 'nct')") === -1) {
                    bad.push('sub.js 가 nct 를 sub_enc.default_nct 로 안 채운다');
                }
                continue;
            }
            const reads = src.indexOf("attr_defaults.of('" + rootnm + "', '" + attr + "')") !== -1 ||
                src.indexOf("attr_defaults.of(rootnm, '" + attr + "')") !== -1;
            if (!reads) { bad.push(FILE[rootnm] + ' 가 ' + rootnm + '.' + attr + ' 를 표에서 안 읽는다'); }
        }
    }
    const res = fs.readFileSync(M('resource.js'), 'utf8');
    for (const attr of ['acpi', 'lbl', 'at', 'aa']) {
        if (res.indexOf("attr_defaults.of(rootnm, '" + attr + "')") === -1) {
            bad.push('resource.js 가 공통 ' + attr + ' 를 표에서 안 읽는다');
        }
    }
    assert.deepStrictEqual(bad, []);
});

// 거꾸로 — 빌더가 이름으로 읽는 칸이 표에 있어야 한다. 없으면 undefined 가 저장된다
// (mgo.js 의 fwr uds 를 옮길 때 실제로 그랬다)
test('빌더가 읽는 기본값은 모두 표에 있다', function () {
    const bad = [];
    // mobius/sql 은 sql_action 의 영역 파일이다(2026-12-23)
    const mobius_js = fs.readdirSync(path.join(ROOT, 'mobius')).filter((n) => n.endsWith('.js'))
        .concat(fs.readdirSync(path.join(ROOT, 'mobius', 'sql')).filter((n) => n.endsWith('.js')).map((n) => 'sql/' + n));
    for (const f of mobius_js) {
        const src = fs.readFileSync(M(f), 'utf8');
        const re = /attr_defaults\.of\('([A-Za-z_]+)', '([A-Za-z]+)'\)/g;
        let m;
        while ((m = re.exec(src)) !== null) {
            if (!attr_defaults.has(m[1], m[2])) { bad.push(f + ': ' + m[1] + '.' + m[2]); }
        }
    }
    // mgo.js 의 dc 는 rootnm 으로 읽는다 — mgo 다섯 타입 모두에 있어야 한다
    for (const t of ['fwr', 'bat', 'dvi', 'dvc', 'rbo']) {
        if (!attr_defaults.has(t, 'dc')) { bad.push(t + '.dc'); }
    }
    assert.deepStrictEqual(bad, []);
});
