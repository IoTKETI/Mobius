'use strict';
// MySQL 어댑터. 실행과 결과/에러 정규화만 담당한다.
// 방언(플레이스홀더, 식별자 인용, upsert, 행 잠금)은 knex 가 처리하므로 여기 없다.

// mysql(mysqljs) 에서 mysql2 로 옮겼다 (2026-09-04).
//
// mysqljs 2.18.1 은 그것이 마지막 배포이고(2024-05-06) 유지보수가 멈췄다.
// knex 도 mysql2 를 1급으로 다룬다.
//
// **드롭인이 아니다.** 아래 세 곳이 드라이버 차이를 흡수한다 —
// execute 의 once + destroy(타임아웃이 더 이상 fatal 이 아니다),
// createPool 의 decimalNumbers(SUM 결과 타입)와 charset(기본 문자셋).
// 각각의 근거는 그 자리에 적어 뒀고, test/db-mysql2-contract.test.js 가
// 되돌아가는 것을 막는다.
var mysql = require('mysql2');
var once = require('../once');
var path = require('path');

var pool = null;

// 이 백엔드가 붙는 자리. **설정 키가 아니다.**
//
// 값은 app.js 6곳과 mobius.js 에 리터럴로 박혀 있던 것 그대로다 — 코어에서
// 여기로 자리만 옮겼다. 3306 은 MySQL 포트고 'root' 는 MySQL 계정이라,
// 코어가 그 넷을 아는 순간 "코어는 무슨 DB 를 쓰는지 모른다" 가 깨진다.
//
// **설정으로 빼지 않는다.** 지금까지도 conf.json 으로 바꿀 통로가 아예 없었고
// (mobius/conf_schema.js 에 host/port/user 항목 자체가 없다) 요구도 없었다.
// 키를 만들면 (1) 콘솔에 "DB 를 다른 서버로 돌리는" 표면이 새로 생기고
// (2) 그 키를 넣은 뒤 이 변경을 되돌리면 아무도 안 읽는 값이 되어 조용히
// 옛 좌표로 돌아간다. 필요해지면 아래 confSchema 에 키를 더하면 되고,
// 그러면 db=mysql 일 때만 콘솔에 뜬다(conf_schema.js 의 mergeBackendConf).
var HOST = 'localhost';
var PORT = 3306;
var USER = 'root';

// DB 이름. README 의 설치 절차가 이 이름으로 스키마를 넣으라고 안내하고,
// mobiusdb.sql 에는 CREATE DATABASE / USE 가 없다 — 사람이 만든 DB 이름과
// 여기가 맞아야 한다. 설정으로 빼려면 그 문서까지 같이 움직여야 한다.
var DATABASE = 'mobiusdb';

// applyConf 가 채운다 (mobius/db/sqlite.js 와 같은 모양)
var conf = {};

exports.name = 'mysql';
exports.knexClient = 'mysql';

// 이 백엔드의 스키마 파일. **절대경로다.**
// 맨 파일명이 아닌 이유는 mobius/db/sqlite.js 의 같은 줄에 적어 뒀다.
//
// MySQL 은 이 파일을 코드가 읽지 않는다 — 최초 설치 때 사람이 손으로
// 흘려 넣는다(README 참고). 그래도 어댑터가 경로를 밝히는 이유는 두 가지다.
// 테스트가 "이 백엔드의 스키마" 를 물을 곳이 있어야 하고(schema-drift 등),
// 어댑터들의 export 표면이 같아야 코어가 백엔드를 구분하지 않게 된다.
exports.schemaPath = path.join(__dirname, 'mobiusdb.sql');

exports.capabilities = {
    // serverTuning: true 가 여기 있었다. **불리언을 지우고 메서드로 바꿨다.**
    //
    // 불리언은 "할 수 있다" 만 말하고 "어떻게" 는 말하지 못한다. 그래서 코어가
    // 그 뒤에 무슨 SQL 을 낼지 알아야 했고, mobius/db_bootstrap.js 가
    // `SET PERSIST max_connections = N` 을 코어에서 문자열로 만들고 있었다.
    // 능력이 참인 다른 백엔드가 붙으면 그 문장이 그대로 그쪽으로 날아간다 —
    // 이름 비교보다 더 나쁘다. 이름 비교는 조용히 건너뛰기라도 했다.
    //
    // 지금은 아래 ensureConnectionCeiling 이 그 자리다. 코어는 필요한 수만
    // 넘기고, 무슨 문장을 낼지는 어댑터가 정한다.

    transaction: true,
    rowLock: true,         // SELECT ... FOR UPDATE [NOWAIT]

    // 서버가 SELECT 하나를 시간으로 끊어 줄 수 있는가.
    // MySQL 은 MAX_EXECUTION_TIME 힌트로 된다 — 서버가 그 문장만 중단하고
    // ER_MAX_EXECUTION_TIME_EXCEEDED(3024) 를 돌려주며 커넥션은 살아 있다.
    //
    // 드라이버 타임아웃(execute 의 opts.timeoutMs)과 헷갈리면 안 된다. 그쪽은
    // 커넥션을 죽인다 — 한 번 걸리면 뒤이은 질의가 전부
    // PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR 로 연쇄 실패한다(로컬 실측).
    // 그래서 "한 문장만 끊고 계속 일한다" 는 용도에는 이 힌트를 쓴다.
    statementTimeout: true
};

