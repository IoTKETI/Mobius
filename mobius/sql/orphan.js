// orphan — 부모가 없는 lookup 행(화면 말로는 "미연결 리소스") 찾기 · 정리.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');
var not_trashed = require('./common').not_trashed;

// 부모(pi)가 lookup에 없는 고아 행 정리 (비동기 subtree 삭제 중 크래시 잔여물).
// ri 키셋으로 5000행씩 훑으며 각 배치의 부모 존재를 PK IN 조회로 확인하는
// 증분 스캔. 예전의 풀테이블 LEFT JOIN 안티조인은 수백만 행 테이블(ketigcs)
// 에서 60초 쿼리 타임아웃으로 매 부팅 실패했다 — 고아가 0건일 때(평상시)가
// 오히려 최악 케이스였다. 지금은 쿼리 하나하나가 인덱스 범위 조회라 짧고,
// 사이사이 이벤트 루프를 놓아 라이브 트래픽을 막지 않는다.
// 다단계 고아: 같은 패스에서 부모가 지워진 자식은 다음 패스가 잡는다.
// 패스는 삭제가 있었던 동안만 반복한다 (평상시 1패스로 끝).
// 실행자만 갈라져 있었다 (db_sqlite.getResult vs db.getResult). SQL 은 한 벌을
// 공유했으므로 파사드로 옮기면 분기가 사라진다.
//
// 겸사겸사 수동 이스케이프(esc)를 걷어냈다. `\` 와 `'` 만 다루는 불완전한
// 것이었고, ri/pi 는 클라이언트가 정한 rn 을 담으므로 2차 주입 통로였다.

// 휴지통(mobius/trash.js) — 옮긴 행은 경로가 `~번호…` 라 훑을 때 뺀다(not_trashed). cin 은 옮기지 않아 부모 없이 남아 있는데,
// 그것은 고아가 아니라 지운 것이다. 지우면 되돌릴 수 없다.
//
// rows 의 부모 가운데 있는 것 — 휴지통이 그 자식을 갖고 있는 것도 있는 것으로 친다. callback(err, {경로: true})
function parents_of(connection, rows, callback) {
    var wanted = Object.create(null);
    rows.forEach(function (r) { wanted[r.pi] = true; });
    var list = Object.keys(wanted);

    facade.run(facade.k('lookup').select('ri').whereIn('ri', list), connection, function (err, prows) {
        if (err) { return callback(err, prows); }
        var exists = Object.create(null);
        (prows || []).forEach(function (r) { exists[r.ri] = true; });
        var missing = list.filter(function (pi) { return !exists[pi]; });
        if (!missing.length) { return callback(null, exists); }
        _this.select_trash_owned(connection, missing, function (terr, owned) {
            if (terr) { return callback(terr, owned); }
            Object.keys(owned).forEach(function (pi) { exists[pi] = true; });
            callback(null, exists);
        });
    });
}

/**
 * 부모 컨테이너가 없는 cin 한 건을 지운다 — 관리 콘솔의 삭제 작업이 쓴다. 7579 는 부모 없는 cin 을 없는 것(404)으로 보므로 거기로는
 * 지울 수 없다. row = {ri, pi}. 세는 칸이 없다 — 부모가 없으면 카운터도 경계도 없다.
 * callback(null, 'deleted' · 'none'(벌써 없다) · 'parent'(컨테이너가 있다) · 'trash'(휴지통의 것이다))
 *
 * 컨테이너의 자리를 잠그고(lock_cnt_row) 본다 — 보고 나서 지우는 사이에 같은 이름의 컨테이너가 생기면 그 컨테이너의 개수가 어긋난다.
 */
exports.delete_orphan_cin = function (connection, row, callback) {
    facade.transaction(connection, function (t, finish) {
        _this.lock_cnt_row(t, row.pi, function (err, box) {
            if (err) { return finish(err, box); }
            if (box && box.length) { return finish(null, 'parent'); }
            _this.select_trash_cnt(t, row.pi, function (terr, kept) {
                if (terr) { return finish(terr, kept); }
                if (kept && kept.length) { return finish(null, 'trash'); }
                _this.delete_cin_one(t, row.ri, function (derr, n) { finish(derr, derr ? n : (n ? 'deleted' : 'none')); });
            });
        });
    }, callback);
};

