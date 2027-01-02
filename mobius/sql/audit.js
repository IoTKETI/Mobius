// audit — 합계 · 구독 끝점 · lookup 에만 남은 cin · 구독 도달성 감사(관리 콘솔).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');
var not_trashed = require('./common').not_trashed;      // 이 파일의 질의는 모두 휴지통에 든 것을 뺀다

// 구독 도달성 감사(audit_subscriptions)가 nu 와 poa 를 읽는다.
var poa_util = require('../poa');

// req(ty=17) 관련 질의는 전부 걷어냈다 — insert_req / update_req / delete_req.
//
// req 는 논블로킹 요청의 임시 기록이었는데, 논블로킹을 지원하지 않게 되면서
// 만드는 경로가 사라졌다. 기존 배포에 남은 행과 테이블은
// migrations/003-drop-req-table.js 가 한 번에 정리한다.

exports.select_sum_cbs = function (connection, callback) {
    // 집계 컬럼 이름(sum(cbs))이 응답에 그대로 나가므로 빌더 대신 raw 로 SQL 을 유지한다.
    facade.run(facade.raw('select sum(cbs) from cnt where ' + not_trashed('ri')), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

exports.select_sum_ae = function (connection, callback) {
    // 집계 컬럼 이름(count(*))이 응답에 그대로 나가므로 빌더 대신 raw 로 SQL 을 유지한다.
    facade.run(facade.raw('select count(*) from ae where ' + not_trashed('ri')), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

/* ─── 구독 엔드포인트 롤업 (관리 콘솔) ───────────────────────────────
 *
 * 구독을 nu 의 scheme://host[:port] 로 묶어 센다. 읽기만 한다.
 * 배포(2026-08-30 실측): 구독 3,463건, 고유 nu 202개, 상위 3개가 57%.
 * 목록을 그대로 보여 주면 못 읽으므로 묶음이 첫 화면이다.
 *
 * 전역 스캔이 아니다 — ri 키셋 배치로 전진하고 scanCap 에서 멈춘다.
 * 판정(broken/suspect)은 여기서 하지 않는다. audit_subscriptions 가 그 기준의
 * 단일 진실원이고, 호출자가 그 결과를 severityOf(ri) 로 넘긴다.
 */
var SUB_ROLLUP_BATCH = 500;

/** nu 하나 → 엔드포인트 문자열. URL 이 아니면(ID 형) '(ID 형)'. */
function sub_endpoint_of(nu) {
    try {
        var u = new URL(String(nu));
        return u.protocol + '//' + u.host;
    }
    catch (e) { return '(ID 형)'; }
}

exports.select_sub_endpoint_rollup = function (connection, opts, callback) {
    var o = opts || {};
    var cap = parseInt(o.scanCap, 10) || 20000;
    var limit = parseInt(o.limit, 10) || 100;
    var severityOf = (typeof o.severityOf === 'function') ? o.severityOf : function () { return null; };
    var groups = {};
    var scanned = 0;

    function finish(next, capped) {
        var list = Object.keys(groups).map(function (k) { return groups[k]; })
            .sort(function (a, b) { return b.total - a.total || (a.endpoint < b.endpoint ? -1 : 1); });
        callback(null, {
            endpoints: list.slice(0, limit),
            endpointsTruncated: list.length > limit,
            scanned: scanned,
            capped: !!capped,
            next: capped ? next : null
        });
    }

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'nu').where('ri', '>', cursor).whereRaw(not_trashed('ri'))
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                rows.forEach(function (r) {
                    scanned++;
                    var sev = severityOf(r.ri);
                    (parse_json_array(r.nu) || []).forEach(function (nu) {
                        var ep = sub_endpoint_of(nu);
                        var g = groups[ep] || (groups[ep] = { endpoint: ep, total: 0, broken: 0, suspect: 0, sample: [] });
                        g.total++;
                        if (sev === 'broken') { g.broken++; }
                        else if (sev === 'suspect') { g.suspect++; }
                        if (g.sample.length < 5 && g.sample.indexOf(r.ri) < 0) { g.sample.push(r.ri); }
                    });
                });
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return finish(null, false); }
                if (scanned >= cap) { return finish(last, true); }
                step(last);
            });
    }
    step((o.after === undefined || o.after === null) ? '' : String(o.after));
};

