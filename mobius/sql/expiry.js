// expiry — 만료(et) 리소스 조회 · 삭제(관리 콘솔).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');
var common = require('./common');

// et 가 지난 리소스를 조회한다. 읽기만 한다 — 관리자 UI 가 목록을 보여 주고
// 무엇을 지울지, 무엇의 et 를 늘릴지 고르게 하는 용도다.
//
// AE(2)·CNT(3)·CSEBase(5) 는 제외한다. 이들을 자동으로 지우면 그 아래 데이터가
// 통째로 사라진다. (제외 정책을 바꿀지는 별도 판단 사항이다.)
exports.select_expired_resources = function (connection, et, limit, callback) {
    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et')
        .where('et', '<', et)
        .whereNotIn('ty', [2, 3, 5])
        .whereRaw(common.not_trashed('ri'))             // 휴지통에 든 것은 목록에도 정리 대상에도 넣지 않는다 — 지우면 되돌릴 수 없다
        .whereRaw(common.not_trash_cin('lookup'))
        .orderBy('et', 'asc')
        .limit(limit);

    facade.run(qb, connection, callback);
};

// 관리자 콘솔용 만료 조회. select_expired_resources 와 두 가지가 다르다.
//
//  1. **AE·CNT·CSEBase 를 제외하지 않는다.** 삭제 경로가 AE(2)·CNT(3)·CSEBase(5)를 빼는 것은
//     자동 삭제의 안전장치이지, 관리자가 그것들을 *보면* 안 된다는 뜻이 아니다.
//     오히려 자동 정리에서 빠지기 때문에 계속 쌓이는 쪽이 이들이다 — 관리자가
//     실제 규모를 보려면 반드시 보여야 한다.
//  2. 키셋 커서를 받는다. 화면이 오프셋 페이징을 쓰면 뒤로 갈수록 느려진다.
//
// 커서는 (et, ri) 쌍이다. et 만으로는 같은 et 를 가진 행이 잘려 유실된다.
//
// @param opts.limit   한 페이지 크기
// @param opts.types   볼 ty 목록. 비우면 cin 을 뺀 전부
// @param opts.afterEt / opts.afterRi  직전 페이지의 마지막 행 (없으면 처음부터)
//
// **타입을 고르지 않으면 cin 을 뺀다**(2026-12-30). MySQL lookup 에는 et 인덱스가 없어, 타입 조건이 없으면 표 전체를
// 읽고 정렬한다 — 배포(cin 7,800만 건)에서 10초 상한에 걸려 목록이 나오지 않았다. cin 이 아닌 타입만 고르면
// idx_lookup_ty 로 그 행들만 읽는다(배포 44,411행, 153ms). cin 은 컨테이너와 함께 지워지므로 하나씩 고를 대상이 아니다.
//
// types 에 4 를 주면 cin 도 본다. 그때는 여전히 표 전체를 읽으므로 시간 상한을 건다. 상한에 걸리면 파사드가
// STATEMENT_TIMEOUT 으로 정규화해 돌려준다 — 화면은 빈 목록이 아니라 오류로 보여야 한다.
var EXPIRED_PAGE_TIMEOUT_MS = 10000;

exports.select_expired_page = function (connection, et, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;

    var qb = facade.k('lookup')
        .select('ri', 'ty', 'rn', 'pi', 'et', 'ct', 'lt')
        .where('et', '<', et)
        .orderBy('et', 'asc')
        .orderBy('ri', 'asc')
        .limit(limit + 1);          // +1 로 "다음 쪽이 있는가" 만 본다

    qb = facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS);
    var types = opts.types && opts.types.length ? opts.types : _this._non_cin_ty_list();
    qb = qb.whereIn('ty', types).whereRaw(common.not_trashed('ri'));
    if (types.some(function (t) { return Number(t) === 4; })) { qb = qb.whereRaw(common.not_trash_cin('lookup')); }
    if (opts.afterEt) {
        // (et, ri) 사전식 비교. knex 에 행 값 비교가 없어 풀어 쓴다.
        qb = qb.andWhere(function () {
            this.where('et', '>', opts.afterEt)
                .orWhere(function () {
                    this.where('et', opts.afterEt).andWhere('ri', '>', opts.afterRi || '');
                });
        });
    }

    facade.run(qb, connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        var last = rows.length ? rows[rows.length - 1] : null;
        callback(null, {
            rows: rows,
            more: more,
            nextEt: last ? last.et : null,
            nextRi: last ? last.ri : null
        });
    });
};

// 만료 리소스를 타입별로 센다. cin 은 빼고(위 select_expired_page 와 같은 까닭) 나머지는 끝까지 센다 — 배포 101ms.
// callback(err, { byType: { '<ty>': 개수 }, count })
exports.count_expired_by_type = function (connection, et, callback) {
    var qb = facade.k('lookup').select('ty').count('* as n')
        .whereIn('ty', _this._non_cin_ty_list()).where('et', '<', et).whereRaw(common.not_trashed('ri')).groupBy('ty');

    facade.run(facade.withStatementTimeout(qb, EXPIRED_PAGE_TIMEOUT_MS), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        var out = { byType: {}, count: 0 };
        (rows || []).forEach(function (r) {
            out.byType[String(r.ty)] = Number(r.n);
            out.count += Number(r.n);
        });
        callback(null, out);
    });
};

// 만료된 리소스를 지운다. **자동 실행하지 않는다** — app.js 에 주기 등록이 없다.
// 관리자가 select_expired_resources 로 확인한 뒤 호출하는 용도다.
//
// 예전 구현의 문제:
//   1. 만료된 ri 를 pi 자리에 넣어 "만료 리소스의 자식"을 지웠다. 정작 만료
//      리소스 자신은 남았다 (실측 확인). 선택되는 타입이 대부분 자식 없는
//      리프라 사실상 아무 것도 안 지우는 no-op 이었다.
//   2. LIMIT 이 없어 만료 행이 많으면 한 번에 전부 읽었다.
//   3. if (!err) 만 있고 else 가 없어, 조회 실패 시 콜백이 안 불렸다 —
//      호출부가 콜백 안에서 connection.release() 를 하므로 커넥션이 샜다.
//   4. 조회가 db.getResult(MySQL 고정)라 SQLite 모드에서는 MySQL 을 읽고
//      SQLite 를 지우는 스플릿브레인이었다.
//
// lookup 행을 지우면 하위 테이블(ae/cnt/cin ...)은 FK ON DELETE CASCADE 로
// 함께 지워지고, 남는 자손은 delete_orphan_lookup 이 걷는다.
exports.delete_lookup_et = function (connection, et, limit, callback) {
    var del_id = 'delete_lookup_et - ' + require('shortid').generate();
    console.time(del_id);

    _this.select_expired_resources(connection, et, limit, function (err, rows) {
        if (err) {
            console.timeEnd(del_id);
            callback(err, rows);
            return;
        }

        rows = rows || [];
        if (rows.length === 0) {
            console.timeEnd(del_id);
            callback(null, { deleted: 0, rows: [] });
            return;
        }

        var ri_list = rows.map(function (r) { return r.ri; });

        facade.run(facade.k('lookup').whereIn('ri', ri_list).del(), connection,
            function (derr, dres) {
                console.timeEnd(del_id);
                if (derr) {
                    callback(derr, dres);
                    return;
                }
                console.log('[delete_lookup_et] ' + rows.length + '건 삭제');
                callback(null, { deleted: rows.length, rows: rows });
            });
    });
};
