'use strict';
// acp_audit.origin 을 text 로.
//
// origin 은 ACP·acpi 를 바꾼 요청의 X-M2M-Origin 이다. varchar(45) 라 46자 이상인 originator 가
// ACP 를 고치거나 acpi 를 바꾸면, 요청은 성공하는데 STRICT 인 MySQL 이 이력 INSERT 를 거부해
// 그 한 줄이 남지 않는다(insert_acp_audit 은 best-effort — 오류 로그만 남는다). SQLite 는 TEXT 라
// 남겨서 두 백엔드가 갈렸다(2026-12-10 실측). 생성자 45자 제한(400-75, name_limits)은 생성만
// 막는다 — 갱신·삭제의 originator 는 길이를 보지 않는다. 누가 접근 정책을 바꿨는지가 감사의
// 목적이라, 길이로 줄이 빠지면 안 된다. 색인도 검색 조건도 아니어서 상한을 둘 이유가 없다.
//
// 타입 변경이라 COPY 알고리즘이다(INSTANT 불가) — 표를 다시 쓴다. 배포 acp_audit 은 88행
// (2026-12-10)이라 즉시 끝나지만, autoApply 는 붙이지 않는다(DDL 규칙, test/db-bootstrap.test.js —
// 기동 경로에는 INSTANT 인 ALTER 만 둔다). 배포 때
//   node tools/migrate.js --check → --apply mysql --only 021-acp-audit-origin-text
// 코드와 순서는 상관없다 — 코드는 이 컬럼의 폭을 모른다. 적용 전에는 지금까지처럼 긴 origin 의
// 이력만 빠진다. 재기동도 필요 없다.
// SQLite 는 origin 이 처음부터 TEXT 라 할 일이 없다.
// 되돌리려면 ALTER TABLE acp_audit MODIFY origin varchar(45) DEFAULT NULL;
// (45자를 넘는 행이 있으면 STRICT 가 거부한다 — 그 행부터 지워야 한다.)
function state(ctx, cb) {
    ctx.db.run(ctx.db.raw(
        'select data_type as t, (select count(*) from acp_audit) as n from information_schema.columns' +
        " where table_schema = database() and table_name = 'acp_audit' and column_name = 'origin'"),
        ctx.conn, function (err, rows) {
            if (err) { return cb(err, rows); }
            var r = (rows || [])[0];
            if (!r) { return cb(null, null); }
            cb(null, { type: String(r.t || r.T).toLowerCase(), rows: parseInt(r.n !== undefined ? r.n : r.N, 10) });
        });
}

module.exports = {
    id: '021-acp-audit-origin-text',
    description: 'acp_audit.origin 을 text 로 — 긴 originator 의 감사 이력이 MySQL 에서 빠지지 않게',
    backends: ['mysql'],

    inspect: function (ctx, cb) {
        state(ctx, function (err, s) {
            if (err) { return cb(err, null); }
            if (!s) { return cb(null, 'acp_audit.origin 이 없다 — 007 부터 적용할 것'); }
            if (s.type === 'text') { return cb(null, 'origin=text — 이미 text'); }
            cb(null, 'origin=' + s.type + ' — text 로 바꾼다 (COPY, acp_audit ' + s.rows + '행)');
        });
    },

    up: function (ctx, cb) {
        state(ctx, function (err, s) {
            if (err) { return cb(err, s); }
            if (s && s.type === 'text') { return cb(null, { affectedRows: 0 }); }
            ctx.db.run(ctx.db.raw('ALTER TABLE acp_audit MODIFY origin text'),
                       ctx.conn, cb, { timeoutMs: 0 });
        });
    }
};
