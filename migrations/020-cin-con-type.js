'use strict';
// cin.con_type 컬럼 추가 — con 을 받은 타입(문자열·숫자·불리언·JSON)으로 되돌리기 위한 한 글자.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// con 은 아무 타입이나 담는 속성인데 cin.con 은 문자열 컬럼이다. 숫자 0 을 보내면 "0" 으로
// 저장되고, 다시 읽을 때 그것이 숫자였는지 문자열이었는지 알 수 없다 — 생성 응답·조회·rcn=4·
// 알림이 전부 "0" 을 냈다(2026-12-09 실측, 두 백엔드 같음). 값은 그대로 두고 타입만 적는다:
// s 문자열 · n 숫자 · b 불리언 · j 객체·배열 (mobius/con_value.js).
//
// 이미 있는 행은 NULL 로 남는다. 옛 행은 "0" 이 숫자로 왔는지 문자열로 왔는지 정할 근거가
// 없으므로 지금까지처럼 읽는다. 그래서 백필이 없다.
//
// ── 코드보다 먼저든 나중이든 깨지지 않는다 ───────────────────────────────
// 코어는 기동 때 이 이력을 읽어 global.cin_has_con_type 을 세운다(db_bootstrap 의 데이터 스위치).
// 이력이 없으면 지금까지처럼 동작하고 컬럼을 쓰지 않는다. 적용한 뒤 **재기동해야** 켜진다.
//
// ── 왜 INSTANT 인가 ─────────────────────────────────────────────────────
// cin 은 가장 큰 표다(배포 6,200만 행 · 249GB). 재작성이면 시간 단위이고 그동안 CIN 쓰기가
// 막힌다(018 이 cin 에 2시간 50분). MySQL 8.0.29 부터 ADD COLUMN 은 어느 위치든 INSTANT 다 —
// 메타데이터만 바꾸고 행 버전을 하나 올린다. **ALGORITHM=INSTANT 를 명시한다** — 조건이 안
// 맞으면(FULLTEXT · COMPRESSED 행 형식 · 행 버전 64회 초과) 서버가 거절하므로 모르는 사이에
// 재작성이 시작되지 않는다. cin 은 018 의 재작성으로 행 버전이 0 에서 다시 센다. inspect 가
// 지금 값(TOTAL_ROW_VERSIONS)을 보여 준다.
//
// autoApply 는 붙이지 않는다 — DDL 규칙(test/db-bootstrap.test.js). 배포 때
// node tools/migrate.js --check → --apply → 재기동. 되돌리려면
//   ALTER TABLE cin DROP COLUMN con_type, ALGORITHM=INSTANT;
// 그 뒤에는 재기동해야 한다(스위치가 켜진 채면 없는 컬럼에 쓰려 한다). 이력 행도 지운다.
//
// ── SQLite ──────────────────────────────────────────────────────────────
// 새 DB 는 mobiusdb_sqlite.sql 이 컬럼을 가진 채로 만들고 이력도 적는다. 옛 개발 DB 는
// node tools/migrate.js --apply sqlite. ADD COLUMN 은 SQLite 에서도 메타데이터만 바꾼다.

function hasColumn(ctx, cb) {
    var sql = (ctx.backend === 'sqlite')
        ? "select count(*) as n from pragma_table_info('cin') where name = 'con_type'"
        : "select count(*) as n from information_schema.columns" +
          " where table_schema = database() and table_name = 'cin' and column_name = 'con_type'";
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        cb(null, !!(rows && rows[0] && parseInt(rows[0].n || rows[0].N, 10) > 0));
    });
}

// MySQL 8.0.29+ 의 INSTANT 누적 횟수(64 가 상한). 못 읽으면 null — inspect 의 참고일 뿐이다.
function rowVersions(ctx, cb) {
    if (ctx.backend === 'sqlite') { return cb(null); }
    var sql = "select total_row_versions as v from information_schema.innodb_tables" +
              " where name = concat(database(), '/cin')";
    ctx.db.run(ctx.db.raw(sql), ctx.conn, function (err, rows) {
        if (err || !rows || !rows[0]) { return cb(null); }
        var v = rows[0].v !== undefined ? rows[0].v : rows[0].V;
        cb(v === undefined || v === null ? null : parseInt(v, 10));
    });
}

module.exports = {
    id: '020-cin-con-type',
    description: 'cin.con_type 컬럼 추가 — con 을 받은 타입으로 되돌린다 (INSTANT, 백필 없음)',
    backends: ['mysql', 'sqlite'],

    inspect: function (ctx, cb) {
        hasColumn(ctx, function (err, exists) {
            if (err) { return cb(err, null); }
            if (exists) { return cb(null, '이미 있음 — 적용하면 이력만 남긴다'); }
            if (ctx.backend === 'sqlite') {
                return cb(null, '없음 — ADD COLUMN (SQLite, 즉시)');
            }
            rowVersions(ctx, function (v) {
                cb(null, '없음 — ALGORITHM=INSTANT 라 행 수와 무관하게 즉시 끝난다. 조건이 안 맞으면 서버가 ' +
                         '거절한다(재작성하지 않는다). cin 행 버전 ' + (v === null ? '알 수 없음' : v + '/64'));
            });
        });
    },

    up: function (ctx, cb) {
        hasColumn(ctx, function (err, exists) {
            if (err) { return cb(err, exists); }
            if (exists) {
                console.log('    (컬럼이 이미 있다 — 이력만 남긴다)');
                return cb(null, { affectedRows: 0 });
            }
            var sql = (ctx.backend === 'sqlite')
                ? 'ALTER TABLE cin ADD COLUMN con_type TEXT'
                : 'ALTER TABLE cin ADD COLUMN con_type char(1) DEFAULT NULL, ALGORITHM=INSTANT';
            // INSTANT 도 끝에 배타 메타데이터 잠금을 잠깐 잡는다. 긴 조회(discovery 는 30초까지)가
            // cin 을 잡고 있으면 ALTER 가 기다리고, 그 뒤로 들어오는 CIN 쓰기가 전부 줄을 선다.
            // 그래서 기다리는 한도를 10초로 둔다 — 넘으면 실패하고 쓰기는 풀린다. 다시 치면 된다.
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
                            console.error('    잠금 대기(10초)를 넘었으면 긴 조회가 cin 을 잡고 있던 것이다 — 다시 치면 된다.');
                            console.error('    ALGORITHM=INSTANT 를 못 쓰면 서버가 거절한다 — 재작성(COPY/INPLACE)으로 ' +
                                          '떨어뜨리지 않는다. 조건(8.0.29+, FULLTEXT 없음, 행 버전 64 미만)을 확인할 것');
                        }
                        return cb(aerr, ares);
                    }
                    console.log('    cin.con_type 추가 (' + (ctx.backend === 'sqlite' ? 'SQLite' : 'INSTANT') +
                                ') — 재기동해야 코어가 쓰기 시작한다');
                    cb(null, { affectedRows: 1 });
                }, { timeoutMs: 0 });
            });
        });
    }
};