/** 한 엔드포인트의 구독 표본. 같은 배치 스캔이고 상한 안에서 limit 까지 모은다. */
exports.select_subs_by_endpoint = function (connection, opts, callback) {
    var o = opts || {};
    var endpoint = String(o.endpoint || '');
    var limit = parseInt(o.limit, 10) || 200;
    var cap = parseInt(o.scanCap, 10) || 20000;
    var out = [];
    var scanned = 0;

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'pi', 'nu', 'enc', 'cr').where('ri', '>', cursor).whereRaw(not_trashed('ri'))
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                var more = false;
                for (var i = 0; i < rows.length; i++) {
                    scanned++;
                    var nus = parse_json_array(rows[i].nu) || [];
                    var hit = nus.some(function (nu) { return sub_endpoint_of(nu) === endpoint; });
                    if (!hit) { continue; }
                    if (out.length >= limit) { more = true; break; }
                    out.push({ ri: rows[i].ri, pi: rows[i].pi, nu: nus, enc: rows[i].enc, cr: rows[i].cr });
                }
                if (more) { return callback(null, { rows: out, more: true, scanned: scanned, capped: false }); }
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return callback(null, { rows: out, more: false, scanned: scanned, capped: false }); }
                if (scanned >= cap) { return callback(null, { rows: out, more: true, scanned: scanned, capped: true }); }
                step(last);
            });
    }
    step('');
};

/* ─── lookup 에만 남은 CIN (인수인계 §6) ──────────────────────────────
 *
 * cin 테이블에는 없는데 lookup 에 ty=4 로 남은 행. 규모를 모른다(전수 카운트가
 * 배포에서 532초) — 그래서 세지 않고 표본만 뽑는다. 원인이 밝혀지지 않아 삭제는
 * 사람이 결정한다.
 *
 * select_orphan_page 와 같은 꼴이다: ri 키셋으로 전진하고 배치마다 cin 존재를
 * 리터럴 whereIn 으로 확인한다(조인은 콜레이션이 달라 인덱스를 못 탄다).
 */