// 문장 단위 시간 상한을 거는 힌트를 만든다. 능력이 없으면 null 을 준다.
// knex 의 .hintComment() 에 넣는다.
// 이 백엔드는 리소스 타입을 가리지 않는다. mobiusdb.sql 에 모든 본문 테이블이
// 있다(test/usesqlite-single-reader.test.js 가 대조한다).
//
// **null 이 "제한 없음" 이다.** 목록을 적으면 그 목록에 없는 타입의 CREATE 가
// 501 로 나간다. 501 을 내보내는 게이트는 fail-open 이어야 하므로, 새 어댑터가
// 이 값을 아예 빠뜨려도(undefined) 파사드는 제한 없음으로 읽는다.
// 여기서 굳이 null 을 적는 것은 어댑터들의 export 표면을 같게 두기 위해서다 —
// 한쪽에만 있는 export 가 생기면 코어가 "이 백엔드면 이것도 있다" 를 알게 된다.
exports.supportedResourceTypes = null;

exports.statementTimeoutHint = function (ms) {
    var n = parseInt(ms, 10);
    if (!(n > 0)) { return null; }
    return 'MAX_EXECUTION_TIME(' + n + ')';
};

// 힌트 조각들을 SELECT 뒤에 넣을 한 덩어리로 만든다. 붙일 것이 없으면 빈 문자열.
//
// **감싸는 문법도 방언이다.** 코어가 `'/*+ ' + hints.join(' ') + ' */ '` 를 직접
// 만들고 있었는데, 그 `/*+ */` 는 MySQL(과 Oracle) 표기다. 힌트 조각은 이미
// 어댑터가 주고 있었으므로 코어에 남은 것은 감싸는 법 하나였고, 그것 때문에
// `[a, b].filter(Boolean)` 과 `hints ? ... : ''` 라는 갈래가 코어에 있었다.
//
// 뒤에 공백을 하나 붙여 돌려준다 — 호출부가 'select ' + block + 나머지 로
// 이어 붙이기 때문이다. 빈 문자열일 때 공백을 붙이면 SQL 에 이중 공백이 남는다.
// 배열이 아닌 것이 와도 던지지 않는다. 이 값은 질의를 **만드는** 동안 불리는데,
// 거기서 던지면 그 예외가 facade.run 의 try 를 우회해 워커를 죽인다
// (mobius/db/index.js 의 builder() 주석 참고).
exports.optimizerHintBlock = function (hints) {
    var live = Array.isArray(hints) ? hints.filter(Boolean) : [];
    return live.length ? '/*+ ' + live.join(' ') + ' */ ' : '';
};

