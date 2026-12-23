'use strict';
// 어댑터 계약. **새 백엔드를 붙일 때 무엇을 써야 하는지 알려주는 문서이자 관문이다.**
//
// 이 작업의 목적은 "usesqlite 를 없애는 것" 이 아니라 그 위에 있다 —
// **MySQL·SQLite 말고 다른 DB 를 붙일 때 최소한만 고쳐도 되게 하는 것.**
// 그러려면 코어가 백엔드를 몰라야 하고, 백엔드를 아는 곳은 어댑터 하나여야 한다.
//
// 그 구조가 실제로 서 있는지는 "파사드가 어댑터에게 무엇을 요구하는가" 가
// 한 곳에 적혀 있고 모든 어댑터가 그것을 만족하는지로 확인된다. 이 파일이
// 그 목록이다. mobius/db/postgres.js 를 새로 쓰는 사람은 ADAPTERS 에 한 줄
// 더하고 이 테스트를 돌리면, 무엇이 비었는지 즉시 안다.
//
// 여기 있는 것은 전부 **연결 없이** 확인할 수 있는 것들이다. 연결이 필요한
// 동작(execute/begin/commit/rollback 의 의미)은 등가성 하네스가 본다
// (tools/equivalence).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

// **디렉터리에 있는 어댑터를 전부 검사한다.** 목록을 손으로 적지 않는다 —
// mobius/db/postgres.js 를 두는 순간 이 테스트가 그것도 검사하고, 빠진 것을
// 이름으로 알려준다. 그게 "파일 하나 두면 붙는다" 의 실제 모습이다.
const ADAPTERS = (function () {
    const dir = path.join(ROOT, 'mobius', 'db');
    const out = {};
    for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.js')) { continue; }
        const name = f.replace(/\.js$/, '');
        if (name === 'index' || name === 'errors') { continue; }
        out[name] = require(path.join(dir, name));
    }
    return out;
})();

// 파사드(mobius/db/index.js)가 adapter.<이름> 으로 부르는 것 전부.
// 아래 '파사드가 실제로 쓰는 것과 목록이 일치한다' 테스트가 이 목록을
// 소스에서 다시 뽑아 대조하므로, 파사드가 새 요구를 추가하면 여기서 걸린다.
const REQUIRED_FUNCTIONS = [
    'connect', 'getConnection', 'release',
    'execute', 'normalizeError', 'normalizeResult',
    'begin', 'commit', 'rollback',
    'statementTimeoutHint', 'pathCollate', 'riCollate', 'indexHint',
    'noHashJoinHint', 'notCinPredicate', 'notCinIndexName', 'numericExpr',

    // 서버가 동시 접속을 최소 N 개까지 받게 한다. 그 개념이 없는 백엔드도
    // **함수는 갖는다** — 없으면 파사드가 다시 백엔드를 구분해야 한다.
    // sqlite 는 no-op 이고 그 사실을 결과에 적어 돌려준다.
    'ensureConnectionCeiling',

    // 한 컨테이너에서 (ct, ri) 경계 이하인 cin 을 오래된 것부터 k 건 지우는 한 문장 — 숨은 cin 의 정리
    // (mobius/cin_window.js, 2026-12-18). MySQL 은 DELETE ... ORDER BY ... LIMIT, SQLite 는 그 문법이 없어
    // 하위 질의 — 바인딩 [pi, ct, ct, ri, k] 는 같다.
    'deleteCinUpToSql',

    // 마이그레이션 하나가 바꾼 세션 설정을 되돌린다(tools/migrate.js 의 apply). 러너가 커넥션
    // 하나로 여럿을 돌아서 020 의 lock_wait_timeout 이 다음 것에 남았다. 세션 설정이 없는
    // 백엔드도 함수는 갖는다 — sqlite 는 no-op.
    'resetSession',

    // 표의 한 컬럼에 그 컬럼 하나짜리 유일 인덱스가 있는가 — 인덱스 목록을 읽는 문장이 방언이다(MySQL
    // information_schema · SQLite PRAGMA). 관리 프로세스가 기동 때 lookup.sri 를 묻는다(mobius/manage/cse.js).
    'uniqueColumn',

    // 힌트 조각들을 SELECT 뒤에 넣을 한 덩어리로 감싼다. 감싸는 표기(`/*+ */`)
    // 자체가 방언이라 어댑터가 갖는다. 힌트가 없는 백엔드는 빈 문자열을 준다.
    'optimizerHintBlock',

    // 코어가 읽은 conf 를 받는다. **어느 키를 볼지는 어댑터가 정한다.**
    // 예전에는 mobius.js 가 global.use_sqlite_journal_mode 같은 이름을 직접
    // 만들었다 — 코어가 한 백엔드 전용 키를 아는 자리였다.
    'applyConf'
];

