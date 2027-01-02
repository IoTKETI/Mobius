'use strict';
// 실제 라우트(mobius/http/routes.js)를 임시 포트에 띄운다 — 헤더 검사 · 대상 조회 · 권한 · 응답까지 클라이언트가 보는 그대로 본다.
// DB 는 부르는 쪽이 준 env(test/lib/trash_tree.js 의 open_sqlite, 또는 MySQL 레인의 것)이고, 알림은 sgn_man 대역이 sent 에 모은다.
//   boot({name})  SQLite 를 새 파일로 띄우고 serve 까지
//   serve(env)    이미 이은 DB 위에 라우트만
const http = require('node:http');
const lib = require('./trash_tree');

exports.serve = async function (env) {
    // cb.js 는 resource.js 가 세우는 전역(ty_list)을 쓴다 — 라우트 모듈을 먼저 읽는다(app.js 도 그렇다)
    const routes = require(lib.M('http/routes.js'));
    const quiet = [console.log, console.error];
    console.log = () => {};
    try {
        await new Promise((res, rej) => require(lib.M('cb.js')).create(env.conn, (r) => (r === '' ? res() : rej(new Error('cb.create ' + r)))));   // 빈 문자열이 성공이다
    } finally { console.log = quiet[0]; }
    const app = require('express')();
    routes.install(app);
    const server = http.createServer(app);
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const port = server.address().port;
    let seq = 0;

    const cse = { env, port, url: 'http://127.0.0.1:' + port, sent: lib.sent, T: lib.tree(env) };
    // → {status, rsc, body, headers}. origin 은 기본이 수퍼유저다
    cse.request = (method, path, body, headers) => new Promise((resolve, reject) => {
        const h = Object.assign({ 'Accept': 'application/json', 'X-M2M-RI': 'r' + (++seq), 'X-M2M-RVI': '3', 'X-M2M-Origin': global.usesuperuser }, headers || {});
        const text = body === undefined || body === null ? null : JSON.stringify(body);
        if (text !== null && !h['Content-Type']) { h['Content-Type'] = 'application/json'; }
        const req = http.request({ host: '127.0.0.1', port, method, path, headers: h, agent: false }, (res) => {
            const parts = [];
            res.on('data', (d) => parts.push(d));
            res.on('end', () => {
                const raw = Buffer.concat(parts).toString('utf8');
                let parsed = raw;
                try { parsed = raw === '' ? null : JSON.parse(raw); } catch (e) { /* 그대로 둔다 */ }
                resolve({ status: res.statusCode, rsc: Number(res.headers['x-m2m-rsc']), body: parsed, headers: res.headers });
            });
        });
        req.on('error', reject);
        req.setTimeout(10000, () => req.destroy(new Error('10초 안에 답하지 않았다 ' + method + ' ' + path)));
        req.end(text === null ? undefined : text);
    });
    const as = (origin) => (origin ? { 'X-M2M-Origin': origin } : {});
    cse.get = (path, origin) => cse.request('GET', path, null, as(origin));
    cse.del = (path, origin) => cse.request('DELETE', path, null, as(origin));
    cse.put = (path, body, origin) => cse.request('PUT', path, body, as(origin));
    cse.post = (path, ty, body, origin) => cse.request('POST', path, body, Object.assign(as(origin), { 'Content-Type': 'application/json; ty=' + ty }));
    cse.stop = () => new Promise((res) => server.close(res));
    return cse;
};

// 전역을 기동과 같은 길(conf_load)로 세운다 — 파일이 없으면 기본값이 아니라 오류라 작은 설정을 적어 준다
exports.globals = function (conf) {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-http-')), 'conf.json');
    fs.writeFileSync(file, JSON.stringify(Object.assign({ db: 'sqlite', superUser: 'Sroot' }, conf || {})));
    return new Promise((res, rej) => require(lib.M('conf_load.js'))({ file }, (e, a) => (e ? rej(e) : res(a))));
};

exports.boot = async function (opts) {
    lib.use_file((opts && opts.name) || 'http-cse');       // conf_load 가 어댑터를 읽는다 — 그 앞에
    await exports.globals(opts && opts.conf);
    const env = await lib.open_sqlite((opts && opts.name) || 'http-cse');
    const cse = await exports.serve(env);
    cse.close = async () => { await cse.stop(); await env.close(); };
    return cse;
};
