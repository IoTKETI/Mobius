'use strict';
// 삭제 휴지통 — 지운 리소스를 바로 지우지 않고 경로를 바꿔 두었다가, 보관 기간(conf trashDays)이 지나면 배치가 지운다.
//
// ── 옮기는 방법 ─────────────────────────────────────────────────────────────
// 지운 리소스 하나가 항목(trash 표의 한 행, 번호 tid) 하나다. 그 리소스와 그 아래 **cin 이 아닌** 행의 경로(lookup.ri · pi · sri, 타입 표의
// ri, sub.pi, ae.aei)를 트랜잭션 하나로 `~tid` 로 시작하게 바꾼다(mobius/trash_path.js). 원래 경로에는 아무것도 없으므로 조회 · 탐색 ·
// 권한 검사 · 알림이 그 리소스를 찾지 못하고, 같은 이름으로 바로 다시 만들 수 있다.
//
// cin 은 옮기지 않는다 — 컨테이너 하나에 수십만 건이 있다. 대신 부모 컨테이너가 그 경로에 없으면 그 cin 을 없는 것으로 본다
// (mobius/cin_window.js). 옛 cin 을 가진 경로는 trash_cnt 에 개수 · 바이트와 함께 적는다.
//
// ── 잠금 순서 ──────────────────────────────────────────────────────────────
// 부모 lookup → 지울 리소스 lookup → 자손 lookup(위에서 아래로) → cnt → cnt_hide → trash_cnt. 리소스 생성도 부모 lookup 부터 잠근다.
// 한 컨테이너의 lookup 과 cnt 를 함께 잠글 때 lookup 이 먼저인 것은 migrations/029 의 규칙이다. lookup 행은 언제나 ri 로 찾아 잠근다.
//
// ── 같은 이름으로 다시 만들기 ──────────────────────────────────────────────
// 그 경로의 옛 cin 은 새 컨테이너에서 보이면 안 된다 — 숨김 경계(cnt_hide)를 가장 새 옛 cin 에 세워 모두 그 아래에 둔다(hide_old_cins).
// 지우는 것은 언제나처럼 보관 기간이 지난 뒤의 배치다. 새로 만드는 리소스의 경로를 안 보이는 cin 이 갖고 있으면 그 cin 한 건만
// 먼저 지운다(drop_hidden) — 안 보이는 이름 때문에 409 가 나면 클라이언트는 까닭을 알 수 없다. 그 한 건은 되돌릴 수 없다.
//
// ── 비우기 ─────────────────────────────────────────────────────────────────
// 비울 때(trash.due)가 지난 항목을 주기 작업이 지운다(purge_tick). 옛 cin 을 조각으로(mobius/cin_purge.js), 그다음 `~tid` 의 행을,
// 끝으로 항목을 지운다. 중간에 멈추거나 실패해도 다시 돌면 남은 것부터 이어서 한다. 그 경로에 컨테이너를 다시 만들었으면 옛 cin 은
// 그 컨테이너의 경계 아래에 있다 — 기록(trash_cnt)만 지우고 보존 스윕에 맡긴다. 스윕과 정합은 기록이 있는 동안 그 컨테이너를
// 건너뛴다(sql/common.js 의 free_of_trash).
//
// 같은 컨테이너를 지우고 다시 만들기를 되풀이하면 그 경로의 cin 은 언제나 마지막 항목의 것이라, 기록이 사라질 때가 없다. 그래서 먼저
// 지운 항목의 비울 때가 되면 그 항목을 지울 때까지의 cin(생성 시각이 trash.dt 보다 앞)도 지운다(purge_passed). 지금 컨테이너의 경계
// 아래인 것만이다 — 보이는 cin 은 지우지 않는다.
//
// ── 되돌리기 ───────────────────────────────────────────────────────────────
// 관리 콘솔만 부른다(restore → finish_restore) — oneM2M 에 없는 동작이라 7579 에는 없다. 그 사이 같은 이름으로 다시 만든 것이 있으면
// 그것을 두고 비어 있는 경로만 되돌린다(mobius/trash_plan.js). 옛 cin 은 그 경로의 기록(trash_cnt)을 이 항목이 갖고 있을 때만 다시
// 보인다 — 같은 컨테이너를 두 번 지웠으면 데이터는 나중 항목의 것이다. 알림은 보내지 않는다.
//
// 되돌린 뒤에 할 일이 남으면 — 되돌리지 못한 행이 있거나 새 컨테이너에 합쳤으면 — 그 항목은 restored 가 되고 다음 배치가 마무리한다
// (finish_merge). 합친 컨테이너의 기록(trash_cnt)은 그때까지 남는다: 무엇을 합쳤는지의 기록이고, 스윕이 기다리게 한다.

