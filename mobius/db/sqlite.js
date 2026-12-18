'use strict';
// SQLite 어댑터. 풀이 없고 워커당 핸들 하나를 공유한다.
//
// capabilities.transaction 이 false 인 이유:
//   핸들이 하나뿐이라 비동기 호출이 겹치면 서로 다른 논리적 트랜잭션이
//   같은 핸들에서 뒤섞인다. 현재 코드도 SQLite 경로에서는 트랜잭션을
//   쓰지 않으므로 false 선언이 곧 기존 동작 보존이다.
//   제대로 지원하려면 핸들 풀이나 직렬화 큐가 필요하다 — 후속 작업.
//
// capabilities.rowLock 이 false 인 이유:
//   SQLite 는 파일 단위 단일 라이터라 행 잠금 개념이 없다.
//   knex 는 forUpdate() 를 자동 생략하지만 noWait() 은 예외를 던지므로
//   호출부가 db.can('rowLock') 으로 검사해야 한다.

var fs = require('fs');
var path = require('path');

// 드라이버는 **connect 할 때** 적재한다. 파일을 읽을 때가 아니다.
//
// ── 왜 미루나 ───────────────────────────────────────────────────────────
// 파사드(mobius/db/index.js)는 디렉터리의 어댑터를 **전부** require 한다.
// 그래야 "파일 하나를 두면 붙는다" 가 성립한다. 그런데 그러면 MySQL 로 도는
// 배포에서도 이 파일이 로드되고, 최상단의 require('sqlite3') 가 네이티브
// 애드온을 실제로 적재한다 — 25개 프로세스가 전부, 한 번도 안 쓰면서.
//
// 배포 실측 (같은 node_modules 를 보는 사본 둘로 10회씩):
//   프로세스당 RSS 약 0.55MB (원본 중앙값 48.24MB / 뺀 쪽 47.69MB)
//   프로세스당 require 9.4~10.2ms + verbose() 0.7~0.9ms
//   require.cache 항목 4개 -> 0개
//
// 25 프로세스를 단순히 곱하면 14MB 지만 **그렇게 계산하면 안 된다** —
// 네이티브 애드온의 코드 페이지는 OS 가 프로세스끼리 공유하므로 실제로
// 아끼는 물리 메모리는 그보다 적다. 기동 CPU 는 프로세스당 약 10ms 다.
//
// 요청당 이득은 **0 이다.** 배포는 MySQL 이라 이 어댑터의 execute 가 한 번도
// 안 불린다. 질의 성능이 좋아진다고 말하면 거짓말이다.
//
// 덤이 하나 있다: sqlite3 가 빌드되지 않은 장비에서도 MySQL 배포가 뜬다.
// 지금은 파사드 로드 자체가 실패해 백엔드와 무관하게 기동이 죽는다.
//
// ── verbose() 는 켠 채로 둔다 ───────────────────────────────────────────
// 끄면 에러 스택이 한 줄로 줄어 원인 추적이 사실상 불가능해진다.
// 실측: 켜면 `--> in Database#all('select ... ', [...])` 와 호출 지점을 포함해
// 7줄, 끄면 `Error: SQLITE_ERROR: no such table: x` 한 줄뿐이고 JS 프레임이
// 하나도 안 남는다. SQLite 는 개발용이라 그 스택이 곧 개발 편의다.
//
// 성능을 잴 때만 MOBIUS_SQLITE_VERBOSE=0 으로 끈다 — 추적기가 질의마다
// new Error 3회 + util.inspect 5회를 하므로(node_modules/sqlite3/lib/trace.js),
// 켠 채로 재면 SQLite 가 실제보다 느리게 보인다
// (실측 db.all 호출당 41.8~45.2us -> 18.9~22.2us).
var sqlite3 = null;

function load_driver() {
    if (sqlite3) { return sqlite3; }
    var mod = require('sqlite3');
    // 기본은 켜짐. 명시적으로 '0' 일 때만 끈다.
    sqlite3 = (process.env.MOBIUS_SQLITE_VERBOSE === '0') ? mod : mod.verbose();
    return sqlite3;
}

