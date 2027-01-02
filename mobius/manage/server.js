'use strict';
/**
 * Mobius admin console: a query server running as a separate process.
 *
 * It lives in the same repository as Mobius (app.js) but is not the same process, and it does not use the cluster:
 * there is one administrator, and several workers could not share the state of the batch job queue.
 *
 * Reads go to the DB directly through the mobius/db facade; oneM2M discovery cannot express queries such as
 * 'expired resources in et order'.
 *
 * **Writes never touch the DB; they go through Mobius's oneM2M HTTP API (mobius/manage/cse.js).**
 * Subscription notifications, descendant deletion, parent counters, input checks and acp_audit records all live in the worker's
 * request path, so editing the DB directly would skip them. See the header of cse.js.
 *
 * Run:  node mobius/manage/server.js   (the backend follows db in conf.json)
 */

var fs = require('fs');
var os = require('os');
var path = require('path');
var express = require('express');
var net_addr = require('./net_addr');

var ROOT = path.join(__dirname, '..', '..');

/** @param opts { file }: conf path for tests. The entry point calls it with an empty object. */
exports.run = function (opts) {
    opts = opts || {};

    // ── Configuration ──
    // Read with the same conf_load as Mobius itself: it sets the CSE identity, superuser and default policy globals, the db backend
    // and db.applyConf (the console does not load app.js; without them fold_acpi_entry in sql_action
    // reads an undeclared global and dies with ReferenceError).
    var conf_opts = { wizard: false, strict: true };
    if (opts.file) { conf_opts.file = opts.file; }

    require('../conf_load')(conf_opts, function (err) {
        if (err) {
            console.error('[admin] 설정을 읽을 수 없다: ' + (err.message || err));
            process.exit(1);
        }
        start(opts.file || require('../conf_load').DEFAULT_FILE);
    });
};

