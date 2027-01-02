'use strict';
// conf.json 을 읽어 전역을 세우는 코어 모듈의 계약.
//
// 이 시험이 성립하려면 conf 로딩이 mobius.js 밖에 있어야 한다 — 그 파일은
// 마지막 줄이 require('./app') 이라 로드만으로 DB 에 붙고 fork 하고 포트를 연다.
//
// **cwd 를 바꾸지 않는다.** 저장소 루트에는 실제 conf.json 이 있다. 시험은
// 임시 디렉터리의 파일을 opts.file 로 넘긴다. 저장소 루트의 conf.json 을 읽으면
// 이 시험은 거짓말을 한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const app_source = require('./lib/app_source');

const ROOT = path.join(__dirname, '..');
const conf_load = require('../mobius/conf_load');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'confload-')); }
function tmpConf(text) {
    const file = path.join(tmpDir(), 'conf.json');
    if (text !== null) { fs.writeFileSync(file, text, 'utf8'); }
    return file;
}
function stripComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

test('C1 빈 conf.json 으로도 지금 동작이 그대로다', function (t, done) {
    const file = tmpConf('{}');
    conf_load({ file: file }, function (err, applied) {
        assert.ifError(err);
        // 이 값들이 mobius.js 상단에 박혀 있던 것이다. 2단계에서 conf 키가 되어도
        // 기본값은 이 값이어야 한다 — 배포 conf.json 에 아무것도 안 넣어도 동작이
        // 그대로여야 하므로.
        assert.strictEqual(global.usecsebase, 'Mobius');
        assert.strictEqual(global.usecseid, '/Mobius2');
        assert.strictEqual(global.use_mqtt_broker, 'localhost');
        assert.strictEqual(global.use_secure, 'disable');
        assert.strictEqual(global.use_mqtt_port, '1883');
        // 응답·알림의 rvi — Release 3 맞추기 3단계(2026-12-16)에서 2a → 3. 모든 요청에 Release 3 규칙을 적용한다
        assert.strictEqual(global.uservi, '3');
        assert.deepStrictEqual(global.allowed_ae_ids, []);
        assert.deepStrictEqual(global.allowed_app_ids, []);
        assert.strictEqual(global.usesuperuser, 'Sponde');
        assert.strictEqual(global.usecsebaseport, '7579');
        assert.strictEqual(global.use_db_connection_limit, 25);
        assert.strictEqual(global.use_db_queue_limit, 50);
        assert.strictEqual(global.acp_observe_mode, 'off');
        assert.strictEqual(global.useaccesscontrolpolicy, 'disable');
        // applied 는 코어가 전역을 세운 키만 담는다
        assert.strictEqual(applied.csebaseport, '7579');
        assert.strictEqual(applied.dbConnectionLimit, 25);
        assert.strictEqual(applied.acpDenyLog, 'sample');
        assert.strictEqual(applied.acpDenyLogRate, 5);
        assert.ok(!('dbpass' in applied), '어댑터 키가 applied 에 들어갔다');
        done();
    });
});

test('C1 파일 값이 전역과 applied 에 같이 실린다', function (t, done) {
    const file = tmpConf(JSON.stringify({ csebaseport: '7580', dbConnectionLimit: 40, acpObserveMode: 'observe' }));
    conf_load({ file: file }, function (err, applied) {
        assert.ifError(err);
        assert.strictEqual(global.usecsebaseport, '7580');
        assert.strictEqual(applied.csebaseport, '7580');
        assert.strictEqual(global.use_db_connection_limit, 40);
        assert.strictEqual(applied.dbConnectionLimit, 40);
        assert.strictEqual(applied.acpObserveMode, 'observe');
        done();
    });
});

// 생성자 통과를 지운 뒤(2026-12-18) open 이면 아무 Originator 나 ACP 가 없는 남의 리소스에 자기 ACP 를
// 붙여 생성자를 완전히 내보낼 수 있다 — 되돌릴 수 있는 것은 수퍼유저뿐이다. 그래서 기본값이 creator 다.
test('acpiAttachPolicy 기본값은 creator — open 은 적었을 때만', function (t, done) {
    const schema = require('../mobius/conf_schema');
    assert.strictEqual(schema.get('acpiAttachPolicy').dflt, 'creator');
    conf_load({ file: tmpConf('{}') }, function (err, applied) {
        assert.ifError(err);
        assert.strictEqual(global.acpi_attach_policy, 'creator');
        assert.strictEqual(applied.acpiAttachPolicy, 'creator');
        conf_load({ file: tmpConf(JSON.stringify({ acpiAttachPolicy: 'open' })) }, function (err2, applied2) {
            assert.ifError(err2);
            assert.strictEqual(global.acpi_attach_policy, 'open');
            assert.strictEqual(applied2.acpiAttachPolicy, 'open');
            conf_load({ file: tmpConf(JSON.stringify({ acpiAttachPolicy: 'anyone' })) }, function (err3) {
                assert.ifError(err3);
                assert.strictEqual(global.acpi_attach_policy, 'creator', '모르는 값은 기본값(creator)으로');
                done();
            });
        });
    });
});

