// counters — 컨테이너 카운터(cni · cbs) · 정합 · 보존 스윕 · 한도 밖 cin · 부모 st.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');

var common = require('./common');
var keyset = common.keyset;
var free_of_trash = common.free_of_trash;

// 컨테이너의 현재 cni/cbs/st 를 돌려준다. **읽기만 한다.**
//
// 예전에는 매번 cin 을 전부 세는 O(n) 집계를 돌렸다. 저장된 cnt.cni/cbs 를
// 못 믿었기 때문인데, 그 불신에는 근거가 있었다 — 감소 경로가 깨져 있어서
// CIN 을 지워도 cni 가 안 줄었다 (update_cnt_by_delete 의 cs 인자 누락, ea40cbc).
// 지금은 저장값을 유지하는 주체가 전부 증분이거나 실측 절대 대입이라 믿을 수 있고,
// 드리프트는 reconcile_cnt_counters 가 주기적으로 잡는다.
//
// **여기 있던 한도 정리(checkAndPurge -> delete_oldest)를 뺐다.**
//
// 이 함수의 유일한 호출부는 컨테이너 PUT(type_writers.js 의 cnt 갱신)이고 그것은
// **워커**가 처리한다. 한도 정리는 주기 작업의 purge_sweep 하나가 맡는다. 여기서
// 정리하던 판은, 주기 작업이 컨테이너를 한도까지 내려놓은 직후 낡은 cni 를 들고
// 진입한 워커가 재확인 없이 다음 100건을 더 지웠다. lookup 삭제는
// FK(cin_ri ON DELETE CASCADE)라 cin 본문까지 되돌릴 수 없이 사라진다.
//
// 컨테이너 PUT 은 무엇도 지우지 않는다 — 한도 밖 cin 은 읽을 때 숨고(mobius/cin_window.js) 스윕 주기
// (global.purge_sweep_ms) 안에 지워진다. 본문에 mni · mbs 가 있는 PUT 은 그 순간 숨어 있는 cin 의 경계를 cnt_hide 에
// b 로 저장한다(type_writers.js 의 cnt 갱신 → cin_window.freeze) — 한도를 높여도 b 이하는 계속 숨는다. 숨은 cin 을
// 지우는 것은 스윕(purge_sweep → delete_oldest → cin_window.purge) 하나다.
exports.get_cni_count = function (connection, obj, callback) {
    _this.select_cni_parent(connection, obj.ri, function (err, rows) {
        if (err || !rows || rows.length !== 1) {
            callback(0, 0, 0);
            return;
        }

        var r = rows[0];
        callback(
            parseInt(r.cni || 0, 10),
            parseInt(r.cbs || 0, 10),
            (r.st == null) ? 0 : parseInt(r.st, 10));
    });
};

// 경계 w 이하 — (ct, ri) ≤ (w.ct, w.ri). 숨은 cin 이다.
function upto(qb, w) {
    return qb.andWhere(function () {
        this.where('ct', '<', w.ct).orWhere(function () {
            this.where('ct', w.ct).andWhere('ri', '<=', w.ri);
        });
    });
}

// select_st 는 여기 있었다. 호출부가 없어 지웠다 — st 는 select_cni_parent 가
// lookup 조인으로 함께 읽는다.

// 한 컨테이너에서 숨은 자식(b 이하 · 한도 밖)을 지운다. **주기 작업의 purge_sweep 만 부른다.**
//
// 순서: **실측 -> 어긋남 보정 -> 정리.** 저장값(cnt.cni/cbs)으로는 지울지 말지를 정하지 않는다.
//
// 저장값은 실제보다 클 수 있다 — 카운터 트리거(026)가 없으면 delete_lookup_et 이
// lookup 을 지우면서 cnt 를 감산하지 않고, 트리거가 있어도 트리거가 서기 전의 어긋남이 남아 있을 수 있다.
// 정리(mobius/cin_window.js 의 purge)는 오래된 쪽 경계를 카운터로 세므로, 부풀어 있으면 **보이는 cin 을 숨은 것으로
// 보고 지운다.** lookup 삭제는 FK(cin_ri ON DELETE CASCADE)라 cin 본문까지 되돌릴 수 없이 사라진다. 그래서 정리 전에
// 실측으로 카운터를 맞춘다.
//
// 실측은 cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다. lookup 을 조인하면
// 자식 수만큼 cin 에 랜덤 접근해서 114,627행 기준 7.178s 대 0.142s 였다.
// 12만 8천 행 컨테이너 실측 0.114s — 관문 값으로 충분히 싸다.
//
// 실측과 보정에는 트랜잭션과 행 잠금이 없다. 지우는 것은 cin_window 의 경계 **이하**뿐이고, 한 번 숨은 행은 계속 숨는다 —
// 경계를 내리는 두 연산(본문에 한도가 있는 PUT · cin 의 DELETE)은 숨은 행을 지우지 않고 그 순간의 경계를 cnt_hide 에 b 로
// 저장한다(cin_window.freeze). 지우는 쪽(cin_window.purge)은 조각마다 컨테이너 lookup 행을 잠그고, b 이하는 hn · hb 를 줄이며
// 지우는 1단계만, 그 위는 b 가 없을 때만(2단계) 지운다. 카운터는 트리거가 내리거나(026) 실제로 지운 건수만 상대로 내린다.
//
// obj.hide 는 경계 목록(select_hide_containers)에서 온 컨테이너다 — 한도 안이어도 b 이하를 지우러 들어간다(아래 3).
//
// budgetMs 는 이 컨테이너에 쓸 시간이다. 넘기면 그 조각을 끝으로 멈추고 남은 것은 다음 바퀴가 지운다 — 한 컨테이너의
// 큰 백로그(mni 를 낮춘 큰 컨테이너)가 다른 컨테이너를 밀어내지 않게. 한 바퀴 몇 건이라는 상한은 없다.
function delete_oldest(connection, obj, budgetMs, onProgress, callback) {
    var del_id = 'delete_oldest ' + obj.ri + ' - ' + require('shortid').generate() + '';
    console.time(del_id);

    var mni = parseInt(obj.mni, 10);
    var mbs = parseInt(obj.mbs, 10);

    function done(err, n) {
        console.timeEnd(del_id);
        callback(err, n);
    }

    // 한도를 모르면 **아무것도 지우지 않는다.** 한도가 없으면 무엇이 초과분인지
    // 정의되지 않는다. mni 가 NULL 이거나 문자열이 아니거나 해서 NaN 이 되는 순간이 그 경로다.
    // (배포 실측: cnt 30,306행 중 mni/mbs 가 NULL 인 것은 0건. 그래도 닫는다.)
    if (!isFinite(mni) || !isFinite(mbs)) {
        console.error('[delete_oldest] 한도를 모른다 — 지우지 않는다 ri=' + obj.ri +
                      ' mni=' + obj.mni + ' mbs=' + obj.mbs);
        return done(null, 0);
    }

    // 카운터 트리거(026)가 있으면 카운터에 절대값을 쓰지 않는다 — 실측과 대입 사이에 들어오고 나간 cin 도 트리거가
    // 셌다. 대입하면 그 몫을 덮는다. 저장값과 실측을 한 문장으로 읽어 차이만 상대로 더한다(정합과 같은 방법).
    var by_trigger = !!global.cnt_counter_trigger;

    // 1) 실측한다.
    function measure(cb) {
        if (by_trigger) {
            _this.measure_cnt_counters(connection, obj.ri, 0, function (e, rows) {
                var m = e ? null : _this.counter_drift(rows);
                if (!m) { return cb(e || true, rows); }
                cb(null, m.nc, m.sc, m);
            });
            return;
        }
        facade.run(facade.k('cin')
            .count('* as n')
            .sum({ s: facade.raw('coalesce(cs, 0)') })
            .where({ pi: obj.ri }), connection, function (e, rc) {
            if (e || !rc || !rc.length) { return cb(e || true, rc); }
            cb(null, parseInt(rc[0].n || 0, 10), parseInt(rc[0].s || 0, 10), null);
        });
    }

    // 2) 저장값이 어긋나 있으면 실측으로 고친다 — 드리프트 자가 치유.
    function fix(actual_cni, actual_cbs, snap, cb) {
        if (by_trigger) {
            if (snap.d_cni === 0 && snap.d_cbs === 0) { return cb(); }
            _this.adjust_cnt_counters(connection, obj.ri, snap.d_cni, snap.d_cbs, function (eh, rh) {
                if (eh) {
                    console.error('[delete_oldest] 드리프트 보정 실패 ri=' + obj.ri + ' : ' + ((rh && rh.message) || rh));
                }
                else {
                    console.log('[delete_oldest] 드리프트를 보정했다 ri=' + obj.ri +
                                ' cni->' + actual_cni + ' cbs->' + actual_cbs);
                }
                cb();
            });
            return;
        }
        // 트리거가 없으면 절대값으로 맞춘다 — 주기 작업 프로세스의 단독 경로다. 실측과 대입 사이에 착지한 워커의 증감은 덮이지만
        // (몇 ms 의 창) 정합이 기동 때와 하루 한 번 실측으로 다시 맞춘다. 잠금을 들이지 않는다.
        facade.run(facade.k('cnt')
            .update({ cni: actual_cni, cbs: actual_cbs })
            .where({ ri: obj.ri })
            .andWhere(function () {
                this.whereNot('cni', actual_cni).orWhereNot('cbs', actual_cbs);
            }), connection, function (eh, rh) {
            if (eh) {
                // 보정이 실패하면 저장값이 부풀어 있는 채로 남고, select_over_limit 이 저장값으로 고르므로
                // 이 컨테이너가 다음 주기에 또 잡힌다. 로그가 없으면 원인을 짚을 단서가 없다.
                console.error('[delete_oldest] 드리프트 보정 실패 ri=' + obj.ri + ' : ' + ((rh && rh.message) || rh));
            }
            else if (rh && rh.affectedRows) {
                console.log('[delete_oldest] 드리프트를 보정했다 ri=' + obj.ri +
                            ' cni->' + actual_cni + ' cbs->' + actual_cbs);
            }
            cb();
        });
    }

    measure(function (err0, actual_cni, actual_cbs, snap) {
        if (err0) {
            console.error('[delete_oldest] 실측 실패 ri=' + obj.ri + ' — 아무것도 지우지 않는다');
            return done(err0, actual_cni);
        }

        fix(actual_cni, actual_cbs, snap, function () {
            // 3) 실측이 한도 안이면 지우지 않는다. 이 관문이 없으면 "cnt.cni 가 부풀어 있다" 가 곧 "멀쩡한 데이터를 지운다" 가 된다.
            //    숨김 경계가 있는 컨테이너(obj.hide — 경계 목록에서 왔다)는 예외다. 한도를 올린 뒤라 물리 개수가 한도 안이어도 b
            //    이하가 숨어 남아 있다. 그것을 지우는 것은 보이는 행을 건드리지 않는다 — purge 의 1단계는 b 이하만 지운다.
            if (!obj.hide && actual_cni <= mni && actual_cbs <= mbs) { return done(null, 0); }

            // 4) 숨은 것만 지운다(b 이하, 그다음 실제 경계 이하). 순환 require 를 피해 여기서 부른다 — cin_window 가 이 파일을 require 한다.
            require('../cin_window').purge(connection, obj.ri, { budgetMs: budgetMs, onProgress: onProgress }, function (e, r) {
                if (e) { return done(e, r); }
                done(null, r.deleted);
            });
        });
    });
}

