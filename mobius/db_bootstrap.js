'use strict';
// Applies at start-up only the migrations that finish immediately (autoApply), records them in schema_migrations, and reports the rest in the log. This covers what a schema file cannot express: MySQL server settings. Long-running migrations are never run here.

var migrate = require('../tools/migrate');
var db = require('./db');
var db_errors = require('./db/errors');
var pool_sizing = require('./pool_sizing');

// Checks that max_connections covers the application's demand and raises it when it does not. It only raises; a value an operator set above the floor is left alone. Runs at every boot because a lost SET PERSIST (restore, RESET PERSIST) is not caught by the one-time migration record.
function ensure_connection_ceiling(ctx, cb) {
    // The core only knows the number it needs; which statements to run is the adapter's business.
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

// Sets the data-state switches from the migration record. This is not a backend branch: it describes what state the data is in, which the core must know. Read once at boot. Workers call readDataSwitches (below) because run() is primary-only while discovery runs in workers. An unreadable record leaves the switches false, which selects the slower but correct path.
function set_data_switches(applied) {
    var has = function (id) { return applied.indexOf(id) >= 0; };

    // Whether lookup.cs / lookup.cnf are filled for every row. Migration 012 is recorded only when no CIN row is left unfilled, so its presence means discovery may trust those two columns; without it discovery joins cin.
    global.lookup_has_cin_attrs = has('012-lookup-cin-attrs-filled');

    if (global.lookup_has_cin_attrs) {
        console.log('[db_bootstrap] lookup.cs / cnf 백필 완료 — discovery 가 조인 없이 거른다');
    }

    // Whether cin.con_type exists (020). If so, con is stored and returned with the type it was sent with (mobius/con_value.js); if not, numbers and booleans become strings and the column is not written.
    global.cin_has_con_type = has('020-cin-con-type');

    if (global.cin_has_con_type) {
        console.log('[db_bootstrap] cin.con_type 있음 — con 의 타입을 지킨다');
    }

    // Whether the Release 3 attribute columns exist (024, autoApply). When they do not, the new attributes are rejected with 400-25 (r3_unavailable in mobius/attr_lists.js) and the columns are not written. 024 is applied at boot, so this is normally on from the first boot; it stays off only for a boot where applying it failed on a lock wait, and the next boot tries again.
    global.r3_attr_columns = has('024-release3-attrs');

    if (global.r3_attr_columns) {
        console.log('[db_bootstrap] Release 3 속성 컬럼 있음 — 새 속성을 받는다');
    }

    // Whether the lookup triggers count the containers (026, autoApply). When on, the application does not change cni and cbs; the trigger does it in the statement that changes the cin row. When off the application counts (a server where triggers may not be created, or a boot where applying 026 failed). The switch and the triggers must agree, so one migration creates both the triggers and the record, and the boot applies it before the workers start.
    global.cnt_counter_trigger = has('026-cnt-counter-triggers');

    if (global.cnt_counter_trigger) {
        console.log('[db_bootstrap] 컨테이너 카운터 트리거 있음 — 앱은 cni · cbs 를 세지 않는다');
    }

    // Does the cin insert trigger raise the parent's cni, cbs and st (MySQL 028 or 029, SQLite 029, all autoApply)? When on, a cin create sends no st statement (mobius/resource.js). It sits on top of 026, so 026 is required too: 028 and 029 refuse to apply without the triggers of 026, but a ledger may have been edited by hand.
    global.cin_insert_trigger = global.cnt_counter_trigger &&
        (has('028-cin-counter-trigger') || has('029-counter-triggers-unify'));

    if (global.cin_insert_trigger) {
        console.log('[db_bootstrap] cin 삽입 트리거 있음 — cin 생성은 트랜잭션 하나, 부모 st 는 트리거가 올린다');
    }
}

// Reads only the data-state switches; called by workers and by the periodic job process. A single select, safe to run concurrently. Never blocks the boot: a failed read leaves the switches false.
//
// callback(null, ok): ok tells whether the switches were read. Workers ignore it. The periodic job process does not run without them, because with the counter triggers (026) in the DB and the switch off it would subtract purged cin twice.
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

// Primary only. Concurrent workers applying the same migration would collide on the schema_migrations primary key.
exports.run = function (callback) {
    var all;
    try {
        all = migrate.loadMigrations();
    }
    catch (e) {
        console.error('[db_bootstrap] 마이그레이션을 읽지 못했다: ' + ((e && e.message) || e));
        return callback(null);   // never block the boot
    }

    db.getConnection(function (code, connection) {
        if (code !== '200' || !connection) {
            // No connection: skip. A DB connection failure is handled by app.js.
            console.error('[db_bootstrap] 커넥션을 못 얻어 건너뛴다');
            return callback(null);
        }

        // backend is the name the facade actually picked; migrate.pending() matches it against each migration's backends list.
        var ctx = { db: db, conn: connection, backend: db.backendName() };

        // Always finish through the ceiling check, whatever happened to the migrations, so a lost server setting is repaired even when nothing is pending.
        function finish(err) {
            if (err) {
                console.error('[db_bootstrap] ' + ((err && err.message) || err));
            }
            ensure_connection_ceiling(ctx, function () {
                db.release(connection);
                callback(null);   // the boot continues in every case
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
                    // These may take long; they are never run automatically.
                    console.log('[db_bootstrap] 적용되지 않은 마이그레이션 ' +
                                manual.length + '개 — 자동 적용 대상이 아니다:');
                    manual.forEach(function (m) { console.log('    ' + m.id); });
                    console.log('    적용하려면: node tools/migrate.js --apply ' + ctx.backend);
                }

                if (auto.length === 0) { return finish(null); }

                console.log('[db_bootstrap] 즉시 끝나는 마이그레이션 ' +
                            auto.length + '개를 적용한다');
                // An automatic migration can turn a switch on (024). The switches set above come from the record before it was applied, so they are read again for the master of this boot. Workers read them on their own after being forked (readDataSwitches).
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
