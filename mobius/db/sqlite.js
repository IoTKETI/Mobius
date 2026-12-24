'use strict';
// SQLite adapter. No pool; one connection (sqlite3.Database) per worker is shared.
//
// ── Transactions: a gate on the single connection ───
// getConnection gives a different handle on every borrow (Handle, an empty object that can be released). Every statement goes to the same connection, but while one handle holds a transaction (begin to commit or rollback) the statements of other handles wait in a queue: mixed into the same connection they would read uncommitted rows, or have their writes rolled back with someone else's. So the facade's transaction runs the same code as on MySQL (capabilities.transaction is true).
//   begin     BEGIN IMMEDIATE once the statements already sent by others have finished (the driver hands statements to the thread pool in no fixed order, so one still running could end up inside the transaction)
//   commit    once the handle's statements have finished. On failure the transaction stays held and the facade rolls it back
//   rollback  always opens the gate. A handle that never held a transaction has nothing to do (someone else's is not rolled back)
//   release   releasing a handle that holds a transaction rolls it back and logs it
// A queued statement that waits longer than the lock wait limit (sqliteBusyTimeoutMs) ends with SQLITE_BUSY (LOCK_CONFLICT), the counterpart of innodb_lock_wait_timeout on MySQL. Statements sent without a handle (null) count as one handle.
//
// Cost: while a transaction is open, the other requests of that worker wait, reads included. A transaction is the few statements of one create, so it is short.
// A second connection per transaction is not used: node-sqlite3 hands statements to the libuv thread pool (4 threads by default) and those threads wait on the connection mutex, so four connections waiting on a lock would stall the worker's other asynchronous work.
// Other processes (workers, the periodic jobs) are separated by SQLite's file lock: BEGIN IMMEDIATE waits for the write lock up to busyTimeout.
//
// capabilities.rowLock is false:
//   SQLite is a single-writer file database without row locks.
//   knex omits forUpdate() on its own but noWait() throws,
//   so callers must check db.can('rowLock').

var fs = require('fs');
var path = require('path');

// The driver is loaded at connect time, not at require time, so deployments on another backend do not load the native addon and a machine without a built sqlite3 can still run MySQL.
//
// verbose() stays on: without it error stacks shrink to one line without JS frames. For performance measurements it can be turned off with MOBIUS_SQLITE_VERBOSE=0 (the tracer adds work per query).
var sqlite3 = null;

function load_driver() {
    if (sqlite3) { return sqlite3; }
    var mod = require('sqlite3');
    // On by default; only an explicit '0' turns it off.
    sqlite3 = (process.env.MOBIUS_SQLITE_VERBOSE === '0') ? mod : mod.verbose();
    return sqlite3;
}

var db = null;

// The path is overridable so tests do not touch the development database.
var DB_PATH = process.env.MOBIUS_SQLITE_PATH || './mobius.db';

exports.name = 'sqlite';
exports.knexClient = 'sqlite3';

// Schema file of this backend, as an absolute path. Consumers read this value; the directory is known here only.
exports.schemaPath = path.join(__dirname, 'mobiusdb_sqlite.sql');

exports.capabilities = {
    transaction: true,
    rowLock: false,

    // SQLite has no hint to cut a single statement by time (sqlite3_progress_handler is not exposed by node-sqlite3, and the embedded scale does not need it).
    statementTimeout: false,

    // Resource type restriction is expressed by supportedResourceTypes below, not by a capability flag.
};

// Resource types this backend handles: unrestricted (null), as on MySQL. mgmtObj (13) is rejected with 400 by type_resolver on both backends.
//
// Polarity: leaving this undeclared or null means unrestricted; a list makes every other type 501-2. The gate must be fail-open.
exports.supportedResourceTypes = null;

exports.statementTimeoutHint = function () { return null; };

// SQLite has no optimizer hint syntax; every hint function returns null and the block is always empty. The functions must still exist so the core does not need to know.
exports.optimizerHintBlock = function () { return ''; };

// mobiusdb_sqlite.sql creates pi and ri with the same (BINARY) collation; nothing to add.
exports.pathCollate = function () { return ''; };

// Same collation for pi and ri, so nothing to add; same reason as pathCollate.
exports.riCollate = function () { return ''; };