var moment = require('moment');
var db = require('./db');
var db_sql = require('./sql_action');
var db_errors = require('./db/errors');
var cin_window = require('./cin_window');
var cin_purge = require('./cin_purge');
var log_safe = require('./log_safe');
var trash_path = require('./trash_path');
var trash_plan = require('./trash_plan');

var STAMP = 'YYYYMMDDTHHmmss';

// SQL 의 substr 은 글자를 코드포인트로 세고 JS 의 length 는 UTF-16 칸으로 센다(이모지는 두 칸) — 코드포인트로 센다
function chars(s) { return Array.from(String(s)).length; }

function is_container(r) { return parseInt(r.ty, 10) === 3; }

/**
 * 리소스 하나를 휴지통으로 옮긴다.
 *   root = {ri, pi, ty}
 *   meta = {fr, days}  지운 Origin(그대로 준다 — 수퍼유저면 여기서 가린다)과 보관 일수(안 주면 conf trashDays)
 *   cb(null, {tid, n})      옮겼다. n 은 옮긴 행 수
 *   cb(null, {gone: true})  그 사이 없어졌다 — 아무것도 쓰지 않았다
 *   cb(true, detail)        실패 — 아무것도 남지 않는다
 */
exports.move = function (conn, root, meta, cb) {
    // AE-ID 는 형식을 보지 않는다(사용자 결정 2026-09-06) — `~7~CX` 로 등록한 AE 가 있으면 항목 7 로 옮길 CX 와 sri 가 겹친다.
    // 그러면 다음 번호로 다시 한다.
    (function attempt(left, want) {
        var used = null;
        move_as(conn, root, meta, want, function (tid) { used = tid; }, function (err, res) {
            if (err && used !== null && left > 0 && db_errors.isDuplicateKey(res)) { return attempt(left - 1, used + 1); }
            cb(err, res);
        });
    })(20, null);
};

// 한 번의 옮기기. want 는 쓸 번호(없으면 DB 가 정한다), on_tid 는 그 번호를 쓰기 시작할 때 부른다
function move_as(conn, root, meta, want, on_tid, cb) {
    var days = (meta && typeof meta.days === 'number') ? meta.days : global.trash_days;
    var now = moment().utc();

    db.transaction(conn, function (t, finish) {
        // 단계를 차례로 — 오류면 그 자리에서 끝낸다
        function ok(next) {
            return function (err, res) { if (err) { return finish(err, res); } next(res); };
        }

        db_sql.lock_lookup_row(t, root.pi, ok(function () {
            db_sql.lock_lookup_row(t, root.ri, ok(function (found) {
                if (!found || !found.length) { return finish(null, { gone: true }); }
                db.deferForeignKeys(t, ok(function (fk) {
                    db_sql.select_subtree(t, root.ri, ok(function (rows) { rename(fk, rows); }));
                }));
            }));
        }));

        function rename(fk, rows) {
            var boxes = rows.filter(is_container).map(function (r) { return r.ri; });
            db_sql.select_cnt_totals_in(t, boxes, ok(function (totals) {
                var of = Object.create(null);
                totals.forEach(function (c) { of[c.ri] = c; });
                var kept = boxes.map(function (ri) {
                    var c = of[ri] || {};
                    return { ri: ri, cni: parseInt(c.cni, 10) || 0, cbs: parseInt(c.cbs, 10) || 0 };
                });

                if (want !== null) { on_tid(want); }
                db_sql.insert_trash(t, {
                    tid: want, path: root.ri, pi: root.pi, ty: parseInt(root.ty, 10), fr: log_safe.origin(meta && meta.fr),
                    dt: now.format(STAMP), due: now.clone().add(days, 'days').format(STAMP), n: rows.length
                }, ok(function (tid) {
                    on_tid(tid);
                    var head = trash_path.root(tid);
                    db_sql.rename_rows(t, rows, {
                        head: head, cut: chars(root.ri) + 1,
                        sri_head: trash_path.sri_to(tid, ''), sri_cut: 1,
                        follows: fk.follows,
                        to: function (ri) { return trash_path.to(tid, root.ri, ri); }
                    }, ok(function () {
                        db_sql.set_lookup_pi(t, head, trash_path.ROOT_PI, ok(function () {
                            db_sql.replace_trash_cnt(t, tid, kept, ok(function () {
                                db_sql.bump_lookup_st(t, root.pi, ok(function () {
                                    finish(null, { tid: tid, n: rows.length });
                                }));
                            }));
                        }));
                    }));
                }));
            }));
        }
    }, cb, { fresh: true });
}