var db = null;

// 테스트가 실제 개발 DB 를 건드리지 않도록 경로를 열어 둔다.
var DB_PATH = process.env.MOBIUS_SQLITE_PATH || './mobius.db';

exports.name = 'sqlite';
exports.knexClient = 'sqlite3';

// 이 백엔드의 스키마 파일. **절대경로다.**
// 예전에는 맨 파일명('mobiusdb_sqlite.sql')이었고 파일은 mobius/ 에 있었다.
// 그러면 소비자가 저마다 디렉터리를 붙여야 해서, "스키마가 어디 사는지" 를
// 아는 곳이 12곳으로 흩어졌다(이 파일, 테스트 11곳). 파일을 옮기면 전부
// 깨지고, 새 백엔드는 자기 .sql 을 코어 디렉터리에 두게 된다.
//
// 이제 경로를 여기서 끝낸다. 소비자는 이 값을 그대로 읽으면 되고,
// 디렉터리를 아는 곳은 이 줄 하나다.
exports.schemaPath = path.join(__dirname, 'mobiusdb_sqlite.sql');

exports.capabilities = {
    transaction: false,
    rowLock: false,

    // SQLite 에는 문장 단위 시간 상한을 거는 힌트가 없다.
    // (sqlite3_progress_handler 로 중단시킬 수는 있으나 node-sqlite3 가
    //  노출하지 않고, 임베디드 규모라 필요하지도 않다.)
    statementTimeout: false,

    // 리소스 타입 제한은 capabilities 가 아니라 아래 supportedResourceTypes 가
    // 말한다. boolean 으로 두면 "제한이 있다" 와 "무엇을 받는가" 가 두 파일에
    // 나뉘어 어긋난다 — 실제로 목록이 resource.js 에 있었다.
};

// 이 백엔드가 다룰 수 있는 리소스 타입 — **제한 없음(null)**, MySQL 과 같다.
//
// 2026-12-08 까지는 ['1','2','3','4','5','23'](acp · ae · cnt · cin · cb · sub)만 받고
// 나머지는 생성 전에 501-2 로 막았다. 본문 테이블이 mobiusdb_sqlite.sql 에 없었기
// 때문이다. grp · lcp · mgo · nod · csr · smd · mms · fcnt 를 mobiusdb.sql 과 같은
// 컬럼으로 넣어 그 이유가 없어졌다. mgmtObj(13) 는 type_resolver 가 백엔드와 무관하게
// 400 으로 막는다 — 두 백엔드가 같은 답을 낸다.
//
// 목록을 다시 둘 수는 있다(새 타입을 MySQL 에만 먼저 넣을 때). 그때 극성을 지킨다 —
// 이 값을 **선언하지 않거나 null 로 두는 것**이 "제한 없음" 이고, 목록을 적으면 그
// 밖의 타입이 501-2 가 된다. 게이트는 fail-open 이어야 한다(test/usesqlite-single-reader).
exports.supportedResourceTypes = null;

exports.statementTimeoutHint = function () { return null; };

// SQLite 에는 옵티마이저 힌트를 넣는 문법이 없다. 조각도 없고 감쌀 것도 없다.
// 이 어댑터의 힌트 함수들이 전부 null 을 주므로 목록은 언제나 비지만,
// **함수는 있어야 한다** — 없으면 코어가 "이 백엔드는 힌트가 없다" 를 알아야 한다.
exports.optimizerHintBlock = function () { return ''; };

// mobiusdb_sqlite.sql 은 pi / ri 를 같은(기본 BINARY) 콜레이션으로 만든다.
// 붙일 조각이 없다. MySQL 이 대소문자를 무시하는 것과 달리 SQLite 는
// 구분하지만, 이는 이 스키마가 원래 갖고 있던 성질이라 그대로 둔다.
exports.pathCollate = function () { return ''; };

