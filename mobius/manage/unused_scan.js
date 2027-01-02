'use strict';
/**
 * Finder for resources unused for a long time. When an administrator asks for it, one job (jobs.js) scans once and leaves the result in a file;
 * the screen reads only the last result. Nothing is deleted.
 *
 * The last activity is the latest of ct, lt and the ct of the last cin over the resource itself and everything below it. The list holds only the top
 * of each branch whose last activity is before the cutoff: one line for the AE when the whole AE is unused, one line for the container when an
 * AE in use has an unused container.
 *
 * Mobius does not record retrievals. Resources that are only read, never written, appear here too; the screen says so.
 *
 * **The result is stored only when everything was read.** A container that could not be read lacks its last cin, and a resource in use would look unused.
 * When the job is cancelled or a single read fails, the previous result stays.
 */
var crypto = require('crypto');
var data_dir = require('./data_dir');

var DIR = 'unused';
var BATCH = 500;            // containers per query
var ROW_CAP = 20000;        // rows kept in the result file; the totals are not cut
var MONTHS = [6, 12, 24, 36];

exports.MONTHS = MONTHS;

function later(a, b) { return (a && (!b || a > b)) ? a : (b || null); }

// Largest first, then by name
function by_size(a, b) { return (b.cbs - a.cbs) || (a.ri < b.ri ? -1 : 1); }

/**
 * Picks the top of each unused branch from the rows. Values in, values out.
 *
 * @param rows    [{ ri, pi, ty, ct, lt, cni?, cbs?, last_cin? }], everything but cin
 * @param cutoff  'YYYYMMDDThhmmss'; a last activity before this means unused
 * @param cap     maximum number of rows to keep (largest first)
 * @returns { checked: {ae, cnt}, unreached, truncated,
 *            ae: { count, cni, cbs, rows }, cnt: { count, cni, cbs, groups: [{ pi, count, cni, cbs, rows }] } }
 *          rows is { ri, ct, last, cni, cbs, below }; below is the number of containers underneath
 */
exports.find = function (rows, cutoff, cap) {
    var kids = new Map();
    var checked = { ae: 0, cnt: 0 };
    rows.forEach(function (r) {
        if (!kids.has(r.pi)) { kids.set(r.pi, []); }
        kids.get(r.pi).push(r);
        if (Number(r.ty) === 2) { checked.ae++; }
        else if (Number(r.ty) === 3) { checked.cnt++; }
    });

    // Gathers the last activity and the totals of each branch from the bottom up
    var sums = new Map();
    var reached = 0;
    function measure(r) {
        var s = { last: later(later(r.ct, r.lt), r.last_cin), cni: Number(r.cni) || 0, cbs: Number(r.cbs) || 0, below: 0 };
        if (Number(r.ty) === 2 || Number(r.ty) === 3) { reached++; }
        (kids.get(r.ri) || []).forEach(function (k) {
            var x = measure(k);
            s.last = later(s.last, x.last);
            s.cni += x.cni;
            s.cbs += x.cbs;
            s.below += x.below + (Number(k.ty) === 3 ? 1 : 0);
        });
        sums.set(r.ri, s);
        return s;
    }

    // From the top down: an unused branch is recorded and nothing below it is visited. A branch whose activity is unknown is not unused
    var found = [];
    function pick(r) {
        (kids.get(r.ri) || []).forEach(function (k) {
            var ty = Number(k.ty);
            if (ty !== 2 && ty !== 3) { return; }
            var s = sums.get(k.ri);
            if (s.last && s.last < cutoff) {
                found.push({ ty: ty, pi: k.pi, row: { ri: k.ri, ct: k.ct, last: s.last, cni: s.cni, cbs: s.cbs, below: s.below } });
            } else { pick(k); }
        });
    }
    rows.filter(function (r) { return Number(r.ty) === 5; }).forEach(function (base) { measure(base); pick(base); });

    found.sort(function (a, b) { return by_size(a.row, b.row); });
    var limit = cap > 0 ? cap : ROW_CAP;
    function bucket() { return { count: 0, cni: 0, cbs: 0, rows: [] }; }
    function add(b, f, keep) {
        b.count++; b.cni += f.row.cni; b.cbs += f.row.cbs;
        if (keep) { b.rows.push(f.row); }
    }
    var ae = bucket();
    var cnt = { count: 0, cni: 0, cbs: 0, groups: [] };
    var groups = new Map();
    found.forEach(function (f, i) {
        if (f.ty === 2) { return add(ae, f, i < limit); }
        cnt.count++; cnt.cni += f.row.cni; cnt.cbs += f.row.cbs;
        if (!groups.has(f.pi)) { groups.set(f.pi, bucket()); }
        add(groups.get(f.pi), f, i < limit);
    });
    groups.forEach(function (g, pi) { cnt.groups.push({ pi: pi, count: g.count, cni: g.cni, cbs: g.cbs, rows: g.rows }); });
    cnt.groups.sort(function (a, b) { return (b.cbs - a.cbs) || (a.pi < b.pi ? -1 : 1); });

    return { checked: checked, unreached: checked.ae + checked.cnt - reached, truncated: found.length > limit, ae: ae, cnt: cnt };
};

