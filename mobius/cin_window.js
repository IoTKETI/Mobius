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
// (sql_action 의 purge_sweep → 여기의 purge). 카운터(cni · cbs)는 숨은 행까지 센 cin 행의 물리 개수이고, 스윕은 카운터가 한도를
// 넘은 컨테이너와 숨김 경계(cnt_hide)가 있는 컨테이너를 고른다.
//
// ── 무엇이 숨는가 ───────────────────────────────────────────────────────────
//
// 보이는 것 = 최신부터 센 mni 건 안이면서, 최신부터 더한 cs 가 mbs 를 넘지 않는 범위. 그 밖(더 오래된 것)은 숨는다.
// 순서는 (ct, ri) — la · ol 과 같고 인덱스 idx_lookup_pi_ty_ct (pi, ty, ct + PK ri) 의 순서다. ct 는 초 단위라 같은
// 초에 만든 cin 은 ri 로 줄을 세운다(ATS 의 두 이름 ContentInstance · ContentInstance2 도 그 순서다).
//
// ── 숨김 경계 b (표 cnt_hide, migrations/031) ──────────────────────────────
//
// 컨테이너마다 숨김 경계 b = (ct, ri) 와 b 이하에 남은 cin 의 건수 hn · 바이트 hb 를 둘 수 있다(컨테이너마다 한 행).
// b 이하는 한도와 상관없이 숨고, 위의 규칙(mni · mbs)은 b 보다 **새** cin 에만 적용한다. b 보다 새 cin 의 건수 · 바이트는
// cni - hn, cbs - hb 이고 0 아래면 0 이다(hn 이 어긋나도 음수가 되지 않는다). 이것은 b 이하를 먼저 지우고 남은 cin 에 한도를
// 적용한 것과 같은 덩어리를 낸다 — 보이는 범위는 최신부터 이어지는 한 덩어리라서다. 한도를 모르면(수가 아니면) 그 한도로는
// 숨기지 않지만 b 이하는 그래도 숨는다.
//
// **부모 컨테이너가 없는 cin 은 언제나 숨는다** — 컨테이너를 지우면 cin 은 그 자리에 두고(mobius/trash.js) 경로만 비운다. 부모의
// lookup 행이 컨테이너로 있는지를 본다. cnt 행만 없는 컨테이너(옛 생성 실패가 남긴 것)의 cin 은 숨기지 않는다.
//
// 경계 w = { ct, ri, cni, cbs } — (ct, ri) 가 w 이하인 행이 숨는다. cni · cbs 는 **보이는** 개수와 바이트다. 실제로 쓰는
// 경계 E 는 b 위에서 구한 경계가 있으면 그것, 없으면 b 다(edge_of). null 이면 숨은 것이 없다(b 가 없고 한도 안 · 한도를
// 모름 · 카운터가 부풀어 있고 실제는 한도 안).
//
// 한 번 숨은 행은 계속 숨는다 — 생성은 경계를 올리기만 하고, 경계를 내리는 두 연산(한도를 높이는 PUT · 보이는 cin 의
// DELETE)은 숨은 행을 지우지 않고 그 순간의 실제 경계를 b 로 **저장한다**(freeze). 그래서 "경계 이하" 를 지우는 일은 누가
// 언제 해도 보이는 행을 지우지 않는다.
//
// b 는 이 파일이 DB 에서 읽는다 — 리소스 행에 실어 나르지 않는다. 행은 makeObject 와 JSON 복사를 거쳐 여기 닿는데, 숨은
// 필드가 어느 복사에서 빠지면 오류 없이 틀린 개수가 나가고, 실린 값은 응답 · 알림에 샌다.
//
// ── 비용 ────────────────────────────────────────────────────────────────────
//
// 넘지 않았으면 cin 행을 읽지 않는다. 카운터 · 한도와 b 는 cnt · cnt_hide 의 PK 한 행이다 — cin 대상 조회 · 컨테이너 표현 ·
// ol 은 select_cni_parent(cnt_hide LEFT JOIN) 한 번, la 는 cnt_hide 한 번, discovery 는 결과의 컨테이너로 cnt_hide 를 한 번
// (결과에 없는 부모는 select_cnt_counters_in 이 b 까지 싣는다). 컨테이너 표현은 행이 카운터를 들고 있어도 다시 읽는다 —
// b 가 행에 없어서다. 넘었으면 b 보다 새 cin 가운데 숨길 건수(k)와 보이는 건수(win) 중 작은 쪽만큼 읽는다:
//   k ≤ win  오래된 쪽부터(b 다음부터) k 건 — 보통 한도를 막 넘은 컨테이너다(스윕 사이의 몇 건)
//   k > win  새 쪽부터 win 건 — mni 를 낮춘 큰 컨테이너, mni 0. b 에 닿으면 멈춘다(b 위에는 숨길 것이 없다 — E 는 b)
// 오래된 쪽은 카운터를 믿는다. 행이 모자라면(카운터가 부풀었다) 새 쪽으로 다시 센다 — 새 쪽은 행만 보므로 정확하다.
// E 가 b 이면 보이는 개수는 카운터(cni - hn)다 — hn 이 어긋나면 그만큼 틀리고, 스윕이 b 이하를 다 지워 b 가 없어질 때 사라진다.
// la 는 경계를 구하지 않는다(가장 새 행 하나는 b 이하이거나, mni < 1 이거나 그 cs 가 mbs 를 넘을 때만 숨는다).
//
// ── 지우기(purge) ───────────────────────────────────────────────────────────
//
// 숨은 cin 을 지우는 것은 주기 스윕 하나다(sql_action 의 purge_sweep → delete_oldest → 여기). 요청 경로는 부르지 않는다
// (test/core-invariants). 두 단계이고, 한 조각(PURGE_CHUNK 건)이 트랜잭션 하나다. 조각마다 컨테이너의 lookup 행을 **먼저**
// 잠근다 — 경계를 세우는 freeze 와 cin 생성(029 의 트리거)이 같은 행을 잠가, 조각을 지우는 동안 경계가 바뀌지 않는다. 잠금
// 순서는 lookup → cnt → cnt_hide 다(029 의 규칙, freeze · 컨테이너 삭제와 같다).
//
//   1단계 — b 가 있으면 b 이하를 오래된 것부터 지운다. 조각마다 cnt_hide 행을 잠금 안에서 다시 읽고, b 이하 PURGE_CHUNK 건을
//     읽어(ri, cs) ri 로 지운 뒤 **실제로 지운 행 중 cin 행이 있던 것**의 건수 · 바이트만큼 hn · hb 를 내린다(트리거가 없으면
//     cni · cbs 도 같은 트랜잭션에서 먼저). cin 행이 없는 고아 lookup 행도 지우지만 세지 않는다 — 카운터와 hn 은 cin 행
//     단위다(remove). b 이하는 이 단계만 지운다 — 2단계가 지우면 hn 을 줄이지 않고 지우게 되어 보이는 건수가 그만큼 틀린다.
//     읽은 것이 PURGE_CHUNK 보다 적으면 b 이하가 남지 않은 것이다 — 같은 트랜잭션에서 cnt_hide 행을 지우고 2단계로 간다. hn 이
//     어긋나 있어도(설계 4.7) 지우므로 그 오차는 경계와 함께 사라진다.
//   2단계 — b 가 없을 때. 실제 경계 w 를 한 번 구하고 그 이하를 PURGE_CHUNK 건씩 지운다. 조각마다 잠금 안에서 cnt_hide 행이 없는지
//     본다 — 그사이 두 연산(한도 PUT · cin DELETE)이 경계를 세웠으면 쓰지 않고 멈춘다(done: false — 다음 바퀴가 1단계부터).
//     지우는 법은 1단계와 같다 — w 이하 PURGE_CHUNK 건을 비잠금 읽기로 골라 ri 로 한 건씩 지우고 실제로 지운 cin 행만 센다(두 모드
//     같은 코드). 범위 DELETE 는 w 너머의 커밋 안 된 같은 초 cin 을 기다려 생성과 교착했다(take 의 주석).
//     지우는 것이 보이는 행이 아님을 보증하는 장치가 둘이다:
//   - 카운터 트리거(026)가 있으면 오래된 쪽 경계를 **한 문장으로 다시 확인**한다(select_cin_upto_stats — 카운터 ·
//     한도 · 경계 이하의 개수와 바이트를 같은 스냅숏에서). 여러 문장에 걸쳐 센 경계는 그 사이 다른 정리 주체가 지운
//     행만큼 밀릴 수 있어서다 — 밀린 w 는 보이는 행을 가리킨다. 지우는 법과 상관없이 w 를 고르는 일이라 점 삭제로 바꾼 뒤에도
//     둔다. 확인이 안 되면 새 쪽으로 다시 센다.
//   - 트리거가 없으면(앱이 센다) 카운터가 행과 다른 문장에서 바뀌어 한 문장 안에서도 어긋날 수 있다. 새 쪽으로만 센다.
// 숨은 행을 지우는 것은 보이는 상태를 바꾸지 않으므로 부모 st 를 올리지 않는다(숨는 순간인 생성이 이미 올렸다).
// 트리거가 있으면 카운터는 지운 문장 안에서 트리거가 내리고(cin 행이 있을 때만), 없으면 실제로 지운 cin 행의 건수와 그 cs 만
// 상대로 내린다.
// 조각 안의 실패는 그 조각을 되돌리고 올린다 — MySQL 은 교착이면 트랜잭션 전체를 이미 되돌렸으므로, 삼키고 커밋하면 지운 행과
// 내린 카운터가 갈린다.

