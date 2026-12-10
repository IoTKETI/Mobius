'use strict';
// mgo.dbl → mgo.dlb — dvi(deviceInfo)의 deviceLabel 컬럼 이름을 규격 약칭으로 맞춘다.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// 규격(TS-0004 R2 V2.7.1 · R3 V3.11.2)의 deviceLabel 약칭은 dlb 이고 dbl 은 규격 어디에도 없다 — 오타다.
// 속성 목록(attr_lists.js)은 dlb 인데 컬럼·빌더(mgo.js)·SQL 이 dbl 이라, 클라이언트가 보낸 dlb 는
// 저장되지 않고 버려졌다. mgmtObj 는 type_resolver 가 생성을 400-3 으로 막아 지금은 드러나는 길이
// 없다. 배포 mgo 0행(2026-12-10 읽기 전용 확인).
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 이름만 바꾼다. MySQL 8.0.28 부터 RENAME COLUMN 은 INSTANT 다 — 메타데이터만 바꾸고 행 버전도 올리지
// 않는다(배포 8.0.46). **ALGORITHM=INSTANT 를 명시한다** — 조건이 안 맞으면 서버가 거절하므로 모르는
// 사이에 재작성이 시작되지 않는다. SQLite 는 3.25 부터 RENAME COLUMN 이 스키마 텍스트만 고친다
// (드라이버 번들 3.44.2). 그래서 기동 경로에 둔다 — 코드와 적용의 순서를 맞출 일이 없다.
//
// 끝의 배타 메타데이터 잠금을 오래 기다리지 않게 lock_wait_timeout 을 10초로 건다(020 과 같다).
// mgo 는 행이 없어 잡을 것이 없지만, 기동 경로라 남이 잡고 있으면(다른 세션의 열린 트랜잭션·
// --single-transaction 백업) 기본값(1년)이면 기동이 거기서 멈춘다. 넘으면 실패를 찍고 기동은 계속하며
// 다음 기동이 다시 한다. 러너가 끝날 때 세션 값을 되돌린다(db.resetSession).
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
//   ALTER TABLE mgo RENAME COLUMN dlb TO dbl, ALGORITHM=INSTANT;   그리고 이력 행을 지운다.
// 코드는 dlb 를 쓰므로 되돌리면 dvi 생성·갱신이 실패한다(HTTP 로는 닿지 않는다).

// 끝난 상태는 "dlb 가 있다" 하나다. 없으면 바꾼다 — dbl 도 없으면 서버가 거절해 실패로 남는다.
function columns(ctx, cb) {
    var sql = (ctx.backend === 'sqlite')
        ? "select name as c from pragma_table_info('mgo') where name in ('dbl', 'dlb')"
        : "select column_name as c from information_schema.columns" +
          " where table_schema = database() and table_name = 'mgo' and column_name in ('dbl', 'dlb')";
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        var have = {};
        (rows || []).forEach(function (r) { have[r.c || r.C] = true; });
        cb(null, have);
    });
}

module.exports = {
    id: '022-mgo-rename-dbl-dlb',
    description: 'mgo.dbl → dlb — dvi deviceLabel 의 규격 약칭 (RENAME COLUMN, INSTANT)',
    backends: ['mysql', 'sqlite'],

    // **기동 시 자동 적용해도 되는 마이그레이션이다.** 이름만 바꾸고 행을 건드리지 않는다 — 011 과 같은 성격.
    autoApply: true,

    inspect: function (ctx, cb) {
        columns(ctx, function (err, have) {
            if (err) { return cb(err, null); }
            if (have.dlb) { return cb(null, '이미 dlb — 적용하면 이력만 남긴다'); }
            if (!have.dbl) { return cb(null, 'dbl 도 dlb 도 없다 — mgo 표가 다른 모양이다. 적용하면 실패한다'); }
            cb(null, 'dbl → dlb (' + (ctx.backend === 'sqlite' ? 'SQLite, 즉시' : 'ALGORITHM=INSTANT, 행 수와 무관하게 즉시') + ')');
        });
    },

    up: function (ctx, cb) {
        columns(ctx, function (err, have) {
            if (err) { return cb(err, have); }
            if (have.dlb) {
                console.log('    (이미 dlb — 이력만 남긴다)');
                return cb(null, { affectedRows: 0 });
            }
            var sql = (ctx.backend === 'sqlite')
                ? 'ALTER TABLE mgo RENAME COLUMN dbl TO dlb'
                : 'ALTER TABLE mgo RENAME COLUMN dbl TO dlb, ALGORITHM=INSTANT';
            var before = (ctx.backend === 'sqlite') ? null : 'SET SESSION lock_wait_timeout = 10';
            (function alter(next) {
                if (!before) { return next(); }
                ctx.db.run(ctx.db.raw(before), ctx.conn, function (serr, sres) {
                    if (serr) { return cb(serr, sres); }
                    next();
                });
            })(function () {
                ctx.db.run(ctx.db.raw(sql), ctx.conn, function (aerr, ares) {
                    if (aerr) {
                        console.error('    ALTER 실패: ' + ((ares && (ares.sqlMessage || ares.message)) || ares));
                        if (ctx.backend !== 'sqlite') {
                            console.error('    잠금 대기(10초)를 넘었으면 다른 세션이 mgo 를 잡고 있던 것이다 — 다음 기동이 다시 한다.');
                            console.error('    ALGORITHM=INSTANT 를 못 쓰면 서버가 거절한다 — MySQL 8.0.28 이상인지 확인할 것');
                        }
                        return cb(aerr, ares);
                    }
                    console.log('    mgo.dbl → dlb (' + (ctx.backend === 'sqlite' ? 'SQLite' : 'INSTANT') + ')');
                    cb(null, { affectedRows: 1 });
                }, { timeoutMs: 0 });
            });
        });
    }
};
