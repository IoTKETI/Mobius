#!/usr/bin/env node
'use strict';
/*
 * oneM2M ATS(IN 프로파일) 시험을 HTTP 로 돌리는 실행기. Eclipse Titan 대신 쓴다 — 시험 이름은 ATS 그대로이고,
 * 시험 내용은 ATS 의 ttcn 함수를 읽어 cases/*.js 로 옮긴다.
 *
 *   node tools/ats/run.js                       옮긴 시험을 모두 돈다(IUT 는 이미 떠 있어야 한다)
 *   node tools/ats/run.js GEN_CRE DMR_CRE_015   이름에 그 글자가 든 것만(정규식)
 *   node tools/ats/run.js --list                옮긴 시험 목록
 *   node tools/ats/run.js --coverage            IN 프로파일 512건 중 옮긴 것 · 돌리지 않는 것(PICS · 결정) · 남은 것
 *   node tools/ats/run.js --r3 [이름 …]          Release 3 시험(cases/r3/ — IN 프로파일에 없다). --list · --coverage · --out 도 같이 쓴다
 *   node tools/ats/run.js --out a.json          결과를 JSON 으로(요청마다 단계 포함)
 *   node tools/ats/run.js --diff a.json b.json  두 결과에서 판정이 바뀐 시험
 *
 * 옵션
 *   --base URL        IUT 주소. 기본 http://127.0.0.1:<conf.json csebaseport | 7579>
 *   --cb NAME         CSEBase 이름. 기본 conf.json cseBase | Mobius
 *   --spi ID          SP-ID. 기본 conf.json spId | //keti.re.kr
 *   --recv-port N     알림 수신기 포트(기본 3041 — ATS PX_TS_AE1 mcaPortIn). SUB_NTF_005·006 은 그 다음 포트도 연다
 *   --recv-host H     수신기가 IUT 에 알리는 주소(기본 127.0.0.1). 원격 IUT 면 IUT 에서 닿는 이 PC 의 주소
 *   --notify-ms N     알림을 기다리는 시간(기본 3000)
 *   --file a.js,b.js  cases/(--r3 면 cases/r3/) 의 그 파일만 읽는다(작성 중인 다른 파일과 섞이지 않게)
 *   --keep            뒷정리(만든 리소스 삭제)를 하지 않는다
 *   -v                시험마다 요청 단계(메서드 · 경로 · rsc)를 찍는다
 *
 * 수퍼유저 Origin: 환경 변수 ATS_SUPERUSER, 없으면 저장소 conf.json 의 superUser, 없으면 Sponde. 출력에는 '(superuser)' 로 가린다.
 *
 * 판정: pass · fail · inconc(앞준비 실패 또는 시험 안의 PICS 조건) · error(시험기 오류) · skip(decisions.js) · n/a(프로파일 PICS 가 false)
 * 종료 코드: fail · error 가 있으면 1.
 *
 * 시험 쓰는 법은 cases/README.md.
 */
var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var Receiver = require('./lib/receiver');
var TS = require('./lib/tester');
var client = require('./lib/client');
var PICS = require('./pics');
var DECISIONS = require('./decisions');
var PROFILE = require('./profile/in-profile.json').tests;
var RELEASE3 = require('./profile/release3.json').tests;

var ROOT = path.join(__dirname, '..', '..');

function parse_args(argv) {
    var o = { names: [], verbose: false };
    for (var i = 0; i < argv.length; i++) {
        var a = argv[i];
        if (a === '-v') { o.verbose = true; }
        else if (a === '--list' || a === '--coverage' || a === '--keep' || a === '--r3') { o[a.slice(2)] = true; }
        else if (a === '--diff') { o.diff = [argv[++i], argv[++i]]; }
        else if (a.indexOf('--') === 0) { o[a.slice(2).replace(/-/g, '_')] = argv[++i]; }
        else { o.names.push(a); }
    }
    return o;
}

function read_conf() {
    try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'conf.json'), 'utf8')); } catch (e) { return {}; }
}

// files 를 주면 그 파일만(cases/ 안의 이름) — 다른 파일이 작성 중이라 깨져 있어도 돈다. r3 면 cases/r3/
function load_cases(files, r3) {
    var dir = r3 ? path.join(__dirname, 'cases', 'r3') : path.join(__dirname, 'cases');
    var all = [];
    var seen = {};
    var names = fs.readdirSync(dir).filter(function (f) { return /\.js$/.test(f) && f[0] !== '_'; }).sort();
    if (files) {
        files.forEach(function (f) { if (names.indexOf(f) < 0) { throw new Error((r3 ? 'cases/r3/' : 'cases/') + ' 에 없는 파일: ' + f); } });
        names = names.filter(function (f) { return files.indexOf(f) >= 0; });
    }
    names.forEach(function (f) {
        require(path.join(dir, f)).forEach(function (tc) {
            if (seen[tc.id]) { throw new Error('시험 이름이 겹친다: ' + tc.id + ' (' + seen[tc.id] + ', ' + f + ')'); }
            seen[tc.id] = f;
            tc.file = f;
            all.push(tc);
        });
    });
    return all;
}

