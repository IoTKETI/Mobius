'use strict';
/**
 * Mobius 관리 콘솔 — 별도 프로세스로 도는 조회 서버.
 *
 * Mobius(app.js)와 같은 저장소에 있지만 같은 프로세스가 아니다. 클러스터도
 * 쓰지 않는다 — 접속자가 관리자 한 명이고, 워커가 여럿이면 나중에 붙일 일괄
 * 작업 큐 상태를 공유할 수 없다.
 *
 * 읽기는 mobius/db 파사드로 DB 를 직접 본다. oneM2M discovery 로는 "만료된
 * 리소스를 et 순으로" 같은 질의를 표현할 수 없다.
 *
 * **쓰기는 DB 를 건드리지 않고 Mobius 의 oneM2M HTTP API 를 지난다**(mobius/manage/cse.js).
 * 구독 알림 · 자손 삭제 · 부모 카운터 · 입구 검사 · acp_audit 기록이 모두 워커의
 * 요청 경로에 있어, DB 를 직접 고치면 그것들이 빠진다. 자세한 것은 cse.js 머리말.
 *
 * 실행:  node mobius/manage/server.js   (백엔드는 conf.json 의 db 를 따른다)
 */

var fs = require('fs');
var os = require('os');
var path = require('path');
var express = require('express');
var net_addr = require('./net_addr');

var ROOT = path.join(__dirname, '..', '..');

/**
 * @param opts { file } — 시험용 conf 경로. 진입점은 빈 객체로 부른다.
 */
exports.run = function (opts) {
    opts = opts || {};

    // ── 설정 ──────────────────────────────────────────────────────────────
    // Mobius 본체와 같은 conf_load 로 읽는다 — CSE 신원 · 슈퍼유저 · 기본 정책 전역과 db 백엔드,
    // db.applyConf 를 그것이 세운다(콘솔은 app.js 를 읽지 않으므로 안 세우면 sql_action 의
    // fold_acpi_entry 가 선언되지 않은 전역을 읽어 ReferenceError 로 죽는다).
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
    // 콘솔 키(adminPort 등)는 코어가 전역으로 세우지 않으므로 같은 파일을 한 번 더 읽는다.
    var conf = {};
    try {
        conf = JSON.parse(fs.readFileSync(conf_file, 'utf8'));
    } catch (e) {
        console.error('[admin] conf.json 을 읽을 수 없다: ' + (e.message || e));
        process.exit(1);
    }

    // 기본은 루프백이다. 조회 전용이라도 운영 리소스 트리를 그대로 보여 주므로
    // 기본값이 0.0.0.0 이면 안 된다. 같은 네트워크에 여는 것은 adminLan 이다.
    var LAN = exports.lan_of(conf);
    var HOST = net_addr.listen_host(conf.adminHost, LAN);
    var PORT = (typeof conf.adminPort === 'number' && conf.adminPort > 0)
        ? conf.adminPort : 7580;

    // Mobius 마스터가 자식으로 띄웠을 때(app.js 의 manage_child) — 부모의 IPC 채널이 닫히면
    // 같이 끝난다. pm2 stop 이 보내는 SIGINT 는 마스터의 exit 핸들러를 거치지 않으므로 이
    // 채널이 유일한 신호다. 이것이 없으면 콘솔이 고아로 남아 포트를 쥔 채 옛 코드로 돈다.
    // 직접 띄웠을 때(process.send 없음)는 아무것도 걸지 않는다.
    if (process.send) {
        process.on('disconnect', function () {
            console.log('[admin] Mobius 마스터가 사라졌다 — 같이 끝낸다');
            process.exit(0);
        });
    }

    // conf_load 가 세운 전역(usedb · usecsebase · …)이 선 **뒤에** 읽어야 하는 모듈들이다.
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

    // ── Mobius(CSE) 연결 — 쓰기 경로 ──────────────────────────────────────
    // 설정이 없으면 조회 전용으로 뜬다. 주소를 추측해서 다른 곳에 DELETE 를 쏘는
    // 일은 없어야 한다.
    var CSE_HOST = (typeof conf.adminCseHost === 'string' && conf.adminCseHost !== '')
        ? conf.adminCseHost : '127.0.0.1';
    var CSE_PORT = parseInt(conf.adminCsePort || conf.csebaseport, 10);

    // 콘솔이 쓰는 X-M2M-Origin.
    //
    // 기본은 superUser 다. 관리 콘솔은 어떤 리소스든 지울 수 있어야 하는데 그러려면
    // ACP 를 통과해야 하고, security.js:356 이 이 값에 대해 무조건 통과시킨다.
    // **즉 콘솔의 관리자 계정은 사실상 superUser 키와 같은 힘을 가진다.** ACP 로
    // 제한하고 싶으면 adminOrigin 에 별도 AE-ID 를 넣는다 — 그러면 콘솔은 그
    // AE 가 권한을 가진 리소스만 지울 수 있다.
    var CSE_ORIGIN = (typeof conf.adminOrigin === 'string' && conf.adminOrigin !== '')
        ? conf.adminOrigin : SUPER_USER;

    // 사용자 화면의 기기 연동 안내에만 쓰는 주소 — 끝 빗금은 안내 라우트가 뗀다
    var PUBLIC_CSE_URL = (typeof conf.adminCsePublicUrl === 'string') ? conf.adminCsePublicUrl : '';

    var cse = null;
    if (CSE_PORT > 0) {
        cse = new cse_client.Client({ host: CSE_HOST, port: CSE_PORT, origin: CSE_ORIGIN });
    }

    // ── 앱 ────────────────────────────────────────────────────────────────
    var app = express();

    // 라우트는 mobius/manage/api.js 에 있다. 여기서는 그것이 필요로 하는 것을 모아 넘긴다 —
    // 시험이 같은 install 을 임시 포트·어댑터 대역·가짜 CSE 로 부른다.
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

    // ── 정적 파일 ─────────────────────────────────────────────────────────
    exports.mount_web(app, path.join(ROOT, 'admin', 'web', 'dist'));

    // ── 기동 ──────────────────────────────────────────────────────────────
    // acpi 접기가 성립하는지 기동 시 한 번 확인한다. 전역을 세우기는 했지만
    // **틀리게** 세우면 조용히 어긋난다 — 절대 표기를 내부 ri 로 접지 못해 그
    // 리소스를 "참조 없음" 으로 보고하고, 그러면 ACP 삭제 영향 분석이 빗나간다.
    // 못 세운 것보다 잘못 세운 쪽이 나쁘므로 눈에 띄게 찍는다.
    if (typeof db_sql.acp_ri_context === 'function') {
        var acp_ctx = db_sql.acp_ri_context();
        if (!acp_ctx.ok) {
            console.error('[admin] 경고: CSE 신원 전역이 비었다 (' + acp_ctx.missing.join(', ') + ').');
            console.error('[admin]   acpi 역참조가 어긋나 "참조 없음" 을 잘못 보고할 수 있다.');
        }
    }

    // db.applyConf 는 conf_load 가 이미 불렀다(connect 보다 먼저여야 한다 —
    // test/db-connect-wiring.test.js).
    db.connect(function (rsc) {
        if (rsc !== '1') {
            console.error('[admin] DB 연결 실패 (' + rsc + ')');
            process.exit(1);
        }
        // hit 쓰기는 이 프로세스가 한다 — 워커가 세어 마스터 → 여기로 보낸다(mobius/hit_counter.js 머리말).
        // DB 연결 뒤에 걸어도 그 앞에 온 몫을 잃지 않는다 — Node 가 'message' 리스너가 생길 때까지 쌓아 두었다가 첫 리스너에
        // 준다. 그래서 이 프로세스의 'message' 리스너는 이것 하나여야 한다(test/hit-relay.test.js).
        hit_sink.install(process, {
            getConnection: db.getConnection, release: db.release, write: db_sql.set_hit_n
        });
        // 활성 관리자가 없으면 첫 설정에서 정한 관리자(없으면 기본 관리자)를 세운 뒤에 듣는다 — 듣기 전에 계정이 있어야 첫 로그인이 된다.
        // 커넥션을 쥔 채 listen 하지 않는다(풀이 작아도 요청이 빌릴 수 있어야 한다).
        db.getConnection(function (code, conn) {
            if (code !== '200') {
                console.error('[manage] DB 커넥션을 못 빌렸다 (' + code + ')');
                process.exit(1);
            }
            // lookup.sri 가 유일할 때만 sri 로 만든 비구조 주소를 쓴다(cse.js 의 address). 못 물어도 기동은 하고 그 길만 닫는다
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
                // 마스터가 띄웠을 때만 — npm run conf · status 가 읽을 기록을 남기고, 마스터가 기동 로그 끝에 주소를 한 번 더 찍게 한다
                if (process.send) {
                    boot_record.write_console({
                        conf: exports.console_conf(conf, conf_schema), listen: HOST + ':' + PORT, urls: urls
                    });
                    process.send({ type: console_notice.MSG, urls: urls }, function () { /* 마스터가 사라졌으면 곧 같이 끝난다 */ });
                }
                if (net_addr.has_public(HOST, ifaces)) {
                    console.warn('[admin] 경고: 공인 주소에서도 듣는다 — 방화벽에서 ' + PORT +
                                 ' 를 막을 것. 공인 주소에서 온 HTTP 로그인은 거절한다');
                }
            });
        });
    }
}

