'use strict';
/**
 * 관리 프로세스(mobius/manage) 시험용 부팅 — 실제 SQLite 어댑터에 임시 파일로 붙는다.
 *
 * 돌려주는 것: { db, db_sql, conn, cse, seed, close }
 *   - cse   엄격한 가짜 CSE(test/admin_app_helper.js 의 fakeCse — Origin · RI · RVI · ;ty= 검사 그대로)
 *   - seed  계정을 직접 심는다 — seed(login, pw, role, extra) → Promise<aid>
 *   - url · request(method, path, body, headers) · login(login, pw, headers) → 쿠키 — 실제 api.install 을 임시 포트에 띄운다
 *   - ctx   install 에 넘긴 ctx(sessions · auth 제한기)
 * opts: cse(가짜 CSE 기본 응답, null 이면 없음) · publicCseUrl · superUser · adminOrigin
 *       lan(true 면 conf 의 adminLan 이 on 인 서버) · remote(보낸 쪽 소켓 주소를 이 값으로 바꾼다)
 * 시험 파일 하나가 프로세스 하나라 어댑터는 파일마다 새로 선다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const { fakeCse } = require('./admin_app_helper');

// 어댑터는 require 시점에 경로를 읽는다 — 이 파일을 불러오는 순간 정해야 시험 파일 위쪽의 require(accounts 등)가
// 개발 DB(./mobius.db)를 잡지 않는다.
const file = path.join(os.tmpdir(), 'mobius-manage-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.db');
process.env.MOBIUS_SQLITE_PATH = file;

function listen(srv) {
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)));
}

async function boot(opts) {
    opts = opts || {};
    global.NOPRINT = 'true';
    global.usedb = 'sqlite';
    global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//keti.re.kr';
    // opts.superUser · opts.adminOrigin — 둘을 서로 다른 값으로 둔다(둘 중 하나만 가려도 통과하는 시험을 막는다). 기본은 둘 다 Sponde.
    const su = opts.superUser || 'Sponde';
    const admin_origin = opts.adminOrigin || su;
    global.usesuperuser = su; global.uservi = '3';

    const db = require(path.join(ROOT, 'mobius', 'db'));
    const db_sql = require(path.join(ROOT, 'mobius', 'sql_action'));
    const conn = await new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { return reject(new Error('connect ' + r)); }
            db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
        });
    });

    // 기동 확인 — server.js 와 같은 단계(lookup.sri 의 유일 인덱스를 묻는다)
    await new Promise((resolve, reject) => require(path.join(ROOT, 'mobius', 'manage', 'cse.js')).detect_sri_unique(db, conn,
        (e, v) => (e ? reject(new Error(JSON.stringify(e))) : resolve(v))));

    // 같은 파일 안에서 boot 를 여러 번 부르면 어댑터와 DB 가 이어진다 — 콘솔 표를 비워 시험끼리 안 섞이게 한다
    for (const t of ['console_log', 'console_link_request', 'console_ae_link', 'console_account']) {
        await new Promise((resolve) => db.execRaw('delete from ' + t, conn, () => resolve()));
    }

    let fc = null, csePort = 0;
    if (opts.cse !== null) {
        fc = fakeCse(opts.cse);
        csePort = await listen(fc.srv);
    }

    const accounts = require(path.join(ROOT, 'mobius', 'manage', 'accounts.js'));
    function seed(login, pw, role, extra) {
        return new Promise((resolve, reject) => {
            accounts.hash_password(pw, (err, stored) => {
                if (err) { return reject(err); }
                const row = Object.assign({
                    login: login, pw_hash: stored, role: role || 'user', status: 'active', must_change: 0,
                    ae_quota: accounts.DEFAULT_QUOTA, created_at: '20260101T000000', last_login: null
                }, extra || {});
                db_sql.insert_console_account(conn, row, (e, aid) => (e ? reject(e instanceof Error ? e : new Error(JSON.stringify(aid))) : resolve(aid)));
            });
        });
    }

    // HTTP — 실제 api.install 을 임시 포트에 띄운다. 보내는 쪽 주소는 127.0.0.1 이라 헤더가 없으면 'local' 이다(opts.remote 를 주면 그 주소).
    const express = require('express');
    const http = require('http');
    const auth = require(path.join(ROOT, 'mobius', 'manage', 'auth.js'));
    const ctx = {
        conf: {},
        sessions: new auth.Sessions({}),
        auth: auth.make_limiters(),
        db: db, db_sql: db_sql,
        responder: require(path.join(ROOT, 'mobius', 'responder')),
        acp_simulate: require(path.join(ROOT, 'mobius', 'acp_simulate')),
        acp_lint: require(path.join(ROOT, 'mobius', 'acp_lint')),
        acp_rules: require(path.join(ROOT, 'mobius', 'acp')),
        expiry_policy: require(path.join(ROOT, 'mobius', 'expiry_policy')),
        jobs: require(path.join(ROOT, 'mobius', 'manage', 'jobs.js')),
        cse: csePort > 0 ? new (require(path.join(ROOT, 'mobius', 'manage', 'cse.js')).Client)({ host: '127.0.0.1', port: csePort, origin: admin_origin, timeoutMs: 2000 }) : null,
        cseHost: '127.0.0.1', csePort: csePort, cseOrigin: admin_origin, superUser: su,
        publicCseUrl: opts.publicCseUrl || '',
        lan: opts.lan === true,
        dataDir: os.tmpdir()
    };
    const app = express();
    if (opts.remote) {
        app.use((req, res, next) => {
            Object.defineProperty(req.socket, 'remoteAddress', { value: opts.remote, configurable: true });
            next();
        });
    }
    require(path.join(ROOT, 'mobius', 'manage', 'api.js')).install(app, ctx);
    const srv = http.createServer(app);
    const port = await listen(srv);
    const url = 'http://127.0.0.1:' + port;

    // 하나의 요청 — headers 로 X-Forwarded-* · Origin · Host · Cookie 를 준다
    function request(method, p, body, headers) {
        return new Promise((resolve, reject) => {
            const payload = body === undefined ? null : JSON.stringify(body);
            const h = Object.assign({}, headers || {});
            if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
            const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: h }, (res) => {
                let s = '';
                res.on('data', (c) => { s += c; });
                res.on('end', () => {
                    let parsed = s;
                    try { parsed = JSON.parse(s); } catch (e) { /* 텍스트 */ }
                    const sc = res.headers['set-cookie'];
                    resolve({ status: res.statusCode, headers: res.headers, body: parsed, cookie: sc && sc.length ? sc[0].split(';')[0] : null, setCookie: sc && sc[0] });
                });
            });
            req.on('error', reject);
            if (payload) { req.write(payload); }
            req.end();
        });
    }

    // 로그인해서 쿠키(이름=값)를 돌려준다. 실패하면 던진다.
    async function login(l, pw, headers) {
        const r = await request('POST', '/api/login', { login: l, password: pw }, headers);
        if (r.status !== 200 || !r.cookie) { throw new Error('login ' + l + ' → ' + r.status + ' ' + JSON.stringify(r.body)); }
        return r.cookie;
    }

    return {
        db, db_sql, conn, seed, cse: fc, csePort, ctx, url, request, login,
        close: async function () {
            await new Promise((r) => srv.close(() => r()));
            try { db.release(conn); } catch (e) { /* 이미 반납 */ }
            await new Promise((r) => require(path.join(ROOT, 'mobius', 'db', 'sqlite.js')).end(r));
            if (fc) { await new Promise((r) => fc.srv.close(() => r())); }
            [file, file + '-wal', file + '-shm', file + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
        }
    };
}

module.exports = { boot };