function start(conf_file) {
    // Console keys (adminPort etc.) are not set as globals by the core, so the same file is read once more.
    var conf = {};
    try {
        conf = JSON.parse(fs.readFileSync(conf_file, 'utf8'));
    } catch (e) {
        console.error('[admin] conf.json 을 읽을 수 없다: ' + (e.message || e));
        process.exit(1);
    }

    // The default is loopback. Even read-only, the console shows the production resource tree, so 0.0.0.0 must not be the default.
    // adminLan is what opens it to the same network.
    var LAN = exports.lan_of(conf);
    var HOST = net_addr.listen_host(conf.adminHost, LAN);
    var PORT = (typeof conf.adminPort === 'number' && conf.adminPort > 0)
        ? conf.adminPort : 7580;

    // When the Mobius master started this process as its child (manage_child in app.js), exit when the parent's IPC channel closes.
    // The SIGINT from pm2 stop does not pass through the master's exit handler, so this
    // channel is the only signal. Without it the console would be left as an orphan, holding the port and running old code.
    // Nothing is hooked when started directly (no process.send).
    if (process.send) {
        process.on('disconnect', function () {
            console.log('[admin] Mobius 마스터가 사라졌다 — 같이 끝낸다');
            process.exit(0);
        });
    }

    // Modules that must be loaded **after** the globals conf_load sets (usedb, usecsebase, …).
    var db = require('../db');
    var db_sql = require('../sql_action');
    var responder = require('../responder');

    var acp_simulate = require('../acp_simulate');
    var acp_lint = require('../acp_lint');
    var acp_rules = require('../acp');

    var jobs = require('./jobs');
    var cse_client = require('./cse');
    var hit_sink = require('./hit_sink');
    var boot_record = require('../boot_record');
    var conf_schema = require('../conf_schema');
    var console_notice = require('../console_notice');

    var SUPER_USER = global.usesuperuser;

    // ── Mobius (CSE) connection: the write path ──
    // Without a port the console starts read-only. The address is never guessed, so a DELETE is never
    // sent somewhere else.
    var CSE_HOST = (typeof conf.adminCseHost === 'string' && conf.adminCseHost !== '')
        ? conf.adminCseHost : '127.0.0.1';
    var CSE_PORT = parseInt(conf.adminCsePort || conf.csebaseport, 10);

    // The X-M2M-Origin the console uses.
    //
    // The default is superUser: the admin console must be able to delete any resource, which requires
    // passing ACP, and security.js passes this value unconditionally.
    // **So an administrator account of the console has the same power as the superUser key.** To restrict it
    // by ACP, put a separate AE-ID in adminOrigin; the console can then delete only the resources that
    // AE is authorised for.
    var CSE_ORIGIN = (typeof conf.adminOrigin === 'string' && conf.adminOrigin !== '')
        ? conf.adminOrigin : SUPER_USER;

    // Address used only by the device connection guide of the user screens; the guide route strips a trailing slash
    var PUBLIC_CSE_URL = (typeof conf.adminCsePublicUrl === 'string') ? conf.adminCsePublicUrl : '';

    var cse = null;
    if (CSE_PORT > 0) {
        cse = new cse_client.Client({ host: CSE_HOST, port: CSE_PORT, origin: CSE_ORIGIN });
    }

    // ── App ──
    var app = express();

    // The routes live in mobius/manage/api.js; this file gathers what they need and passes it in.
    // Tests call the same install with a scratch port, an adapter stand-in and a fake CSE.
    var expiry_policy = require('../expiry_policy');
    var DATA_DIR = path.join(ROOT, 'admin', 'data');
    var auth = require('./auth');
    require('./api').install(app, {
        conf: conf,
        sessions: new auth.Sessions({}),
        auth: auth.make_limiters(),
        db: db, db_sql: db_sql, responder: responder,
        acp_simulate: acp_simulate, acp_lint: acp_lint, acp_rules: acp_rules,
        expiry_policy: expiry_policy,
        jobs: jobs,
        cse: cse,
        cseHost: CSE_HOST, csePort: CSE_PORT, cseOrigin: CSE_ORIGIN, superUser: SUPER_USER,
        publicCseUrl: PUBLIC_CSE_URL,
        lan: LAN,
        dataDir: DATA_DIR
    });

    // ── Static files ──
    exports.mount_web(app, path.join(ROOT, 'admin', 'web', 'dist'));

    // ── Startup ──
    // Checks once at startup that acpi folding is possible. Globals that are set
    // **wrongly** drift silently: absolute notations are not folded to internal ri, the
    // resource is reported as 'unreferenced', and the ACP deletion impact analysis is wrong.
    // Wrongly set is worse than unset, so it is printed visibly.
    if (typeof db_sql.acp_ri_context === 'function') {
        var acp_ctx = db_sql.acp_ri_context();
        if (!acp_ctx.ok) {
            console.error('[admin] 경고: CSE 신원 전역이 비었다 (' + acp_ctx.missing.join(', ') + ').');
            console.error('[admin]   acpi 역참조가 어긋나 "참조 없음" 을 잘못 보고할 수 있다.');
        }
    }

    // db.applyConf has already been called by conf_load (it must come before connect;
    // test/db-connect-wiring.test.js).
    db.connect(function (rsc) {
        if (rsc !== '1') {
            console.error('[admin] DB 연결 실패 (' + rsc + ')');
            process.exit(1);
        }
        // This process writes the hit counts: workers count them and send them to the master, which forwards them here (header of mobius/hit_counter.js).
        // Attaching the listener after the DB connection loses nothing that arrived earlier: Node holds IPC messages until a 'message' listener exists and
        // hands them to the first one. So this must be the only 'message' listener in this process (test/hit-relay.test.js).
        hit_sink.install(process, {
            getConnection: db.getConnection, release: db.release, write: db_sql.set_hit_n
        });
        // When there is no active administrator, the one chosen in the first-run setup (or the default administrator) is created before listening: the account must exist for the first login.
        // The connection is not held while listening (requests must be able to borrow one even with a small pool).
        db.getConnection(function (code, conn) {
            if (code !== '200') {
                console.error('[manage] DB 커넥션을 못 빌렸다 (' + code + ')');
                process.exit(1);
            }
            // The unstructured address built from sri is used only when lookup.sri is unique (address in cse.js). If the question fails, startup goes on and only that path is closed
            cse_client.detect_sri_unique(db, conn, function (uerr, unique) {
                if (uerr) {
                    console.error('[manage] lookup.sri 의 유일 인덱스를 확인하지 못했다 — 이름에 ASCII 밖의 글자 · ? · # · % 가 있는 리소스는 콘솔에서 고치지 못한다: ' +
                                  ((uerr && uerr.message) || uerr));
                } else if (!unique) {
                    console.warn('[manage] lookup.sri 에 유일 인덱스가 없다 — 이름에 ASCII 밖의 글자 · ? · # · % 가 있는 리소스는 콘솔에서 고치지 못한다(migrations/019)');
                }
                ensure_admin_then_listen(conn);
            });
        });
    });

    function ensure_admin_then_listen(conn) {
        require('./first_admin').ensure(conn, conf_file, function (err, r) {
            db.release(conn);
            if (err) {
                console.error('[manage] 첫 관리자를 확인하지 못했다: ' + ((err && err.message) || err));
                process.exit(1);
            }
            r.notes.forEach(function (n) { console.log('[manage] ' + n); });
            if (r.created === 'default') {
                var url = exports.local_login_url(HOST, PORT);
                console.log(url
                    ? '[manage] 기본 관리자 admin/admin 을 만들었다 — 서버에서 ' + url + ' (또는 ssh -L 로 ' + PORT + ' 을 당겨) 로그인해 바꾼다'
                    : '[manage] 기본 관리자 admin/admin 을 만들었다 — adminHost(' + HOST + ')가 루프백이 아니라 그 주소로는 로그인할 수 없다. ' +
                      'adminHost 를 127.0.0.1 로 두고 서버에서 로그인해 바꾼다');
            }
            app.listen(PORT, HOST, function () {
                console.log('[admin] 관리 콘솔 ' + HOST + ':' + PORT +
                            ' (backend=' + db.backendName() + ')');
                var ifaces = os.networkInterfaces();
                var urls = net_addr.console_urls(HOST, PORT, LAN, ifaces);
                urls.forEach(function (u) { console.log('콘솔: ' + u); });
                // Only when started by the primary: leaves the record that npm run conf and status read, and lets the primary print the addresses once more at the end of the start-up log
                if (process.send) {
                    boot_record.write_console({
                        conf: exports.console_conf(conf, conf_schema), listen: HOST + ':' + PORT, urls: urls
                    });
                    process.send({ type: console_notice.MSG, urls: urls }, function () { /* when the primary is gone, this process ends soon as well */ });
                }
                if (net_addr.has_public(HOST, ifaces)) {
                    console.warn('[admin] 경고: 공인 주소에서도 듣는다 — 방화벽에서 ' + PORT +
                                 ' 를 막을 것. 공인 주소에서 온 HTTP 로그인은 거절한다');
                }
            });
        });
    }
}

