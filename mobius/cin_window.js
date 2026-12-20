'use strict';
// 컨테이너 한도(mni · mbs) 밖의 cin 을 **숨긴다**(2026-12-18 사용자 결정 — 생성은 지우지 않는다).
//
// ── 왜 숨기는가 ─────────────────────────────────────────────────────────────
//
// ATS(DMR_CRE_007 · 008)는 mni=1 컨테이너에 cin 을 둘 만든 **직후** 첫 cin 이 404 이기를 본다. 그래서 한동안 생성
// 요청 안에서 가장 오래된 cin 을 지웠다(옛 cin_limit.js). 같은 컨테이너에 요청이 몰리면 그 요청들이 같은 "가장 오래된
// 행" 의 잠금을 줄지어 기다려 꼬리 지연이 길어졌다(동시 24 × 40 실측 p99 450~490ms · 최대 1.1초). mni · mbs 를 낮게
// 잡는 컨테이너가 생기면 그것이 곧 서버 지연이 된다.
//
// 생성은 이제 넣고 카운터를 올리기만 한다. 한도 밖은 **읽을 때 보이지 않게** 하고, 실제로 지우는 것은 주기 스윕이다
// (sql_action 의 purge_sweep → 여기의 purge). 카운터(cni · cbs)는 숨은 행까지 센 물리 개수이고, 스윕의 선택 기준이다.
//
// ── 무엇이 숨는가 ───────────────────────────────────────────────────────────
//
// 보이는 것 = 최신부터 센 mni 건 안이면서, 최신부터 더한 cs 가 mbs 를 넘지 않는 범위. 그 밖(더 오래된 것)은 숨는다.
// 순서는 (ct, ri) — la · ol 과 같고 인덱스 idx_lookup_pi_ty_ct (pi, ty, ct + PK ri) 의 순서다. ct 는 초 단위라 같은
// 초에 만든 cin 은 ri 로 줄을 세운다(ATS 의 두 이름 ContentInstance · ContentInstance2 도 그 순서다).
//
// 경계 w = { ct, ri, cni, cbs } — (ct, ri) 가 w 이하인 행이 숨는다. cni · cbs 는 **보이는** 개수와 바이트다.
// null 이면 숨은 것이 없다(한도 안 · 한도를 모름 · 카운터가 부풀어 있고 실제는 한도 안).
//
// 한 번 숨은 행은 계속 숨는다 — 생성은 경계를 올리기만 하고, 경계를 내리는 두 연산(한도를 높이는 PUT · 보이는 cin 의
// DELETE)은 숨은 행을 **먼저 지운다**(resource.js 의 update_action · delete_action). 그래서 "경계 이하" 를 지우는 일은
// 누가 언제 해도 보이는 행을 지우지 않는다.
//
// ── 비용 ────────────────────────────────────────────────────────────────────
//
// 한도 안이면 행을 읽지 않는다 — 카운터를 이미 들고 있는 자리(컨테이너 조회 · discovery)는 질의가 없고, 모르는
// 자리(cin 대상 조회)는 cnt PK 한 행이다. 넘었으면 숨길 건수(k)와 보이는 건수(win) 중 작은 쪽만큼 읽는다:
//   k ≤ win  오래된 쪽부터 k 건 — 보통 한도를 막 넘은 컨테이너다(스윕 사이의 몇 건)
//   k > win  새 쪽부터 win 건 — mni 를 낮춘 큰 컨테이너, mni 0
// 오래된 쪽은 카운터를 믿는다. 행이 모자라면(카운터가 부풀었다) 새 쪽으로 다시 센다 — 새 쪽은 행만 보므로 정확하다.
// la 는 경계 없이 판정한다(가장 새 행 하나는 mni < 1 이거나 그 cs 가 mbs 를 넘을 때만 숨는다).
//
// ── 지우기(purge) ───────────────────────────────────────────────────────────
//
// 경계를 한 번 구하고 그 이하를 PURGE_CHUNK 건씩 지운다. 지우는 것이 보이는 행이 아님을 보증하는 장치가 둘이다:
//   - 카운터 트리거(026)가 있으면 오래된 쪽 경계를 **한 문장으로 다시 확인**한다(select_cin_upto_stats — 카운터 ·
//     한도 · 경계 이하의 개수와 바이트를 같은 스냅숏에서). 여러 문장에 걸쳐 센 경계는 그 사이 다른 정리 주체가 지운
//     행만큼 밀릴 수 있어서다. 확인이 안 되면 새 쪽으로 다시 센다.
//   - 트리거가 없으면(앱이 센다) 카운터가 행과 다른 문장에서 바뀌어 한 문장 안에서도 어긋날 수 있다. 새 쪽으로만 센다.
// 숨은 행을 지우는 것은 보이는 상태를 바꾸지 않으므로 부모 st 를 올리지 않는다(숨는 순간인 생성이 이미 올렸다).
// 트리거가 있으면 카운터는 지운 문장 안에서 트리거가 내리고, 없으면 실제로 지운 건수와 그 cs 만 상대로 내린다.