exports.update_cnt_cni = function (connection, obj, callback) {

    var qb = facade.k('cnt')
        .update({ cni: obj.cni, cbs: obj.cbs })
        .where({ ri: obj.ri });

    facade.run(qb, connection, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

// 저장된 cni/cbs 를 실제 cin 집계와 맞춘다.
//
// get_cni_count 가 저장값을 읽게 되면서 "매번 재집계" 라는 안전망이 사라졌다.
// 카운터 트리거(026)가 없으면 감산하지 않는 경로가 남아 있어 드리프트가 생길 수 있다:
//   - delete_lookup_et (만료 스윕)
//   - 프로세스 중단, 직접 DB 조작
// 트리거가 있으면 위 삭제도 그 문장 안에서 트리거가 내린다. 남는 원인은 트리거가 서기 전에 쌓인 어긋남과
// 트리거를 지운 채 손댄 DB 다 — 기동 때 한 바퀴가 앞의 것을 맞춘다. 그때는 절대값 대신 차이만 더한다(아래 분기).
//
// 한 번에 limit 건씩만 본다. 컨테이너가 많아도 한 패스가 길어지지 않게 하려는 것이다.
// 하위 질의는 cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다.
//
// ── 운영 규모를 견디도록 설계했다 ──────────────────────────────────────
// 배포 환경: 컨테이너 30,279개, CIN 1억 4558만 행, 그중 593만 건짜리 컨테이너 존재.
//
// 1. 커서로 진행한다. 예전 구현은 ORDER BY 없이 `limit N` 만 걸어서 늘 같은
//    N개만 봤다 — 나머지 컨테이너는 영원히 검사되지 않았다.
// 2. 조인을 쓰지 않는다. 이 판단 당시 운영 스키마는 ri 가 utf8mb3_bin, pi 가
//    utf8mb3_general_ci 라 부모↔자식 조인이 인덱스를 못 썼다
//    (실측: LEFT JOIN 형태는 컨테이너 50개에 20초 상한 초과). 2026-09-06 의
//    018 로 둘 다 bin 이 되어 조인도 인덱스를 타지만, 리터럴 비교가 더 단순하고
//    빠르므로 그대로 둔다.
//    리터럴 비교는 정상적으로 인덱스를 탄다 (type: ref, Using index).
// 3. 시간 예산을 둔다. 한 번 호출이 무한정 길어지지 않게 하고 남은 몫은
//    커서로 넘긴다.
// 4. 컨테이너 하나에도 상한을 건다. 예산 검사만으로는 부족했다 — 검사는
//    컨테이너 *사이*에서만 하므로, 집계 하나가 예산보다 오래 걸리면 그
//    컨테이너가 스윕 전체를 삼킨다. 게다가 예전 판은 집계가 실패하면
//    로그만 찍고 조용히 다음으로 넘어가서, 호출자는 무슨 일이 있었는지
//    알 수 없었다.
//
//    배포 서버 실측 (2026-08-28): 가장 큰 컨테이너
//    /Mobius/KETI_MUV/.../SBUS/disarm (cni 5,930,795) 의 집계는
//    커버링 인덱스를 쓰고도(type: ref, Using index, rows 11,372,914)
//    20초 상한에 걸려 강제 종료됐다.
//
//    그래서 (a) 집계마다 aggTimeoutMs 를 걸고 남은 예산으로 더 조이며,
//    (b) maxCni 를 넘는 컨테이너는 아예 집계하지 않고 미루고,
//    (c) 실패·유예를 보고에 담아 관리자 UI 가 따로 처리할 수 있게 한다.
//    미룬 컨테이너는 어차피 매 스윕 상한에 걸릴 뿐이라, 빼는 편이
//    나머지 3만 개를 실제로 검사하게 한다.
//
//    aggTimeoutMs 는 **서버 측** 상한이다(db.statementTimeoutHint).
//    드라이버 타임아웃으로 걸면 안 된다 — 걸리는 순간 커넥션이 죽어서
//    남은 컨테이너가 전부 PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR 로 연쇄
//    실패한다(로컬 MySQL 실측). 서버 힌트는 그 문장만 중단한다.
//    SQLite 에는 해당 힌트가 없어 상한이 안 걸린다 — 임베디드 규모라
//    문제가 안 된다. maxCni 는 양쪽 백엔드에서 똑같이 동작한다.
//
// opts: { limit, cursor, budgetMs, aggTimeoutMs, maxCni }
// 콜백: (err, { checked, fixed, failed, failedRis, deferred, deferredRis,
//               nextCursor, done })
//   done=false 면 nextCursor 로 다시 부르면 이어서 돈다.
exports.reconcile_cnt_counters = function (connection, opts, callback) {
    // 예전 시그니처 (connection, limit, callback) 도 받아 준다.
    if (typeof opts === 'number') { opts = { limit: opts }; }
    opts = opts || {};

    var limit = opts.limit || 200;
    var cursor = opts.cursor || '';
    var budgetMs = (opts.budgetMs === undefined) ? 30000 : opts.budgetMs;
    // 컨테이너 하나의 집계에 허용할 시간. 0 이면 상한을 걸지 않는다.
    var aggTimeoutMs = (opts.aggTimeoutMs === undefined) ? 5000 : opts.aggTimeoutMs;
    // 저장된 cni 가 이보다 크면 집계하지 않고 미룬다. 0 이면 전부 집계한다.
    var maxCni = (opts.maxCni === undefined) ? 1000000 : opts.maxCni;

    var rec_id = 'reconcile_cnt_counters - ' + require('shortid').generate();
    console.time(rec_id);
    var started = Date.now();

    var batch = facade.k('cnt')
        .select('ri', 'cni', 'cbs')
        .where('ri', '>', cursor)
        .whereRaw(free_of_trash('cnt.ri'))
        .orderBy('ri', 'asc')
        .limit(limit);

    facade.run(batch, connection, function (err, rows) {
        if (err) {
            console.timeEnd(rec_id);
            callback(err, rows);
            return;
        }

        // 어댑터가 배열 아닌 것을 주면 `0 >= undefined` 가 false 라 루프가
        // 그대로 통과하고 rows[0].ri 에서 던진다. 그 예외는 콜백보다 앞이라
        // 호출부의 어떤 try 로도 못 잡는다. 계약을 여기서 명시적으로 만든다.
        rows = Array.isArray(rows) ? rows : [];
        var idx = 0;
        var fixed = 0;
        var failed = [];      // 집계가 실패한 컨테이너 (타임아웃 등)
        var deferred = [];    // maxCni 를 넘어 집계를 건너뛴 컨테이너
        var lastRi = cursor;

        // finish 는 **콜백을 부르지 않는다.** 결과만 여기 놓고, 부르는 것은
        // 트램펄린 밖에서 한다 (아래 pump 참고). 호출자가 던진 예외를
        // 이 루프의 잘못으로 기록하면 안 되기 때문이다.
        var result = null;

        function finish(outOfBudget) {
            // console.timeEnd 는 여기서 부르지 않는다 — 트램펄린의 단일
            // 출구에서만 부른다. 양쪽에서 부르면 thrown 갈래에서 라벨이
            // 이미 소비돼 Node 가 "No such label" 경고를 낸다.
            if (fixed > 0 || failed.length > 0 || deferred.length > 0) {
                console.log('[reconcile_cnt_counters] ' + idx + '건 확인, ' + fixed + '건 교정' +
                            (failed.length ? ', ' + failed.length + '건 실패' : '') +
                            (deferred.length ? ', ' + deferred.length + '건 유예(대형)' : ''));
            }
            result = {
                checked: idx,
                fixed: fixed,
                failed: failed.length,
                failedRis: failed,
                deferred: deferred.length,
                deferredRis: deferred,
                nextCursor: lastRi,
                // 배치를 다 채웠거나 예산이 끊겼으면 아직 남았다.
                done: !outOfBudget && rows.length < limit
            };
        }

        // 예산이 한 건을 볼 만큼 남지 않았으면 시작하지 않는다. 남은 예산이
        // 몇 ms 뿐인데 집계를 걸면 그 컨테이너가 '실패' 로 기록되는데,
        // 실제로는 느린 게 아니라 그냥 시간이 없었을 뿐이다 — 관리자 UI 에
        // 가짜 후보를 올리게 된다.
        var MIN_SLICE_MS = 200;
        // budgetMs: 0 은 "예산 없음" 이 아니라 "시간이 없다" 는 뜻이다
        // (첫 컨테이너를 보기 전에 멈춘다). null 을 줘야 예산을 안 건다.
        var hasBudget = (budgetMs !== null && budgetMs !== undefined);

        // ── 트램펄린 ────────────────────────────────────────────────────
        //
        // **콜백이 동기로 돌아오면 이 루프는 재귀가 된다.**
        //
        // mysql2 는 커넥션이 죽으면 addCommand 를 _addCommandClosedState 로
        // 갈아끼우는데(base/connection.js:960-968 의 close, :219-229 의
        // _handleFatalError), 그것이 cmd.onResult(err) 를 process.nextTick 없이
        // **그 자리에서** 부른다(:207-217). 그러면 execute -> facade.run ->
        // 여기까지 전부 한 스택 위에서 돌아오고, next() 가 다음 행으로 가면서
        // 행마다 열 몇 프레임씩 쌓인다.
        //
        // 실측(2026-09-04, 죽은 커넥션을 흉내낸 동기 실패 어댑터):
        //
        //     행 1,000  콜백 도착
        //     행 1,500  RangeError: Maximum call stack size exceeded
        //     행 2,000  RangeError — **콜백이 아예 안 온다**
        //
        // periodic_jobs.js 는 limit 2000 을 준다. 즉 이 경로는 오늘 열려 있다. 그리고
        // 그 RangeError 는 드라이버 프레임에서 터져 나오므로 호출부의 어떤
        // try 로도 못 잡는다 — 주기 작업 프로세스가 죽고, 새로 떠서 같은 자리에서 또 죽는다.
        //
        // 트램펄린은 동기로 돌아온 호출을 깃발로만 받아 **스택을 상수로**
        // 유지한다. 정상(비동기) 경로에는 tick 이 하나도 늘지 않는다.
        //
        // ── 대신 무엇을 치르는가 ────────────────────────────────────────
        //
        // 스택 깊이 상한이 **이벤트 루프 블로킹 시간**으로 바뀐다. 죽은
        // 커넥션에서는 남은 행을 한 tick 안에 다 돈다. 실측(TCP 리스너로
        // accept 지연을 함께 측정):
        //
        //     행  2,000   블로킹 28.5ms   신규 접속 응답 31.1ms
        //     행 20,000   블로킹  145ms   신규 접속 응답  146ms
        //
        // 표의 신규 접속 응답은 이 코드가 마스터(accept 루프)에서 돌 때 잰 것이다. 지금은 주기 작업
        // 프로세스에서 돌아 접속 수락과 상관없다 — 막히는 것은 그 프로세스의 다음 틱뿐이다.
        //
        // 한도를 크게 올릴 일이 생기면 이 숫자를 다시 재고, N행마다
        // setImmediate 로 양보하는 항복점을 넣을 것.
        var pumping = false;
        var again = false;

        function next() {
            if (pumping) { again = true; return; }   // 동기 재진입 — 깃발만 세운다
            pumping = true;
            var thrown = null;
            do {
                again = false;
                try { step(); }
                catch (e) { thrown = e; break; }
            } while (again && result === null);
            pumping = false;

            // **콜백은 루프 밖에서 부른다.** 안에서 부르면 호출자가 던진
            // 예외를 이 루프의 잘못(LOOP_THREW)으로 기록하게 된다.
            if (thrown) {
                console.timeEnd(rec_id);
                // 던져서 콜백을 잃는 대신 에러로 돌려준다. 호출부는 래치를
                // 놓을 기회를 얻는다 — 이것이 "조용한 영구 정지" 와
                // "한 주기 실패" 를 가른다.
                //
                // **이 그물이 덮는 것은 step() 안에서 던진 것뿐이다.**
                // 드라이버 콜백이 비동기로 온 뒤 그 본문에서 던지면 여기
                // 밖이다 — 그 경우는 원래도 콜백을 잃었고 지금도 잃는다.
                // 동기로 돌아온 경로(죽은 커넥션)가 이 수정의 대상이다.
                return callback(true, { code: 'LOOP_THREW', message: thrown.message,
                                        stack: thrown.stack });
            }
            if (result !== null) {
                console.timeEnd(rec_id);
                var r = result;
                result = null;
                return callback(null, r);
            }
        }

        function step() {
            if (idx >= rows.length) { return finish(false); }
            if (hasBudget && (Date.now() - started) >= Math.max(0, budgetMs - MIN_SLICE_MS)) {
                return finish(true);
            }

            var row = rows[idx++];
            lastRi = row.ri;

            // 너무 큰 컨테이너는 집계 자체가 예산을 넘긴다. 건너뛰고 보고에 남긴다.
            // 게이트는 저장된 cni 로 하는데, 그 값이야말로 지금 의심하는 값이다.
            // 저장값이 실제보다 작게 어긋나 있으면 여기를 통과해 집계를 시도하고
            // 그때는 aggTimeoutMs 가 받아 낸다 — 두 겹으로 막힌다.
            if (maxCni && (parseInt(row.cni, 10) || 0) > maxCni) {
                deferred.push(row.ri);
                // 이 갈래는 비동기 호출이 없어 그대로 재귀하면 스택이 쌓인다
                // (limit 이 2000 이다). 이벤트 루프를 놓아 트래픽도 막지 않는다.
                return setImmediate(next);
            }

            // 집계 상한은 남은 예산보다 클 수 없다. 안 그러면 마지막 컨테이너
            // 하나가 예산을 넘겨 버린다.
            var capMs = 0;
            if (aggTimeoutMs) {
                var left = hasBudget ? (budgetMs - (Date.now() - started)) : 0;
                capMs = (left > 0 && left < aggTimeoutMs) ? left : aggTimeoutMs;
            }

            // 카운터 트리거(026)가 있으면 절대값을 쓰지 않는다. 저장값과 실측을 한 문장(같은 스냅숏)으로 읽어
            // 차이만 상대로 더한다 — 잰 뒤 고치기 전에 들어오고 나간 cin 은 트리거가 이미 셌으므로 덮으면 안 된다.
            if (global.cnt_counter_trigger) {
                _this.measure_cnt_counters(connection, row.ri, capMs, function (merr, mrows) {
                    if (merr) {
                        failed.push(row.ri);
                        console.error('[reconcile_cnt_counters] 집계 실패 ri=' + row.ri + ': ' +
                                      ((mrows && (mrows.driverCode || mrows.code)) || mrows));
                        return next();
                    }
                    var m = _this.counter_drift(mrows);
                    if (!m) { return next(); }   // 그 사이 컨테이너가 지워졌다
                    if (m.d_cni === 0 && m.d_cbs === 0) { return next(); }

                    console.log('[reconcile_cnt_counters] drift ri=' + row.ri +
                                ' cni ' + m.cni + '->' + m.nc + ' cbs ' + m.cbs + '->' + m.sc);
                    _this.adjust_cnt_counters(connection, row.ri, m.d_cni, m.d_cbs, function (uerr, ures) {
                        if (uerr) {
                            console.error('[reconcile_cnt_counters] 교정 실패 ri=' + row.ri + ': ' +
                                          ((ures && (ures.driverCode || ures.code)) || ures));
                        }
                        else {
                            fixed++;
                        }
                        next();
                    });
                });
                return;
            }

            // 리터럴 pi 로 집계한다 — cin_ri_idx(pi, ri, cs) 커버링 인덱스만 읽는다.
            var agg = facade.k('cin')
                .count('* as n')
                .sum('cs as s')
                .where({ pi: row.ri });

            // 상한(capMs, 위에서 남은 예산으로 조였다)은 **서버 측** 힌트로 건다. 드라이버 타임아웃(run 의
            // opts.timeoutMs)을 쓰면 안 된다 — 한 번 걸리는 순간 커넥션이
            // 죽어서 남은 컨테이너가 전부 PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR
            // 로 연쇄 실패한다. 로컬 MySQL 실측으로 확인했다: 첫 건이
            // PROTOCOL_SEQUENCE_TIMEOUT 으로 죽자 뒤의 4건이 그대로 무너졌다.
            // 서버 힌트는 그 문장만 중단하고 커넥션을 살려 둔다.
            if (capMs) {
                // `var h = hint(capMs); if (h) { agg = agg.hintComment(h); }` 였다.
                // null 검사가 곧 "이 백엔드에 상한 힌트가 있는가" 를 코어가 아는 것이다.
                agg = facade.withStatementTimeout(agg, capMs);
            }

            facade.run(agg, connection, function (aerr, ares) {
                if (aerr) {
                    failed.push(row.ri);
                    console.error('[reconcile_cnt_counters] 집계 실패 ri=' + row.ri + ': ' +
                                  ((ares && (ares.driverCode || ares.code)) || ares));
                    return next();
                }

                var a = (ares && ares[0]) || {};
                var real_cni = parseInt(a.n || 0, 10);
                var real_cbs = parseInt(a.s || 0, 10);

                if (parseInt(row.cni, 10) === real_cni &&
                    parseInt(row.cbs, 10) === real_cbs) {
                    return next();
                }

                console.log('[reconcile_cnt_counters] drift ri=' + row.ri +
                            ' cni ' + row.cni + '->' + real_cni +
                            ' cbs ' + row.cbs + '->' + real_cbs);

                _this.update_cnt_cni(connection,
                    { ri: row.ri, cni: real_cni, cbs: real_cbs },
                    function (uerr, ures) {
                        if (uerr) {
                            console.error('[reconcile_cnt_counters] 교정 실패 ri=' + row.ri + ': ' +
                                          ((ures && (ures.driverCode || ures.code)) || ures));
                        }
                        else {
                            fixed++;
                        }
                        next();
                    });
            });
        }

        next();
    });
};

// CIN 하나가 생겼을 때 부모 컨테이너의 카운터를 올린다.
//
// ── 왜 인라인인가 (예전에는 debounce 배치였다) ──────────────────────────
//
// cnt_man 이라는 모듈이 pi 별로 델타를 메모리에 모아 1초 debounce 로 flush 했다.
// 쓰기 증폭을 줄이려는 것이었는데, 배포 실측이 그 전제를 무너뜨렸다:
//
//     전체 요청량   308,425/일 = 3.6건/초   (모든 메서드·모든 타입 합계)
//     컨테이너 수   30,284개
//
// CIN 생성은 그 부분집합이므로 카운터 행 하나가 받는 쓰기는 초당 1건에도
// 한참 못 미친다. **묶을 것이 없다.** 대신 debounce 는 대가를 치르고 있었다:
//
//   - 델타가 순수 인메모리이고 종료 훅이 없어, 재시작하면 최대 11초분이
//     사라졌다. 배포 드리프트(컨테이너 30,278개 중 1,659개 = 5.5%)의 원인 중
//     하나가 이것이다.
//   - flush 마다 풀에서 커넥션을 따로 빌렸다.
//   - debounce 창의 첫 CIN 시점 사본으로 한도를 판정해, 그 사이 클라이언트가
//     mni 를 낮춰도 옛 값을 봤다.
//
// 그래서 요청 커넥션에서 그 자리에서 올린다. 문장 두 개, 둘 다 PK 인덱스다.
//
// ── 왜 두 문장인가 ─────────────────────────────────────────────────────
//
// 예전 MySQL 코드는 `update cnt, lookup set ...` 다중 테이블 UPDATE 였다.
// 그것은 크로스 조인이라 **두 행이 다 있을 때만** 갱신된다 — cnt 행 없는
// lookup 고아에서 st 만 오르는 것을 막는 성질이다.
//
// 같은 의미를 백엔드 중립으로 쓰는 방법이 바로 아래 update_parent_st 에 있다:
// whereExists 가드. 그것을 그대로 쓴다. 다중 테이블 UPDATE 는 MySQL 전용이고,
// 그 하나 때문에 이 파일에 usesqlite 분기가 남아 있었다.
// 한도를 넘긴 컨테이너를 찾는다. 보존 정책 스윕의 첫 단계다.
//
// ── 왜 스윕인가 (예전에는 CIN 삽입마다 판정했다) ────────────────────────
//
// 예전에는 CIN 이 들어올 때마다 그 컨테이너의 한도를 그 자리에서 판정하고,
// 넘었으면 그 요청을 처리하던 워커가 삭제까지 했다. 워커가 25개이므로
// **같은 컨테이너를 여러 워커가 동시에 정리**할 수 있었고, 그래서
// delete_oldest 는 트랜잭션 + SELECT ... FOR UPDATE NOWAIT 로 서로를
// 막아야 했다. 그 잠금이 다시 락 컨보이를 만들어 ER_LOCK_WAIT_TIMEOUT 이
// 390건 났고(2026-08-25 실측), NOWAIT 으로 바꾼 것이 그 대응이었다.
//
// **그리고 잠금이 없는 백엔드는 그 알고리즘을 쓸 수 없어서 SQLite 는 아예
// 다른 갈래를 갖고 있었다.** 코어에 usesqlite 분기가 남은 마지막 이유다.
//
// 정리하는 주체를 하나로 만들면 그 사슬이 뿌리에서 끊긴다. 워커 경쟁이
// 없으니 행 잠금이 필요 없고, 잠금이 없으니 백엔드를 가를 이유가 없다.
//
// 넘은 컨테이너를 찾는 질의는 함수 인덱스(027)로 넘은 것만 읽는다 — 아래 select_over_limit.
// 보존 정책 스윕 한 바퀴. 숨은 cin 이 있는 컨테이너를 골라 숨은 자식을 지운다.
//
// **주기 작업 프로세스에서만 돈다** (mobius/periodic_jobs.js). 숨은 cin 을 지우는 것은 여기 하나다 — 한도 밖 cin 은 생성이
// 지우지 않고 읽을 때 숨기고(mobius/cin_window.js), 경계를 내리는 두 연산(본문에 한도가 있는 PUT · cin 의 DELETE)은 지우지
// 않고 그 순간의 경계를 cnt_hide 에 b 로 저장한다(cin_window.freeze). 요청 경로는 cin_window.purge 를 부르지 않는다.
//
// 고르는 목록은 둘을 ri 로 합친 것이다(report.scanned 는 그 수).
//   - 한도를 넘은 컨테이너(select_over_limit, 027 인덱스, opts.limit 개까지)
//   - 경계가 있는 컨테이너 전부(select_hide_containers, cnt_hide) — 한도를 올린 뒤에는 물리 카운터가 한도 아래일 수 있어
//     027 인덱스로는 못 찾는다. 이 목록에서 온 행은 hide: true 로 delete_oldest 의 "한도 안이면 지우지 않는다" 관문을 넘는다.
//     이 질의가 실패하면 로그 한 줄을 남기고 넘은 목록만으로 이어 간다 — 넘은 컨테이너의 정리까지 멈추면 안 된다(다음 바퀴가
//     다시 읽는다).
// 한도가 수가 아닌 컨테이너는 경계가 있어도 건너뛴다(아래 step) — b 이하는 그대로 숨는다.
//
// 한 컨테이너에 쓰는 시간은 PURGE_BUDGET_MS 다(opts.budgetMs 로 바꾼다). 넘기면 그 컨테이너는 다음 바퀴가 이어서 한다.
// 한 바퀴 몇 건이라는 상한은 없다 — 숨은 행은 이미 보이지 않으므로 늦게 지워져도 응답이 틀리지 않는다.
var PURGE_BUDGET_MS = 2000;

// 넘은 목록에 경계 목록을 더한다 — ri 로 하나씩, 넘은 목록의 순서를 지키고 경계 목록에만 있는 것을 뒤에. 경계 목록에 있는
// 행은 hide: true 다.
function with_hides(over_rows, hide_rows) {
    var out = [];
    var at = Object.create(null);
    over_rows.forEach(function (r) { at[r.ri] = out.length; out.push(r); });
    hide_rows.forEach(function (r) {
        if (at[r.ri] === undefined) { at[r.ri] = out.length; out.push(r); }
        out[at[r.ri]].hide = true;
    });
    return out;
}

exports.purge_sweep = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit || 100;
    var budgetMs = (typeof o.budgetMs === 'number') ? o.budgetMs : PURGE_BUDGET_MS;
    var report = { scanned: 0, purged: 0, deleted: 0, failed: 0 };

    // 컨테이너 하나를 끝낼 때마다 부른다. 감시가 "한 바퀴가 얼마나 걸렸나"
    // 가 아니라 **"마지막 진전이 언제였나"** 를 재게 하려는 것이다.
    // purge 는 예산이 없어 한 바퀴 길이에 상한이 없다 — 한 바퀴로 재면
    // 정상 백로그 스윕이 그대로 오탐이 된다.
    // **훅이 정산을 막지 못하게 한다.** 아래 두 호출 자리 중 하나
    // (delete_oldest 콜백 안)는 트램펄린의 try 도, app.js 의 try 도 닿지
    // 않는다 — step() 은 이미 반환했고 next() 의 try 도 빠져나온 뒤다.
    // 거기서 던지면 콜백이 0회가 되어 이 수정이 막으려던 영구 래치가
    // 그대로 재현된다. app.js 의 release_quietly 와 같은 규약이다.
    var raw_progress = (typeof o.onProgress === 'function') ? o.onProgress : null;
    var onProgress = raw_progress && function (ri) {
        try { raw_progress(ri); }
        catch (e) { console.error('[purge_sweep] onProgress 실패: ' + e.message); }
    };

    _this.select_over_limit(connection, limit, function (err, over_rows) {
        if (err) { return callback(err, over_rows); }
        // reconcile 과 같은 이유로 계약을 명시적으로 만든다. 배열이 아니면
        // rows.length 가 undefined 가 되어 루프를 통과하고 rows[0] 에서 던진다.
        over_rows = Array.isArray(over_rows) ? over_rows : [];
        _this.select_hide_containers(connection, function (herr, hide_rows) {
            if (herr) {
                console.error('[purge_sweep] 경계 목록을 읽지 못했다 — 한도를 넘은 컨테이너만 본다 : ' +
                              ((hide_rows && hide_rows.message) || hide_rows));
                hide_rows = [];
            }
            sweep(with_hides(over_rows, Array.isArray(hide_rows) ? hide_rows : []));
        });
    });

    function sweep(rows) {
        report.scanned = rows.length;
        if (!rows.length) { return callback(null, report); }

        var i = 0;
        var result = null;

        // ── 트램펄린 ────────────────────────────────────────────────────
        //
        // reconcile_cnt_counters 와 같은 처방이고 같은 이유다. 죽은 커넥션은
        // 콜백을 동기로 돌려주므로(mysql2 의 _addCommandClosedState) 이 루프가
        // 재귀가 된다.
        //
        // **purge 가 지금까지 살아 있던 유일한 근거는 app.js 가 주는
        // limit 100 이었다.** 실측(2026-09-04, 동기 실패 어댑터):
        //
        //     행   100  콜백 도착      <- app.js 가 주는 값
        //     행   500  콜백 도착
        //     행 1,000  **콜백 없음**  (RangeError)
        //
        // 여유가 5~10배뿐인데 그 사실이 어디에도 안 적혀 있었다. 한도를
        // 올리는 커밋 하나면 reconcile 과 같은 영구 정지가 된다. 트램펄린은
        // 그 의존을 없앤다 — limit 이 얼마든 스택이 상수다.
        var pumping = false;
        var again = false;

        function next() {
            if (pumping) { again = true; return; }
            pumping = true;
            var thrown = null;
            do {
                again = false;
                try { step(); }
                catch (e) { thrown = e; break; }
            } while (again && result === null);
            pumping = false;

            // 콜백은 루프 밖에서. 호출자가 던진 것을 루프 잘못으로 적지 않는다.
            if (thrown) {
                return callback(true, { code: 'LOOP_THREW', message: thrown.message,
                                        stack: thrown.stack });
            }
            if (result !== null) {
                var rep = result;
                result = null;
                return callback(null, rep);
            }
        }

        function step() {
            if (i >= rows.length) { result = report; return; }
            var r = rows[i];
            i++;

            // SQLite 스키마는 이 다섯이 TEXT 라 문자열로 온다. 숫자로 바꿔야
            // 비교가 맞는다 ('9' > '10' 이 참이 되는 문제).
            var cni = parseInt(r.cni || 0, 10);
            var cbs = parseInt(r.cbs || 0, 10);

            // **한도에는 `|| 0` 을 쓰지 않는다.** mni 가 NULL 일 때 0 이 되면
            // 그것은 "한도 0" 즉 **자식을 전부 지우라**는 뜻이 된다. 모르는 값을
            // 가장 파괴적인 값으로 번역하는 셈이다. NaN 으로 두면 delete_oldest 가
            // "한도를 모른다" 로 보고 한 건도 지우지 않는다.
            var mni = parseInt(r.mni, 10);
            var mbs = parseInt(r.mbs, 10);
            if (!isFinite(mni) || !isFinite(mbs)) {
                report.failed++;
                console.error('[purge_sweep] 한도가 비어 있다 — 건너뛴다 ri=' + r.ri +
                              ' mni=' + r.mni + ' mbs=' + r.mbs);
                if (onProgress) { onProgress(r.ri); }
                return next();
            }

            console.log('[purge_sweep] ri=' + r.ri + ' cni=' + cni + '/' + mni +
                        ' cbs=' + cbs + '/' + mbs + (r.hide ? ' (경계 있음)' : ''));

            // mni/mbs 를 함께 넘긴다. delete_oldest 는 이 둘로 **실측을 판정**해서
            // 한도 안이면 한 건도 지우지 않는다. 위 cni/cbs 는 저장값이라
            // 실제보다 클 수 있고(트리거 026 이 없으면 delete_lookup_et 등이 감산하지 않는다),
            // 그것만 믿으면 멀쩡한 컨테이너를 비운다. 경계 목록에서 온 컨테이너(hide)는 한도 안이어도
            // b 이하가 숨어 있으므로 그 관문을 넘는다.
            delete_oldest(connection, { ri: r.ri, ty: r.ty, mni: mni, mbs: mbs, hide: !!r.hide },
                budgetMs, onProgress && function () { onProgress(r.ri); }, function (e, deleted) {
                if (e) {
                    report.failed++;
                    console.error('[purge_sweep] 실패 ri=' + r.ri + ' : ' +
                                  ((deleted && deleted.message) || deleted));
                } else if (deleted) {
                    report.purged++;
                    report.deleted += deleted;
                }
                if (onProgress) { onProgress(r.ri); }
                next();
            });
        }

        next();
    }
};

// 한도를 넘겼으면 1, 아니면 0 — idx_cnt_over_limit 의 식이다(migrations/027 · 스키마 파일 두 곳).
// **식이 인덱스와 같아야 탄다.** 다르게 쓰면 결과는 같지만 cnt 를 전수로 읽는다 — 배포 실측 10초마다 40,506행 ·
// 36ms 로 전체 DB 시간의 20.4% 였다(2026-12-18). test/sweep-index · test/mysql/sweep-index 가 지킨다.
function over_limit_expr() {
    var num = function (col) { return facade.numericExpr(col); };
    return '(case when ' + num('cnt.cni') + ' > ' + num('cnt.mni') +
           ' or ' + num('cnt.cbs') + ' > ' + num('cnt.mbs') + ' then 1 else 0 end)';
}

// 한도를 넘긴 컨테이너 목록. 인덱스(idx_cnt_over_limit)로 넘은 것만 읽는다. 027 을 아직 적용하지 않은 DB 는 같은
// 질의가 cnt 를 전수로 읽는다.
//
// ty 는 cnt 에 없다 — lookup 에만 있다. delete_oldest 가 자식 타입을 ty+1 로
// 구하므로 조인해서 가져온다. (cnt.ri 는 lookup.ri 를 참조하는 PK 라 1:1 이다.)
//
// 비교는 numericExpr 로 감싼다. MySQL 은 cni/mni 가 bigint 라 그냥 되지만
// SQLite 스키마는 전부 TEXT 라서 `cni > mni` 가 사전순이 된다 —
// '9' > '10' 이 참이 되어 한도 안인 컨테이너를 정리 대상으로 잡는다.
exports.select_over_limit = function (connection, limit, callback) {
    var n = parseInt(limit, 10);
    if (!(n > 0)) { n = 100; }

    facade.run(facade.k('cnt')
        .join('lookup', 'lookup.ri', 'cnt.ri')
        .select('cnt.ri as ri', 'lookup.ty as ty',
                'cnt.cni as cni', 'cnt.cbs as cbs',
                'cnt.mni as mni', 'cnt.mbs as mbs')
        .whereRaw(over_limit_expr() + ' = 1')
        .whereRaw(free_of_trash('cnt.ri'))
        .limit(n), connection, callback);
};

// CIN 생성 뒤 부모 cnt 의 cni/cbs 를 올리고 lookup 의 st 를 올린다 — 두 문장.
//
// 삭제 쪽(update_parent_by_delete)은 같은 두 문장을 transaction 으로 감싸는데
// 이쪽만 감싸지 않았다(남은 일 §4.3). 첫 문장이 성공하고 둘째가 실패하면
// cni 는 올라갔는데 st 는 안 올라간 채 남았다. 같은 모양으로 맞춘다 — 두 백엔드 모두
// 실제 BEGIN/COMMIT 이다(SQLite 는 2026-12-22 부터 — db/sqlite.js 머리말).
//
// 카운터 트리거(026)가 있으면 cni · cbs 는 lookup 에 cin 행이 들어간 그 문장이 이미 올렸다 — 여기서는 st 만 올린다
// (한 문장이라 트랜잭션이 필요 없다). 또 올리면 두 번 센다(test/cnt-counter-trigger).
// cin 삽입 트리거(028 · 029)가 있으면 이 함수를 부르지 않는다 — st 까지 그 트리거가 올린다(resource.js 의 cin 생성).
exports.update_parent_counters = function (connection, pi, cs, callback) {
    var n = (typeof cs === 'number' && isFinite(cs)) ? cs : 0;

    if (global.cnt_counter_trigger) {
        facade.run(facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: pi })
            .whereExists(facade.k('cnt').select('*').whereRaw('cnt.ri = ?', [pi])),
            connection, function (err, results) {
            if (err) {
                console.error('[update_parent_counters] 부모 st 갱신 실패 pi=' + pi +
                              ' : ' + ((results && results.message) || results));
            }
            callback(err, results);
        });
        return;
    }

    // **부모 lookup 행을 먼저 잠근다** — 컨테이너 삭제(lookup 행 → FK 로 cnt 행)와 같은 순서여야 교착이 없다
    // (migrations/029 머리말의 규칙). cin 생성은 이 함수를 자기 트랜잭션 안에서 부른다(create_cin) — 그때 이
    // 트랜잭션은 본문만 돈다(파사드의 중첩).
    facade.transaction(connection, function (conn, finish) {
        // 자식이 생겼으니 부모 stateTag 를 올린다. cnt 행이 있을 때만 —
        // 아래 UPDATE 와 같은 조건이어야 둘이 갈라지지 않는다.
        facade.run(facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: pi })
            .whereExists(facade.k('cnt').select('*').whereRaw('cnt.ri = ?', [pi])),
            conn, function (err, results) {
            if (err) { return finish(err, results); }

            facade.run(facade.k('cnt').update({
                cni: facade.raw('cni + 1'),
                cbs: facade.raw('cbs + ?', [n])
            }).where({ ri: pi }), conn, function (err2, r2) {
                finish(err2, r2);
            });
        });
    }, function (err, results) {
        if (err) {
            console.error('[update_parent_counters] 부모 갱신 실패 pi=' + pi +
                          ' : ' + ((results && results.message) || results));
        }
        callback(err, results);
    });
};

