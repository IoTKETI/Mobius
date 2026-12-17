'use strict';
// 컨테이너 한도(mni · mbs)를 넘으면 cin 생성 요청 안에서 가장 오래된 cin 을 지운다.
//
// TS-0004 7.4.7.2.1: 새 cin 으로 currentNrOfInstances 가 maxNrOfInstances 를, currentByteSize 가 maxByteSize 를
// 넘으면 CSE 는 오래된 것부터 지워 한도 안으로 맞춘다. ATS DMR_CRE_007(mni=1) · 008(mbs=10)은 두 번째 cin 을 만든
// **직후** 첫 cin 을 조회해 404 를 본다 — 마스터 스윕(purgeSweepMs, 기본 10초)만으로는 못 맞춘다.
// 결정 E4 (가), Release 3 맞추기 6단계(2026-12-17).
//
// ── 한 요청은 자기 몫만 지운다 ─────────────────────────────────────────────────────
// 자기 몫은 이 요청이 더한 것이다 — 개수 한도를 넘었으면 1건, 크기 한도를 넘었으면 자기 cs 바이트(넘은 만큼이
// 그보다 작으면 넘은 만큼). 한도에 닿은 컨테이너의 평소 상태는 생성 하나에 삭제 하나이고 이것으로 맞는다.
// 넘은 것이 자기 몫보다 많아도(mni 를 낮춘 PUT, 부풀어 있는 카운터, 동시에 들어온 다른 생성) 더 지우지 않는다:
//   - 동시에 같은 컨테이너에 쓰는 요청들이 저마다 '넘은 만큼 전부' 를 지우면, 같은 초과분을 여러 요청이 지워
//     한도보다 적게 남는다(살아 있어야 할 cin 이 지워진다). 자기 몫만 지우면 지운 합이 만든 합을 넘지 않는다.
//   - 카운터가 부풀어 있으면 넘은 만큼은 거짓이다. 그만큼 지우면 컨테이너가 빈다.
// 자기 몫을 넘는 초과분은 마스터 스윕이 실측한 뒤 지운다 — 그동안 초과분이 커지지는 않는다.
//
// ── 예전에 생성 안에서 지우던 판이 느렸던 원인과 여기서 피하는 방법 ─────────────────────────
// (커밋 9e56a18 · 71ca44a 이전의 get_cni_count · delete_oldest)
//
//   1. 생성마다 컨테이너의 cin 을 전부 세었다(COUNT + SUM, O(n)). 배포에 593만 건짜리 컨테이너가 있고,
//      2026-08-27 장애 때 한 바퀴마다 10만 행 집계가 돌아 mysqld 가 21코어를 먹었다.
//      → 저장된 cni · cbs 를 읽는다(cnt PK 한 행). 그것도 요청 시작 때 읽어 둔 부모 값으로 걸러
//        한도와 먼 컨테이너에서는 다시 읽지 않는다(may_exceed).
//   2. 워커 25개가 같은 컨테이너를 트랜잭션 + SELECT ... FOR UPDATE NOWAIT 로 다퉜다 — 락 컨보이,
//      ER_LOCK_WAIT_TIMEOUT 수백~수천 건, 재시도가 초당 474회 도는 라이브락.
//      → 잠그지 않는다. 가장 오래된 후보 하나를 읽어 지우고 **실제로 지운 건수**(affectedRows)만큼만 상대
//        감산한다. 다른 요청이 먼저 지웠으면 0건이라 감산하지 않고 다음 후보를 다시 읽는다(MAX_ROUNDS 번까지).
//   3. 한 번에 수백 건을 지웠다(행당 약 40ms 랜덤 I/O, 500건 패스가 20초).
//      → 자기 몫만 지운다. 개수 한도는 평소 1건이다. 후보도 한 건씩 읽어 지울 것보다 많이 읽지 않는다.
//
// ── 카운터 트리거(026)가 있을 때 ────────────────────────────────────────────────────
// cni · cbs 는 lookup 트리거가 cin 행과 같은 문장 안에서 바꾼다(migrations/026). 그때는 2 의 '읽고 지우고 감산'
// 대신 가장 오래된 것을 **한 문장으로** 지운다(by_trigger · delete_oldest_cin). 감산은 그 문장 안에서 트리거가
// 한다. 두 요청이 같은 행을 고르면 MySQL 은 뒤 요청이 앞 요청의 행 잠금을 기다렸다가 다음 행을 지운다 — 잠그는
// 것은 지울 행 하나뿐이고(트랜잭션 · FOR UPDATE 없음), 2 의 락 컨보이와 다르다. 자기 몫 규칙은 그대로다.
//
// ── 알고 받아들이는 것 ──────────────────────────────────────────────────────────────
// - 저장값을 믿는다. 카운터가 실제보다 부풀어 있으면 한도 아래인 컨테이너에서도 생성마다 한 건씩 지운다(개수가
//   그대로 유지된다). 트리거가 있으면 어느 삭제 경로든 그 문장 안에서 내리므로, 부풀어 있는 것은 트리거가 서기
//   전에 쌓인 어긋남과 트리거를 지운 채 손댄 DB 뿐이다 — 정합(reconcile)이 기동 때 실측으로 맞춘다. 트리거가
//   없으면 직접 DB 를 고친 경우와 마스터 스윕의 절대값 대입이 이 경로의 삭제와 엇갈린 경우가 더 있고(만료 삭제
//   delete_lookup_et 은 아무도 부르지 않고, 관리 콘솔은 oneM2M DELETE 로 지운다), 정합이 하루 한 번 맞춘다.
// - 삭제는 알림을 내지 않는다 — 스윕(delete_oldest)과 같다.
// - 부모 st 는 생성이 이미 올렸다. 지운 것으로 한 번 더 올리지 않는다 — 새 cin 의 st 와 부모 st 가 같게 남는다.
// - 실패해도 생성은 성공이다(cin 은 이미 저장됐다). 넘은 채 남은 것은 스윕이 치운다.