// supportedResourceTypes: 이 백엔드가 받는 리소스 타입 목록, 또는 null(제한 없음).
// 값이 없어도(undefined) 파사드가 null 로 읽는다 — 501 게이트는 fail-open 이라야
// 하기 때문이다. 그래도 표면을 같게 두려고 두 어댑터 모두 적는다.
// confSchema: 이 백엔드가 conf.json 에서 자기 것으로 읽는 키의 표.
// 설정 표(mobius/conf_schema.js)가 **지금 고른 백엔드의 것만** 합친다.
// 없으면 빈 객체를 적는다 — supportedResourceTypes 에 mysql 이 null 을
// 명시적으로 적는 것과 같은 이유로, 표면을 같게 두기 위해서다.
// schemaPath: 이 백엔드의 설치용 스키마 파일. **절대경로이고 어댑터 옆에 산다.**
// 예전에는 맨 파일명이라 읽는 쪽이 저마다 'mobius' 를 붙였고, 그래서 파일이
// 어디 사는지 아는 곳이 12곳이었다.
const REQUIRED_VALUES = ['name', 'knexClient', 'capabilities', 'supportedResourceTypes',
    'confSchema', 'schemaPath'];

// 파사드가 db.can(...) 으로 묻는 능력. 어댑터는 아는 것만 true 로 적고,
// 모르는 것은 **적지 않는다** — can() 이 없는 키를 false 로 준다.
const KNOWN_CAPABILITIES = [
    'transaction',           // begin/commit/rollback 이 진짜인가
    'rowLock',               // SELECT ... FOR UPDATE 가 되는가
    'statementTimeout',      // 문장 하나에 시간 상한을 걸 수 있는가
    'limitedResourceTypes'   // 일부 리소스 타입만 받는가 (없으면 = 제한 없음)

    // 여기 serverTuning 이 있었다. **불리언을 지우고 메서드로 바꿨다.**
    //
    // 불리언은 "할 수 있다" 만 말하고 "어떻게" 는 말하지 못한다. 그래서 코어가
    // 그 뒤에서 SET PERSIST 를 직접 만들고 있었고, 능력이 참인 두 번째 백엔드가
    // 붙는 순간 MySQL 문장이 그쪽으로 날아가는 구조였다. 지금은
    // ensureConnectionCeiling 이 그 자리다 — 위 REQUIRED_FUNCTIONS 참고.
    //
    // 남은 셋도 같은 길로 간다. 코어가 이것들로 갈라지지 않는지는
    // test/usesqlite-single-reader.test.js 가 본다.
];

