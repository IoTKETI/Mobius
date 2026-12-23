// ids — sri 와 ri 의 변환, 그룹 멤버의 타입.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');

// exports.get_sri_sri = function (connection, ri, callback) {
//     var sql = util.format('select sri from lookup where ri = \'%s\'', ri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// };

// sri 여럿을 한 번에 — app.js 의 get_ri_list_sri 가 원소마다 get_ri_sri 를 순차로
// 내던 것을 접은 것(남은 일 §5.3). 돌려주는 행은 (ri, sri) 쌍이라 호출부가 짝을 맞춘다.
exports.get_ri_sri_in = function (connection, sri_list, callback) {
    facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', sri_list || []), connection, callback);
};

// 그룹 멤버의 타입 — (ri, ty, mt). mt 는 멤버가 그룹일 때만 있다(하위 그룹 검사, mobius/grp.js 의
// validate_members). 빈 목록이면 질의하지 않는다.
exports.select_member_types = function (connection, ri_list, callback) {
    if (!ri_list || ri_list.length === 0) {
        callback(null, []);
        return;
    }
    facade.run(facade.k('lookup').select('lookup.ri', 'lookup.ty', 'grp.mt')
        .leftJoin('grp', 'grp.ri', 'lookup.ri').whereIn('lookup.ri', ri_list), connection, callback);
};

exports.get_ri_sri = function (connection, sri, callback) {
    facade.run(facade.k('lookup').select('ri').where({ sri: sri }), connection, function (err, results) {
        callback(err, results);
    });
};

// function set_sri_sri(connection, ri, sri, callback) {
//     var sql = util.format('insert into sri (ri, sri) value (\'%s\', \'%s\')', ri, sri);
//     db.getResult(sql, connection, function (err, results) {
//         callback(err, results);
//     });
// }