function decision_of(id) {
    for (var i = 0; i < DECISIONS.length; i++) { if (DECISIONS[i].match.test(id)) { return DECISIONS[i].reason; } }
    return null;
}

function profile_entry(id) {
    for (var i = 0; i < PROFILE.length; i++) { if (PROFILE[i].id === id) { return PROFILE[i]; } }
    return null;
}

function pics_off(entry) {
    if (!entry) { return null; }
    var off = entry.pics.filter(function (p) {
        if (!(p in PICS)) { throw new Error('pics.js 에 없는 PICS: ' + p + ' (' + entry.id + ')'); }
        return PICS[p] !== true;
    });
    return off.length ? off.join(' and ') + ' = false' : null;
}

function coverage(cases, r3) {
    var profile = r3 ? RELEASE3 : PROFILE;
    var have = {};
    cases.forEach(function (c) { have[c.id] = c; });
    var rows = { done: [], na: [], skip: [], todo: [] };
    profile.forEach(function (e) {
        var off = pics_off(e), dec = decision_of(e.id);
        if (off) { rows.na.push(e.id + '  (' + off + ')'); }
        else if (dec) { rows.skip.push(e.id + '  (' + dec + ')'); }
        else if (have[e.id]) { rows.done.push(e.id); }
        else { rows.todo.push(e.id); }
    });
    var extra = cases.filter(function (c) { return !profile.some(function (e) { return e.id === c.id; }); }).map(function (c) { return c.id; });
    console.log((r3 ? 'Release 3 시험 ' : 'IN 프로파일 ') + profile.length + '건');
    console.log('  옮김       ' + rows.done.length);
    console.log('  n/a(PICS)  ' + rows.na.length);
    console.log('  skip(결정) ' + rows.skip.length);
    console.log('  남음       ' + rows.todo.length);
    var groups = {};
    rows.todo.forEach(function (id) {
        var seg = id.replace(/^TC_CSE_/, '').split('_');
        var g = /^\d+$/.test(seg[1] || '') ? seg[0] : seg[0] + '_' + seg[1];
        groups[g] = (groups[g] || 0) + 1;
    });
    console.log('\n남은 것(묶음별): ' + Object.keys(groups).sort().map(function (g) { return g + ' ' + groups[g]; }).join(' · '));
    if (rows.na.length) { console.log('\nn/a:\n  ' + rows.na.join('\n  ')); }
    if (rows.skip.length) { console.log('\nskip:\n  ' + rows.skip.join('\n  ')); }
    if (extra.length) { console.log('\n프로파일에 없는 시험(이름 확인): ' + extra.join(' ')); }
}

function diff(a_file, b_file) {
    var a = JSON.parse(fs.readFileSync(a_file, 'utf8')), b = JSON.parse(fs.readFileSync(b_file, 'utf8'));
    var av = {}; a.results.forEach(function (r) { av[r.id] = r; });
    var n = 0;
    b.results.forEach(function (r) {
        var o = av[r.id];
        if (!o) { console.log('새      ' + r.id + '  ' + r.verdict); n++; return; }
        if (o.verdict !== r.verdict) { console.log('바뀜    ' + r.id + '  ' + o.verdict + ' → ' + r.verdict + (r.reason ? '  ' + r.reason : '')); n++; }
    });
    a.results.forEach(function (r) { if (!b.results.some(function (x) { return x.id === r.id; })) { console.log('빠짐    ' + r.id); n++; } });
    console.log(n ? n + '건 다름' : '같다');
}

async function discover(cfg) {
    var r = await client.send(cfg.base, { op: 'retrieve', to: cfg.cseName, fr: cfg.su, rqi: 'ats-discover', rvi: cfg.rvi }, cfg.timeout);
    if (r.rsc !== 2000 || !r.pc || !r.pc['m2m:cb']) {
        throw new Error('CSEBase 를 읽지 못했다(' + cfg.base + '/' + cfg.cseName + '): ' + (r.rsc || r.error) + ' ' + (r.text || '').slice(0, 120));
    }
    var cb = r.pc['m2m:cb'];
    cfg.cseRi = cb.ri;
    cfg.cseId = cb.csi;
    cfg.srv = cb.srv;
}

