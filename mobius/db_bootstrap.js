'use strict';
// 기동 시 **즉시 끝나는** 마이그레이션만 자동으로 적용한다.
//
// ── 무엇을 푸는 문제인가 ────────────────────────────────────────────────
// MySQL 을 새로 설치하고 Mobius 를 띄우면 지금 배포와 상태가 달라진다.
// 스키마는 다르지 않다 — mobiusdb.sql 이 마이그레이션 결과와 같게 만들고,
// test/schema-drift.test.js 가 그것을 양방향으로 강제한다. SQLite 도
// 다르지 않다 — PRAGMA 를 connect 마다 건다.
//
// **딱 하나가 다르다: MySQL 서버 설정.** 그 값들은 conf.json 이 아니라 DB
// 서버 자신에 있어서 스키마 파일이 만들 수 없다. 그래서 새 설치는 내구성이
// 꺼진 채로, 격리수준이 다른 채로 뜬다.
//
// 사람이 명령을 한 번 치게 하는 방법은 쓰지 않는다 — 치는 것을 잊으면
// 그 설치는 영영 다른 상태로 남고, 무엇이 다른지 아무도 모른다.
//
// ── 왜 set_tuning 의 반복이 아닌가 ──────────────────────────────────────
// 예전 set_tuning 은 **기동마다** SET GLOBAL 로 값을 덮어썼다. 운영자가
// my.cnf 에 적어 둔 값을 앱이 조용히 뒤집었고, 그래서 지워졌다(f4e26ec).
//
// 여기는 다르다. 마이그레이션은 **한 번만** 돌고 schema_migrations 에
// 기록된다. 그 뒤 운영자가 값을 바꾸면 그대로 둔다 — 다시 덮어쓰지 않는다.
// "설치할 때 한 번" 과 "기동마다" 의 차이다.
//
// ── 왜 전부가 아니라 즉시 끝나는 것만인가 ───────────────────────────────
// 마이그레이션 001 은 배포에서 **20.6분** 걸렸다(lookup 5,740만 행에 인덱스).
// 그런 것이 기동 경로에서 돌면 재기동이 20분 멈춘다. 그래서 각 마이그레이션이
// autoApply 로 스스로 밝히고, 밝히지 않은 것은 여기서 절대 돌지 않는다.
//
// 남은 것은 로그로 알린다 — 조용히 넘어가면 "왜 안 도나" 를 알 수 없다.

var migrate = require('../tools/migrate');
var db = require('./db');
var db_errors = require('./db/errors');
var pool_sizing = require('./pool_sizing');

// max_connections 가 앱의 요구를 담는지 보고, 모자라면 올린다.
//
// **올리기만 한다.** 운영자나 관리 콘솔이 바닥 위로 올려 둔 값은 그대로
// 둔다 — 높은 것은 해가 없고(MySQL 은 실제 접속만큼만 자원을 쓴다), 내리면
// 그 여유를 쓰던 다른 클라이언트를 끊는다.
//
// 옛 set_tuning 과 갈리는 지점이 이것이다. 그쪽은 기동마다 2000 으로
// **덮어썼고**, 그래서 운영자가 my.cnf 에 적어 둔 값이 무시됐다.
// 여기는 바닥 미달일 때만 손댄다.
//
// 왜 마이그레이션이 아니라 기동마다인가: SET PERSIST 가 유실되면(DB 복구,
// RESET PERSIST, 파일 손상) 값이 MySQL 기본값 151 로 떨어지는데, 그때
// 마이그레이션은 이미 schema_migrations 에 기록돼 있어 다시 돌지 않는다.
// 그러면 아무도 안 고친다.
function ensure_connection_ceiling(ctx, cb) {
    // **코어가 아는 것은 산수뿐이다.**
    //
    // 여기에 두 가지가 더 있었다. 처음에는 `ctx.backend !== 'mysql'` 이라는
    // 이름 비교였고, 그다음에는 `db.can('serverTuning')` 이라는 능력 질의였다.
    // 둘 다 게이트만 바꿨을 뿐 **본문은 그대로 MySQL SQL 이었다** —
    // `select @@global.max_connections` 와 `SET PERSIST` 를 코어가 문자열로
    // 만들고 있었다.
    //
    // 그래서 능력 질의는 오히려 더 나빴다. 이름 비교는 다른 백엔드에서 조용히
    // 건너뛰기라도 했는데, 능력이 참인 백엔드가 붙으면 MySQL 문장이 그대로
    // 그쪽으로 날아간다. 불리언은 "할 수 있다" 만 말하고 "어떻게" 는 말하지
    // 못하기 때문에 생긴 일이다.
    //
    // 지금은 필요한 수만 넘긴다. 무슨 문장을 낼지는 어댑터가 정한다.
    var floor = pool_sizing.currentFloor();

    db.ensureConnectionCeiling(floor, ctx.conn, function (err, res) {
        if (err) {
            console.error('[db_bootstrap] 동시 접속 상한을 올리지 못했다: ' +
                db_errors.text(res));
            console.error('    서버 설정을 바꿀 권한이 있는지 확인할 것');
            return cb(null);
        }
        if (res && res.applied) {
            console.log('[db_bootstrap] 동시 접속 상한 ' + res.before + ' -> ' + res.after +
                        ' (풀 ' + (global.use_db_connection_limit || 25) +
                        ' x 프로세스 ' + pool_sizing.processCount() + ' = 필요 ' + floor + ')');
        }
        cb(null);
    });
}

