'use strict';
/**
 * 팬아웃(fanOutPoint) 멤버 요청 — 상한 있는 병렬. 남은 일 §5.2 (2026-09-05).
 *
 * ── 왜 따로 파일인가
 *   fopt.js 는 resource.js 를 통해 sgn_man 까지 끌어와 require 만으로 MQTT 클라이언트가
 *   열린다. 여기는 DB 와 전역을 모른다 — body · outbound_headers · outbound · once 만
 *   쓴다. 그래서 시험이 실물 HTTP 멤버 서버로 돈다(test/fopt-parallel.test.js).
 *
 * ── 옛 모양과 무엇이 다른가
 *   fopt_member 가 멤버 하나의 응답을 받은 뒤 다음 멤버로 가는 직렬 재귀였다. 멤버마다
 *   arm(기본 10초)이 새로 시작해 최악 대기가 N x 10초였다. 지금은 동시에 MAX_INFLIGHT 개를
 *   띄우고 하나가 끝나면 다음을 띄운다 — 최악 ceil(N / MAX_INFLIGHT) x 10초.
 *
 *   멤버마다 하던 get_ri_sri 조회는 없다. fopt.check 가 목록을 앞에서 한 번(whereIn)에 푼다.
 *
 * ── 응답 모양은 그대로
 *   결과를 멤버 순서 배열에 받아 두었다가 전부 끝난 뒤 agr 에 mid 순서로 넣는다. 완료
 *   순서가 뒤바뀌어도 응답 본문의 키 순서는 직렬일 때와 같다 — 골든이 그것을 본다.
 *
 * ── 실패 방침은 그대로
 *   멤버 하나의 타임아웃 · 비JSON · 연결 실패는 그 멤버만 빠진다. 경로를 모르는 원격 CSE
 *   멤버는 요청 없이 건너뛴다. 멤버 하나의 실패가 그룹 전체를 막지 않는다.
 */
var url = require('url');
var http = require('http');

var body = require('./body');
var outbound_headers = require('./outbound_headers');
var outbound = require('./outbound');
var once = require('./once');

// 동시에 나가는 멤버 요청 상한. 멤버는 대개 이 CSE 자신(localhost)이라 동시 N 개가 곧
// 이 클러스터의 워커 N 개 · DB 커넥션 N 개다 — 요청 하나가 그 이상 잡지 못하게 한다.
// 배포 실측(2026-09-05): 그룹 5개, 최대 멤버 4 — 전부 이 값 아래라 완전 병렬이다.
// mnm 밖에 멤버 수 상한이 없으므로 1,000개짜리 그룹이 생겨도 8 개씩 간다.
// conf 키로 빼지 않았다 — 조정할 근거(큰 그룹의 실측)가 생기면 그때 뺀다.
var MAX_INFLIGHT = 8;

/**
 * ri 목록을 보낼 곳으로 푼다.
 *
 *   이 CSE 의 리소스   → { ri, hostname: 'localhost', port: self.port }
 *   아는 원격 CSE     → csr 의 poa(cse_poa) 에서 hostname · port
 *   모르는 원격 CSE   → { ri, hostname: null, port: null }  — run 이 요청 없이 건너뛴다
 *
 * @param {string[]} ri_list   내부형으로 접고 sri 를 푼 뒤의 목록
 * @param {object}   cse_poa   update_route 가 채운 { cse명: poa URL }
 * @param {object}   self      { cb: usecsebase, port: usecsebaseport }
 */
exports.route = function (ri_list, cse_poa, self) {
    return ri_list.map(function (ri) {
        var target_cb = ri.split('/')[1];
        if (target_cb == self.cb) {
            return { ri: ri, hostname: 'localhost', port: self.port };
        }
        if (cse_poa[target_cb]) {
            var u = url.parse(cse_poa[target_cb]);
            return { ri: ri, hostname: u.hostname, port: u.port };
        }
        return { ri: ri, hostname: null, port: null };
    });
};