// ── 한도 밖 cin 의 숨김과 정리 (mobius/cin_window.js) ─────────────────────────
//
// 워커(조회 · 경계를 세우는 두 연산 — 본문에 한도가 있는 PUT · cin 의 DELETE)와 주기 작업(스윕)이 같이 부른다. 지우는 것은
// 스윕(cin_window.purge)뿐이다. 경계를 세우는 쪽(freeze)과 지우는 쪽(purge 의 조각)은 트랜잭션 안에서 컨테이너 lookup 행을
// 먼저 잠그고(lock_lookup_row), 조회는 잠그지 않는다. 카운터는 상대값으로만 고친다(test/counter-increment). 읽는 질의는 모두
// (pi, ty, ct) 인덱스의 범위다 — 인덱스가 PK ri 까지 담고 있어 (ct, ri) 순서가 인덱스 순서 그대로다(test/mysql/cin-window 가
// EXPLAIN 으로 본다).

// 한 컨테이너의 cin 을 한쪽 끝부터 n 건 — dir 'asc' 는 오래된 쪽, 'desc' 는 새 쪽. after 를 주면 그 다음부터(열쇠 쪽수 넘기기).
// cs 는 lookup 의 사본(011 · 012)이다 — cin 본문을 읽지 않는다.
exports.select_cin_side = function (connection, pi, dir, after, n, callback) {
    var d = (dir === 'desc') ? 'desc' : 'asc';
    facade.run(keyset(facade.k('lookup')
        .select('ri', 'ct', 'cs')
        .where({ pi: pi, ty: '4' }), d, after)
        .orderBy([{ column: 'ct', order: d }, { column: 'ri', order: d }])
        .limit(n), connection, callback);
};

