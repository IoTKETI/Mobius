// hit — 일자별 프로토콜 호출 수(hit 표).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var moment = require('moment');
var facade = require('../db');

exports.get_hit_all = function (connection, callback) {
    var until = moment().utc().subtract(1, 'year').format('YYYYMMDD');

    facade.run(facade.k('hit').select('*').where('ct', '>', until).limit(1000),
        connection, callback);
};

// SQLite helper to read schema file and init
// Schema initialization moved to db_sqlite.js connect() to ensure DB is open


exports.set_hit = function (connection, binding, callback) {
    var _ct = moment().utc().format('YYYYMMDD');
    var _http = 0;
    var _mqtt = 0;
    var _coap = 0;
    var _ws = 0;

    if (binding === 'H') {
        _http = 1;
    }
    else if (binding === 'M') {
        _mqtt = 1;
    }
    else if (binding === 'C') {
        _coap = 1;
    }
    else if (binding === 'W') {
        _ws = 1;
    }

    bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback);
};

// 일자별 프로토콜 히트 카운터를 증분한다.
//
// 예전에는 SQLite 가 ON CONFLICT(ct) DO UPDATE, MySQL 이 ON DUPLICATE KEY UPDATE
// 로 갈라져 있었다. 같은 문장을 방언만 바꿔 두 번 쓰던 것이라 knex 의
// onConflict().merge() 가 대신 고른다.
function bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback) {
    var qb = facade.k('hit')
        .insert({ ct: _ct, http: _http, mqtt: _mqtt, coap: _coap, ws: _ws })
        .onConflict('ct')
        .merge({
            http: facade.raw('http + ?', [_http]),
            mqtt: facade.raw('mqtt + ?', [_mqtt]),
            coap: facade.raw('coap + ?', [_coap]),
            ws: facade.raw('ws + ?', [_ws])
        });

    facade.run(qb, connection, callback);
}

exports.set_hit_n = function (connection, _ct, _http, _mqtt, _coap, _ws, callback) {
    bump_hit(connection, _ct, _http, _mqtt, _coap, _ws, callback);
};