var db_sql = require('./sql_action');

var PAGE = 500;          // 경계를 찾을 때 한 질의에 읽는 행의 상한
var PURGE_CHUNK = 10;    // 한 문장에 지우는 행 — 배포 cin 표에서 행당 약 40ms 라 잠금을 오래 쥐지 않게

function num(v) {
    var x = parseInt(v, 10);
    return isFinite(x) ? x : NaN;
}

// 카운터와 한도를 수로 — 한도를 모르면 null(아무것도 숨기지 않는다. 모르는 값을 "한도 0" 으로 읽으면 전부 숨는다)
function counters_of(row) {
    if (!row) { return null; }
    var c = { cni: num(row.cni), cbs: num(row.cbs), mni: num(row.mni), mbs: num(row.mbs) };
    if (!isFinite(c.mni) || !isFinite(c.mbs)) { return null; }
    if (!isFinite(c.cni)) { c.cni = 0; }
    if (!isFinite(c.cbs)) { c.cbs = 0; }
    return c;
}

function over(c) {
    return !!c && (c.cni > c.mni || c.cbs > c.mbs);
}

// 행이 경계 이하인가 — (ct, ri) 순서. ct 는 YYYYMMDDTHHmmss 라 글자 순서가 곧 시간 순서다.
function hidden(w, row) {
    if (!w || !row) { return false; }
    var ct = String(row.ct);
    return ct < w.ct || (ct === w.ct && String(row.ri) <= w.ri);
}

function edge(row) {
    return { ct: String(row.ct), ri: String(row.ri) };
}

// 새 쪽부터 — 최신부터 세어 mni 건을 넘거나 mbs 를 넘는 첫 행이 경계다. 행만 보므로 카운터가 틀려도 정확하다.
function from_newest(conn, pi, c, win, tick, cb) {
    var v = 0, vb = 0, after = null, n = Math.min(win + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'desc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                var cs = num(rows[i].cs) || 0;
                if (v + 1 > c.mni || vb + cs > c.mbs) {
                    var w = edge(rows[i]);
                    w.cni = v; w.cbs = vb; w.side = 'desc';
                    return cb(null, w);
                }
                v++; vb += cs;
            }
            if (rows.length < n) { return cb(null, null); }   // 다 셌는데 넘지 않았다 — 숨은 것이 없다
            after = edge(rows[rows.length - 1]);
            n = PAGE;
            page();
        });
    })();
}

// 오래된 쪽부터 — 숨길 만큼(남은 개수 ≤ mni, 남은 바이트 ≤ mbs)을 채우는 행이 경계다. 카운터를 믿는다.
function from_oldest(conn, pi, c, k, win, tick, cb) {
    var h = 0, hb = 0, after = null, n = Math.min(k + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'asc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                h++; hb += num(rows[i].cs) || 0;
                if (c.cni - h <= c.mni && c.cbs - hb <= c.mbs) {
                    var w = edge(rows[i]);
                    w.cni = c.cni - h; w.cbs = c.cbs - hb; w.side = 'asc'; w.cs = num(rows[i].cs) || 0;
                    return cb(null, w);
                }
            }
            if (rows.length < n) { return from_newest(conn, pi, c, win, tick, cb); }   // 행이 모자라다 — 카운터가 부풀었다
            after = edge(rows[rows.length - 1]);
            n = PAGE;
            page();
        });
    })();
}

function no_tick() { }

// 카운터 c 로 경계를 구한다. opts.newest 면 새 쪽으로만. opts.onProgress 는 한 쪽(PAGE)을 읽을 때마다 부른다 —
// 숨은 cin 이 수백만 건이면 여기가 몇 분 걸리고, 주기 작업의 감시가 그것을 굳은 것으로 보면 안 된다.
function boundary(conn, pi, c, opts, cb) {
    if (!over(c)) { return cb(null, null); }
    var tick = (opts && opts.onProgress) || no_tick;
    var k_cnt = Math.max(0, c.cni - c.mni);
    var k_b = 0;
    if (c.cbs > c.mbs) {
        var avg = (c.cni > 0) ? c.cbs / c.cni : 1;
        k_b = (avg > 0) ? Math.ceil((c.cbs - c.mbs) / avg) : c.cni;
    }
    var k = Math.max(k_cnt, k_b);
    var win = Math.max(0, c.cni - k);
    if (!(opts && opts.newest) && k <= win) { return from_oldest(conn, pi, c, k, win, tick, cb); }
    from_newest(conn, pi, c, win, tick, cb);
}

