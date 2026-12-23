// edge — la · ol (부모 아래 생성순 양 끝).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

var common = require('./common');
var keyset = common.keyset;

// 부모 아래에서 타입으로 거른 뒤 생성순 양 끝 하나를 고른다. la / ol 이 쓴다.
//
// 정렬 키는 (ct, ri) 다. ct 는 초 단위라 같은 초에 만들어진 형제들 사이에서
// 순서를 못 가린다 — 실측(2026-08-28)으로 CIN 22건에 서로 다른 ct 가 2개뿐이라
// la 가 10회 모두 진짜 최신이 아닌 건을 돌려줬다. ri 를 타이브레이커로 쓴다:
// 자동 생성 rn 은 폭이 고정이라 사전순이 곧 생성순이다(mobius/rid.js).
// 클라이언트가 rn 을 직접 준 경우 그 안에서는 임의이지만, ct 가 먼저
// 결정하므로 초 단위까지는 정확하다.
//
// ── MySQL 의 시간창 우회를 걷어냈다 ─────────────────────────────────────
// 예전 MySQL 갈래는 5^n 분짜리 창을 넓혀 가며 최대 10회 재귀했다.
// (pi, ty, ct) 복합 인덱스가 없어서 그냥 정렬하면 ct 인덱스를 역스캔하며
// 수백만 행을 훑었기 때문이다. 그래서 조용해진 큰 컨테이너의 la 는
// 창 안에 아무것도 없어 사실상 응답하지 못했다.
//
// 이제 그 인덱스가 양쪽 백엔드에 있다 (migrations/001, mobiusdb_sqlite.sql).
// InnoDB 가 PK 를 뒤에 붙여 실제 구성이 (pi, ty, ct, ri) 이므로
// `order by ct desc, ri desc limit 1` 이 인덱스 끝에서 한 항목만 읽는다.
// 우회가 필요 없어졌고, 질의도 최대 10회에서 1회가 된다.
// after 를 주면 (ct, ri) 가 그보다 뒤인 것만 본다 — 숨은 cin 다음의 가장 오래된 것(mobius/cin_window.js 의 ol).
function select_edge_resource(connection, parent_ri, child_ty, direction, outObj, callback, after) {
    var table = responder.typeRsrc[child_ty];
    if (!table) {
        // 알 수 없는 타입이면 조회할 테이블이 없다. 빈 결과로 다룬다.
        callback('200');
        return;
    }

    // ty 는 MySQL 에서 int, SQLite 에서 INTEGER 다. 예전 코드가 문자열로
    // 넘겼고 양쪽 다 컬럼 타입으로 변환해 왔으므로 그대로 둔다.
    var inner = keyset(facade.k('lookup')
        .select('*')
        .where({ pi: parent_ri, ty: String(child_ty) }), direction, after)
        .orderBy([{ column: 'ct', order: direction }, { column: 'ri', order: direction }])
        .limit(1);

    var qb = facade.k(inner.as('b'))
        .select('*')
        .join(table + ' as a', 'b.ri', 'a.ri');

    facade.run(qb, connection, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        if (rows && rows.length > 0) {
            outObj.push(rows[0]);
        }
        callback('200');
    });
}

// loop_count 는 더 쓰지 않는다. 시간창 재귀가 사라져서다 —
// 호출부(app.js)가 아직 0 을 넘기므로 인자는 남겨 둔다.
exports.select_latest_resource = function (connection, parentObj, loop_count, latestObj, callback) {
    var child_ty = parseInt(parentObj.ty, 10) + 1;
    // console.time('select_latest ' + ri) 이 여기 있었다. **지웠다.**
    // 요청마다 stdout 에 한 줄을 냈는데 배포 실측으로 느려진 적이 없다 —
    // 표본 1,912건: p50 1.7ms, p99 4.0ms, 최대 5.9ms, 200ms 초과 0건.
    // 요청 전체 시간은 log/access-*.log 의 마지막 필드에 남는다(app.js 참고).
    select_edge_resource(connection, parentObj.ri, child_ty, 'desc', latestObj,
        function (code) {
            callback(code);
        });
};

// select_latest_resource 와 정렬 방향만 다른 쌍둥이다.
// 두 갈래의 SQL 은 이미 바이트 단위로 같았고 실행자만 갈라져 있었다.
// (예전에는 MySQL 쪽에 ORDER BY 가 아예 없어 limit 1 이 임의의 행을 골랐다 —
//  "가장 오래된 것"이라는 의미가 성립하지 않았다. 그건 앞서 고쳤다.)
exports.select_oldest_resource = function (connection, ty, ri, oldestObj, callback) {
    select_edge_resource(connection, ri, parseInt(ty, 10), 'asc', oldestObj,
        function (code) {
            callback(code);
        });
};

// 경계 w 다음의 가장 오래된 자식 — 컨테이너가 한도를 넘었을 때의 ol(mobius/cin_window.js).
exports.select_oldest_after = function (connection, parent_ri, child_ty, w, outObj, callback) {
    select_edge_resource(connection, parent_ri, parseInt(child_ty, 10), 'asc', outObj,
        function (code) { callback(code); }, { ct: w.ct, ri: w.ri });
};