// 리소스 경로끼리 비교할 때 붙일 콜레이션 조각.
//
// mobiusdb.sql 에서 lookup.pi 는 utf8mb3_general_ci, lookup.ri 는 utf8mb3_bin
// 이다. 둘을 그냥 조인하면 ER_CANT_AGGREGATE_2COLLATIONS 로 죽는다.
// 기존 코드가 쓰던 'where pi = ?' 는 pi 쪽 콜레이션(대소문자 무시)으로
// 비교됐으므로, 조인으로 바꿔도 같은 결과가 나오도록 general_ci 를 쓴다.
// 이 어댑터가 conf.json 에서 **자기 것으로** 읽는 설정.
//
// dbpass 가 여기로 왔다. 예전에는 코어 표(mobius/conf_schema.js)에 있었고
// mobius.js 가 global.usedbpass 로 옮겨 app.js 6곳이 connect 인자로 넘겼다.
// 비밀번호는 연결 좌표이고, 연결 좌표는 백엔드의 것이다 — SQLite 에는 그
// 개념이 아예 없다. sqlite 어댑터가 저널 모드를 읽는 것과 같은 자리다.
//
// **키 이름은 그대로 둔다.** 배포된 conf.json 이 이미 이 철자로 갖고 있고,
// 이름을 바꾸면 그 파일들이 전부 비밀번호를 잃는다.
//
// 풀 크기(dbConnectionLimit)와 대기열(dbQueueLimit)은 아직 코어 표에 있다.
// MySQL 전용 값이지만 mobius/pool_sizing.js 가 그 값으로 max_connections
// 바닥을 계산하므로 코어도 읽어야 한다. 그 얽힘을 푸는 것은 별도 작업이다.
exports.confSchema = {
    dbpass: {
        group: '저장소',
        tier: 'user',
        type: 'string', dflt: '', secret: true, exposed: false, apply: 'restart',
        label: 'DB 비밀번호',
        help: '값을 화면으로 내보내지 않는다. 길이도 주지 않는다.'
    },
    // 데이터베이스 이름. 기본은 mobiusdb. MySQL 시험 레인(test/mysql/, npm run test:mysql)이
    // 같은 서버의 별도 DB(mobiusdb_test)에 스키마를 새로 깔고 실제로 실행하려고 만들었다
    // (2026-09-06, 남은 일 §7.1). 운영에서 이름을 바꿀 일은 거의 없다 — 고급 키.
    dbName: {
        group: '저장소',
        type: 'string', dflt: 'mobiusdb', apply: 'restart',
        label: 'DB 이름',
        help: '접속할 데이터베이스 이름. 시험 레인은 mobiusdb_test 를 쓴다.'
    }
};

// 코어가 읽은 conf 를 받는다. **어느 키를 볼지는 여기가 정한다.**
exports.applyConf = function (c) {
    conf = c || {};
};

// ri 컬럼 자체의 콜레이션. **경로 비교용(pathCollate)과 다르다.**
//
// pathCollate 는 pi 와 ri 를 견주려고 대소문자를 무시하는 쪽(general_ci)에
// 맞춘 것이다. 그런데 골격의 sk_ri 를 다른 테이블의 ri 와 조인할 때는
// 그 반대가 필요하다 — lookup.ri 도 cnt.ri 도 utf8mb3_bin 이라, ci 로 캐스트된
// 값을 그대로 조인하면 ER_CANT_AGGREGATE_2COLLATIONS 로 죽는다.
//
// 두 콜레이션이 한 스키마에 공존하는 것이 이 저장소의 사정이고, 그래서
// "어느 쪽에 맞출 것인가" 를 자리마다 골라야 한다. 그 선택지를 어댑터가 준다.
//
// ── 2026-09-06 이후: 둘 다 빈 조각이다 ──────────────────────────────────
// 마이그레이션 018 이 pi · sri · spi · rn 을 ri 와 같은 utf8mb3_bin 으로 맞췄다.
// 그 뒤로 캐스트는 필요 없을 뿐 아니라 **해롭다** — 골격 컬럼을 general_ci 로
// 캐스트한 채 `l.pi = s.sk_ri` 를 하면 이제 bin 인 l.pi 쪽을 변환해야 해서
// (pi, not_cin) 인덱스를 못 타고 재귀마다 풀스캔이 된다. 018 을 적용한 직후
// 배포 discovery 가 거의 전부 30초 타임아웃(400-67)이었다(2026-09-06 19:47 KST,
// 26건 중 24건). 실측: ci 캐스트 30,019ms 타임아웃 / 캐스트 없음 931ms / bin 캐스트 42ms.
// 대소문자만 다른 경로를 UNION 이 하나로 접던 부수 효과도 사라진다 — 그것들은
// 이제 서로 다른 리소스다(oneM2M). 위 주석은 그 전의 사정이다.
// test/discovery-cte.test.js 가 캐스트 부재를 잠근다.
exports.riCollate = function () {
    return '';
};

exports.pathCollate = function () {
    return '';
};

// 옵티마이저에게 인덱스를 강제한다.
//
// 왜 필요한가: PRIMARY KEY 가 (pi, ri, ty) 라 pi 만 등치로 잡히고 ty 는
// 범위에 못 들어간다. lookup 밖의 컬럼(lbl 등)을 걸러야 하면 옵티마이저가
// 클러스터드 PRIMARY 를 골라 부모마다 CIN 을 전부 읽는다.
// 배포 서버 실측(2026-08-29): lbl 필터가 60초 초과 → 강제 시 840ms.
exports.indexHint = function (name) {
    if (!name) { return ''; }
    return ' force index (' + name + ')';
};