// SQLite 스키마는 pi 와 ri 를 같은(기본 BINARY) 콜레이션으로 만든다. 그래서
// 붙일 조각이 없다 — pathCollate 와 같은 이유다. MySQL 쪽 주석 참고.
exports.riCollate = function () { return ''; };

// SQLite 에도 INDEXED BY 가 있으나 인덱스 이름이 MySQL 과 다르고,
// 임베디드 규모에서는 옵티마이저를 강제할 이유가 없다.
exports.indexHint = function () { return ''; };

// SQLite 에는 조인 알고리즘을 고르는 힌트가 없다 (중첩 루프만 쓴다).
exports.noHashJoinHint = function () { return null; };

// SQLite 는 조건을 그대로 쓴다.
//
// MySQL 쪽은 재귀 CTE 안에서 range 접근이 안 되어 가상 생성 컬럼(not_cin)이
// 필요했지만, SQLite 는 임베디드 규모라 그럴 이유가 없다. 그리고 SQLite 에는
// INVISIBLE 컬럼이 없어서 컬럼을 만들면 `select *` 응답에 그대로 새어 나간다.
// 조건만 다르고 질의 모양은 두 백엔드가 같다.
exports.notCinPredicate = function (alias) {
    return alias + '.ty <> 4';
};

exports.notCinIndexName = function () { return null; };

// 수로 비교해야 하는 식을 감싼다.
//
// mobiusdb_sqlite.sql 은 cin.cs 를 TEXT 로 선언한다(MySQL 은 int 다).
// SQLite 에서 TEXT 컬럼과 정수 리터럴을 비교하면 어느 쪽에도 수치 affinity 가
// 없어 변환이 일어나지 않고, 정수는 늘 텍스트보다 작다고 판정된다 —
// `10 <= cs` 가 모든 행에서 참이 되어 필터가 아무 일도 안 한다.
// 스키마를 고쳐도 이미 만들어진 DB 는 TEXT 그대로이므로 캐스팅이 필요하다.
exports.numericExpr = function (expr) {
    return 'CAST(' + expr + ' AS INTEGER)';
};

// 한 컨테이너에서 (ct, ri) 경계 이하인 cin 을 오래된 것부터 k 건 지우는 한 문장(파사드의 deleteCinUpTo,
// 바인딩 [pi, ct, ct, ri, k]). 숨은 cin 의 정리다(mobius/cin_window.js).
// SQLite 의 DELETE 는 ORDER BY ... LIMIT 을 받지 않는다(SQLITE_ENABLE_UPDATE_DELETE_LIMIT 없이 빌드됨 — 3.44.2 실측
// 문법 오류). 하위 질의로 고른다. 쓰는 문장은 시작할 때 쓰기 잠금을 잡으므로 고르기와 지우기 사이에 남이 끼지 않는다.
exports.deleteCinUpToSql = function () {
    return 'delete from lookup where ri in (select ri from lookup where pi = ? and ty = 4' +
           ' and (ct < ? or (ct = ? and ri <= ?)) order by ct asc, ri asc limit ?)';
};

// SQLite 에는 동시 접속 상한이라는 개념이 없다. 서버가 없고 프로세스가 파일을
// 직접 여니 "몇 개까지 받는가" 를 물을 대상이 없다. 그래서 아무것도 하지 않는다.
//
// **그래도 함수는 있다.** 없으면 파사드가 "이 어댑터는 이 기능이 없다" 를
// 알아야 하고, 그것을 알려면 다시 백엔드를 구분해야 한다. 두 어댑터의 export
// 표면이 같아야 코어가 조건 없이 부를 수 있다 —
// test/db-adapter-contract.test.js 가 그 표면을 대조한다.
// supportedResourceTypes 에 mysql 이 null 을 명시적으로 적는 것과 같은 이유다.
//
// 대응하는 손잡이가 아주 없는 것은 아니다. SQLite 에서 "동시에 여럿이 쓸 때
// 어떻게 하는가" 는 잠금 대기로 다루고, 그것은 connect 에서 busy_timeout 으로
// 이미 건다(sqliteBusyTimeoutMs). 성격이 달라 여기에 묶지 않는다.
exports.ensureConnectionCeiling = function (floor, handle, callback) {
    callback(null, { applied: false, reason: 'SQLite 에는 동시 접속 상한이 없다' });
};

