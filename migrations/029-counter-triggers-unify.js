'use strict';
// 컨테이너 카운터 트리거를 두 백엔드에서 같은 모양으로 한다 (2026-12-21).
//
//   cin_counter_ins  AFTER INSERT ON cin     부모 lookup 의 st 와 부모 cnt 의 cni · cbs 를 올린다.
//                    MySQL 은 028 이 만든 것을 **lookup 행을 먼저 잠그는** 문장으로 바꾼다. SQLite 는 새로 건다 —
//                    026 의 lookup 삽입 트리거(lookup_cin_counter_ins)를 대신한다.
//   cin_counter_del  BEFORE DELETE ON lookup  지우는 행이 cin(ty 4)이고 **그 cin 행이 있을 때만** 부모 cni · cbs 를 내린다.
//                    026 의 lookup_cin_counter_del(AFTER, cin 행을 보지 않는다)을 대신한다.
//
// ── 왜 lookup 행을 먼저 잠그는가 ────────────────────────────────────────
// 028 의 문장(UPDATE cnt JOIN lookup ... WHERE cnt.ri)은 컨테이너의 cnt 행을 먼저, lookup 행을 나중에 잠갔다. 컨테이너
// 삭제(lookup 행을 지우면 FK 로 cnt 행이 지워진다) · 배경 subtree 삭제(같은 문장을 pi 로) · 부모 st 갱신(update_parent_st)은
// 모두 lookup 행을 먼저 잠근다(performance_schema.data_locks 로 확인, 2026-12-21). 순서가 거꾸로라 cin 이 들어오는 컨테이너를
// 지우면 교착이 났다 — 로컬에서 컨테이너 40개를 지우는 동안 연결 8개가 그 컨테이너에 cin 을 만들어 교착 280건(희생은 cin
// 생성, 응답 500). `UPDATE lookup STRAIGHT_JOIN cnt ... WHERE lookup.ri` 로 쓰면 lookup 을 먼저 잠그고 같은 시험에서 0건이다.
// **규칙: 한 컨테이너의 lookup 행과 cnt 행을 함께 잠그는 문장 · 트랜잭션은 lookup 을 먼저 잠근다.** STRAIGHT_JOIN 은 조인
// 순서를 못박는다 — 두 표 모두 PK 상수라 WHERE 만 lookup 으로 써도 지금은 같은 순서지만, 옵티마이저에 맡기지 않는다.
//
// ── 왜 cin 행이 있을 때만 내리는가 ──────────────────────────────────────
// 넣을 때는 cin 행이 센다(cin 삽입 트리거). 뺄 때는 lookup 이 센다 — MySQL 은 FK CASCADE(cin_ri)로 지운 cin 행에서 트리거를
// 부르지 않는다(026 머리말). 그래서 cin 없이 lookup 만 들어간 행(cin 삽입이 실패해 되돌리는 행 등)을 지우면 센 적 없는 것을
// 뺐다. BEFORE DELETE 는 CASCADE 전에 돌아 cin 행이 아직 있다 — 있을 때만 빼면 카운터가 언제나 cin 행 수와 같다(정합이 재는
// 기준이 그것이다). 그래서 트랜잭션이 있든 없든 카운터가 맞는다 — 029 를 만들 때 SQLite 에는 트랜잭션이 없었다(2026-12-22 에
// 생겼다, db/sqlite.js 머리말). 실측(두 백엔드): 짝 없는 lookup 행을 지우면 카운터가 그대로, cin 이 함께 지워지면 내려간다.
// 같은 까닭으로 정합 · 스윕은 저장값과 cin 실측(행 수 · cs 합)을 한 문장으로 견주어 차이만 고친다 — 고아 lookup 행은 세지
// 않는다. lookup 행 수가 cin 행 수와 다르면 교정을 미루던 장치는 2026-12-22 에 걷었다(고아가 있는 컨테이너는 영영 안 고쳐졌다).
// 비용은 cin 행 하나를 지울 때마다 cin PK 를 한 번 찾는 것이다. 바로 뒤의 CASCADE 가 같은 행을 지우므로 페이지는 이미 읽혀 있다.
// 실측(로컬 MySQL, 컨테이너 하나의 숨은 cin 19,900건을 cin_window.purge 로 지우기, 번갈아 3회씩 중앙값): AFTER 4,247ms ·
// BEFORE + EXISTS 4,387ms. 회차 사이 흔들림(4,235~4,607ms) 안이다.
//
// ── 문장 ────────────────────────────────────────────────────────────────
// MySQL 은 BEGIN ... END 없는 한 문장이다(026 머리말 — mysql 클라이언트와 시험 레인이 둘 다 받는다). SQLite 는 BEGIN ... END 이고,
// cnt 의 두 컬럼과 cin.cs 가 TEXT 라 CAST 해서 수로 셈한다. 부모가 cnt 가 아니면 st 도 올리지 않는다(MySQL 은 조인되는 행이
// 없어서, SQLite 는 EXISTS 로) — cin 의 부모는 언제나 cnt 이고(child_types) SQLite 는 cin_pi 외래 키도 있다.
//
// ── 순서 ────────────────────────────────────────────────────────────────
// MySQL: 새 삭제 트리거를 만들고 옛 것을 지운다(그 사이 둘 다 있으면 두 번 뺀다). 삽입 트리거는 이름이 같아 지우고 다시
// 만든다(그 사이 하나도 세지 않는다). 둘 다 기동 중 — 워커를 포크하기 전이라 쓰는 주체가 없을 때 한다. 옛 삭제 트리거를 못
// 지우면 만든 새 것을 지우고, 새 삽입 트리거를 못 만들면 028 의 문장으로 되돌리고 실패한다.
// SQLite: 트랜잭션 하나로 한다(SQLite 의 DDL 은 트랜잭션에 든다). 스키마 파일(mobiusdb_sqlite.sql)도 기동마다 같은 일을 한다 —
// 새 이름을 IF NOT EXISTS 로 만들고 옛 이름을 지운다. 그 파일은 마스터가 워커를 포크하기 전에 돌고, 그 뒤로는 아무것도 바꾸지
// 않는다. 그래서 SQLite 에서 이 마이그레이션은 보통 이미 된 상태를 보고 이력만 남긴다.
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 위의 순간에 쓰는 주체가 없어야 한다 — 기동이 워커를 포크하기 전에 끝낸다. 손으로 `--apply` 하지 않는다.
// 앱은 이력에 026 과 028 · 029 중 하나가 있으면 cin 생성에서 st 문장을 보내지 않는다(global.cin_insert_trigger, db_bootstrap).
//
// ── 권한 ── 026 과 같다(바이너리 로그가 켜진 MySQL 은 SUPER 또는 log_bin_trust_function_creators=1).
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
// MySQL:  DROP TRIGGER cin_counter_del; CREATE TRIGGER lookup_cin_counter_del ...(026 의 문장);
//         DROP TRIGGER cin_counter_ins; CREATE TRIGGER cin_counter_ins ...(028 의 문장);
//         DELETE FROM schema_migrations WHERE id = '029-counter-triggers-unify';  그리고 재기동.
// SQLite: 코드를 029 앞으로 되돌리기 **전에** DROP TRIGGER cin_counter_ins; DROP TRIGGER cin_counter_del;
//         DELETE FROM schema_migrations WHERE id = '029-counter-triggers-unify'; — 옛 스키마 파일이 026 의 트리거를 다시
//         만든다. 새 트리거를 남긴 채 옛 코드를 띄우면 삽입 트리거 둘이 함께 센다.