test('C11 깨진 conf.json 을 덮어쓰지도 종료하지도 않는다', function (t, done) {
    const broken = '{"csebaseport": "7580", "dbpass": "abc"';   // 반쪽 파일
    const file = tmpConf(broken);
    const errSpy = t.mock.method(console, 'error', () => {});   // 실제로 나가는 로그다 — 잡아서 시험 출력을 깨끗이 하고 횟수를 못박는다
    conf_load({ file: file }, function (err) {
        assert.ifError(err);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), broken, '파일이 바뀌었다 — 읽기 실패를 쓰기로 갚으면 안 된다');
        assert.strictEqual(global.usecsebaseport, '7579', '기본값으로 진행하지 않았다');
        assert.strictEqual(errSpy.mock.callCount(), 2, '읽기 실패 로그가 두 줄이 아니다');
        done();
    });
});

// 실행 인자(node mobius.js sqlite)로 고르던 길은 임시 편의였고 지웠다(사용자 결정 2026-11-30).
// 설정이 두 군데면 같은 conf.json 으로도 띄운 방법에 따라 백엔드가 갈린다.
test('실행 인자는 백엔드를 고르지 않는다 — conf.json 의 db 만 본다', function (t, done) {
    const saved = process.argv.slice();
    process.argv[2] = 'mysql';
    conf_load({ file: tmpConf(JSON.stringify({ db: 'sqlite' })) }, function (err, applied) {
        conf_load({ file: tmpConf('{}') }, function (err2, applied2) {
            process.argv = saved;
            assert.ifError(err);
            assert.strictEqual(applied.db, 'sqlite', '실행 인자가 conf.json 의 db 를 이겼다');
            assert.ifError(err2);
            assert.strictEqual(applied2.db, 'sqlite', 'db 가 없을 때 실행 인자를 읽었다 — 기본값이어야 한다');
            assert.strictEqual(global.usedb, 'sqlite');
            done();
        });
    });
});

test('opts.file 이 가리키는 파일이 없으면 만들지 않고 오류다', function (t, done) {
    const file = path.join(tmpDir(), 'conf.json');
    conf_load({ file: file }, function (err) {
        assert.ok(err, '오류가 없다');
        assert.strictEqual(fs.existsSync(file), false, '시험 경로에 파일을 만들었다');
        done();
    });
});

test('conf_load 는 어떤 경로에서도 process.exit 을 하지 않는다', function () {
    const src = stripComments(fs.readFileSync(path.join(ROOT, 'mobius', 'conf_load.js'), 'utf8'));
    assert.ok(!/process\.exit/.test(src), 'conf_load 가 exit 한다 — 시험 러너가 통째로 죽는다');
});

test('경로는 저장소 루트 기준이다 — cwd 가 아니다', function () {
    assert.strictEqual(conf_load.DEFAULT_FILE, path.join(ROOT, 'conf.json'));
});

// Important 3(2차 검토) — seal 기본값(opts.file 이 없으면 본다)이 삼항 하나에 있고
// 어떤 시험도 못박지 않았다. resolve_opts 를 따로 불러 직접 단정한다.
test('resolve_opts — seal·wizard 기본값은 opts.file 유무로 갈린다', function () {
    assert.strictEqual(conf_load.resolve_opts({}).seal, true);
    assert.strictEqual(conf_load.resolve_opts({ file: 'x' }).seal, false);
    assert.strictEqual(conf_load.resolve_opts({ file: 'x', seal: true }).seal, true);
    assert.strictEqual(conf_load.resolve_opts({}).wizard, true);
    assert.strictEqual(conf_load.resolve_opts({ file: 'x' }).wizard, false);
});