// 마이그레이션 기록을 읽어 **데이터 상태 스위치**를 세운다.
//
// ── 이것은 백엔드 분기가 아니다 ─────────────────────────────────────────
// 코어가 "어느 DB 위에 있는가" 를 아는 것은 없앴다. 이것은 다른 종류다 —
// "이 DB 의 데이터가 어느 상태인가" 이고, 그것은 코어가 알아야 한다.
// 같은 MySQL 이라도 백필 전과 후에 할 수 있는 일이 다르기 때문이다.
//
// ── 왜 기동 때 한 번인가 ────────────────────────────────────────────────
// 요청마다 물으면 그 자체가 비용이고, 중간에 값이 바뀌면 한 요청 안에서
// 두 경로가 섞인다. 마이그레이션은 사람이 적용하는 것이고 그 뒤에는 재기동이
// 따르므로, 기동 때 한 번 정하는 것으로 충분하다.
//
// ── 마스터만으로는 안 된다 ──────────────────────────────────────────────
// run() 은 마스터에서만 불린다(워커 24개가 동시에 마이그레이션을 적용하려
// 들면 안 되기 때문이다). 그런데 **discovery 는 워커에서 돈다.** 마스터에만
// 스위치를 세우면 정작 쓰는 쪽이 못 받는다.
//
// 그래서 읽기 전용 부분을 따로 뺐다 — exports.readDataSwitches 다. 워커도
// 그것을 부른다. schema_migrations 를 select 하는 것뿐이라 경합이 없다.
//
// 못 읽으면 false 로 남는다. **false 는 안전한 쪽이다** — 예전 경로(cin 조인)라
// 느리지만 답이 맞다. 반대로 틀리는 일은 없다.
function set_data_switches(applied) {
    var has = function (id) { return applied.indexOf(id) >= 0; };

    // lookup.cs / lookup.cnf 가 **전부** 채워졌는가.
    //
    // 012 는 "안 채워진 CIN 이 하나도 없다" 를 확인해야만 기록된다(적용을
    // 거부한다). 그래서 이 기록이 있다는 것은 곧 discovery 가 lookup 의
    // 두 컬럼을 믿어도 된다는 뜻이다.
    //
    // 없으면 false — 예전처럼 cin 을 조인한다. 느리지만 답이 맞다.
    global.lookup_has_cin_attrs = has('012-lookup-cin-attrs-filled');

    if (global.lookup_has_cin_attrs) {
        console.log('[db_bootstrap] lookup.cs / cnf 백필 완료 — discovery 가 조인 없이 거른다');
    }

    // cin.con_type 이 있는가(020). 있으면 con 을 받은 타입 그대로 저장하고 되돌린다
    // (mobius/con_value.js). 없으면 false — 지금까지처럼 숫자·불리언을 문자열로 바꾸고
    // 컬럼을 쓰지 않는다. 컬럼이 없는 DB 에서 그 컬럼에 쓰면 cin 쓰기가 전부 실패한다.
    global.cin_has_con_type = has('020-cin-con-type');

    if (global.cin_has_con_type) {
        console.log('[db_bootstrap] cin.con_type 있음 — con 의 타입을 지킨다');
    }

    // Release 3 의 새 속성 컬럼이 있는가(024, autoApply). 없으면 false — 새 속성을 400-25 로 받지 않고
    // (mobius/attr_lists.js 의 r3_unavailable) 그 컬럼을 쓰지 않는다. 컬럼이 없는 DB 에서 그 컬럼에 쓰면
    // 생성이 전부 실패한다. 024 는 기동이 적용하므로 보통은 첫 기동부터 켜진다 — 잠금 대기로 적용이
    // 실패한 기동만 꺼진 채로 돈다(다음 기동이 다시 한다).
    global.r3_attr_columns = has('024-release3-attrs');

    if (global.r3_attr_columns) {
        console.log('[db_bootstrap] Release 3 속성 컬럼 있음 — 새 속성을 받는다');
    }

    // 컨테이너 카운터를 lookup 트리거가 세는가(026, autoApply). 켜지면 앱은 cni · cbs 를 올리고 내리지 않는다 —
    // 트리거가 cin 행과 같은 문장 안에서 한다. 꺼져 있으면 지금까지처럼 앱이 센다(트리거를 만들 권한이 없는
    // 서버 · 잠금 대기로 적용이 실패한 기동). **켜진 채 트리거가 없거나 꺼진 채 트리거가 있으면 어긋난다** —
    // 그래서 이력과 트리거는 한 마이그레이션이 함께 만들고, 기동이 적용해 워커가 뜨기 전에 정한다.
    global.cnt_counter_trigger = has('026-cnt-counter-triggers');

    if (global.cnt_counter_trigger) {
        console.log('[db_bootstrap] 컨테이너 카운터 트리거 있음 — 앱은 cni · cbs 를 세지 않는다');
    }

    // cin 삽입 트리거가 부모 cni · cbs · st 를 올리는가(MySQL 은 028 · 029, SQLite 는 029 — 모두 autoApply). 켜지면 cin
    // 생성은 st 문장을 보내지 않는다(mobius/resource.js). 026 위에 얹으므로 026 도 있어야 켠다 — 028 · 029 는 026 의
    // 트리거가 없으면 적용을 거절하지만, 이력을 손으로 고친 DB 도 있다.
    global.cin_insert_trigger = global.cnt_counter_trigger &&
        (has('028-cin-counter-trigger') || has('029-counter-triggers-unify'));

    if (global.cin_insert_trigger) {
        console.log('[db_bootstrap] cin 삽입 트리거 있음 — cin 생성은 트랜잭션 하나, 부모 st 는 트리거가 올린다');
    }
}

