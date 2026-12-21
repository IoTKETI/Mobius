'use strict';
// 컨테이너 카운터(cnt.cni · cnt.cbs)를 lookup 트리거가 바꾼다 (2026-12-17, B안).
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// 앱이 cin 을 넣고 지운 뒤 카운터를 **다른 문장으로** 올리고 내렸다. 그 사이가 틈이다.
//   - 감산하지 않는 삭제 경로가 있었다 — 만료 삭제(delete_lookup_et), 배경 subtree 삭제, 손으로 친 SQL.
//   - 프로세스가 두 문장 사이에서 죽으면 그대로 남는다.
//   - 마스터 스윕과 정합이 실측한 뒤 **절대값**을 써서, 그 사이 들어온 생성·삭제의 몫을 덮었다.
// 배포 실측으로 컨테이너 30,278개 중 1,659개(5.5%)가 어긋나 있었다. 트리거는 lookup 행이 들어오고 나가는
// **그 문장 안에서** 돈다 — 어느 경로로 지워도, 중간에 죽어도 카운터가 행과 함께 움직인다.
//
// ── 왜 lookup 에 거는가 ─────────────────────────────────────────────────
// cin 본문은 lookup 을 지우면 FK(cin_ri ON DELETE CASCADE)가 지운다. MySQL 은 CASCADE 로 지운 행에서 트리거를
// 부르지 않는다(로컬 실측 — cin 에 건 트리거가 0번 돌았다). 그래서 cin 이 아니라 lookup 에 건다. 바이트는
// lookup.cs(cin 의 cs 사본, 011 · 012 가 채웠다)로 센다.
//
// ── 문장 ────────────────────────────────────────────────────────────────
// 본문은 한 문장이다. MySQL 은 BEGIN ... END 를 쓰면 mysql 클라이언트로 mobiusdb.sql 을 넣을 때 DELIMITER 가
// 필요해지고, 시험 레인은 파일을 한 번에 보낸다 — 한 문장이면 둘 다 된다. ty 조건은 WHERE 에 둔다.
// 내릴 때는 0 밑으로 가지 않는다 — MySQL 의 cni · cbs 는 bigint unsigned 라 음수가 되는 순간 **그 DELETE 가 실패한다**
// (트리거의 오류는 문장의 오류다). SQLite 는 두 컬럼이 TEXT 라 CAST 해서 수로 비교한다 — 안 하면 '100' > 20 이
// 글자 비교가 되어 거짓이다.
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 앱은 이 이력이 있을 때만 자기 증감을 멈춘다(데이터 스위치 global.cnt_counter_trigger, mobius/db_bootstrap.js).
// 트리거가 서고 앱이 아직 옛 코드로 돌면 **두 번 센다.** 기동이 적용하면 마스터가 워커를 포크하기 전에 끝나므로
// 그 창이 없다. 손으로(`--apply`) 치면 재기동까지 두 번 세고, 재기동 때 정합이 실측으로 맞춘다 — 그래서 배포
// 절차에서는 `--only` 로 다른 것만 치고 이것은 재기동에 맡긴다. CREATE TRIGGER 는 메타데이터만 바꾼다 — 행 수와
// 무관하게 즉시다. 남이 lookup 을 오래 잡고 있으면 10초만 기다리고 실패한다(다음 기동이 다시 한다).
//
// ── 권한 ────────────────────────────────────────────────────────────────
// MySQL 은 바이너리 로그가 켜져 있으면 CREATE TRIGGER 에 SUPER(또는 log_bin_trust_function_creators=1)가 필요할 수
// 있다. 그 권한이 없으면 적용이 실패하고 스위치는 꺼진 채로 남는다 — 앱이 지금까지처럼 센다. 트리거의 DEFINER 는
// 적용한 계정이다. 그 계정이 없는 서버로 덤프를 옮기면 lookup 쓰기가 전부 실패하므로 계정을 같이 옮긴다.
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
//   DROP TRIGGER lookup_cin_counter_ins;  DROP TRIGGER lookup_cin_counter_del;   그리고 이력 행을 지우고 재기동.
// 이력을 지우기 전에 재기동하면 아무도 세지 않는다(스위치가 켜진 채 트리거가 없다).
// 029 가 두 트리거를 cin_counter_ins · cin_counter_del 로 바꿨다(MySQL 은 028 이 삽입 트리거를 먼저) — 그 DB 에서는 029 ·
// 028 을 먼저 되돌린다(migrations/029 · 028 머리말).

