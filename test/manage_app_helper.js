'use strict';
/**
 * 관리 프로세스(mobius/manage) 시험용 부팅 — 실제 SQLite 어댑터에 임시 파일로 붙는다.
 *
 * 돌려주는 것: { db, db_sql, conn, cse, seed, close }
 *   - cse   엄격한 가짜 CSE(test/admin_app_helper.js 의 fakeCse — Origin · RI · RVI · ;ty= 검사 그대로)
 *   - seed  계정을 직접 심는다 — seed(login, pw, role, extra) → Promise<aid>
 * HTTP 서버(`install`)와 login() 은 로그인 라우트가 생기는 Task 6 이 더한다.
 * 시험 파일 하나가 프로세스 하나라 어댑터는 파일마다 새로 선다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const { fakeCse } = require('./admin_app_helper');

function listen(srv) {
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)));
}

async function boot(opts) {
    opts = opts || {};
    const file = path.join(os.tmpdir(), 'mobius-manage-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.db');
    process.env.MOBIUS_SQLITE_PATH = file;
    global.NOPRINT = 'true';
    global.usedb = 'sqlite';
    global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//keti.re.kr';
    global.usesuperuser = 'Sponde'; global.uservi = '3';

    const db = require(path.join(ROOT, 'mobius', 'db'));
    const db_sql = require(path.join(ROOT, 'mobius', 'sql_action'));
    const conn = await new Promise((resolve, reject) => {
        db.connect((r) => {
            if (r !== '1') { return reject(new Error('connect ' + r)); }
            db.getConnection((code, c) => (code === '200' ? resolve(c) : reject(new Error('getConnection ' + code))));
        });
    });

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

    return {
        db, db_sql, conn, seed, cse: fc, csePort,
        close: async function () {
            try { db.release(conn); } catch (e) { /* 이미 반납 */ }
            await new Promise((r) => require(path.join(ROOT, 'mobius', 'db', 'sqlite.js')).end(r));
            if (fc) { await new Promise((r) => fc.srv.close(() => r())); }
            [file, file + '-wal', file + '-shm', file + '-journal'].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* 없으면 그만 */ } });
        }
    };
}

module.exports = { boot };