exports.select_lookup_only_cin_page = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit > 0 ? o.limit : 50;
    var cap = o.scanCap > 0 ? o.scanCap : 200000;
    var BATCH = 1000;
    var out = [];
    var scanned = 0;

    // ty 필터는 **SQL 에 넣지 않는다.** `where ty = '4' and ri > ? order by ri` 는 인덱스가
    // 둘(ri 의 PRIMARY · idx_lookup_ty)이고, 옵티마이저가 ty 쪽을 고르면 — 로컬 1,944행에서
    // 실제로 골랐다(tools/explain-check.js, 2026-09-07) — 배포에서는 ty=4 가 표의 99% 라
    // 조각마다 수천만 행을 읽고 정렬한다. ri 범위만 남기면 계획이 PRIMARY 범위 하나로 고정된다.
    // 걸러 내는 비-CIN 행은 1% 라 조각 예산 낭비가 아니다.
    function step(cursor) {
        facade.run(facade.k('lookup').select('ri', 'pi', 'rn', 'ct', 'ty').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                if (rows.length === 0) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                scanned += rows.length;
                var cins = rows.filter(function (r) { return String(r.ty) === '4'; });
                var ris = cins.map(function (r) { return r.ri; });
                var after = function (hollow) {
                    var more = false;
                    for (var i = 0; i < hollow.length; i++) {
                        if (out.length >= limit) { more = true; break; }
                        out.push({ ri: hollow[i].ri, pi: hollow[i].pi, rn: hollow[i].rn, ct: hollow[i].ct });
                    }
                    var last = rows[rows.length - 1].ri;
                    if (more) { return callback(null, { rows: out, more: true, nextRi: out[out.length - 1].ri, scanned: scanned, scanCapped: false }); }
                    if (rows.length < BATCH) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                    if (scanned >= cap) { return callback(null, { rows: out, more: true, nextRi: last, scanned: scanned, scanCapped: true }); }
                    step(last);
                };
                if (ris.length === 0) { return after([]); }   // 이 조각에 CIN 이 없다 — cin 표를 묻지 않는다
                facade.run(facade.k('cin').select('ri').whereIn('ri', ris), connection, function (err2, present) {
                    if (err2) { return callback(err2, present); }
                    var have = Object.create(null);
                    (present || []).forEach(function (p) { have[p.ri] = true; });
                    var hollow = cins.filter(function (r) { return !have[r.ri]; });
                    if (!hollow.length) { return after([]); }
                    // 지운 컨테이너의 것은 뺀다 — cin 은 옮기지 않아 원래 경로에 남아 있다(mobius/trash.js)
                    _this.select_trash_owned(connection, hollow.map(function (r) { return r.pi; }), function (err3, owned) {
                        if (err3) { return callback(err3, owned); }
                        after(hollow.filter(function (r) { return !owned[r.pi]; }));
                    });
                });
            });
    }
    step((o.afterRi === undefined || o.afterRi === null) ? '' : String(o.afterRi));
};

/**
 * 이 ri 의 `cin` 행이 있는가. 관리 콘솔이 "내용이 없는 데이터" 를 지우기 직전에 쓴다 —
 * 목록은 몇 분 전 것일 수 있고, 그사이 내용이 되살아났다면 그것은 정상 데이터라 지우면 안 된다.
 * PRIMARY(ri,pi) 와 ri_UNIQUE 가 있어 단건 조회다.
 */
exports.select_cin_by_ri = function (connection, ri, callback) {
    facade.run(facade.k('cin').select('ri').where({ ri: ri }).limit(1), connection, callback);
};

/* ─── 구독 도달성 감사 ────────────────────────────────────────────────
 *
 * "구독은 잔뜩 있는데 받을 놈이 사라진" 상태를 찾는다. 읽기만 한다.
 *
 * 알림 경로(sgn.js)는 이 판정을 이미 매번 하고 있다 — 다만 로그로만 남기고
 * 버린다. 그리고 알림이 실제로 발생해야(= 부모에 CIN 이 들어와야) 드러난다.
 * 여기서는 같은 판정을 **전송 시도 없이, 오프라인으로** 재현한다.
 * 그래서 관리 UI 가 알림을 기다리지 않고 목록을 만들 수 있다.
 *
 * ── 하지 않는 것
 *
 * et 가 과거인 구독을 "보낼 수 없는 구독" 으로 분류하지 않는다.
 * et 는 이 코드의 런타임 어디에서도 강제되지 않는다 — 만료 스윕은 주기 실행이
 * 없고, 알림 경로에도 리소스 조회 경로에도 et 비교가 없다.
 * 즉 et 가 지난 구독의 대다수는 **지금 이 순간 정상적으로 알림을 보내고 있다.**
 * 배포 표본에서 et 의 약 81% 가 이미 과거이므로, 이것을 삭제 후보로 올리면
 * 목록이 통째로 오염된다. 만료는 select_expired_resources 가 따로 다룬다.
 *
 * ── subl 은 보지 않는다
 *
 * 한때 부모의 subl 사본이 발송 목록이었고 신뢰할 수 없었다(구독을 동시에 만들면
 * 조용히 사라졌다 — 실측 12개 중 11개). 2026-09-05 부터 발송도 이 감사와 같은
 * 원천 lookup(ty=23) + sub 를 읽는다(select_subs_by_pi). 사본은 더 없다.
 */