var NAMES = ['lookup_cin_counter_ins', 'lookup_cin_counter_del'];

// 028(MySQL) · 029(두 백엔드)가 이 둘을 cin 삽입 트리거(cin_counter_ins)와 BEFORE 삭제 트리거(cin_counter_del)로 바꾼다.
// 그 트리거가 있으면 옛 것은 할 일이 아니다 — 다시 만들면 cin 하나를 두 트리거가 함께 센다. 새 설치는 처음부터 그 모양이다.
var SUPERSEDED_BY = { lookup_cin_counter_ins: 'cin_counter_ins', lookup_cin_counter_del: 'cin_counter_del' };

function todo_of(have) {
    return NAMES.filter(function (n) { return !have[n] && !(SUPERSEDED_BY[n] && have[SUPERSEDED_BY[n]]); });
}

// 백엔드마다의 문장. 스키마 파일 두 곳(mobius/db/mobiusdb.sql · mobiusdb_sqlite.sql)에 같은 글자로 들어 있다 —
// test/cnt-counter-trigger 가 대조한다.
function statements(backend) {
    if (backend === 'sqlite') {
        return [
            'CREATE TRIGGER IF NOT EXISTS lookup_cin_counter_ins AFTER INSERT ON lookup FOR EACH ROW WHEN NEW.ty = 4\n' +
            'BEGIN\n' +
            '  UPDATE cnt SET cni = CAST(cni AS INTEGER) + 1,\n' +
            '                 cbs = CAST(cbs AS INTEGER) + COALESCE(NEW.cs, 0)\n' +
            '   WHERE ri = NEW.pi;\n' +
            'END',
            'CREATE TRIGGER IF NOT EXISTS lookup_cin_counter_del AFTER DELETE ON lookup FOR EACH ROW WHEN OLD.ty = 4\n' +
            'BEGIN\n' +
            '  UPDATE cnt SET cni = CASE WHEN CAST(cni AS INTEGER) > 0 THEN CAST(cni AS INTEGER) - 1 ELSE 0 END,\n' +
            '                 cbs = CASE WHEN CAST(cbs AS INTEGER) > COALESCE(OLD.cs, 0) THEN CAST(cbs AS INTEGER) - COALESCE(OLD.cs, 0) ELSE 0 END\n' +
            '   WHERE ri = OLD.pi;\n' +
            'END'
        ];
    }
    return [
        'CREATE TRIGGER `lookup_cin_counter_ins` AFTER INSERT ON `lookup` FOR EACH ROW\n' +
        '  UPDATE `cnt` SET `cni` = `cni` + 1, `cbs` = `cbs` + COALESCE(NEW.`cs`, 0)\n' +
        '   WHERE `ri` = NEW.`pi` AND NEW.`ty` = 4',
        'CREATE TRIGGER `lookup_cin_counter_del` AFTER DELETE ON `lookup` FOR EACH ROW\n' +
        '  UPDATE `cnt` SET `cni` = CASE WHEN `cni` > 0 THEN `cni` - 1 ELSE 0 END,\n' +
        '                   `cbs` = CASE WHEN `cbs` > COALESCE(OLD.`cs`, 0) THEN `cbs` - COALESCE(OLD.`cs`, 0) ELSE 0 END\n' +
        '   WHERE `ri` = OLD.`pi` AND OLD.`ty` = 4'
    ];
}

// 이미 있는 트리거 이름 — 대신하는 트리거(028)도 같이 본다
function existing(ctx, cb) {
    var names = NAMES.concat(Object.keys(SUPERSEDED_BY).map(function (k) { return SUPERSEDED_BY[k]; }));
    var sql = (ctx.backend === 'sqlite')
        ? "select name from sqlite_master where type = 'trigger' and name in ('" + names.join("', '") + "')"
        : "select trigger_name as name from information_schema.triggers where trigger_schema = database()" +
          " and trigger_name in ('" + names.join("', '") + "')";
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        var have = {};
        (rows || []).forEach(function (r) { have[r.name || r.NAME || r.TRIGGER_NAME] = true; });
        cb(null, have);
    });
}