/**
 * 새 컨테이너 box = {ri, ct} 의 경로에 남은 옛 cin 을 숨긴다 — 경계를 가장 새 옛 cin 에 세우고, 옛 cin 의 건수와 바이트를
 * 저장된 개수(cni · cbs)와 경계 아래 개수(hn · hb)에 같이 넣는다. 그래서 보이는 개수는 0 에서 시작한다.
 *
 * 컨테이너를 만드는 트랜잭션 안에서 insert_cnt **뒤에** 부른다 — 그 경로를 지우는 트랜잭션이 돌고 있으면 insert 가 그것이 끝나기를
 * 기다리므로, 그 뒤의 읽기는 trash_cnt 를 빠뜨리지 않는다.
 *
 * 경계는 (ct, ri) 순서이고 ct 는 초 단위다. 옛 cin 이 컨테이너를 다시 만든 그 초의 것이면, 같은 초에 만드는 새 cin 이 이름에 따라
 * 경계 아래로 들어가 만들자마자 안 보인다. 그래서 그런 옛 cin 의 생성 시각을 새 컨테이너보다 1초 앞으로 옮기고 경계를 세운다.
 */
exports.hide_old_cins = function (t, box, cb) {
    function newest(next) {
        db_sql.select_cin_side(t, box.ri, 'desc', null, 1, function (err, rows) {
            if (err) { return cb(err, rows); }
            next(rows && rows[0]);
        });
    }

    newest(function (old) {
        if (!old) { return release(); }
        if (String(old.ct) < String(box.ct)) { return totals(old); }
        var before = moment.utc(box.ct, STAMP).subtract(1, 'seconds').format(STAMP);
        db_sql.set_cin_ct_from(t, box.ri, box.ct, before, function (err, res) {
            if (err) { return cb(err, res); }
            newest(totals);
        });
    });

    // 옛 cin 이 없다 — 빈 컨테이너를 지우고 다시 만들었으면 기록만 남아 있다. 지워야 스윕이 이 컨테이너를 돌본다. 먼저 읽는 것은
    // 없는 행을 지우는 문장이 그 자리를 잠그기 때문이다(컨테이너를 만들 때마다 온다)
    function release() {
        db_sql.select_trash_cnt(t, box.ri, function (err, rows) {
            if (err || !rows || !rows.length) { return cb(err, rows); }
            db_sql.delete_trash_cnt(t, rows[0].tid, box.ri, cb);
        });
    }

    function totals(old) {
        db_sql.select_trash_cnt(t, box.ri, function (err, rows) {
            if (err) { return cb(err, rows); }
            if (rows && rows.length) { return write(old, parseInt(rows[0].cni, 10) || 0, parseInt(rows[0].cbs, 10) || 0); }
            // 휴지통을 거치지 않은 옛 cin 이다 — 센다
            db_sql.measure_cnt_counters(t, box.ri, 0, function (merr, mrows) {
                if (merr) { return cb(merr, mrows); }
                var m = db_sql.counter_drift(mrows) || { nc: 0, sc: 0 };
                write(old, m.nc, m.sc);
            });
        });
    }

    function write(old, n, bytes) {
        db_sql.adjust_cnt_counters(t, box.ri, n, bytes, function (err, res) {
            if (err) { return cb(err, res); }
            db_sql.upsert_cnt_hide(t, box.ri, { ct: String(old.ct), ri: String(old.ri) }, n, bytes, cb);
        });
    }
};

/**
 * ri 가 안 보이는 cin 이면 그 한 건을 지우고 개수를 맞춘다. cb(null, true) 면 그 경로가 비었다.
 * 보이는 리소스거나 cin 이 아니거나 없으면 아무것도 쓰지 않고 cb(null, false) 다.
 */