function check_body(res, res_body, callback) {
    var retrieve_Obj = {};

    // 멤버가 준 응답 본문이다. JSON 이 아닐 수 있다 — 앞단 프록시의 HTML
    // 오류 페이지, 잘린 응답 등. 여기는 res.on('end') 안이라
    // 던지면 잡을 곳이 없어 uncaught exception 이 되고 워커가 죽는다.
    //
    // 빈 본문은 "내용 없음" 이다 — 실패가 아니다. 삭제의 rcn 기본값이 0(본문 없음, TS-0004 7.3.3.12)이라
    // 멤버는 2002 를 본문 없이 답한다. 그것을 빼면 집계가 비어 그룹 전체가 404-5 였다(멤버는 지워졌는데).
    // pc 없이 넣는다(ATS GMG_001_DEL · 005_DEL 이 pc 없는 2002 둘을 본다). test/fopt-parallel.test.js
    var result;
    var empty = (String(res_body).trim() === '');
    try {
        result = empty ? undefined : JSON.parse(res_body);
    }
    catch (e) {
        console.error('[fopt check_body] 멤버 응답이 JSON 이 아니다 (' + res.req.path + '): ' + e.message);
        callback('0');
        return '0';
    }

    if(res.req.path.charAt(0) == '/') {
        retrieve_Obj.fr = res.req.path.replace('/', '');
    }
    else {
        retrieve_Obj.fr = res.req.path;
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-rsc')) {
        // m2m:rsp 의 rsc 는 정수다(m2m:responseStatusCode) — 헤더 문자열을 그대로 두면 "2000" 으로 나갔다(ATS GMG_001·003)
        var rsc_num = parseInt(res.headers['x-m2m-rsc'], 10);
        retrieve_Obj.rsc = isNaN(rsc_num) ? res.headers['x-m2m-rsc'] : rsc_num;
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-ri')) {
        retrieve_Obj.rqi = res.headers['x-m2m-ri'];
    }

    if(Object.prototype.hasOwnProperty.call(res.headers, 'x-m2m-rvi')) {
        retrieve_Obj.rvi = res.headers['x-m2m-rvi'];
    }

    if (!empty) {
        retrieve_Obj.pc = result;
    }
    callback('1', retrieve_Obj);
    return '1';
}

/**
 * 멤버 경로에 붙일 접미 — 원 요청 URL 의 '/fopt' 뒤(하위 경로와 쿼리)에서 쿼리의 rt 만 뺀다.
 *
 * 멤버에게는 블로킹으로 묻는다. rt 를 처리하는 것은 그룹을 가진 이 CSE 다 — rt=2 면 멤버 응답을
 * 모아 이 CSE 가 알린다(TS-0004 7.4.14.2.5, app.js 의 run_fanout). rt=2 를 실어 보내면 멤버마다
 * 확인 응답(1002)을 내고 결과를 따로 알려, 집계에는 확인 응답만 담긴다. 나머지 쿼리는 글자
 * 그대로 둔다(다시 인코딩하지 않는다).
 *
 * '/fopt' 는 조각으로 찾는다(뒤가 '/' · '?' · 끝) — app.js 의 get_target_url 과 같은 규칙이다.
 * 글자로 찾으면 이름이 fopt 로 시작하는 그룹(/foptg/fopt/la)에서 'g/fopt/la' 를 접미로 냈다.
 */
var FOPT_SEGMENT = /\/fopt(?=[\/?]|$)/;
exports.member_suffix = function (request_url) {
    var s = String(request_url);
    var m = FOPT_SEGMENT.exec(s);
    var suffix = m ? s.slice(m.index + m[0].length) : '';
    var q = suffix.indexOf('?');
    if (q < 0) { return suffix; }
    var kept = suffix.slice(q + 1).split('&').filter(function (p) {
        return p !== '' && p.split('=')[0] !== 'rt';
    });
    return suffix.slice(0, q) + (kept.length ? '?' + kept.join('&') : '');
};

/**
 * 지나온 그룹 경로 — 순환을 끊는다(2026-12-18, test/fopt-cycle.test.js).
 *
 * 그룹의 mid 에 다른 그룹의 fanOutPoint 를 넣을 수 있고(TS-0001 10.2.7.2), A 가 B/fopt 를, B 가 A/fopt 를
 * 멤버로 가져도 생성·갱신은 막지 않는다. 그 상태의 팬아웃은 끝나지 않았다 — 로컬 실측 20초에 8,328건,
 * 클라이언트가 끊은 뒤에도 계속 늘었다.
 *
 * 팬아웃을 보내는 그룹이 자기까지의 경로를 멤버 요청에 싣고, 받는 그룹은 자기가 이미 있으면 409-7 로
 * 끊는다(app.js 의 run_fanout). 항목은 CSE-ID + 그룹의 구조 경로다 — 워커가 몇 개든, 원격 CSE 를 거쳐
 * 돌아오든 같은 그룹은 같은 값이라 상태를 저장하지 않아도 된다. 다이아몬드(두 길로 같은 그룹에 닿기)는
 * 길마다 경로가 달라 막지 않는다.
 *
 * oneM2M 헤더가 아니다. TS-0009 는 모르는 HTTP 헤더를 무시하라고 하므로 원격 CSE 에 실어도 해가 없다.
 * 다만 원격 CSE 가 자기 팬아웃 요청에 이 헤더를 옮기지 않으면, 그 CSE 를 거쳐 이 CSE 로 돌아온 요청에는
 * 경로가 없어 순환을 막지 못한다. 들어온 헤더를 그대로 옮기는 CSE(이 판 전의 Mobius 가 그렇다)를 거치면
 * 돌아왔을 때 끊긴다. 배포에는 원격 CSE(csr)가 없다(2026-12-18).
 *
 * 항목은 encodeURIComponent 로 싣는다. 이름에 한글이 있으면 Node 가 헤더 값을 거부해 http.request 가
 * 던지고(ERR_INVALID_CHAR), 쉼표가 있으면 항목이 갈라진다.
 */
