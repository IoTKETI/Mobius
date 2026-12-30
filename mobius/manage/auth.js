'use strict';
// 콘솔 인증의 순수 부품 — 접속 종류 판정 · 세션 장부 · 시도 제한. DB 도 express 도 모른다.
//
// 관리 프로세스는 기본으로 127.0.0.1 에서만 듣고, 바깥에서는 nginx 가 HTTPS 로 받아 넘긴다.
// 그래서 "누가 어디서 왔는가" 는 소켓 주소가 루프백인 요청에 한해 nginx 가 붙인
// X-Forwarded-* 헤더로 읽는다. 루프백이 아닌 곳에서 온 요청의 헤더는 믿지 않는다.
// conf 의 adminLan 이 on 이면 같은 네트워크(사설 주소)에서 직접 온 HTTP 요청도 받는다.

var crypto = require('crypto');
var net = require('net');
var os = require('os');
var net_addr = require('./net_addr');

var SESSION_TTL_MS = 8 * 60 * 60 * 1000;
var COOKIE = 'mobius_console';
var LOGIN_ACCOUNT = { max: 5, windowMs: 15 * 60e3, lockMs: 15 * 60e3 };
var LOGIN_IP = { max: 20, windowMs: 15 * 60e3 };
var SIGNUP_IP = { max: 5, windowMs: 60 * 60e3 };

exports.SESSION_TTL_MS = SESSION_TTL_MS;
exports.COOKIE = COOKIE;
exports.LOGIN_ACCOUNT = LOGIN_ACCOUNT;
exports.LOGIN_IP = LOGIN_IP;
exports.SIGNUP_IP = SIGNUP_IP;

function remote_of(req) {
    return (req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || '';
}

function header(req, name) {
    var v = req.headers && req.headers[name];
    if (Array.isArray(v)) { v = v[0]; }
    return (typeof v === 'string') ? v : undefined;
}

// 'local'    루프백에서 직접(헤더 없음) — 서버에 SSH 로 들어온 사람
// 'https'    루프백의 프록시가 https 로 받았다고 알림
// 'lan'      같은 네트워크(사설 주소)에서 직접 — lan 이 true 일 때만(conf 의 adminLan, 라우트가 ctx.lan 을 넘긴다)
// 'insecure' 그 밖 — 평문 http 로 받았거나 공인 주소에서 왔다
exports.kind = function (req, lan) {
    var addr = remote_of(req);
    var proto = header(req, 'x-forwarded-proto');
    if (!net_addr.is_loopback(addr)) {
        // 프록시 헤더가 있으면 다른 컴퓨터의 프록시를 거친 것이라 누가 보냈는지 모른다
        var direct = proto === undefined && header(req, 'x-forwarded-for') === undefined;
        return (lan === true && direct && net_addr.is_private(addr)) ? 'lan' : 'insecure';
    }
    // 'local' 은 프록시 헤더가 **둘 다** 없을 때만이다 — 프록시가 Proto 줄을 빠뜨려도 For 는 늘 붙이므로(README 의 nginx 예시),
    // For 만 있는 루프백 요청은 서버 안에서 온 것이 아니다. 그 요청이 'local' 이면 바깥 요청이 기본 비밀번호로 로그인된다.
    if (proto === undefined) { return header(req, 'x-forwarded-for') === undefined ? 'local' : 'insecure'; }
    return proto.trim().toLowerCase() === 'https' ? 'https' : 'insecure';
};

// 프록시가 덧붙인 마지막 값이 가장 믿을 만하다(앞은 클라이언트가 만든 것일 수 있다).
exports.client_ip = function (req) {
    var addr = remote_of(req);
    if (!net_addr.is_loopback(addr)) { return addr; }
    var xff = header(req, 'x-forwarded-for');
    if (xff === undefined) { return addr; }
    var parts = xff.split(',');
    var last = parts[parts.length - 1].trim();
    return last === '' ? addr : last;
};

// 상태를 바꾸는 요청이 우리 화면에서 왔는지 — Origin 이 없으면(같은 출처의 단순 요청 · 도구) 통과.
exports.same_origin = function (req) {
    var origin = header(req, 'origin');
    if (origin === undefined) { return true; }
    var host = header(req, 'host');
    if (host === undefined) { return false; }
    return origin === (exports.kind(req) === 'https' ? 'https' : 'http') + '://' + host;
};

// Host 헤더에서 포트를 뗀 이름(소문자). IPv6 는 대괄호를 뗀 주소다. 읽을 수 없으면 ''.
function host_name(host) {
    var m = /^(?:\[([^\]]+)\]|([^:\[\]]+))(?::\d+)?$/.exec(host);
    if (!m) { return ''; }
    if (m[1] !== undefined) { return net.isIPv6(m[1]) ? m[1].toLowerCase() : ''; }
    return m[2].toLowerCase();
}

/**
 * 직접 접속한('local' · 'lan') 요청의 Host 가 IP 주소 · localhost · 이 컴퓨터 이름인가.
 * 바깥 웹 페이지가 자기 이름의 주소를 이 컴퓨터로 바꿔치기하면(DNS 리바인딩) 브라우저가 그 페이지의 요청을 콘솔로 보내는데,
 * 소켓 주소와 Origin 은 정상으로 보이고 Host 만 바깥 이름이다. nginx 를 거친 요청의 Host 는 도메인이라 보지 않는다 —
 * 페이지가 X-Forwarded-Proto 를 스스로 붙이면 same_origin 이 막는다(브라우저가 보내는 Origin 은 http 다).
 */