// 경계 w 이하의 cin 을 오래된 것부터 n 건(ri, cs) — cin_window.purge 가 한 건씩 지울 행이다. 두 단계 · 두 모드 모두. 1단계는 지운
// 건수와 바이트를 행마다 알아야 hn · hb(와 cni · cbs)를 내리고, 2단계는 범위 DELETE 가 w 너머의 커밋 안 된 같은 초 cin 을
// 기다려 생성과 교착해서 이것으로 고른다(비잠금 읽기 — cin_window 의 take). 고른 행에는 cin 행이 없는 lookup 행(고아)도
// 들어 있다 — 어느 것이 cin 인지는 select_cin_ri_in 으로 가린다.
exports.select_cin_upto = function (connection, pi, w, n, callback) {
    facade.run(upto(facade.k('lookup')
        .select('ri', 'cs')
        .where({ pi: pi, ty: '4' }), w)
        .orderBy([{ column: 'ct', order: 'asc' }, { column: 'ri', order: 'asc' }])
        .limit(n), connection, callback);
};

// 고른 lookup 행 가운데 cin 행이 있는 것의 ri — cin_window.purge 가 한 조각(PURGE_CHUNK 건)마다 한 번 묻는다. 카운터(cni · cbs)와
// hn · hb 는 cin 행 단위라(트리거는 cin 행이 있는 lookup 행만 뺀다 — 029) 고아를 지울 때 내리면 실제 cin 보다 적어진다.
// cin 의 ri 유일 인덱스(MySQL ri_UNIQUE · SQLite PK)로 행마다 한 번 찾는다(test/mysql/cin-hide 가 EXPLAIN 으로 본다).
exports.select_cin_ri_in = function (connection, ris, callback) {
    facade.run(facade.k('cin').select('ri').whereIn('ri', ris), connection, callback);
};

