'use strict';
// cin 을 넣을 때 부모 컨테이너의 cni · cbs 와 부모 st 를 cin 삽입 트리거 한 문장이 올린다 (2026-12-21, MySQL).
//
// **029 가 이 트리거를 고쳐 다시 만든다.** 아래 문장은 cnt 행을 먼저, lookup 행을 나중에 잠가서 lookup 을 먼저 잠그는
// 컨테이너 삭제와 교착했다. 029 는 lookup 을 먼저 잠그는 문장으로 바꾸고, 삭제 트리거도 cin_counter_del 로 바꾼다
// (migrations/029 머리말). 이 파일의 문장은 적용한 그대로 둔다 — 029 가 실패해 되돌릴 때 쓴다.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// cin 생성은 세 문장이었다 — lookup insert(026 의 삽입 트리거가 부모 cnt 행을 잠그고 cni · cbs 를 올린다) → cin insert →
// 부모 lookup 의 st + 1. 문장마다 따로 커밋해서 디스크 동기화가 세 번이었고, 셋 사이에 죽으면 st 가 빠졌다.
// 세 문장을 트랜잭션 하나로 묶기만 하면 동기화는 한 번이 되지만, 부모 cnt 행 잠금을 **첫 문장에서** 잡아 커밋까지
// 쥐게 된다. 같은 컨테이너에 동시에 들어온 생성이 그 잠금 뒤에 줄을 섰다(로컬 실측, sync_binlog=0, 같은 컨테이너
// 동시 24 — p50 +5ms · 처리량 -12%).
//
// 그래서 증가를 cin 삽입 트리거로 옮기고 st 도 같은 문장에서 올린다. 부모 행 잠금은 생성의 **마지막 문장**에서 잡히고
// 바로 커밋에서 풀린다. 앱은 lookup · cin 두 insert 만 트랜잭션 하나로 보낸다(mobius/resource.js 의 cin 생성).
// 로컬 실측(sync_binlog=0, 6회 중앙값, p50/p99 ms · 초당 건수):
//   순차               4.57/6.05 · 191   →  3.03/3.83 · 305
//   같은 컨테이너 24   49.8/63.4 · 371   →  28.5/42.1 · 775   (잠금 대기 43.5 → 24.3 ms/건)
//   컨테이너 분산      13.7/35.7 · 1,275 →  9.7/20.7 · 2,000
// 카운터 어긋남 0건 · 오류 0건. 도구는 메모리 자산 txn-bench.
//
// ── 삭제 트리거는 그대로다 ─────────────────────────────────────────────
// 026 의 lookup_cin_counter_del 은 lookup 에 둔다. MySQL 은 FK CASCADE(cin_ri)로 지운 cin 행에서 트리거를 부르지 않는다.
// 그래서 넣을 때는 cin 이, 뺄 때는 lookup 이 센다. 둘이 짝이 맞으려면 **cin 없이 lookup 만 들어간 행이 없어야 한다**
// — 그런 행은 삽입 트리거가 세지 않았는데 지울 때 빠진다. 앱은 두 insert 를 한 트랜잭션으로 묶어 그런 행이 남지 않게
// 한다(cin 삽입이 실패하면 둘 다 되돌린다). 묶지 않은 옛 코드가 cin 삽입에 실패해 lookup 을 지우면 한 건 덜 센다 —
// 그것은 정합이 맞춘다. 그래서 스위치는 이 이력으로 켠다(아래).
//
// ── 문장 ────────────────────────────────────────────────────────────────
// 026 과 같이 BEGIN ... END 없는 한 문장이다(mysql 클라이언트로 mobiusdb.sql 을 넣을 때 DELIMITER 가 필요 없다).
// 다중 표 UPDATE 하나가 cnt 행과 그 lookup 행을 같이 바꾼다. 부모가 cnt 가 아니면(조인되는 행이 없으면) 아무것도 바꾸지
// 않는다 — 앱의 st 문장(update_parent_counters)도 cnt 가 있을 때만 올렸다. cin.cs 는 NOT NULL 이라 COALESCE 가 없다.
//
// ── 왜 MySQL 만인가 ─────────────────────────────────────────────────────
// SQLite 어댑터는 트랜잭션을 쓰지 않고(워커마다 핸들 하나를 공유한다) 행 잠금도 없어 얻는 것이 없다. 그리고 트랜잭션
// 없이 cin 삽입이 실패해 lookup 을 지우면 위의 짝이 어긋난다. SQLite 는 026 의 트리거 둘 그대로다.
// (만들 때의 사정이다. 029 가 두 백엔드에 같은 트리거를 두고, 2026-12-22 부터 SQLite 도 트랜잭션이 있다.)
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 앱은 이력에 026 과 이것이 다 있을 때만 st 문장을 멈추고 cin 생성을 트랜잭션으로 묶는다(데이터 스위치
// global.cin_insert_trigger, mobius/db_bootstrap.js). 트리거가 서고 앱이 옛 코드로 돌면 **st 를 두 번 올린다**(cni · cbs 는
// 026 스위치가 이미 앱을 멈춰 두었다). 기동이 적용하면 워커를 포크하기 전에 끝나 그 창이 없다. 손으로 `--apply` 하지 않는다.
// CREATE · DROP TRIGGER 는 메타데이터만 바꾼다 — 행 수와 무관하게 즉시다. 남이 cin · lookup 을 오래 잡고 있으면 10초만
// 기다리고 실패한다(다음 기동이 다시 한다 — 그때까지 026 그대로 돈다).
//
// ── 순서 ────────────────────────────────────────────────────────────────
// 새 트리거를 먼저 만들고 옛 삽입 트리거를 지운다. 두 DDL 사이의 아주 짧은 동안 둘 다 있으면 그 사이 들어온 cin 은 cni · cbs
// 를 두 번 센다 — 기동 중이라 워커가 없어 쓰는 주체가 없다. 거꾸로(지우고 만들기) 하면 그 사이에 하나도 세지 않는다.
// 옛 것을 못 지우면 만든 새 것을 지우고 실패한다 — 둘이 함께 남으면 매번 두 번 센다.
//
// ── 권한 ────────────────────────────────────────────────────────────────
// 026 과 같다 — 바이너리 로그가 켜진 서버는 SUPER(또는 log_bin_trust_function_creators=1)가 필요할 수 있다. 그 권한이
// 없으면 적용이 실패하고 스위치는 꺼진 채 남는다 — 026 그대로 돈다. 트리거의 DEFINER 는 적용한 계정이다.
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
// 셋을 한 번에 한다 — 트리거 둘과 이력. 그리고 재기동.
//   CREATE TRIGGER lookup_cin_counter_ins ... (026 의 문장);  DROP TRIGGER cin_counter_ins;
//   DELETE FROM schema_migrations WHERE id = '028-cin-counter-trigger';
// 이력만 지우고 트리거를 두면 앱의 st 와 트리거의 st 가 함께 올라간다. 트리거만 바꾸고 이력을 두면 st 를 아무도 올리지 않는다.

var NEW_INS = 'cin_counter_ins';
var OLD_INS = 'lookup_cin_counter_ins';
var DEL = 'lookup_cin_counter_del';
var NEW_DEL = 'cin_counter_del';            // 029 가 DEL 을 이것으로 바꾼다 — 있으면 삭제 트리거가 있는 것이다
var NAMES = [NEW_INS, OLD_INS, DEL, NEW_DEL];

// mobius/db/mobiusdb.sql 에 같은 글자로 들어 있다 — test/cin-insert-trigger 가 대조한다.
function statements(backend) {
    if (backend !== 'mysql') { return []; }
    return [
        'CREATE TRIGGER `cin_counter_ins` AFTER INSERT ON `cin` FOR EACH ROW\n' +
        '  UPDATE `cnt` JOIN `lookup` ON `lookup`.`ri` = `cnt`.`ri`\n' +
        '     SET `cnt`.`cni` = `cnt`.`cni` + 1, `cnt`.`cbs` = `cnt`.`cbs` + NEW.`cs`, `lookup`.`st` = `lookup`.`st` + 1\n' +
        '   WHERE `cnt`.`ri` = NEW.`pi`'
    ];
}

function existing(ctx, cb) {
    var sql = "select trigger_name as name from information_schema.triggers where trigger_schema = database()" +
              " and trigger_name in ('" + NAMES.join("', '") + "')";
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        var have = {};
        (rows || []).forEach(function (r) { have[r.name || r.NAME || r.TRIGGER_NAME] = true; });
        cb(null, have);
    });
}