exports.host_ok = function (req, lan) {
    var kind = exports.kind(req, lan);
    if (kind !== 'local' && kind !== 'lan') { return true; }
    var name = host_name(header(req, 'host') || '');
    if (net.isIP(name) !== 0 || name === 'localhost') { return true; }
    var me = os.hostname().toLowerCase();
    return name !== '' && (name === me || name === me + '.local');
};

exports.parse_cookie = function (raw) {
    var out = {};
    if (!raw) { return out; }
    raw.split(';').forEach(function (part) {
        var i = part.indexOf('=');
        if (i < 0) { return; }
        try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
        catch (e) { /* 깨진 쿠키는 없는 것으로 */ }
    });
    return out;
};

// 세션 쿠키 — Secure 는 https 로 들어온 요청에만(평문 접속에서 Secure 쿠키는 저장되지 않는다)
exports.cookie_header = function (token, kind) {
    var base = COOKIE + '=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000);
    return kind === 'https' ? base + '; Secure' : base;
};

exports.clear_cookie_header = function (kind) {
    var base = COOKIE + '=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
    return kind === 'https' ? base + '; Secure' : base;
};

// ── 세션 — 메모리에만 둔다. 관리 프로세스가 다시 뜨면 다시 로그인한다.
function Sessions(opts) {
    this.ttlMs = (opts && opts.ttlMs) || SESSION_TTL_MS;
    this.map = new Map();
}

Sessions.prototype.create = function (s) {
    var token = crypto.randomBytes(32).toString('hex');
    this.map.set(token, {
        aid: s.aid, login: s.login, role: s.role, must_change: !!s.must_change, created: Date.now()
    });
    return token;
};

Sessions.prototype.get = function (token) {
    if (typeof token !== 'string' || token === '') { return null; }
    var s = this.map.get(token);
    if (!s) { return null; }
    if (Date.now() - s.created > this.ttlMs) {
        this.map.delete(token);
        return null;
    }
    return s;
};

Sessions.prototype.drop = function (token) {
    this.map.delete(token);
};

Sessions.prototype.drop_account = function (aid) {
    var self = this;
    Array.from(this.map.keys()).forEach(function (t) {
        if (self.map.get(t).aid === aid) { self.map.delete(t); }
    });
};

// 로그인한 사람 자신의 must_change · login 을 그 계정의 모든 세션에서 바꾼다
Sessions.prototype.update_account = function (aid, fields) {
    this.map.forEach(function (s) {
        if (s.aid !== aid) { return; }
        if (fields.must_change !== undefined) { s.must_change = !!fields.must_change; }
        if (fields.login !== undefined) { s.login = fields.login; }
        if (fields.role !== undefined) { s.role = fields.role; }
    });
};

exports.Sessions = Sessions;

// ── 시도 제한 — 창(windowMs) 안의 시도 수를 센다. 넘었는지는 count > max.
// 계정 잠금(lockMs)을 쓰면 넘는 순간부터 lockMs 동안 locked(key) 가 참이다.
function Limiter(opts) {
    this.windowMs = opts.windowMs;
    this.max = opts.max;
    this.lockMs = opts.lockMs || 0;
    this.map = new Map();
    this.maxKeys = 10000;
}

Limiter.prototype.entry = function (key) {
    var now = Date.now();
    var e = this.map.get(key);
    if (e && now - e.start > this.windowMs && !(e.lock_until > now)) { e = null; }
    if (!e) {
        if (this.map.size >= this.maxKeys) { this.prune(); }
        e = { start: now, count: 0, lock_until: 0 };
        this.map.set(key, e);
    }
    return e;
};

Limiter.prototype.hit = function (key) {
    var e = this.entry(key);
    e.count += 1;
    if (this.lockMs && e.count >= this.max && !(e.lock_until > Date.now())) {
        e.lock_until = Date.now() + this.lockMs;
    }
    return e.count;
};

Limiter.prototype.over = function (key) {
    var e = this.map.get(key);
    if (!e) { return false; }
    if (Date.now() - e.start > this.windowMs && !(e.lock_until > Date.now())) { return false; }
    return e.count > this.max;
};

Limiter.prototype.locked = function (key) {
    var e = this.map.get(key);
    return !!(e && e.lock_until > Date.now());
};

Limiter.prototype.clear = function (key) {
    this.map.delete(key);
};

// 창이 끝난 칸과 잠금이 풀린 칸을 버린다 — 이름을 바꿔 가며 때리는 요청이 메모리를 키우지 못하게
Limiter.prototype.prune = function () {
    var now = Date.now();
    var self = this;
    Array.from(this.map.keys()).forEach(function (k) {
        var e = self.map.get(k);
        if (now - e.start > self.windowMs && !(e.lock_until > now)) { self.map.delete(k); }
    });
    if (this.map.size >= this.maxKeys) { this.map.clear(); }
};

exports.Limiter = Limiter;

// ctx.auth 에 담을 제한기 셋 — server.js 와 시험이 같은 모양으로 만든다
exports.make_limiters = function () {
    return {
        login_account: new Limiter(LOGIN_ACCOUNT),
        login_ip: new Limiter(LOGIN_IP),
        signup_ip: new Limiter(SIGNUP_IP)
    };
};
