'use strict';
/**
 * 부팅 기록 — log/mobius-boot.jsonl
 *
 * 기동할 때 실제로 전역에 심은 conf 값을 한 줄 남긴다. CLI(tools/mobius-conf.js)가
 * 파일 값과 이 기록을 대조해 "적용됨 / 재기동 대기" 를 낸다. apply:'runtime' 인
 * 키도 재기동해야 반영되므로(코어는 파일을 기동 때 한 번만 읽는다) 이 대조가
 * 없으면 관리자는 저장한 값이 도는지 알 수 없다.
 *
 *   {"role":"master","pid":…,"at":…,"supervised":…,"cap":…,"workers":…,"confPath":…,"conf":{…}}
 *   {"role":"worker","pid":…,"at":…,"supervised":…,"conf":{…}}
 *   {"role":"capped","at":…,"pid":…}
 *
 * **마스터가 비우고 전원이 append 한다.** 파일은 항상 "지금 이 판" 만 담는다.
 * 그래서 mobius.js 의 포트 시험 바인드가 이보다 **앞**이어야 한다 — 순서를
 * 뒤집으면 중복 실행된 인스턴스가 살아 있는 서버의 기록을 비우고 종료한다.
 *
 * **상한과 capped.** 재포크 루프(포트 충돌 등)에서 초당 24줄씩 자라면 하루
 * 수백 MB 다. 마스터가 cap 을 정해 기록하고, 워커는 append 전에 줄 수를 센다.
 * 상한에 처음 닿은 프로세스만 끝에 capped 한 줄을 덧붙인다 — 파일을 대체하지
 * 않는다(마스터 줄이 사라지면 값 대조가 전 키에서 불가능해진다). capped 줄이 곧
 * CLI 의 "좀비 의심" 신호다.
 *
 * **기록 실패는 기동을 막지 않는다.** 디렉터리 생성·줄 수 세기·append 를 전부
 * try/catch 로 감싸고 사유만 남긴 뒤 정상 반환한다. log/ 가 있으되 쓸 수 없는
 * 배포는 지금도 뜬다 — 이 파일이 새 회귀를 들이면 안 된다.
 *
 * **비밀 키는 뺀다.** 받은 객체를 conf_schema 로 훑어 secret:true 를 거른다 —
 * 목록을 들지 않으므로 새 비밀 키가 생겨도 자동으로 빠진다.
 *
 * **콘솔의 기록은 옆 파일(log/mobius-console.json)이다.** 콘솔 키는 관리 프로세스만 읽어 마스터 줄에 없다. 관리
 * 프로세스가 듣기 시작할 때마다 자기가 쓰는 값과 접속할 주소를 덮어쓰고, read() 가 console 로 낸다. 이 파일에 줄로
 * 더하지 않는 것은 관리 프로세스가 되살아날 때마다 줄이 늘어 위의 상한을 먹기 때문이다. 마스터 pid 와 시각이 지금
 * 마스터의 것과 맞지 않으면 지난 판의 것이라 버린다.
 *
 * supervised 는 process.env.pm_id 유무다 — pm2 일 때만 참이다. systemd·docker 로
 * 띄우면 감독자가 있어도 거짓이므로 CLI 는 "pm2 로 뜬 것이 아니다" 까지만 말한다.
 */
var fs = require('fs');
var os = require('os');
var path = require('path');
var conf_write = require('./conf_write');

var ROOT = path.join(__dirname, '..');
var DEFAULT_FILE = path.join(ROOT, 'log', 'mobius-boot.jsonl');

// 부팅 기록과 같은 폴더의 콘솔 기록
function console_file(file) { return path.join(path.dirname(file), 'mobius-console.json'); }

// 워커 하나가 정상 기동에 쓰는 줄은 하나다. 워커당 3줄이면 되살아남 두 번까지는
// 자연스럽고 그 이상은 재포크 루프다. 최소 16 은 코어가 아주 적은 장비에서
// 한두 번의 되살아남이 곧 capped 로 찍히지 않게 한다.
var LINES_PER_WORKER = 3;
var MIN_CAP = 16;

function cap_for(workers) {
    return Math.max(MIN_CAP, 1 + workers * LINES_PER_WORKER);
}

function strip_secrets(applied, schema) {
    var out = {};
    Object.keys(applied || {}).forEach(function (k) {
        var s = schema.get(k);
        if (s && s.secret === true) { return; }
        out[k] = applied[k];
    });
    return out;
}

