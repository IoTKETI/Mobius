'use strict';
// 보존 정책 스윕(purge_sweep)을 **진짜 SQLite 파일**에 대고 돌린다.
//
// 어댑터를 모킹한 테스트로는 이 파일이 잡는 것을 못 잡는다. 실제로
// select_over_limit 은 cnt 에 없는 ty 를 읽고 있었고, 모킹 tap 은 SQL 을
// 기록만 할 뿐 실행하지 않으므로 조용히 통과했다. 배포에 올리고 나서야
// `[purge_sweep] 실패: SQLITE_ERROR: no such column: ty` 로 드러났을 것이다.
//
// 여기서 보는 것 세 가지:
//   1) 질의가 실제 스키마에 대고 돈다 (컬럼이 있고 조인이 성립한다)
//   2) 한도 판정이 수치 비교다 (TEXT 스키마에서 '9' > '10' 이 참이 되는 함정)
//   3) 지운 뒤 카운터가 실측으로 맞춰진다
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), 'mobius-purge-sweep-test.db');

// 어댑터가 모듈 로드 시점에 경로를 읽으므로 require 보다 먼저 정한다.
process.env.MOBIUS_SQLITE_PATH = DB_FILE;

let sql_action;
let conn;

test('스윕: 준비 — 빈 SQLite 에 실제 스키마를 올린다', function (t, done) {
    try { fs.unlinkSync(DB_FILE); } catch (e) { /* 없으면 그만 */ }

    for (const m of ['../mobius/db', '../mobius/db/sqlite', '../mobius/db/mysql',
                     '../mobius/sql_action']) {
        delete require.cache[require.resolve(m)];
    }
    global.usedb = 'sqlite';
    global.usedb = 'sqlite';

    const db = require('../mobius/db');
    db.connect(function (code) {
        try {
            assert.strictEqual(code, '1', 'SQLite 연결/스키마 초기화 실패');
            db.getConnection(function (c, handle) {
                assert.strictEqual(c, '200');
                conn = handle;
                sql_action = require('../mobius/sql_action');
                // 이 파일은 앱이 세는 모드(카운터 트리거 026 이 없는 DB)를 본다. 새 SQLite 스키마는 트리거를 만들므로
                // 걷어 낸다 — 스위치(global.cnt_counter_trigger)는 꺼진 채 트리거가 있으면 둘이 같이 세어 두 번 센다.
                // 트리거가 있는 모드의 스윕은 test/cin-window · test/cnt-counter-trigger 가 본다.
                global.cnt_counter_trigger = false;
                global.cin_insert_trigger = false;
                // 026 의 이름과 029 의 이름 모두
                const names = ['lookup_cin_counter_ins', 'lookup_cin_counter_del', 'cin_counter_ins', 'cin_counter_del'];
                (function drop(i) {
                    if (i >= names.length) { return done(); }
                    db.execRaw('drop trigger if exists ' + names[i], conn, function () { drop(i + 1); });
                })(0);
            });
        } catch (e) { done(e); }
    });
});

// 파사드 계약은 실패 시 cb(true, err) 라 두 번째 인자가 사유다.
function seed(rows, cb) {
    const db = require('../mobius/db');
    let i = 0;
    (function next() {
        if (i >= rows.length) { return cb(null); }
        const r = rows[i];
        i++;
        db.execRaw(r, conn, function (e, res) {
            if (e) { return cb(new Error(((res && res.message) || res) + ' — ' + r)); }
            next();
        });
    })();
}

// cs 는 cin 행이면 cin 과 같은 값을 lookup 에도 둔다 — insert_lookup 이 그렇게 쓰고(011 · 012 가 옛 행을 채웠다)
// 한도 밖 cin 의 경계(mobius/cin_window.js)가 lookup.cs 로 바이트를 센다.
function lookupRow(ri, pi, ty, ct, cs) {
    return "insert into lookup (pi, ri, ty, ct, st, rn, lt, et, acpi, lbl, at, aa, sri, spi, cs) " +
           "values ('" + pi + "', '" + ri + "', " + ty + ", '" + ct + "', 0, '" +
           ri.split('/').pop() + "', '" + ct + "', '99991231T235959', '', '', '', '', '" + ri + "', '', " +   // sri 는 UNIQUE — ri 로 채운다
           (cs === undefined ? 'null' : "'" + cs + "'") + ")";
}