var INS = 'cin_counter_ins';
var DEL = 'cin_counter_del';
var OLD_INS = 'lookup_cin_counter_ins';     // 026 — SQLite 에만 남아 있다(MySQL 은 028 이 지웠다)
var OLD_DEL = 'lookup_cin_counter_del';     // 026
var NAMES = [INS, DEL, OLD_INS, OLD_DEL];

// 스키마 파일 두 곳에 같은 글자로 들어 있다 — test/counter-triggers-unify 가 대조한다. [삽입, 삭제] 순서.
function statements(backend) {
    if (backend === 'sqlite') {
        return [
            'CREATE TRIGGER IF NOT EXISTS cin_counter_ins AFTER INSERT ON cin FOR EACH ROW\n' +
            'BEGIN\n' +
            '  UPDATE lookup SET st = st + 1\n' +
            '   WHERE ri = NEW.pi AND EXISTS (SELECT 1 FROM cnt WHERE cnt.ri = NEW.pi);\n' +
            '  UPDATE cnt SET cni = CAST(cni AS INTEGER) + 1,\n' +
            '                 cbs = CAST(cbs AS INTEGER) + CAST(NEW.cs AS INTEGER)\n' +
            '   WHERE ri = NEW.pi;\n' +
            'END',
            'CREATE TRIGGER IF NOT EXISTS cin_counter_del BEFORE DELETE ON lookup FOR EACH ROW WHEN OLD.ty = 4\n' +
            'BEGIN\n' +
            '  UPDATE cnt SET cni = CASE WHEN CAST(cni AS INTEGER) > 0 THEN CAST(cni AS INTEGER) - 1 ELSE 0 END,\n' +
            '                 cbs = CASE WHEN CAST(cbs AS INTEGER) > COALESCE(OLD.cs, 0) THEN CAST(cbs AS INTEGER) - COALESCE(OLD.cs, 0) ELSE 0 END\n' +
            '   WHERE ri = OLD.pi AND EXISTS (SELECT 1 FROM cin WHERE cin.ri = OLD.ri);\n' +
            'END'
        ];
    }
    return [
        'CREATE TRIGGER `cin_counter_ins` AFTER INSERT ON `cin` FOR EACH ROW\n' +
        '  UPDATE `lookup` STRAIGHT_JOIN `cnt` ON `cnt`.`ri` = `lookup`.`ri`\n' +
        '     SET `lookup`.`st` = `lookup`.`st` + 1, `cnt`.`cni` = `cnt`.`cni` + 1, `cnt`.`cbs` = `cnt`.`cbs` + NEW.`cs`\n' +
        '   WHERE `lookup`.`ri` = NEW.`pi`',
        'CREATE TRIGGER `cin_counter_del` BEFORE DELETE ON `lookup` FOR EACH ROW\n' +
        '  UPDATE `cnt` SET `cni` = CASE WHEN `cni` > 0 THEN `cni` - 1 ELSE 0 END,\n' +
        '                   `cbs` = CASE WHEN `cbs` > COALESCE(OLD.`cs`, 0) THEN `cbs` - COALESCE(OLD.`cs`, 0) ELSE 0 END\n' +
        '   WHERE `ri` = OLD.`pi` AND OLD.`ty` = 4 AND EXISTS (SELECT 1 FROM `cin` WHERE `cin`.`ri` = OLD.`ri`)'
    ];
}

