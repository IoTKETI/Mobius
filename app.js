/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * @file Main code of Mobius. Role of flow router
 * @copyright KETI Korea 2018, KETI
 * @author Il Yeup Ahn [iyahn@keti.re.kr]
 */

process.env.NODE_ENV = 'production';

var fs = require('fs');
var http = require('http');
var express = require('express');
var morgan = require('morgan');
var local_ip = require('./mobius/local_ip');
var crypto = require('crypto');
var fileStreamRotator = require('file-stream-rotator');
var https = require('https');

const cors = require('cors');

global.NOPRINT = 'true';
global.ONCE = 'true';

var cb = require('./mobius/cb');
var sgn = require('./mobius/sgn');

// Result codes and reasons live in the catalogues (mobius/rsc.js: codes and http/coap mapping; mobius/reason.js: messages). Every error response goes through response_error_result(request, response, code, cb). Required early because the primary's self-check uses them.
var reason = require('./mobius/reason');

// Last line of defence for uncaught exceptions: the primary survives, a worker exits.
var backstop = require('./mobius/backstop');
var EXIT = require('./mobius/exit_codes');
var manage_child = require('./mobius/manage_child');
var jobs_child = require('./mobius/jobs_child');
var console_notice = require('./mobius/console_notice');
var manage = null;   // admin process handle (set only in the primary): manage.send(msg, cb)
var port_guard = require('./mobius/port_guard');
var sgn_man = require('./mobius/sgn_man');
// Hit statistics: counted in worker memory and written periodically
var hit_counter = require('./mobius/hit_counter');

// DB facade.
var db = require('./mobius/db');
var db_sql = require('./mobius/sql_action');

// Applies at boot the migrations that finish immediately (primary only), so a fresh database starts in the deployed state.
var db_bootstrap = require('./mobius/db_bootstrap');


var app = express();

// There is no per-worker resource cache. A cache keyed by request URL cannot be invalidated across workers or across the aliases (ri, sri) a resource is reachable by, so deleted resources and revoked acpi would keep being served. If a cache is ever reintroduced it must hand out a copy per request, carry a TTL, and be invalidated by the same key it is filled with; test/no-resource-cache.test.js guards this.

// CORS in one place. Only Expose-Headers matters to browsers outside preflight; preflight echoes the request headers. The value is a plain string: an array would be joined differently and change the bytes on the wire.
app.use(cors({
    exposedHeaders: 'Origin, X-Requested-With, Content-Type, X-M2M-RI, X-M2M-RVI, X-M2M-RSC, Accept, X-M2M-Origin, Locale'
}));


var logDirectory = __dirname + '/log';

// ensure log directory exists
fs.existsSync(logDirectory) || fs.mkdirSync(logDirectory);

// create a rotating write stream
var accessLogStream = fileStreamRotator.getStream({
    date_format: 'YYYYMMDD',
    filename: logDirectory + '/access-%DATE%.log',
    frequency: 'daily',
    verbose: false,

    // Flush and close the stream on the daily rotation; without end_stream the library destroys the stream and pending lines are lost.
    end_stream: true
});

// An 'error' event without a listener would throw and kill the worker (ENOSPC, lost permissions). Access-log failures are logged, rate-limited to one line per minute with the number of suppressed errors, and the server keeps serving.
//
// The stream is flushed before a worker exits (backstop.flushOnExit), so the last access-log line of a crashing request is not lost. app.js registers it because backstop does not know the stream.
backstop.flushOnExit(function (done) {
    // end() calls back after the buffer is written; backstop's timeout cuts a flush that never completes.
    try { accessLogStream.end(done); }
    catch (e) { done(); }
});

/*
 * A failed start must not be silent.
 *
 * Without a DB connection the primary forks no workers and a worker never listens, while the process stays alive and looks healthy to pm2. The MySQL adapter's connect only creates the pool and always succeeds; the real connection happens at the first getConnection, so a slow or misconfigured MySQL lands exactly here.
 *
 * The exit is delayed: pm2 counts a process that lived longer than min_uptime as a successful start and resets its restart counter, so the delay becomes the retry interval instead of pushing the app into the errored state.
 */
var START_FAIL_EXIT_MS = 3000;

function fail_start(role, why) {
    console.error('[기동 실패] ' + role + ' — ' + why);
    console.error('[기동 실패] 포트를 열지 못했다. ' + START_FAIL_EXIT_MS +
                  'ms 뒤 종료한다 — 감독 프로세스가 다시 띄운다.');
    setTimeout(function () {
        backstop.exitAfterFlush(1);
    }, START_FAIL_EXIT_MS);
}