// 마이그레이션이 바꾼 세션 설정을 되돌린다 — mysql 어댑터의 같은 함수 참조. SQLite 마이그레이션은
// 세션 설정(PRAGMA)을 바꾸지 않는다. 표면을 같게 두려고 함수는 갖는다.
exports.resetSession = function (handle, callback) {
    callback(null, { reset: [] });
};

// 설정값을 읽는다. 전역이 없으면(테스트 등) 기본값을 쓴다.
//
// 값은 PRAGMA 문에 **그대로 들어가므로** 반드시 허용 목록으로 거른다.
// PRAGMA 는 바인딩을 받지 않는다 — 자리표를 쓸 수 없다.
var JOURNAL_MODES = ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY', 'OFF'];
var SYNC_MODES = ['FULL', 'NORMAL', 'OFF', 'EXTRA'];

function pick_mode(value, allowed, fallback) {
    var v = String(value == null ? '' : value).toUpperCase();
    return allowed.indexOf(v) >= 0 ? v : fallback;
}

// 이 어댑터가 conf.json 에서 읽는 값. **설정 표에 이 어댑터가 직접 싣는다.**
//
// 예전에는 mobius/conf_schema.js 가 세 키를 직접 들고 있었고, mobius.js 가
// 그것을 global.use_sqlite_* 로 옮겼다. 코어 두 파일이 SQLite 전용 키 이름을
// 아는 셈이라, 튜닝 값을 갖는 세 번째 백엔드를 붙이려면 그 둘을 열어야 했다.
// "파일 하나를 두면 붙는다" 가 거기서 깨졌다.
//
// 부수 효과도 있었다 — 설정 표에 있으면 화면에 뜨므로, MySQL 로 도는 배포의
// 관리 콘솔이 SQLite 저널 모드·디스크 동기화·잠금 대기 세 칸을 보여줬다.
// 지금은 파사드가 **지금 고른 백엔드의 것만** 표에 싣는다.
var conf = {};

exports.confSchema = {
    sqliteJournalMode: {
        group: '저장소',
        type: 'enum', dflt: 'WAL', valid: ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY', 'OFF'],
        apply: 'restart',
        label: 'SQLite 저널 모드',
        help: '기본값인 rollback journal(DELETE)은 쓰는 동안 읽는 쪽을 전부 막는다. ' +
              '워커를 코어 수만큼 포크하므로 한 파일을 여러 프로세스가 연다. ' +
              'WAL 이면 읽기와 쓰기가 서로를 막지 않는다. ' +
              '**DB 파일에 영속되므로 이미 만든 파일도 매 기동 다시 건다.**'
    },
    sqliteSynchronous: {
        group: '저장소',
        type: 'enum', dflt: 'FULL', valid: ['FULL', 'NORMAL', 'OFF', 'EXTRA'],
        apply: 'restart',
        label: 'SQLite 디스크 동기화',
        help: 'MySQL 의 innodb_flush_log_at_trx_commit 에 해당한다. FULL 은 그것을 ' +
              '1 로 둔 것과 같은 판단이다 — 이 코드에는 커밋 유실을 흡수할 장치가 없다. ' +
              'WAL + NORMAL 은 응용 프로그램 충돌에는 안전하지만 전원 장애에서 꼬리를 잃는다.'
    },
    sqliteBusyTimeoutMs: {
        group: '저장소',
        type: 'number', integer: true, dflt: 50000,
        valid: function (v) { return v >= 0 && v <= 600000; },
        validHint: '0 ~ 600000 (ms)',
        apply: 'restart',
        label: 'SQLite 잠금 대기 한도(ms)',
        help: '다른 프로세스가 쓰는 중이면 얼마나 기다릴 것인가. ' +
              'MySQL 의 커넥션 대기에 해당한다.'
    }
};