// 지정한 별칭 사이에 해시 조인을 쓰지 말라는 힌트. MySQL 8.0.18+.
//
// 재귀 CTE 에서 필요하다. 옵티마이저가 값이 희소한 분기에서 "작은 인덱스를
// 통째로 훑고 상대 쪽으로 해시를 만드는" 계획을 고르는데, 재귀는 반복마다
// 상대(새 행 집합)가 바뀌므로 그 해시를 매번 새로 만든다.
// 배포 서버 실측(2026-08-29): 골격 질의 15,584ms -> 4,856ms.
exports.noHashJoinHint = function (aliases) {
    if (!aliases || !aliases.length) { return null; }
    return 'NO_HASH_JOIN(' + aliases.join(', ') + ')';
};

// "이 행은 contentInstance(ty=4) 가 아니다" 를 재귀 CTE 가 인덱스로 탈 수 있는
// 형태로 돌려준다. discovery 골격이 트리를 넓힐 때 쓴다.
//
// 왜 ty <> 4 를 그대로 안 쓰는가: MySQL 의 재귀 CTE 안에서는 ref(등치) 접근만
// 되고 range 가 안 된다. `ty <> 4` 는 인덱스가 pi 까지만 잡히고 나머지가
// 필터로 밀려 부모마다 CIN 을 전부 읽는다 (배포 서버 실측 125,385ms).
// 그래서 lookup 에 가상 생성 컬럼 not_cin = (ty <> 4) 를 두고 등치로 묻는다.
//
// not_cin 은 INVISIBLE 이라 `select *` 에 나타나지 않는다. 눈에 보이면
// 리소스 조회 응답(m2m:cnt 등)에 그대로 실려 나간다 — 배포 서버에서 실제로
// 한 번 샜다. migrations/004 참고.
exports.notCinPredicate = function (alias) {
    return alias + '.not_cin = 1';
};

// 위 조건을 태울 인덱스 이름. 없으면 null.
exports.notCinIndexName = function () {
    return 'idx_lookup_pi_notcin';
};

// 수로 비교해야 하는 식을 감싼다.
//
// cin.cs 는 mobiusdb.sql 에서 int 라 그대로 비교하면 된다.
// (mobiusdb_sqlite.sql 은 TEXT 라 캐스팅이 필요하다 — 그쪽 어댑터 참고)
exports.numericExpr = function (expr) {
    return expr;
};

// 한 컨테이너에서 (ct, ri) 경계 이하인 cin 을 오래된 것부터 k 건 지우는 한 문장(파사드의 deleteCinUpTo,
// 바인딩 [pi, ct, ct, ri, k]). 숨은 cin 의 정리가 쓰던 문장이다 — cin_window.purge 는 2026-12-24 부터 쓰지 않는다
// (sql/counters.js 의 delete_cin_upto).
// MySQL 은 DELETE 에 ORDER BY ... LIMIT 을 받는다. (pi, ty, ct) 인덱스가 ri(PK)까지 담고 있어 정렬이 인덱스 순서
// 그대로다 — 자식 수와 상관없이 앞의 몇 행만 읽는다(test/mysql/cin-window 가 EXPLAIN 과 핸들러 읽기로 본다).
// **INDEX 힌트가 필요하다.** 단일 표 DELETE 의 옵티마이저는 ORDER BY 를 인덱스 고르기에 넣지 않고 PRIMARY(pi, ri, ty)를
// 골라 그 컨테이너의 자식 전부를 읽고 정렬한다 — 같은 조건의 SELECT 는 (pi, ty, ct) 를 고르는데도 그렇다(8.0.45 로컬
// 실측: 자식 3,000 건에서 힌트 없이 Handler_read_next 2,998 · Sort_rows 2,998, 힌트로 Handler_read_key 2).
// 단일 표 DELETE 문법에는 FORCE INDEX 자리가 없어 옵티마이저 힌트(8.0.20+)로 준다.
exports.deleteCinUpToSql = function () {
    return 'delete /*+ INDEX(`lookup` `idx_lookup_pi_ty_ct`) */ from `lookup`' +
           ' where `pi` = ? and `ty` = 4 and (`ct` < ? or (`ct` = ? and `ri` <= ?))' +
           ' order by `ct` asc, `ri` asc limit ?';
};

