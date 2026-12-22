'use strict';
/**
 * Mobius admin console: a query server running as a separate process.
 *
 * It lives in the same repository as Mobius (app.js) but is not the same process, and it does not use the cluster: there is one administrator, and several workers could not share the batch job state.
 *
 * Reads go to the DB directly through the mobius/db facade; oneM2M discovery cannot express queries such as 'expired resources in et order'.
 *
 * Writes never touch the DB; they go through Mobius's oneM2M HTTP API (admin/cse.js). Subscription notifications, descendant deletion, parent counters, input checks and acp_audit records all live in the worker's request path, so editing the DB directly would skip them. See the header of cse.js.
 *
 * Run:  node admin/server.js   (the backend follows db in conf.json)
 */

var fs = require('fs');
var path = require('path');
var express = require('express');

var ROOT = path.join(__dirname, '..');

// ── Configuration ──
// conf.json is gitignored; the same file Mobius reads.
var conf = {};
try {
    conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'conf.json'), 'utf8'));
} catch (e) {
    console.error('[admin] conf.json 을 읽을 수 없다: ' + (e.message || e));
    process.exit(1);
}

// The default is loopback. Even read-only, the console shows the production resource tree, so 0.0.0.0 must not be the default; binding externally is an explicit change.
var HOST = (typeof conf.adminHost === 'string' && conf.adminHost !== '')
    ? conf.adminHost : '127.0.0.1';
var PORT = (typeof conf.adminPort === 'number' && conf.adminPort > 0)
    ? conf.adminPort : 7580;

// Without a password the console does not start.
var PASSWORD = (typeof conf.adminPassword === 'string') ? conf.adminPassword : '';
if (PASSWORD === '') {
    console.error('[admin] conf.json 에 adminPassword 가 없다. 콘솔을 띄우지 않는다.');
    console.error('[admin]   {"adminPassword": "..."} 를 넣고 다시 실행한다.');
    process.exit(1);
}

// When the Mobius master started this console as its child (conf.adminAutoStart = on), exit when the parent's IPC channel closes. The SIGINT from pm2 stop does not pass through the master's exit handler, so the channel is the only signal; without it the console would be left holding the port. Nothing is hooked when the console is started directly (no process.send).
if (process.send) {
    process.on('disconnect', function () {
        console.log('[admin] Mobius 마스터가 사라졌다 — 같이 끝낸다');
        process.exit(0);
    });
}

// The DB backend follows the same rule as Mobius: db in conf.json only, as select_backend in mobius/conf_load.js does, sqlite when it is not set. An unknown name falls back to the facade's default, so the console and the Mobius master use the same backend.
global.usedb = conf.db || 'sqlite';


// CSE identity. In Mobius itself mobius/conf_load.js sets it.
//
// The console does not load app.js, so it sets the globals itself. Without them fold_acpi_entry in sql_action reads an undeclared global and throws ReferenceError, which stops the acpi reverse-reference scan (scan_acpi_refs); with wrong values absolute notations such as '//spid/cseid/Mobius/ae' cannot be folded to internal ri and the resource is reported as unreferenced, which skews the ACP deletion impact analysis.
var SUPER_USER = (typeof conf.superUser === 'string' && conf.superUser !== '')
    ? conf.superUser : 'Sponde';

// The CSE identity is read from conf, with the table's default as fallback; copying the core's (conf_load) defaults here would drift silently when the core changes.
var conf_schema = require(path.join(ROOT, 'mobius', 'conf_schema'));
function conf_or_dflt(key) {
    var v = conf[key];
    return (typeof v === 'string' && v !== '') ? v : conf_schema.get(key).dflt;
}
global.usecsebase = conf_or_dflt('cseBase');
global.usecseid = conf_or_dflt('cseId');
global.usespid = conf_or_dflt('spId');
global.usesuperuser = SUPER_USER;
// Read by the simulator when it judges a resource without an ACP (security._default_check).
global.useaccesscontrolpolicy = conf_or_dflt('defaultAccessPolicy');

var db = require(path.join(ROOT, 'mobius', 'db'));
var db_sql = require(path.join(ROOT, 'mobius', 'sql_action'));
var responder = require(path.join(ROOT, 'mobius', 'responder'));