// 코어가 conf 를 넘겨 준다. **어느 키를 읽을지는 여기가 정한다.**
// 코어는 db.applyConf(conf) 한 줄만 알고, 키 이름은 하나도 모른다.
exports.applyConf = function (c) {
    conf = c || {};
};

// 기본 WAL. 여러 프로세스가 한 파일을 여는 것이 이 배포의 전제다.
function journal_mode() {
    return pick_mode(conf.sqliteJournalMode, JOURNAL_MODES, 'WAL');
}

// 기본 FULL. MySQL 쪽에서 innodb_flush_log_at_trx_commit = 1 을 고른 것과
// 같은 판단이다 — 이 코드에는 커밋 유실을 흡수할 장치가 없다.
// WAL + NORMAL 은 응용 프로그램 충돌에는 안전하지만 전원 장애에서 꼬리를
// 잃는다. 그 차이를 감수할 이유가 아직 없다.
function synchronous() {
    return pick_mode(conf.sqliteSynchronous, SYNC_MODES, 'FULL');
}

// 잠긴 동안 얼마나 기다릴 것인가. MySQL 의 커넥션 대기에 해당한다.
function busy_timeout_ms() {
    var v = conf.sqliteBusyTimeoutMs;
    return (typeof v === 'number' && v >= 0) ? v : 50000;
}