for (const [name, a] of Object.entries(ADAPTERS)) {
    test(name + ': 파사드가 부르는 함수를 전부 갖췄다', function () {
        const missing = REQUIRED_FUNCTIONS.filter((f) => typeof a[f] !== 'function');
        assert.deepStrictEqual(missing, [],
            name + ' 어댑터에 없는 함수: ' + missing.join(', '));
    });

    test(name + ': 이름과 방언을 밝힌다', function () {
        for (const v of REQUIRED_VALUES) {
            assert.ok(a[v] !== undefined, name + ' 어댑터에 ' + v + ' 가 없다');
        }
        assert.strictEqual(typeof a.name, 'string');
        assert.strictEqual(a.name, name, 'exports.name 이 파일 이름과 다르다');
        assert.strictEqual(typeof a.knexClient, 'string');
        assert.ok(a.knexClient.length > 0, 'knexClient 가 비었다 — knex 가 방언을 못 고른다');
    });

    test(name + ': confSchema 에 실은 키를 자기 소스에서 실제로 읽는다', function () {
        // **선언은 곧 약속이다.** 어댑터가 confSchema 에 키를 실으면 설정 표가
        // 그것을 싣고 관리 콘솔에 입력칸이 생긴다. 그런데 어댑터가 그 값을
        // 안 읽으면 화면에 아무 효과 없는 칸이 뜬다.
        //
        // 코어 쪽은 test/conf-schema.test.js 가 mobius.js 소스를 훑어 이 방향을
        // 막는다. 그러나 어댑터 키는 그 검사에서 **선언만으로 '읽는다' 로
        // 인정된다** — 안 그러면 mobius.js 에 안 나오는 dbpass 가 죽은 키로
        // 잡힌다. 그 인정의 대가를 여기서 치른다.
        const src = fs.readFileSync(path.join(ROOT, 'mobius', 'db', name + '.js'), 'utf8')
            // 주석이 검사를 만족시키면 안 된다. 실제로 그런 일이 있었다 —
            // mobius.js 의 'conf.dbpass 는 연결 좌표다' 라는 설명 문장이
            // conf-schema 가드를 통과시켰다.
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

        const unread = Object.keys(a.confSchema || {}).filter(function (k) {
            // confSchema 선언 자체(`  key: {`)는 읽기가 아니다. conf.<키> 형태로
            // 실제로 값을 꺼내는 자리가 있어야 한다.
            return src.indexOf('conf.' + k) < 0;
        });

        assert.deepStrictEqual(unread, [],
            name + ' 어댑터가 confSchema 에 실었는데 conf.<키> 로 안 읽는 키: ' +
            unread.join(', ') +
            '\n표에 실으면 콘솔에 입력칸이 생긴다 — 안 읽으면 아무 효과 없는 칸이다.');
    });

    test(name + ': capabilities 는 아는 키만 true/false 로 적는다', function () {
        assert.strictEqual(typeof a.capabilities, 'object');
        assert.ok(a.capabilities !== null);
        for (const [k, v] of Object.entries(a.capabilities)) {
            assert.ok(KNOWN_CAPABILITIES.indexOf(k) >= 0,
                name + ' 이 모르는 능력 "' + k + '" 을 선언했다 — ' +
                '이 목록과 db.can() 호출부를 함께 늘릴 것');
            assert.strictEqual(typeof v, 'boolean',
                name + '.capabilities.' + k + ' 가 boolean 이 아니다');
        }
    });

    test(name + ': SQL 조각 함수는 연결 없이도 문자열을 준다', function () {
        // 이것들은 질의를 **만드는** 동안 불린다. 연결 전에도 답해야 한다 —
        // 파사드가 이 다섯을 assertReady 없이 부르는 이유다.
        assert.strictEqual(typeof a.pathCollate(), 'string');
        assert.strictEqual(typeof a.indexHint('idx_lookup_ty'), 'string');
        assert.strictEqual(typeof a.notCinPredicate('l'), 'string');
        assert.ok(a.notCinPredicate('l').indexOf('l') >= 0,
            'notCinPredicate 가 넘긴 별칭을 안 쓴다');
        assert.strictEqual(typeof a.numericExpr('c.cs'), 'string');
        assert.strictEqual((a.deleteCinUpToSql().match(/\?/g) || []).length, 5,
            'deleteCinUpToSql 의 자리표시가 다섯(pi, ct, ct, ri, k)이 아니다');

        // **문자열이 아니면 discovery 가 통째로 죽는다.** 코어가 이 값을
        // 'select ' 뒤에 그대로 이어 붙이므로(sql_action.js 의 세 빌더),
        // null 을 주는 어댑터에서는 'select null' 이 되어 세 질의가 전부
        // 문법 오류가 된다. 존재만 검사하면 그 어댑터가 이 관문을 통과한다.
        assert.strictEqual(typeof a.optimizerHintBlock([]), 'string');
        assert.strictEqual(typeof a.optimizerHintBlock([null, null]), 'string');

        // 붙일 것이 없으면 **빈 문자열**이어야 한다. 공백 하나를 주면
        // 'select  ...' 로 이중 공백이 남는다.
        assert.strictEqual(a.optimizerHintBlock([]), '',
            '붙일 힌트가 없는데 빈 문자열이 아니다');
    });

    test(name + ': 없는 능력은 null 로 답한다 (빈 문자열이 아니라)', function () {
        // 호출부가 "붙일 조각이 없다" 를 구분해야 하는 둘.
        const hint = a.statementTimeoutHint(5000);
        if (a.capabilities.statementTimeout) {
            assert.strictEqual(typeof hint, 'string');
            assert.ok(hint.length > 0);
        } else {
            assert.strictEqual(hint, null,
                'statementTimeout 이 없으면 힌트는 null 이어야 한다');
        }

        const nhj = a.noHashJoinHint(['l', 's']);
        assert.ok(nhj === null || typeof nhj === 'string');

        const idx = a.notCinIndexName();
        assert.ok(idx === null || typeof idx === 'string');
    });

    test(name + ': normalizeError 는 code 와 message 를 가진 객체를 준다', function () {
        const e = a.normalizeError(new Error('boom'));
        assert.ok(e && typeof e === 'object', 'normalizeError 가 객체를 안 준다');
        assert.ok('message' in e, 'normalizeError 결과에 message 가 없다');
        // 파사드 콜백 계약이 cb(true, err) 라 호출부가 err.message 를 읽는다.
        assert.strictEqual(typeof e.message, 'string');
    });

    test(name + ': 스키마 파일을 밝히고 그 파일이 실제로 있다', function () {
        assert.strictEqual(typeof a.schemaPath, 'string');
        assert.ok(fs.existsSync(a.schemaPath), a.schemaPath + ' 이 없다');
    });

    test(name + ': 스키마 경로가 절대경로이고 어댑터 옆에 있다', function () {
        // 맨 파일명이면 읽는 쪽이 저마다 디렉터리를 붙인다. 그 순간 "스키마가
        // 어디 사는지" 를 아는 곳이 흩어지고, 파일을 옮길 때 전부 깨진다.
        // 실제로 그랬다 — 12곳이 'mobius' 를 손으로 붙이고 있었다.
        assert.ok(path.isAbsolute(a.schemaPath),
            name + ' 의 schemaPath 가 절대경로가 아니다: ' + a.schemaPath);

        // 어댑터와 같은 디렉터리여야 한다. 코어 디렉터리에 두면 새 백엔드가
        // 자기 .sql 을 resource.js 옆에 놓게 된다.
        assert.strictEqual(path.dirname(a.schemaPath), path.join(ROOT, 'mobius', 'db'),
            name + ' 의 스키마가 어댑터 디렉터리 밖에 있다: ' + a.schemaPath);
    });
}