var db_sql = require('./sql_action');

// 후보를 다시 읽는 최대 횟수. 다른 요청이 고른 후보를 먼저 지웠거나(0건), 크기 한도에서 한 건으로 자기 몫을
// 못 채울 때 다시 읽는다. 이것을 넘으면 남은 것은 스윕에 맡긴다.
var MAX_ROUNDS = 10;
exports.MAX_ROUNDS = MAX_ROUNDS;

function num(v) {
    var n = parseInt(v, 10);
    return isFinite(n) ? n : NaN;
}

// 한도까지 이만큼 남았으면 요청 시작 때 읽은 부모 값을 믿지 않고 다시 읽는다. 같은 컨테이너에 동시에 들어온
// 요청들은 모두 같은 (낡은) cni 를 읽는다 — 한도 바로 아래에서 몰리면 다 같이 '안 넘는다' 로 건너뛰어 몰린 만큼
// 넘은 채 남았다(로컬 동시 24 측정, mni 100 → 122). 배포 워커가 24개라 그보다 넉넉히 잡았다.
var NEAR = 32;
exports.NEAR = NEAR;

// 요청 시작 때 읽은 부모(app.js 가 targetObject 로 둔 cnt 행)로 거른다. 한도와 먼 컨테이너(배포 대부분 —
// 기본 한도 3153600000)에서는 질의를 하나도 더하지 않는다. 한도에 NEAR 안으로 가까우면 enforce 가 다시 읽는다.
// 그보다 많은 요청이 한꺼번에 몰려 넘은 것은 스윕이 치운다.
exports.may_exceed = function (parent, cs) {
    if (!parent) { return false; }
    var mni = num(parent.mni);
    var mbs = num(parent.mbs);
    if (!isFinite(mni) || !isFinite(mbs)) { return false; }   // 한도를 모르면 지우지 않는다
    var cni = num(parent.cni);
    var cbs = num(parent.cbs);
    if (!isFinite(cni) || !isFinite(cbs)) { return true; }   // 지금 값을 모르면 읽어 본다
    var size = isFinite(num(cs)) ? num(cs) : 0;
    return (cni + 1 + NEAR > mni) || (cbs + (1 + NEAR) * size > mbs);
};

