'use strict';
// mms(multimediaSession)를 Release 3 모양으로 — 리소스 타입 27 → 46, 속성은 soi · osd · asd · sst.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// Release 3(TS-0004 V3 7.4.56)의 multimediaSession 은 타입 46 이고 속성이 넷이다.
//   soi  sessionOriginatorID          m2m:ID
//   osd  offeredSessionDescriptions   m2m:sessionDescriptions — SDP 문자열의 목록(1..n)
//   asd  acceptedSessionDescriptions  m2m:sessionDescriptions
//   sst  sessionState                 1 OFFLINE(기본) · 2 ONLINE
// Mobius 는 27 로 두고 규격에 없는 sid · soid · stid 를 받았으며, sst 를 'OFFLINE' 문자열로, asd · osd 를
// varchar(45) 문자열 하나로 저장했다. SDP 는 45자를 넘는 것이 보통이다. 사용자 결정 2026-12-15(E5).
//
// ── 하는 일 (다시 돌려도 된 것은 건너뛴다) ─────────────────────────────────
//   1. 표: soid → soi(MySQL 은 varchar(200) utf8_bin — 식별자 컬럼과 같다), sid · stid 제거,
//      asd · osd 를 text 로(MySQL). SQLite 는 RENAME COLUMN · DROP COLUMN(3.35+, 드라이버 3.44.2).
//   2. 값: sst 'ONLINE'·'2' → '2', 그 밖은 '1'. asd · osd 는 JSON 문자열 목록으로 — 빈 값은 '[]',
//      문자열 하나는 그것 하나의 목록. 이미 문자열 목록이면 그대로 둔다.
//   3. lookup: ty 27 → 46. idx_lookup_ty 를 탄다(배포 6,200만 행이어도 mms 행만 읽는다).
//      ty 는 lookup PK 의 일부라 행이 옮겨지지만 ri 는 그대로라 자식 FK 는 건드리지 않는다.
//      sri 의 접두 '27-' 는 남는다 — sri 는 불투명한 id 이고 코어가 접두로 타입을 읽지 않는다.
//
// ── 왜 autoApply 가 아닌가 ───────────────────────────────────────────────
// MySQL 의 1 은 타입을 바꾸므로 표를 다시 만든다(COPY). 기동 경로에는 INSTANT ALTER 만 둔다
// (test/db-bootstrap). 그리고 2·3 은 데이터를 고친다(016 · 017 과 같이 손으로).
//
// ── 코드와의 순서 ────────────────────────────────────────────────────────
// 코드와 **같은 점검에서** 적용한다. 새 코드는 soi 컬럼에 쓰므로, 적용 전에는 mms 생성이 500 이고
// 옛 ty 27 행은 타입을 모르는 리소스가 된다. 옛 코드는 적용 뒤 mms 생성이 500 이다. 적용 전에
// `--check` 로 mms 행 수를 본다 — 0 이면 순서가 상관없다.
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
//   UPDATE lookup SET ty = 27 WHERE ty = 46;  표는 옛 모양으로 손으로 되돌리고 이력 행을 지운다.
//   sst 의 '1'/'2' 와 JSON 목록은 옛 코드가 읽어도 그대로 돌려준다.

var MYSQL_SOI = 'varchar(200) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL';

function run(ctx, sql, args, cb) {
    ctx.db.run(ctx.db.raw(sql, args || []), ctx.conn, cb, { timeoutMs: 0 });
}

function columns(ctx, cb) {
    var sql = (ctx.backend === 'sqlite')
        ? "select name as c, type as t from pragma_table_info('mms')"
        : "select column_name as c, data_type as t from information_schema.columns" +
          " where table_schema = database() and table_name = 'mms'";
    run(ctx, sql, [], function (err, rows) {
        if (err) { return cb(err, rows); }
        var have = {};
        (rows || []).forEach(function (r) {
            have[r.c || r.C || r.COLUMN_NAME] = String(r.t || r.T || r.DATA_TYPE || '').toLowerCase();
        });
        cb(null, have);
    });
}

function sst_of(v) {
    var s = String(v == null ? '' : v).trim().toUpperCase();
    return (s === '2' || s === 'ONLINE') ? '2' : '1';
}

// 저장된 asd · osd → JSON 문자열 목록
function list_of(v) {
    if (v == null || v === '') { return '[]'; }
    var parsed;
    try { parsed = JSON.parse(v); }
    catch (e) { return JSON.stringify([String(v)]); }
    if (Array.isArray(parsed)) {
        var strings = parsed.every(function (x) { return typeof x === 'string'; });
        return strings ? v : JSON.stringify(parsed.map(function (x) { return typeof x === 'string' ? x : JSON.stringify(x); }));
    }
    return JSON.stringify([String(v)]);
}