// 좌표를 안 받는다. 예전 시그니처는 (conf, callback) 이었는데 그 conf 는
// **한 번도 안 읽히는 죽은 매개변수**였다 — 파사드가 MySQL 의 host/port/
// user/password 를 담아 넘겼고 이 백엔드에는 그런 개념이 없다.
//
// 더 나쁜 것은 그 이름이 모듈 스코프의 conf(applyConf 가 채우는 것)를
// **가리고 있었다**는 점이다. 본문이 journal_mode() 같은 모듈 함수를 거쳐
// 읽어서 지금까지 무해했을 뿐, 이 안에서 conf.sqliteJournalMode 를 직접
// 읽는 줄을 하나 더하는 순간 조용히 undefined 가 됐을 자리다.
exports.connect = function (callback) {
    // 드라이버를 여기서 적재한다. 실패는 **이 백엔드를 고른 경우에만** 난다.
    //
    // 예전에는 파일 최상단에서 적재해서, sqlite3 가 빌드 안 된 장비에서는
    // 백엔드와 무관하게 `require('mobius/db')` 자체가 던져 기동이 죽었다.
    // 지금은 MySQL 로 뜨면 이 함수에 오지도 않는다.
    //
    // 증상이 "기동이 안 된다" 에서 "DB 연결이 안 된다" 로 바뀌므로,
    // 원인을 잘못 짚지 않게 원문 메시지를 남긴다.
    try {
        load_driver();
    } catch (e) {
        console.error('[db/sqlite] sqlite3 를 못 불러왔다: ' + ((e && e.message) || e));
        console.error('    네이티브 애드온이 이 장비에 빌드돼 있는지 확인할 것' +
                      ' (npm rebuild sqlite3)');
        callback('0');
        return;
    }

    db = new sqlite3.Database(DB_PATH, function (err) {
        if (err) {
            console.error('[db/sqlite] ' + err.message);
            callback('0');
            return;
        }
        console.log('[db/sqlite] connected');

        // ── MySQL 튜닝 네 값에 대응하는 SQLite 설정 ──────────────────────
        //
        //   MySQL                             SQLite
        //   innodb_flush_log_at_trx_commit    PRAGMA synchronous
        //   sync_binlog                       (없다 — binlog 가 없다)
        //   transaction_isolation             (없다 — 언제나 직렬화다)
        //   max_connections / 풀 크기         busyTimeout (핸들이 하나뿐)
        //
        // journal_mode 는 MySQL 에 대응이 없지만 **여기서 가장 중요하다.**
        // 기본값 rollback journal 은 쓰는 동안 읽는 쪽을 전부 막는다.
        // app.js 가 백엔드와 무관하게 코어 수만큼 워커를 포크하므로
        // (배포 기준 24개) 한 파일을 여러 프로세스가 여는 전제가 그대로다 —
        // MySQL 쪽에서 커넥션 풀이 말라 멈추던 것과 같은 자리다.
        // WAL 이면 읽기와 쓰기가 서로를 막지 않는다.
        //
        // **journal_mode 는 DB 파일에 영속된다.** 한 번 WAL 로 바꾸면 그
        // 파일은 계속 WAL 이고, 반대로 이미 만들어진 파일은 이 코드를 넣어도
        // 여기서 바꿔 주지 않으면 옛 모드 그대로다. 그래서 매 기동 건다.
        // **콜백을 반드시 준다.** 콜백 없는 db.run · db.exec 가 실패하면 node-sqlite3 가
        // Database 에 'error' 를 뿜는데, 듣는 이가 없으면 EventEmitter 규약대로
        // **미처리 예외**가 되어 워커가 죽는다(실측 확인). 로그 한 줄로 끝날
        // 일이 프로세스 사망이 된다.
        //
        // journal_mode 는 실제로 실패할 수 있다 — 다른 커넥션이 트랜잭션을
        // 쥐고 있으면 전환이 거부된다. (유휴로 열려 있는 것만으로는 안 막힌다.)
        // 그때도 기동은 계속해야 한다. 모드가 안 바뀐 것뿐이고, 다음 기동에
        // 다시 시도한다.
        //
        // ── 하나씩, 앞 것이 끝난 뒤에 건다. 스키마와 연결 완료는 그 뒤다 ──
        // case_sensitive_like 는 **에러 없이 무시될 수 있다.** 같은 커넥션에 실행 중인 문장
        // (행을 내고 아직 finalize 되지 않은 문장)이 있으면 SQLite 가 LIKE 함수를 바꾸지
        // 못하고도 성공을 돌려준다. 그 커넥션은 닫힐 때까지 대소문자를 무시한다.
        // journal_mode 가 행을 하나 내는 PRAGMA 라, 넷을 기다리지 않고 한꺼번에 던지면
        // 그 틈이 생긴다 — 새 DB 에 18개 프로세스가 동시에 붙는 기동 10회에서 180개 중
        // 4개가 그랬다(2026-12-10 실측). 동시 기동이라 journal_mode 가 잠금을 기다리는
        // 동안 순서가 흐트러진다.
        //
        // **db.exec 로 건다.** exec 는 문장을 끝까지 돌리고 finalize 한 뒤에 콜백한다.
        // db.run 을 콜백으로 이어도 안 된다 — db.run 은 finalize 를 콜백 **뒤에** 하므로
        // 같은 틈이 남는다. 넷을 이어 붙인 exec 한 번도 안 된다 — 첫 실패에서 멈춰
        // 뒤의 PRAGMA 가 빠진다. test/sqlite-connect-pragma.test.js 가 진짜 드라이버로
        // 최악의 순서를 만들어 본다.
        var pragmas = [
            'PRAGMA foreign_keys = ON',
            'PRAGMA journal_mode = ' + journal_mode(),
            'PRAGMA synchronous = ' + synchronous(),
            // LIKE 를 대소문자 구분으로. MySQL 은 식별자·lbl 컬럼이 utf8_bin(migrations/018)이라
            // `lbl like '%"%tag1%"%'` 가 TAG1 을 찾지 않는데, SQLite LIKE 는 기본이 ASCII 대소문자
            // 무시라 같은 ?lbl= 이 백엔드마다 다른 결과를 냈다. `=` 는 원래 둘 다 구분한다.
            // 커넥션 설정이라 기동마다 건다(파일에 남지 않는다).
            'PRAGMA case_sensitive_like = ON'
        ];

        function next_pragma(i) {
            if (i >= pragmas.length) { return init_schema(); }
            db.exec(pragmas[i], function (e) {
                if (e) {
                    console.error('[db/sqlite] ' + pragmas[i] + ' 실패: ' + e.message);
                }
                next_pragma(i + 1);
            });
        }

        function init_schema() {
            try {
                var schema = fs.readFileSync(exports.schemaPath, 'utf8');
                db.exec(schema, function (e) {
                    if (e) {
                        console.error('[db/sqlite] schema init error: ' + e.message);
                        // 스키마 맨 끝의 유일성 절만 이렇게 실패한다 — 옛 DB 에 중복 행이 있다.
                        // 표는 다 만들어졌고 기동은 계속된다. 무엇을 하면 되는지 같이 찍는다.
                        if (/UNIQUE constraint failed/i.test(e.message)) {
                            console.error('[db/sqlite] 중복 행이 있어 UNIQUE 인덱스를 못 만들었다 — ' +
                                'lookup.sri 면 node tools/migrate.js --apply sqlite --only 017-dedupe-lookup-sri, ' +
                                'ae.aei 면 같은 aei 의 AE 를 하나만 남기고 재기동');
                        }
                    }
                    else { console.log('[db/sqlite] schema initialized'); }
                    check_like();
                });
            } catch (e) {
                console.error('[db/sqlite] cannot read schema: ' + e.message);
                check_like();
            }
        }

        // case_sensitive_like 가 걸렸는지 한 번 묻는다. 무시돼도 SQLite 가 성공을 돌려주므로
        // 이것이 유일한 신호다. 안 걸렸어도 기동은 계속한다 — ?lbl= 이 대소문자를 무시할 뿐이다.
        // db.all 은 DONE 까지 돌린 뒤 콜백하므로 실행 중인 문장을 남기지 않는다.
        function check_like() {
            db.all("select 'a' like 'A' as ci", function (e, rows) {
                if (e || !rows || !rows[0] || rows[0].ci !== 0) {
                    console.error('[db/sqlite] LIKE 가 대소문자를 구분하지 않는다 — PRAGMA case_sensitive_like 가 ' +
                        '안 걸렸다. ?lbl= 이 MySQL 과 다른 결과를 낸다' + (e ? ': ' + e.message : ''));
                }
                callback('1');
            });
        }

        db.configure('busyTimeout', busy_timeout_ms());
        next_pragma(0);
    });
};

