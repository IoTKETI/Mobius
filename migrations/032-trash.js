'use strict';
// 삭제 휴지통의 표 둘(설계 docs/superpowers/specs/2027-01-02-delete-trash-design.md).
//
//   trash      휴지통 항목 — 지운 리소스 하나에 한 행. tid 가 곧 경로의 앞부분(`~tid`)이라 번호를 다시 쓰지 않는다
//   trash_cnt  옮기지 않은 옛 cin 을 가진 컨테이너 — 원래 경로마다 한 행. 어느 항목의 것인지와 그때의 개수(cni) · 바이트(cbs)
//
// 새 빈 표라 데이터 양과 무관하게 즉시 끝난다 — autoApply 다(030 · 031 과 같다). 외래키는 두지 않는다 — trash_cnt.ri 는 지워진
// 컨테이너의 경로라 가리킬 행이 없다.
//
// SQLite 는 하나를 더 한다. cin 표의 외래키 cin_pi(cin.pi → cnt.ri, ON DELETE CASCADE)를 뗀다 — 컨테이너를 휴지통으로 옮기면
// cnt 행의 경로가 바뀌고 그 아래 cin 은 옮기지 않는데, 이 외래키가 있으면 옮기기가 거절된다. MySQL 스키마에는 이 외래키가 없다.
// SQLite 에는 외래키를 떼는 ALTER 가 없어, 행을 그대로 두고 표 정의의 글만 고치는 절차(sqlite.org/lang_altertable.html 의
// writable_schema)를 쓴다. cin 이 몇 건이든 즉시다. 끝에 integrity_check 를 돌려 ok 가 아니면 되돌린다 — 그 검사는 파일 크기만큼
// 읽는다(SQLite DB 는 작다).
//
// 새 설치는 스키마 파일이 이미 이 모양이다(mobiusdb.sql · mobiusdb_sqlite.sql).
//
// 되돌리기: 옛 코드는 휴지통을 모른다 — `~` 로 시작하는 행이 남아 있으면 CSEBase 전체 탐색에 나오고, 부모가 없는 옛 cin 이 조회된다.
// 휴지통을 비운 뒤(trash · trash_cnt 가 0행) 옛 코드로 돌리고, 표 둘을 DROP 하고 이력 행을 지운다. SQLite 의 cin_pi 는 없어도
// 옛 코드가 돈다(컨테이너의 cin 은 lookup 행을 지우면 cin_ri 로 지워진다).

var TABLES = ['trash', 'trash_cnt'];

var DDL = [
    'CREATE TABLE IF NOT EXISTS `trash` (' +
    ' `tid` bigint unsigned NOT NULL AUTO_INCREMENT,' +
    ' `path` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `pi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `ty` int unsigned NOT NULL,' +
    ' `fr` text,' +
    ' `dt` varchar(15) NOT NULL,' +
    ' `due` varchar(15) NOT NULL,' +
    ' `state` varchar(8) NOT NULL,' +
    ' `n` int unsigned NOT NULL,' +
    ' PRIMARY KEY (`tid`),' +
    ' KEY `idx_trash_state_due` (`state`, `due`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8',

    'CREATE TABLE IF NOT EXISTS `trash_cnt` (' +
    ' `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,' +
    ' `tid` bigint unsigned NOT NULL,' +
    ' `cni` bigint unsigned NOT NULL,' +
    ' `cbs` bigint unsigned NOT NULL,' +
    ' PRIMARY KEY (`ri`),' +
    ' KEY `idx_trash_cnt_tid` (`tid`)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8'
];

// mobiusdb_sqlite.sql 의 같은 절과 글이 같다(test/trash-migration.test.js 가 컬럼을 본다)
var DDL_SQLITE = [
    'CREATE TABLE IF NOT EXISTS trash (' +
    ' tid INTEGER PRIMARY KEY AUTOINCREMENT,' +
    ' path TEXT NOT NULL,' +
    ' pi TEXT NOT NULL,' +
    ' ty INTEGER NOT NULL,' +
    ' fr TEXT,' +
    ' dt TEXT NOT NULL,' +
    ' due TEXT NOT NULL,' +
    ' state TEXT NOT NULL,' +
    ' n INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS idx_trash_state_due ON trash (state, due)',
    'CREATE TABLE IF NOT EXISTS trash_cnt (' +
    ' ri TEXT PRIMARY KEY,' +
    ' tid INTEGER NOT NULL,' +
    ' cni INTEGER NOT NULL,' +
    ' cbs INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS idx_trash_cnt_tid ON trash_cnt (tid)'
];

