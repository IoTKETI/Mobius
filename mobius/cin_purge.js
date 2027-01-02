'use strict';
// 한 컨테이너 경로의 cin 을 나눠 지운다 — 오래된 것부터 한 조각씩, 조각 하나가 트랜잭션 하나다.
//
// 컨테이너 하나에 cin 이 수십만 건 있을 수 있다. 한 문장으로 지우면 그동안 잠금과 커넥션을 쥔다(배포 cin 표에서 행당 약 40ms).
//
// **지워도 되는가와 개수를 고치는 일은 부르는 쪽이 정한다** — 이 파일은 카운터(cnt.cni · cbs)도 숨김 경계(cnt_hide)도 휴지통
// 표(trash_cnt)도 모른다. 부르는 쪽이 조각마다 before · after 로 한다. 같은 트랜잭션 안이라 지운 것과 고친 개수가 어긋나지 않는다.
//   휴지통 비우기(mobius/trash.js)  before — 그 경로에 컨테이너가 다시 생겼으면 멈춘다 · after — trash_cnt 를 내린다
//   자리를 넘긴 데이터(같은 파일)   before — 지울 것이 지금 컨테이너의 경계 아래인지 다시 본다 · after — cnt · cnt_hide · trash_cnt 를 내린다

var db = require('./db');
var db_sql = require('./sql_action');

var CHUNK = 10;     // 한 조각(트랜잭션)에 지우는 행 — 배포 cin 표에서 행당 약 40ms 라 잠금을 오래 쥐지 않게

/**
 * rows(ri, cs)를 한 건씩 지운다 — cb(null, { rows, n, bytes }).
 *   rows       실제로 지운 lookup 행 수. 다른 주체가 먼저 지운 행은 affectedRows 가 0 이라 세지 않는다
 *   n · bytes  그 가운데 cin 행이 있던 것의 건수와 바이트
 *
 * 고른 행에는 cin 행 없는 lookup 행(고아 — 옛 실패한 생성이 남긴 것)이 섞일 수 있다. 그것도 지우지만 n · bytes 에는 넣지 않는다 —
 * 카운터 cni · cbs 와 cnt_hide 의 hn · hb, trash_cnt 가 모두 cin 행 단위라서다(트리거는 cin 행이 있는 lookup 행만 빼고, freeze 의 hn 도
 * cin 개수에서 센다). cin 행이 있는지는 지우기 전에 조각을 한 문장으로 묻는다(select_cin_ri_in, 비잠금 읽기) — 고른 행은 커밋된
 * 것이라 그 사이에 cin 행이 생기지 않는다(생성은 lookup · cin 을 한 트랜잭션으로 넣는다).
 */
function remove(t, rows, cb) {
    var out = { rows: 0, n: 0, bytes: 0 };
    if (rows.length === 0) { return cb(null, out); }
    db_sql.select_cin_ri_in(t, rows.map(function (r) { return r.ri; }), function (err, crows) {
        if (err) { return cb(err, crows); }
        var has = Object.create(null);
        (crows || []).forEach(function (r) { has[r.ri] = true; });
        (function one(i) {
            if (i >= rows.length) { return cb(null, out); }
            db_sql.delete_cin_one(t, rows[i].ri, function (derr, affected) {
                if (derr) { return cb(derr, affected); }
                if (affected) {
                    out.rows++;
                    if (has[rows[i].ri]) { out.n++; out.bytes += parseInt(rows[i].cs, 10) || 0; }
                }
                one(i + 1);
            });
        })(0);
    });
}

/**
 * pi 의 cin 을 오래된 것부터 지운다.
 *   opts.chunk                     한 조각의 건수(기본 CHUNK)
 *   opts.upto                      {ct, ri} — (ct, ri) 가 이것 이하인 cin 만. ri 가 '' 이면 ct 보다 앞의 것만이다
 *   opts.budgetMs                  이 시간을 쓰면 그 조각을 끝으로 멈춘다(없으면 끝까지). 0 이어도 한 조각은 지운다
 *   opts.onProgress()              조각이 끝날 때마다
 *   opts.before(t, next)           조각의 첫 일. next(true, detail) 실패 · next(null, true) 계속 · next(null, false) 지우지 않고 멈춘다
 *   opts.after(t, n, bytes, next)  그 조각에서 지운 cin 의 건수와 바이트를 받는다. next(true, detail) 이면 그 조각을 되돌린다
 *   cb(null, { deleted, bytes, done, stopped })
 *       deleted 지운 lookup 행 수 · bytes 지운 cin 의 바이트 · done 남은 cin 이 없다 · stopped before 가 멈췄다
 *   cb(true, detail)  실패 — 앞 조각까지는 지웠다. 다시 부르면 이어서 지운다
 */
exports.run = function (conn, pi, opts, cb) {
    var o = opts || {};
    var chunk = o.chunk || CHUNK;
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var t0 = Date.now();
    var total = { deleted: 0, bytes: 0, done: false, stopped: false };

    (function next_chunk() {
        db.transaction(conn, function (t, finish) {
            if (!o.before) { return take(t, finish); }
            o.before(t, function (err, go) {
                if (err) { return finish(true, go); }
                if (!go) { return finish(null, { stop: true }); }
                take(t, finish);
            });
        }, function (err, res) {
            if (err) { return cb(true, res); }
            if (res.stop) { total.stopped = true; return cb(null, total); }
            total.deleted += res.rows;
            total.bytes += res.bytes;
            if (o.onProgress) { o.onProgress(); }
            if (res.last) { total.done = true; return cb(null, total); }
            if (Date.now() - t0 >= budget) { return cb(null, total); }
            next_chunk();
        });
    })();

    function take(t, finish) {
        function oldest(next) {
            if (o.upto) { return db_sql.select_cin_upto(t, pi, o.upto, chunk, next); }
            db_sql.select_cin_side(t, pi, 'asc', null, chunk, next);
        }
        oldest(function (err, rows) {
            if (err) { return finish(true, rows); }
            rows = rows || [];
            remove(t, rows, function (rerr, r) {
                if (rerr) { return finish(true, r); }
                var res = { rows: r.rows, bytes: r.bytes, last: rows.length < chunk };
                if (!o.after || r.n === 0) { return finish(null, res); }
                o.after(t, r.n, r.bytes, function (aerr, detail) { return aerr ? finish(true, detail) : finish(null, res); });
            });
        });
    }
};

exports.remove = remove;
exports.CHUNK = CHUNK;