var db_sql = require('./sql_action');
var db = require('./db');

var PAGE = 500;          // 경계를 찾을 때 한 질의에 읽는 행의 상한
var PURGE_CHUNK = 10;    // 한 조각(트랜잭션)에 지우는 행 — 배포 cin 표에서 행당 약 40ms 라 잠금을 오래 쥐지 않게

function num(v) {
    var x = parseInt(v, 10);
    return isFinite(x) ? x : NaN;
}

// 개수 — 수가 아니거나 0 아래면 0. SQLite 는 cni · cbs · hn · hb 가 TEXT 라 문자열로 온다.
function count(v) {
    var x = num(v);
    return (x > 0) ? x : 0;
}

// 숨김 경계 b — { ct, ri, hn, hb } 또는 null. ri 는 b 인 cin 의 것이다(컨테이너가 아니다).
function hide_of(ct, ri, hn, hb) {
    if (ct == null || ri == null) { return null; }
    return { ct: String(ct), ri: String(ri), hn: count(hn), hb: count(hb) };
}

// cnt_hide 의 행을 b 로 — 그 행의 ri 는 컨테이너이고 b 인 cin 은 cri 다
function hide_of_row(r) {
    return r ? hide_of(r.ct, r.cri, r.hn, r.hb) : null;
}

