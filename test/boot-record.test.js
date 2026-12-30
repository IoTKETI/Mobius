'use strict';
// 부팅 기록(log/mobius-boot.jsonl)의 계약. **실제 파일을 쓴다** — 임시 디렉터리에.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const boot_record = require('../mobius/boot_record');
const conf_load = require('../mobius/conf_load');
const schema = require('../mobius/conf_schema');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'bootrec-')); }
function lines(file) { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); }
const MASTER = { file: null, role: 'master', pid: 100, workers: 2, supervised: false, confPath: '/x/conf.json' };

test('C7 마스터가 비우고 워커가 append 한다 — 마스터 줄이 남는다', function () {
    const file = path.join(tmpDir(), 'log', 'mobius-boot.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"role":"worker","pid":1}\n{"role":"capped"}\n');   // 지난 판의 찌꺼기

    assert.strictEqual(boot_record.write({ csebaseport: '7579', superUser: 'Sponde' }, Object.assign({}, MASTER, { file })), true);
    let rec = boot_record.read(file);
    assert.strictEqual(rec.lines, 1, '마스터가 파일을 비우지 않았다');
    assert.strictEqual(rec.master.pid, 100);
    assert.strictEqual(rec.master.workers, 2);
    assert.strictEqual(rec.master.supervised, false);
    assert.strictEqual(rec.master.confPath, '/x/conf.json');
    assert.strictEqual(typeof rec.master.cap, 'number');
    assert.strictEqual(rec.master.conf.csebaseport, '7579');
    assert.ok(!('superUser' in rec.master.conf), '비밀 키가 기록에 들어갔다');
    assert.strictEqual(rec.capped, null);

    assert.strictEqual(boot_record.write({ csebaseport: '7579' }, { file, role: 'worker', pid: 101 }), true);
    assert.strictEqual(boot_record.write({ csebaseport: '7579' }, { file, role: 'worker', pid: 102 }), true);
    rec = boot_record.read(file);
    assert.strictEqual(rec.workers.length, 2);
    assert.strictEqual(rec.master.pid, 100, '워커가 마스터 줄을 지웠다');
    assert.deepStrictEqual(rec.workers.map((w) => w.pid), [101, 102]);
});

test('C7 값은 실제 전역 값이다 — conf_load 의 applied 를 그대로 싣는다', function (t, done) {
    const dir = tmpDir();
    const conf = path.join(dir, 'conf.json');
    fs.writeFileSync(conf, JSON.stringify({ csebaseport: '7581', dbConnectionLimit: 30, dbpass: 'secret!' }), 'utf8');
    conf_load({ file: conf }, function (err, applied) {
        assert.ifError(err);
        const file = path.join(dir, 'log', 'b.jsonl');
        boot_record.write(applied, Object.assign({}, MASTER, { file }));
        const rec = boot_record.read(file);
        assert.strictEqual(rec.master.conf.csebaseport, global.usecsebaseport);
        assert.strictEqual(rec.master.conf.dbConnectionLimit, 30);
        assert.ok(!/secret!/.test(fs.readFileSync(file, 'utf8')), 'dbpass 가 기록에 새어 나갔다');
        done();
    });
});

test('C7 새 비밀 키가 생겨도 자동으로 빠진다 — 표를 훑지 목록을 들지 않는다', function () {
    const file = path.join(tmpDir(), 'b.jsonl');
    // 실물 표에 키 하나를 비밀로 덧댄 것. 나머지는 실물에 위임한다.
    const extended = { get: (k) => (k === 'brandNewSecret' ? { secret: true } : schema.get(k)) };
    boot_record.write({ csebaseport: '7579', brandNewSecret: 'hide-me' }, Object.assign({}, MASTER, { file, schema: extended }));
    const rec = boot_record.read(file);
    assert.ok(!('brandNewSecret' in rec.master.conf));
    assert.ok(!/hide-me/.test(fs.readFileSync(file, 'utf8')));
    assert.strictEqual(rec.master.conf.csebaseport, '7579');
});