// 데이터 상태 스위치만 읽는다. **워커가 부른다.**
//
// run() 은 마스터 전용이라(마이그레이션 적용이 들어 있다) 워커는 그것을
// 못 부른다. 그런데 그 스위치를 실제로 쓰는 곳은 워커의 discovery 다.
// 여기는 select 하나뿐이라 워커 24개가 동시에 불러도 문제가 없다.
//
// **어떤 실패에도 기동을 막지 않는다.** 못 읽으면 스위치가 false 로 남고,
// false 는 예전 경로다 — 느리지만 답이 맞다.
//
// callback(null, ok) — ok 는 스위치를 읽었는가. 워커는 보지 않는다. 주기 작업 프로세스는 못 읽었으면 돌지 않는다
// (카운터 트리거 026 이 있는데 스위치가 꺼져 있으면 정리한 cin 을 두 번 뺀다).
exports.readDataSwitches = function (callback) {
    var done = function (ok) { if (callback) { callback(null, !!ok); } };

    db.getConnection(function (code, connection) {
        if (code !== '200' || !connection) { return done(); }

        var ctx = { db: db, conn: connection, backend: db.backendName() };
        migrate.ensureTable(ctx, function (terr) {
            if (terr) { db.release(connection); return done(); }
            migrate.appliedIds(ctx, function (aerr, applied) {
                if (!aerr) { set_data_switches(applied || []); }
                db.release(connection);
                done(!aerr);
            });
        });
    });
};

