'use strict';
// Release 3 맞추기 2단계 — 새 속성의 컬럼을 더한다 (2026-12-15, 사용자 결정 E6 (가)).
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// TS-0004 V3.11.2 의 선택 속성 가운데 Mobius 가 저장할 곳이 없던 것을 받기로 했다 — 저장하고 돌려주기만
// 하고 평가하지 않는다. daci(acpi 를 가진 모든 타입)는 acpi 옆 lookup 에, 나머지는 그 타입의 표에 둔다.
// 속성과 타입의 짝은 mobius/attr_lists.js 의 R3_COLUMNS 이고, cb 의 csz 는 CSE 가 채운다(mobius/cb.js).
//
// 숫자·불리언은 varchar(45)(입구가 문자열로 바꾼 값 — 다른 숫자·불리언 컬럼과 같다), 문자열·목록·복합형은
// text(목록·복합형은 JSON)다. 전부 NULL 허용이고 기본값이 없다 — 보내지 않은 속성은 NULL 로 남고 응답에서
// 빠진다. 옛 행도 NULL 이라 백필이 없다.
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 행 끝에 컬럼을 더하는 것뿐이다. MySQL 8.0.29 부터 ADD COLUMN 은 INSTANT 다 — 메타데이터만 바꾸고 행을
// 다시 쓰지 않는다(020 이 6,200만 행 cin 에 1.3초). **ALGORITHM=INSTANT 를 명시한다** — 조건이 안 맞으면
// 서버가 거절하므로 모르는 사이에 재작성이 시작되지 않는다. SQLite 의 ADD COLUMN 은 스키마 텍스트만 고친다.
//
// 코드는 이 이력이 있을 때만 새 속성을 받고 그 컬럼을 쓴다(데이터 스위치 global.r3_attr_columns,
// mobius/db_bootstrap.js). 그래서 적용이 실패해도(잠금 대기 10초 초과) 기동은 이어지고 새 속성만 400-25 다 —
// 다음 기동이 다시 한다. 러너가 끝날 때 세션 값을 되돌린다(db.resetSession).
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
//   표마다 ALTER TABLE <표> DROP COLUMN <컬럼>, ALGORITHM=INSTANT;   그리고 이력 행을 지운다.
// 이력을 지우면 코드는 새 속성을 400-25 로 돌리고 그 컬럼을 쓰지 않는다 — 재기동 뒤.

var TEXT = 'text';
var SHORT = 'varchar(45)';

// [표, [[컬럼, MySQL 형], ...]] — 순서가 곧 ALTER 순서다
var COLUMNS = [
    ['lookup', [['daci', TEXT]]],
    ['cb', [['csz', TEXT]]],
    ['acp', [['adri', TEXT], ['apri', TEXT], ['airi', TEXT]]],
    ['ae', [['esi', TEXT], ['mei', TEXT], ['regs', SHORT], ['trps', SHORT], ['scp', TEXT], ['tren', SHORT], ['ape', TEXT]]],
    ['csr', [['esi', TEXT], ['trn', SHORT], ['csz', TEXT], ['dcse', TEXT], ['mtcc', SHORT], ['egid', TEXT],
             ['tren', SHORT], ['ape', TEXT]]],
    ['cin', [['conr', TEXT]]],
    ['lcp', [['lit', SHORT], ['gta', TEXT], ['gec', SHORT], ['aid', TEXT], ['rlkl', SHORT], ['luec', SHORT]]],
    ['grp', [['spty', TEXT], ['nar', TEXT]]],
    ['nod', [['hael', TEXT], ['hsl', TEXT]]],
    ['smd', [['vlde', SHORT]]],
    ['fcnt', [['or', TEXT], ['nl', TEXT]]]
];

// 표마다 이미 있는 컬럼
function existing(ctx, cb) {
    var tables = COLUMNS.map(function (t) { return t[0]; });
    var have = {};
    tables.forEach(function (t) { have[t] = {}; });
    if (ctx.backend === 'sqlite') {
        var i = 0;
        (function next() {
            if (i >= tables.length) { return cb(null, have); }
            var t = tables[i++];
            ctx.db.run(ctx.db.raw("select name from pragma_table_info('" + t + "')"), ctx.conn, function (err, rows) {
                if (err) { return cb(err, rows); }
                (rows || []).forEach(function (r) { have[t][r.name] = true; });
                next();
            });
        })();
        return;
    }
    var sql = 'select table_name as t, column_name as c from information_schema.columns' +
              ' where table_schema = database() and table_name in (' + tables.map(function () { return '?'; }).join(', ') + ')';
    ctx.db.run(ctx.db.raw(sql, tables), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        (rows || []).forEach(function (r) {
            var t = r.t || r.T || r.TABLE_NAME, c = r.c || r.C || r.COLUMN_NAME;
            if (have[t]) { have[t][c] = true; }
        });
        cb(null, have);
    });
}