test('mobius.js 는 conf 를 직접 읽지 않는다 — 순서만 잡는다', function () {
    const src = stripComments(fs.readFileSync(path.join(ROOT, 'mobius.js'), 'utf8'));
    assert.ok(/require\(['"]\.\/mobius\/conf_load['"]\)/.test(src), 'mobius.js 가 conf_load 를 부르지 않는다');
    assert.ok(!/conf\.json/.test(src), 'mobius.js 가 conf.json 을 직접 읽는다');
    assert.ok(!/global\.usedb\s*=/.test(src), 'mobius.js 가 global.usedb 를 세운다 — conf_load 의 일이다');
    assert.ok(/require\(['"]\.\/app['"]\)/.test(src), 'mobius.js 가 app 을 띄우지 않는다 — 순서의 마지막 줄이 없다');
});

test('C2 spId 를 conf_load 가 세운다 — app.js 는 세우지 않는다', function (t, done) {
    const file = tmpConf(JSON.stringify({ spId: '//example.com', cseBase: 'Vita', cseId: '/Vita1' }));
    conf_load({ file: file }, function (err, applied) {
        assert.ifError(err);
        assert.strictEqual(global.usespid, '//example.com');
        assert.strictEqual(global.usecsebase, 'Vita');
        assert.strictEqual(global.usecseid, '/Vita1');
        assert.strictEqual(applied.spId, '//example.com');
        assert.strictEqual(applied.cseBase, 'Vita');
        const app = stripComments(app_source.read());
        assert.ok(!/global\.usespid\s*=/.test(app), 'app.js 가 아직 usespid 를 세운다');
        done();
    });
});

test('C1 spId 기본값 — 빈 conf 면 //keti.re.kr', function (t, done) {
    conf_load({ file: tmpConf('{}') }, function (err) {
        assert.ifError(err);
        assert.strictEqual(global.usespid, '//keti.re.kr');
        done();
    });
});

test('C3 useSecure=enable 이면 mqttPort 가 8883 으로 덮인다 — applied 에도 유도값이 실린다', function (t, done) {
    const file = tmpConf(JSON.stringify({ useSecure: 'enable', mqttPort: '1884' }));
    conf_load({ file: file }, function (err, applied) {
        assert.ifError(err);
        assert.strictEqual(global.use_secure, 'enable');
        assert.strictEqual(global.use_mqtt_port, '8883');
        assert.strictEqual(applied.mqttPort, '8883');
        assert.strictEqual(applied.useSecure, 'enable');
        // 'enable' 이 아닌 어떤 값도 disable 이다 — 오타로 HTTPS 분기에 들어가면 안 된다
        conf_load({ file: tmpConf(JSON.stringify({ useSecure: 'yes', mqttPort: '1884' })) }, function (err2) {
            assert.ifError(err2);
            assert.strictEqual(global.use_secure, 'disable');
            assert.strictEqual(global.use_mqtt_port, '1884');
            done();
        });
    });
});

test('접근 제한 목록은 배열일 때만 받는다', function (t, done) {
    conf_load({ file: tmpConf(JSON.stringify({ allowedAeIds: ['a', 'b'], allowedAppIds: 'oops' })) }, function (err, applied) {
        assert.ifError(err);
        assert.deepStrictEqual(global.allowed_ae_ids, ['a', 'b']);
        assert.deepStrictEqual(global.allowed_app_ids, []);
        assert.deepStrictEqual(applied.allowedAeIds, ['a', 'b']);
        done();
    });
});

test('S2/S3 conf_load 는 봉인이 없거나 어긋나면 BAD_SEAL 로 거부하고 파일을 건드리지 않는다', function (t, done) {
    const seal = require('../mobius/conf_seal');
    const file = tmpConf(JSON.stringify({ dbpass: 'p', superUser: 'S', csebaseport: '7581' }));
    conf_load({ file, seal: true }, function (err) {
        assert.ok(err && err.code === 'BAD_SEAL', String(err && err.message));
        assert.match(err.message, /npm run setup -- --superuser/);
        seal.seal(file, JSON.parse(fs.readFileSync(file, 'utf8')));
        conf_load({ file, seal: true }, function (err2, applied) {
            assert.ifError(err2);
            assert.strictEqual(applied.csebaseport, '7581');
            fs.writeFileSync(file, JSON.stringify({ dbpass: 'hacked', superUser: 'S', csebaseport: '7581' }), 'utf8');
            const before = fs.readFileSync(file, 'utf8');
            conf_load({ file, seal: true }, function (err3) {
                assert.ok(err3 && err3.code === 'BAD_SEAL');
                assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
                done();
            });
        });
    });
});
test('깨진 conf.json 은 봉인 대조 없이 기본값으로 진행한다 — 손편집이 아니라 파일이 깨진 것', function (t, done) {
    const errSpy = t.mock.method(console, 'error', () => {});
    conf_load({ file: tmpConf('{"dbpass": "x"'), seal: true }, function (err) {
        assert.ifError(err);
        assert.strictEqual(errSpy.mock.callCount(), 2, '읽기 실패 로그가 두 줄이 아니다');
        done();
    });
});
test('conf_load 는 opts.file 이면 봉인을 기본으로 보지 않는다 — 시험이 임시 파일을 쓰므로', function (t, done) {
    conf_load({ file: tmpConf('{"dbpass": "x"}') }, function (err) { assert.ifError(err); done(); });
});

test('trashDays — 0~3650 의 정수만 읽고, 그 밖과 없는 값은 7 이다. CLI 도 같은 범위를 받는다', async function () {
    const schema = require('../mobius/conf_schema');
    for (const [v, want] of [[undefined, 7], [0, 0], [1, 1], [3650, 3650], [3651, 7], [-1, 7], [1.5, 7], ['3', 7], [null, 7]]) {
        const applied = await new Promise((res, rej) => conf_load({ file: tmpConf(JSON.stringify({ trashDays: v })) }, (e, a) => (e ? rej(e) : res(a))));
        assert.strictEqual(global.trash_days, want, String(v));
        assert.strictEqual(applied.trashDays, want, String(v));
    }
    const ok = (v) => schema.validate('trashDays', v).ok;
    assert.deepStrictEqual([0, 7, 3650, 3651, -1, 1.5].map(ok), [true, true, true, false, false, false]);
});
