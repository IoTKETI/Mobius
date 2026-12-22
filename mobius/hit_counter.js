'use strict';
/**
 * hit 집계를 워커 메모리에 모았다가 주기마다 한 번 쓴다 (성능 1단계, 2026-12-18).
 *
 * ── 왜
 *   count_hit 은 헤더 검증을 통과한 요청마다 커넥션을 하나 빌려 hit 표의 그날 행 하나를
 *   upsert 했다. 모든 요청이 **같은 행**을 고친다 — 워커 24개가 한 행의 잠금을 두고 줄을
 *   선다. 배포는 하루 약 40만 요청(2026-12-18 접근 로그, 10시간에 166,359줄)이라 그만큼의
 *   쓰기와 커넥션 대여가 이 한 행에 갔다.
 *   집계는 관리 콘솔의 하루 단위 숫자라 요청마다 쓸 까닭이 없다.
 *
 * ── 어떻게
 *   add(binding) 은 메모리의 (날짜, 바인딩) 칸을 1 올린다. 날짜는 **센 때**의 UTC 일자라
 *   자정을 넘겨 쓰여도 전날 행에 들어간다. flush 는 모인 것을 떼어 내 자기 커넥션 하나로
 *   날짜마다 상대 증분(set_hit_n, `http = http + ?`)을 쓴다 — 워커가 여럿이라 절대값을
 *   쓰면 안 된다. 쓰기에 실패하면 떼어 낸 몫을 다시 더해 다음 주기에 쓴다.
 *   워커당 FLUSH_MS 에 한 번이라 배포(워커 24)에서 쓰기는 초당 0.4번 이하다.
 *
 * ── 잃는 것
 *   워커가 죽거나 재기동되면 마지막 주기의 몫(최대 FLUSH_MS 동안 센 것)이 사라진다.
 *   배포 요청률(초당 약 5건)로 재기동 한 번에 수백 건, 하루의 0.1% 미만이다. 종료 때
 *   비우지 않는 것은 의도다 — 마지막 쓰기를 기다리면 종료 경로가 DB 에 묶인다.
 *
 * ── 경계 (콘솔 포털 §6.7)
 *   워커는 세고 보내기만 한다 — DB 에 쓰지 않는다. start_relay 가 60초마다 모인 몫을 떼어
 *   process.send 로 마스터에 보내고, 마스터가 add_rows 로 모아 start_relay 로 관리 프로세스에 넘기며,
 *   관리 프로세스(mobius/manage/hit_sink.js)가 받자마자 flush 로 set_hit_n 을 쓴다. 보내기가 실패하면
 *   (관리 프로세스가 다시 뜨는 중 등) 떼어 낸 몫을 되돌려 다음 주기에 다시 보낸다.
 *   flush 는 DB 접점을 deps({ getConnection, release, write })로 받는다 — DB 를 직접 모른다.
 *   클러스터를 끈 단일 프로세스만 start 로 자기가 직접 쓴다. 마스터는 요청을 처리하지 않아 셀 것이 없다.
 */

var FLUSH_MS = 60 * 1000;

var COLUMN = { H: 'http', M: 'mqtt', C: 'coap', W: 'ws' };

var pending = Object.create(null);   // 'YYYYMMDD' -> { http, mqtt, coap, ws }

function utc_day(now) {
    var d = now || new Date();
    var m = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return String(d.getUTCFullYear()) + (m < 10 ? '0' : '') + m + (day < 10 ? '0' : '') + day;
}

function slot(ct) {
    if (!pending[ct]) {
        pending[ct] = { http: 0, mqtt: 0, coap: 0, ws: 0 };
    }
    return pending[ct];
}

// 모르는 바인딩은 세지 않는다 — 예전 set_hit 도 그 요청에 0 을 더했다.
exports.add = function (binding, now) {
    var col = COLUMN[binding];
    if (!col) {
        return;
    }
    slot(utc_day(now))[col] += 1;
};

// 모인 것을 떼어 낸다. 0 뿐인 날짜는 뺀다.
function take() {
    var rows = [];
    Object.keys(pending).sort().forEach(function (ct) {
        var c = pending[ct];
        if (c.http || c.mqtt || c.coap || c.ws) {
            rows.push({ ct: ct, http: c.http, mqtt: c.mqtt, coap: c.coap, ws: c.ws });
        }
    });
    pending = Object.create(null);
    return rows;
}

function put_back(rows) {
    rows.forEach(function (r) {
        var c = slot(r.ct);
        c.http += r.http;
        c.mqtt += r.mqtt;
        c.coap += r.coap;
        c.ws += r.ws;
    });
}

/**
 * @param deps  { getConnection(cb(code, conn)), release(conn), write(conn, ct, http, mqtt, coap, ws, cb(err)) }
 * @param done  (선택) 쓴 행 수 · 다시 미룬 행 수를 받는다 — 시험용
 */
exports.flush = function (deps, done) {
    done = done || function () {};
    var rows = take();
    if (rows.length === 0) {
        done(0, 0);
        return;
    }
    deps.getConnection(function (code, connection) {
        if (code !== '200') {
            put_back(rows);
            done(0, rows.length);
            return;
        }
        var written = 0;
        var failed = [];
        (function next(i) {
            if (i >= rows.length) {
                deps.release(connection);
                put_back(failed);
                done(written, failed.length);
                return;
            }
            var r = rows[i];
            deps.write(connection, r.ct, r.http, r.mqtt, r.coap, r.ws, function (err) {
                if (err) { failed.push(r); }
                else { written++; }
                next(i + 1);
            });
        })(0);
    });
};

// 워커 → 마스터 → 관리 프로세스로 가는 IPC 메시지 종류
var HIT_MSG = 'mobius:hit';

function is_count(n) {
    return typeof n === 'number' && isFinite(n) && n >= 0 && Math.floor(n) === n;
}

// 다른 프로세스에서 온 행을 메모리에 더한다. ct 가 8자리 숫자가 아니거나 수가 0 이상 정수가 아닌 행은 버린다.
exports.add_rows = function (rows) {
    if (!Array.isArray(rows)) {
        return;
    }
    put_back(rows.filter(function (r) {
        return r && typeof r.ct === 'string' && /^\d{8}$/.test(r.ct) &&
            is_count(r.http) && is_count(r.mqtt) && is_count(r.coap) && is_count(r.ws);
    }));
};

/**
 * 모인 것을 떼어 send(rows, cb(err)) 로 넘긴다. err 면 되돌린다. 셀 것이 없으면 send 를 부르지 않는다.
 * @param done  (선택) 보낸 행 수 · 되돌린 행 수 — 시험용
 */
exports.relay = function (send, done) {
    done = done || function () {};
    var rows = take();
    if (rows.length === 0) {
        done(0, 0);
        return;
    }
    var once = false;
    send(rows, function (err) {
        if (once) { return; }
        once = true;
        if (err) {
            put_back(rows);
            done(0, rows.length);
            return;
        }
        done(rows.length, 0);
    });
};

exports.start_relay = function (send) {
    var timer = setInterval(function () { exports.relay(send); }, FLUSH_MS);
    if (timer.unref) { timer.unref(); }
    return timer;
};

exports.HIT_MSG = HIT_MSG;

exports.start = function (deps) {
    var timer = setInterval(function () { exports.flush(deps); }, FLUSH_MS);
    if (timer.unref) { timer.unref(); }
    return timer;
};

exports.FLUSH_MS = FLUSH_MS;
exports.pending = function () { return JSON.parse(JSON.stringify(pending)); };