module.exports = {
    id: '028-cin-counter-trigger',
    description: 'cin 삽입 트리거 한 문장이 부모 cni · cbs · st 를 올린다 — lookup 삽입 트리거를 대신한다 (CREATE · DROP TRIGGER, 즉시)',
    backends: ['mysql'],

    // **기동 시 자동 적용한다.** 위 머리말 — 앱과 트리거가 st 를 함께 올리는 창을 만들지 않으려는 것이다.
    autoApply: true,

    NAMES: NAMES,
    statements: statements,

    inspect: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, null); }
            if (!have[DEL] && !have[NEW_DEL]) { return cb(null, '026 의 삭제 트리거가 없다 — 026 을 먼저 적용해야 한다'); }
            if (have[NEW_INS] && !have[OLD_INS]) { return cb(null, '이미 바뀌었다 — 적용하면 이력만 남긴다'); }
            var todo = [];
            if (!have[NEW_INS]) { todo.push('트리거 ' + NEW_INS + ' 를 만들고'); }
            todo.push(have[OLD_INS] ? OLD_INS + ' 를 지운다' : '(지울 ' + OLD_INS + ' 는 없다)');
            cb(null, todo.join(' ') + ' — 메타데이터만, 즉시. 재기동이 적용한다 — 손으로 치지 않는다');
        });
    },

    up: function (ctx, cb) {
        function fail(aerr, ares, sql, undo) {
            console.error('    실패: ' + String(sql).split('\n')[0]);
            console.error('    ' + ((ares && (ares.sqlMessage || ares.message)) || ares));
            console.error('    바이너리 로그가 켜진 서버면 SUPER 권한(또는 log_bin_trust_function_creators=1)이 필요하다.');
            console.error('    잠금 대기(10초)를 넘었으면 다음 기동이 다시 한다. 그때까지 026 의 트리거 그대로 센다.');
            if (!undo) { return cb(aerr, ares); }
            ctx.db.run(ctx.db.raw('DROP TRIGGER IF EXISTS ' + NEW_INS), ctx.conn, function (derr) {
                if (derr) {
                    console.error('    만든 트리거 ' + NEW_INS + ' 를 지우지 못했다 — 두 삽입 트리거가 함께 센다. 손으로 DROP TRIGGER ' +
                                  NEW_INS + ' 할 것');
                }
                cb(aerr, ares);
            }, { timeoutMs: 0 });
        }

        // CREATE · DROP TRIGGER 는 그 표의 배타 메타데이터 잠금을 잠깐 잡는다. 기본값(1년)이면 남의 긴 트랜잭션 뒤에서
        // 기동이 멈춘다(020 · 022 · 024 · 026 과 같다). 러너가 끝날 때 세션 값을 되돌린다.
        ctx.db.run(ctx.db.raw('SET SESSION lock_wait_timeout = 10'), ctx.conn, function (serr, sres) {
            if (serr) { return fail(serr, sres, 'SET SESSION lock_wait_timeout = 10', false); }
            existing(ctx, function (err, have) {
                if (err) { return cb(err, have); }
                if (!have[DEL] && !have[NEW_DEL]) {
                    console.error('    026 의 삭제 트리거(' + DEL + ')가 없다 — 그 위에 얹는 마이그레이션이라 적용하지 않는다');
                    return cb(true, { message: '026-cnt-counter-triggers 가 먼저다' });
                }
                if (have[NEW_INS] && !have[OLD_INS]) {
                    console.log('    (이미 바뀌었다 — 이력만 남긴다)');
                    return cb(null, { affectedRows: 0 });
                }

                function drop_old(made) {
                    if (!have[OLD_INS]) {
                        console.log('    만든 트리거: ' + NEW_INS);
                        return cb(null, { affectedRows: 1 });
                    }
                    var sql = 'DROP TRIGGER IF EXISTS ' + OLD_INS;
                    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (derr, dres) {
                        if (derr) { return fail(derr, dres, sql, made); }
                        console.log('    ' + (made ? '만든 트리거: ' + NEW_INS + ' · ' : '') + '지운 트리거: ' + OLD_INS);
                        cb(null, { affectedRows: made ? 2 : 1 });
                    }, { timeoutMs: 0 });
                }

                if (have[NEW_INS]) { return drop_old(false); }
                var csql = statements('mysql')[0];
                ctx.db.run(ctx.db.raw(csql), ctx.conn, function (cerr, cres) {
                    if (cerr) { return fail(cerr, cres, csql, false); }
                    drop_old(true);
                }, { timeoutMs: 0 });
            });
        });
    }
};
