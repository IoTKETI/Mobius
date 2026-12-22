'use strict';
// 관리 프로세스를 마스터가 늘 띄운다 — 주기 작업 프로세스와 같은 정책(mobius/keep_child.js).
// 기동 직후 죽어도 언제나 다시 띄우고, 로그 앞머리는 [manage], send 는 자식이 없으면 콜백으로 오류를 낸다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const manage_child = require('../mobius/manage_child');

const ROOT = path.join(__dirname, '..');

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
function fakeFork(onSpawn) {
    const calls = [];
    function fk(script, args, opts) {
        const child = new EventEmitter();
        child.pid = 2000 + calls.length;
        child.connected = true;
        child.kill = function () {};
        child.sent = [];
        child.send = function (msg, cb) { child.sent.push(msg); if (cb) { cb(null); } return true; };
        calls.push({ script, args, opts, child });
        if (onSpawn) { setImmediate(function () { onSpawn(child); }); }
        return child;
    }
    fk.calls = calls;
    return fk;
}
function quietLog() {
    const lines = [];
    return { lines, log: (s) => lines.push('L ' + s), error: (s) => lines.push('E ' + s) };
}

test('manage_child — 기동 직후 죽어도 언제나 다시 띄운다', async function () {
    const fk = fakeFork(function (child) { child.emit('exit', 1, null); });
    const h = manage_child.start({ script: 's', fork: fk, log: quietLog(), minDelayMs: 5, maxDelayMs: 20 });
    try {
        await wait(100);
        assert.ok(fk.calls.length >= 3, 'fork 가 ' + fk.calls.length + '번뿐이다');
    } finally { h.stop(); }
});

test('manage_child — 로그 앞머리가 [manage] 다', async function () {
    const fk = fakeFork(function (child) { child.emit('exit', 1, null); });
    const lg = quietLog();
    const h = manage_child.start({ script: 's', fork: fk, log: lg, minDelayMs: 5, maxDelayMs: 20 });
    try {
        await wait(30);
        assert.ok(lg.lines.some((l) => /^L \[manage\] /.test(l)), lg.lines.join(' | '));
        assert.ok(lg.lines.some((l) => /^E \[manage\] /.test(l)), lg.lines.join(' | '));
        assert.ok(lg.lines.every((l) => /^[LE] \[manage\] /.test(l)), lg.lines.join(' | '));
    } finally { h.stop(); }
});

test('manage_child.send — 자식이 없거나 끊겼으면 오류를 콜백으로', function (t, done) {
    const fk = fakeFork();
    const h = manage_child.start({ script: 's', fork: fk, log: quietLog(), minDelayMs: 50, maxDelayMs: 50 });
    const child = fk.calls[0].child;
    child.connected = false;
    h.send({ a: 1 }, function (err1) {
        assert.ok(err1 instanceof Error, '끊긴 채널인데 오류가 없다');
        child.connected = true;
        h.send({ type: 'x' }, function (err2) {
            assert.ifError(err2);
            assert.deepStrictEqual(child.sent, [{ type: 'x' }]);
            child.emit('exit', 0, null);   // 자식이 없어진다(다시 띄우기 전)
            h.send({ b: 2 }, function (err3) {
                h.stop();
                assert.ok(err3 instanceof Error, '자식이 없는데 오류가 없다');
                done();
            });
        });
    });
});

test('app.js — 마스터의 fork 안에서 manage_child.start 를 조건 없이 한 번 부른다', function () {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split(/\r?\n/).map((l) => l.replace(/^\s*\/\/.*$/, ''));
    const idx = (re, from, to) => {
        const out = [];
        for (let i = from || 0; i < (to || src.length); i++) { if (re.test(src[i])) { out.push(i); } }
        return out;
    };
    const at = idx(/manage_child\.start\(/);
    assert.strictEqual(at.length, 1, 'manage_child.start 가 한 번이 아니다: ' + at);
    const fork = idx(/fork: function \(\) \{/);
    const create_cb = idx(/create_cb: function \(/);
    assert.ok(fork.length === 1 && create_cb.length === 1);
    assert.ok(at[0] > fork[0] && at[0] < create_cb[0], 'fork 안이 아니다');
    // 조건 없이 — 호출 줄과 그 앞의 비어 있지 않은 줄에 if 가 없다
    let prev = at[0] - 1;
    while (prev > 0 && src[prev].trim() === '') { prev--; }
    assert.ok(!/\bif\s*\(/.test(src[prev]) && !/\bif\s*\(/.test(src[at[0]]), '조건 안에서 부른다');
    assert.match(src.slice(at[0], at[0] + 3).join('\n'), /'mobius', 'manage', 'server\.js'/);
});

test('conf_schema 에 adminAutoStart 가 없다', function () {
    const schema = require('../mobius/conf_schema');
    assert.strictEqual(schema.get('adminAutoStart'), null);
});
