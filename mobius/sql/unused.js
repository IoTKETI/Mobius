// unused — 오래 쓰지 않은 리소스 찾기(관리 콘솔, mobius/manage/unused_scan.js)가 읽는 질의 셋.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).
//
// 셋 다 cin 을 훑지 않는다. 배포(keti-server, 2026-12-30)는 cin 77,951,413건 · 컨테이너 40,807개 · 그 밖 3,604행이고
// 세 질의를 다 도는 데 34.3초(캐시가 빈 상태) · 1.0초(찬 상태)였다.

var _this = require('../sql_action');

var facade = require('../db');
var not_trashed = require('./common').not_trashed;

var CNT = 3;

// 컨테이너 전부의 ri — 휴지통에 든 것은 뺀다. idx_lookup_ty 만 읽는다(PK 의 ri 가 인덱스에 들어 있다). callback(err, [ri])
exports.select_container_ris = function (connection, callback) {
    facade.run(facade.k('lookup').select('ri').where('ty', CNT).whereRaw(not_trashed('ri')), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        callback(null, (rows || []).map(function (r) { return r.ri; }));
    });
};

/**
 * 컨테이너 여럿의 행 · 카운터 · 마지막 cin 의 ct. 한 번에 500개쯤 준다(호출부가 나눈다).
 * callback(err, [{ ri, pi, ct, lt, cni, cbs, last_cin }]) — cin 이 없으면 last_cin 은 null.
 *
 * 마지막 cin 은 idx_lookup_pi_ty_ct 를 거꾸로 한 칸만 읽는다. 정렬에 pi · ty 를 같이 적어야 그렇다 — ct 만 적으면
 * MySQL 이 filesort 를 골라 컨테이너의 cin 을 다 읽는다(discovery 의 build_new_cin_parents_sql 과 같은 까닭).
 */
exports.select_containers_last_cin = function (connection, ris, callback) {
    var last = facade.k('lookup as c').select('c.ct')
        .where('c.pi', facade.raw('p.ri')).where('c.ty', 4)
        .orderBy([{ column: 'c.pi', order: 'desc' }, { column: 'c.ty', order: 'desc' }, { column: 'c.ct', order: 'desc' }])
        .limit(1).as('last_cin');
    facade.run(facade.k('lookup as p').leftJoin('cnt', 'cnt.ri', 'p.ri')
        .select('p.ri', 'p.pi', 'p.ct', 'p.lt', 'cnt.cni', 'cnt.cbs', last)
        .whereIn('p.ri', ris), connection, callback);
};

// cin 도 컨테이너도 아닌 행 전부 — CSEBase · AE · 구독 · ACP …. callback(err, [{ ri, pi, ty, ct, lt }])
exports.select_non_cin_rows = function (connection, callback) {
    var types = _this._non_cin_ty_list().filter(function (t) { return t !== CNT; });
    facade.run(facade.k('lookup').select('ri', 'pi', 'ty', 'ct', 'lt').whereIn('ty', types).whereRaw(not_trashed('ri')), connection, callback);
};