// 판정 사유. 관리 UI 가 그룹으로 묶어 보여 줄 수 있게 코드로 준다.
var SUB_AUDIT_REASON = {
    NO_SUB_ROW:    'no_sub_row',      // lookup 에는 ty=23 인데 sub 행이 없다
    NU_EMPTY:      'nu_empty',        // nu 가 비었거나 읽을 수 없다
    NU_UNRESOLVED: 'nu_unresolved',   // ID 형식인데 그 리소스가 없다 <- 받을 놈이 사라짐
    NU_NO_POA:     'nu_no_poa',       // 리소스는 있는데 보낼 주소가 없다
    NU_BAD_SCHEME: 'nu_bad_scheme',   // http/https/coap/ws/mqtt 가 아니다
    MQTT_TOPIC_UNREGISTERED: 'mqtt_topic_unregistered'  // 토픽의 AE-ID 가 등록돼 있지 않다
};
exports.SUB_AUDIT_REASON = SUB_AUDIT_REASON;

/**
 * 사유의 확신 등급.
 *
 *   broken   그 자체로 보낼 수 없다. 근거가 DB 안에서 닫힌다.
 *   suspect  못 보낼 가능성이 높지만 DB 만으로는 단정할 수 없다.
 *            **삭제 후보로 바로 올리면 안 된다.**
 *
 * 관리 UI 가 이 둘을 섞으면 멀쩡한 구독을 지우게 된다.
 */
var SUB_AUDIT_SEVERITY = {
    no_sub_row:               'broken',
    nu_empty:                 'broken',
    nu_unresolved:            'broken',
    nu_no_poa:                'broken',
    nu_bad_scheme:            'broken',
    // MQTT 토픽을 AE 로 등록하지 않고 듣기만 하는 클라이언트가 있을 수 있다.
    // 배포 표본에서 mobmon_* 같은 이름이 그렇게 보인다. 등록이 없다는 것은
    // 강한 신호지만 증거는 아니다 — MQTT 3.1.1 에는 구독자 존재를 발신자가
    // 알 방법이 없다.
    mqtt_topic_unregistered:  'suspect'
};
exports.SUB_AUDIT_SEVERITY = SUB_AUDIT_SEVERITY;

var SUB_AUDIT_BATCH = 500;
var SUB_AUDIT_CAP = 20000;
var SUB_AUDIT_MAX_FINDINGS = 2000;
var SUB_NU_SCHEMES = ['http:', 'https:', 'coap:', 'ws:', 'mqtt:'];

function parse_json_array(raw) {
    if (Array.isArray(raw)) { return raw; }
    if (raw === null || raw === undefined || raw === '') { return []; }
    try {
        var v = JSON.parse(raw);
        return Array.isArray(v) ? v : null;
    }
    catch (e) { return null; }
}

/**
 * 알림을 보낼 수 없는 구독을 찾는다. DB 쓰기 0.
 *
 * @param opts { batch, scanCap, maxFindings, after, targets }
 *        after 는 앞선 호출의 result.next 를 **그대로** 넘긴다.
 * @returns callback(null, {
 *            findings: [{ ri, pi, nu, reason, severity, detail }],
 *            findingsTruncated, scanned, capped, byReason, bySeverity, next })
 *          next 가 null 이면 다 훑은 것이다.
 *
 * severity 는 SUB_AUDIT_SEVERITY 가 정한다 — broken / suspect 두 값이다.
 * **삭제 후보에는 broken 만 올린다.** 위 표의 주석을 읽을 것.
 * 이 계약을 읽는 쪽(관리 콘솔)이 자체 기준을 만들면 코어와 콘솔이 서로 다른
 * 기준으로 "지워도 되는 구독" 을 말하게 된다.
 */
