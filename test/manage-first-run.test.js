'use strict';
// 첫 설정부터 로그인까지 — 마법사가 만든 두 파일로 실제 관리 프로세스를 띄우고 이 컴퓨터의 사설 IPv4 로 접속한다.
// 자기 사설 주소로 붙으면 소켓의 상대 주소도 그 사설 주소라, 다른 컴퓨터에서 온 요청과 같은 갈래(auth.kind 'lan')를 지난다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');

const ROOT = path.join(__dirname, '..');
const net_addr = require('../mobius/manage/net_addr');

function private_ipv4() {
    const all = Object.values(os.networkInterfaces()).flat().filter((a) => !a.internal && net.isIP(a.address) === 4).map((a) => a.address);
    const mine = all.filter(net_addr.is_private);
    return mine.find((a) => !a.startsWith('169.254.')) || mine[0] || null;
}

class FakeTty extends PassThrough {
    constructor() { super(); this.isTTY = true; this.columns = 80; }
    setRawMode() { return this; }
}

// 답을 주며 첫 설정을 지난다 — conf.json 과 conf.admin.json 이 생긴다
function first_run(file, answers) {
    const stdin = new FakeTty(), stdout = new FakeTty();
    let seen = '', last = 0, i = 0;
    stdout.on('data', (c) => {
        seen += String(c);
        if (seen.indexOf('> ', last) < 0) { return; }
        last = seen.length;
        setImmediate(() => { if (i < answers.length) { stdin.write(answers[i++] + '\n'); } else { stdin.end(); } });
    });
    return new Promise((resolve, reject) => {
        require('../mobius/conf_load')({ file, wizard: true, isPrimary: true, io: { stdin, stdout } }, (e) => (e ? reject(e) : resolve()));
    });
}

function free_port() {
    return new Promise((resolve) => {
        const s = net.createServer();
        s.listen(0, '0.0.0.0', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}

// 실제 관리 프로세스. 듣기 시작할 때까지 기다린다.
function start_manage(dir, file) {
    const child = spawn(process.execPath, ['-e', "require('./mobius/manage/server.js').run({ file: " + JSON.stringify(file) + ' });'], {
        cwd: ROOT, env: Object.assign({}, process.env, { MOBIUS_SQLITE_PATH: path.join(dir, 'mobius.db') }), stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const gone = new Promise((resolve) => child.on('exit', resolve));
    const listening = new Promise((resolve, reject) => {
        const from = Date.now();
        const timer = setInterval(() => {
            if (/관리 콘솔 [^\n]+\n[\s\S]*콘솔: /.test(out)) { clearInterval(timer); return resolve(); }
            if (Date.now() - from > 20000) { clearInterval(timer); reject(new Error('20초 안에 듣지 않았다\n' + out)); }
        }, 20);
        gone.then((code) => { clearInterval(timer); reject(new Error('관리 프로세스가 끝났다 (' + code + ')\n' + out)); });
    });
    return { listening, out: () => out, stop: () => { child.kill(); return gone; } };
}

function post_login(host, port, login, password) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ login, password });
        const req = http.request({ host, port, method: 'POST', path: '/api/login', agent: false, headers: {
            'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Origin: 'http://' + host + ':' + port } }, (res) => {
            let s = '';
            res.on('data', (c) => { s += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(s), cookie: (res.headers['set-cookie'] || [])[0] }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

async function walk(allow, run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobius-first-run-'));
    const file = path.join(dir, 'conf.json');
    // DB · CSE 이름 · CSE ID · SP-ID · 수퍼유저 · 포트 · 관리자 아이디 · 비밀번호 · 확인 · 허용
    await first_run(file, ['', '', '', '', '', '', 'owner', 'password1', 'password1', allow]);
    const port = await free_port();
    fs.writeFileSync(file, JSON.stringify(Object.assign(JSON.parse(fs.readFileSync(file, 'utf8')), { adminPort: port }), null, 4));
    const m = start_manage(dir, file);
    try {
        await m.listening;
        await run({ m, port, dir });
        assert.ok(m.out().indexOf('password1') < 0, '비밀번호가 로그에 찍혔다');
    } finally { await m.stop(); }
}

const LAN = private_ipv4();

test('허용 y → 사설 주소로 로그인된다', { skip: LAN ? false : '사설 IPv4 가 없다' }, () => walk('y', async ({ m, port, dir }) => {
    assert.ok(m.out().includes('콘솔: http://' + LAN + ':' + port), m.out());
    assert.ok(!fs.existsSync(path.join(dir, 'conf.admin.json')), '계정을 만든 뒤에도 파일이 남았다');
    const r = await post_login(LAN, port, 'owner', 'password1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body, { login: 'owner', role: 'admin', mustChange: false });
    assert.ok(r.cookie);
    assert.doesNotMatch(r.cookie, /Secure/);
}));

test('허용 n → 사설 주소로는 연결되지 않고 127.0.0.1 로는 로그인된다', { skip: LAN ? false : '사설 IPv4 가 없다' }, () => walk('n', async ({ m, port }) => {
    assert.ok(m.out().includes('콘솔: http://127.0.0.1:' + port), m.out());
    await assert.rejects(post_login(LAN, port, 'owner', 'password1'), { code: 'ECONNREFUSED' });
    const r = await post_login('127.0.0.1', port, 'owner', 'password1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
}));