function cinRow(ri, pi, cs) {
    return "insert into cin (ri, pi, cr, cnf, cs, \"or\", con) " +
           "values ('" + ri + "', '" + pi + "', '', 'text/plain:0', '" + cs + "', '', 'x')";
}

function cntRow(ri, cni, cbs, mni, mbs) {
    return "insert into cnt (ri, cr, mni, mbs, mia, cni, cbs, li, \"or\", disr) " +
           "values ('" + ri + "', '', '" + mni + "', '" + mbs + "', '0', '" +
           cni + "', '" + cbs + "', '', '', '0')";
}

test('스윕: 한도를 넘긴 컨테이너를 실제 스키마에서 찾아낸다', function (t, done) {
    // over: cni 12 > mni 10.  ok: cni 2 <= mni 10.
    const rows = [
        lookupRow('/M', '', '5', '20260101T000000'),
        lookupRow('/M/over', '/M', '3', '20260101T000001'),
        cntRow('/M/over', 12, 120, 10, 1000000),
        lookupRow('/M/ok', '/M', '3', '20260101T000002'),
        cntRow('/M/ok', 2, 20, 10, 1000000)
    ];
    for (let i = 0; i < 12; i++) {
        const ri = '/M/over/c' + i;
        rows.push(lookupRow(ri, '/M/over', '4', '20260101T0000' + (10 + i), 10));
        rows.push(cinRow(ri, '/M/over', 10));
    }

    seed(rows, function (err) {
        if (err) { return done(err); }
        sql_action.select_over_limit(conn, 100, function (e, found) {
            try {
                assert.strictEqual(e, null, '질의가 실패했다: ' + JSON.stringify(found));
                assert.strictEqual(found.length, 1, '한도 초과 1건이어야 한다: ' +
                    JSON.stringify(found));
                assert.strictEqual(found[0].ri, '/M/over');
                // delete_oldest 가 자식 타입을 ty+1 로 구한다. ty 가 없으면 NaN 이 된다.
                assert.strictEqual(String(found[0].ty), '3',
                    'ty 를 못 가져왔다 — cnt 에는 없고 lookup 에만 있다');
                done();
            } catch (x) { done(x); }
        });
    });
});

// SQLite 스키마는 cni/mni 가 TEXT 다. 캐스팅 없이 비교하면 사전순이라
// '9' > '10' 이 참이 되어 한도 안인 컨테이너가 정리 대상으로 잡힌다.
test('스윕: 한도 판정이 사전순이 아니라 수치다', function (t, done) {
    seed([
        lookupRow('/M/lex', '/M', '3', '20260101T000003'),
        cntRow('/M/lex', 9, 90, 10, 1000000)          // 9 < 10 이니 대상이 아니다
    ], function (err) {
        if (err) { return done(err); }
        sql_action.select_over_limit(conn, 100, function (e, found) {
            try {
                const hit = found.filter(function (r) { return r.ri === '/M/lex'; });
                assert.deepStrictEqual(hit, [],
                    "cni='9', mni='10' 인데 초과로 잡혔다 — 사전순 비교다");
                done();
            } catch (x) { done(x); }
        });
    });
});