exports.drop_hidden = function (conn, ri, cb) {
    look(conn, function (err, row) {
        if (err || !row) { return cb(err, err ? row : false); }
        db.transaction(conn, function (t, finish) {
            db_sql.lock_lookup_row(t, row.pi, function (lerr, lres) {
                if (lerr) { return finish(lerr, lres); }
                // 잠근 뒤에 다시 본다 — 그 사이 컨테이너가 생기거나(되돌리기) 한도가 바뀌었을 수 있다
                look(t, function (err2, now) {
                    if (err2 || !now) { return finish(err2, err2 ? now : false); }
                    remove(t, now, finish);
                });
            });
        }, cb);
    });

    // ri 의 안 보이는 cin 행, 아니면 null
    function look(c, next) {
        db_sql.select_lookup(c, ri, function (err, rows) {
            if (err) { return next(err, rows); }
            var row = rows && rows[0];
            if (!row) { return next(null, null); }
            cin_window.target_hidden(c, row, function (herr, hidden) { next(herr, herr ? hidden : (hidden ? row : null)); });
        });
    }

    function remove(t, row, finish) {
        var cs = parseInt(row.cs, 10) || 0;
        // 순서는 cnt → cnt_hide → trash_cnt(머리말). 카운터와 경계 아래 개수는 cin 행 단위라, cin 행이 없는 lookup 행이면 세지 않는다
        var steps = [];
        db_sql.select_cin_ri_in(t, [ri], function (err, cins) {
            if (err) { return finish(err, cins); }
            db_sql.select_cnt_hide_in(t, [row.pi], function (herr, hrows) {
                if (herr) { return finish(herr, hrows); }
                var h = hrows && hrows[0];
                var old = !h || cin_window.hidden({ ct: String(h.ct), ri: String(h.cri) }, row);
                db_sql.delete_cin_one(t, ri, function (derr, n) {
                    if (derr) { return finish(derr, n); }
                    if (n && cins && cins.length) {
                        if (!global.cnt_counter_trigger) { steps.push(db_sql.decrement_cnt_counters); }
                        if (h && old) { steps.push(db_sql.reduce_cnt_hide); }
                        if (old) { steps.push(db_sql.reduce_trash_cnt); }
                    }
                    (function next(i) {
                        if (i >= steps.length) { return finish(null, true); }
                        steps[i](t, row.pi, 1, cs, function (serr, sres) { return serr ? finish(serr, sres) : next(i + 1); });
                    })(0);
                });
            });
        });
    }
};

// ── 되돌리기 ────────────────────────────────────────────────────────────────

/**
 * 항목 하나를 되돌린다 — 트랜잭션 하나다.
 *   cb(null, {refuse, holder})  되돌리지 않았다, 아무것도 쓰지 않았다
 *       NOT_FOUND 그런 항목이 없다 · PURGING 비우기가 시작됐거나 이미 되돌렸다 · NO_PARENT 부모가 없다 · TYPE_CHANGED 그 이름에 다른 타입이 있다 ·
 *       AEID_TAKEN 같은 AE-ID 를 다른 이름의 AE 가 쓰고 있다(holder 가 그 경로)
 *   cb(null, {restored, merged, dropped, containers})  되돌렸다 — 행의 수 셋과, 되돌린 컨테이너의 경로(finish_restore 가 다시 센다)
 *   cb(true, detail)            실패 — 휴지통이 그대로다
 */