var PATH_HEADER = 'x-mobius-fopt-path';

/**
 * 팬아웃 권한을 볼 ACP 목록 — 그룹의 macp, 없거나 비었으면 그룹의 acpi(TS-0004 7.4.14.2.1~4
 * "In the case the membersAccessControlPolicyIDs is not provided, the accessControlPolicyIDs of the parent
 * <group> resource shall be used", ATS GMG_003 · 004). 둘 다 비면 빈 목록이고 기본 정책이 정한다.
 * test/fopt-macp-fallback.test.js
 */
exports.members_acpi = function (grp) {
    if (Array.isArray(grp.macp) && grp.macp.length > 0) { return grp.macp; }
    return Array.isArray(grp.acpi) ? grp.acpi : [];
};

exports.format_path = function (ids) {
    return ids.map(encodeURIComponent).join(',');
};

// 깨진 항목(잘못된 % 인코딩)과 빈 항목은 건너뛴다 — 경로를 읽지 못해 순환을 못 보는 것은 그 항목 하나다.
exports.read_path = function (headers) {
    var v = headers[PATH_HEADER];
    if (Array.isArray(v)) { v = v.join(','); }
    if (typeof v !== 'string' || v === '') { return []; }
    var out = [];
    v.split(',').forEach(function (p) {
        p = p.trim();
        if (p === '') { return; }
        try { out.push(decodeURIComponent(p)); }
        catch (e) { /* 깨진 항목 */ }
    });
    return out;
};

