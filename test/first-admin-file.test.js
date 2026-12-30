'use strict';
// 첫 설정이 정한 콘솔 관리자를 넘기는 파일(conf.admin.json)과 계정 규칙(account_rules) — 둘 다 DB 를 모른다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(e) : res(r))));
const rules = () => require('../mobius/account_rules');
const faf = () => require('../mobius/first_admin_file');

function tmp_conf() {
    return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-faf-')), 'conf.json');
}

test('account_rules · first_admin_file 은 SQL 을 부르지 않는다 — 첫 설정이 DB 앞에서 쓴다', () => {
    const r = spawnSync(process.execPath, ['-e',
        "require('./mobius/account_rules'); require('./mobius/first_admin_file');" +
        'process.stdout.write(JSON.stringify(Object.keys(require.cache)));'], { cwd: ROOT, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const loaded = JSON.parse(r.stdout).map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
    assert.ok(loaded.includes('mobius/account_rules.js'));
    assert.deepStrictEqual(loaded.filter((f) => /sql_action|^mobius\/(db|sql|manage)\//.test(f)), []);
});

test('accounts 는 account_rules 의 규칙과 해시를 그대로 내보낸다 — 두 벌이 아니다', () => {
    const accounts = require('../mobius/manage/accounts');
    ['LOGIN_RE', 'PASSWORD_MIN', 'check_login', 'check_password', 'hash_password', 'verify_password'].forEach((k) => {
        assert.ok(rules()[k] !== undefined, k);
        assert.strictEqual(accounts[k], rules()[k], k);
    });
});

test('is_stored — verify_password 가 받아들이는 모양만 참', async () => {
    const good = await p((cb) => rules().hash_password('password1', cb));
    assert.strictEqual(rules().is_stored(good), true);
    ['', null, undefined, 'password1', 'scrypt$1$2', 'bcrypt$16384$8$1$AA==$AA==', 'scrypt$16384$8$1$AA==$',
        'scrypt$999999999$8$1$AA==$AA=='].forEach((s) => assert.strictEqual(rules().is_stored(s), false, String(s)));
});

test('save · read · remove', async () => {
    const conf = tmp_conf();
    const file = path.join(path.dirname(conf), 'conf.admin.json');
    assert.strictEqual(faf().path_of(conf), file);
    assert.deepStrictEqual(faf().read(conf), { missing: true });

    const pw_hash = await p((cb) => rules().hash_password('password1', cb));
    faf().save(conf, { login: 'owner', pw_hash: pw_hash, password: 'password1' });
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['login', 'pw_hash'], '아이디와 해시만 적는다');
    assert.deepStrictEqual(faf().read(conf), { admin: { login: 'owner', pw_hash: pw_hash } });
    if (process.platform !== 'win32') { assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600); }

    faf().save(conf, { login: 'other', pw_hash: pw_hash });
    assert.strictEqual(faf().read(conf).admin.login, 'other', '있으면 덮는다');
    assert.deepStrictEqual(fs.readdirSync(path.dirname(conf)), ['conf.admin.json'], '임시 파일이 남았다');

    assert.strictEqual(faf().remove(conf), null);
    assert.deepStrictEqual(faf().read(conf), { missing: true });
    assert.strictEqual(faf().remove(conf), null, '이미 없으면 지운 것과 같다');
});

test('save — 쓰지 못하면 던진다', () => {
    const conf = path.join(os.tmpdir(), 'mobius-no-such-dir-' + process.pid, 'conf.json');
    assert.throws(() => faf().save(conf, { login: 'owner', pw_hash: 'x' }), { code: 'ENOENT' });
});

test('모양이 틀리면 reason — 파일 내용은 싣지 않는다', async () => {
    const good = await p((cb) => rules().hash_password('password1', cb));
    const conf = tmp_conf();
    const cases = ['{', 'secret-value', '[]', 'null', '"x"',
        JSON.stringify({ login: 'Admin', pw_hash: good }),
        JSON.stringify({ login: 'admin', pw_hash: 'password1' }),
        JSON.stringify({ login: 'admin' }),
        JSON.stringify({ pw_hash: good })];
    cases.forEach((body) => {
        fs.writeFileSync(faf().path_of(conf), body);
        const r = faf().read(conf);
        assert.strictEqual(typeof r.reason, 'string', body);
        assert.strictEqual(r.admin, undefined, body);
        assert.strictEqual(r.missing, undefined, body);
        assert.ok(!/secret-value|password1|Admin|scrypt\$/.test(r.reason), '파일 내용이 실렸다: ' + r.reason);
    });
});

test('conf.admin.json 은 .gitignore 에 있다', () => {
    const lines = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/);
    assert.ok(lines.includes('conf.admin.json'));
});