// 컨테이너 pi 의 경계 — 카운터를 읽고(cnt PK 한 행) 넘었으면 행을 읽는다.
function window(conn, pi, cb) {
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!over(c)) { return cb(null, null); }
        boundary(conn, pi, c, {}, cb);
    });
}

// 요청 대상(app.js 의 대상 조회가 준 행)이 숨은 cin 인가. cin 이 아니면 묻지 않는다.
function target_hidden(conn, row, cb) {
    if (!row || String(row.ty) !== '4') { return cb(null, false); }
    window(conn, row.pi, function (err, w) {
        if (err) { return cb(err, w); }
        cb(null, hidden(w, row));
    });
}

// la — 가장 새 cin. 숨는 것은 mni 가 1 보다 작거나 그 cs 가 mbs 를 넘을 때뿐이라 경계를 구하지 않는다.
// parent 는 요청 대상 행(컨테이너)이다. 컨테이너가 아니면 지금까지와 같다.
function select_latest(conn, parent, out, cb) {
    db_sql.select_latest_resource(conn, parent, 0, out, function (code) {
        if (code !== '200' || String(parent.ty) !== '3' || out.length === 0) { return cb(code); }
        var c = counters_of(parent);
        if (c && (c.mni < 1 || (num(out[0].cs) || 0) > c.mbs)) { out.length = 0; }
        cb(code);
    });
}

// ol — 넘쳤으면 경계 다음 행, 아니면 가장 오래된 행.
function select_oldest(conn, parent, out, cb) {
    var child_ty = parseInt(parent.ty, 10) + 1;
    var c = (String(parent.ty) === '3') ? counters_of(parent) : null;
    if (!over(c)) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
    boundary(conn, parent.ri, c, {}, function (err, w) {
        if (err) {
            console.error('[cin_window] ol 경계 실패 ri=' + parent.ri + ' : ' + ((w && w.message) || w));
            return cb('500-1');
        }
        if (!w) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
        db_sql.select_oldest_after(conn, parent.ri, child_ty, w, out, cb);
    });
}

// 컨테이너 표현 — cni · cbs 를 보이는 것으로 고친다. 넘지 않았으면 질의가 없다.
function present(conn, row, cb) {
    var c = counters_of(row);
    if (!over(c)) { return cb(null); }
    boundary(conn, row.ri, c, {}, function (err, w) {
        if (err) { return cb(err, w); }
        if (w) { row.cni = w.cni; row.cbs = w.cbs; }
        cb(null);
    });
}

// discovery 결과(ri → 행, 키 순서가 응답 순서)에서 숨은 cin 을 뺀다. with_cnt 면 결과의 컨테이너 행도 표현을 고친다
// (rcn=4·5·6 은 속성을 내고 fu=1 은 주소만 낸다). 부모 컨테이너가 결과에 있으면 그 행의 카운터를 쓰고, 없으면 한 질의로
// 읽는다. 넘은 컨테이너만 경계를 구한다. callback(err, { removed })
function filter_found(conn, found, with_cnt, cb) {
    var keys = Object.keys(found);
    var cins = {};       // pi → [ri]
    var targets = [];    // 경계를 볼 컨테이너
    var counters = {};
    var missing = [];
    var removed = 0;

    keys.forEach(function (key) {
        var row = found[key];
        var ty = String(row.ty);
        if (ty === '4' && row.pi) {
            if (!cins[row.pi]) { cins[row.pi] = []; targets.push(row.pi); }
            cins[row.pi].push(key);
        }
        else if (ty === '3' && with_cnt && targets.indexOf(key) < 0) {
            targets.push(key);
        }
    });
    if (targets.length === 0) { return cb(null, { removed: 0 }); }

    targets.forEach(function (ri) {
        var row = found[ri];
        if (row && String(row.ty) === '3') { counters[ri] = counters_of(row); }
        else { missing.push(ri); }
    });

    function each(i) {
        if (i >= targets.length) { return cb(null, { removed: removed }); }
        var ri = targets[i];
        if (!over(counters[ri])) { return each(i + 1); }
        boundary(conn, ri, counters[ri], {}, function (err, w) {
            if (err) { return cb(err, w); }
            if (w) {
                (cins[ri] || []).forEach(function (key) {
                    if (hidden(w, found[key])) { delete found[key]; removed++; }
                });
                if (with_cnt && found[ri] && String(found[ri].ty) === '3') {
                    found[ri].cni = w.cni;
                    found[ri].cbs = w.cbs;
                }
            }
            each(i + 1);
        });
    }

    if (missing.length === 0) { return each(0); }
    db_sql.select_cnt_counters_in(conn, missing, function (err, rows) {
        if (err) { return cb(err, rows); }
        (rows || []).forEach(function (r) { counters[r.ri] = counters_of(r); });
        each(0);
    });
}