// 경계를 **한 문장으로** 다시 본다 — 카운터 · 한도와 경계 이하의 개수(n_le) · 바이트(s_le)를 같은 스냅숏에서.
// 여러 문장에 걸쳐 센 경계가 그 사이 다른 정리 주체가 지운 행만큼 밀렸는지 cin_window.purge 가 이것으로 가린다.
exports.select_cin_upto_stats = function (connection, pi, w, callback) {
    var le = function () { return upto(facade.k('lookup').where({ pi: pi, ty: '4' }), w); };
    facade.run(facade.k('cnt')
        .select('cni', 'cbs', 'mni', 'mbs')
        .select(le().count('*').as('n_le'))
        .select(le().sum('cs').as('s_le'))
        .where({ ri: pi }), connection, callback);
};

// 컨테이너 여럿의 카운터와 한도 — discovery 결과에 cin 만 있고 부모 컨테이너가 없을 때(cin_window.filter_found).
// cnt PK 로 500개씩 읽는다. 숨김 경계도 select_cni_parent 와 같은 이름(hct · hri · hn · hb)으로 LEFT JOIN 해 싣는다.
exports.select_cnt_counters_in = function (connection, ris, callback) {
    var list = (ris || []).slice();
    var out = [];
    (function next() {
        if (list.length === 0) { return callback(null, out); }
        var chunk = list.splice(0, 500);
        facade.run(facade.k('cnt')
            .leftJoin('cnt_hide', 'cnt_hide.ri', 'cnt.ri')
            .select('cnt.ri', 'cnt.cni', 'cnt.cbs', 'cnt.mni', 'cnt.mbs',
                    'cnt_hide.ct as hct', 'cnt_hide.cri as hri', 'cnt_hide.hn', 'cnt_hide.hb')
            .whereIn('cnt.ri', chunk), connection,
            function (err, rows) {
                if (err) { return callback(err, rows); }
                out = out.concat(rows || []);
                next();
            });
    })();
};

