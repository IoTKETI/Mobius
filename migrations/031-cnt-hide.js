'use strict';
// 숨김 경계 표 cnt_hide — 컨테이너 하나에 한 행, 경계(한도 밖으로 숨긴 cin 의 끝)가 있는 동안만 행이 있다
// (설계 docs/superpowers/specs/2026-12-24-cin-hide-boundary-design.md 4.2 · 4.8).
//
// 새 빈 표라 데이터 양과 무관하게 즉시 끝난다 — autoApply 의 예외다(030 과 같다). CREATE TABLE IF NOT EXISTS 하나만 낸다.
// 외래키(cnt_hide_ri → cnt.ri, ON DELETE · UPDATE CASCADE)가 cnt 의 메타데이터 잠금을 잡으므로 남이 cnt 를 오래 쥐고 있으면
// 기동이 멈춘다 — 그래서 lock_wait_timeout 을 10 으로 걸고 친다(넘으면 실패를 찍고 다음 기동이 다시 한다).
// 컨테이너를 지우면 CASCADE 가 행을 지워, 같은 이름으로 다시 만든 컨테이너가 옛 경계를 물려받지 않는다.
//
// 이 표는 cnt 에 컬럼을 더하는 대신 따로 둔다 — cnt 는 select * 로 읽혀 응답이 되고, 컬럼을 더하면 스윕이 경계 있는 컨테이너를
// 찾을 인덱스가 따로 필요한데 인덱스 만들기는 기동이 적용하지 못한다.
//
// SQLite 는 mobiusdb_sqlite.sql 이 기동마다 같은 표를 만든다 — SQLite 이력 행은 없다. 새 설치의 MySQL 은 mobiusdb.sql 이 표와 이력을 싣는다.
// 되돌리기: 옛 코드는 cnt_hide 를 모르므로 경계가 남아 있는 동안 옛 코드로 돌리면 그 cin 이 다시 보인다. cnt_hide 가 빈 뒤에 되돌리고,
// 표를 DROP 하고 이력 행을 지운다.

var DDL =
    'CREATE TABLE IF NOT EXISTS `cnt_hide` (' +
    ' `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `ct` varchar(21) NOT NULL,' +
    ' `cri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `hn` bigint unsigned NOT NULL,' +
    ' `hb` bigint unsigned NOT NULL,' +
    ' PRIMARY KEY (`ri`),' +
    ' CONSTRAINT `cnt_hide_ri` FOREIGN KEY (`ri`) REFERENCES `cnt` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8';

module.exports = {
    id: '031-cnt-hide',
    description: '숨김 경계 표 cnt_hide (컨테이너마다 한 행)',
    backends: ['mysql'],
    autoApply: true,

    inspect: function (ctx, cb) {
        ctx.db.run(
            ctx.db.raw(
                'select count(*) as n from information_schema.tables ' +
                "where table_schema = database() and table_name = 'cnt_hide'"),
            ctx.conn,
            function (err, rows) {
                if (err) { return cb(err, null); }
                var n = rows && rows[0] ? parseInt(rows[0].n, 10) : 0;
                cb(null, n === 1 ? '이미 있음 — 적용하면 이력만 남긴다' : '없음 — 새 빈 표 1개를 만든다 (즉시)');
            });
    },

    up: function (ctx, cb) {
        ctx.db.run(ctx.db.raw('SET SESSION lock_wait_timeout = 10'), ctx.conn, function (serr, sres) {
            if (serr) { return cb(serr, sres); }
            ctx.db.run(ctx.db.raw(DDL), ctx.conn, cb);
        });
    }
};
