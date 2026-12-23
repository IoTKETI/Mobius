'use strict';
/**
 * Mobius(CSE)로 나가는 oneM2M HTTP 클라이언트.
 *
 * 콘솔의 **쓰기는 전부 이 파일을 지난다.** DB 를 직접 고치지 않는 이유:
 *
 *   - 구독 알림. 삭제는 부모에 걸린 구독(sgn.check 4)과 지운 리소스·자손에 걸린
 *     구독(sgn.check_deleted)에 알리고, 구독을 지우면 그 구독에 sud 가 나간다(128).
 *   - 하위 트리. 루트 행을 지운 뒤 자손 삭제가 배경 작업으로 이어진다
 *     (resource.js 의 delete_descendants_background).
 *   - 부모 카운터. CIN 삭제는 부모 CNT 의 st 를 올리고, 카운터 트리거(026)가 없는
 *     서버에서는 cni/cbs 도 앱이 되돌린다. 보이는 CIN 을 지우기 전에 한도 밖 CIN 을
 *     먼저 지운다(cin_window.purge).
 *   - 입구 검사와 이력. et 형식과 ACP pv/pvs 를 검사하고, ACP·acpi 변경을
 *     acp_audit 에 남긴다(resource.js 의 record_acp_change).
 *
 * 이 전부가 앱 레이어에 있다. 재구현하지 않고 그대로 쓴다.
 */

var http = require('http');

var DEFAULT_TIMEOUT_MS = 30000;

/**
 * 응답 본문 상한. 코어 `mobius/body.js` 의 `read()` 가 전역이 없을 때 쓰는
 * 기본값과 **같은 수**로 맞춰 둔다.
 *
 * 언젠가 `read()` 로 갈아탈 때 동작이 달라지지 않게 하려는 것이다. 콘솔은
 * `global.max_body_bytes` 를 세팅하지 않으므로 그쪽도 이 값으로 떨어진다.
 *
 * 상한 자체가 필요한 이유는 따로 있다. 상대가 끝없이 보내면 `buf` 가 끝없이
 * 자란다. 상대가 localhost 의 Mobius 라 확률은 낮지만, 끊긴 응답을 고치면서
 * 배운 것이 **"평소엔 아무 증상이 없다"** 는 쪽이 제일 비싸다는 것이었다.
 */
var MAX_BODY_BYTES = 10 * 1024 * 1024;

// 요청 줄에 그대로 실을 수 있는 경로 — 출력 가능한 ASCII(0x21~0x7e)만이고 '#' 은 없다.
function wire_ok(path) {
    return typeof path === 'string' && /^\/[\x21-\x7e]*$/.test(path) && path.indexOf('#') < 0;
}

// lookup.sri 에 유일 인덱스가 있는가 — 기동 때 detect_sri_unique 가 한 번 정한다. 모르면(묻기 전 · 묻다 실패) 없다고 본다.
// 7579 의 '/<sri>' 는 sri 가 같은 행 중 첫 행에 닿으므로, sri 가 겹칠 수 있는 DB(019 를 적용하지 않은 MySQL)에서
// 그 주소로 고치거나 지우면 다른 리소스가 바뀔 수 있다.
var sri_unique = false;

exports.set_sri_unique = function (v) { sri_unique = (v === true); };

// 기동 때 부른다(server.js · 시험 helper). callback(err, 정한 값) — 실패해도 값은 false 로 정해 두고 오류만 올린다.
exports.detect_sri_unique = function (db, conn, callback) {
    db.uniqueColumn(conn, 'lookup', 'sri', function (err, yes) {
        sri_unique = (!err && yes === true);
        callback(err ? (yes || err) : null, sri_unique);
    });
};