/**
 * 콘솔 키마다 지금 쓰는 값 — 키가 없거나 값이 틀렸으면 표의 기본값이다(npm run conf 가 파일과 견준다).
 */
exports.console_conf = function (conf, schema) {
    var out = {};
    schema.console_keys().forEach(function (k) {
        var given = Object.prototype.hasOwnProperty.call(conf, k) && schema.checkValue(k, conf[k]).ok;
        out[k] = given ? conf[k] : schema.get(k).dflt;
    });
    return out;
};

/**
 * 같은 네트워크에서 온 HTTP 로그인을 받는가. 정확히 'on' 일 때만이다 — conf.json 을 손으로 고쳐 true · "ON" 을
 * 적은 것을 허용으로 읽지 않는다(npm run conf 는 그 값을 받지 않는다).
 */
exports.lan_of = function (conf) {
    return conf.adminLan === 'on';
};

/**
 * 기본 관리자를 바꾸러 서버 안에서 들어갈 주소. 기본 비밀번호는 루프백 소켓에서 온 요청(auth.kind 'local')만 받으므로
 * 모든 주소(0.0.0.0 · ::)에 묶였으면 127.0.0.1 을, 루프백이 아닌 한 주소에 묶였으면 null(그 주소로는 로그인할 수 없다)을 낸다.
 */
exports.local_login_url = function (host, port) {
    if (host === '127.0.0.1' || host === 'localhost') { return 'http://' + host + ':' + port; }
    if (host === '::1') { return 'http://[::1]:' + port; }
    if (host === '0.0.0.0' || host === '::') { return 'http://127.0.0.1:' + port; }
    return null;
};

/**
 * 화면(빌드한 admin/web/dist)을 내는 경로와 그 뒤의 마지막 오류 처리기. api.js 의 처리기는 /api 라우트 뒤에 있어
 * 여기서 난 오류(빌드에 index.html 이 없을 때 등)를 받지 못한다 — 그래서 한 번 더 건다. 시험이 이 함수를 부른다.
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
