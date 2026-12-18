'use strict';
/*
 * 알림을 받는 쪽(ATS 의 mcaPortIn) — IUT 가 보내는 HTTP 요청을 모두 기록하고 2000 으로 답한다.
 *
 *   url(name)          poa · nu · rtu 로 적을 주소. 경로의 첫 조각이 name 이 된다
 *   wait(pred, ms)     아직 꺼내지 않은 기록 중 pred 에 맞는 첫 것을 꺼낸다. 없으면 ms 까지 기다리고 null
 *   quiet(pred, ms)    ms 동안 기다린 뒤 pred 에 맞는 기록을 모두 꺼내 돌려준다('오지 않아야 한다' 판정용)
 *   reply(name, rsc)   그 이름으로 오는 요청에 줄 X-M2M-RSC(기본 2000)
 *   handle(name, fn)   그 이름으로 오는 요청에 fn(기록) 이 돌려준 { rsc, status, headers, body } 로 답한다 — 원격 CSE 대역.
 *                      status 를 안 주면 rsc 에서 정한다(2001 → 201, 4004 → 404 …). 기록은 그대로 남는다
 *
 * 기록: { at, name, path, method, headers, text, json, sgn(m2m:sgn 이면 그 안), rsp(m2m:rsp 면 그 안) }
 */
var http = require('http');

function Receiver(opts) {
    this.host = opts.host || '127.0.0.1';
    this.port = opts.port;
    this.public_host = opts.public_host || this.host;
    this.records = [];
    this.replies = {};
    this.handlers = {};
    this.waiters = [];
    this.server = null;
}

Receiver.prototype.start = function () {
    var self = this;
    this.server = http.createServer(function (q, s) {
        var chunks = [];
        q.on('data', function (c) { chunks.push(c); });
        q.on('end', function () {
            var text = Buffer.concat(chunks).toString('utf8');
            var json; try { json = text ? JSON.parse(text) : undefined; } catch (e) { json = undefined; }
            var name = decodeURIComponent((q.url.split('?')[0].split('/')[1]) || '');
            var rec = {
                at: Date.now(), name: name, path: q.url, method: q.method, headers: q.headers, text: text, json: json,
                sgn: json && json['m2m:sgn'], rsp: json && json['m2m:rsp'], taken: false
            };
            self.records.push(rec);
            var out = self.handlers[name] ? (self.handlers[name](rec) || {}) : {};
            var rsc = out.rsc || self.replies[name] || 2000;
            s.setHeader('X-M2M-RSC', String(rsc));
            if (q.headers['x-m2m-ri']) { s.setHeader('X-M2M-RI', q.headers['x-m2m-ri']); }
            Object.keys(out.headers || {}).forEach(function (k) { s.setHeader(k, out.headers[k]); });
            s.statusCode = out.status || (self.handlers[name] ? http_status(rsc) : (rsc >= 4000 ? 400 : 200));
            if (out.body !== undefined) {
                s.setHeader('Content-Type', 'application/json');
                s.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
            } else {
                s.end();
            }
            self._wake();
        });
    });
    return new Promise(function (resolve, reject) {
        self.server.once('error', reject);
        self.server.listen(self.port, self.host, function () { self.port = self.server.address().port; resolve(); });
    });
};

Receiver.prototype.stop = function () {
    var self = this;
    return new Promise(function (resolve) { if (!self.server) { return resolve(); } self.server.close(function () { resolve(); }); });
};

Receiver.prototype.url = function (name) { return 'http://' + this.public_host + ':' + this.port + '/' + encodeURIComponent(name); };
Receiver.prototype.reply = function (name, rsc) { this.replies[name] = rsc; };
Receiver.prototype.handle = function (name, fn) { this.handlers[name] = fn; };

// TS-0009 의 rsc → HTTP 상태(원격 CSE 대역이 쓰는 것만)
function http_status(rsc) {
    if (rsc === 2001) { return 201; }
    if (rsc < 4000) { return 200; }
    var map = { 4004: 404, 4005: 405, 4008: 408, 4103: 403, 4105: 409, 5000: 500, 5103: 403 };
    if (map[rsc]) { return map[rsc]; }
    return rsc >= 5000 ? 500 : 400;
}

Receiver.prototype._take = function (pred) {
    for (var i = 0; i < this.records.length; i++) {
        var r = this.records[i];
        if (!r.taken && pred(r)) { r.taken = true; return r; }
    }
    return null;
};

Receiver.prototype._wake = function () {
    var self = this;
    this.waiters = this.waiters.filter(function (w) {
        var r = self._take(w.pred);
        if (r) { clearTimeout(w.timer); w.resolve(r); return false; }
        return true;
    });
};

Receiver.prototype.wait = function (pred, ms) {
    var self = this;
    var r = this._take(pred);
    if (r) { return Promise.resolve(r); }
    return new Promise(function (resolve) {
        var w = { pred: pred, resolve: resolve };
        w.timer = setTimeout(function () {
            self.waiters = self.waiters.filter(function (x) { return x !== w; });
            resolve(null);
        }, ms);
        self.waiters.push(w);
    });
};

Receiver.prototype.quiet = function (pred, ms) {
    var self = this;
    return new Promise(function (resolve) {
        setTimeout(function () {
            var got = [];
            var r;
            while ((r = self._take(pred))) { got.push(r); }
            resolve(got);
        }, ms);
    });
};

module.exports = Receiver;