// SQLite has INDEXED BY, but the index names differ from MySQL and the embedded scale gives no reason to force the optimizer.
exports.indexHint = function () { return ''; };

// SQLite has no join algorithm hints (nested loops only).
exports.noHashJoinHint = function () { return null; };

// SQLite uses the plain condition. The MySQL side needs a virtual generated column (not_cin) because range access is unavailable inside a recursive CTE; SQLite has no INVISIBLE columns, so a generated column would leak into `select *`. Only the predicate differs; the query shape is the same on both backends.
exports.notCinPredicate = function (alias) {
    return alias + '.ty <> 4';
};

exports.notCinIndexName = function () { return null; };

// Wraps an expression that must compare numerically. mobiusdb_sqlite.sql declares cin.cs as TEXT (MySQL: int); comparing a TEXT column with an integer literal applies no numeric affinity, so `10 <= cs` would be true for every row. Existing databases keep TEXT, so the cast is needed.
exports.numericExpr = function (expr) {
    return 'CAST(' + expr + ' AS INTEGER)';
};

// One statement that deletes the k oldest cin of a container at or below the boundary (ct, ri); deleteCinUpTo of the facade, bindings [pi, ct, ct, ri, k]. Used to purge hidden cin (mobius/cin_window.js). SQLite is built without ORDER BY ... LIMIT on DELETE, so a subquery selects the rows. A write statement takes the write lock when it starts, so nothing comes between selecting and deleting.
exports.deleteCinUpToSql = function () {
    return 'delete from lookup where ri in (select ri from lookup where pi = ? and ty = 4' +
           ' and (ct < ? or (ct = ? and ri <= ?)) order by ct asc, ri asc limit ?)';
};

// SQLite has no concurrent-connection ceiling: there is no server. The function exists so both adapters have the same export surface (test/db-adapter-contract.test.js). Lock waiting is handled by busy_timeout in connect (sqliteBusyTimeoutMs).
exports.ensureConnectionCeiling = function (floor, handle, callback) {
    callback(null, { applied: false, reason: 'SQLite 에는 동시 접속 상한이 없다' });
};

// Restores session settings changed by a migration; the counterpart of the mysql adapter function. SQLite migrations change no session settings (PRAGMA), so it does nothing; it keeps the adapter surface the same.
exports.resetSession = function (handle, callback) {
    callback(null, { reset: [] });
};