// '/<sri>' 의 sri 자리에 오면 7579 가 리소스로 읽지 않는 낱말 — '-' · '~' · '_' 는 주소 표기로, la · latest · ol · oldest 는
// 마지막 조각의 가상 리소스로, fopt 는 팬아웃 조각으로 읽는다(app.js 의 get_target_url).
var NOT_SRI = ['-', '~', '_', 'la', 'latest', 'ol', 'oldest', 'fopt'];

/**
 * 7579 로 보낼 대상의 주소 — 구조 경로(ri)를 그대로 쓸 수 있으면 그것을, 아니면 그 행의 sri 로 만든 비구조 주소('/<sri>')를,
 * 둘 다 안 되면 null 을 준다. 구조 경로는 한글 같은 ASCII 밖의 글자와 '?' · '#' · '%' 가 있으면 쓰지 못한다:
 * 앞 둘은 http.request 가 던지고, '?' · '#' 은 쿼리·조각으로 잘려 다른 리소스에 가고, 7579 는 '%' 를 풀지 않아 404 다.
 * sri 는 lookup.sri 가 유일할 때(sri_unique)만, 빗금·'?'·'#'·'%' 가 없는 인쇄 가능한 ASCII 이고 NOT_SRI 와 CSEBase 이름이
 * 아닐 때만 쓴다(7579 의 get_target_url 은 '/<id>' 의 첫 조각을 sri 로 읽는다).
 */