exports.audit_subscriptions = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};

    var batch = Math.min(Math.max(parseInt(o.batch, 10) || SUB_AUDIT_BATCH, 1), 5000);
    var cap = parseInt(o.scanCap, 10) || SUB_AUDIT_CAP;
    var maxFindings = parseInt(o.maxFindings, 10) || SUB_AUDIT_MAX_FINDINGS;
    var after = (o.after === undefined || o.after === null) ? '' : String(o.after);

    // targets: 이 리소스들을 가리키는 구독만 보고한다.
    //
    // 관리 UI 가 AE 를 지우기 전에 "이걸 지우면 누구의 알림이 끊기는가" 를
    // 물을 때 쓴다. 지금 삭제 다이얼로그는 자손만 경고하고, 그 AE 를 nu 로
    // 가리키는 남의 구독은 말하지 않는다.
    //
    // 배포의 nu 는 100% URL 형식이라 ID 매칭만으로는 아무것도 안 잡힌다.
    // mqtt 토픽의 AE-ID(mqtt://host/<AE-ID>)까지 봐야 한다.
    var targets = null;
    if (Array.isArray(o.targets) && o.targets.length > 0) {
        targets = {};
        o.targets.forEach(function (t) {
            var s = String(t);
            targets[s] = true;
            // 구조화 경로로 줘도, ID 로 줘도 걸리게 한다.
            var tail = s.split('/').filter(Boolean).pop();
            if (tail) { targets[tail] = true; }
        });
    }

    // 이 발견이 targets 에 걸리는가. targets 가 없으면 전부 통과.
    function inTargets(hit) {
        if (targets === null) { return true; }
        for (var i = 0; i < hit.length; i++) {
            if (hit[i] && targets[hit[i]]) { return true; }
        }
        return false;
    }

    var findings = [];
    var byReason = {};
    var bySeverity = {};
    var scanned = 0;
    var truncated = false;

    // hit: 이 발견이 가리키는 대상 후보들(구조화 경로 / AE-ID 등).
    //      targets 필터가 이것으로 판정한다.
    function note(ri, pi, nu, reason, detail, hit) {
        if (!inTargets(hit || [])) { return; }
        var sev = SUB_AUDIT_SEVERITY[reason] || 'broken';
        byReason[reason] = (byReason[reason] || 0) + 1;
        bySeverity[sev] = (bySeverity[sev] || 0) + 1;
        if (findings.length >= maxFindings) { truncated = true; return; }
        findings.push({ ri: ri, pi: pi, nu: nu, reason: reason,
                        severity: sev, detail: detail || '' });
    }

    function done(next, capped) {
        callback(null, {
            findings: findings,
            findingsTruncated: truncated,
            scanned: scanned,
            capped: !!capped,
            byReason: byReason,
            // broken 과 suspect 를 갈라서 준다. 관리 UI 가 섞으면
            // 멀쩡한 구독을 지우게 된다.
            bySeverity: bySeverity,
            // 상한에 걸렸을 때만 이어보기 커서를 준다. 조용히 자르지 않는다.
            next: capped ? next : null
        });
    }

    // ID 형식 nu 를 절대 경로와 첫 조각으로 나눈다.
    //
    // sgn.js 의 get_nu_arr 과 **정확히 같은 방식**이라야 판정이 갈리지 않는다.
    // 해석은 두 단계다 — 첫 조각(sri)으로 그 리소스의 ri 를 찾고, 그것으로
    // 경로 앞부분을 치환한 뒤 전체 경로로 대상을 찾는다.
    // 한 단계만 하면 첫 조각(대개 CSEBase 이름)을 대상으로 착각한다.
    function split_id_nu(nu) {
        var s = String(nu);
        s = s.replace(usespid + usecseid + '/', '/');
        s = s.replace(usecseid + '/', '/');
        if (s.charAt(0) !== '/') { s = '/' + s; }
        var parts = s.split('/');
        return { abs: s, head: (parts[1] || '').split('?')[0] };
    }

    function classify(found, pending, next) {
        pending.forEach(function (p) {
            var target = found[p.target_path];
            if (!target) {
                // **여기가 "받을 놈이 사라진" 구독이다.**
                // AE 가 등록을 해제하면 그 AE 를 nu 로 가진 구독이 전부 여기 걸린다.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_UNRESOLVED, '대상: ' + p.target_path,
                     [p.target_path, p.head]);
                return;
            }
            if (!POA_TABLE[String(target.ty)]) {
                // AE/CSEBase/remoteCSE 가 아니면 poa 자체가 없는 타입이다.
                // 컨테이너를 nu 로 적어 둔 것 같은 설정 실수가 여기 걸린다.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA,
                     '대상 ty=' + target.ty + ' 는 poa 를 갖지 않는다');
                return;
            }
            var poa = poa_util.parse(target.poa, '[audit] ' + target.ri);
            if (poa === null || poa.length === 0) {
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA, '대상: ' + target.ri,
                     [target.ri, target.sri]);
            }
        });
        next();
    }

    // mqtt nu 에서 sgn_man 이 토픽에 쓰는 AE-ID 를 뽑는다.
    //
    // sgn_man.request_noti_mqtt 와 **같은 방식**이라야 판정이 갈리지 않는다:
    //   var aeid = url.parse(nu).pathname.replace('/', '').split('?')[0];
    // 첫 슬래시 하나만 뗀다. 그래서 'UMACAIR/KETI_3D_LTE' 처럼 슬래시가 남는
    // 값도 그대로 AE-ID 자리에 들어간다 — 실제로 배포에 그런 값이 있다.
    function mqtt_topic_id(parsed) {
        if (!parsed.pathname) { return ''; }
        return parsed.pathname.replace('/', '').split('?')[0];
    }

    // 토픽의 AE-ID 들이 실제 등록된 AE 인지 한 번에 확인한다.
    function resolve_aeids(wantAei, pendingMqtt, next) {
        var keys = Object.keys(wantAei);
        if (keys.length === 0) { return next(); }

        // ae.aei 는 UNIQUE 인덱스가 있다(mobiusdb.sql 의 aei_UNIQUE).
        facade.run(facade.k('ae').select('aei').whereIn('aei', keys),
            connection, function (err, rows) {
                if (err) { return callback(true, rows); }

                var known = {};
                (rows || []).forEach(function (r) { known[r.aei] = true; });

                pendingMqtt.forEach(function (p) {
                    if (known[p.topic]) { return; }
                    note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.MQTT_TOPIC_UNREGISTERED,
                         '토픽 ' + p.topic + ' 로 등록된 AE 가 없다', [p.topic]);
                });
                next();
            });
    }

    // 대상을 두 단계로, 페이지 단위 배치로 확인한다.
    // 구독마다 따로 조회하면 구독 수만큼 왕복이 된다.
    //
    // poa 는 lookup 에 없다. 타입별 테이블(ae/cb/csr)에 있으므로
    // select_resource_from_url 과 같이 한 단계 더 읽는다.
    function resolve_targets(want, pending, next) {
        var heads = Object.keys(want);
        if (heads.length === 0) { return next(); }

        // 1단계: 첫 조각(sri)으로 그 리소스의 ri 를 찾는다.
        facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', heads),
            connection, function (err, head_rows) {
                if (err) { return callback(true, head_rows); }

                var head_ri = {};
                (head_rows || []).forEach(function (r) { head_ri[r.sri] = r.ri; });

                // 2단계: 치환한 전체 경로로 대상을 찾는다.
                // 첫 조각을 못 찾으면 경로를 그대로 쓴다 — sgn.js 와 같다.
                var paths = {};
                pending.forEach(function (p) {
                    var hr = head_ri[p.head];
                    p.target_path = hr ? p.abs.replace('/' + p.head, hr) : p.abs;
                    p.target_path = p.target_path.split('?')[0];
                    paths[p.target_path] = true;
                });

                var keys = Object.keys(paths);
                if (keys.length === 0) { return next(); }

                facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('ri', keys),
                    connection, function (err2, rows) {
                        if (err2) { return callback(true, rows); }

                        var found = {};
                        (rows || []).forEach(function (r) { found[r.ri] = r; });

                        // ri 로 못 찾으면 sri 로도 본다 —
                        // select_resource_from_url 이 둘 다 보기 때문이다.
                        var miss = keys.filter(function (k) { return !found[k]; });
                        if (miss.length === 0) { return fetch_poa(found, pending, next); }

                        facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('sri', miss),
                            connection, function (err3, rows2) {
                                if (err3) { return callback(true, rows2); }
                                (rows2 || []).forEach(function (r) { found[r.sri] = r; });
                                fetch_poa(found, pending, next);
                            });
                    });
            });
    }

    // poa 를 가진 타입은 ae(2) / cb(5) / csr(16) 뿐이다.
    // 그 밖의 타입이 nu 대상이면 보낼 주소가 없는 것이다.
    var POA_TABLE = { '2': 'ae', '5': 'cb', '16': 'csr' };

    function fetch_poa(found, pending, next) {
        var byTable = {};
        Object.keys(found).forEach(function (k) {
            var t = POA_TABLE[String(found[k].ty)];
            if (!t) { return; }              // poa 가 없는 타입 — classify 가 처리한다
            if (!byTable[t]) { byTable[t] = []; }
            byTable[t].push(found[k].ri);
        });

        var tables = Object.keys(byTable);
        if (tables.length === 0) { return classify(found, pending, next); }

        var poa_by_ri = {};
        var at = 0;
        (function step() {
            if (at >= tables.length) {
                Object.keys(found).forEach(function (k) {
                    found[k].poa = poa_by_ri[found[k].ri];
                });
                return classify(found, pending, next);
            }
            var t = tables[at++];
            facade.run(facade.k(t).select('ri', 'poa').whereIn('ri', byTable[t]),
                connection, function (err, rows) {
                    if (err) { return callback(true, rows); }
                    (rows || []).forEach(function (r) { poa_by_ri[r.ri] = r.poa; });
                    step();
                });
        })();
    }

    function scan(cursor) {
        // ty 등치라 idx_lookup_ty 를 탄다. 선행 와일드카드 LIKE 나
        // 전역 COUNT(*) 는 5,740만 행에서 풀스캔이라 쓰지 않는다.
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'rn', 'ct', 'lt', 'et')
            .where({ ty: 23 })
            .andWhere('ri', '>', cursor)
            .whereRaw(not_trashed('ri'))
            .orderBy('ri', 'asc')
            .limit(batch);

        function advance(last_ri) {
            if (scanned >= cap) { return done(last_ri, true); }
            setImmediate(scan, last_ri);
        }

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(true, rows); }
            if (!rows || rows.length === 0) { return done(null, false); }

            scanned += rows.length;
            // 커서는 **반환된 마지막 행**이다. 계산해서 만들면 한 칸씩 어긋난다.
            var last = rows[rows.length - 1].ri;
            var ri_list = rows.map(function (r) { return r.ri; });
            var by_ri = {};
            rows.forEach(function (r) { by_ri[r.ri] = r; });

            // sub 는 PK 가 ri 라 whereIn 이 인덱스를 탄다.
            facade.run(facade.k('sub').select('ri', 'nu').whereIn('ri', ri_list),
                connection, function (err2, subs) {
                    if (err2) { return callback(true, subs); }

                    var have = {};
                    (subs || []).forEach(function (s) { have[s.ri] = s; });

                    // 이 페이지에서 확인해야 할 것을 모은다.
                    // 구독마다 따로 조회하면 구독 수만큼 왕복이 된다.
                    var want = {};          // ID 형식 nu 의 첫 조각
                    var pending = [];
                    var wantAei = {};       // mqtt 토픽의 AE-ID
                    var pendingMqtt = [];

                    ri_list.forEach(function (ri) {
                        var row = by_ri[ri];
                        var s = have[ri];
                        if (!s) {
                            // FK ON DELETE CASCADE 라 정상적으로는 생기지 않는다.
                            // 생겼다면 그 자체가 보고할 일이다.
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NO_SUB_ROW, 'sub 행이 없다');
                            return;
                        }
                        var nu_arr = parse_json_array(s.nu);
                        if (nu_arr === null) {
                            note(ri, row.pi, String(s.nu), SUB_AUDIT_REASON.NU_EMPTY, 'nu 를 읽을 수 없다');
                            return;
                        }
                        if (nu_arr.length === 0) {
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NU_EMPTY, 'nu 가 비어 있다');
                            return;
                        }
                        nu_arr.forEach(function (nu) {
                            var parsed = poa_util.parse_url(String(nu));
                            if (parsed === null) {
                                note(ri, row.pi, String(nu), SUB_AUDIT_REASON.NU_EMPTY, 'nu 를 주소로 읽을 수 없다');
                                return;
                            }
                            if (parsed.protocol === null) {
                                // ID 형식이다. 대상 리소스를 확인해야 한다.
                                var split = split_id_nu(nu);
                                if (split.head === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY, 'nu 형식을 읽을 수 없다');
                                    return;
                                }
                                want[split.head] = true;
                                pending.push({ ri: ri, pi: row.pi, nu: nu,
                                               head: split.head, abs: split.abs });
                                return;
                            }
                            if (parsed.protocol === 'mqtt:') {
                                // MQTT 는 발송 결과로 판정할 수 없다 — QoS0 라
                                // 브로커 도달조차 모르고, MQTT 3.1.1 에 구독자
                                // 존재를 발신자에게 알릴 수단이 없다.
                                //
                                // 대신 DB 로 한 가지는 볼 수 있다. sgn_man 은
                                // nu 의 경로 첫 조각을 AE-ID 로 삼아
                                // /oneM2M/req/<cseid>/<AE-ID>/<bodytype> 로 publish 한다.
                                // 그 AE-ID 가 등록돼 있지 않으면 아무도 안 들을
                                // 가능성이 높다.
                                //
                                // **단정은 아니다.** AE 로 등록하지 않고 토픽만
                                // 듣는 클라이언트가 있을 수 있어 suspect 로 둔다.
                                // 배포 실측: 3,452건 중 1,028건(29.8%)이 여기 걸리고,
                                // mobmon_* 같은 이름은 모니터링 도구로 보인다.
                                var topic = mqtt_topic_id(parsed);
                                if (topic === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY,
                                         'mqtt nu 에 토픽이 없다');
                                    return;
                                }
                                wantAei[topic] = true;
                                pendingMqtt.push({ ri: ri, pi: row.pi, nu: nu, topic: topic });
                                return;
                            }
                            if (SUB_NU_SCHEMES.indexOf(parsed.protocol) < 0) {
                                note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_BAD_SCHEME, parsed.protocol);
                            }
                            // URL 형식은 여기서 도달성을 알 수 없다.
                            // 그건 알림 결과 신호([noti] 로그)가 답한다.
                        });
                    });

                    // ID 형식 확인 -> mqtt 토픽 확인 -> 다음 페이지
                    function afterIds() {
                        if (pendingMqtt.length === 0) { return advance(last); }
                        resolve_aeids(wantAei, pendingMqtt, function () { advance(last); });
                    }
                    if (pending.length === 0) { return afterIds(); }
                    resolve_targets(want, pending, afterIds);
                });
        });
    }

    scan(after);
};