/**
 * 고아 행이 몇 개인지 센다. 아무것도 바꾸지 않는다.
 *
 * delete_orphan_lookup 은 lookup 전체를 훑고 여러 패스를 돌아 비싸다. 지우기
 * 전에 "정말 지울 것이 있는가" 를 먼저 볼 수 있어야 관리자가 판단할 수 있다.
 * 만료 스윕의 select_expired_resources 와 같은 역할이다.
 *
 * 세는 것도 전수 스캔이라 공짜는 아니다. 다만 삭제와 달리 한 패스로 끝나고
 * 아무것도 바꾸지 않는다.
 *
 * @param {number} limit  이 수를 넘으면 세기를 멈추고 그 값을 돌려준다.
 *                        "많다" 는 것만 알면 되는데 끝까지 세느라 오래 걸릴
 *                        이유가 없다. 0 이나 미지정이면 끝까지 센다.
 * @returns callback(err, { count, capped }) — capped 면 실제로는 더 많다
 */
exports.count_orphan_lookup = function (connection, limit, callback) {
    if (typeof limit === 'function') { callback = limit; limit = 0; }
    var BATCH = 5000;
    var total = 0;

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // CSEBase 는 pi 가 빈 문자열이라 제외
            .whereRaw(not_trashed('ri'))
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) { return callback(null, { count: total, capped: false }); }

            var next_ri = rows[rows.length - 1].ri;
            parents_of(connection, rows, function (err2, exists) {
                if (err2) { return callback(err2, exists); }
                for (var k = 0; k < rows.length; k++) {
                    if (!exists[rows[k].pi]) { total++; }
                }
                if (limit > 0 && total >= limit) {
                    return callback(null, { count: total, capped: true });
                }
                setImmediate(scan, next_ri);
            });
        });
    }

    scan('');
};

/**
 * 고아 행을 **목록으로** 돌려준다. 아무것도 바꾸지 않는다.
 *
 * count_orphan_lookup 은 "몇 개인가" 만 답한다. 관리자가 지울지 말지 판단하려면
 * 무엇이 고아인지 봐야 한다 — 어제 삭제하다 만 서브트리의 잔해인지, 오래전부터
 * 쌓인 것인지, 특정 AE 아래에 몰려 있는지는 목록을 봐야 알 수 있다.
 *
 * 조인을 쓰지 않는다. 이 판단 당시 배포 스키마는 lookup.pi 가 utf8mb3_general_ci,
 * lookup.ri 가 utf8mb3_bin 이라 부모↔자식 조인이 인덱스를 못 탔다(실측: LEFT JOIN
 * 형태는 5,740만 행 풀스캔). 018(2026-09-06) 뒤 둘 다 bin 이지만 키셋 전진이 더
 * 단순하므로 그대로 둔다. count_orphan_lookup 과 같이 ri 키셋으로 전진하며 배치마다
 * 부모 존재를 리터럴 whereIn 으로 확인한다.
 *
 * @param opts.limit    돌려줄 최대 행 수
 * @param opts.afterRi  직전 페이지의 마지막 ri (없으면 처음부터)
 * @param opts.scanCap  훑을 최대 행 수. 고아가 드물면 목록 한 쪽을 채우려고
 *                      테이블 끝까지 갈 수 있어 상한을 둔다. 도달하면
 *                      scanCapped=true 로 알린다.
 * @returns callback(err, { rows, more, nextRi, scanned, scanCapped })
 */