// cin 표 정의에서 cin_pi 절만. 앞의 쉼표까지 뗀다(컬럼과 cin_ri 뒤에 온다).
var CIN_PI = /,\s*CONSTRAINT\s+["`]?cin_pi["`]?\s+FOREIGN\s+KEY\s*\([^)]*\)\s*REFERENCES\s+["`]?\w+["`]?\s*\([^)]*\)(\s+ON\s+(DELETE|UPDATE)\s+(CASCADE|RESTRICT|NO\s+ACTION|SET\s+NULL|SET\s+DEFAULT))*/i;

function run(ctx, sql, cb, bindings) { ctx.db.run(ctx.db.raw(sql, bindings || []), ctx.conn, cb); }

function steps(ctx, list, cb) {
    (function next(i) {
        if (i >= list.length) { return cb(null); }
        run(ctx, list[i], function (err, res) {
            if (err) { return cb(err, res); }
            next(i + 1);
        });
    })(0);
}

function sqlite_cin(ctx, cb) {
    run(ctx, "select sql as stmt from sqlite_master where type = 'table' and name = 'cin'", function (err, rows) {
        if (err) { return cb(err, rows); }
        cb(null, rows && rows[0] ? String(rows[0].stmt) : '');
    });
}

function table_count(ctx, cb) {
    var list = "('" + TABLES.join("', '") + "')";
    run(ctx, ctx.backend === 'sqlite'
        ? "select count(*) as n from sqlite_master where type = 'table' and name in " + list
        : 'select count(*) as n from information_schema.tables where table_schema = database() and table_name in ' + list,
    function (err, rows) {
        if (err) { return cb(err, rows); }
        cb(null, rows && rows[0] ? parseInt(rows[0].n, 10) : 0);
    });
}

// 표 정의의 글을 고친다 — 부르는 쪽이 트랜잭션 안이다.
function drop_cin_pi(ctx, sql, cb) {
    run(ctx, 'PRAGMA schema_version', function (verr, rows) {
        if (verr) { return cb(verr, rows); }
        var version = parseInt(rows[0].schema_version, 10);
        run(ctx, 'PRAGMA writable_schema = ON', function (werr, wres) {
            if (werr) { return cb(werr, wres); }
            run(ctx, "UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = 'cin'", function (uerr, ures) {
                if (uerr) { return cb(uerr, ures); }
                // 버전을 올려야 열려 있는 연결(이것도)이 표 정의를 다시 읽는다
                steps(ctx, ['PRAGMA schema_version = ' + (version + 1), 'PRAGMA writable_schema = OFF'], function (serr, sres) {
                    if (serr) { return cb(serr, sres); }
                    run(ctx, 'PRAGMA integrity_check', function (ierr, irows) {
                        if (ierr) { return cb(ierr, irows); }
                        var said = irows && irows[0] ? irows[0].integrity_check : null;
                        if (said !== 'ok') { return cb(true, { message: 'integrity_check: ' + said }); }
                        cb(null);
                    });
                });
            }, [sql.replace(CIN_PI, '')]);
        });
    });
}

function up_sqlite(ctx, cb) {
    function fail(err, res) {
        console.error('    실패: ' + ((res && (res.message || res.code)) || err));
        // writable_schema 는 트랜잭션에 들지 않는다 — 켠 채 남기지 않는다
        run(ctx, 'ROLLBACK', function () {
            run(ctx, 'PRAGMA writable_schema = OFF', function () { cb(err, res); });
        });
    }
    sqlite_cin(ctx, function (serr, sql) {
        if (serr) { return cb(serr, sql); }
        run(ctx, 'BEGIN IMMEDIATE', function (berr, bres) {
            if (berr) { return cb(berr, bres); }
            steps(ctx, DDL_SQLITE, function (derr, dres) {
                if (derr) { return fail(derr, dres); }
                function commit() {
                    run(ctx, 'COMMIT', function (cerr, cres) {
                        if (cerr) { return fail(cerr, cres); }
                        cb(null, { affectedRows: 0 });
                    });
                }
                if (!CIN_PI.test(sql)) { return commit(); }
                drop_cin_pi(ctx, sql, function (perr, pres) {
                    if (perr) { return fail(perr, pres); }
                    console.log('    cin 표에서 외래키 cin_pi 를 뗐다');
                    commit();
                });
            });
        });
    });
}

module.exports = {
    id: '032-trash',
    description: '삭제 휴지통의 표 trash · trash_cnt (새 빈 표). SQLite 는 cin 의 외래키 cin_pi 를 뗀다',
    backends: ['mysql', 'sqlite'],
    autoApply: true,

    inspect: function (ctx, cb) {
        table_count(ctx, function (err, n) {
            if (err) { return cb(err, null); }
            var todo = [];
            if (n !== TABLES.length) { todo.push('새 빈 표 ' + (TABLES.length - n) + '개를 만든다 (즉시)'); }
            if (ctx.backend !== 'sqlite') {
                return cb(null, todo.length ? todo.join(' · ') : '이미 있음 — 적용하면 이력만 남긴다');
            }
            sqlite_cin(ctx, function (serr, sql) {
                if (serr) { return cb(serr, null); }
                if (CIN_PI.test(sql)) { todo.push('cin 의 외래키 cin_pi 를 뗀다'); }
                cb(null, todo.length ? todo.join(' · ') : '이미 있음 — 적용하면 이력만 남긴다');
            });
        });
    },

    up: function (ctx, cb) {
        if (ctx.backend === 'sqlite') { return up_sqlite(ctx, cb); }
        steps(ctx, ['SET SESSION lock_wait_timeout = 10'].concat(DDL), function (err, res) {
            cb(err, err ? res : { affectedRows: 0 });
        });
    }
};