// 멤버 하나에 요청을 보낸다. 콜백은 결과 객체({fr, rsc, rqi, rvi, pc}) 또는 제외면 null.
function request_to_member(request, target, callback) {
    // 이 콜백은 응답 경로(body.read)와 에러 경로(req.on('error')) 양쪽에서
    // 불릴 수 있다. 두 번 불리면 inflight 계수가 어긋나 다음 멤버가 두 개 나가거나
    // 최종 콜백이 두 번 나간다.
    callback = once(callback, 'fanout request_to_member ' + target.ri);

    var options = {
        hostname: target.hostname,
        port: target.port,
        path: target.ri + exports.member_suffix(request.url),
        method: request.method,
        // 클라이언트의 Accept 를 원격 멤버에게 그대로 묻지 않는다.
        // 규격을 지키는 상대가 그것을 존중해 XML 을 주면 check_body 의
        // JSON.parse 가 실패하고, 그 멤버는 로그 한 줄만 남기고 집계에서
        // **조용히 빠진다.** 받는 쪽은 멤버가 빠진 것을 알 수 없다.
        headers: outbound_headers(request.headers)
    };
    // X-M2M-RTU 는 원 요청의 결과를 받을 곳이다 — 멤버 요청은 블로킹이라 싣지 않는다(member_suffix).
    // 경로 헤더는 들어온 것을 넘기지 않고 run_fanout 이 정한 값(request.fopt_path)으로 바꾼다.
    Object.keys(options.headers).forEach(function (k) {
        var lk = k.toLowerCase();
        if (lk === 'x-m2m-rtu' || lk === PATH_HEADER) { delete options.headers[k]; }
    });
    if (Array.isArray(request.fopt_path) && request.fopt_path.length > 0) {
        options.headers[PATH_HEADER] = exports.format_path(request.fopt_path);
    }

    var req = http.request(options, function (res) {
        // 예전에는 여기서 `responseBody += chunk` 로 모았고, 바로 위의
        // `//res.setEncoding('utf8');` 는 **주석 처리되어 있었다.**
        // 그래서 조각마다 따로 디코드되어 멤버 응답의 한글이 깨졌다.
        //
        // 실측 재현 — 멤버가 보낸 con 이 "온도 25도, 습도 60%" 일 때:
        //     JSON.parse : 성공
        //     con        : "���도 25도, 습도 60%"
        //
        // **파싱이 성공한다**는 것이 고약하다. U+FFFD 는 JSON 문자열로 멀쩡하니
        // 에러가 나지 않고, 틀린 값이 그대로 집계(agr)에 들어간다.
        // 팬아웃 결과를 받는 쪽은 무엇이 틀렸는지 알 방법이 없다.
        body.read(res, function (err, responseBody) {
            if (err) {
                // 상한 초과·중간 끊김·스트림 오류. 멤버 하나의 실패가 그룹
                // 전체를 막지 않는다는 방침을 그대로 따른다.
                console.error('[fopt_member] 멤버 응답을 받지 못해 결과에서 제외한다: ' +
                              target.ri + ' — ' + err.message);
                callback(null);
                return;
            }
            check_body(res, responseBody, function (rsc, retrieve_Obj) {
                if (rsc == '1') {
                    callback(retrieve_Obj);
                    return;
                }
                // 예전에는 else 가 없었다. 멤버 응답을 파싱하지 못하면
                // 콜백이 사라져 팬아웃 사슬 전체가 멈추고, 요청은 매달린 채
                // DB 커넥션도 반납되지 않았다.
                // 이 멤버의 결과만 빼고 나머지 멤버로 계속 간다 — 에러 핸들러와
                // 같은 방침이다(멤버 하나의 실패가 그룹 전체를 막지 않는다).
                console.error('[fopt_member] 멤버 응답을 읽지 못해 결과에서 제외한다: ' + target.ri);
                callback(null);
            });
        });
    });

    // 응답이 오지 않으면 요청을 끊는다. 파기하면 아래 error 핸들러가 뒷정리를 한다.
    outbound.arm(req, 'fopt member');
    req.on('error', function (e) {
        if (e.message != 'read ECONNRESET') {
            console.log('[fopt_member] problem with request: ' + e.message);
        }

        callback(null);
    });

    req.write(request.body);
    req.end();
}

/**
 * 멤버 전부에 요청을 보내고 집계를 돌려준다.
 *
 * @param {object}   request   원 요청 — url(/fopt 뒤 접미) · method · headers · body 를 쓴다
 * @param {object[]} targets   route() 의 결과. 순서가 응답의 키 순서다
 * @param {function} callback  callback(agr) — { [fr]: {fr, rsc, rqi, rvi, pc} }, 실패 멤버는 없다
 */
exports.run = function (request, targets, callback) {
    callback = once(callback, 'fanout.run');

    var results = new Array(targets.length);   // 멤버 순서대로. 제외된 멤버는 null
    var next = 0;                               // 다음에 띄울 멤버
    var inflight = 0;                           // 지금 나가 있는 요청 수

    function finish() {
        var agr = {};
        for (var i = 0; i < results.length; i++) {
            if (results[i]) {
                agr[results[i].fr] = results[i];
            }
        }
        callback(agr);
    }

    function settle(i) {
        return function (retrieve_Obj) {
            results[i] = retrieve_Obj || null;
            inflight--;
            launch();
        };
    }

    function launch() {
        while (next < targets.length && inflight < MAX_INFLIGHT) {
            var i = next++;
            var target = targets[i];
            if (!target.hostname) {
                console.log('[fanout] 경로를 모르는 원격 CSE 멤버라 건너뛴다: ' + target.ri);
                results[i] = null;
                continue;
            }
            inflight++;
            var done = settle(i);
            try { request_to_member(request, target, done); }
            catch (e) {
                // Node 는 보낼 수 없는 요청에 그 자리에서 던진다 — 인코딩하지 않은 한글 이름의 멤버가 그렇다. 여기는 DB 콜백 안이라
                // 워커가 죽었다(2026-12-30). 다른 실패처럼 그 멤버만 뺀다. 바로 부르면 launch 가 자기 안에서 다시 돈다.
                console.error('[fopt_member] 요청을 보낼 수 없어 결과에서 제외한다: ' + target.ri + ' — ' + e.message);
                setImmediate(done, null);
            }
        }
        if (inflight === 0 && next >= targets.length) {
            finish();
        }
    }

    launch();
};

exports.MAX_INFLIGHT = MAX_INFLIGHT;
exports.PATH_HEADER = PATH_HEADER;