// 그 경로에 컨테이너가 있는 것만 — [{ri}]. 카운터(cnt 행)를 못 읽은 부모가 정말 없는지 cin_window 가 묻는다. 타입은 읽은 뒤에
// 거른다 — 조건에 넣으면 옵티마이저가 타입 인덱스로 컨테이너를 훑는 계획을 고를 수 있다.
exports.select_containers_in = function (connection, ris, callback) {
    var list = (ris || []).slice();
    var out = [];
    (function next() {
        if (list.length === 0) { return callback(null, out); }
        facade.run(facade.k('lookup').select('ri', 'ty').whereIn('ri', list.splice(0, 500)), connection, function (err, rows) {
            if (err) { return callback(err, rows); }
            (rows || []).forEach(function (r) { if (parseInt(r.ty, 10) === 3) { out.push({ ri: r.ri }); } });
            next();
        });
    })();
};

// ── 숨김 경계 cnt_hide (migrations/031) ──────────────────────────────────────
//
// 컨테이너마다 한 행 — ri(컨테이너) · ct · cri(경계 cin 의 ct · ri) · hn · hb(경계 이하에 남은 cin 의 건수 · 바이트).
// 경계 이하는 한도와 상관없이 숨고, 그보다 새 cin 에 한도를 적용한다(mobius/cin_window.js). 행의 ri 는 컨테이너라 경계로
// 쓸 때는 { ct: row.ct, ri: row.cri } 다. 컨테이너를 지우면 외래키 CASCADE 가 이 행도 지운다.

