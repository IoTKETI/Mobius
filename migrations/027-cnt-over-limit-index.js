'use strict';
// cnt 에 "한도를 넘겼는가" 를 담은 함수 인덱스를 건다 — 마스터의 보존 스윕이 넘은 컨테이너만 읽는다.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// 스윕은 10초마다(conf purgeSweepMs) `cni > mni or cbs > mbs` 인 컨테이너를 찾는다(sql_action.select_over_limit).
// 컬럼끼리의 비교라 보통 인덱스로는 못 찾고 cnt 를 전수로 읽었다. 배포 실측(2026-12-18, 15분 창): 91번 · 매번
// 40,506행 · 평균 36ms — 전체 DB 시간의 20.4% 로 문장 하나로는 가장 컸다. 컨테이너 수에 비례해 커진다.
// 넘은 컨테이너는 십여 개뿐이라 그 여부에 인덱스를 걸면 그만큼만 읽는다.
//
// ── 왜 함수 인덱스인가 ──────────────────────────────────────────────────
// 생성 컬럼을 두고 인덱스를 걸면 `select *` 로 읽는 컨테이너 응답에 그 컬럼이 나간다(migrations/004 에서 겪었다 —
// INVISIBLE 로 막았다). 함수 인덱스의 숨은 컬럼은 어디에도 보이지 않는다. MySQL 8.0.13 부터.
//
// **질의의 식이 이 식과 같아야 탄다.** 식은 sql_action.over_limit_expr 가 만들고, 스키마 파일 두 곳과 이 파일에 같은
// 식이 있다. test/sweep-index 가 대조하고 test/mysql/sweep-index 가 실제로 타는지 본다.
//
// ── 카운터를 바꾸는 쓰기의 비용 ─────────────────────────────────────────
// cin 이 들어올 때마다 트리거(026)가 cni · cbs 를 바꾼다. 식의 값(0 · 1)이 그대로면 인덱스 항목은 바뀌지 않는다.
// 로컬 실측(8.0.45, 40,506행): 갱신 p50 0.117 → 0.119ms, p99 0.313 → 0.412ms. 찾기 p50 6.53 → 0.16ms.
//
// ── 왜 autoApply 가 아닌가 ──────────────────────────────────────────────
// 인덱스를 만드는 것은 종류로 기동 경로에서 금지한다(test/db-bootstrap, 013 과 같다). 손으로 적용한다:
//   node tools/migrate.js --apply mysql --only 027-cnt-over-limit-index
// cnt 는 컨테이너 수만큼이라 즉시 끝난다(로컬 40,506행 0.13초). 만드는 동안 cnt 를 바꾸는 쓰기(cin 생성의 카운터)는
// 기다린다 — 함수 인덱스는 숨은 컬럼을 같이 더하는 일이라 서버가 LOCK=NONE 을 거절하고 LOCK=SHARED 까지만 받는다
// (8.0.45 실측, ER_ALTER_OPERATION_NOT_SUPPORTED_REASON). 읽기는 막지 않는다. 서버를 띄운 채 해도 되고 코드와 순서
// 상관없다 — 인덱스가 없으면 같은 질의가 cnt 를 전수로 읽는다. 재기동도 필요 없다.
//
// SQLite 는 mobiusdb_sqlite.sql 의 CREATE INDEX IF NOT EXISTS 가 기동 때 만든다.
// 되돌리려면 DROP INDEX idx_cnt_over_limit ON cnt;

function hasIndex(ctx, cb) {
    ctx.db.run(
        ctx.db.raw(
            'select count(*) as n from information_schema.statistics ' +
            'where table_schema = database() and table_name = ? and index_name = ?',
            ['cnt', 'idx_cnt_over_limit']),
        ctx.conn,
        function (err, rows) {
            if (err) { return cb(err, rows); }
            cb(null, !!(rows && rows[0] && parseInt(rows[0].n, 10) > 0));
        });
}

module.exports = {
    id: '027-cnt-over-limit-index',
    description: 'cnt 에 한도 초과 여부의 함수 인덱스 — 보존 스윕이 넘은 컨테이너만 읽는다',
    backends: ['mysql'],

    inspect: function (ctx, cb) {
        hasIndex(ctx, function (err, exists) {
            if (err) { return cb(err, null); }
            cb(null, exists ? '이미 있음 — 적용하면 이력만 남긴다'
                            : '없음 — cnt 는 컨테이너 수만큼이라 즉시 끝난다 (INPLACE, 그동안 cnt 쓰기는 기다린다)');
        });
    },

    up: function (ctx, cb) {
        hasIndex(ctx, function (err, exists) {
            if (err) { return cb(err, exists); }
            if (exists) {
                console.log('    (인덱스가 이미 있다 — 만들지 않고 이력만 남긴다)');
                return cb(null, { affectedRows: 0 });
            }
            // 끝에 배타 메타데이터 잠금이 잠깐 필요하다. 기본값(1년)이면 남의 긴 트랜잭션 뒤에서 기다리는 동안 cnt 를
            // 읽고 쓰는 요청이 전부 그 뒤에 선다 — 10초만 기다린다(넘으면 실패, 다시 치면 된다). 러너가 세션 값을 되돌린다.
            ctx.db.run(ctx.db.raw('SET SESSION lock_wait_timeout = 10'), ctx.conn, function (serr, sres) {
                if (serr) { return cb(serr, sres); }
                // timeoutMs: 0 — 001 과 같은 관례. 드라이버가 먼저 끊으면 러너는 실패로
                // 보고하는데 서버는 DDL 을 끝내는 어긋난 상태가 된다.
                ctx.db.run(
                    ctx.db.raw('ALTER TABLE cnt ADD INDEX idx_cnt_over_limit ' +
                        '((case when cni > mni or cbs > mbs then 1 else 0 end)), ALGORITHM=INPLACE, LOCK=SHARED'),
                    ctx.conn, cb, { timeoutMs: 0 });
            });
        });
    }
};