exports.restore = function (conn, tid, cb) {
    var refused = null;

    db.transaction(conn, function (t, finish) {
        function ok(next) {
            return function (err, res) { if (err) { return finish(err, res); } next(res); };
        }
        function refuse(why) { refused = why; finish(null, null); }      // 여기까지는 읽고 잠그기만 했다 — 커밋해도 바뀌는 것이 없다

        db_sql.lock_trash(t, tid, ok(function (found) {
            var entry = found && found[0];
            if (!entry) { return refuse({ refuse: 'NOT_FOUND' }); }
            if (entry.state !== 'kept') { return refuse({ refuse: 'PURGING' }); }
            db_sql.select_rows_in(t, [entry.pi], true, ok(function (above) {
                db_sql.select_trash_rows(t, tid, null, ok(function (rows) {
                    if (!above.length || !rows.length) { return refuse({ refuse: 'NO_PARENT' }); }
                    look(entry, rows, above[0]);
                }));
            }));
        }));

        // 원래 경로에 지금 무엇이 있는가 — 위에서 아래로 잠그며 읽는다. 부모를 잠갔으므로 그 아래에 새 리소스가 생기지 않는다
        function look(entry, rows, above) {
            var mine = Object.create(null);
            var live = new Map([[above.ri, above]]);
            var levels = trash_plan.levels(entry, rows);
            (function next(i) {
                if (i >= levels.length) { return owned(); }
                db_sql.select_rows_in(t, levels[i], true, ok(function (now) {
                    now.forEach(function (r) { live.set(r.ri, r); });
                    next(i + 1);
                }));
            })(0);

            // 이 항목이 데이터를 갖고 있는 경로 — 잠근 뒤에 읽는다. 앞에서 읽으면 그 사이 같은 컨테이너를 또 지운 항목의 것을 가져온다
            function owned() {
                db_sql.select_trash_cnts(t, tid, rows.length, ok(function (kept) {
                    kept.forEach(function (k) { mine[k.ri] = true; });
                    cins();
                }));
            }

            // cin 아래의 것은 그 cin 이 이 항목의 것일 때만 되돌린다 — 아니면 안 보이는 cin 아래에 매달린다
            function cins() {
                db_sql.select_rows_in(t, trash_plan.cin_parents(entry, rows), false, ok(function (now) {
                    now.forEach(function (r) { if (mine[r.pi]) { live.set(r.ri, r); } });
                    decide(entry, rows, mine, trash_plan.plan(entry, rows, live));
                }));
            }
        }

        function decide(entry, rows, mine, p) {
            if (p.refuse) { return refuse({ refuse: p.refuse }); }
            db_sql.select_sri_holders(t, p.restore.map(function (r) { return r.sri; }), ok(function (holders) {
                if (holders.length) { return refuse({ refuse: 'AEID_TAKEN', holder: holders[0].ri }); }
                db.deferForeignKeys(t, ok(function (fk) { write(entry, rows, mine, p, fk); }));
            }));
        }

        function write(entry, rows, mine, p, fk) {
            var head = trash_path.root(tid);
            var is_mine = function (ri) { return mine[ri]; };
            var back = p.restore.filter(is_container).map(function (r) { return r.to; });
            var merged = p.merge.map(function (m) { return m.ri; });
            var kept = Object.keys(mine);
            var whole = back.filter(is_mine);       // 데이터까지 그대로 돌아온 컨테이너. 합친 것의 기록은 배치가 마무리하고 지운다

            steps([
                function (next) {
                    db_sql.rename_rows(t, p.restore, {
                        head: entry.path, cut: chars(head) + 1,
                        sri_head: '', sri_cut: chars(trash_path.sri_to(tid, '')) + 1,
                        follows: fk.follows,
                        to: function (ri) { return trash_path.from(tid, entry.path, ri); }
                    }, next);
                },
                function (next) {
                    if (!p.restore.some(function (r) { return r.to === entry.path; })) { return next(null); }
                    db_sql.set_lookup_pi(t, entry.path, entry.pi, next);
                },
                function (next) { respi(p.restore, next); },
                // cnt → cnt_hide → trash_cnt 순서다(머리말)
                function (next) { each(back.filter(function (ri) { return !mine[ri]; }), empty, next); },
                function (next) { each(merged.filter(is_mine), function (ri, done) { db_sql.delete_cnt_hide(t, ri, done); }, next); },
                function (next) { each(whole, function (ri, done) { db_sql.delete_trash_cnt(t, tid, ri, done); }, next); },
                function (next) {
                    if (p.drop.length || whole.length < kept.length) { return db_sql.set_trash_state(t, tid, 'restored', next); }
                    db_sql.delete_trash(t, tid, next);
                }
            ], function (err, detail) {
                if (err) { return finish(err, detail); }
                finish(null, { restored: p.restore.length, merged: p.merge.length, dropped: p.drop.length, containers: back });
            });
        }

        // 부모가 새로 만든 리소스인 것은 부모의 sri 칸도 새 것으로
        function respi(list, next) {
            var by = Object.create(null);
            list.forEach(function (r) { if (r.spi !== null) { (by[r.spi] = by[r.spi] || []).push(r.to); } });
            each(Object.keys(by), function (spi, done) { db_sql.set_lookup_spi(t, by[spi], spi, done); }, next);
        }

        // 되돌린 컨테이너의 데이터가 이 항목의 것이 아니다 — 비우고, 그 경로에 있는 것은 다시 만든 컨테이너처럼 숨긴다. 생성 시각 자리에
        // 지금을 준다: 컨테이너의 원래 시각을 주면 그 뒤에 생긴 나중 항목의 cin 이 모두 그 앞으로 옮겨진다
        function empty(ri, next) {
            db_sql.zero_cnt_counters(t, ri, function (err, res) {
                if (err) { return next(err, res); }
                db_sql.delete_cnt_hide(t, ri, function (herr, hres) {
                    if (herr) { return next(herr, hres); }
                    exports.hide_old_cins(t, { ri: ri, ct: moment().utc().format(STAMP) }, next);
                });
            });
        }
    }, function (err, res) { cb(err, err ? res : (refused || res)); }, { fresh: true });
};

