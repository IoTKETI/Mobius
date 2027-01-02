'use strict';
// 관리자 라우트 — 휴지통(/api/admin/trash). 지운 리소스의 목록 · 되돌리기 · 바로 비우기(mobius/trash.js).
// 게이트(routes_auth.js)가 관리자가 아니면 막는다. 되돌리기는 oneM2M 에 없는 동작이라 7579 로 보내지 않고 여기서 DB 에 한다.

var moment = require('moment');

var trash = require('../trash');
var console_log = require('./console_log');
var http_util = require('./http_util');
var links = require('./links');

var fail = http_util.fail;

var PAGE = 50;

// 거절하는 까닭 — trash.restore 의 refuse. 화면이 이 문구를 그대로 보인다
var REFUSE = {
    NOT_FOUND: { status: 404, message: '휴지통에 없는 항목입니다. 이미 되돌렸거나 비웠습니다.' },
    PURGING: { status: 409, message: '이미 되돌렸거나 비우기를 시작한 항목입니다.' },
    NO_PARENT: { status: 409, message: '부모 리소스가 없어 되돌릴 수 없습니다.' },
    TYPE_CHANGED: { status: 409, message: '같은 이름에 다른 타입의 리소스가 있어 되돌릴 수 없습니다.' },
    AEID_TAKEN: { status: 409, message: '같은 AE-ID 를 다른 AE 가 쓰고 있어 되돌릴 수 없습니다.' }
};

function positive(v) { return /^[1-9]\d{0,15}$/.test(String(v)) ? Number(v) : 0; }

exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;
    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('휴지통');

    // 관리자 Origin 과 수퍼유저 값은 내보내지 않는다. 수퍼유저는 저장할 때 이미 가려져 있다(log_safe.origin)
    function who(fr) { return (fr === '<superuser>' || links.blocked_aei(fr, ctx)) ? 'console' : fr; }

    app.get('/api/admin/trash', function (req, res) {
        var before = null;
        if (req.query.before !== undefined && req.query.before !== '') {
            before = positive(req.query.before);
            if (!before) { return fail(res, 400, 'BAD_CURSOR', '잘못된 before 다'); }
        }
        with_connection(res, function (conn, done) {
            db_sql.select_trash_page(conn, { before: before, limit: PAGE }, function (err, r) {
                done();
                if (err) { return internal(res, null, r); }
                res.json({
                    days: global.trash_days,
                    entries: r.rows.map(function (e) { return Object.assign({}, e, { fr: who(e.fr) }); }),
                    next: r.next
                });
            });
        });
    });

    // 항목 하나에 하는 일 — 원래 경로를 알아야 기록할 수 있어 먼저 읽는다. fn(conn, 항목, answer), answer(거절 코드, 문구에 붙일 것, 보낼 것)
    function act(what, fn) {
        app.post('/api/admin/trash/:tid/' + what, function (req, res) {
            var tid = positive(req.params.tid);
            if (!tid) { return fail(res, 404, 'NOT_FOUND', REFUSE.NOT_FOUND.message); }
            with_connection(res, function (conn, done) {
                function broke(detail) { internal(res, done, detail); }
                db_sql.select_trash(conn, tid, function (err, rows) {
                    if (err) { return broke(rows); }
                    var entry = rows[0];
                    function answer(code, extra, send) {
                        done();
                        console_log.record(ctx, req.console_session, 'trash_' + what, entry ? entry.path : tid, code || 'ok');
                        if (code) { return fail(res, REFUSE[code].status, code, REFUSE[code].message + extra); }
                        send();
                    }
                    if (!entry) { return answer('NOT_FOUND', ''); }
                    fn(conn, tid, res, answer, broke);
                });
            });
        });
    }

    act('restore', function (conn, tid, res, answer, broke) {
        trash.restore(conn, tid, function (err, r) {
            if (err) { return broke(r); }
            answer(r.refuse, r.holder ? ' 쓰고 있는 AE: ' + r.holder : '', function () {
                res.json({ ok: true, restored: r.restored, merged: r.merged, dropped: r.dropped });
                finish(r);
            });
        });
    });

    act('purge', function (conn, tid, res, answer, broke) {
        db_sql.expire_trash(conn, tid, moment().utc().format('YYYYMMDDTHHmmss'), function (err, n) {
            if (err) { return broke(n); }
            answer(n ? null : 'PURGING', '', function () { res.status(202).json({ ok: true }); });
        });
    });

    // 되돌린 컨테이너의 개수를 다시 센다 — cin 을 다 읽어 오래 걸릴 수 있으므로 응답 뒤에 새 커넥션으로 한다. 실패해도 하루 한 번의 정합이
    // 맞춘다. 새 컨테이너에 합친 것은 주기 작업이 마무리한다(trash.purge_tick)
    function finish(r) {
        db.getConnection(function (code, conn) {
            if (code !== '200') { return console.error('[trash] 커넥션을 못 빌려 되돌린 컨테이너의 개수를 다시 세지 못했다'); }
            trash.finish_restore(conn, r, function (err, detail) {
                db.release(conn);
                if (err) { console.error('[trash] 되돌린 컨테이너의 개수를 다시 세지 못했다: ' + ((detail && detail.message) || detail)); }
            });
        });
    }
};