exports.select_orphan_page = function (connection, opts, callback) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 50;
    var scan_cap = opts.scanCap > 0 ? opts.scanCap : 200000;
    var BATCH = 5000;

    var found = [];
    var scanned = 0;
    var last_seen = opts.afterRi || '';

    function scan(last_ri) {
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'ty', 'rn', 'ct', 'lt', 'et')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')          // CSEBase 는 pi 가 빈 문자열이라 제외
            .whereRaw(not_trashed('ri'))
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            rows = rows || [];
            if (!rows.length) {
                return callback(null, {
                    rows: found, more: false, nextRi: null,
                    scanned: scanned, scanCapped: false
                });
            }

            var next_ri = rows[rows.length - 1].ri;
            parents_of(connection, rows, function (err2, exists) {
                if (err2) { return callback(err2, exists); }

                for (var k = 0; k < rows.length; k++) {
                    scanned++;
                    last_seen = rows[k].ri;
                    if (exists[rows[k].pi]) { continue; }
                    found.push(rows[k]);
                    if (found.length > limit) {
                        // limit+1 번째를 찾았다 = 다음 쪽이 있다. 이 행은
                        // 돌려주지 않고 버린다.
                        found.pop();
                        // **커서는 버린 행이 아니라 마지막으로 돌려주는 행이다.**
                        // last_seen 은 방금 버린 행의 ri 라, 그걸 커서로 주면
                        // 다음 쪽이 ri > 버린행 에서 시작해 그 행을 영영 건너뛴다.
                        // 실측: 고아 7건을 limit=2 로 이어보면 5건만 나오고
                        // 페이지 경계의 2건이 사라졌다.
                        return callback(null, {
                            rows: found, more: true,
                            nextRi: found[found.length - 1].ri,
                            scanned: scanned, scanCapped: false
                        });
                    }
                }

                if (scanned >= scan_cap) {
                    return callback(null, {
                        rows: found, more: found.length >= limit, nextRi: last_seen,
                        scanned: scanned, scanCapped: true
                    });
                }
                setImmediate(scan, next_ri);
            });
        });
    }

    scan(last_seen);
};

// **자동 실행하지 않는다** — app.js 에 주기 등록이 없다.
// 관리자가 count_orphan_lookup 으로 확인한 뒤 호출하는 용도다.
// 비용은 app.js 의 "고아 행 정리는 자동으로 돌리지 않는다" 주석 참고.
exports.delete_orphan_lookup = function (connection, callback) {
    var BATCH = 5000;
    var grand_total = 0;

    function run_pass(pass_deleted, last_ri, pass_done) {
        // CSEBase 는 pi 가 빈 문자열이다 — 고아가 아니므로 뺀다.
        var scan = facade.k('lookup')
            .select('ri', 'pi')
            .where('ri', '>', last_ri)
            .whereNot('pi', '')
            .whereRaw(not_trashed('ri'))
            .orderBy('ri', 'asc')
            .limit(BATCH);

        facade.run(scan, connection, function (err, rows) {
            if (err) {
                console.error('[delete_orphan_lookup] scan error:', rows);
                callback(rows);
                return;
            }
            rows = rows || [];
            if (!rows.length) {
                pass_done(pass_deleted);
                return;
            }
            var next_ri = rows[rows.length - 1].ri;
            parents_of(connection, rows, function (err2, exists) {
                if (err2) {
                    console.error('[delete_orphan_lookup] parent check error:', exists);
                    callback(exists);
                    return;
                }
                var orphans = rows.filter(function (r) { return !exists[r.pi]; })
                    .map(function (r) { return r.ri; });
                if (!orphans.length) {
                    setImmediate(run_pass, pass_deleted, next_ri, pass_done);
                    return;
                }
                facade.run(facade.k('lookup').whereIn('ri', orphans).del(), connection,
                    function (err3, dres) {
                        if (err3) {
                            console.error('[delete_orphan_lookup] delete error:', dres);
                            callback(dres);
                            return;
                        }
                        // 파사드가 두 백엔드 모두 affectedRows 로 맞춰 준다
                        // (예전에는 SQLite 의 changes 를 따로 봐야 했다).
                        var n = (dres && dres.affectedRows) || 0;
                        grand_total += n;
                        console.log('[delete_orphan_lookup] deleted ' + n + ' orphan row(s)');
                        setImmediate(run_pass, pass_deleted + n, next_ri, pass_done);
                    });
            });
        });
    }

    (function next_pass() {
        run_pass(0, '', function (deleted_in_pass) {
            if (deleted_in_pass > 0) {
                next_pass();
            }
            else {
                if (grand_total > 0) console.log('[delete_orphan_lookup] done, total ' + grand_total + ' row(s)');
                callback(null);
            }
        });
    })();
};