// MySQL 의 cin_counter_ins 가 이 판의 문장인가 — 028 의 것은 cnt 를 먼저 잠근다
function is_current_ins(row) {
    return !!row && /STRAIGHT_JOIN/i.test(String(row.stmt || ''));
}

// 이미 있는 트리거 — 이름 → { stmt }
function existing(ctx, cb) {
    var list = "('" + NAMES.join("', '") + "')";
    var sql = (ctx.backend === 'sqlite')
        ? "select name, sql as stmt from sqlite_master where type = 'trigger' and name in " + list
        : 'select trigger_name as name, action_statement as stmt from information_schema.triggers' +
          ' where trigger_schema = database() and trigger_name in ' + list;
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        var have = {};
        (rows || []).forEach(function (r) {
            have[r.name || r.NAME || r.TRIGGER_NAME] = { stmt: r.stmt || r.STMT || r.ACTION_STATEMENT || '' };
        });
        cb(null, have);
    });
}

// 할 일 — 사람이 읽는 문장들. 빈 목록이면 된 상태다.
function todo_of(backend, have) {
    var todo = [];
    if (backend === 'sqlite') {
        if (!have[INS]) { todo.push(INS + ' 를 만든다'); }
        if (have[OLD_INS]) { todo.push(OLD_INS + ' 를 지운다'); }
        if (!have[DEL]) { todo.push(DEL + ' 를 만든다'); }
        if (have[OLD_DEL]) { todo.push(OLD_DEL + ' 를 지운다'); }
        return todo;
    }
    if (!have[DEL]) { todo.push(DEL + ' 를 만든다'); }
    if (have[OLD_DEL]) { todo.push(OLD_DEL + ' 를 지운다'); }
    if (have[INS] && !is_current_ins(have[INS])) { todo.push(INS + ' 를 lookup 을 먼저 잠그는 문장으로 다시 만든다'); }
    return todo;
}