// list 를 차례로 — step(하나, next), next(err, detail) 가 오류면 멈춘다
function each(list, step, cb) {
    (function next(i) {
        if (i >= list.length) { return cb(null); }
        step(list[i], function (err, detail) { return err ? cb(err, detail) : next(i + 1); });
    })(0);
}
function steps(list, cb) { each(list, function (fn, next) { fn(next); }, cb); }

// 저장된 개수(cni · cbs)를 실제 cin 과 맞춘다 — 차이만 더한다(트리거가 그 사이 센 몫을 덮지 않게)
function recount(conn, ri, cb) {
    db_sql.measure_cnt_counters(conn, ri, 0, function (err, rows) {
        if (err) { return cb(err, rows); }
        var m = db_sql.counter_drift(rows);
        if (!m) { return cb(null); }              // 그 사이 지워졌다
        db_sql.adjust_cnt_counters(conn, ri, m.d_cni, m.d_cbs, cb);
    });
}

/**
 * 되돌린 컨테이너의 개수를 다시 센다 — restore 의 답 r 을 받는다. 트랜잭션 밖이고 cin 을 다 읽으므로 큰 컨테이너면 오래 걸린다.
 * 그동안에도 되돌린 것은 벌써 보인다. 합친 컨테이너는 배치가 센다(finish_merge) — 두 곳이 같이 세면 차이를 두 번 더한다.
 */
exports.finish_restore = function (conn, r, cb) {
    each(r.containers || [], function (ri, next) { recount(conn, ri, next); }, cb);
};

var RESPI_ROWS = 200;       // 한 트랜잭션이 고치는 cin

/**
 * 합친 컨테이너를 마무리한다 — 컨테이너마다
 *   ① 옛 cin 의 부모 칸(spi)을 새 컨테이너의 sri 로 바꾼다. 한 쪽(RESPI_ROWS)마다 컨테이너 행을 먼저 잠근다 — 스윕과 cin 삭제도
 *      그 행부터 잠그므로 같은 cin 들을 서로 다른 순서로 잠그지 않는다. 그 사이 컨테이너가 없어졌으면 그만둔다
 *   ② 개수를 다시 센다
 *   ③ 기록(trash_cnt)을 지운다 — 이제 스윕이 그 컨테이너를 돌본다
 * 중간에 멈추면 기록이 남아 있어 다음에 그 컨테이너를 처음부터 다시 한다. 그래서 시간 예산을 보지 않는다 — 끊으면 큰 컨테이너가
 * 끝나지 않는다.
 */
function finish_merge(conn, tid, tick, cb) {
    db_sql.select_trash_merged(conn, tid, PURGE_PATHS, function (err, list) {
        if (err || !list.length) { return cb(err, list); }
        each(list, function (box, next) {
            respi(box, function (rerr, detail) {
                if (rerr) { return next(rerr, detail); }
                recount(conn, box.ri, function (cerr, cres) {
                    if (cerr) { return next(cerr, cres); }
                    tick();
                    db_sql.delete_trash_cnt(conn, tid, box.ri, next);
                });
            });
        }, function (eerr, detail) { return eerr ? cb(eerr, detail) : finish_merge(conn, tid, tick, cb); });
    });

    function respi(box, done) {
        (function page(after) {
            db.transaction(conn, function (t, finish) {
                db_sql.lock_lookup_row(t, box.ri, function (lerr, held) {
                    if (lerr || !held.length) { return finish(lerr, lerr ? held : []); }
                    db_sql.select_cin_side(t, box.ri, 'asc', after, RESPI_ROWS, function (serr, rows) {
                        if (serr) { return finish(serr, rows); }
                        db_sql.set_lookup_spi(t, rows.map(function (c) { return c.ri; }), box.sri, function (uerr, ures) {
                            finish(uerr, uerr ? ures : rows);
                        });
                    });
                });
            }, function (terr, rows) {
                tick();
                if (terr || rows.length < RESPI_ROWS) { return done(terr, rows); }
                var last = rows[rows.length - 1];
                page({ ct: last.ct, ri: last.ri });
            });
        })(null);
    }
}