test('스윕: 오래된 것부터 지우고 카운터를 실측으로 맞춘다', function (t, done) {
    sql_action.purge_sweep(conn, { limit: 100 }, function (err, report) {
        if (err) { return done(new Error('스윕 실패: ' + JSON.stringify(report))); }
        try {
            assert.strictEqual(report.failed, 0, '실패 건이 있다');
            assert.strictEqual(report.purged, 1, '정리한 컨테이너가 1개여야 한다');
            assert.strictEqual(report.deleted, 2, '초과분 2건을 지워야 한다');
        } catch (x) { return done(x); }

        const db = require('../mobius/db');
        db.execRaw("select cni, cbs from cnt where ri = '/M/over'", conn,
            function (e, rows) {
                try {
                    assert.strictEqual(e, null);
                    assert.strictEqual(parseInt(rows[0].cni, 10), 10,
                        '삭제 후 cni 가 실측으로 맞춰지지 않았다');
                    assert.strictEqual(parseInt(rows[0].cbs, 10), 100,
                        '삭제 후 cbs 가 실측으로 맞춰지지 않았다');
                    done();
                } catch (x) { done(x); }
            });
    });
});

test('스윕: 가장 오래된 것이 지워졌다 (ct 오름차순)', function (t, done) {
    const db = require('../mobius/db');
    db.execRaw("select ri from lookup where pi = '/M/over' and ty = '4' order by ct asc",
        conn, function (e, rows) {
            try {
                assert.strictEqual(e, null);
                const left = rows.map(function (r) { return r.ri; });
                assert.strictEqual(left.length, 10);
                assert.ok(left.indexOf('/M/over/c0') < 0, 'c0(가장 오래됨)이 남아 있다');
                assert.ok(left.indexOf('/M/over/c1') < 0, 'c1(두 번째)이 남아 있다');
                assert.ok(left.indexOf('/M/over/c2') >= 0, 'c2 까지 지웠다 — 2건만 지워야 한다');
                done();
            } catch (x) { done(x); }
        });
});

test('스윕: FK CASCADE 로 cin 본문도 같이 지워졌다', function (t, done) {
    const db = require('../mobius/db');
    db.execRaw("select count(*) as n from cin where pi = '/M/over'", conn,
        function (e, rows) {
            try {
                assert.strictEqual(e, null);
                assert.strictEqual(parseInt(rows[0].n, 10), 10,
                    'lookup 만 지워지고 cin 본문이 남았다 — FK CASCADE 확인');
                done();
            } catch (x) { done(x); }
        });
});

test('스윕: 한도 안이면 아무것도 안 한다', function (t, done) {
    sql_action.purge_sweep(conn, { limit: 100 }, function (err, report) {
        try {
            assert.strictEqual(err, null);
            assert.strictEqual(report.scanned, 0, '방금 정리했는데 또 대상이 잡혔다');
            assert.strictEqual(report.deleted, 0);
            done();
        } catch (x) { done(x); }
    });
});

// --- 삭제 전 실측 관문 --------------------------------------------------------
//
// **이 저장소에서 가장 위험한 자리다.** 삭제 건수의 근거가 저장값(cnt.cni)이면,
// 저장값이 부풀어 있을 때 한도 안에 있는 살아 있는 CIN 을 지운다. lookup 삭제는
// FK(cin_ri ON DELETE CASCADE)라 cin 본문까지 되돌릴 수 없이 사라진다.
//
// 부풀 수 있다는 것은 추측이 아니다 — sql_action 이 스스로 적어 두었다:
// delete_lookup_et 과 delete_descendants_background 가 lookup 을 지우면서
// cnt 를 감산하지 않는다.
//
// 한때 실측을 삭제 **뒤로** 옮긴 판이 있었고(짧아 보였다), 이 테스트가 없었다.