// 서버가 동시 접속을 최소 floor 개까지 받게 한다. **올리기만 한다.**
//
// ── 왜 어댑터가 갖는가 ──────────────────────────────────────────────────
// 코어는 "몇 개가 필요한가" 만 안다(mobius/pool_sizing.js 가 풀 크기 x 프로세스
// 수로 계산한다). 그 수를 어떤 문장으로 서버에 거는지는 백엔드마다 다르다 —
// MySQL 은 SET PERSIST, PostgreSQL 은 ALTER SYSTEM SET, SQLite 는 그런 개념이
// 아예 없다. 코어가 그중 하나를 알면 다른 백엔드에서 틀린 문장을 낸다.
//
// 예전에는 capabilities.serverTuning 불리언이었고, 코어가 그 뒤에서 직접
// SET PERSIST 를 만들었다. 능력이 참인 두 번째 백엔드가 붙는 순간 MySQL 문장이
// 그쪽으로 날아가는 구조였다.
//
// ── 왜 올리기만 하는가 ──────────────────────────────────────────────────
// 높은 것은 해가 없다. MySQL 은 실제 접속만큼만 자원을 쓴다. 반대로 내리면
// 그 여유를 쓰던 다른 클라이언트를 끊는다 — 운영자나 관리 UI 가 바닥 위로
// 올려 둔 값을 앱이 되돌리면 안 된다.
//
// ── 왜 SET PERSIST 인가 ────────────────────────────────────────────────
// mysqld-auto.cnf 에 적혀 재기동을 넘어 살아남는다. SET GLOBAL 은 재기동하면
// 사라지고, my.cnf 는 root 로 파일을 고쳐야 한다.
//
// callback(null, {applied, before, after}) / callback(true, err)
exports.ensureConnectionCeiling = function (floor, handle, callback) {
    exports.execute(handle, 'select @@global.max_connections as n', [],
        function (err, rows) {
            if (err) { return callback(true, exports.normalizeError(err)); }

            var now = (rows && rows[0]) ? Number(rows[0].n) : 0;
            if (now >= floor) {
                return callback(null, { applied: false, before: now, after: now });
            }

            // SET PERSIST 는 바인딩을 받지 않는다 — 변수 이름도 값도 자리표가
            // 될 수 없다. floor 는 코어가 계산한 정수라 클라이언트 입력이
            // 섞이지 않지만, 그 전제를 여기서 한 번 더 못박는다.
            var n = parseInt(floor, 10);
            if (!(n > 0)) {
                return callback(true, { code: 'UNKNOWN', message: '바닥값이 양의 정수가 아니다: ' + floor });
            }

            exports.execute(handle, 'SET PERSIST max_connections = ' + n, [],
                function (serr) {
                    if (serr) { return callback(true, exports.normalizeError(serr)); }
                    callback(null, { applied: true, before: now, after: n });
                });
        });
};

// 마이그레이션이 바꾼 세션 설정을 서버 기본값으로 되돌린다(tools/migrate.js 의 apply 가 하나 끝날 때마다).
//
// 러너는 커넥션 하나로 여럿을 돈다. 020 이 INSTANT ALTER 가 잠금을 오래 기다리지 않게 건
// lock_wait_timeout = 10 이 같은 --apply 의 다음 마이그레이션에 그대로 남았다(2026-12-10 실측). 몇 시간짜리
// 재작성이 그 뒤에 오면 끝의 배타 잠금을 10초만 기다리고 통째로 되돌려진다. 기동 경로(db_bootstrap)는
// 그 커넥션을 요청 풀에 돌려준다.
//
// 마이그레이션이 바꾸는 세션 변수는 이것 하나다(002 · 003 · 008 · 020). 새 마이그레이션이 다른 세션
// 변수를 바꾸면 여기에 더한다 — test/mysql/migrate-session.test.js 가 실제 MySQL 로 본다.
exports.resetSession = function (handle, callback) {
    exports.execute(handle, 'SET SESSION lock_wait_timeout = DEFAULT', [], function (err) {
        if (err) { return callback(true, exports.normalizeError(err)); }
        callback(null, { reset: ['lock_wait_timeout'] });
    });
};

// 표의 한 컬럼에 그 컬럼 **하나짜리** 유일 인덱스(PRIMARY 포함)가 있는가 — 지금 연결한 DB 의 information_schema 로 본다.
// 두 컬럼 이상인 유일 인덱스는 그 컬럼의 유일을 보장하지 않으므로 아니다. 함수 인덱스의 조각은 column_name 이 NULL 이라
// count(*) 에는 들고 max() 에는 안 든다.
// callback(null, true|false) / callback(true, err)
exports.uniqueColumn = function (handle, table, column, callback) {
    exports.execute(handle,
        'select index_name as name, count(*) as n, max(column_name) as col from information_schema.statistics' +
        ' where table_schema = database() and table_name = ? and non_unique = 0 group by index_name',
        [table], function (err, rows) {
            if (err) { return callback(true, exports.normalizeError(err)); }
            callback(null, (rows || []).some(function (r) { return Number(r.n) === 1 && r.col === column; }));
        });
};

