'use strict';
// Pure parts of console authentication: connection kind, session store and attempt limits. Knows neither the DB nor express.
//
// By default the management process listens on 127.0.0.1 only; from outside, nginx accepts HTTPS and passes requests on.
// So 'who came from where' is read from the X-Forwarded-* headers nginx adds, only for requests whose
// socket address is loopback. Headers of requests from a non-loopback address are not trusted.
// When adminLan in conf is on, HTTP requests that come directly from the same network (a private address) are accepted too.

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

// 'local'    directly from loopback (no proxy headers): someone logged in to the server over SSH
// 'https'    the loopback proxy reports that it received the request over https
// 'lan'      directly from the same network (a private address), only when lan is true (adminLan in conf; the routes pass ctx.lan)
// 'insecure' anything else: received over plain http, or from a public address
exports.kind = function (req, lan) {
    var addr = remote_of(req);
    var proto = header(req, 'x-forwarded-proto');
    if (!net_addr.is_loopback(addr)) {
        // With proxy headers the request went through a proxy on another computer, so who sent it is unknown
        var direct = proto === undefined && header(req, 'x-forwarded-for') === undefined;
        return (lan === true && direct && net_addr.is_private(addr)) ? 'lan' : 'insecure';
    }
    // 'local' requires that **both** proxy headers are absent: a proxy that omits the Proto line still always adds For (the nginx example in the README),
    // so a loopback request with only For did not come from inside the server. If it counted as 'local', an outside request could log in with the default password.
    if (proto === undefined) { return header(req, 'x-forwarded-for') === undefined ? 'local' : 'insecure'; }
    return proto.trim().toLowerCase() === 'https' ? 'https' : 'insecure';
};

// The last value, appended by the proxy, is the most trustworthy (earlier ones may have been written by the client).
exports.client_ip = function (req) {
    var addr = remote_of(req);
    if (!net_addr.is_loopback(addr)) { return addr; }
    var xff = header(req, 'x-forwarded-for');
    if (xff === undefined) { return addr; }
    var parts = xff.split(',');
    var last = parts[parts.length - 1].trim();
    return last === '' ? addr : last;
};

// Whether a state-changing request came from our own screens. Passes without Origin (simple same-origin requests, tools).
exports.same_origin = function (req) {
    var origin = header(req, 'origin');
    if (origin === undefined) { return true; }
    var host = header(req, 'host');
    if (host === undefined) { return false; }
    return origin === (exports.kind(req) === 'https' ? 'https' : 'http') + '://' + host;
};

// Name in the Host header without the port, in lower case. For IPv6, the address without the brackets. '' when it cannot be read.
function host_name(host) {
    var m = /^(?:\[([^\]]+)\]|([^:\[\]]+))(?::\d+)?$/.exec(host);
    if (!m) { return ''; }
    if (m[1] !== undefined) { return net.isIPv6(m[1]) ? m[1].toLowerCase() : ''; }
    return m[2].toLowerCase();
}

/**
 * Whether the Host of a direct request ('local', 'lan') is an IP address, localhost or the name of this computer.
 * When an outside web page switches the address of its own name to this computer (DNS rebinding), the browser sends the requests of that page to the console:
 * the socket address and Origin look normal and only Host is the outside name. The Host of a request through nginx is a domain and is not checked;
 * if the page adds X-Forwarded-Proto itself, same_origin refuses it (the Origin sent by the browser is http).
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
        catch (e) { /* a broken cookie counts as none */ }
    });
    return out;
};

// Session cookie. Secure only for requests that came in over https (a Secure cookie is not stored over a plain connection)
exports.cookie_header = function (token, kind) {
    var base = COOKIE + '=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000);
    return kind === 'https' ? base + '; Secure' : base;
};

exports.clear_cookie_header = function (kind) {
    var base = COOKIE + '=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
    return kind === 'https' ? base + '; Secure' : base;
};

// ── Sessions: kept in memory only. When the management process restarts, everyone logs in again.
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

// Changes must_change and login of the signed-in account in every session of that account
Sessions.prototype.update_account = function (aid, fields) {
    this.map.forEach(function (s) {
        if (s.aid !== aid) { return; }
        if (fields.must_change !== undefined) { s.must_change = !!fields.must_change; }
        if (fields.login !== undefined) { s.login = fields.login; }
        if (fields.role !== undefined) { s.role = fields.role; }
    });
};

exports.Sessions = Sessions;

// ── Attempt limits: counts attempts within the window (windowMs). Exceeded means count > max.
// With account lockout (lockMs), locked(key) is true for lockMs from the moment the limit is exceeded.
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

// Drops entries whose window has ended and whose lock has expired, so requests that keep changing names cannot grow memory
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

// The three limiters held in ctx.auth; server.js and the tests build them the same way
exports.make_limiters = function () {
    return {
        login_account: new Limiter(LOGIN_ACCOUNT),
        login_ip: new Limiter(LOGIN_IP),
        signup_ip: new Limiter(SIGNUP_IP)
    };
};