function cutoff_of(months, now) {
    var d = new Date(now);
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().replace(/[-:]/g, '').slice(0, 15);
}

/** The last result. null when it has never run (broken files are skipped). */
exports.last_result = function (ctx) {
    var list = data_dir.listJson(ctx.dataDir, DIR).filter(function (x) { return !x.broken; });
    return list.length ? data_dir.readJson(list[0].path) : null;
};

/**
 * Starts the job. null when a job is already running.
 * @param opts { months: one of MONTHS (checked by the caller), by }
 */
exports.start = function (ctx, opts) {
    var started = new Date();
    var cutoff = cutoff_of(opts.months, started);
    var saved = null;

    // The result is stored inside the job: the engine swallows what onFinish throws, so a failed store would look finished
    function save(result) {
        var run_id = started.toISOString().replace(/[-:.TZ]/g, '').slice(0, 15) + '-' + crypto.randomBytes(2).toString('hex');
        data_dir.writeJson(data_dir.file(ctx.dataDir, DIR, run_id + '.json'), Object.assign({
            runId: run_id, startedAt: started.toISOString(), endedAt: new Date().toISOString(),
            months: opts.months, cutoff: cutoff
        }, result));
        saved = result;
        data_dir.keepLatest(ctx.dataDir, DIR, 5);
    }

    // A connection is borrowed and returned for each query, so a job of about half a minute does not hold one throughout
    function query(name, args, cb) {
        ctx.db.getConnection(function (code, conn) {
            if (code !== '200') { return cb('DB 연결을 얻지 못했습니다 (' + code + ')'); }
            ctx.db_sql[name].apply(null, [conn].concat(args, function (err, rows) {
                ctx.db.release(conn);
                if (err) { return cb(String((rows && rows.message) || err)); }
                cb(null, rows);
            }));
        });
    }

    function worker(target, cb) {
        query('select_container_ris', [], function (err, ris) {
            if (err) { return cb('failed', err); }
            var rows = [];
            (function next(at) {
                job.setProgress('확인한 컨테이너', Math.min(at, ris.length), ris.length);
                if (job.cancelRequested) { return cb('skipped', '취소해서 여기까지만 읽었습니다', 'settled'); }
                if (at < ris.length) {
                    return query('select_containers_last_cin', [ris.slice(at, at + BATCH)], function (e, part) {
                        if (e) { return cb('failed', e); }
                        part.forEach(function (r) { r.ty = 3; rows.push(r); });
                        next(at + BATCH);
                    });
                }
                query('select_non_cin_rows', [], function (e, rest) {
                    if (e) { return cb('failed', e); }
                    if (job.cancelRequested) { return next(ris.length); }
                    try { save(exports.find(rows.concat(rest), cutoff)); }
                    catch (x) { return cb('failed', '결과를 저장하지 못했습니다 (' + x.message + ')'); }
                    cb('ok');
                });
            }(0));
        });
    }

    var job = ctx.jobs.start({
        kind: 'unused-scan',
        by: opts.by,
        title: '오래 쓰지 않은 리소스 찾기 (' + (opts.months < 12 ? opts.months + '개월' : opts.months / 12 + '년') + ')',
        note: '찾기만 합니다. 이 작업은 아무것도 지우지 않습니다.',
        targets: ['lookup'],
        concurrency: 1,
        worker: worker,
        onFinish: function (j) {
            j.setSummary(saved
                ? 'AE ' + saved.ae.count.toLocaleString() + '개, 컨테이너 ' + saved.cnt.count.toLocaleString() + '개를 찾았습니다.'
                : '끝까지 마치지 못해 결과를 저장하지 않았습니다. 앞에서 찾은 결과가 있으면 그대로 있습니다.');
        }
    });
    return job;
};