function git_head() {
    try { return cp.execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return null; }
}

async function main() {
    var o = parse_args(process.argv.slice(2));
    if (o.diff) { return diff(o.diff[0], o.diff[1]); }
    var cases = load_cases(o.file ? o.file.split(',') : undefined, o.r3);
    if (o.coverage) { return coverage(o.file ? load_cases(undefined, o.r3) : cases, o.r3); }
    if (o.names.length) {
        var res = o.names.map(function (n) { return new RegExp(n); });
        cases = cases.filter(function (c) { return res.some(function (re) { return re.test(c.id); }); });
    }
    if (o.list) { cases.forEach(function (c) { console.log(c.id + '  ' + c.file); }); return; }

    var conf = read_conf();
    var cfg = {
        base: o.base || 'http://127.0.0.1:' + (conf.csebaseport || '7579'),
        cseName: o.cb || conf.cseBase || 'Mobius',
        spId: o.spi || conf.spId || '//keti.re.kr',
        su: process.env.ATS_SUPERUSER || conf.superUser || 'Sponde',
        rvi: '3',
        timeout: 10000,
        notify_ms: Number(o.notify_ms || 3000),
        pics: PICS
    };
    await discover(cfg);
    var receiver = new Receiver({ port: Number(o.recv_port || 3041), host: '0.0.0.0', public_host: o.recv_host || '127.0.0.1' });
    await receiver.start();
    var env = { cfg: cfg, receiver: receiver, run_id: Date.now().toString(36).slice(-5), seq: 0 };
    console.log('IUT ' + cfg.base + '  CSEBase ' + cfg.cseName + ' (ri ' + cfg.cseRi + ', csi ' + cfg.cseId + ', srv ' + JSON.stringify(cfg.srv) + ')  SP-ID ' + cfg.spId +
        '  수신기 ' + receiver.url('') + '  시험 ' + cases.length + '건');

    var results = [];
    for (var i = 0; i < cases.length; i++) {
        var tc = cases[i];
        var t0 = Date.now();
        var r = { id: tc.id, verdict: 'pass', reason: '' };
        var entry = profile_entry(tc.id);
        var off = pics_off(entry), dec = decision_of(tc.id);
        var t = null;
        if (off) { r.verdict = 'n/a'; r.reason = off; }
        else if (dec) { r.verdict = 'skip'; r.reason = dec; }
        else {
            t = new TS.Tester(env, tc);
            try { await tc.run(t); }
            catch (e) {
                if (e instanceof TS.Fail) { r.verdict = 'fail'; r.reason = e.message; }
                else if (e instanceof TS.Inconc) { r.verdict = 'inconc'; r.reason = e.message; }
                else { r.verdict = 'error'; r.reason = (e && e.stack) ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e); }
            }
            if (!o.keep) {
                var notes = await t.cleanup();
                if (notes.length) { r.cleanup = notes; }
            }
            r.steps = t.steps;
        }
        r.ms = Date.now() - t0;
        results.push(r);
        console.log(r.verdict.toUpperCase().padEnd(7) + tc.id.padEnd(40) + String(r.ms).padStart(6) + 'ms' + (r.reason ? '  ' + r.reason : '') +
            (r.cleanup ? '  [뒷정리 남음: ' + r.cleanup.join(', ') + ']' : ''));
        if (o.verbose && t) {
            t.steps.forEach(function (s) { console.log('         ' + s.req + '  fr=' + s.fr + '  → ' + (s.rsc || s.status || s.error) + '  ' + s.ms + 'ms'); });
        }
    }
    await receiver.stop();

    var count = {};
    results.forEach(function (r) { count[r.verdict] = (count[r.verdict] || 0) + 1; });
    console.log('\n' + Object.keys(count).map(function (k) { return k + ' ' + count[k]; }).join(' · '));
    if (o.out) {
        fs.writeFileSync(o.out, JSON.stringify({
            at: new Date().toISOString(), commit: git_head(), base: cfg.base,
            iut: { cseName: cfg.cseName, cseRi: cfg.cseRi, cseId: cfg.cseId, spId: cfg.spId, srv: cfg.srv }, results: results
        }, null, 1) + '\n');
        console.log('결과 ' + o.out);
    }
    if (count.fail || count.error) { process.exitCode = 1; }
}

if (require.main === module) {
    main().catch(function (e) { console.error(e && e.stack || e); process.exit(2); });
}

module.exports = { load_cases: load_cases, decision_of: decision_of, pics_off: pics_off, profile_entry: profile_entry };