exports.connect = function (callback) {
    var limit = (typeof global.use_db_connection_limit === 'number')
        ? global.use_db_connection_limit : 100;
    var queue = (typeof global.use_db_queue_limit === 'number')
        ? global.use_db_queue_limit : 0;

    pool = mysql.createPool({
        host: HOST,
        port: PORT,
        user: USER,
        // 예전에는 mobius.js 가 conf.dbpass 를 global.usedbpass 로 옮기고
        // app.js 가 그것을 인자로 넘겼다. 지금은 applyConf 가 준 **같은 conf
        // 객체**에서 직접 읽는다. undefined 와 '' 는 드라이버에게 같은 값이다
        // (ConnectionConfig 가 options.password || undefined 로 받는다).
        password: (typeof conf.dbpass === 'string') ? conf.dbpass : '',
        database: (typeof conf.dbName === 'string' && conf.dbName) ? conf.dbName : DATABASE,
        // 풀 크기와 대기열 한도는 conf.json 으로 뺐다(mobius/conf_schema.js).
        // 기본값은 예전에 박혀 있던 값 그대로라 설정을 안 넣으면 동작이 같다.
        //
        // **queueLimit 0 은 무제한이고 그 큐에는 타임아웃이 없다.**
        // 아래 Pool.js:222 가 `if (this.config.queueLimit && ...)` 로 검사해
        // 0 이면 한도 분기를 건너뛰고, acquireTimeout 은 connect/changeUser/ping
        // 에만 걸려 큐 대기에는 관여하지 않는다. 풀이 마르면 요청이 응답도
        // 에러도 없이 영원히 매달린다 — mobius.js 의 use_db_queue_limit 주석 참고.
        connectionLimit: limit,
        waitForConnections: true,
        debug: false,
        queueLimit: queue,

        // ── 드라이버 기본값에 기대지 않는다 ──────────────────────────────
        //
        // acquireTimeout 이 여기 있었다. **mysql2 에는 없는 옵션이라** 만나면
        // 커넥션 설정마다 경고를 stderr 에 찍고 값을 버린다 — 워커 25개가
        // 기동 때마다 줄을 뿌린다. mysqljs 에서도 큐 대기에는 관여하지 않고
        // connect/changeUser/ping 에만 걸렸으므로 잃는 것이 없다.
        //
        // decimalNumbers — MySQL 은 정수 컬럼의 SUM() 을 NEWDECIMAL 로
        // 돌려준다. mysqljs 는 그것을 Number 로 캐스팅하는데
        // (RowDataPacket.js:96-104), mysql2 는 기본값 false 라 **문자열**로
        // 낸다(lib/parsers/text_parser.js:51-56). 실측:
        //     mysql  : [{"sum(cbs)":21048}]
        //     mysql2 : [{"sum(cbs)":"21048"}]
        // 스키마에 DECIMAL 컬럼은 없지만 SUM() 이 그 통로다. GET /total_cbs 가
        // 이 행을 responder 를 안 거치고 JSON.stringify 로 직송하므로
        // 응답의 숫자가 문자열로 바뀐다.
        decimalNumbers: true,

        // charset — 두 드라이버의 기본 커넥션 문자셋이 다르다. 실측:
        //     mysql  charsetNumber 33  -> utf8mb3 / utf8mb3_general_ci
        //     mysql2 charsetNumber 224 -> utf8mb4 / utf8mb4_unicode_ci
        // 스키마는 utf8mb3 다(mobiusdb.sql 의 DEFAULT CHARSET=utf8).
        // 커넥션이 utf8mb4 가 되면 4바이트 문자가 든 바인딩이 utf8mb3 컬럼과
        // 비교될 때 0행이 아니라 ER_CANT_AGGREGATE_2COLLATIONS(1267) 로 터진다.
        //
        // 도달 경로는 **discovery 질의문자열**이다 — Express 의 query parser 가
        // 퍼센트 인코딩을 디코딩하므로 ?lbl=%F0%9F%98%80 이 4바이트로 들어온다.
        // (리소스 경로는 도달하지 못한다: 원시 바이트는 Node 가 400 으로 끊고
        //  퍼센트 인코딩은 안 풀린다. MQTT/WS 는 ERR_UNESCAPED_CHARACTERS)
        //
        // **스키마를 utf8mb4 로 옮기면 이 줄을 같이 걷어내야 한다.**
        charset: 'UTF8_GENERAL_CI'
    });

    // **어디에 붙을 것인지 한 줄 남긴다. 비밀번호는 적지 않는다.**
    //
    // 좌표가 코어의 인자에서 사라졌으므로, 이 줄이 없으면 잘못된 자리로 붙는
    // 사고가 '[db.connect] No Connection' 한 줄로만 드러난다. 지금까지 MySQL
    // 경로는 기동 로그가 하나도 없었다(sqlite 는 'connected' 를 찍는다).
    //
    // createPool 은 소켓을 열지 않는다 — 이 줄은 "붙었다" 가 아니라 "이
    // 좌표로 붙을 것이다" 다. 실제 실패는 첫 getConnection 에서 난다.
    console.log('[db/mysql] pool ' + USER + '@' + HOST + ':' + PORT + '/' + ((typeof conf.dbName === 'string' && conf.dbName) ? conf.dbName : DATABASE) +
                ' (풀 ' + limit + ', 대기열 ' + queue + ')');

    callback('1');
};