/** Value in use for every console key; the default of the table when the key is missing or its value is wrong (npm run conf compares it with the file). */
exports.console_conf = function (conf, schema) {
    var out = {};
    schema.console_keys().forEach(function (k) {
        var given = Object.prototype.hasOwnProperty.call(conf, k) && schema.checkValue(k, conf[k]).ok;
        out[k] = given ? conf[k] : schema.get(k).dflt;
    });
    return out;
};

/**
 * Whether HTTP logins from the same network are accepted. Only when the value is exactly 'on': true or "ON" written into conf.json by hand
 * is not read as permission (npm run conf does not accept those values).
 */
exports.lan_of = function (conf) {
    return conf.adminLan === 'on';
};

/**
 * Address for changing the default administrator from inside the server. The default password is accepted only from a loopback socket (auth.kind 'local'),
 * so a bind to all addresses (0.0.0.0, ::) gives 127.0.0.1, and a bind to a single non-loopback address gives null (login is impossible through that address).
 */
exports.local_login_url = function (host, port) {
    if (host === '127.0.0.1' || host === 'localhost') { return 'http://' + host + ':' + port; }
    if (host === '::1') { return 'http://[::1]:' + port; }
    if (host === '0.0.0.0' || host === '::') { return 'http://127.0.0.1:' + port; }
    return null;
};

/**
 * Serves the screens (the built admin/web/dist) and the final error handler behind them. The handler in api.js sits behind the /api routes and
 * does not receive errors raised here (such as a build without index.html), so it is attached once more. Tests call this function.
 */
exports.mount_web = function (app, dist) {
    if (fs.existsSync(dist)) {
        app.use(express.static(dist));
        app.get('*', function (req, res) {
            res.sendFile(path.join(dist, 'index.html'));
        });
    } else {
        app.get('/', function (req, res) {
            res.status(503).type('text/plain').send(
                '프런트엔드가 아직 빌드되지 않았다.\n' +
                '  cd admin/web && npm install && npm run build\n' +
                '개발 중에는 Vite dev server(npm run dev)를 쓰고 /api 는 이 서버로 프록시된다.\n');
        });
    }
    app.use(require('./http_util').error_handler);
};

if (require.main === module) {
    exports.run({});
}