var access_log_err = { at: 0, skipped: 0 };
accessLogStream.on('error', function (err) {
    var now = Date.now();
    if (access_log_err.at && (now - access_log_err.at) < 60000) {
        access_log_err.skipped++;
        return;
    }
    console.error('[access_log] 못 쓴다: ' + ((err && err.message) || err) +
                  (access_log_err.skipped ? ' (지난 1분간 ' + access_log_err.skipped + '건 더)' : '') +
                  ' — 요청은 계속 받는다. 요청별 소요시간이 그동안 안 남는다.');
    access_log_err.at = now;
    access_log_err.skipped = 0;
});

// Access log format: 'combined' plus the response time as the last field (no unit, so the last field is a plain number).
//
// Aborted requests have '-' in that field: morgan sets res._startAt in onHeaders, which never runs when no response header was written. awk reads '-' as 0, so slow and aborted requests must be counted separately:
//
//   # slow: requests that completed
//   awk '$NF != "-" && $NF+0 > 1000' log/access-*.log
//
//   # aborted: requests without a response time
//   awk '$NF == "-"' log/access-*.log
var ACCESS_FORMAT =
    ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" ' +
    ':status :res[content-length] ":referrer" ":user-agent" :response-time';

app.use(morgan(ACCESS_FORMAT, {stream: accessLogStream}));

// Expired resources are not deleted automatically. Functions for the admin UI:
//   db_sql.select_expired_resources(conn, et, limit, cb)  list (read-only)
//   db_sql.delete_lookup_et(conn, et, limit, cb)          delete after review
// Extending et is an ordinary oneM2M UPDATE.


// Expired resources are not deleted automatically; an operator reviews and deletes them from the admin console (db_sql.select_expired_resources, db_sql.delete_lookup_et). et is extended with an ordinary UPDATE.

/**
 * Boot chain of the primary: migrations (bootstrap), connection, worker forks (fork), CSEBase (create_cb), release.
 *
 * Migrations must not run while this function holds a connection: db_bootstrap.run leases its own, and with a pool of one (dbConnectionLimit 1) the second lease would wait forever and no worker would be forked.
 *
 * cb.create reads the data switches the migrations set, so migrations come first. They are skipped when no connection can be leased; if the primary then cannot lease one either, fail is called.
 *
 * Dependencies are passed in so tests can run the chain with a pool of one.
 *
 * @param d { db, bootstrap(cb), fork(), create_cb(connection, release), fail() }
 */
function boot_master(d) {
    d.bootstrap(function () {
        d.db.getConnection(function (code, connection) {
            if (code !== '200') {
                d.fail();
                return;
            }
            d.fork();
            d.create_cb(connection, function () {
                d.db.release(connection);
            });
        });
    });
}

// Orphan row cleanup is not run automatically. An interrupted background subtree delete (delete_descendants_background) leaves lookup rows without a parent, but delete_orphan_lookup scans the whole lookup table in batches, two queries per batch, over several passes, and holds a pool connection the whole time, so it is not a periodic job.
//
// The admin console reads candidates with db_sql.select_orphan_page and deletes them by sending DELETE requests to the CSE, not by deleting rows. db_sql.count_orphan_lookup and db_sql.delete_orphan_lookup (which deletes lookup rows directly) are not used by the console.

var cluster = require('cluster');
var os = require('os');
var cpuCount = os.cpus().length;