test('스키마 .sql 은 mobius/db/ 밖에 없다', function () {
    // 위 검사는 **등록된 어댑터**만 본다. 누군가 코어 디렉터리에 .sql 을
    // 새로 두면 그 검사는 통과하고 규칙만 조용히 깨진다. 저장소 전체를 본다.
    // --others 로 **아직 커밋 안 한 파일도** 본다. 추적된 것만 보면 새 백엔드의
    // .sql 을 코어에 떨군 순간이 아니라 커밋한 뒤에야 걸린다 — 그때는 이미
    // 리뷰가 지나간 뒤다. --exclude-standard 가 있어 .gitignore 로 걸러 둔
    // 임시 덤프는 트집잡지 않는다.
    const files = execFileSync(
        'git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.sql'],
        { cwd: ROOT, encoding: 'utf8' })
        .split('\n').map(s => s.trim()).filter(Boolean);

    assert.ok(files.length > 0, 'git 이 .sql 을 하나도 안 돌려줬다 — 검사가 헛돈다');

    const stray = files.filter(f => path.posix.dirname(f) !== 'mobius/db');
    assert.deepStrictEqual(stray, [],
        '스키마 파일이 mobius/db/ 밖에 있다. 어댑터 옆에 둬라: ' + stray.join(', '));
});

test('어댑터들의 표면이 같다 — 한쪽에만 있는 export 가 없다', function () {
    // 표면이 갈리면 코어가 "이 백엔드면 이것도 있다" 를 알아야 한다.
    // 그 순간 코어가 백엔드를 아는 것이고, 목적이 깨진다.
    //
    // 값이 같아야 한다는 뜻은 아니다 — 백엔드마다 동작이 다른 것은 정상이고
    // 그게 어댑터가 있는 이유다. 같아야 하는 것은 **이름의 집합**뿐이다.
    const names = Object.keys(ADAPTERS);
    const base = Object.keys(ADAPTERS[names[0]]).sort();
    for (const n of names.slice(1)) {
        assert.deepStrictEqual(Object.keys(ADAPTERS[n]).sort(), base,
            n + ' 어댑터가 내보내는 것이 ' + names[0] + ' 와 다르다');
    }
});

