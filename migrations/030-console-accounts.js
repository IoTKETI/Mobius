'use strict';
// 콘솔 포털의 계정 표 넷 — console_account · console_ae_link · console_link_request · console_log.
//
// 새 빈 표라 데이터 양과 무관하게 즉시 끝난다 — autoApply 의 예외다. 이 파일은 CREATE TABLE IF NOT EXISTS 넷만 낸다
// (인덱스는 표 정의 안에 있다). 기존 표를 바꾸지 않고, 지우지 않고, 인덱스를 따로 만들지 않는다 —
// test/db-bootstrap 이 up() 이 내는 문장을 보고 그것을 지킨다(NEW_TABLES_ONLY).
//
// 외래키는 두지 않는다 — 계정을 지워도 기록은 남는다(console_log 는 그때의 login 을 적는다).
// 콘솔 기록은 lid 내림차순으로 쪽을 넘긴다(auto increment 라 시각 순서와 같다 — 시각 인덱스는 두지 않는다).
// 식별자(login · aei)는 utf8_bin — oneM2M 대로 대소문자를 구분한다.
//
// SQLite 는 mobiusdb_sqlite.sql 이 기동마다 같은 표를 만든다(027 과 같은 방식) — SQLite 이력 행은 없다.
// 새 설치의 MySQL 은 mobiusdb.sql 이 표와 이력을 싣는다. 되돌리려면 표 넷을 DROP 하고 이력 행을 지운다.

var TABLES = ['console_account', 'console_ae_link', 'console_link_request', 'console_log'];

var DDL = [
    'CREATE TABLE IF NOT EXISTS `console_account` (' +
    ' `aid` int unsigned NOT NULL AUTO_INCREMENT,' +
    ' `login` varchar(32) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `pw_hash` varchar(200) NOT NULL,' +
    ' `role` varchar(8) NOT NULL,' +
    ' `status` varchar(12) NOT NULL,' +
    ' `must_change` tinyint NOT NULL DEFAULT 0,' +
    ' `ae_quota` int unsigned NOT NULL DEFAULT 20,' +
    ' `created_at` varchar(15) NOT NULL,' +
    ' `last_login` varchar(15) DEFAULT NULL,' +
    ' PRIMARY KEY (`aid`),' +
    ' UNIQUE KEY `idx_console_account_login` (`login`),' +
    ' KEY `idx_console_account_role_status` (`role`, `status`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8',

    'CREATE TABLE IF NOT EXISTS `console_ae_link` (' +
    ' `aei` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `aid` int unsigned NOT NULL,' +
    ' `via` varchar(8) NOT NULL,' +
    ' `linked_at` varchar(15) NOT NULL,' +
    ' PRIMARY KEY (`aei`),' +
    ' KEY `idx_console_ae_link_aid` (`aid`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8',

    'CREATE TABLE IF NOT EXISTS `console_link_request` (' +
    ' `rid` int unsigned NOT NULL AUTO_INCREMENT,' +
    ' `aid` int unsigned NOT NULL,' +
    ' `aei` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    " `memo` varchar(500) NOT NULL DEFAULT ''," +
    ' `status` varchar(10) NOT NULL,' +
    ' `requested_at` varchar(15) NOT NULL,' +
    ' `decided_at` varchar(15) DEFAULT NULL,' +
    ' `decided_by` int unsigned DEFAULT NULL,' +
    ' PRIMARY KEY (`rid`),' +
    ' KEY `idx_console_link_request_status` (`status`, `rid`),' +
    ' KEY `idx_console_link_request_aei` (`aei`, `status`),' +
    ' KEY `idx_console_link_request_aid` (`aid`, `status`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8',

    'CREATE TABLE IF NOT EXISTS `console_log` (' +
    ' `lid` bigint unsigned NOT NULL AUTO_INCREMENT,' +
    ' `at` varchar(15) NOT NULL,' +
    ' `aid` int unsigned DEFAULT NULL,' +
    ' `login` varchar(32) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `role` varchar(8) NOT NULL,' +
    ' `action` varchar(40) NOT NULL,' +
    " `target` varchar(400) NOT NULL DEFAULT ''," +
    ' `result` varchar(20) NOT NULL,' +
    ' PRIMARY KEY (`lid`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8'
];

function countTables(ctx, cb) {
    ctx.db.run(
        ctx.db.raw(
            'select count(*) as n from information_schema.tables ' +
            'where table_schema = database() and table_name in (?, ?, ?, ?)', TABLES),
        ctx.conn,
        function (err, rows) {
            if (err) { return cb(err, rows); }
            cb(null, rows && rows[0] ? parseInt(rows[0].n, 10) : 0);
        });
}

module.exports = {
    id: '030-console-accounts',
    description: '콘솔 포털의 계정 · AE 연결 · 연결 요청 · 기록 표 넷',
    backends: ['mysql'],
    autoApply: true,

    inspect: function (ctx, cb) {
        countTables(ctx, function (err, n) {
            if (err) { return cb(err, null); }
            cb(null, n === TABLES.length ? '이미 있음 — 적용하면 이력만 남긴다'
                                         : '없음 — 새 빈 표 ' + (TABLES.length - n) + '개를 만든다 (즉시)');
        });
    },

    up: function (ctx, cb) {
        var i = 0;
        (function next(err, res) {
            if (err) { return cb(err, res); }
            if (i >= DDL.length) { return cb(null, res); }
            ctx.db.run(ctx.db.raw(DDL[i++]), ctx.conn, next);
        })(null, null);
    }
};