var worker = [];
var use_clustering = 1;
var worker_init_count = 0;
if (use_clustering) {
    if (cluster.isMaster) {
        // Last line of defence for the primary: it keeps running on an uncaught exception, because it holds no request state and the worker respawn logic lives here.
        backstop.install('master');

        // Windows: prevents a console window per worker. The window is created by cluster.fork(), so windowsHide on spawn has no effect. Ignored on Linux.
        cluster.setupPrimary({ windowsHide: true });

        // Self-check of the result code and reason catalogues, once in the primary. Problems are logged and never block the boot.
        reason.reportSelfCheck();

        // Respawn a worker that died. The event is 'exit'; the old 'death' event never fires on current Node.
        var RESPAWN_DELAY_MS = 1000;
        cluster.on('exit', (dead, code, signal) => {
            // An intended exit (kill/disconnect by the parent) is not respawned.
            if (dead.exitedAfterDisconnect) {
                console.log('worker ' + dead.process.pid + ' 정상 종료');
                return;
            }
            // Port conflict, missing conf.json and seal mismatch would die again for the same reason; a re-fork loop is a zombie. The primary exits with the same code so the supervisor sees the failure.
            if (code === EXIT.PORT_TAKEN || code === EXIT.NO_CONF || code === EXIT.BAD_SEAL) {
                console.error('worker ' + dead.process.pid + ' 가 code=' + code + ' 로 죽었다 — ' +
                    (code === EXIT.PORT_TAKEN ? '포트를 남이 쥐고 있다' : code === EXIT.NO_CONF ? 'conf.json 이 없다' : '비밀 봉인이 어긋났다(손편집)') +
                    '. 다시 띄우지 않고 마스터도 종료한다.');
                process.exit(code);
                return;
            }
            console.error('worker ' + dead.process.pid + ' 죽음 (code=' + code +
                          ', signal=' + signal + ') --> 다시 띄운다');
            // A short pause prevents a fork storm when workers die in quick succession right after boot.
            setTimeout(() => { cluster.fork(); }, RESPAWN_DELAY_MS);
        });

        // Prints the console address once more at the end of the start-up log: the line printed by the admin process scrolls away under the worker logs.
        var notice = console_notice.create({ workers: cpuCount });
        cluster.on('listening', function () { notice.worker_up(); });

        // Collects the hit counts sent by workers and passes them to the admin process every period. While the admin process is not up yet or is restarting, sending fails, the counts stay in primary memory and go again in the next period.
        // Registered before forking so the first worker message is not missed.
        cluster.on('message', function (w, msg) {
            if (msg && msg.type === hit_counter.HIT_MSG) {
                hit_counter.add_rows(msg.rows);
            }
        });
        hit_counter.start_relay(function (rows, cb) {
            if (!manage) { return cb(new Error('관리 프로세스 없음')); }
            manage.send({ type: hit_counter.HIT_MSG, rows: rows }, cb);
        });

        db.connect((rsc) => {
            if (rsc == '1') {
                // Server tuning is not done here at every boot. innodb_flush_log_at_trx_commit and transaction_isolation are set once by migrations/010 (SET PERSIST, recorded in schema_migrations); max_connections is checked at every boot by db_bootstrap and only raised, to the floor computed in mobius/pool_sizing.js. Only migrations that finish immediately run automatically (autoApply).
                //
                // Order: migrations, connection, fork, cb.create (see boot_master).
                boot_master({
                    db: db,
                    bootstrap: db_bootstrap.run,
                    fork: function () {
                        console.log('CPU Count:', cpuCount);
                        for (var i = 0; i < cpuCount; i++) {
                            worker[i] = cluster.fork();
                        }

                        // The admin process always runs: the primary starts mobius/manage/server.js as a child process, not in its own process (the primary is the accept loop, and a slow request would block accepting new connections).
                        // Same policy as the periodic jobs process: when it dies it is always started again, even right after boot (with a growing interval), and Mobius keeps running if it cannot start. When the primary goes away the IPC channel closes and the child exits too (disconnect in mobius/manage/server.js). No backend is passed: it picks the db from the same conf.json.
                        // Policy and reasons are in mobius/keep_child.js. IPC is sent with `manage.send(msg, cb)`.
                        manage = manage_child.start({
                            script: require('path').join(__dirname, 'mobius', 'manage', 'server.js'),
                            on_message: notice.on_message
                        });

                        // The two periodic jobs (retention sweep, counter reconcile) run in one child process, not in the primary and not in a worker. When a job stalls that process ends itself and a new one is started here. It does not wait for the CSEBase (create_cb): the jobs do not use it, and they would never start if that callback did not come. See mobius/jobs_child.js.
                        jobs_child.start({
                            script: require('path').join(__dirname, 'mobius', 'jobs_process.js')
                        });
                    },
                    create_cb: function (connection, release) {
                        cb.create(connection, (rsp) => {
                            console.log(JSON.stringify(rsp));

                            // There are no protocol proxies (MQTT/CoAP/WS bindings); HTTP is the only binding. Notifications are separate: mobius/sgn_man.js opens its own mqtt/coap clients.


                            release();
                        });
                    },
                    fail: function () {
                        console.log('[db.connect] No Connection');
                        fail_start('마스터', '커넥션을 못 얻어 워커를 하나도 못 띄운다');
                    }
                });
            }
            else {
                // A failed connection is not silent: the failure is logged next to the adapter's [db/mysql] pool line and the process exits after a delay (fail_start).
                console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
                fail_start('마스터', 'DB 연결 자체가 실패했다');
            }
        });
    }
    else {
        // A worker exits on an uncaught exception, unlike the primary: keeping it alive would leave the throwing request hanging with its connection lost from the pool. cluster.on('exit') above respawns it.
        backstop.install('worker');

        // Only workers open the notification MQTT connection. The master handles no requests and sends no notifications (see start_mqtt in sgn_man.js).
        sgn_man.start_mqtt();

        // Workers count hits and only send them to the primary every period; the admin process writes them (see the header of mobius/hit_counter.js). When sending fails the counts are put back and sent again in the next period.
        hit_counter.start_relay(function (rows, cb) {
            try {
                process.send({ type: hit_counter.HIT_MSG, rows: rows }, cb);
            } catch (e) {
                cb(e);
            }
        });

        db.connect((rsc) => {
            if (rsc === '1') {
                // Read the data-state switches. Workers need them too: db_bootstrap.run is primary-only, but discovery runs in workers. A single select; a failure leaves the switches false and never blocks the boot.
                db_bootstrap.readDataSwitches(() => {
                db.getConnection((code, connection) => {
                    if (code === '200') {
                        if (use_secure === 'disable') {
                            http.createServer(app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                cb.create(connection, (rsp) => {
                                    console.log(JSON.stringify(rsp));

                                    db.release(connection);
                                });
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                        else {
                            var options = {
                                key: fs.readFileSync('server-key.pem'),
                                cert: fs.readFileSync('server-crt.pem'),
                                ca: fs.readFileSync('ca-crt.pem')
                            };
                            https.createServer(options, app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                                cb.create(connection, (rsp) => {
                                    console.log(JSON.stringify(rsp));

                                    db.release(connection);
                                });
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                    }
                    else {
                        console.log('[db.connect] No Connection');
                        fail_start('워커', '커넥션을 못 얻어 listen 을 못 한다');
                    }
                });
                });   // db_bootstrap.readDataSwitches
            }
            else {
                // A failed connection is not silent: the failure is logged next to the adapter's [db/mysql] pool line and the process exits after a delay (fail_start).
                console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
                fail_start('워커', 'DB 연결 자체가 실패했다');
            }
        });
    }
}
else {
    // Without the cluster this process handles the requests, so the notification connection and the hit writes are here too.
    sgn_man.start_mqtt();
    hit_counter.start(hit_deps());

    db.connect((rsc) => {
        if (rsc == '1') {
            db.getConnection((code, connection) => {
                if (code === '200') {
                    cb.create(connection, (rsp) => {
                        console.log(JSON.stringify(rsp));

                        if (use_secure === 'disable') {
                            http.createServer(app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }
                        else {
                            var options = {
                                key: fs.readFileSync('server-key.pem'),
                                cert: fs.readFileSync('server-crt.pem'),
                                ca: fs.readFileSync('ca-crt.pem')
                            };
                            https.createServer(options, app).listen({port: usecsebaseport, agent: false}, () => {
                                console.log('mobius server (' + local_ip.address() + ') running at ' + usecsebaseport + ' port');
                            }).on('error', port_guard.onListenError(usecsebaseport));
                        }

                        db.release(connection);
                    });
                }
                else {
                    console.log('[db.connect] No Connection');
                    fail_start('단일 프로세스', '커넥션을 못 얻어 listen 을 못 한다');
                }
            });
        }
        else {
            // A failed connection is not silent: the failure is logged next to the adapter's [db/mysql] pool line and the process exits after a delay (fail_start).
            console.error('[db] connect 실패 (' + rsc + ') — DB 를 쓰는 요청은 전부 실패한다');
            fail_start('단일 프로세스', 'DB 연결 자체가 실패했다');
        }
    });
}

// Request handling (json gate, the four routes, header checks, body format, target address, forwarding to a remote CSE) is in mobius/http/. It is installed here, after cors and morgan above. When it is required, target_url.js sets global.get_ri_list_sri and update_route.
require('./mobius/http/routes').install(app);

// DB access of hit_counter.flush. It must be a function declaration: the cluster branch calls it while this module is still being evaluated, when a var would be undefined.
function hit_deps() {
    return {
        getConnection: function (cb) { db.getConnection(cb); },
        release: function (connection) { db.release(connection); },
        write: db_sql.set_hit_n
    };
}

if (process.env.NODE_ENV == 'production') {
    console.log("Production Mode");
}
else if (process.env.NODE_ENV == 'development') {
    console.log("Development Mode");
}

function scheduleGc() {
    if (!global.gc) {
        console.log('Garbage collection is not exposed');
        return;
    }

    // schedule next gc within a random interval (e.g. 15-45 minutes)
    // tweak this based on your app's memory usage
    var nextMinutes = Math.random() * 30 + 15;

    setTimeout(() => {
        global.gc();
        console.log('Manual gc', process.memoryUsage());
        scheduleGc();
    }, nextMinutes * 60 * 1000);
}

// call this in the startup script of your app (once per process)
scheduleGc();