test('파사드가 디렉터리의 어댑터를 전부 등록한다', function () {
    // 손으로 적은 목록이면 파일을 두고도 등록을 빠뜨린다.
    delete require.cache[require.resolve('../mobius/db')];
    const db = require('../mobius/db');
    assert.deepStrictEqual(db.backends(), Object.keys(ADAPTERS).sort(),
        '디렉터리의 어댑터와 파사드가 아는 백엔드가 다르다');
    delete require.cache[require.resolve('../mobius/db')];
});

test('백엔드는 이름으로 고른다 — boolean 이 아니다', function () {
    // usesqlite 같은 boolean 으로는 세 번째 백엔드를 말할 방법이 아예 없다.
    // 선택자가 이름이어야 파일 하나로 붙는다.
    const src = fs.readFileSync(path.join(ROOT, 'mobius/db/index.js'), 'utf8');
    assert.ok(/global\.usedb/.test(src), '파사드가 이름으로 백엔드를 고르지 않는다');

    const m = fs.readFileSync(path.join(ROOT, 'mobius', 'conf_load.js'), 'utf8');
    assert.ok(/global\.usedb\s*=/.test(m), 'conf_load.js 가 global.usedb 를 정하지 않는다');

    // 여기 "usesqlite 는 usedb 에서 파생된 한시적 별칭이어야 한다" 가 있었다.
    // 그 별칭을 지웠으므로 기준이 뒤집힌다 — **아예 없어야 한다.**
    //
    // 파생값이라 값이 어긋날 수는 없었지만, 존재한다는 사실 자체가 새 코드를
    // 잘못된 길로 이끌었다. 불리언 하나로 백엔드를 물을 수 있다는 인상을 주고,
    // 실제로 007 마이그레이션과 tools 두 개가 그 길로 갔다.
    const mCode = m.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.ok(!/global\.usesqlite\s*=/.test(mCode),
        'global.usesqlite 별칭이 되살아났다 — 선택자는 이름 하나여야 한다');

    // conf.json 쪽 usesqlite 도 지웠다. **이름 자체가 코드에 없어야 한다.**
    // 읽는 코드도, 번역하는 코드도, 남았는지 확인하는 코드도 두지 않는다 —
    // 하나라도 남기면 설정 키가 둘인 상태가 끝나지 않는다.
    assert.ok(!/conf\.usesqlite/.test(mCode),
        'conf.usesqlite 를 읽는 코드가 되살아났다 — 선택자는 db 키 하나다');
});

test('모르는 이름은 기동을 막지 않는다', function () {
    // 오타 하나로 서버가 안 뜨는 것보다, 로그를 남기고 기본 백엔드로 도는 편이 낫다.
    const saved = global.usedb;
    delete require.cache[require.resolve('../mobius/db')];
    try {
        global.usedb = '없는디비';
        const db = require('../mobius/db');
        assert.strictEqual(db.can('없는_능력'), false, '모르는 백엔드에서 can() 이 던졌다');
        assert.strictEqual(typeof db.pathCollate(), 'string', '기본 백엔드로 안 떨어졌다');
    } finally {
        global.usedb = saved;
        delete require.cache[require.resolve('../mobius/db')];
    }
});

test('파사드가 실제로 쓰는 것과 위 목록이 일치한다', function () {
    // 파사드에 adapter.새것 이 생기면 이 테스트가 먼저 걸린다.
    // 그러면 REQUIRED_FUNCTIONS 를 늘리고, 모든 어댑터가 그것을 채우게 된다.
    const src = fs.readFileSync(path.join(ROOT, 'mobius/db/index.js'), 'utf8');
    const used = new Set();
    const re = /adapter\.([a-zA-Z_$][\w$]*)/g;
    let m;
    while ((m = re.exec(src)) !== null) { used.add(m[1]); }

    const declared = new Set(REQUIRED_FUNCTIONS.concat(REQUIRED_VALUES));
    const undeclared = [...used].filter((u) => !declared.has(u)).sort();

    assert.deepStrictEqual(undeclared, [],
        '파사드가 쓰는데 계약 목록에 없다: ' + undeclared.join(', '));
});