test('관문: 저장 cni 가 부풀어 있어도 한도 안이면 한 건도 안 지운다', function (t, done) {
    // 실제 자식 5건, mni=10 (한도 안). 그런데 cnt.cni 는 50 으로 부풀어 있다.
    // 저장값만 믿으면 40건을 지우려 들고, 후보가 5건뿐이니 **전부** 지운다.
    const rows = [
        lookupRow('/M/drift', '/M', '3', '20260101T000100'),
        cntRow('/M/drift', 50, 500, 10, 1000000)          // 저장값이 실제(5)보다 크다
    ];
    for (let i = 0; i < 5; i++) {
        const ri = '/M/drift/c' + i;
        rows.push(lookupRow(ri, '/M/drift', '4', '20260101T0001' + (10 + i), 10));
        rows.push(cinRow(ri, '/M/drift', 10));
    }

    seed(rows, function (err) {
        if (err) { return done(err); }
        sql_action.purge_sweep(conn, { limit: 100 }, function (e, report) {
            if (e) { return done(new Error('스윕 실패: ' + JSON.stringify(report))); }
            try {
                assert.strictEqual(report.scanned, 1, '부풀린 저장값으로 잡히긴 해야 한다');
                assert.strictEqual(report.deleted, 0,
                    '한도 안(5 <= 10)인데 ' + report.deleted + '건을 지웠다 — 실측 관문이 없다');
            } catch (x) { return done(x); }

            const db = require('../mobius/db');
            db.execRaw("select count(*) as n from lookup where pi = '/M/drift' and ty = 4",
                conn, function (e2, left) {
                    try {
                        assert.strictEqual(parseInt(left[0].n, 10), 5, '자식이 사라졌다');
                        done();
                    } catch (x) { done(x); }
                });
        });
    });
});

test('관문: 그 김에 어긋난 저장값을 실측으로 고쳐 둔다', function (t, done) {
    const db = require('../mobius/db');
    db.execRaw("select cni, cbs from cnt where ri = '/M/drift'", conn, function (e, rows) {
        try {
            assert.strictEqual(e, null);
            assert.strictEqual(parseInt(rows[0].cni, 10), 5,
                '드리프트가 그대로다 — 다음 스윕이 또 헛돈다');
            assert.strictEqual(parseInt(rows[0].cbs, 10), 50);
            done();
        } catch (x) { done(x); }
    });
});

test('관문: 실측이 진짜 초과면 초과분만 지운다', function (t, done) {
    // 실제 자식 8건, mni=3. 초과 5건만 지워야 한다.
    // 저장값은 일부러 100 으로 부풀려 둔다 — 그 값으로 지우면 8건 전부 사라진다.
    const rows = [
        lookupRow('/M/over2', '/M', '3', '20260101T000200'),
        cntRow('/M/over2', 100, 1000, 3, 1000000)
    ];
    for (let i = 0; i < 8; i++) {
        const ri = '/M/over2/c' + i;
        rows.push(lookupRow(ri, '/M/over2', '4', '20260101T0002' + (10 + i), 10));
        rows.push(cinRow(ri, '/M/over2', 10));
    }

    seed(rows, function (err) {
        if (err) { return done(err); }
        sql_action.purge_sweep(conn, { limit: 100 }, function (e, report) {
            if (e) { return done(new Error('스윕 실패: ' + JSON.stringify(report))); }
            try {
                assert.strictEqual(report.deleted, 5,
                    '초과분은 5건인데 ' + report.deleted + '건을 지웠다');
            } catch (x) { return done(x); }

            const db = require('../mobius/db');
            db.execRaw("select cni, cbs from cnt where ri = '/M/over2'", conn,
                function (e2, c) {
                    try {
                        assert.strictEqual(parseInt(c[0].cni, 10), 3, '남은 수가 한도와 다르다');
                        assert.strictEqual(parseInt(c[0].cbs, 10), 30);
                        done();
                    } catch (x) { done(x); }
                });
        });
    });
});

