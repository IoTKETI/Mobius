'use strict';
// 요청 프리미티브를 HTTP 로 보내고 응답 프리미티브를 돌려준다. 소켓 오류·시간 초과는 status 0 으로 돌려준다(던지지 않는다).
var http = require('http');
var https = require('https');
var binding = require('./binding');

function send(base, prim, timeout_ms) {
    var u = new URL(base);
    var req_spec = binding.to_http(prim);
    var mod = u.protocol === 'https:' ? https : http;
    return new Promise(function (resolve) {
        var done = false;
        function finish(r) { if (!done) { done = true; resolve(r); } }
        var req = mod.request({
            hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: req_spec.path, method: req_spec.method, headers: req_spec.headers,
            rejectUnauthorized: false
        }, function (res) {
            var chunks = [];
            res.on('data', function (c) { chunks.push(c); });
            res.on('end', function () {
                var r = binding.from_http(res.statusCode, res.headers, Buffer.concat(chunks).toString('utf8'));
                r.request = req_spec;
                finish(r);
            });
            res.on('error', function (e) { finish({ status: 0, error: e.message, request: req_spec }); });
        });
        req.on('error', function (e) { finish({ status: 0, error: e.message, request: req_spec }); });
        req.setTimeout(timeout_ms || 10000, function () { req.destroy(new Error('응답 없음 ' + (timeout_ms || 10000) + 'ms')); });
        if (req_spec.body !== null) { req.write(req_spec.body); }
        req.end();
    });
}

module.exports = { send: send };