// 경계 이하를 지운다. opts.budgetMs 를 넘기면 그 조각을 끝으로 멈춘다(done: false — 남은 것은 다음에).
// opts.onProgress 는 경계를 한 쪽 읽거나 한 조각 지울 때마다 부른다. callback(err, { deleted, done })
function purge(conn, pi, opts, cb) {
    var o = opts || {};
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var t0 = Date.now();
    var by_trigger = !!global.cnt_counter_trigger;
    var tick = o.onProgress || no_tick;
    var deleted = 0;

    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!over(c)) { return cb(null, { deleted: 0, done: true }); }

        boundary(conn, pi, c, { newest: !by_trigger, onProgress: tick }, function (e1, w) {
            if (e1) { return cb(e1, w); }
            if (!w) { return cb(null, { deleted: 0, done: true }); }
            if (w.side !== 'asc') { return go(w); }

            // 오래된 쪽 경계는 여러 문장에 걸쳐 셌다 — 한 문장으로 다시 확인한다
            db_sql.select_cin_upto_stats(conn, pi, w, function (e2, srows) {
                if (e2) { return cb(e2, srows); }
                var s = srows && srows[0];
                var sc = counters_of(s);
                var ok = !!sc && ((sc.cni - (num(s.n_le) || 0)) >= sc.mni ||
                                  (sc.cbs - (num(s.s_le) || 0) + w.cs) > sc.mbs);
                if (ok) { return go(w); }
                boundary(conn, pi, sc || c, { newest: true, onProgress: tick }, function (e3, w2) {
                    if (e3) { return cb(e3, w2); }
                    if (!w2) { return cb(null, { deleted: 0, done: true }); }
                    go(w2);
                });
            });
        });
    });

    function go(w) {
        (function chunk() {
            take(w, function (err, n, full) {
                if (err) { return cb(err, n); }
                deleted += n;
                tick();
                if (!full) { return cb(null, { deleted: deleted, done: true }); }
                if (Date.now() - t0 > budget) { return cb(null, { deleted: deleted, done: false }); }
                chunk();
            });
        })();
    }

    // 한 조각 — callback(err, 지운 건수, 조각을 다 채웠는가)
    function take(w, callback) {
        if (by_trigger) {
            db_sql.delete_cin_upto(conn, pi, w, PURGE_CHUNK, function (err, n) {
                if (err) { return callback(err, n); }
                callback(null, n, n >= PURGE_CHUNK);
            });
            return;
        }
        db_sql.select_cin_upto(conn, pi, w, PURGE_CHUNK, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            var n = 0, bytes = 0;
            (function one(i) {
                if (i >= rows.length) {
                    if (n === 0) { return callback(null, 0, rows.length >= PURGE_CHUNK); }
                    // 실제로 지운 것만 내린다 — 다른 정리 주체가 먼저 지운 행은 affectedRows 가 0 이다
                    return db_sql.decrement_cnt_counters(conn, pi, n, bytes, function (e2, r2) {
                        if (e2) {
                            console.error('[cin_window] 카운터 감산 실패 pi=' + pi + ' : ' + ((r2 && r2.message) || r2));
                        }
                        callback(null, n, rows.length >= PURGE_CHUNK);
                    });
                }
                db_sql.delete_cin_one(conn, rows[i].ri, function (e1, affected) {
                    if (e1) { return callback(e1, affected); }
                    if (affected) { n++; bytes += num(rows[i].cs) || 0; }
                    one(i + 1);
                });
            })(0);
        });
    }
}

exports.PAGE = PAGE;
exports.PURGE_CHUNK = PURGE_CHUNK;
exports.over = over;
exports.hidden = hidden;
exports.window = window;
exports.target_hidden = target_hidden;
exports.select_latest = select_latest;
exports.select_oldest = select_oldest;
exports.present = present;
exports.filter_found = filter_found;
exports.purge = purge;