// Whether a table column has a unique index on that column alone (not a partial index; the PK included).
// PRAGMA takes no bindings, so the names go into the statement as is: only identifier-shaped names are accepted (the facade checks too).
// callback(null, true|false) / callback(true, err)
var IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
exports.uniqueColumn = function (handle, table, column, callback) {
    if (!IDENT.test(String(table)) || !IDENT.test(String(column))) {
        return callback(true, { code: 'UNKNOWN', message: '식별자 모양이 아니다: ' + table + '.' + column });
    }
    exports.execute(handle, 'PRAGMA index_list("' + table + '")', [], function (err, list) {
        if (err) { return callback(true, exports.normalizeError(err)); }
        var cands = (list || []).filter(function (r) { return Number(r.unique) === 1 && Number(r.partial) !== 1; });
        (function next(i) {
            if (i >= cands.length) { return callback(null, false); }
            var name = String(cands[i].name).replace(/"/g, '""');
            exports.execute(handle, 'PRAGMA index_info("' + name + '")', [], function (err2, cols) {
                if (err2) { return callback(true, exports.normalizeError(err2)); }
                if (cols && cols.length === 1 && cols[0].name === column) { return callback(null, true); }
                next(i + 1);
            });
        })(0);
    });
};

// Reads configuration values; defaults apply when the global is absent (tests). The values go into PRAGMA statements verbatim (PRAGMA takes no bindings), so they are filtered through allow lists.
var JOURNAL_MODES = ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY', 'OFF'];
var SYNC_MODES = ['FULL', 'NORMAL', 'OFF', 'EXTRA'];

function pick_mode(value, allowed, fallback) {
    var v = String(value == null ? '' : value).toUpperCase();
    return allowed.indexOf(v) >= 0 ? v : fallback;
}

// Configuration this adapter reads from conf.json. The adapter puts these keys into the configuration table itself; the facade merges only the selected backend's keys.
var conf = {};

exports.confSchema = {
    sqliteJournalMode: {
        group: '저장소',
        type: 'enum', dflt: 'WAL', valid: ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY', 'OFF'],
        apply: 'restart',
        label: 'SQLite 저널 모드',
        help: '기본값인 rollback journal(DELETE)은 쓰는 동안 읽는 쪽을 전부 막는다. ' +
              '워커를 코어 수만큼 포크하므로 한 파일을 여러 프로세스가 연다. ' +
              'WAL 이면 읽기와 쓰기가 서로를 막지 않는다. ' +
              '**DB 파일에 영속되므로 이미 만든 파일도 매 기동 다시 건다.**'
    },
    sqliteSynchronous: {
        group: '저장소',
        type: 'enum', dflt: 'FULL', valid: ['FULL', 'NORMAL', 'OFF', 'EXTRA'],
        apply: 'restart',
        label: 'SQLite 디스크 동기화',
        help: 'MySQL 의 innodb_flush_log_at_trx_commit 에 해당한다. FULL 은 그것을 ' +
              '1 로 둔 것과 같은 판단이다 — 이 코드에는 커밋 유실을 흡수할 장치가 없다. ' +
              'WAL + NORMAL 은 응용 프로그램 충돌에는 안전하지만 전원 장애에서 꼬리를 잃는다.'
    },
    sqliteBusyTimeoutMs: {
        group: '저장소',
        type: 'number', integer: true, dflt: 50000,
        valid: function (v) { return v >= 0 && v <= 600000; },
        validHint: '0 ~ 600000 (ms)',
        apply: 'restart',
        label: 'SQLite 잠금 대기 한도(ms)',
        help: '다른 프로세스가 쓰는 중이거나 같은 워커의 다른 요청이 트랜잭션을 연 동안 얼마나 기다릴 것인가. ' +
              '넘으면 그 문장은 잠금 충돌로 실패한다. MySQL 의 잠금 대기(innodb_lock_wait_timeout)에 해당한다.'
    }
};

// Receives the conf handed over by the core. Which keys are read is decided here.
exports.applyConf = function (c) {
    conf = c || {};
};

// Default WAL. Several processes open one file in this deployment.
function journal_mode() {
    return pick_mode(conf.sqliteJournalMode, JOURNAL_MODES, 'WAL');
}

// Default FULL, the same judgement as innodb_flush_log_at_trx_commit = 1 on the MySQL side: nothing here absorbs a lost commit. WAL + NORMAL survives an application crash but loses the tail on power failure.
function synchronous() {
    return pick_mode(conf.sqliteSynchronous, SYNC_MODES, 'FULL');
}

// How long to wait while locked, both for another process's write lock (the driver's busyTimeout) and for a transaction of the same worker (the gate's queue). With 0 the gate's queue waits without limit.
function busy_timeout_ms() {
    var v = conf.sqliteBusyTimeoutMs;
    return (typeof v === 'number' && v >= 0) ? v : 50000;
}

// Takes no coordinates; the module-level conf filled by applyConf is the only configuration source.
exports.connect = function (callback) {
    // The driver is loaded here, so a load failure occurs only when this backend is selected. The original message is logged so the cause (a native addon not built for this machine) is visible.
    try {
        load_driver();
    } catch (e) {
        console.error('[db/sqlite] sqlite3 를 못 불러왔다: ' + ((e && e.message) || e));
        console.error('    네이티브 애드온이 이 장비에 빌드돼 있는지 확인할 것' +
                      ' (npm rebuild sqlite3)');
        callback('0');
        return;
    }

    gate = new_gate();
    db = new sqlite3.Database(DB_PATH, function (err) {
        if (err) {
            console.error('[db/sqlite] ' + err.message);
            callback('0');
            return;
        }
        console.log('[db/sqlite] connected');

        // SQLite settings corresponding to the MySQL tuning values:
        //
        //   MySQL                             SQLite
        //   innodb_flush_log_at_trx_commit    PRAGMA synchronous
        //   sync_binlog                       (none: no binlog)
        //   transaction_isolation             (none: always serialised)
        //   max_connections / pool size       busyTimeout (one handle)
        //
        // journal_mode has no MySQL counterpart but matters most here: the default rollback journal blocks every reader while a writer runs, and app.js forks one worker per core, all opening the same file. WAL lets readers and writers proceed. journal_mode is persisted in the file, so it is set at every boot. Every statement gets a callback: a failed db.run or db.exec without one emits 'error' on the Database, which is an uncaught exception without a listener. A failed journal_mode switch (another connection holds a transaction) is logged and retried at the next boot.
        //
        // The PRAGMAs run one at a time with db.exec, each after the previous one has finished; the schema and the connect callback come after them. case_sensitive_like is ignored without an error while another statement on the connection is still running (journal_mode returns a row), and the connection then stays case-insensitive until it closes. db.exec finalizes a statement before calling back; db.run finalizes after its callback, and a single exec of all four would stop at the first failure.
        var pragmas = [
            'PRAGMA foreign_keys = ON',
            'PRAGMA journal_mode = ' + journal_mode(),
            'PRAGMA synchronous = ' + synchronous(),
            // LIKE is case-sensitive, as on MySQL where the identifier and lbl columns are utf8_bin; otherwise ?lbl= would match differently per backend. It is a connection setting, so it is set at every boot.
            'PRAGMA case_sensitive_like = ON'
        ];

        function next_pragma(i) {
            if (i >= pragmas.length) { return init_schema(); }
            db.exec(pragmas[i], function (e) {
                if (e) {
                    console.error('[db/sqlite] ' + pragmas[i] + ' 실패: ' + e.message);
                }
                next_pragma(i + 1);
            });
        }

        function init_schema() {
            try {
                var schema = fs.readFileSync(exports.schemaPath, 'utf8');
                db.exec(schema, function (e) {
                    if (e) {
                        console.error('[db/sqlite] schema init error: ' + e.message);
                        // Only the uniqueness section at the end of the schema fails this way: an old DB has duplicate rows. The tables exist and start-up continues; the log says what to do.
                        if (/UNIQUE constraint failed/i.test(e.message)) {
                            console.error('[db/sqlite] 중복 행이 있어 UNIQUE 인덱스를 못 만들었다 — ' +
                                'lookup.sri 면 node tools/migrate.js --apply sqlite --only 017-dedupe-lookup-sri, ' +
                                'ae.aei 면 같은 aei 의 AE 를 하나만 남기고 재기동');
                        }
                    }
                    else { console.log('[db/sqlite] schema initialized'); }
                    check_like();
                });
            } catch (e) {
                console.error('[db/sqlite] cannot read schema: ' + e.message);
                check_like();
            }
        }

        // Checks once that case_sensitive_like took effect; SQLite reports success even when it is ignored, so this is the only signal. Start-up continues either way (?lbl= is then case-insensitive). db.all runs to completion before calling back, so no statement is left running.
        function check_like() {
            db.all("select 'a' like 'A' as ci", function (e, rows) {
                if (e || !rows || !rows[0] || rows[0].ci !== 0) {
                    console.error('[db/sqlite] LIKE 가 대소문자를 구분하지 않는다 — PRAGMA case_sensitive_like 가 ' +
                        '안 걸렸다. ?lbl= 이 MySQL 과 다른 결과를 낸다' + (e ? ': ' + e.message : ''));
                }
                callback('1');
            });
        }

        db.configure('busyTimeout', busy_timeout_ms());
        next_pragma(0);
    });
};

// ── Gate ───
// owner     the handle that opened the transaction (null if none). Set when BEGIN is sent: a statement of another handle arriving before BEGIN finishes would not be ordered
// inflight  statements sent to the driver whose callback has not come yet. While a transaction is open they are the owner's only
// queue     waiting statements and begins, released in arrival order
// idle      what to call when inflight reaches 0 (the handle's commit or rollback)
// Reopening the connection uses a new gate. Callbacks of the old connection touch only their own gate (dispatch captures it).
var ANON = { anon: true };
var gate = new_gate();

function new_gate() { return { owner: null, inflight: 0, queue: [], idle: [] }; }

function key_of(handle) { return handle == null ? ANON : handle; }

// A borrowed connection. It holds nothing; it tells who sent a statement. lease.track wraps release (as with mysql).
function Handle() { }
Handle.prototype.release = function () { release_handle(this); };

exports.getConnection = function (callback) {
    if (db) { callback('200', new Handle()); }
    else { callback('500-5'); }
};

exports.release = function (handle) {
    if (handle && typeof handle.release === 'function') { handle.release(); }
};

// Released while holding a transaction: the body never called finish. Left alone, every request of that worker would wait up to the limit.
function release_handle(h) {
    if (gate.owner !== h) { return; }
    console.error('[db/sqlite] 트랜잭션을 연 채 커넥션을 반납했다 — 되돌린다 (본문이 끝을 알리지 않았다)');
    exports.rollback(h, function (err) {
        if (err) { console.error('[db/sqlite] 반납 때의 되돌리기 실패: ' + ((err && err.message) || err)); }
    });
}

function when_idle(g, fn) {
    if (g.inflight === 0) { return fn(); }
    g.idle.push(fn);
}

function drain(g) {
    while (g.owner === null && g.queue.length) {
        var it = g.queue[0];
        if (it.kind === 'begin' && g.inflight > 0) { return; }   // settle calls this again when the earlier statements finish
        g.queue.shift();
        if (it.timer) { clearTimeout(it.timer); }
        if (it.kind === 'begin') { start_begin(g, it.key, it.callback); }
        else { dispatch(g, it.sql, it.bindings, it.callback); }
    }
}

function settle(g) {
    if (g.inflight !== 0) { return; }
    var waiters = g.idle;
    g.idle = [];
    waiters.forEach(function (fn) { fn(); });
    drain(g);
}

function enqueue(g, it) {
    var ms = busy_timeout_ms();
    if (ms > 0) {
        it.timer = setTimeout(function () {
            var i = g.queue.indexOf(it);
            if (i < 0) { return; }
            g.queue.splice(i, 1);
            drain(g);   // if the begin at the head was taken out, the rest can go
            var e = new Error('[db/sqlite] 같은 워커의 트랜잭션이 끝나기를 ' + ms + 'ms 기다렸다 — 포기한다');
            e.code = 'SQLITE_BUSY';
            it.callback(e, null);
        }, ms);
    }
    g.queue.push(it);
}

function start_begin(g, key, callback) {
    g.owner = key;
    db.exec('BEGIN IMMEDIATE', function (err) {
        if (err) {
            if (g.owner === key) { g.owner = null; }
            drain(g);
            return callback(err);
        }
        callback(null);
    });
}

// Whether the statement returns rows. sqlite3 needs the caller to choose db.all (rows) or db.run (change counts); the wrong choice returns the wrong shape without an error.
function isRowReturning(sql) {
    var s = String(sql);

    // strip leading whitespace and comments
    var prev;
    do {
        prev = s;
        s = s.replace(/^\s+/, '')
             .replace(/^--[^\n]*\n?/, '')
             .replace(/^\/\*[\s\S]*?\*\//, '');
    } while (s !== prev);

    if (/^(select|with|pragma|explain|values)\b/i.test(s)) { return true; }

    // String literals are removed before the RETURNING check so data such as values ('returning home') is not misclassified as a read.
    var withoutLiterals = s.replace(/'(?:[^'\\]|\\.)*'/g, "''");
    if (/\breturning\b/i.test(withoutLiterals)) { return true; }
    return false;
}

exports.execute = function (handle, sql, bindings, callback) {
    // Statements always go to the connection the module opened (db). The handle only says who sent them, which the gate uses (see the header). A statement of the transaction's owner goes at once, as does one when nobody holds a transaction and nothing is waiting; anything else waits in the queue.

    // A null db (connection failed) must be caught here; otherwise the TypeError would escape the try in index.js and kill the worker.
    if (db == null) {
        return callback(new Error('[db/sqlite] not connected'), null);
    }
    var g = gate;
    var key = key_of(handle);
    if (g.owner === key || (g.owner === null && g.queue.length === 0)) {
        return dispatch(g, sql, bindings, callback);
    }
    enqueue(g, { kind: 'stmt', key: key, sql: sql, bindings: bindings, callback: callback });
};

function dispatch(g, sql, bindings, callback) {
    var h = db;
    g.inflight++;
    function done(err, result) {
        g.inflight--;
        settle(g);
        callback(err || null, err ? null : result);
    }
    if (isRowReturning(sql)) {
        h.all(sql, bindings, function (err, rows) { done(err, rows); });
    } else {
        h.run(sql, bindings, function (err) {
            done(err, err ? null : { affectedRows: this.changes, insertId: this.lastID });
        });
    }
}

exports.normalizeResult = function (raw) {
    if (Array.isArray(raw)) { return raw; }
    return {
        affectedRows: raw && raw.affectedRows !== undefined ? raw.affectedRows : 0,
        insertId: raw ? raw.insertId : undefined
    };
};

exports.normalizeError = function (err) {
    if (!err) { return { code: 'UNKNOWN' }; }

    var driverCode = err.code;
    var raw = err.code || '';
    var msg = err.message || '';
    var code = 'UNKNOWN';

    // node-sqlite3 5.1.7 does not expose extended codes (SQLITE_CONSTRAINT_*); err.code stops at 'SQLITE_CONSTRAINT'. The message regexes do the actual classification; the extended-code branches are kept for newer drivers.
    if (raw === 'SQLITE_BUSY' || raw === 'SQLITE_LOCKED') {
        code = 'LOCK_CONFLICT';
    } else if (raw === 'SQLITE_CONSTRAINT_FOREIGNKEY' || /FOREIGN KEY constraint/i.test(msg)) {
        code = 'FK_VIOLATION';
    } else if (raw === 'SQLITE_CONSTRAINT_NOTNULL' || /NOT NULL constraint/i.test(msg)) {
        code = 'NOT_NULL';
    } else if (raw === 'SQLITE_CONSTRAINT' || raw === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
               raw === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint/i.test(msg)) {
        code = 'DUPLICATE_KEY';
    }

    // Hint for substring comparison: "UNIQUE constraint failed: ae.aei" -> "aei"
    var constraint = null;
    var m = /constraint failed:\s*([^\s,]+)/i.exec(msg);
    if (m) { constraint = m[1].replace(/^.*\./, ''); }

    err.driverCode = driverCode;
    err.code = code;
    err.constraint = constraint;
    return err;
};

// Transactions: the gate described in the header. The facade (transaction in index.js) calls begin, then the body, then commit (rollback on failure).
exports.begin = function (handle, callback) {
    if (db == null) { return callback(new Error('[db/sqlite] not connected')); }
    var g = gate;
    var key = key_of(handle);
    if (g.owner === key) {
        // The facade runs an inner transaction of the same handle as body only. Reaching this point means a call that bypassed that ledger; the gate is left untouched.
        return callback(new Error('[db/sqlite] 이 핸들은 이미 트랜잭션을 열었다'));
    }
    if (g.owner === null && g.queue.length === 0 && g.inflight === 0) { return start_begin(g, key, callback); }
    enqueue(g, { kind: 'begin', key: key, callback: callback });
};

exports.commit = function (handle, callback) {
    var g = gate;
    var key = key_of(handle);
    if (db == null || g.owner !== key) {
        return callback(new Error('[db/sqlite] 이 핸들에 열린 트랜잭션이 없다'));
    }
    when_idle(g, function () {
        db.exec('COMMIT', function (err) {
            if (err) { return callback(err); }   // the transaction is still held; the facade rolls it back
            if (g.owner === key) { g.owner = null; }
            drain(g);
            callback(null);
        });
    });
};

exports.rollback = function (handle, callback) {
    var g = gate;
    var key = key_of(handle);
    if (db == null || g.owner !== key) { return callback(null); }   // this handle holds no transaction; someone else's is not rolled back
    when_idle(g, function () {
        db.exec('ROLLBACK', function (err) {
            if (g.owner === key) { g.owner = null; }
            drain(g);
            // When SQLite has already rolled back on an error (SQLITE_FULL etc.) the message is "no transaction is active"; the work is done.
            if (err && !/no transaction is active/i.test(err.message || '')) { return callback(err); }
            callback(null);
        });
    });
};

// Closes the connection. Production code never calls it; it keeps the adapter surface the same as mysql (test/db-adapter-contract), and tests use it to end the process. A connect() after end() reopens. Queued statements end with an error.
exports.end = function (callback) {
    var h = db; db = null;
    var g = gate; gate = new_gate();
    g.queue.forEach(function (it) {
        if (it.timer) { clearTimeout(it.timer); }
        it.callback(new Error('[db/sqlite] 연결을 닫았다'), null);
    });
    g.queue = [];
    if (!h || typeof h.close !== 'function') { return callback && callback(null); }
    h.close(function (err) { if (callback) { callback(err || null); } });
};
