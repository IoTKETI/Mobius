'use strict';
// update_hd_* 여덟 개가 내는 문장(lookup 갱신 하나 + fcnt 갱신 하나)을 글자 그대로 못박는다.
// 여덟 함수를 표 하나로 접을 때 문장이 달라지지 않았다는 기준이다.
// 값이 undefined 인 속성은 빈 문자열로 바꾸지 않고 그대로 넘긴다(make_body_update 와 다르다).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const DB = path.join(__dirname, '..', 'mobius', 'db');
process.env.MOBIUS_SQLITE_PATH = path.join(require('node:os').tmpdir(), 'mobius-hd-update-sql-test.db');

function tapAdapter(useSqlite) {
    delete require.cache[require.resolve(DB)];
    delete require.cache[require.resolve(path.join(DB, 'mysql.js'))];
    delete require.cache[require.resolve(path.join(DB, 'sqlite.js'))];
    global.usedb = useSqlite ? 'sqlite' : 'mysql';
    const db = require(DB);
    const adapter = require(path.join(DB, useSqlite ? 'sqlite.js' : 'mysql.js'));
    const calls = [];
    adapter.execute = function (handle, sql, bindings, callback) {
        calls.push({ sql: sql, bindings: bindings });
        callback(null, { affectedRows: 1, insertId: 0 });
    };
    db.connect(function () {});
    const SA = path.join(__dirname, '..', 'mobius', 'sql_action.js');
    delete require.cache[require.resolve(SA)];
    return { sql_action: require(SA), calls: calls };
}

const COLS = {
    dooLk: ['lock'], bat: ['lvl'], tempe: ['curT0'], binSh: ['powerSe'],
    fauDn: ['sus'], colSn: ['colSn'], brigs: ['brigs'], color: ['red', 'green', 'blue']
};

function make_obj(cols) {
    const obj = { ri: '/M/ae1/x', lt: '20260101T000000', st: '5', lbl: '["a"]', acpi: '', et: '20990101T000000' };
    cols.forEach(function (c, i) { obj[c] = 'v' + i; });
    return obj;
}

const GOLDEN = {
    "dooLk": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `lock` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "bat": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `lvl` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "tempe": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `curT0` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "binSh": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `powerSe` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "fauDn": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `sus` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "colSn": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `colSn` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "brigs": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `brigs` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "/M/ae1/x"
            ]
        }
    ],
    "color": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `red` = ?, `green` = ?, `blue` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "v1",
                "v2",
                "/M/ae1/x"
            ]
        }
    ],
    "color_undefined": [
        {
            "sql": "update `lookup` set `lt` = ?, `acpi` = ?, `et` = ?, `st` = ?, `lbl` = ? where `ri` = ?",
            "bindings": [
                "20260101T000000",
                "\"\"",
                "20990101T000000",
                "5",
                "\"[\\\"a\\\"]\"",
                "/M/ae1/x"
            ]
        },
        {
            "sql": "update `fcnt` set `red` = ?, `blue` = ? where `ri` = ?",
            "bindings": [
                "v0",
                "v2",
                "/M/ae1/x"
            ]
        }
    ]
};

Object.keys(COLS).forEach(function (name) {
    test('update_hd_' + name + ' 가 내는 문장이 정리 전과 같다', function (t, done) {
        const { sql_action, calls } = tapAdapter(false);
        sql_action['update_hd_' + name](null, make_obj(COLS[name]), function (err) {
            assert.ok(!err, JSON.stringify(err));
            assert.deepStrictEqual(calls, GOLDEN[name]);
            done();
        });
    });
});

test('값이 undefined 인 속성은 빈 문자열로 바꾸지 않고 그대로 넘긴다', function (t, done) {
    const { sql_action, calls } = tapAdapter(false);
    const obj = make_obj(['red', 'green', 'blue']);
    delete obj.green;
    sql_action.update_hd_color(null, obj, function (err) {
        assert.ok(!err, JSON.stringify(err));
        assert.deepStrictEqual(calls, GOLDEN.color_undefined);
        done();
    });
});

test('update_lookup 이 실패하면 fcnt 를 고치지 않고 그 에러로 콜백한다', function (t, done) {
    const { sql_action, calls } = tapAdapter(false);
    const orig = sql_action.update_lookup;
    sql_action.update_lookup = function (conn, obj, cb) { cb('boom', null); };
    sql_action.update_hd_bat(null, make_obj(['lvl']), function (err) {
        sql_action.update_lookup = orig;
        assert.strictEqual(err, 'boom');
        assert.strictEqual(calls.length, 0);
        done();
    });
});