test('C7 supervised 는 pm_id 유무다', function () {
    const file = path.join(tmpDir(), 'b.jsonl');
    boot_record.write({}, Object.assign({}, MASTER, { file, supervised: true }));
    assert.strictEqual(boot_record.read(file).master.supervised, true);
});

test('C7 log/ 를 만들 수도 쓸 수도 없을 때 던지지 않는다 — 기동을 막지 않는다', function () {
    // 디렉터리 자리에 **파일**을 둔다. mkdir 도 open 도 실패한다.
    const blocker = path.join(tmpDir(), 'log');
    fs.writeFileSync(blocker, 'not a dir', 'utf8');
    const file = path.join(blocker, 'mobius-boot.jsonl');
    let r;
    assert.doesNotThrow(function () { r = boot_record.write({ csebaseport: '7579' }, Object.assign({}, MASTER, { file })); });
    assert.strictEqual(r, false);
    assert.doesNotThrow(function () { r = boot_record.write({ csebaseport: '7579' }, { file, role: 'worker', pid: 5 }); });
    assert.strictEqual(r, false);
});

test('C7 log/ 가 없으면 만든다 — 새로 설치한 서버의 첫 기동', function () {
    const file = path.join(tmpDir(), 'log', 'deep', 'mobius-boot.jsonl');
    assert.strictEqual(boot_record.write({}, Object.assign({}, MASTER, { file })), true);
    assert.ok(fs.existsSync(file));
});

test('C8 상한 — 끝에 capped 한 줄만 덧붙고 마스터 줄이 남는다. 이미 있으면 더 안 쓴다', function () {
    const file = path.join(tmpDir(), 'b.jsonl');
    boot_record.write({}, Object.assign({}, MASTER, { file, workers: 1 }));
    const cap = boot_record.read(file).master.cap;
    assert.ok(cap >= 4, 'cap 이 너무 작다: ' + cap);
    // 상한 직전까지 채운다 (마스터 1줄 포함)
    for (let i = 1; i < cap; i++) {
        assert.strictEqual(boot_record.write({}, { file, role: 'worker', pid: 1000 + i }), true, i + '번째 워커가 못 썼다');
    }
    assert.strictEqual(lines(file).length, cap);
    // 상한에 닿은 워커: 자기 줄 대신 capped 를 덧붙인다
    assert.strictEqual(boot_record.write({}, { file, role: 'worker', pid: 9001 }), false);
    let rec = boot_record.read(file);
    assert.ok(rec.capped, 'capped 줄이 없다');
    assert.strictEqual(rec.capped.pid, 9001);
    assert.strictEqual(lines(file).length, cap + 1);
    assert.strictEqual(rec.master.pid, 100, '마스터 줄이 사라졌다 — 값 대조가 전 키에서 불가능해진다');
    // 이미 capped 가 있으면 아무도 더 쓰지 않는다
    assert.strictEqual(boot_record.write({}, { file, role: 'worker', pid: 9002 }), false);
    assert.strictEqual(lines(file).length, cap + 1);
    assert.strictEqual(JSON.parse(lines(file)[cap]).role, 'capped', 'capped 가 끝 줄이 아니다');
});

test('read 는 깨진 줄을 버리고 나머지로 답한다', function () {
    const file = path.join(tmpDir(), 'b.jsonl');
    fs.writeFileSync(file, '{"role":"master","pid":7,"at":"x","conf":{}}\n{broken\n{"role":"worker","pid":8}\n', 'utf8');
    const rec = boot_record.read(file);
    assert.strictEqual(rec.master.pid, 7);
    assert.strictEqual(rec.workers.length, 1);
    assert.strictEqual(rec.broken, 1);
    assert.strictEqual(boot_record.read(path.join(tmpDir(), 'none.jsonl')), null);
});

