'use strict';
/**
 * Collects the hit statistics in worker memory and hands them on periodically.
 *
 * add(binding) raises the (date, binding) cell in memory. The date is the UTC date of counting, so a hit written after midnight still goes to the previous day. flush takes what was collected and writes a relative increment per date (set_hit_n) over one connection of its own; absolute values are never written. When a write fails, its share is added back and written in the next period.
 *
 * When a worker dies or is restarted, what it counted since the last period (at most FLUSH_MS) is lost. Not sending at exit is intended: waiting for a last write would tie the exit path to the DB.
 *
 * Workers only count and send; they do not write to the DB. start_relay takes the collected counts every 60 seconds and sends them to the primary with process.send; the primary gathers them with add_rows and passes them to the admin process with start_relay; the admin process (mobius/manage/hit_sink.js) writes them with flush (set_hit_n) as soon as they arrive. When sending fails (the admin process is restarting, for example), the counts taken are put back and sent again in the next period.
 * flush receives its DB access as deps ({ getConnection, release, write }) and does not know the DB itself.
 * Only the single process with the cluster off writes on its own, through start. The primary handles no requests, so it has nothing to count.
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

// Unknown bindings are not counted.
exports.add = function (binding, now) {
    var col = COLUMN[binding];
    if (!col) {
        return;
    }
    slot(utc_day(now))[col] += 1;
};

// Takes what was collected, leaving out dates with zeros only.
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
 * @param done  (optional) receives the number of rows written and postponed, for tests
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

// Type of the IPC message going worker -> primary -> admin process
var HIT_MSG = 'mobius:hit';

function is_count(n) {
    return typeof n === 'number' && isFinite(n) && n >= 0 && Math.floor(n) === n;
}

// Adds rows from another process to memory. Rows whose ct is not 8 digits or whose counts are not non-negative integers are dropped.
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
 * Takes what was collected and passes it to send(rows, cb(err)); on err it is put back. With nothing counted, send is not called.
 * @param done  (optional) rows sent, rows put back; for tests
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