function report(ares) {
    return (ares && (ares.sqlMessage || ares.message)) || ares;
}

function up_sqlite(ctx, cb) {
    var s = statements('sqlite');
    var steps = [
        'BEGIN IMMEDIATE',
        s[0], 'DROP TRIGGER IF EXISTS ' + OLD_INS,
        s[1], 'DROP TRIGGER IF EXISTS ' + OLD_DEL,
        'COMMIT'
    ];
    (function next(i) {
        if (i >= steps.length) {
            console.log('    트리거: ' + INS + ' · ' + DEL + ' (옛 ' + OLD_INS + ' · ' + OLD_DEL + ' 는 지웠다)');
            return cb(null, { affectedRows: 0 });
        }
        ctx.db.run(ctx.db.raw(steps[i]), ctx.conn, function (err, res) {
            if (err) {
                console.error('    실패: ' + steps[i].split('\n')[0] + ' — ' + report(res));
                if (i === 0) { return cb(err, res); }
                return ctx.db.run(ctx.db.raw('ROLLBACK'), ctx.conn, function () { cb(err, res); });
            }
            next(i + 1);
        });
    })(0);
}

function up_mysql(ctx, have, cb) {
    var s = statements('mysql');
    var created_del = false;

    function run(sql, next) {
        ctx.db.run(ctx.db.raw(sql), ctx.conn, next, { timeoutMs: 0 });
    }
    function fail(aerr, ares, sql) {
        console.error('    실패: ' + String(sql).split('\n')[0]);
        console.error('    ' + report(ares));
        console.error('    바이너리 로그가 켜진 서버면 SUPER 권한(또는 log_bin_trust_function_creators=1)이 필요하다.');
        console.error('    잠금 대기(10초)를 넘었으면 다음 기동이 다시 한다.');
        cb(aerr, ares);
    }

    // 1) 삭제 트리거 — 새 것을 만들고 옛 것을 지운다. 옛 것을 못 지우면 만든 새 것을 지운다(둘이 함께 두 번 뺀다).
    function del_step(next) {
        function drop_old() {
            if (!have[OLD_DEL]) { return next(); }
            var sql = 'DROP TRIGGER IF EXISTS ' + OLD_DEL;
            run(sql, function (derr, dres) {
                if (!derr) { console.log('    지운 트리거: ' + OLD_DEL); return next(); }
                if (!created_del) { return fail(derr, dres, sql); }
                run('DROP TRIGGER IF EXISTS ' + DEL, function (uerr) {
                    if (uerr) { console.error('    만든 트리거 ' + DEL + ' 를 지우지 못했다 — 두 삭제 트리거가 함께 뺀다. 손으로 DROP TRIGGER ' + DEL + ' 할 것'); }
                    fail(derr, dres, sql);
                });
            });
        }
        if (have[DEL]) { return drop_old(); }
        run(s[1], function (cerr, cres) {
            if (cerr) { return fail(cerr, cres, s[1]); }
            created_del = true;
            console.log('    만든 트리거: ' + DEL);
            drop_old();
        });
    }

    // 2) 삽입 트리거 — 이름이 같아 지우고 다시 만든다. 못 만들면 028 의 문장으로 되돌린다.
    function ins_step(next) {
        if (is_current_ins(have[INS])) { return next(); }
        var drop = 'DROP TRIGGER IF EXISTS ' + INS;
        run(drop, function (derr, dres) {
            if (derr) { return fail(derr, dres, drop); }
            run(s[0], function (cerr, cres) {
                if (!cerr) { console.log('    다시 만든 트리거: ' + INS + ' (lookup 을 먼저 잠근다)'); return next(); }
                var old = require('./028-cin-counter-trigger').statements('mysql')[0];
                run(old, function (rerr) {
                    if (rerr) { console.error('    ' + INS + ' 를 되돌리지 못했다 — cin 을 아무도 세지 않는다. 손으로 028 의 문장을 칠 것'); }
                    fail(cerr, cres, s[0]);
                });
            });
        });
    }

    del_step(function () { ins_step(function () { cb(null, { affectedRows: 0 }); }); });
}