module.exports = {
    id: '026-cnt-counter-triggers',
    description: 'cnt.cni · cbs 를 lookup 트리거가 센다 — cin 행이 들어오고 나가는 문장 안에서 (CREATE TRIGGER, 즉시)',
    backends: ['mysql', 'sqlite'],

    // **기동 시 자동 적용한다.** 위 머리말 — 앱과 트리거가 함께 세는 창을 만들지 않으려는 것이다.
    autoApply: true,

    NAMES: NAMES,
    statements: statements,

    inspect: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, null); }
            var todo = todo_of(have);
            if (todo.length === 0) { return cb(null, '트리거가 이미 있다 — 적용하면 이력만 남긴다'); }
            cb(null, '트리거 ' + todo.join(', ') + ' 를 만든다 (메타데이터만, 즉시). 적용 뒤 재기동해야 앱이 자기 증감을 멈춘다');
        });
    },

    up: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, have); }
            var all = statements(ctx.backend);
            var need = todo_of(have);
            var todo = [];
            NAMES.forEach(function (n, i) { if (need.indexOf(n) >= 0) { todo.push({ name: n, sql: all[i] }); } });
            if (todo.length === 0) {
                console.log('    (트리거가 이미 있다 — 이력만 남긴다)');
                return cb(null, { affectedRows: 0 });
            }
            var made = [];

            // 하나만 서면 안 된다 — 삽입 트리거만 있고 이력이 없으면 앱과 트리거가 함께 올린다. 실패하면 이번에 만든
            // 것을 지우고 나간다. 지우기도 실패하면 그것을 알린다(손으로 DROP TRIGGER 해야 한다).
            function fail(aerr, ares, sql) {
                console.error('    실패: ' + sql.split('\n')[0]);
                console.error('    ' + ((ares && (ares.sqlMessage || ares.message)) || ares));
                if (ctx.backend !== 'sqlite') {
                    console.error('    바이너리 로그가 켜진 서버면 SUPER 권한(또는 log_bin_trust_function_creators=1)이 필요하다.');
                    console.error('    잠금 대기(10초)를 넘었으면 다음 기동이 다시 한다. 그때까지 앱이 지금처럼 센다.');
                }
                (function undo() {
                    if (made.length === 0) { return cb(aerr, ares); }
                    var n = made.pop();
                    ctx.db.run(ctx.db.raw('DROP TRIGGER IF EXISTS ' + n), ctx.conn, function (derr) {
                        if (derr) { console.error('    만든 트리거 ' + n + ' 를 지우지 못했다 — 손으로 DROP TRIGGER ' + n + ' 할 것'); }
                        undo();
                    }, { timeoutMs: 0 });
                })();
            }

            function create(i) {
                if (i >= todo.length) {
                    console.log('    만든 트리거: ' + made.join(', '));
                    return cb(null, { affectedRows: made.length });
                }
                ctx.db.run(ctx.db.raw(todo[i].sql), ctx.conn, function (aerr, ares) {
                    if (aerr) { return fail(aerr, ares, todo[i].sql); }
                    made.push(todo[i].name);
                    create(i + 1);
                }, { timeoutMs: 0 });
            }

            if (ctx.backend === 'sqlite') { return create(0); }
            // CREATE TRIGGER 는 lookup 의 배타 메타데이터 잠금을 잠깐 잡는다. 기본값(1년)이면 남의 긴 트랜잭션
            // 뒤에서 기동이 멈춘다(020 · 022 · 024 와 같다). 러너가 끝날 때 세션 값을 되돌린다.
            ctx.db.run(ctx.db.raw('SET SESSION lock_wait_timeout = 10'), ctx.conn, function (serr, sres) {
                if (serr) { return fail(serr, sres, 'SET SESSION lock_wait_timeout = 10'); }
                create(0);
            });
        });
    }
};
