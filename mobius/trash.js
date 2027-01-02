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
// 한 컨테이너의 lookup 과 cnt 를 함께 잠글 때 lookup 이 먼저인 것은 migrations/029 의 규칙이다.

var moment = require('moment');
var db = require('./db');
var db_sql = require('./sql_action');
var log_safe = require('./log_safe');
var trash_path = require('./trash_path');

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

                db_sql.insert_trash(t, {
                    path: root.ri, pi: root.pi, ty: parseInt(root.ty, 10), fr: log_safe.origin(meta && meta.fr),
                    dt: now.format(STAMP), due: now.clone().add(days, 'days').format(STAMP), n: rows.length
                }, ok(function (tid) {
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
    }, cb);
};
