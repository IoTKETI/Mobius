'use strict';
/**
 * 오래 쓰지 않은 리소스 찾기 — 관리자가 누르면 작업(jobs.js) 하나로 한 번 훑고 결과를 파일로 남긴다.
 * 화면은 마지막 결과만 본다. 아무것도 지우지 않는다.
 *
 * 마지막 활동은 리소스 자신과 그 아래 모든 리소스의 ct · lt · 마지막 cin 의 ct 가운데 가장 늦은 것이다. 목록에는
 * 마지막 활동이 기준 시각보다 앞선 가지의 맨 위만 낸다 — AE 가 통째로 안 쓰이면 AE 한 줄, 쓰는 AE 안에 안 쓰는
 * 컨테이너가 있으면 그 컨테이너 한 줄이다.
 *
 * Mobius 는 조회를 기록하지 않는다. 쓰지 않고 읽기만 하는 리소스도 여기 나온다 — 화면이 그렇게 적는다.
 *
 * **결과는 끝까지 읽었을 때만 저장한다.** 못 읽은 컨테이너는 마지막 cin 이 빠져 쓰는 것이 안 쓰는 것으로 보인다.
 * 취소했거나 읽기가 하나라도 실패하면 앞의 결과를 그대로 둔다.
 */
var crypto = require('crypto');
var data_dir = require('./data_dir');

var DIR = 'unused';
var BATCH = 500;            // 한 질의가 보는 컨테이너 수 — 배포에서 중앙 0.2초 · 최대 3.7초(캐시가 빈 상태)
var ROW_CAP = 20000;        // 결과 파일에 남기는 행. 합계는 자르지 않는다
var MONTHS = [6, 12, 24, 36];

exports.MONTHS = MONTHS;

function later(a, b) { return (a && (!b || a > b)) ? a : (b || null); }

// 큰 것부터, 같으면 이름 순
function by_size(a, b) { return (b.cbs - a.cbs) || (a.ri < b.ri ? -1 : 1); }

/**
 * 행들에서 안 쓰는 가지의 맨 위를 고른다. 값 → 값.
 *
 * @param rows    [{ ri, pi, ty, ct, lt, cni?, cbs?, last_cin? }] — cin 을 뺀 전부
 * @param cutoff  'YYYYMMDDThhmmss' — 마지막 활동이 이보다 앞서면 안 쓰는 것이다
 * @param cap     담을 행의 상한(큰 것부터)
 * @returns { checked: {ae, cnt}, unreached, truncated,
 *            ae: { count, cni, cbs, rows }, cnt: { count, cni, cbs, groups: [{ pi, count, cni, cbs, rows }] } }
 *          rows 는 { ri, ct, last, cni, cbs, below } — below 는 아래 컨테이너 수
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

    // 가지마다 마지막 활동과 합계를 아래에서 위로 모은다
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

    // 위에서 아래로 — 안 쓰는 가지를 만나면 적고 그 아래는 보지 않는다. 활동을 모르는 가지는 안 쓰는 것이 아니다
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

/** 마지막 결과. 돌린 적이 없으면 null(깨진 파일은 건너뛴다). */
exports.last_result = function (ctx) {
    var list = data_dir.listJson(ctx.dataDir, DIR).filter(function (x) { return !x.broken; });
    return list.length ? data_dir.readJson(list[0].path) : null;
};

/**
 * 작업을 시작한다. 이미 도는 작업이 있으면 null.
 * @param opts { months — MONTHS 가운데 하나(호출부가 확인한다), by }
 */
exports.start = function (ctx, opts) {
    var started = new Date();
    var cutoff = cutoff_of(opts.months, started);
    var saved = null;

    // 저장은 작업 안에서 한다 — onFinish 에서 던진 것은 엔진이 삼켜, 저장하지 못했는데 마친 것으로 보인다
    function save(result) {
        var run_id = started.toISOString().replace(/[-:.TZ]/g, '').slice(0, 15) + '-' + crypto.randomBytes(2).toString('hex');
        data_dir.writeJson(data_dir.file(ctx.dataDir, DIR, run_id + '.json'), Object.assign({
            runId: run_id, startedAt: started.toISOString(), endedAt: new Date().toISOString(),
            months: opts.months, cutoff: cutoff
        }, result));
        saved = result;
        data_dir.keepLatest(ctx.dataDir, DIR, 5);
    }

    // 커넥션은 질의마다 빌리고 반납한다 — 30초쯤 걸리는 작업이 하나를 내내 쥐지 않는다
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