// 빠진 컬럼 [[표, [[컬럼, 형], ...]], ...]
function missing(have) {
    var out = [];
    COLUMNS.forEach(function (t) {
        var cols = t[1].filter(function (c) { return !have[t[0]][c[0]]; });
        if (cols.length) { out.push([t[0], cols]); }
    });
    return out;
}

function summary(todo) {
    return todo.map(function (t) {
        return t[1].map(function (c) { return t[0] + '.' + c[0]; }).join(', ');
    }).join(', ');
}

// 실행할 문장들. MySQL 은 표마다 한 문장(INSTANT), SQLite 는 컬럼마다 한 문장이다.
function statements(backend, todo) {
    var out = [];
    todo.forEach(function (t) {
        if (backend === 'sqlite') {
            t[1].forEach(function (c) { out.push('ALTER TABLE ' + t[0] + ' ADD COLUMN "' + c[0] + '" TEXT'); });
            return;
        }
        out.push('ALTER TABLE `' + t[0] + '` ' +
                 t[1].map(function (c) { return 'ADD COLUMN `' + c[0] + '` ' + c[1] + ' DEFAULT NULL'; }).join(', ') +
                 ', ALGORITHM=INSTANT');
    });
    return out;
}

module.exports = {
    id: '024-release3-attrs',
    description: 'Release 3 의 새 속성 컬럼 — lookup.daci · cb.csz · ae·csr·acp·cin·lcp·grp·nod·smd·fcnt (ADD COLUMN, INSTANT)',
    backends: ['mysql', 'sqlite'],

    // **기동 시 자동 적용해도 되는 마이그레이션이다.** 컬럼을 더하기만 하고 행을 건드리지 않는다 — 011 과 같은 성격.
    autoApply: true,

    COLUMNS: COLUMNS,

    inspect: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, null); }
            var todo = missing(have);
            if (todo.length === 0) { return cb(null, '이미 컬럼이 다 있다 — 적용하면 이력만 남긴다'); }
            cb(null, '더할 컬럼 ' + summary(todo) + ' (' +
                     (ctx.backend === 'sqlite' ? 'SQLite, 즉시' : 'ALGORITHM=INSTANT, 행 수와 무관하게 즉시') + ')');
        });
    },

    up: function (ctx, cb) {
        existing(ctx, function (err, have) {
            if (err) { return cb(err, have); }
            var todo = missing(have);
            if (todo.length === 0) {
                console.log('    (이미 컬럼이 다 있다 — 이력만 남긴다)');
                return cb(null, { affectedRows: 0 });
            }
            var sqls = statements(ctx.backend, todo);
            if (ctx.backend !== 'sqlite') {
                // 끝의 배타 메타데이터 잠금을 오래 기다리지 않는다(020 · 022 와 같다). 기본값(1년)이면 남의 긴
                // 트랜잭션 뒤에서 기동이 멈춘다.
                sqls.unshift('SET SESSION lock_wait_timeout = 10');
            }
            var i = 0;
            (function next() {
                if (i >= sqls.length) {
                    console.log('    더한 컬럼: ' + summary(todo));
                    return cb(null, { affectedRows: todo.length });
                }
                var sql = sqls[i++];
                ctx.db.run(ctx.db.raw(sql), ctx.conn, function (aerr, ares) {
                    if (aerr) {
                        console.error('    실패: ' + sql);
                        console.error('    ' + ((ares && (ares.sqlMessage || ares.message)) || ares));
                        if (ctx.backend !== 'sqlite') {
                            console.error('    잠금 대기(10초)를 넘었으면 다른 세션이 그 표를 잡고 있던 것이다 — 다음 기동이 다시 한다.');
                            console.error('    ALGORITHM=INSTANT 를 못 쓰면 서버가 거절한다 — MySQL 8.0.29 이상인지 확인할 것');
                        }
                        return cb(aerr, ares);
                    }
                    next();
                }, { timeoutMs: 0 });
            })();
        });
    }
};