// ── 비우기 ──────────────────────────────────────────────────────────────────

var PURGE_ENTRIES = 100;    // 한 번에 읽는 항목
var PURGE_PATHS = 100;      // 한 번에 읽는 옛 cin 의 경로
var PURGE_ROWS = 200;       // 한 문장에 지우는 휴지통 행

/**
 * 비울 때가 지난 항목을 지우고, 되돌린 항목의 남은 일을 마무리한다. 주기 작업 프로세스 하나에서만 돈다(mobius/periodic_jobs.js).
 *   opts.now          이 시각까지 due 인 것(안 주면 지금)
 *   opts.budgetMs     이 시간을 쓰면 하던 조각을 끝으로 멈춘다(없으면 끝까지). 0 이어도 한 조각은 나아간다
 *   opts.onProgress() 조각마다
 *   cb(null, { entries, cins, rows, more })  다 지운 항목 · cin · 휴지통 행의 수, more 는 더 남았다
 *   cb(true, detail)  지우지 못한 항목이 있다(첫 오류). 다른 항목은 지웠고, 남은 것은 다시 부르면 이어서 지운다
 */
exports.purge_tick = function (conn, opts, cb) {
    var o = opts || {};
    var budget = (typeof o.budgetMs === 'number') ? o.budgetMs : Infinity;
    var tick = o.onProgress || function () {};
    var t0 = Date.now();
    var out = { entries: 0, cins: 0, rows: 0, more: false };
    var failure = null;

    function spent() { return Date.now() - t0 >= budget; }
    function end() { return failure ? cb(true, failure.detail) : cb(null, out); }

    db_sql.select_due_trash(conn, o.now || moment().utc().format(STAMP), PURGE_ENTRIES, function (err, list) {
        if (err) { return cb(true, list); }
        (function next(i) {
            if (i >= list.length) { out.more = list.length >= PURGE_ENTRIES; return end(); }
            purge_entry(list[i], function (perr, left) {
                if (perr) {
                    console.error('[trash] 항목 ' + list[i].tid + ' 을 지우지 못했다 — 다음에 이어서 한다 : ' + ((left && (left.message || left.code)) || left));
                    failure = failure || { detail: left };
                    return next(i + 1);
                }
                if (left || (spent() && i + 1 < list.length)) { out.more = true; return end(); }
                next(i + 1);
            });
        })(0);
    });

    // done(null, left) — left 가 참이면 시간이 다해 남겼다
    function purge_entry(entry, done) {
        var tid = entry.tid;
        if (entry.state === 'restored') {
            return finish_merge(conn, tid, tick, function (err, detail) { return err ? done(err, detail) : paths(); });
        }
        // 비우기 시작했다고 먼저 적는다 — 그 뒤로는 되돌릴 수 없고, 멈췄다 이어서 할 때 비울 때를 다시 보지 않는다
        db_sql.set_trash_state(conn, tid, 'purging', function (err, n) {
            if (err) { return done(err, n); }
            if (!n) { return done(null, false); }       // 그 사이 되돌려 없어졌다
            paths();
        });

        function paths() {
            db_sql.select_trash_cnts(conn, tid, PURGE_PATHS, function (err, list) {
                if (err) { return done(err, list); }
                if (!list.length) { return rows(); }
                (function next(i) {
                    if (i >= list.length) { return paths(); }
                    purge_path(tid, list[i].ri, function (perr, left) {
                        if (perr || left) { return done(perr, left); }
                        next(i + 1);
                    });
                })(0);
            });
        }

        function rows() {
            db_sql.select_trash_rows(conn, tid, PURGE_ROWS, function (err, list) {
                if (err) { return done(err, list); }
                if (!list.length) {
                    return db_sql.delete_trash(conn, tid, function (derr, res) {
                        if (derr) { return done(derr, res); }
                        out.entries++;
                        done(null, false);
                    });
                }
                passed(list.filter(is_container), function (perr, left) {
                    if (perr || left) { return done(perr, left); }
                    db_sql.delete_rows(conn, list.map(function (r) { return r.ri; }), function (derr, n) {
                        if (derr) { return done(derr, n); }
                        if (!n) { return done(true, { message: '휴지통 행 ' + list.length + '개가 지워지지 않는다' }); }   // 끝없이 돌지 않게
                        out.rows += n;
                        tick();
                        if (spent()) { return done(null, true); }
                        rows();
                    });
                });
            });
        }

        // 자리를 나중 항목에 넘긴 컨테이너 — 행을 지우기 전에 한다. 행이 어느 컨테이너였는지를 아는 것은 그 행뿐이다. 되돌린 항목은 하지
        // 않는다: 되돌린 데이터를 다시 지웠으면 그 데이터의 보관 기간은 다시 지운 때부터다
        function passed(boxes, next) {
            if (entry.state === 'restored' || !boxes.length) { return next(null, false); }
            var ris = boxes.map(function (r) { return trash_path.from(tid, entry.path, r.ri); });
            db_sql.select_trash_passed(conn, tid, ris, function (err, list) {
                if (err) { return next(err, list); }
                (function one(i) {
                    if (i >= list.length) { return next(null, false); }
                    purge_passed(list[i], String(entry.dt), function (perr, left) {
                        if (perr || left) { return next(perr, left); }
                        one(i + 1);
                    });
                })(0);
            });
        }
    }

    // 옛 cin 의 경로 하나 — cin 을 모두 지우고 기록을 지운다
    function purge_path(tid, ri, done) {
        cin_purge.run(conn, ri, {
            budgetMs: budget - (Date.now() - t0),
            onProgress: tick,
            before: function (t, next) {
                // 컨테이너가 다시 있으면 그 cin 은 이제 그 컨테이너의 것이다(경계 아래에 있다). 없으면 이 잠금이 조각이 끝날 때까지
                // 생기지 못하게 막는다
                db_sql.lock_cnt_row(t, ri, function (err, box) {
                    if (err) { return next(err, box); }
                    if (box && box.length) { return next(null, false); }
                    // 다시 만들고 또 지웠으면 나중 항목의 것이다
                    db_sql.select_trash_cnt(t, ri, function (serr, own) {
                        if (serr) { return next(serr, own); }
                        next(null, !!(own && own.length) && Number(own[0].tid) === Number(tid));
                    });
                });
            },
            after: function (t, n, bytes, next) { db_sql.reduce_trash_cnt(t, ri, n, bytes, next); }
        }, function (err, res) {
            if (err) { return done(err, res); }
            out.cins += res.deleted;
            if (!res.done && !res.stopped) { return done(null, true); }
            db_sql.delete_trash_cnt(conn, tid, ri, function (derr, n) { done(derr, derr ? n : spent()); });
        });
    }

    // box = {ri, ct, cri} — 지금 컨테이너와 그 숨김 경계. dt(지운 때)보다 앞에 생겼고 경계 아래인 cin 을 지운다. 지운 그 초의 것은 남긴다:
    // 시각이 초 단위라 다시 만든 컨테이너의 것과 가를 수 없다. 나중 항목이 비울 때 지워진다
    function purge_passed(box, dt, done) {
        var edge = { ct: String(box.ct), ri: String(box.cri) };
        var upto = (edge.ct < dt) ? edge : { ct: dt, ri: '' };
        cin_purge.run(conn, box.ri, {
            upto: upto,
            budgetMs: budget - (Date.now() - t0),
            onProgress: tick,
            before: function (t, next) {
                // 잠근 뒤에 경계를 다시 본다 — 그 사이 되돌려 합쳤으면 경계가 없고 그 cin 은 보인다
                db_sql.lock_lookup_row(t, box.ri, function (err, held) {
                    if (err || !held.length) { return next(err, err ? held : false); }
                    db_sql.select_cnt_hide_in(t, [box.ri], function (herr, list) {
                        if (herr) { return next(herr, list); }
                        var h = list && list[0];
                        next(null, !!h && cin_window.hidden({ ct: String(h.ct), ri: String(h.cri) }, upto));
                    });
                });
            },
            after: function (t, n, bytes, next) {
                var fix = [db_sql.reduce_cnt_hide, db_sql.reduce_trash_cnt];
                if (!global.cnt_counter_trigger) { fix.unshift(db_sql.decrement_cnt_counters); }
                each(fix, function (fn, step) { fn(t, box.ri, n, bytes, step); }, next);
            }
        }, function (err, res) {
            if (err) { return done(err, res); }
            out.cins += res.deleted;
            done(null, !res.done && !res.stopped);
        });
    }
};