function parse_lines(text) {
    var out = { master: null, workers: [], capped: null, lines: 0, broken: 0 };
    text.split('\n').forEach(function (l) {
        if (l.trim() === '') { return; }
        out.lines++;
        var o;
        try { o = JSON.parse(l); } catch (e) { out.broken++; return; }
        if (!o || typeof o !== 'object') { out.broken++; return; }
        if (o.role === 'master') { out.master = o; }
        else if (o.role === 'worker') { out.workers.push(o); }
        else if (o.role === 'capped') { out.capped = out.capped || o; }
        else { out.broken++; }
    });
    return out;
}

// 지금 마스터가 띄운 관리 프로세스의 기록. 없거나 깨졌거나 지난 판의 것이면 null.
function read_console(file, master) {
    var o;
    try { o = JSON.parse(fs.readFileSync(console_file(file), 'utf8')); }
    catch (e) { return null; }
    if (!o || typeof o !== 'object' || !o.conf || !Array.isArray(o.urls)) { return null; }
    if (!master || o.master !== master.pid || !(o.at >= master.at)) { return null; }
    return o;
}

/**
 * 읽는다. 파일이 없으면 null. 깨진 줄은 broken 에 세고 버린다. console 은 관리 프로세스의 기록이나 null 이다.
 */
exports.read = function (file) {
    file = file || DEFAULT_FILE;
    var text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (e) { return null; }
    var out = parse_lines(text);
    out.console = read_console(file, out.master);
    return out;
};

/**
 * 관리 프로세스가 듣기 시작한 뒤 부른다. 던지지 않는다. 썼으면 true.
 *
 *   rec    { conf: { 콘솔 키: 쓰는 값 }, listen: '주소:포트', urls: [접속할 주소] }
 *   opts   file(부팅 기록의 경로) · master(마스터 pid) · pid · schema · now
 */
exports.write_console = function (rec, opts) {
    opts = opts || {};
    try {
        var file = console_file(opts.file || DEFAULT_FILE);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        conf_write.writeAtomic(file, {
            master: opts.master || process.ppid, pid: opts.pid || process.pid,
            at: (opts.now || new Date()).toISOString(),
            listen: rec.listen, urls: rec.urls,
            conf: strip_secrets(rec.conf, opts.schema || require('./conf_schema'))
        });
        return true;
    }
    catch (e) {
        console.error('[boot_record] 콘솔 기록 실패: ' + ((e && e.message) || e) + ' — 콘솔은 계속 뜬다');
        return false;
    }
};

/**
 * 쓴다. 던지지 않는다. 썼으면 true.
 *
 *   applied   conf_load 가 돌려준 { conf 키: 심은 값 }
 *   opts      file · role · pid · workers · supervised · confPath · schema · now (전부 선택)
 */
exports.write = function (applied, opts) {
    opts = opts || {};
    var file = opts.file || DEFAULT_FILE;
    var role = opts.role || (require('cluster').isPrimary ? 'master' : 'worker');
    var schema = opts.schema || require('./conf_schema');
    var workers = (typeof opts.workers === 'number') ? opts.workers : os.cpus().length;
    var pid = opts.pid || process.pid;
    var supervised = (opts.supervised !== undefined) ? !!opts.supervised : !!process.env.pm_id;
    var now = (opts.now || new Date()).toISOString();

    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });

        if (role === 'master') {
            var head = {
                role: 'master', pid: pid, at: now, supervised: supervised,
                cap: cap_for(workers), workers: workers,
                confPath: opts.confPath || null,
                conf: strip_secrets(applied, schema)
            };
            // 마스터가 비운다. 지난 판의 줄은 전부 사라진다.
            fs.writeFileSync(file, JSON.stringify(head) + '\n', 'utf8');
            return true;
        }

        var cur = parse_lines(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
        if (cur.capped) { return false; }                       // 이미 상한이다 — 아무도 더 쓰지 않는다
        var cap = (cur.master && typeof cur.master.cap === 'number') ? cur.master.cap : cap_for(workers);
        if (cur.lines >= cap) {
            // 상한에 처음 닿은 프로세스. 자기 줄 대신 capped 를 **끝에** 덧붙인다.
            fs.appendFileSync(file, JSON.stringify({ role: 'capped', at: now, pid: pid }) + '\n', 'utf8');
            return false;
        }
        var line = { role: 'worker', pid: pid, at: now, supervised: supervised, conf: strip_secrets(applied, schema) };
        fs.appendFileSync(file, JSON.stringify(line) + '\n', 'utf8');
        return true;
    }
    catch (e) {
        console.error('[boot_record] 기록 실패: ' + ((e && e.message) || e) + ' — 기동은 계속한다');
        return false;
    }
};

exports.DEFAULT_FILE = DEFAULT_FILE;
exports.capFor = cap_for;