// 무엇이 남았나 — inspect 와 up 이 같이 쓴다
function survey(ctx, cb) {
    columns(ctx, function (err, have) {
        if (err) { return cb(err, have); }
        var table = [];
        if (have.soid !== undefined && have.soi === undefined) { table.push('soid → soi'); }
        if (have.sid !== undefined) { table.push('sid 제거'); }
        if (have.stid !== undefined) { table.push('stid 제거'); }
        if (ctx.backend !== 'sqlite') {
            if (have.asd !== undefined && have.asd !== 'text') { table.push('asd → text'); }
            if (have.osd !== undefined && have.osd !== 'text') { table.push('osd → text'); }
        }
        run(ctx, 'select ri, asd, osd, sst from mms', [], function (rerr, rows) {
            if (rerr) { return cb(rerr, rows); }
            var fix = [];
            (rows || []).forEach(function (r) {
                var want = { asd: list_of(r.asd), osd: list_of(r.osd), sst: sst_of(r.sst) };
                if (want.asd !== r.asd || want.osd !== r.osd || want.sst !== String(r.sst)) {
                    fix.push({ ri: r.ri, want: want });
                }
            });
            run(ctx, 'select count(*) as n from lookup where ty = 27', [], function (cerr, crows) {
                if (cerr) { return cb(cerr, crows); }
                var n = crows && crows[0] ? parseInt(crows[0].n || crows[0].N || 0, 10) : 0;
                cb(null, { have: have, table: table, rows: (rows || []).length, fix: fix, ty27: n });
            });
        });
    });
}

function alter(ctx, s, cb) {
    if (s.table.length === 0) { return cb(null, 0); }
    if (ctx.backend === 'sqlite') {
        var stmts = [];
        if (s.have.soid !== undefined && s.have.soi === undefined) { stmts.push('ALTER TABLE mms RENAME COLUMN soid TO soi'); }
        if (s.have.sid !== undefined) { stmts.push('ALTER TABLE mms DROP COLUMN sid'); }
        if (s.have.stid !== undefined) { stmts.push('ALTER TABLE mms DROP COLUMN stid'); }
        return (function next(i) {
            if (i >= stmts.length) { return cb(null, stmts.length); }
            run(ctx, stmts[i], [], function (err, res) {
                if (err) { return cb(err, res); }
                next(i + 1);
            });
        })(0);
    }
    var clauses = [];
    if (s.have.soid !== undefined && s.have.soi === undefined) { clauses.push('CHANGE COLUMN soid soi ' + MYSQL_SOI); }
    if (s.have.sid !== undefined) { clauses.push('DROP COLUMN sid'); }
    if (s.have.stid !== undefined) { clauses.push('DROP COLUMN stid'); }
    if (s.have.asd !== undefined && s.have.asd !== 'text') { clauses.push('MODIFY asd text'); }
    if (s.have.osd !== undefined && s.have.osd !== 'text') { clauses.push('MODIFY osd text'); }
    // 표를 다시 만드는 동안 쓰기를 막는다. 남이 mms 를 잡고 있으면 오래 기다리지 않는다(020 · 022 와 같다).
    run(ctx, 'SET SESSION lock_wait_timeout = 10', [], function (serr, sres) {
        if (serr) { return cb(serr, sres); }
        run(ctx, 'ALTER TABLE mms ' + clauses.join(', '), [], function (err, res) {
            if (err) {
                console.error('    ALTER 실패: ' + ((res && (res.sqlMessage || res.message)) || res));
                return cb(err, res);
            }
            cb(null, 1);
        });
    });
}

function fix_rows(ctx, list, cb) {
    (function next(i) {
        if (i >= list.length) { return cb(null, list.length); }
        var w = list[i].want;
        run(ctx, 'update mms set asd = ?, osd = ?, sst = ? where ri = ?', [w.asd, w.osd, w.sst, list[i].ri], function (err, res) {
            if (err) { return cb(err, res); }
            next(i + 1);
        });
    })(0);
}

module.exports = {
    id: '023-mms-release3',
    description: 'mms → Release 3 multimediaSession — ty 27→46, soid→soi, sid·stid 제거, asd·osd JSON 목록(text), sst 1/2',
    backends: ['mysql', 'sqlite'],

    inspect: function (ctx, cb) {
        survey(ctx, function (err, s) {
            if (err) { return cb(err, null); }
            if (!s.table.length && !s.fix.length && !s.ty27) {
                return cb(null, '이미 Release 3 모양 — 적용하면 이력만 남긴다 (mms ' + s.rows + '행)');
            }
            cb(null, 'mms ' + s.rows + '행 · 값 고칠 행 ' + s.fix.length + ' · lookup ty 27 ' + s.ty27 + '행' +
                (s.table.length ? ' · 표: ' + s.table.join(', ') +
                    (ctx.backend === 'sqlite' ? '' : ' (MySQL 은 표를 다시 만든다 — mms 행 수만큼)') : ''));
        });
    },

    up: function (ctx, cb) {
        survey(ctx, function (err, s) {
            if (err) { return cb(err, s); }
            alter(ctx, s, function (aerr, altered) {
                if (aerr) { return cb(aerr, altered); }
                fix_rows(ctx, s.fix, function (ferr, fixed) {
                    if (ferr) { return cb(ferr, fixed); }
                    run(ctx, 'update lookup set ty = 46 where ty = 27', [], function (lerr, lres) {
                        if (lerr) { return cb(lerr, lres); }
                        var moved = (lres && (lres.affectedRows != null ? lres.affectedRows : lres.changes)) || 0;
                        console.log('    mms: 표 ' + (altered ? s.table.join(', ') : '그대로') + ' · 값 ' + fixed + '행 · lookup ty 27→46 ' + moved + '행');
                        cb(null, { affectedRows: (altered ? 1 : 0) + fixed + moved });
                    });
                });
            });
        });
    }
};