// 컨테이너 여럿의 경계 — cnt_hide PK 로 500개씩. 경계가 없는 컨테이너는 행이 없다.
exports.select_cnt_hide_in = function (connection, ris, callback) {
    var list = (ris || []).slice();
    var out = [];
    (function next() {
        if (list.length === 0) { return callback(null, out); }
        var chunk = list.splice(0, 500);
        facade.run(facade.k('cnt_hide').select('ri', 'ct', 'cri', 'hn', 'hb').whereIn('ri', chunk), connection,
            function (err, rows) {
                if (err) { return callback(err, rows); }
                out = out.concat(rows || []);
                next();
            });
    })();
};

// 경계를 쓴다 — b = { ct, ri }(경계 cin). 행이 있으면 네 값을 바꾼다(knex 의 onConflict().merge() 가 백엔드마다
// ON DUPLICATE KEY UPDATE · ON CONFLICT DO UPDATE 를 고른다 — hit.js 의 bump_hit 과 같다).
exports.upsert_cnt_hide = function (connection, ri, b, hn, hb, callback) {
    facade.run(facade.k('cnt_hide')
        .insert({ ri: ri, ct: b.ct, cri: b.ri, hn: hn, hb: hb })
        .onConflict('ri')
        .merge(['ct', 'cri', 'hn', 'hb']), connection, callback);
};

// 경계 이하를 지운 만큼 hn · hb 를 내린다. 상대값이고 0 밑으로 가지 않는다 — MySQL 의 두 컬럼은 bigint unsigned 라 음수가
// 되는 순간 문장이 실패한다. SQLite 는 TEXT 라 수로 비교한다(numericExpr). decrement_cnt_counters 와 같은 모양이다.
exports.reduce_cnt_hide = function (connection, ri, n, cs, callback) {
    var hn = facade.numericExpr('hn');
    var hb = facade.numericExpr('hb');
    facade.run(facade.k('cnt_hide').update({
        hn: facade.raw('case when ' + hn + ' > ? then ' + hn + ' - ? else 0 end', [n, n]),
        hb: facade.raw('case when ' + hb + ' > ? then ' + hb + ' - ? else 0 end', [cs, cs])
    }).where({ ri: ri }), connection, callback);
};

exports.delete_cnt_hide = function (connection, ri, callback) {
    facade.run(facade.k('cnt_hide').where({ ri: ri }).del(), connection, callback);
};

// 컨테이너의 lookup 행을 잠근다(MySQL 은 SELECT … FOR UPDATE, SQLite 는 트랜잭션 자체가 잠금 — 파사드의 lockRow).
// 경계를 구하고 쓰는 트랜잭션의 첫 문장이다. cin 생성은 트리거가 부모 lookup 행을 잠그므로(029) 그동안 기다린다.
// 한 컨테이너의 lookup · cnt · cnt_hide 를 함께 잠그면 lookup 이 먼저다(029 의 규칙 — 컨테이너 삭제가 lookup → CASCADE 순서).
exports.lock_lookup_row = function (connection, ri, callback) {
    facade.run(facade.lockRow(facade.k('lookup').select('ri').where({ ri: ri })), connection, callback);
};

// 경계가 있는 컨테이너 전부 — 스윕이 한도를 넘은 컨테이너(select_over_limit)에 더한다. 한도를 올린 뒤에는 물리 카운터가
// 한도 아래일 수 있어 027 인덱스만으로는 못 찾는다. 경계가 있는 동안만 행이 있어 작은 표다.
// **cnt_hide 에서 시작한다** — 스윕의 죽은 커넥션 시험(test/periodic-loop-sync-callback)이 select_over_limit 을 `from \`cnt\``
// 로 가려낸다. 같은 모양이면 그 시험의 대역이 이 질의에도 컨테이너 목록을 답한다.
exports.select_hide_containers = function (connection, callback) {
    facade.run(facade.k('cnt_hide')
        .join('cnt', 'cnt.ri', 'cnt_hide.ri')
        .join('lookup', 'lookup.ri', 'cnt_hide.ri')
        .select('cnt_hide.ri as ri', 'lookup.ty as ty',
                'cnt.cni as cni', 'cnt.cbs as cbs',
                'cnt.mni as mni', 'cnt.mbs as mbs')
        .whereRaw(free_of_trash('cnt.ri')), connection, callback);
};

// cin 한 건을 지운다 — lookup 을 지우면 cin 본문은 FK(ON DELETE CASCADE)가 지운다.
// 콜백의 둘째 값은 **실제로 지운 건수**다. 다른 정리 주체가 같은 행을 먼저 지웠으면 0 이고,
// 그러면 호출부가 그 행을 감산하지 않는다 — 카운터와 hn · hb 를 실제로 지운 만큼만 내리는 근거다.
exports.delete_cin_one = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri, ty: '4' }).del(), connection, function (err, res) {
        callback(err, err ? res : ((res && res.affectedRows) || 0));
    });
};