function address(ri, sri) {
    function plain(s) { return typeof s === 'string' && /^[\x21-\x7e]+$/.test(s) && !/[?#%]/.test(s); }
    if (plain(ri) && ri.charAt(0) === '/') { return ri; }
    if (sri_unique && plain(sri) && sri.indexOf('/') < 0 && NOT_SRI.indexOf(sri) < 0 && sri !== (global.usecsebase || 'Mobius')) {
        return '/' + sri;
    }
    return null;
}

/**
 * @param opts.host / opts.port  Mobius 주소
 * @param opts.origin            X-M2M-Origin. ACP 를 통과할 수 있어야 한다.
 * @param opts.rvi               X-M2M-RVI (기본 '2a')
 * @param opts.timeoutMs
 */
function Client(opts) {
    this.host = opts.host || 'localhost';
    this.port = opts.port;
    this.origin = opts.origin;
    this.rvi = opts.rvi || '2a';
    this.timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    this.seq = 0;
}

Client.prototype._ri = function () {
    this.seq++;
    return 'adm-' + Date.now().toString(36) + '-' + this.seq;
};

/**
 * 한 건 요청한다. **예외를 던지지 않는다** — 실패도 결과의 한 종류다.
 * 일괄 작업에서 한 건의 실패가 나머지를 멈추면 안 된다.
 *
 * @param opts.origin   이 요청만 X-M2M-Origin 을 이 값으로 보낸다(없으면 생성자의 origin).
 *                      사용자 경로가 소유 AE 의 aei 로 보낼 때 쓴다 — routes_me_write.as_owner 만 넣는다.
 * @param opts.headers  기본 헤더를 덮어쓴다. 종합 테스트가 케이스마다 X-M2M-Origin
 *                      을 바꾸고, 헤더 누락 케이스는 빈 문자열이 아니라 undefined 로
 *                      지운다(값이 undefined 인 키는 헤더에서 뺀다).
 * @returns callback({ ok, status, rsc, body, error, elapsedMs })
 *   rsc 는 Mobius 가 돌려주는 문자열 그대로다('2002', '4004' 등).
 *   서버 콘솔 로그와 대조할 수 있어야 하므로 재해석하지 않는다.
 *   elapsedMs 는 요청을 보낸 시점부터 결과가 확정될 때까지(타임아웃 포함)다.
 */
Client.prototype.request = function (method, path, body, callback, opts) {
    var self = this;
    var payload = body ? JSON.stringify(body.content) : null;
    var extra = (opts && opts.headers) || {};

    var headers = {
        'X-M2M-RI': this._ri(),
        'X-M2M-Origin': (opts && opts.origin) || this.origin,
        'X-M2M-RVI': this.rvi,
        'Accept': 'application/json'
    };
    if (payload) {
        headers['Content-Type'] = 'application/json' + (body.ty ? ';ty=' + body.ty : '');
        headers['Content-Length'] = Buffer.byteLength(payload);
    }
    Object.keys(extra).forEach(function (k) {
        if (extra[k] === undefined) { delete headers[k]; }
        else { headers[k] = extra[k]; }
    });

    var t0 = process.hrtime.bigint();
    var settled = false;
    function settle(result) {
        if (settled) { return; }
        settled = true;
        result.elapsedMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
        callback(result);
    }

    // 보낼 수 없는 경로는 요청을 만들기 전에 끝낸다 — 출력 가능한 ASCII 밖의 글자가 있으면 http.request 가 동기로 던지고,
    // 이 함수는 DB 콜백 안에서 불려 그 예외가 관리 프로세스를 끝낸다. 경로를 sri 로 바꾸는 일은 부르는 쪽이 한다(address).
    if (!wire_ok(path)) {
        return settle({ ok: false, status: 0, rsc: null, error: '보낼 수 없는 경로다(주소에 쓸 수 없는 글자)' });
    }
    var req;
    try {
        req = open();
    } catch (e) {
        return settle({ ok: false, status: 0, rsc: null, error: (e && e.message) || String(e) });
    }
    try {
        if (payload) { req.write(payload); }
        req.end();
    } catch (e2) {
        try { req.destroy(); } catch (e3) { /* 이미 닫혔을 수 있다 */ }
        settle({ ok: false, status: 0, rsc: null, error: (e2 && e2.message) || String(e2) });
    }

    // http.request 를 만들고 응답·타임아웃·오류 처리를 단다. 만들다 던지면 위에서 잡는다.
    function open() {
    var req = http.request({
        host: self.host, port: self.port, method: method,
        path: path, headers: headers
    }, function (res) {
        var buf = '';
        var size = 0;
        res.setEncoding('utf8');
        res.on('data', function (c) {
            if (settled) { return; }
            size += Buffer.byteLength(c);
            if (size > MAX_BODY_BYTES) {
                buf = '';
                // **먼저 결과를 확정하고 나서 끊는다.** res.destroy() 는
                // 'aborted' 를 동기로 뿜는다. 끊고 나서 settle 하면 아래 cut()
                // 이 먼저 이겨 "끊겼다" 가 나가고 상한 초과가 묻힌다 —
                // 실측으로 그렇게 나왔다(31ms 만에 aborted).
                //
                // 사유가 묻히면 관리자가 엉뚱한 데를 본다. 끊긴 것은 망의 문제고
                // 상한 초과는 우리가 건 한도다. 조치가 다르다.
                settle({
                    ok: false, status: res.statusCode,
                    rsc: res.headers['x-m2m-rsc'] || null,
                    error: '응답 본문이 상한을 넘었다 (' + MAX_BODY_BYTES + ' 바이트)'
                });
                // 우리가 보낸 요청의 답이고 상대에게 돌려줄 응답이 없으므로
                // 스트림을 끊어도 된다.
                try { res.destroy(); } catch (e) { /* 이미 닫혔을 수 있다 */ }
                return;
            }
            buf += c;
        });
        res.on('end', function () {
            var parsed = null;
            if (buf) { try { parsed = JSON.parse(buf); } catch (e) { parsed = buf; } }
            settle({
                ok: res.statusCode >= 200 && res.statusCode < 300,
                status: res.statusCode,
                rsc: res.headers['x-m2m-rsc'] || null,
                body: parsed
            });
        });

        // 본문이 중간에 끊기면 'end' 가 오지 않는다. 그리고 그 에러는 req 가
        // 아니라 **res 로 온다** — 여기서 받지 않으면 콜백이 영영 안 불린다.
        //
        // req.setTimeout 도 구해 주지 못한다. 소켓이 이미 파괴돼 타이머가
        // 울리지 않는다. 실측으로 확인했다(test/admin-cse-truncated.test.js):
        // Content-Length 를 약속하고 절반만 보내거나 chunked 를 종료 청크
        // 없이 끊으면, 고치기 전에는 5초를 기다려도 콜백이 없었다.
        //
        // 그 대가가 큰 이유는 jobs.js 다. 작업 엔진은 콜백이 **두 번** 오는
        // 것은 막지만 **안 오는 것**은 막지 못한다. running 이 안 줄어
        // pump() 가 다시 돌지 않고 작업이 영영 'running' 으로 남는다.
        // 작업은 한 번에 하나라 그 뒤의 일괄 작업이 전부 409 로 막힌다.
        function cut(reason) {
            // 타임아웃과 같은 성격이다 — "실패" 가 아니라 **모름**이다.
            // 서버가 삭제를 끝냈는지는 여기서 알 수 없다. 다만 상태줄은
            // 이미 받았으므로 그건 버리지 않고 같이 돌려준다.
            var rsc = res.headers['x-m2m-rsc'] || null;
            settle({
                ok: false,
                status: res.statusCode,
                rsc: rsc,
                error: '응답 본문이 중간에 끊겼다 (' + reason + '). 서버는 ' +
                       res.statusCode + (rsc ? '/' + rsc : '') +
                       ' 까지 답했으나 처리가 끝났는지는 알 수 없다'
            });
        }
        res.on('aborted', function () { cut('aborted'); });
        res.on('error', function (e) { cut(e.message || String(e)); });
    });

    req.setTimeout(self.timeoutMs, function () {
        // 끊되 결과는 남긴다. 타임아웃은 "실패" 가 아니라 "모름" 이다 —
        // 서버가 삭제를 끝냈는지 아닌지 여기서는 알 수 없다.
        req.destroy();
        settle({ ok: false, status: 0, rsc: null, error: 'timeout after ' + self.timeoutMs + 'ms' });
    });

    req.on('error', function (e) {
        settle({ ok: false, status: 0, rsc: null, error: e.message || String(e) });
    });
    return req;
    }
};

/** 리소스 하나 삭제. */
Client.prototype.remove = function (ri, callback, opts) {
    this.request('DELETE', ri, null, callback, opts);
};

/** 리소스 하나 조회. 실행 직전 프리플라이트에 쓴다. */
Client.prototype.retrieve = function (ri, callback, opts) {
    this.request('GET', ri, null, callback, opts);
};

/**
 * 속성 몇 개를 바꾼다. 리소스 타입마다 루트 이름이 달라 호출자가 넘겨야 한다
 * (예: 'm2m:ae', 'm2m:cnt', 'm2m:acp').
 *
 * oneM2M UPDATE 는 **보낸 속성만** 바꾼다. 통째로 덮어쓰지 않으므로 pv 만
 * 보내면 pvs 는 그대로 남는다.
 */
Client.prototype.update = function (ri, rootName, attrs, callback, opts) {
    var content = {};
    content[rootName] = attrs;
    this.request('PUT', ri, { content: content }, callback, opts);
};

/** et 를 바꾼다. */
Client.prototype.setExpiry = function (ri, rootName, et, callback, opts) {
    this.update(ri, rootName, { et: et }, callback, opts);
};

/**
 * 자식 리소스를 만든다. ty 는 Content-Type 의 ;ty= 로 나간다 — Mobius 는 그것으로
 * 타입을 정한다(mobius/type_resolver.js).
 */
Client.prototype.create = function (parentPath, ty, rootName, attrs, callback, opts) {
    var content = {};
    content[rootName] = attrs;
    this.request('POST', parentPath, { content: content, ty: ty }, callback, opts);
};

exports.Client = Client;
exports.address = address;
exports.wire_ok = wire_ok;