exports.getConnection = function (callback) {
    if (db) { callback('200', db); }
    else { callback('500-5'); }
};

// 풀이 없으므로 반납할 것이 없다.
exports.release = function () { };

// 행을 돌려주는 문장인지 판별한다.
// sqlite3 는 db.all(행 반환)과 db.run(변경 건수)을 호출자가 골라야 하는데,
// 잘못 고르면 에러 없이 조용히 틀린 형태를 돌려준다(직전 문장의 changes 가 섞인다).
function isRowReturning(sql) {
    var s = String(sql);

    // 선행 공백과 주석을 걷어낸다
    var prev;
    do {
        prev = s;
        s = s.replace(/^\s+/, '')
             .replace(/^--[^\n]*\n?/, '')
             .replace(/^\/\*[\s\S]*?\*\//, '');
    } while (s !== prev);

    if (/^(select|with|pragma|explain|values)\b/i.test(s)) { return true; }

    // RETURNING 검사 전에 문자열 리터럴을 지운다.
    // 안 그러면 values ('returning home') 같은 데이터가 걸려 쓰기가 읽기로 오분류된다.
    var withoutLiterals = s.replace(/'(?:[^'\\]|\\.)*'/g, "''");
    if (/\breturning\b/i.test(withoutLiterals)) { return true; }
    return false;
}