// own_cs 는 새 cin 의 cs 다. 콜백은 언제나 (null, { deleted }) 다 — 생성 응답을 바꾸지 않는다.
exports.enforce = function (connection, pi, new_ri, own_cs, callback) {
    function done(n) { callback(null, { deleted: n }); }

    db_sql.select_cni_parent(connection, pi, function (err, rows) {
        if (err) {
            console.error('[cin_limit] 부모를 못 읽었다 pi=' + pi + ' — 스윕에 맡긴다');
            return done(0);
        }
        if (!rows || rows.length !== 1) { return done(0); }

        var r = rows[0];
        var cni = num(r.cni), cbs = num(r.cbs), mni = num(r.mni), mbs = num(r.mbs);
        if (!isFinite(cni) || !isFinite(cbs) || !isFinite(mni) || !isFinite(mbs)) { return done(0); }

        // 자기 몫
        var q_cnt = (cni > mni) ? 1 : 0;
        var q_cs = Math.min(Math.max(0, cbs - mbs), Math.max(0, num(own_cs) || 0));
        if (q_cnt === 0 && q_cs === 0) { return done(0); }

        if (global.cnt_counter_trigger) { return by_trigger(connection, pi, new_ri, q_cnt, q_cs, done); }

        var rounds = 0;
        var deleted = 0;
        var deleted_cs = 0;

        function next() {
            if (deleted >= q_cnt && deleted_cs >= q_cs) { return finish(); }
            if (rounds >= MAX_ROUNDS) { return finish(); }
            rounds++;
            db_sql.select_oldest_cin(connection, pi, new_ri, 1, function (err2, cand) {
                if (err2) {
                    console.error('[cin_limit] 후보를 못 읽었다 pi=' + pi + ' — 스윕에 맡긴다');
                    return finish();
                }
                if (!Array.isArray(cand) || cand.length === 0) { return finish(); }   // 새 cin 말고는 없다
                var row = cand[0];
                db_sql.delete_cin_one(connection, row.ri, function (err3, n) {
                    if (err3) {
                        console.error('[cin_limit] 삭제 실패 ri=' + row.ri + ' — 남은 것은 스윕에 맡긴다');
                        return finish();
                    }
                    if (n > 0) {   // 0 이면 다른 요청이 먼저 지웠다 — 세지 않고 다시 읽는다
                        deleted += n;
                        deleted_cs += num(row.cs) || 0;
                    }
                    next();
                });
            });
        }

        function finish() {
            if (deleted === 0) { return done(0); }
            db_sql.decrement_cnt_counters(connection, pi, deleted, deleted_cs, function (err4) {
                if (err4) {
                    // cin 은 지워졌는데 카운터가 그대로다 — 부풀어 있는 채로 남는다. 정합이 실측으로 맞춘다.
                    console.error('[cin_limit] 카운터 감산 실패 pi=' + pi + ' deleted=' + deleted);
                }
                done(deleted);
            });
        }

        next();
    });
};

// 카운터 트리거(026)가 있을 때 — 지울 건수를 정하고 **한 문장으로** 지운다. 카운터는 그 문장이 트리거로 내린다.
//   개수 몫만 있으면(q_cs 0) 1건을 바로 지운다 — 부모 재확인과 삭제, 문장 둘이다.
//   크기 몫이 있으면 가장 오래된 cin 몇 건의 cs 를 먼저 읽어 몫을 채우는 건수 k 를 정하고(MAX_ROUNDS 건까지),
//   k 건을 한 문장으로 지운다.
// 두 요청이 같은 후보를 고르면 뒤 요청은 앞 요청이 잡은 행을 기다렸다가 **다음 행**을 지운다 — 0건으로 돌아와 다시
// 읽는 일이 없다. 그래서 크기 몫에서 미리 읽은 cs 와 실제로 지운 행의 cs 가 다를 수 있다(동시에 지운 요청이 있을 때만).
// 한 컨테이너의 cin 은 크기가 비슷해 그 차이가 작고, 넘은 채 남은 것은 스윕이 치운다.
function by_trigger(connection, pi, new_ri, q_cnt, q_cs, done) {
    function del(k) {
        db_sql.delete_oldest_cin(connection, pi, new_ri, k, function (err, n) {
            if (err) {
                console.error('[cin_limit] 삭제 실패 pi=' + pi + ' — 남은 것은 스윕에 맡긴다');
                return done(0);
            }
            done(n);
        });
    }

    if (q_cs === 0) { return del(1); }

    db_sql.select_oldest_cin(connection, pi, new_ri, MAX_ROUNDS, function (err, rows) {
        if (err) {
            console.error('[cin_limit] 후보를 못 읽었다 pi=' + pi + ' — 스윕에 맡긴다');
            return done(0);
        }
        var k = 0, sum = 0;
        (Array.isArray(rows) ? rows : []).some(function (r) {
            k++;
            sum += num(r.cs) || 0;
            return k >= q_cnt && sum >= q_cs;
        });
        if (k === 0) { return done(0); }   // 새 cin 말고는 없다
        del(k);
    });
}
