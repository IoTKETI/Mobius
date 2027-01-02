// delete — 리소스 삭제.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');

exports.delete_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri }).del(), connection, callback);
};

// delete_ri_lookup_in 은 여기 있었다. 호출부가 하나도 없었고,
// `DELETE ... LIMIT` 은 MySQL 전용이라 SQLite 에서는 애초에 못 쓰는 문장이었다.

// 한 문장에 넣는 경로의 수
var CHUNK = 500;

/**
 * lookup 행을 ri 로 지운다 — 타입 표의 행은 외래키(ON DELETE CASCADE)가 함께 지운다. 자손을 찾지 않는다 — 무엇을 지울지는
 * 부르는 쪽이 정한다. callback(null, 지운 행 수). 경로(pi)로 자식을 한꺼번에 지우던 delete_lookup 은 지웠다 — 같은 이름으로
 * 다시 만든 리소스의 것까지 지웠다(mobius/trash.js).
 */
exports.delete_rows = function (connection, ris, callback) {
    var n = 0;
    (function next(i) {
        if (i >= ris.length) { return callback(null, n); }
        facade.run(facade.k('lookup').whereIn('ri', ris.slice(i, i + CHUNK)).del(), connection, function (err, res) {
            if (err) { return callback(err, res); }
            n += (res && res.affectedRows) || 0;
            next(i + CHUNK);
        });
    })(0);
};