// 마스터에서만 돈다. 워커 24개가 동시에 같은 마이그레이션을 적용하려 들면
// schema_migrations 의 PK 가 충돌하고, 그중 하나만 이기고 나머지는 에러를
// 낸다. 기동 로그가 그 에러로 덮인다.
exports.run = function (callback) {
    var all;
    try {
        all = migrate.loadMigrations();
    }
    catch (e) {
        console.error('[db_bootstrap] 마이그레이션을 읽지 못했다: ' + ((e && e.message) || e));
        return callback(null);   // 기동을 막지 않는다
    }

    db.getConnection(function (code, connection) {
        if (code !== '200' || !connection) {
            // 커넥션이 없으면 그냥 넘어간다. DB 연결 실패는 app.js 가
            // 자기 방식으로 다룬다 — 여기서 기동을 막으면 원인이 가려진다.
            console.error('[db_bootstrap] 커넥션을 못 얻어 건너뛴다');
            return callback(null);
        }

        // backend 는 파사드가 **실제로 고른** 이름이어야 한다.
        //
        // 여기 `global.usedb || 'mysql'` 이라고 적혀 있었다. 그것은 파사드의
        // pick() 과 규칙이 다른 두 번째 기본값 결정이라, conf 에 오타가 있으면
        // 마이그레이션 필터가 앱과 다른 백엔드를 기준으로 돈다.
        //
        // 이름을 여기서 쓰는 이유는 하나뿐이다 — migrate.pending() 이 각
        // 마이그레이션의 backends: ['mysql'] 과 대조해야 하기 때문이다.
        // 그 자리에서는 이름이 곧 데이터라 피할 방법이 없다. 동작을 가르는
        // 판단은 이름으로도 능력으로도 하지 않는다 — 어댑터에게 시킨다
        // (위 ensure_connection_ceiling).
        var ctx = { db: db, conn: connection, backend: db.backendName() };

        // 마이그레이션이 어떻게 끝났든 **언제나** 바닥 검사를 거쳐서 나간다.
        //
        // 이것을 "적용할 마이그레이션이 있을 때" 안에 두면 검사가 영영 안 돈다.
        // 이미 다 적용된 서버(=배포된 모든 서버)는 pending 이 0 이라 그 분기에
        // 들어가지도 못하기 때문이다. 그러면 설정 유실을 고치겠다는 목적 자체가
        // 사라진다 — 유실은 마이그레이션을 다 적용한 뒤에 온다.
        function finish(err) {
            if (err) {
                console.error('[db_bootstrap] ' + ((err && err.message) || err));
            }
            ensure_connection_ceiling(ctx, function () {
                db.release(connection);
                callback(null);   // 어떤 경우에도 기동은 계속한다
            });
        }

        migrate.ensureTable(ctx, function (terr) {
            if (terr) { return finish(terr); }

            migrate.appliedIds(ctx, function (aerr, applied) {
                if (aerr) { return finish(aerr); }

                set_data_switches(applied || []);

                var pending = migrate.pending(all, applied || [], ctx.backend);
                if (pending.length === 0) { return finish(null); }

                var auto = pending.filter(function (m) { return m.autoApply === true; });
                var manual = pending.filter(function (m) { return m.autoApply !== true; });

                if (manual.length > 0) {
                    // 시간이 오래 걸릴 수 있는 것들이다. 자동으로 돌리지 않는다.
                    console.log('[db_bootstrap] 적용되지 않은 마이그레이션 ' +
                                manual.length + '개 — 자동 적용 대상이 아니다:');
                    manual.forEach(function (m) { console.log('    ' + m.id); });
                    console.log('    적용하려면: node tools/migrate.js --apply ' + ctx.backend);
                }

                if (auto.length === 0) { return finish(null); }

                console.log('[db_bootstrap] 즉시 끝나는 마이그레이션 ' +
                            auto.length + '개를 적용한다');
                // 자동 적용이 스위치를 켤 수 있다(024). 위에서 세운 스위치는 적용 **전** 이력이라,
                // 다시 읽지 않으면 이번 기동의 마스터(cb.create 의 csz)가 꺼진 채로 돈다. 워커는 포크된
                // 뒤 readDataSwitches 로 따로 읽는다.
                migrate.apply(ctx, auto, function (err) {
                    migrate.appliedIds(ctx, function (aerr2, applied2) {
                        if (!aerr2) { set_data_switches(applied2 || []); }
                        finish(err);
                    });
                });
            });
        });
    });
};