var acp_simulate = require(path.join(ROOT, 'mobius', 'acp_simulate'));
var acp_lint = require(path.join(ROOT, 'mobius', 'acp_lint'));
var acp_rules = require(path.join(ROOT, 'mobius', 'acp'));

var jobs = require('./jobs');
var cse_client = require('./cse');

// ── Mobius (CSE) connection: the write path ──
// Without configuration the console starts read-only; the address is never guessed.
var CSE_HOST = (typeof conf.adminCseHost === 'string' && conf.adminCseHost !== '')
    ? conf.adminCseHost : '127.0.0.1';
var CSE_PORT = parseInt(conf.adminCsePort || conf.csebaseport, 10);

// The X-M2M-Origin the console uses.
//
// The default is superUser: the console must be able to delete any resource, which requires passing ACP, and security.js passes this value unconditionally. The console password therefore has the same power as the superUser key. To restrict it by ACP, put a separate AE-ID in adminOrigin; the console can then delete only resources that AE is authorised for.
// SUPER_USER is set above (before the globals).
var CSE_ORIGIN = (typeof conf.adminOrigin === 'string' && conf.adminOrigin !== '')
    ? conf.adminOrigin : SUPER_USER;

var cse = null;
if (CSE_PORT > 0) {
    cse = new cse_client.Client({ host: CSE_HOST, port: CSE_PORT, origin: CSE_ORIGIN });
}

// ── App ──
var app = express();

// The routes live in admin/api.js; this file gathers what they need and passes it in. Tests call the same install with a scratch port, an adapter stand-in and a fake CSE.
var expiry_policy = require(path.join(ROOT, 'mobius', 'expiry_policy'));
var DATA_DIR = path.join(__dirname, 'data');
require('./api').install(app, {
    conf: conf,
    password: PASSWORD,
    db: db, db_sql: db_sql, responder: responder,
    acp_simulate: acp_simulate, acp_lint: acp_lint, acp_rules: acp_rules,
    expiry_policy: expiry_policy,
    jobs: jobs,
    cse: cse,
    cseHost: CSE_HOST, csePort: CSE_PORT, cseOrigin: CSE_ORIGIN, superUser: SUPER_USER,
    dataDir: DATA_DIR
});

// ── Static files ──
var WEB_DIST = path.join(__dirname, 'web', 'dist');
if (fs.existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST));
    app.get('*', function (req, res) {
        res.sendFile(path.join(WEB_DIST, 'index.html'));
    });
} else {
    app.get('/', function (req, res) {
        res.status(503).type('text/plain').send(
            '프런트엔드가 아직 빌드되지 않았다.\n' +
            '  cd admin/web && npm install && npm run build\n' +
            '개발 중에는 Vite dev server(npm run dev)를 쓰고 /api 는 이 서버로 프록시된다.\n');
    });
}

// ── Startup ──
// Checks once at startup that acpi folding is possible. Globals that are set wrongly drift silently: absolute notations are not folded to internal ri, the resource is reported as 'unreferenced' and the ACP deletion impact analysis is wrong. Wrongly set is worse than unset, so it is printed visibly.
if (typeof db_sql.acp_ri_context === 'function') {
    var acp_ctx = db_sql.acp_ri_context();
    if (!acp_ctx.ok) {
        console.error('[admin] 경고: CSE 신원 전역이 비었다 (' + acp_ctx.missing.join(', ') + ').');
        console.error('[admin]   acpi 역참조가 어긋나 "참조 없음" 을 잘못 보고할 수 있다.');
    }
}

// applyConf before connect: the adapter reads its own values (password etc.) from conf, so without this line the adapter's conf stays {} and it connects with an empty password. test/db-connect-wiring.test.js keeps this order.
db.applyConf(conf);

db.connect(function (rsc) {
    if (rsc !== '1') {
        console.error('[admin] DB 연결 실패 (' + rsc + ')');
        process.exit(1);
    }
    app.listen(PORT, HOST, function () {
        // The backend name comes from the facade, so a new backend cannot make this line print a wrong name.
        console.log('[admin] 관리 콘솔 ' + HOST + ':' + PORT +
                    ' (backend=' + db.backendName() + ')');
        if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
            console.warn('[admin] 경고: 루프백이 아닌 주소에 바인드했다 — 접근 통제를 확인할 것.');
        }
    });
});