module.exports = {
    id: '029-counter-triggers-unify',
    description: '카운터 트리거를 두 백엔드에서 같게 — cin 삽입 트리거(lookup 을 먼저 잠근다) · cin 행이 있을 때만 빼는 삭제 트리거 (CREATE · DROP TRIGGER, 즉시)',
    backends: ['mysql', 'sqlite'],

    // **기동 시 자동 적용한다.** 위 머리말 — 트리거를 바꾸는 순간에 쓰는 주체가 없어야 한다.
    autoApply: true,

    NAMES: NAMES,
    statements: statements,

    inspect: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, null); }
            if (ctx.backend !== 'sqlite') {
                if (!have[INS]) { return cb(null, '028 의 ' + INS + ' 가 없다 — 028 을 먼저 적용해야 한다'); }
                if (!have[DEL] && !have[OLD_DEL]) { return cb(null, '026 의 삭제 트리거가 없다 — 026 을 먼저 적용해야 한다'); }
            }
            var todo = todo_of(ctx.backend, have);
            if (todo.length === 0) { return cb(null, '이미 바뀌었다 — 적용하면 이력만 남긴다'); }
            cb(null, todo.join(' · ') + ' — 메타데이터만, 즉시. 재기동이 적용한다 — 손으로 치지 않는다');
        });
    },

    up: function (ctx, cb) {
        if (ctx.backend === 'sqlite') { return up_sqlite(ctx, cb); }
        // CREATE · DROP TRIGGER 는 그 표의 배타 메타데이터 잠금을 잠깐 잡는다. 기본값(1년)이면 남의 긴 트랜잭션 뒤에서
        // 기동이 멈춘다(026 · 028 과 같다). 러너가 끝날 때 세션 값을 되돌린다.
        ctx.db.run(ctx.db.raw('SET SESSION lock_wait_timeout = 10'), ctx.conn, function (serr, sres) {
            if (serr) { return cb(serr, sres); }
            existing(ctx, function (err, have) {
                if (err) { return cb(err, have); }
                if (!have[INS]) {
                    console.error('    028 의 삽입 트리거(' + INS + ')가 없다 — 그 위에 얹는 마이그레이션이라 적용하지 않는다');
                    return cb(true, { message: '028-cin-counter-trigger 가 먼저다' });
                }
                if (!have[DEL] && !have[OLD_DEL]) {
                    console.error('    026 의 삭제 트리거가 없다 — 그 위에 얹는 마이그레이션이라 적용하지 않는다');
                    return cb(true, { message: '026-cnt-counter-triggers 가 먼저다' });
                }
                if (todo_of('mysql', have).length === 0) {
                    console.log('    (이미 바뀌었다 — 이력만 남긴다)');
                    return cb(null, { affectedRows: 0 });
                }
                up_mysql(ctx, have, cb);
            });
        });
    }
};