// 저장된 cni · cbs 와 실측을 **한 문장으로** 잰다 — 같은 스냅숏이다. 카운터 트리거(026 · 029)가 있을 때 정합과 스윕이
// 쓰고, 결과는 counter_drift 로 읽는다.
//   nc  cin 행 수 · sc  cin 의 cs 합 — cin_ri_idx(pi, ri, cs) 커버링 인덱스를 한 번만 훑는다
//
// 트리거는 cin 행이 들어오고 나가는 그 문장 안에서 카운터를 바꾸고(029 — 넣을 때는 cin 삽입 트리거, 뺄 때는 cin 행이
// 있는 lookup 행만), 한 문장은 한 스냅숏을 본다. 그래서 차이(nc - cni)는 그 사이의 생성·삭제가 아니라 진짜 어긋남이다.
// cin 없이 lookup 행만 있는 ty 4(고아)는 트리거가 세지 않으므로 이 값에도 들지 않는다.
//
// lookup 의 cin 행 수를 같이 읽던 판이 있었다 — lookup 과 cin 의 개수가 다르면 "생성이 두 문장 사이에 있다" 로 보고
// 교정을 미뤘다(026 은 lookup 행을 셌다). 고아가 하나라도 있는 컨테이너는 그 개수가 영영 달라 한 번도 교정되지 않았고,
// 029 로 카운터가 cin 행 수와 같아진 뒤로는 그 판단이 쓸 데가 없어 2026-12-22 에 걷었다.
//
// 배포 실측(2026-12-20, 35만~52만 건 컨테이너 넷): 104~150ms. cin 을 개수와 합으로 두 번 훑고 lookup 을 PRIMARY 로 읽던
// 문장은 326~623ms 였고, 캐시가 비면 5초 상한에 걸렸다. capMs 는 서버 측 상한이다(0 이면 없음).
exports.measure_cnt_counters = function (connection, ri, capMs, callback) {
    var qb = facade.k('cnt')
        .crossJoin(facade.k('cin').count('* as nc').sum('cs as sc').where({ pi: ri }).as('m'))
        .select('cnt.cni', 'cnt.cbs', 'm.nc', 'm.sc')
        .where('cnt.ri', ri);
    if (capMs) { qb = facade.withStatementTimeout(qb, capMs); }
    facade.run(qb, connection, callback);
};

// 위의 한 행을 수로 — { cni, cbs, nc, sc, d_cni, d_cbs }. 행이 없으면(그 사이 컨테이너가 지워졌다) null.
exports.counter_drift = function (rows) {
    var r = Array.isArray(rows) ? rows[0] : null;
    if (!r) { return null; }
    var n = function (v) { var x = parseInt(v, 10); return isFinite(x) ? x : 0; };
    var m = { cni: n(r.cni), cbs: n(r.cbs), nc: n(r.nc), sc: n(r.sc) };
    m.d_cni = m.nc - m.cni;
    m.d_cbs = m.sc - m.cbs;
    return m;
};

// cni · cbs 에 차이만 더한다 — 상대값이라 그 사이 다른 요청(또는 트리거)이 바꾼 몫을 덮지 않는다. 0 밑으로 가지 않는다
// (MySQL 의 두 컬럼은 bigint unsigned 라 음수가 되는 순간 문장이 실패한다). SQLite 는 TEXT 라 수로 비교한다(numericExpr).
exports.adjust_cnt_counters = function (connection, ri, d_cni, d_cbs, callback) {
    function rel(col, d) {
        var c = facade.numericExpr(col);
        if (d > 0) { return facade.raw(c + ' + ?', [d]); }
        return facade.raw('case when ' + c + ' > ? then ' + c + ' - ? else 0 end', [-d, -d]);
    }
    var set = {};
    if (d_cni) { set.cni = rel('cni', d_cni); }
    if (d_cbs) { set.cbs = rel('cbs', d_cbs); }
    if (!set.cni && !set.cbs) { return callback(null, { affectedRows: 0 }); }
    facade.run(facade.k('cnt').update(set).where({ ri: ri }), connection, callback);
};

// 지운 만큼 cni·cbs 를 내린다. 상대값이라 동시에 착지한 다른 워커의 증감을 덮지 않는다.
// 0 밑으로 내려가지 않게 막는다 — MySQL 의 cbs 는 bigint unsigned 라 음수가 되는 순간 문장이 실패한다.
// SQLite 는 두 컬럼이 TEXT 라 수로 비교한다(numericExpr).
exports.decrement_cnt_counters = function (connection, pi, n, cs, callback) {
    var cni = facade.numericExpr('cni');
    var cbs = facade.numericExpr('cbs');
    facade.run(facade.k('cnt').update({
        cni: facade.raw('case when ' + cni + ' > ? then ' + cni + ' - ? else 0 end', [n, n]),
        cbs: facade.raw('case when ' + cbs + ' > ? then ' + cbs + ' - ? else 0 end', [cs, cs])
    }).where({ ri: pi }), connection, callback);
};

// 이전에는 MySQL 전용 다중 테이블 UPDATE(`update cnt, lookup set ...`)를
// db.getResult 로 보냈다. db_action.getResult 는 usesqlite 와 무관하게 항상
// MySQL 풀로 가므로, SQLite 모드에서는 MySQL 의 0개 행에 적용되고 에러 없이
// 성공 처리됐다 — st 증가가 조용히 유실됐다.
//
// tableName 은 SET 절이 아니라 조건절에만 쓰였다. "해당 ri 가 그 타입
// 테이블에 존재할 때만 올린다"는 의미이므로, EXISTS 서브쿼리로 그대로 옮긴다.
exports.update_parent_st = function (connection, obj, callback) {
    var tableName = responder.typeRsrc[parseInt(obj.ty, 10)];

    var qb = facade.k('lookup')
        .update({ st: facade.raw('st + 1') })
        .where({ ri: obj.ri })
        .whereExists(facade.k(tableName).select('*').whereRaw('??.?? = ?', [tableName, 'ri', obj.ri]));

    facade.run(qb, connection, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};

// 이전에는 MySQL 전용 다중 테이블 UPDATE 를 db.getResult 로 보냈다.
// SQLite 모드에서는 MySQL 의 0개 행에 적용돼 cni/cbs 감소가 조용히 유실됐다
// (실측: cin 은 지워지는데 cnt.cni 는 그대로).
//
// 한 문장을 두 문장으로 쪼개면 원자성을 잃으므로 transaction 으로 감싼다.
// 두 백엔드 모두 실제 BEGIN/COMMIT 이 돈다(SQLite 는 2026-12-22 부터 — db/sqlite.js 머리말).
//
// console.time 라벨이 'update_parent_by_insert' 였던 것은 복사 실수다.
//
// 카운터 트리거(026)가 있으면 cni · cbs 는 lookup 행을 지운 그 문장이 이미 내렸다 — 여기서는 st 만 올린다.
//
// cin DELETE 는 이것을 cin 행을 지운 그 트랜잭션(cin_window.freeze) 안에서 부른다 — 그래서 아래 transaction 은 중첩이라 본문만
// 돈다(db/index.js). 커밋 뒤에 따로 부르면 그 틈에 cni 가 실제 행보다 많아 그 틈의 freeze 가 cin 하나를 더 숨긴다(resource.js 의
// delete_action).
//
// cni · cbs 는 decrement_cnt_counters 로 내린다 — 0 밑으로 가지 않는다. 저장값이 이미 0 인 컨테이너(정합이 아직 못 맞춘 것)에서
// 그냥 빼면 SQLite 는 -1 을 저장하고, MySQL 은 bigint unsigned 라 문장이 실패해 그 cin DELETE 가 통째로 되돌려졌다(500-1).
// 부르는 곳은 cin DELETE 하나라 부모는 언제나 컨테이너(cnt)다.
exports.update_parent_by_delete = function (connection, obj, cs, callback) {
    if (global.cnt_counter_trigger) {
        facade.run(facade.k('lookup').update({ st: facade.raw('st + 1') }).where({ ri: obj.ri }), connection, callback);
        return;
    }

    // 부모 lookup 행을 먼저 잠근다 — update_parent_counters 와 같은 까닭(컨테이너 삭제와 같은 순서).
    facade.transaction(connection, function (conn, finish) {
        var q1 = facade.k('lookup')
            .update({ st: facade.raw('st + 1') })
            .where({ ri: obj.ri });

        facade.run(q1, conn, function (err1, r1) {
            if (err1) { return finish(err1, r1); }
            _this.decrement_cnt_counters(conn, obj.ri, 1, cs, function (err2, r2) {
                finish(err2, r2);
            });
        });
    }, function (err, results) {
        if (!err) {
        }
        callback(err, results);
    });
};