// 카운터 · 한도 · b 를 수로. c = { pcni, pcbs, cni, cbs, mni, mbs, h }
//   pcni · pcbs  저장된 물리 개수(숨은 cin 까지 — 수가 아니면 0)
//   h            b — row.hct · row.hri(select_cni_parent · select_cnt_counters_in 의 LEFT JOIN)에서. 따로 읽었으면 h 로 준다
//   cni · cbs    b 보다 새 cin 의 건수 · 바이트 = max(0, pcni - hn), max(0, pcbs - hb). 한도 판단과 경계 계산은 이 값으로 한다
//   mni · mbs    수가 아니면 Infinity — 모르는 한도로는 숨기지 않는다(모르는 값을 "한도 0" 으로 읽으면 전부 숨는다).
//                null 을 돌려주지 않는 것은 b 이하가 그래도 숨어야 해서다
function counters_of(row, h) {
    if (!row) { return null; }
    if (h === undefined) { h = hide_of(row.hct, row.hri, row.hn, row.hb); }
    var pcni = count(row.cni), pcbs = count(row.cbs);
    var mni = num(row.mni), mbs = num(row.mbs);
    return {
        pcni: pcni,
        pcbs: pcbs,
        cni: Math.max(0, pcni - (h ? h.hn : 0)),
        cbs: Math.max(0, pcbs - (h ? h.hb : 0)),
        mni: isFinite(mni) ? mni : Infinity,
        mbs: isFinite(mbs) ? mbs : Infinity,
        h: h
    };
}

function over(c) {
    return !!c && (c.cni > c.mni || c.cbs > c.mbs);
}

// 부모 컨테이너가 없다 — 그 아래 cin 이 모두 숨는 경계
var GONE = { gone: true };

// 행이 경계 이하인가 — (ct, ri) 순서. ct 는 YYYYMMDDTHHmmss 라 글자 순서가 곧 시간 순서다.
function hidden(w, row) {
    if (!w || !row) { return false; }
    if (w.gone) { return true; }
    var ct = String(row.ct);
    return ct < w.ct || (ct === w.ct && String(row.ri) <= w.ri);
}

function edge(row) {
    return { ct: String(row.ct), ri: String(row.ri) };
}

