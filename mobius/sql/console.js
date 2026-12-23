// console — 콘솔 계정 표(console_account)의 질의(관리 프로세스).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 콜백은 callback(err, result) 이고 err 는 어댑터가 정규화한 에러(code 가 DUPLICATE_KEY 등)다.

// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).
var _this = require('../sql_action');

var facade = require('../db');

// update_console_account 가 바꿀 수 있는 컬럼 — 아이디 · 생성 시각은 바꾸지 않는다(아이디 변경은 login 만)
var UPDATABLE = ['login', 'pw_hash', 'role', 'status', 'must_change', 'ae_quota', 'last_login'];

// facade.run 의 실패 규약(cb(true, 에러))을 cb(에러) 로 푼다.
function wrap(callback, pick) {
    return function (err, res) {
        if (err) { return callback(res && typeof res === 'object' ? res : new Error(String(res))); }
        callback(null, pick ? pick(res) : undefined);
    };
}

exports.insert_console_account = function (connection, row, callback) {
    facade.run(facade.k('console_account').insert(row), connection, wrap(callback, function (res) {
        return res && res.insertId !== undefined ? Number(res.insertId) : undefined;
    }));
};

exports.select_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.select_console_account_by_login = function (connection, login, callback) {
    facade.run(facade.k('console_account').where({ login: login }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.update_console_account = function (connection, aid, fields, callback) {
    var set = {};
    var bad = null;
    Object.keys(fields || {}).forEach(function (k) {
        if (UPDATABLE.indexOf(k) < 0) { bad = k; return; }
        set[k] = fields[k];
    });
    if (bad !== null) { return callback(new Error('update_console_account: 바꿀 수 없는 컬럼 ' + bad)); }
    if (Object.keys(set).length === 0) { return callback(null); }
    facade.run(facade.k('console_account').where({ aid: aid }).update(set), connection, wrap(callback));
};

// 계정 행만 지운다 — 연결(console_ae_link)·요청 정리는 부르는 쪽이 정한다.
exports.delete_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).del(), connection, wrap(callback));
};

// 활성 관리자 수. opts.settled 면 비밀번호를 한 번이라도 바꾼(must_change = 0) 관리자만 센다.
exports.count_console_admins = function (connection, opts, callback) {
    var qb = facade.k('console_account').where({ role: 'admin', status: 'active' });
    if (opts && opts.settled) { qb = qb.where({ must_change: 0 }); }
    facade.run(qb.count({ n: '*' }), connection, wrap(callback, function (rows) {
        return rows && rows.length ? Number(rows[0].n) : 0;
    }));
};

var moment = require('moment');
var LOG_LIST_MAX = 200;

// 콘솔 기록 한 줄. 실패는 로그만 남기고 부르는 쪽에는 알리지 않는다(insert_acp_audit 와 같다) —
// 기록이 안 남았다고 로그인·가입이 막히면 안 된다.
exports.insert_console_log = function (connection, entry, callback) {
    var cb = callback || function () {};
    var e = entry || {};
    var row = {
        at: moment().utc().format('YYYYMMDDTHHmmss'),
        aid: (e.aid === undefined || e.aid === null) ? null : e.aid,
        login: String(e.login === undefined ? '' : e.login),
        role: String(e.role === undefined ? '' : e.role),
        action: String(e.action === undefined ? '' : e.action),
        target: String(e.target === undefined ? '' : e.target),
        result: String(e.result === undefined ? '' : e.result)
    };
    facade.run(facade.k('console_log').insert(row), connection, function (err, res) {
        if (err) {
            console.error('[console_log] 기록을 남기지 못했다 (' + row.action + '): ' + ((res && res.message) || ''));
        }
        cb(null);
    });
};

/**
 * @param opts { beforeId=null, limit=50(상한 200) }
 * @returns callback(null, { rows, more, nextId })
 */
exports.select_console_log = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 50, 1), LOG_LIST_MAX);
    var qb = facade.k('console_log').orderBy('lid', 'desc').limit(limit + 1);
    // 최신순이므로 커서는 "이 lid 보다 작은 것" 이다.
    if (o.beforeId) { qb = qb.where('lid', '<', o.beforeId); }
    facade.run(qb, connection, wrap(callback, function (rows) {
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        return { rows: rows, more: more, nextId: rows.length ? rows[rows.length - 1].lid : null };
    }));
};

// 전체 목록 + 연결된 AE 수(ae_count)
exports.select_console_accounts = function (connection, callback) {
    var qb = facade.k('console_account as a')
        .select('a.*', facade.raw('(select count(*) from console_ae_link l where l.aid = a.aid) as ae_count'))
        .orderBy('a.aid', 'asc');
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};