exports.getConnection = function (callback) {
    if (pool == null) {
        console.error('[db/mysql] not connected');
        callback('500-5');
        return;
    }
    pool.getConnection(function (err, connection) {
        if (err || !connection) { callback('500-5'); }
        else { callback('200', connection); }
    });
};

exports.release = function (handle) {
    if (handle && typeof handle.release === 'function') { handle.release(); }
};

// 요청 처리용 기본 타임아웃. 한 요청이 커넥션을 무한정 붙잡지 못하게 한다.
var DEFAULT_TIMEOUT_MS = 60000;

exports.execute = function (handle, sql, bindings, callback, opts) {
    var q = { sql: sql, values: bindings };

    // opts.timeoutMs === 0 이면 타임아웃을 걸지 않는다.
    // 스키마 마이그레이션(ALTER TABLE ADD INDEX)이 그런 경우다 — 5740만 행
    // 테이블에서는 수십 분이 걸리는데, 60초에 드라이버가 커넥션을 끊어도
    // MySQL 은 DDL 을 계속 진행한다. 그러면 러너는 실패로 보고하고 이력도
    // 안 남기는데 인덱스는 만들어지는, 최악의 어긋난 상태가 된다.
    // (2026-08-28 배포 서버에서 실제로 발생)
    var t = (opts && opts.timeoutMs !== undefined) ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    if (t) { q.timeout = t; }

    // ── 콜백을 한 번만 통과시킨다 ────────────────────────────────────────
    //
    // mysqljs 2.18.1 은 드라이버 타임아웃 에러에 fatal=true 를 달아 커넥션을
    // 파기했다(lib/protocol/Protocol.js:162-163). 그래서 콜백이 한 번뿐이었다.
    // **mysql2 는 fatal 을 안 달고 명령을 큐에서 빼지도 않는다**
    // (lib/commands/query.js:349-364). 타임아웃으로 한 번, 나중에 실제 응답이
    // 오면 또 한 번 부른다. 가짜 MySQL 서버로 실측했다:
    //
    //     mysql  / 타임아웃 뒤 소켓 끊김   cb 1회
    //     mysql2 / 타임아웃 뒤 소켓 끊김   cb 2회
    //     mysql2 / 타임아웃 뒤 ERR 패킷    cb 2회
    //
    // 두 번째 호출은 파사드를 그대로 지나 호출부까지 간다. 실제 저장소 파일로
    // 추적한 경로: db/index.js -> sql_action.js -> resource.js 에서
    // **db.release(connection) 이 두 번**. 커넥션이 두 번 반납되면 그 사이
    // 다른 요청이 빌려간 것을 빼앗는다.
    callback = once(callback, 'db/mysql execute');

    handle.query(q, function (err, rows) {
        if (err) {
            // ── 타임아웃의 fatal 의미를 되살린다 ─────────────────────────
            //
            // once 는 그물이지 원인 수정이 아니다. mysql2 는 타임아웃 뒤에도
            // 명령을 큐에 남겨 두므로, 그 커넥션이 풀로 돌아가면 다음에 빌린
            // 요청의 질의가 **앞선 문장이 끝날 때까지 큐에서 대기한다.**
            // mysqljs 는 fatal=true 로 그 커넥션을 풀에서 빼 이런 일이 없었다.
            //
            // destroy 는 PoolConnection 을 풀에서도 빼므로, 이후의
            // db.release(handle) 는 _pool 이 null 이라 무해하게 반환된다.
            // 비용은 타임아웃마다 커넥션 하나를 새로 맺는 것인데, 60초 질의는
            // 드물어야 정상이므로 감당할 수 있다.
            if (err.code === 'PROTOCOL_SEQUENCE_TIMEOUT' &&
                handle && typeof handle.destroy === 'function') {
                try { handle.destroy(); }
                catch (e) { console.error('[db/mysql] 타임아웃 커넥션 파기 실패: ' + e.message); }
            }
            return callback(err, null);
        }
        callback(null, rows);
    });
};