test('파사드를 우회하는 길이 아예 없다', function () {
    // 이 저장소의 목표는 "새 백엔드를 mobius/db/<이름>.js 파일 하나로 붙이는
    // 것" 이다. 그러려면 커넥션을 얻는 길이 파사드 하나여야 한다.
    //
    // db_action.js / db_sqlite.js 가 그 두 번째 길이었다. 처음엔 자기 드라이버를
    // 들고 있어서(MySQL 풀 / sqlite 핸들) 어느 백엔드를 골랐든 요청 경로가 늘
    // MySQL 에서 커넥션을 받았고, 나중에는 파사드 위의 껍데기가 되었다가,
    // 마지막 실제 로직(임대 장부)이 파사드로 옮겨가면서 지워졌다.
    //
    // **두 파일이 되살아나면 안 된다.** 껍데기 한 겹이 다시 생기면 그 위에
    // 백엔드별 분기가 다시 붙는다 — 실제로 그랬던 자리다.
    for (const f of ['db_action.js', 'db_sqlite.js']) {
        assert.strictEqual(fs.existsSync(path.join(ROOT, 'mobius', f)), false,
            'mobius/' + f + ' 이 되살아났다');
    }
});

test('새 백엔드를 붙이려면 코어를 몇 군데 고쳐야 하는가', function () {
    // 목적은 "어댑터 하나만 쓰면 되는 것" 이다. 코어가 백엔드 이름을 알면
    // 그만큼 더 고쳐야 한다. 지금 남은 곳을 세어 둔다 — 줄어들기만 해야 한다.
    //
    // 여기 잡히는 것은 전부 파사드를 **우회**하는 자리다:
    //   db_action.js   MySQL 풀 전용 커넥션 원천 (코어 7개 파일이 여기서 얻는다)
    //   db_sqlite.js   레거시 두 번째 sqlite 핸들
    // 이 둘이 사라지면 새 백엔드는 mobius/db/<이름>.js 하나로 끝난다.
    const files = [];
    const walk = (rel) => {
        for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
            const r = rel + '/' + e.name;
            if (e.isDirectory()) { walk(r); }
            else if (e.name.endsWith('.js')) { files.push(r); }
        }
    };
    walk('mobius');
    files.push('app.js');

    const bypass = files.filter((f) => {
        if (f.indexOf('mobius/db/') === 0) { return false; }   // 어댑터 자신
        const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n');
        return lines.some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) &&
            /require\(['"][^'"]*db_(action|sqlite)['"]\)/.test(l));
    }).sort();

    // 오늘의 수. 줄이면 이 숫자를 함께 내린다. 늘리면 실패한다.
    //
    // 8 -> 5. 두 가지가 겹쳐 내려갔다 (둘 다 2026-08-31):
    //
    //   -1  db_action 이 자기 MySQL 풀을 버리고 파사드 위의 껍데기가 되었다.
    //       아직 db_action 을 require 하는 파일들이 남아 있지만, 그것들이
    //       얻는 커넥션은 이제 파사드가 고른 백엔드의 것이다. 그 require 들이
    //       파사드 직접 호출로 바뀌면 이 수는 계속 내려간다.
    //
    //   -2  ASN/MN-CSE 모드를 포기하며 mobius/asn.js · mn.js 를 지웠다.
    //       둘 다 db_action 을 직접 require 했지만, 애초에 저장소 어디서도
    //       require 되지 않는 죽은 파일이라 실제 우회는 아니었다.
    //       이 테스트는 파일을 셀 뿐 실행 여부를 보지 않는다.
    //
    // 5 -> 4 (2026-08-31). cnt_man.js 를 지웠다. 카운터 갱신은 CIN 삽입과 같은
    //       커넥션에서 SQL 한 방으로 하고(update_parent_counters), mni/mbs 정리는
    //       마스터의 주기 스윕(purge_sweep)이 맡는다. 별도 프로세스도, 디바운스
    //       버퍼도, 두 번째 커넥션 원천도 필요 없어졌다.
    //
    // 4 -> 0 (2026-09-01). **db_action.js / db_sqlite.js 를 지웠다.**
    //       마지막까지 남아 있던 실제 로직은 임대 장부(lease)뿐이었고 그것을
    //       파사드의 getConnection 으로 옮겼다. 취득처가 파사드인 이상 장부도
    //       거기 있는 것이 맞다 — 코어가 파사드를 직접 부르기 시작하면
    //       껍데기를 지나지 않아 장부에서 빠지기 때문이다.
    //
    //       이제 커넥션을 얻는 길은 mobius/db 하나뿐이다.
    assert.strictEqual(bypass.length, 0,
        '파사드를 우회해 커넥션을 얻는 파일이 ' + bypass.length + '개다:\n  ' +
        bypass.join('\n  ') + '\n(줄었으면 이 숫자를 내리고, 늘었으면 되돌릴 것)');
});