test('기본 경로는 저장소 루트의 log/ 다', function () {
    assert.strictEqual(boot_record.DEFAULT_FILE, path.join(ROOT, 'log', 'mobius-boot.jsonl'));
});

test('mobius.js 가 conf_load 뒤, require(app) 앞에 기록을 쓴다', function () {
    const src = fs.readFileSync(path.join(ROOT, 'mobius.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const w = src.indexOf('boot_record.write(');
    const a = src.indexOf("require('./app')");
    assert.ok(w > 0 && a > 0 && w < a, '기록 쓰기가 require(app) 앞에 없다');
});

// ── 콘솔(관리 프로세스)의 기록 — log/mobius-console.json ─────────────────────────────
// 마스터 줄에는 콘솔 키가 없다(코어가 안 읽는다). 관리 프로세스가 듣기 시작할 때 자기가 읽은 값과 접속할 주소를 따로 남긴다.
// 부팅 기록에 줄로 더하지 않는 것은 관리 프로세스가 되살아날 때마다 줄이 늘어 워커의 상한(capped)을 먹기 때문이다.
const CONSOLE = { conf: { adminPort: 7580, adminLan: 'on', adminOrigin: 'SecretOrigin' }, listen: '0.0.0.0:7580', urls: ['http://192.168.0.10:7580'] };

test('콘솔 기록 — read 가 같은 마스터의 것만 console 로 낸다. 비밀은 빠진다', function () {
    const file = path.join(tmpDir(), 'log', 'mobius-boot.jsonl');
    boot_record.write({}, Object.assign({}, MASTER, { file, now: new Date(1000) }));
    assert.strictEqual(boot_record.read(file).console, null, '아직 콘솔이 안 떴다');

    assert.strictEqual(boot_record.write_console(CONSOLE, { file, master: 100, pid: 200, now: new Date(2000) }), true);
    const c = boot_record.read(file).console;
    assert.strictEqual(c.pid, 200);
    assert.deepStrictEqual(c.conf, { adminPort: 7580, adminLan: 'on' });
    assert.deepStrictEqual(c.urls, ['http://192.168.0.10:7580']);
    assert.strictEqual(c.listen, '0.0.0.0:7580');
    assert.ok(!/SecretOrigin/.test(fs.readFileSync(path.join(path.dirname(file), 'mobius-console.json'), 'utf8')), 'adminOrigin 이 기록에 새어 나갔다');
    assert.strictEqual(boot_record.read(file).lines, 1, '부팅 기록의 줄이 늘었다');

    // 다른 마스터가 새로 떴다 — 지난 판의 콘솔 기록은 안 쓴다. pid 가 되돌아와 같아도 마찬가지다.
    boot_record.write({}, Object.assign({}, MASTER, { file, pid: 300, now: new Date(3000) }));
    assert.strictEqual(boot_record.read(file).console, null);
    boot_record.write({}, Object.assign({}, MASTER, { file, pid: 100, now: new Date(3000) }));
    assert.strictEqual(boot_record.read(file).console, null, '마스터보다 앞선 기록을 썼다');
});

test('콘솔 기록 — 깨졌으면 null 이고 부팅 기록은 읽힌다. 못 써도 던지지 않는다', function () {
    const dir = tmpDir();
    const file = path.join(dir, 'mobius-boot.jsonl');
    boot_record.write({}, Object.assign({}, MASTER, { file }));
    ['{broken', 'null', '[]', '{"master":100}'].forEach((s) => {
        fs.writeFileSync(path.join(dir, 'mobius-console.json'), s);
        assert.strictEqual(boot_record.read(file).console, null, s);
        assert.strictEqual(boot_record.read(file).master.pid, 100);
    });
    const blocked = path.join(dir, 'f');
    fs.writeFileSync(blocked, '');
    assert.strictEqual(boot_record.write_console(CONSOLE, { file: path.join(blocked, 'x', 'b.jsonl'), master: 100 }), false);
});