// SELECT 는 배열 그대로, 쓰기는 {affectedRows, insertId}.
// mysql 드라이버가 이미 이 형태라 통과시키되 계약을 명시적으로 고정한다.
exports.normalizeResult = function (raw) {
    if (Array.isArray(raw)) { return raw; }
    return {
        affectedRows: raw && raw.affectedRows !== undefined ? raw.affectedRows : 0,
        insertId: raw ? raw.insertId : undefined
    };
};

exports.normalizeError = function (err) {
    if (!err) { return { code: 'UNKNOWN' }; }

    // 원본 드라이버 코드를 보존한다. 중립 코드로 덮어쓰면 백엔드 고유
    // 조건(락 충돌 등)을 상위에서 복구할 방법이 사라진다.
    var driverCode = err.code;

    var code = 'UNKNOWN';
    if (err.code === 'ER_DUP_ENTRY') { code = 'DUPLICATE_KEY'; }
    else if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_ROW_IS_REFERENCED_2') { code = 'FK_VIOLATION'; }
    else if (err.code === 'ER_BAD_NULL_ERROR') { code = 'NOT_NULL'; }
    else if (err.code === 'ER_LOCK_NOWAIT' || err.errno === 3572) { code = 'LOCK_CONFLICT'; }
    else if (err.code === 'ER_LOCK_DEADLOCK' || err.errno === 1213) { code = 'LOCK_CONFLICT'; }
    else if (err.code === 'ER_LOCK_WAIT_TIMEOUT' || err.errno === 1205) { code = 'LOCK_TIMEOUT'; }

    // 문장 시간 상한에 걸렸다(MAX_EXECUTION_TIME 힌트).
    //
    // **이름은 ER_QUERY_TIMEOUT 이다.** 코어가 ER_MAX_EXECUTION_TIME_EXCEEDED
    // 라고 쓰고 있었는데 이 드라이버에는 없는 이름이라 죽은 가지였다.
    // errno 3024 로만 걸리고 있었다.
    else if (err.code === 'ER_QUERY_TIMEOUT' || err.errno === 3024) { code = 'STATEMENT_TIMEOUT'; }

    // 인덱스가 없다. 코드만 올리고 마이그레이션을 안 돌린 경우다.
    // 드라이버의 상수 이름에 오타가 있다(EXITS) — MySQL 쪽 표기 그대로다.
    else if (err.code === 'ER_KEY_DOES_NOT_EXITS' || err.errno === 1176 ||
             /Key '[^']*' doesn't exist/i.test(err.sqlMessage || err.message || '')) {
        code = 'MISSING_INDEX';
    }

    // err.constraint 는 부분 문자열 비교용 힌트다. 동등 비교하면 안 된다 —
    // MySQL 5.7 은 "aei_UNIQUE", MySQL 8 은 "ae.aei_UNIQUE", SQLite 는 "aei" 를 준다.
    // 테이블 접두사를 떼어 최소한의 공통 형태로 맞춘다.
    //
    // **인덱스 부재에는 붙이지 않는다.** 1176 의 서버 메시지가
    // "Key 'idx_lookup_pi_notcin' doesn't exist in table 'lookup'" 이라 아래
    // 정규식에 그대로 걸린다. 그러면 인덱스 이름이 **중복키 제약 이름인 척**
    // 달려서 코어로 간다. 지금은 isAeiDuplicate 가 isDuplicateKey 안쪽에만
    // 있어 도달하지 않지만, 그 가둠이 풀리면 곧바로 오진이 된다.
    var constraint = null;
    if (code !== 'MISSING_INDEX') {
        var m = /key '([^']+)'/i.exec(err.sqlMessage || err.message || '');
        if (m) { constraint = m[1].replace(/^.*\./, ''); }
    }

    err.driverCode = driverCode;
    err.code = code;
    err.constraint = constraint;
    return err;
};

exports.begin = function (handle, callback) { handle.beginTransaction(callback); };
exports.commit = function (handle, callback) { handle.commit(callback); };
exports.rollback = function (handle, callback) { handle.rollback(callback); };

// 풀을 닫는다. 운영 코드는 부르지 않는다 — 프로세스가 끝날 때 같이 닫힌다.
// MySQL 시험 레인(test/mysql/)이 시험 프로세스를 끝내려고 쓴다: 풀이 열려 있으면
// node --test 의 자식 프로세스가 종료하지 못해 러너가 영원히 기다린다.
exports.end = function (callback) {
    var p = pool; pool = null;
    if (!p) { return callback && callback(null); }
    p.end(function (err) { if (callback) { callback(err || null); } });
};