// 새 쪽부터 — 최신부터 세어 mni 건을 넘거나 mbs 를 넘는 첫 행이 경계다. 행만 보므로 카운터가 틀려도 정확하다.
// b 에 닿으면 b 보다 새 것을 다 센 것이다 — 넘지 않았으니 b 위에는 숨길 것이 없다(null, 실제 경계는 b).
function from_newest(conn, pi, c, win, tick, cb) {
    var v = 0, vb = 0, after = null, n = Math.min(win + 1, PAGE);
    (function page() {
        db_sql.select_cin_side(conn, pi, 'desc', after, n, function (err, rows) {
            if (err) { return cb(err, rows); }
            tick();
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                if (hidden(c.h, rows[i])) { return cb(null, null); }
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
// b 가 있으면 b 다음부터 읽는다 — c.cni · c.cbs 는 b 보다 새 cin 만 센 값이라 b 이하를 세면 경계가 그만큼 당겨진다.
function from_oldest(conn, pi, c, k, win, tick, cb) {
    var h = 0, hb = 0, after = c.h ? edge(c.h) : null, n = Math.min(k + 1, PAGE);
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

// 카운터 c 로 b 보다 새 cin 에서 경계를 구한다(없으면 null — b 위에는 숨길 것이 없다). opts.newest 면 새 쪽으로만.
// opts.onProgress 는 한 쪽(PAGE)을 읽을 때마다 부른다 — 숨은 cin 이 수백만 건이면 여기가 몇 분 걸리고, 주기 작업의
// 감시가 그것을 굳은 것으로 보면 안 된다.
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

// 실제 경계 E — b 위에서 구한 경계가 있으면 그것, 없으면 b(보이는 개수는 b 보다 새 cin 의 카운터), b 도 없으면 null.
function edge_of(conn, pi, c, opts, cb) {
    if (!c) { return cb(null, null); }
    boundary(conn, pi, c, opts, function (err, w) {
        if (err) { return cb(err, w); }
        if (w) { return cb(null, w); }
        if (c.h) { return cb(null, { ct: c.h.ct, ri: c.h.ri, cni: c.cni, cbs: c.cbs, side: 'stored' }); }
        cb(null, null);
    });
}

// 컨테이너 pi 의 실제 경계 — 카운터와 b 를 읽고(cnt · cnt_hide PK 한 행) 넘었으면 행을 읽는다.
// 카운터가 없을 때만 그 경로에 컨테이너가 있는지 한 번 더 묻는다 — 없으면 GONE 이다.
function window(conn, pi, cb) {
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        if (!rows || rows.length === 0) {
            return db_sql.select_containers_in(conn, [pi], function (e2, found) {
                if (e2) { return cb(e2, found); }
                cb(null, found.length ? null : GONE);
            });
        }
        edge_of(conn, pi, counters_of(rows && rows[0]), {}, cb);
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

// la — 가장 새 cin. 숨는 것은 b 이하이거나, mni 가 1 보다 작거나 그 cs 가 mbs 를 넘을 때뿐이라 경계를 구하지 않는다.
// b 만 cnt_hide 에서 한 번 읽는다. parent 는 요청 대상 행(컨테이너)이다. 컨테이너가 아니면 지금까지와 같다.
function select_latest(conn, parent, out, cb) {
    db_sql.select_latest_resource(conn, parent, 0, out, function (code) {
        if (code !== '200' || String(parent.ty) !== '3' || out.length === 0) { return cb(code); }
        db_sql.select_cnt_hide_in(conn, [parent.ri], function (err, rows) {
            if (err) {
                console.error('[cin_window] la 경계 읽기 실패 ri=' + parent.ri + ' : ' + ((rows && rows.message) || rows));
                return cb('500-1');
            }
            var h = hide_of_row(rows && rows[0]);
            var c = counters_of(parent, h);
            if (hidden(h, out[0]) || c.mni < 1 || (num(out[0].cs) || 0) > c.mbs) { out.length = 0; }
            cb(code);
        });
    });
}

// ol — 실제 경계가 있으면 그 다음 행, 없으면 가장 오래된 행. 컨테이너면 카운터와 b 를 다시 읽는다(행에 b 가 없다).
function select_oldest(conn, parent, out, cb) {
    var child_ty = parseInt(parent.ty, 10) + 1;
    if (String(parent.ty) !== '3') { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
    function failed(r) {
        console.error('[cin_window] ol 경계 실패 ri=' + parent.ri + ' : ' + ((r && r.message) || r));
        cb('500-1');
    }
    db_sql.select_cni_parent(conn, parent.ri, function (err, rows) {
        if (err) { return failed(rows); }
        edge_of(conn, parent.ri, counters_of(rows && rows[0]), {}, function (e2, w) {
            if (e2) { return failed(w); }
            if (!w) { return db_sql.select_oldest_resource(conn, child_ty, parent.ri, out, cb); }
            db_sql.select_oldest_after(conn, parent.ri, child_ty, w, out, cb);
        });
    });
}

// 컨테이너 표현 — cni · cbs 를 보이는 것으로 고친다. 행의 카운터를 쓰지 않고 select_cni_parent 로 다시 읽는다 — b 가
// 행에 없어서다(행에 실어 나르지 않는다, 머리말). 실제 경계가 없으면 행을 건드리지 않는다(저장값이 곧 보이는 개수다).
function present(conn, row, cb) {
    db_sql.select_cni_parent(conn, row.ri, function (err, rows) {
        if (err) { return cb(err, rows); }
        edge_of(conn, row.ri, counters_of(rows && rows[0]), {}, function (e2, w) {
            if (e2) { return cb(e2, w); }
            if (w) { row.cni = w.cni; row.cbs = w.cbs; }
            cb(null);
        });
    });
}

// discovery 결과(ri → 행, 키 순서가 응답 순서)에서 숨은 cin 을 뺀다. with_cnt 면 결과의 컨테이너 행도 표현을 고친다
// (rcn=4·5·6 은 속성을 내고 fu=1 은 주소만 낸다). 부모 컨테이너가 결과에 있으면 그 행의 카운터에 cnt_hide 에서 한 번에
// 읽은 b 를 붙이고, 없으면 카운터와 b 를 한 질의(select_cnt_counters_in)로 읽는다. 넘었거나 b 가 있는 컨테이너만 경계를
// 구한다. callback(err, { removed })
function filter_found(conn, found, with_cnt, cb) {
    var keys = Object.keys(found);
    var cins = {};       // pi → [ri]
    var targets = [];    // 경계를 볼 컨테이너 — 한 번씩(컨테이너가 자기 cin 보다 앞에 오면 두 갈래가 다 넣으려 한다)
    var is_target = {};
    var counters = {};
    var in_result = [];  // 결과에 있는 컨테이너 — b 만 읽는다
    var missing = [];    // 결과에 없는 부모 — 카운터와 b 를 읽는다
    var removed = 0;

    function add_target(ri) {
        if (is_target[ri]) { return; }
        is_target[ri] = true;
        targets.push(ri);
    }

    keys.forEach(function (key) {
        var row = found[key];
        var ty = String(row.ty);
        if (ty === '4' && row.pi) {
            if (!cins[row.pi]) { cins[row.pi] = []; }
            cins[row.pi].push(key);
            add_target(row.pi);
        }
        else if (ty === '3' && with_cnt) {
            add_target(key);
        }
    });
    if (targets.length === 0) { return cb(null, { removed: 0 }); }

    targets.forEach(function (ri) {
        var row = found[ri];
        if (row && String(row.ty) === '3') { in_result.push(ri); }
        else { missing.push(ri); }
    });

    function each(i) {
        if (i >= targets.length) { return cb(null, { removed: removed }); }
        var ri = targets[i];
        var c = counters[ri];
        if (!c || (!over(c) && !c.h)) { return each(i + 1); }   // 넘지 않았고 b 도 없다 — 숨은 것이 없다
        edge_of(conn, ri, c, {}, function (err, w) {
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

    function read_in_result(next) {
        if (in_result.length === 0) { return next(); }
        db_sql.select_cnt_hide_in(conn, in_result, function (err, rows) {
            if (err) { return cb(err, rows); }
            var hides = {};
            (rows || []).forEach(function (r) { hides[r.ri] = hide_of_row(r); });
            in_result.forEach(function (ri) { counters[ri] = counters_of(found[ri], hides[ri] || null); });
            next();
        });
    }

    function read_missing(next) {
        if (missing.length === 0) { return next(); }
        db_sql.select_cnt_counters_in(conn, missing, function (err, rows) {
            if (err) { return cb(err, rows); }
            (rows || []).forEach(function (r) { counters[r.ri] = counters_of(r); });
            drop_parentless(next);
        });
    }

    // 카운터를 못 읽은 부모는 그 경로에 컨테이너가 있는지 묻고, 없으면 그 cin 을 모두 뺀다
    function drop_parentless(next) {
        var unknown = missing.filter(function (ri) { return !counters[ri] && cins[ri]; });
        if (unknown.length === 0) { return next(); }
        db_sql.select_containers_in(conn, unknown, function (err, rows) {
            if (err) { return cb(err, rows); }
            var there = Object.create(null);
            rows.forEach(function (r) { there[r.ri] = true; });
            unknown.forEach(function (ri) {
                if (there[ri]) { return; }
                cins[ri].forEach(function (key) { delete found[key]; removed++; });
            });
            next();
        });
    }

    read_in_result(function () { read_missing(function () { each(0); }); });
}

// 잠금 안에서 본 대상이 숨은 cin 이었다는 표시 — 트랜잭션을 되돌리는 결과로 쓴다. finish(true, 오류) 와 가르려고 이 모듈
// 안의 객체 하나로 둔다(오류 객체와 같은 모양이면 "되돌린 실패" 로 읽힌다).
var HIDDEN = {};

// 경계를 내리는 두 연산(본문에 mni · mbs 가 있는 컨테이너 PUT · cin 의 DELETE)의 트랜잭션. 숨은 cin 을 지우지 않고 그 순간의
// 실제 경계를 b 로 저장한 뒤, 같은 트랜잭션에서 act(t, done) 로 그 연산의 쓰기를 한다.
//   1. 컨테이너 pi 의 lookup 행을 잠근다 — cin 생성은 트리거가 부모 lookup 행을 잠그므로(029) 경계를 구하고 쓰는 동안 기다린다.
//      잠그지 않으면 경계를 구한 뒤 생긴 cin 이 한도를 넘겨 숨은 cin 이 하나 더 생기고, 그 뒤의 DELETE 가 그것을 다시 보이게 한다.
//      lookup 이 먼저다 — 한 컨테이너의 lookup · cnt · cnt_hide 를 함께 잠그면 lookup 을 먼저(migrations/029, 컨테이너 삭제가
//      lookup → CASCADE 순서라서). 아래 upsert · act 의 cnt · cnt_hide 는 그 뒤다.
//   2. 카운터 · 한도 · b 를 읽고(select_cni_parent) DB 에 있는 지금 한도로 실제 경계 E 를 구한다 — PUT 이면 새 한도를 쓰기 전이다.
//   3. target(지울 cin 의 { ct, ri })이 E 이하면 되돌리고 cb(null, { hidden: true }) — 대상 조회는 잠금 전이라 그 사이 생긴 cin 이
//      대상을 한도 밖으로 밀 수 있다. 숨은 cin 은 없는 것과 같으므로 아무것도 쓰지 않는다(사용자 결정 2026-12-24 — 호출부가 404).
//      그대로 지우면 그 cin 이 hn 에 들어간 채 사라져 경계가 치워질 때까지 보이는 건수가 하나 틀린다.
//   4. E 가 새로 구한 경계(저장된 b 보다 새 것)면 cnt_hide 에 쓴다 — hn · hb 는 보이지 않는 전부(cni · cbs 는 b 이하까지 센 물리
//      개수다). E 가 b 이거나 없으면 쓰지 않는다(있던 행은 그대로 — 새로 숨은 것이 없다).
//   5. act — 실패하면 경계까지 되돌린다. 성공하면 커밋하고 cb(null, { hidden: false, res })
//      act 는 카운터를 바꾸는 쓰기까지 여기서 끝낸다 — 2 의 경계는 오래된 쪽을 카운터로 세므로, 커밋과 카운터 갱신 사이에 틈이
//      있으면 그 틈의 freeze 가 하나 더 숨긴다. cin DELETE 는 행을 지우고 부모 갱신(update_parent_by_delete)까지 act 안에서 한다
//      (resource.js 의 delete_action).
// 실패는 cb(err, detail) — 아무것도 남지 않는다.
function freeze(conn, pi, target, act, cb) {
    db.transaction(conn, function (t, finish) {
        db_sql.lock_lookup_row(t, pi, function (e0, r0) {
            if (e0) { return finish(true, r0); }
            db_sql.select_cni_parent(t, pi, function (e1, rows) {
                if (e1) { return finish(true, rows); }
                var c = counters_of(rows && rows[0]);
                edge_of(t, pi, c, {}, function (e2, E) {
                    if (e2) { return finish(true, E); }
                    if (target && hidden(E, target)) { return finish(true, HIDDEN); }
                    if (!E || E.side === 'stored') { return act(t, finish); }
                    db_sql.upsert_cnt_hide(t, pi, { ct: E.ct, ri: E.ri },
                        Math.max(0, c.pcni - E.cni), Math.max(0, c.pcbs - E.cbs), function (e3, r3) {
                            if (e3) { return finish(true, r3); }
                            act(t, finish);
                        });
                });
            });
        });
    }, function (err, result) {
        if (err && result === HIDDEN) { return cb(null, { hidden: true }); }
        if (err) { return cb(err, result); }
        cb(null, { hidden: false, res: result });
    });
}

// 경계 이하를 지운다(머리말 「지우기」 — 1단계 b 이하, 2단계 b 가 없을 때 실제 경계 이하). opts.budgetMs 를 넘기면 그 조각을
// 끝으로 멈춘다(done: false — 남은 것은 다음 바퀴에). 2단계 도중 경계가 생겨 멈춰도 done: false 다.
// opts.onProgress 는 경계를 한 쪽 읽거나 한 조각 지울 때마다 부른다. callback(err, { deleted, done })
function purge(conn, pi, opts, cb) {
    var o = opts || {};
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var t0 = Date.now();
    var by_trigger = !!global.cnt_counter_trigger;
    var tick = o.onProgress || no_tick;
    var deleted = 0;

    function out_of_budget() { return Date.now() - t0 > budget; }

    // b 가 있는지는 카운터와 같이 읽는다(select_cni_parent 의 LEFT JOIN) — b 가 없는 컨테이너(넘은 것 대부분)는 1단계의 트랜잭션을
    // 열지 않는다. 1단계는 조각마다 잠금 안에서 다시 읽으므로 여기서 본 b 가 낡아도 된다.
    db_sql.select_cni_parent(conn, pi, function (err, rows) {
        if (err) { return cb(err, rows); }
        var c = counters_of(rows && rows[0]);
        if (!c || !c.h) { return above(c); }
        below(function () {
            // 1단계가 지운 만큼 카운터가 줄었다 — 다시 읽는다
            db_sql.select_cni_parent(conn, pi, function (e2, rows2) {
                if (e2) { return cb(e2, rows2); }
                above(counters_of(rows2 && rows2[0]));
            });
        });
    });

    // 1단계 — b 이하를 오래된 것부터. b 이하가 남지 않아 경계 행을 지웠으면 next()
    function below(next) {
        (function chunk() {
            db.transaction(conn, function (t, finish) {
                db_sql.lock_lookup_row(t, pi, function (e0, r0) {
                    if (e0) { return finish(true, r0); }
                    db_sql.select_cnt_hide_in(t, [pi], function (e1, hrows) {
                        if (e1) { return finish(true, hrows); }
                        var h = hide_of_row(hrows && hrows[0]);
                        if (!h) { return finish(null, { n: 0, last: true }); }   // 그사이 없어졌다 — 2단계로
                        db_sql.select_cin_upto(t, pi, { ct: h.ct, ri: h.ri }, PURGE_CHUNK, function (e2, crows) {
                            if (e2) { return finish(true, crows); }
                            crows = crows || [];
                            remove(t, crows, function (e3, r) {
                                if (e3) { return finish(true, r); }
                                lower(t, r.n, r.bytes, true, function (e4, r4) {
                                    if (e4) { return finish(true, r4); }
                                    if (crows.length >= PURGE_CHUNK) { return finish(null, { n: r.rows, last: false }); }
                                    // b 이하가 남지 않았다 — hn 이 어긋나 0 이 아니어도 지운다(설계 4.7)
                                    db_sql.delete_cnt_hide(t, pi, function (e5, r5) {
                                        if (e5) { return finish(true, r5); }
                                        finish(null, { n: r.rows, last: true });
                                    });
                                });
                            });
                        });
                    });
                });
            }, function (err, res) {
                if (err) { return cb(err, res); }
                deleted += res.n;
                tick();
                if (out_of_budget()) { return cb(null, { deleted: deleted, done: false }); }
                if (res.last) { return next(); }
                chunk();
            });
        })();
    }

    // 2단계 — b 가 없을 때 실제 경계 이하. c 는 카운터 · 한도 · b(select_cni_parent)
    function above(c) {
        // 1단계를 마친 사이 경계가 섰다 — 다음 바퀴가 1단계부터. 조각마다 하는 확인(take)도 잡지만 경계를 구하기 전에 멈춘다
        if (c && c.h) { return cb(null, { deleted: deleted, done: false }); }
        if (!over(c)) { return cb(null, { deleted: deleted, done: true }); }

        boundary(conn, pi, c, { newest: !by_trigger, onProgress: tick }, function (e1, w) {
            if (e1) { return cb(e1, w); }
            if (!w) { return cb(null, { deleted: deleted, done: true }); }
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
                    if (!w2) { return cb(null, { deleted: deleted, done: true }); }
                    go(w2);
                });
            });
        });
    }

    function go(w) {
        (function chunk() {
            take(w, function (err, res) {
                if (err) { return cb(err, res); }
                deleted += res.n;
                tick();
                if (res.stop) { return cb(null, { deleted: deleted, done: false }); }
                if (!res.full) { return cb(null, { deleted: deleted, done: true }); }
                if (out_of_budget()) { return cb(null, { deleted: deleted, done: false }); }
                chunk();
            });
        })();
    }

    // 2단계의 한 조각 — 트랜잭션 하나. callback(err, { n: 지운 lookup 행 수, full: 조각을 다 채웠는가, stop: 경계가 생겨 멈춘다 })
    // 경계가 생겼으면 아무것도 쓰지 않고 커밋한다(되돌릴 것이 없다).
    // 1단계처럼 w 이하를 비잠금 읽기로 골라(select_cin_upto) 한 건씩 지운다 — 두 모드가 같다. 범위 DELETE(경계까지 order by ct, ri
    // limit 한 문장)는 끝을 알려고 w 다음 레코드까지 잠그는데, 같은 초에 생긴 아직 커밋 안 된 cin 의 lookup 행이 거기 끼면
    // 그것을 기다렸다 — 그 생성은 cin 삽입 트리거가 이 조각이 잠근 컨테이너 lookup 행을 기다려 교착이었다(2026-12-24 로컬 MySQL,
    // 같은 초 생성 둘과 조각을 20바퀴 겹쳐 생성 614~637건 + 조각 242~263건. test/mysql/cin-hide 의 같은 초 시험). 비잠금 읽기에는
    // 커밋 안 된 행이 안 보이고 ri 로 지우는 문장은 그 행만 잠근다.
    function take(w, callback) {
        db.transaction(conn, function (t, finish) {
            db_sql.lock_lookup_row(t, pi, function (e0, r0) {
                if (e0) { return finish(true, r0); }
                db_sql.select_cnt_hide_in(t, [pi], function (e1, hrows) {
                    if (e1) { return finish(true, hrows); }
                    if (hrows && hrows.length) { return finish(null, { n: 0, stop: true }); }
                    db_sql.select_cin_upto(t, pi, w, PURGE_CHUNK, function (e2, crows) {
                        if (e2) { return finish(true, crows); }
                        crows = crows || [];
                        remove(t, crows, function (e3, r) {
                            if (e3) { return finish(true, r); }
                            lower(t, r.n, r.bytes, false, function (e4, r4) {
                                if (e4) { return finish(true, r4); }
                                finish(null, { n: r.rows, full: crows.length >= PURGE_CHUNK });
                            });
                        });
                    });
                });
            });
        }, callback);
    }

    // rows(ri, cs)를 한 건씩 지운다 — callback(err, { rows: 실제로 지운 lookup 행 수, n · bytes: 그 가운데 cin 행이 있던 것의 건수 ·
    // 바이트 }). 다른 주체가 먼저 지운 행은 affectedRows 가 0 이라 세지 않는다.
    // 고른 행에는 cin 행 없는 lookup 행(고아 — 옛 실패한 생성이 남긴 것)이 섞일 수 있다. 그것도 지우지만(경계 이하는 숨으니 남길
    // 까닭이 없다) n · bytes 에는 넣지 않는다 — 카운터 cni · cbs 와 hn · hb 가 cin 행 단위라서다(트리거는 cin 행이 있는 lookup
    // 행만 빼고, freeze 의 hn 도 cin 개수에서 센다). 넣으면 hn 이 b 이하에 남은 cin 보다 작아져 그 사이의 freeze 가 b 위의 보이는
    // cin 을 숨기고, 트리거가 없는 서버는 카운터가 실제 cin 보다 작아진다. cin 행이 있는지는 지우기 전에 조각을 한 문장으로 묻는다
    // (select_cin_ri_in, 비잠금 읽기) — 고른 행은 커밋된 것이라 그 사이에 cin 행이 생기지 않는다(생성은 lookup · cin 을 한
    // 트랜잭션으로 넣는다).
    function remove(t, rows, callback) {
        var out = { rows: 0, n: 0, bytes: 0 };
        if (rows.length === 0) { return callback(null, out); }
        db_sql.select_cin_ri_in(t, rows.map(function (r) { return r.ri; }), function (e0, crows) {
            if (e0) { return callback(e0, crows); }
            var has = Object.create(null);
            (crows || []).forEach(function (r) { has[r.ri] = true; });
            (function one(i) {
                if (i >= rows.length) { return callback(null, out); }
                db_sql.delete_cin_one(t, rows[i].ri, function (e1, affected) {
                    if (e1) { return callback(e1, affected); }
                    if (affected) {
                        out.rows++;
                        if (has[rows[i].ri]) { out.n++; out.bytes += num(rows[i].cs) || 0; }
                    }
                    one(i + 1);
                });
            })(0);
        });
    }

    // 지운 만큼 내린다 — 트리거가 없으면 cni · cbs 를 먼저(트리거가 있으면 지운 문장 안에서 트리거가 내렸다), b 이하를 지웠으면
    // hn · hb 를 다음에. cnt 다음 cnt_hide 인 것은 잠금 순서(머리말)라서다. 실제로 지운 것이 없으면 쓰지 않는다.
    function lower(t, n, bytes, hide, callback) {
        if (n === 0) { return callback(null); }
        function hn_hb() {
            if (!hide) { return callback(null); }
            db_sql.reduce_cnt_hide(t, pi, n, bytes, callback);
        }
        if (by_trigger) { return hn_hb(); }
        db_sql.decrement_cnt_counters(t, pi, n, bytes, function (e, r) {
            if (e) { return callback(e, r); }
            hn_hb();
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
exports.freeze = freeze;
exports.purge = purge;