test('관문: 한도를 모르면 한 건도 안 지운다', function (t, done) {
    // select_over_limit 이 mni/mbs 를 안 주거나 NULL 이면 parseInt 가 NaN 이 된다.
    // 그때 관문이 조용히 꺼지면 count 만큼을 근거 없이 지운다.
    // delete_oldest 는 exports 가 아니라 purge_sweep 을 통해서만 닿으므로,
    // select_over_limit 을 잠깐 갈아끼워 mni 없는 행을 흘려보낸다.
    const orig = sql_action.select_over_limit;
    sql_action.select_over_limit = function (c, lim, cb) {
        cb(null, [{ ri: '/M/nolimit', ty: 3, cni: 9, cbs: 90, mni: null, mbs: null }]);
    };

    // cin.pi 는 cnt.ri 를 참조한다 — cnt 행이 없으면 자식 삽입이 FK 로 막힌다.
    // 저장값은 아무거나 좋다. 위 스텁이 select_over_limit 을 대신하므로
    // delete_oldest 에는 mni/mbs 가 null 로 들어간다.
    const rows = [
        lookupRow('/M/nolimit', '/M', '3', '20260101T000400'),
        cntRow('/M/nolimit', 9, 90, 1000000, 1000000)
    ];
    for (let i = 0; i < 4; i++) {
        const ri = '/M/nolimit/c' + i;
        rows.push(lookupRow(ri, '/M/nolimit', '4', '20260101T0004' + (10 + i), 10));
        rows.push(cinRow(ri, '/M/nolimit', 10));
    }

    seed(rows, function (err) {
        if (err) { sql_action.select_over_limit = orig; return done(err); }
        sql_action.purge_sweep(conn, { limit: 100 }, function (e, report) {
            sql_action.select_over_limit = orig;
            try {
                assert.strictEqual(e, null);
                assert.strictEqual(report.deleted, 0,
                    '한도를 모르는데 ' + report.deleted + '건을 지웠다');
                done();
            } catch (x) { done(x); }
        });
    });
});

test('관문: 용량 초과는 실제 cs 를 누적해 필요한 만큼만 자른다', function (t, done) {
    // cs 를 일부러 고르지 않게 둔다 — 오래된 둘이 크고 나머지는 작다.
    //   [200, 200, 50, 50, 50, 50] = 600,  mbs = 350  ->  250 바이트를 비워야 한다.
    //
    // 평균으로 추정하면 avg_cs = ceil(600/6) = 100, ceil(250/100) = 3 건이다. 그런데 오래된 둘만 지워도
    // 400 바이트가 비어 충분하다. 실제 cs 를 누적해 경계를 정하지 않고 추정치만큼 지우면 **한 건을 더 지운다.**
    // 경계는 mobius/cin_window.js 가 lookup.cs 를 누적해 정한다.
    const cs_list = [200, 200, 50, 50, 50, 50];
    const rows = [
        lookupRow('/M/bytes', '/M', '3', '20260101T000300'),
        cntRow('/M/bytes', 6, 600, 1000000, 350)
    ];
    cs_list.forEach(function (cs, i) {
        const ri = '/M/bytes/c' + i;
        rows.push(lookupRow(ri, '/M/bytes', '4', '20260101T0003' + (10 + i), cs));
        rows.push(cinRow(ri, '/M/bytes', cs));
    });

    seed(rows, function (err) {
        if (err) { return done(err); }
        sql_action.purge_sweep(conn, { limit: 100 }, function (e, report) {
            if (e) { return done(new Error('스윕 실패: ' + JSON.stringify(report))); }
            try {
                assert.strictEqual(report.deleted, 2,
                    'cs 를 누적해 잘랐다면 2건이다 (지운 건수 ' + report.deleted +
                    ') — 3건이면 추정치를 그대로 쓴 것이다');
            } catch (x) { return done(x); }

            const db = require('../mobius/db');
            db.execRaw("select cni, cbs from cnt where ri = '/M/bytes'", conn,
                function (e2, c) {
                    try {
                        assert.strictEqual(parseInt(c[0].cni, 10), 4);
                        assert.strictEqual(parseInt(c[0].cbs, 10), 200,
                            'cbs 가 한도(350) 안으로 안 내려왔다');
                        done();
                    } catch (x) { done(x); }
                });
        });
    });
});

// 앞 바퀴 확인(previous · report.over)은 여기 있었다(2026-12-17). cin 생성 요청이 자기 몫을 지우던 동안 스윕이 진행 중인
// 요청과 같은 초과분을 지우지 않게 하던 장치다. 생성이 지우지 않게 되면서(mobius/cin_window.js, 2026-12-18) 겹칠 일이
// 없어져 걷어냈다 — 스윕은 처음 넘어 보인 컨테이너도 지운다(test/cin-window).