exports.execute = function (handle, sql, bindings, callback) {
    // 이 어댑터는 넘어온 handle 을 쓰지 않고 모듈이 소유한 db 핸들만 쓴다.
    //
    // 이유: app.js 는 usesqlite 와 무관하게 항상 MySQL 풀 커넥션을 sql_action 에
    // 넘긴다. 그 핸들은 truthy 이므로 `handle || db` 로는 MySQL 커넥션이 선택되어
    // h.all()/h.run() 이 깨진다. 기존 db_sqlite.getResult 도 connection 인자를
    // 무시하고 모듈 핸들만 쓴다 — 여기서 그 동작을 그대로 따른다.
    // (SQLite 는 풀이 없고 워커당 핸들 하나를 공유한다.)

    // db 가 null 이면(연결 실패) 여기서 잡아야 한다. 안 그러면 TypeError 가
    // index.js 의 try 바깥에서 터져 워커가 죽는다. 구 db_sqlite.getResult 도
    // 같은 검사를 했다.
    if (db == null) {
        return callback(new Error('[db/sqlite] not connected'), null);
    }
    var h = db;

    if (isRowReturning(sql)) {
        h.all(sql, bindings, function (err, rows) {
            if (err) { return callback(err, null); }
            callback(null, rows);
        });
    } else {
        h.run(sql, bindings, function (err) {
            if (err) { return callback(err, null); }
            callback(null, { affectedRows: this.changes, insertId: this.lastID });
        });
    }
};

exports.normalizeResult = function (raw) {
    if (Array.isArray(raw)) { return raw; }
    return {
        affectedRows: raw && raw.affectedRows !== undefined ? raw.affectedRows : 0,
        insertId: raw ? raw.insertId : undefined
    };
};

exports.normalizeError = function (err) {
    if (!err) { return { code: 'UNKNOWN' }; }

    var driverCode = err.code;
    var raw = err.code || '';
    var msg = err.message || '';
    var code = 'UNKNOWN';

    // node-sqlite3 5.1.7 은 확장 코드(SQLITE_CONSTRAINT_*)를 내보내지 않는다 —
    // err.code 는 'SQLITE_CONSTRAINT'까지만 준다. 아래 SQLITE_CONSTRAINT_* 분기는
    // 실측으로는 도달하지 않으며(메시지 정규식이 실제 판별을 담당한다) 상위
    // 드라이버 버전이 확장 코드를 채워주기 시작할 때를 대비해 남겨둔다.
    if (raw === 'SQLITE_BUSY' || raw === 'SQLITE_LOCKED') {
        code = 'LOCK_CONFLICT';
    } else if (raw === 'SQLITE_CONSTRAINT_FOREIGNKEY' || /FOREIGN KEY constraint/i.test(msg)) {
        code = 'FK_VIOLATION';
    } else if (raw === 'SQLITE_CONSTRAINT_NOTNULL' || /NOT NULL constraint/i.test(msg)) {
        code = 'NOT_NULL';
    } else if (raw === 'SQLITE_CONSTRAINT' || raw === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
               raw === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint/i.test(msg)) {
        code = 'DUPLICATE_KEY';
    }

    // 부분 문자열 비교용 힌트. "UNIQUE constraint failed: ae.aei" -> "aei"
    var constraint = null;
    var m = /constraint failed:\s*([^\s,]+)/i.exec(msg);
    if (m) { constraint = m[1].replace(/^.*\./, ''); }

    err.driverCode = driverCode;
    err.code = code;
    err.constraint = constraint;
    return err;
};

// capabilities.transaction 이 false 이므로 파사드가 이 함수들을 부르지 않는다.
// 계약을 채우기 위해 두되, 실수로 호출되면 즉시 드러나도록 에러를 넘긴다.
function unsupported(handle, callback) {
    callback(new Error('[db/sqlite] transactions are not supported on this backend'));
}
exports.begin = unsupported;
exports.commit = unsupported;
exports.rollback = unsupported;

// 핸들을 닫는다. 운영 코드는 부르지 않는다 — 어댑터 표면을 mysql 과 같게 두려고 있고(test/db-adapter-contract),
// 시험이 프로세스를 끝낼 때 쓴다. 닫은 뒤 다시 connect 하면 새로 연다.
exports.end = function (callback) {
    var h = db; db = null;
    if (!h || typeof h.close !== 'function') { return callback && callback(null); }
    h.close(function (err) { if (callback) { callback(err || null); } });
};
