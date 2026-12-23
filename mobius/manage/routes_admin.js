'use strict';
// 관리자 라우트 — /api/admin/*. 게이트(routes_auth.js)가 관리자가 아니면 403 ADMIN_ONLY 로 막는다.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');
var accounts = require('./accounts');
var ownership = require('./ownership');
var routes_me_write = require('./routes_me_write');
var facade = require('../db');

var fail = http_util.fail;

var PAGE = 50;
var ACPI_ROOT = { 2: 'm2m:ae', 3: 'm2m:cnt' };
var QUOTA_MAX = 1000000;

// db.transaction 의 실패 규약(cb(true, 에러))을 cb(에러) 로 푼다 — 본문이 올린 에러는 그대로다.
function unwrap(err, res) {
    if (err === true) { return (res instanceof Error) ? res : new Error((res && res.message) || 'transaction failed'); }
    return err;
}

function parse_aid(v) {
    var n = Number(v);
    return (Number.isInteger(n) && n > 0) ? n : 0;
}

// 쿼리 값이 문자열일 때만(배열·객체로 오면 빈 문자열)
function one(v) { return (typeof v === 'string') ? v : ''; }

// 저장된 lbl(JSON 문자열) → 문자열 목록. 깨졌거나 목록이 아니면 평문 한 개로 본다.
function labels_of(v) {
    if (Array.isArray(v)) { return v.map(String); }
    if (typeof v !== 'string' || v === '') { return []; }
    try {
        var a = JSON.parse(v);
        if (Array.isArray(a)) { return a.map(String); }
    } catch (e) { /* 평문 */ }
    return [v];
}

function encode_cursor(v) { return Buffer.from(JSON.stringify(v), 'utf8').toString('base64url'); }
function decode_cursor(raw) {
    if (raw === '') { return { value: null }; }
    var v = null;
    try { v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch (e) { return { bad: true }; }
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') { return { bad: true }; }
    return { value: v };
}


exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;

    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/admin');

    var audit = function (req, action, target, result, next) {
        console_log.record(ctx, req.console_session, action, target, result, next);
    };

    // 기록에 쓸 aei — 막는 값(수퍼유저·adminOrigin)은 적지 않는다
    function safe_aei(aei) { return links.blocked_aei(aei, ctx) ? '(reserved)' : String(aei).slice(0, 45); }

    // ── 한 번에 하나 — 마지막 관리자 보호는 "확인하고 바꾸는" 두 걸음이라 둘이 겹치면 둘 다 통과한다 ──
    var queue = [];
    var busy = false;
    function pump() {
        if (busy || queue.length === 0) { return; }
        busy = true;
        var job = queue.shift();
        var released = false;
        function release() {
            if (released) { return; }
            released = true;
            busy = false;
            pump();
        }
        db.getConnection(function (code, conn) {
            if (code !== '200') { release(); return fail(job.res, 503, 'DB_UNAVAILABLE', '데이터베이스에 연결할 수 없다'); }
            var returned = false;
            function done() {
                if (returned) { return; }
                returned = true;
                db.release(conn);
                release();
            }
            try { job.fn(conn, done); }
            catch (e) {
                done();
                fail(job.res, 500, 'INTERNAL', String(e.message || e));
            }
        });
    }
    // fn(conn, done) — done 을 부를 때까지 다른 계정 변경은 줄을 선다
    function exclusive(res, fn) {
        queue.push({ res: res, fn: fn });
        pump();
    }

    // ── 사용자 관리 ───────────────────────────────────────────────────────
    app.get('/api/admin/users', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_console_accounts(conn, function (err, rows) {
                done();
                if (err) { return internal(res, null, err); }
                res.json({
                    users: rows.map(function (a) {
                        return {
                            aid: a.aid, login: a.login, role: a.role, status: a.status, mustChange: !!a.must_change,
                            aeCount: Number(a.ae_count) || 0, aeQuota: links.quota_of(a),
                            created_at: a.created_at, last_login: a.last_login
                        };
                    })
                });
            });
        });
    });

    // 계정 하나를 읽어 fn(row) 로. 없으면 404.
    function with_account_row(conn, done, res, aid, fn) {
        db_sql.select_console_account(conn, aid, function (err, row) {
            if (err) { return internal(res, done, err); }
            if (!row) { done(); return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
            fn(row);
        });
    }

    // 마지막 관리자 보호 — 막히면 응답까지 하고 false 를 알린다. change: 'demote' | 'suspend' | 'delete'
    function guarded(req, res, conn, done, row, change, action, proceed) {
        accounts.guard_last_admin(conn, row.aid, change, function (err) {
            if (err && err.code === 'LAST_ADMIN') {
                done();
                return audit(req, action, row.login, 'LAST_ADMIN', function () {
                    fail(res, 409, 'LAST_ADMIN', '마지막 활성 관리자는 내리거나 정지하거나 지울 수 없다');
                });
            }
            if (err) { return internal(res, done, err); }
            proceed();
        });
    }

    app.post('/api/admin/users/:aid/role', function (req, res) {
        var aid = parse_aid(req.params.aid);
        var role = req.body && req.body.role;
        if (!aid) { return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
        if (role !== 'admin' && role !== 'user') { return fail(res, 400, 'BAD_ROLE', 'role 은 admin 또는 user 다'); }
        exclusive(res, function (conn, done) {
            with_account_row(conn, done, res, aid, function (row) {
                var demote = (row.role === 'admin' && role === 'user');
                function apply() {
                    db_sql.update_console_account(conn, aid, { role: role }, function (err) {
                        if (err) { return internal(res, done, err); }
                        // 내리면 관리자 쿠키가 남지 않게 세션을 끊고, 올리면 세션의 역할만 바꾼다
                        if (demote) { ctx.sessions.drop_account(aid); }
                        else { ctx.sessions.update_account(aid, { role: role }); }
                        done();
                        audit(req, 'role_set', row.login + ' → ' + role, 'ok', function () { res.json({ ok: true }); });
                    });
                }
                if (demote) { return guarded(req, res, conn, done, row, 'demote', 'role_set', apply); }
                apply();
            });
        });
    });

    app.post('/api/admin/users/:aid/status', function (req, res) {
        var aid = parse_aid(req.params.aid);
        var status = req.body && req.body.status;
        if (!aid) { return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
        if (status !== 'active' && status !== 'suspended') { return fail(res, 400, 'BAD_STATUS', 'status 는 active 또는 suspended 다'); }
        exclusive(res, function (conn, done) {
            with_account_row(conn, done, res, aid, function (row) {
                function apply() {
                    db_sql.update_console_account(conn, aid, { status: status }, function (err) {
                        if (err) { return internal(res, done, err); }
                        if (status === 'suspended') { ctx.sessions.drop_account(aid); }
                        done();
                        audit(req, 'status_set', row.login + ' → ' + status, 'ok', function () { res.json({ ok: true }); });
                    });
                }
                if (status === 'suspended') { return guarded(req, res, conn, done, row, 'suspend', 'status_set', apply); }
                apply();
            });
        });
    });

    // 재설정 — 정지는 그대로 둔다(서버 CLI 의 재설정과 달리). 값은 기록하지 않는다.
    app.post('/api/admin/users/:aid/password', function (req, res) {
        var aid = parse_aid(req.params.aid);
        var pw = req.body && req.body.password;
        if (!aid) { return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
        if (accounts.check_password(pw)) {
            return fail(res, 400, 'BAD_PASSWORD', '비밀번호는 ' + accounts.PASSWORD_MIN + '자 이상이다');
        }
        with_connection(res, function (conn, done) {
            with_account_row(conn, done, res, aid, function (row) {
                accounts.store_password(conn, row, pw, { keep_status: true }, function (err) {
                    done();
                    if (err) { return internal(res, null, err); }
                    ctx.sessions.drop_account(aid);
                    audit(req, 'password_reset', row.login, 'ok', function () { res.json({ ok: true }); });
                });
            });
        });
    });

    app.post('/api/admin/users/:aid/quota', function (req, res) {
        var aid = parse_aid(req.params.aid);
        var q = req.body && req.body.quota;
        if (!aid) { return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
        if (typeof q !== 'number' || !Number.isInteger(q) || q < 0 || q > QUOTA_MAX) {
            return fail(res, 400, 'BAD_QUOTA', 'quota 는 0 이상의 정수다');
        }
        with_connection(res, function (conn, done) {
            with_account_row(conn, done, res, aid, function (row) {
                db_sql.update_console_account(conn, aid, { ae_quota: q }, function (err) {
                    done();
                    if (err) { return internal(res, null, err); }
                    audit(req, 'quota_set', row.login + ' → ' + q, 'ok', function () { res.json({ ok: true }); });
                });
            });
        });
    });

    // 계정 삭제 — 연결과 모든 요청을 지운다. Mobius 의 AE 는 그대로다. 콘솔 기록의 login 은 남는다.
    app.delete('/api/admin/users/:aid', function (req, res) {
        var aid = parse_aid(req.params.aid);
        if (!aid) { return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
        exclusive(res, function (conn, done) {
            with_account_row(conn, done, res, aid, function (row) {
                guarded(req, res, conn, done, row, 'delete', 'account_delete', function () {
                    facade.transaction(conn, function (c, finish) {
                        db_sql.delete_console_links_by_aid(c, aid, function (e1) {
                            if (e1) { return finish(e1); }
                            db_sql.delete_console_link_requests_by_aid(c, aid, {}, function (e2) {
                                if (e2) { return finish(e2); }
                                db_sql.delete_console_account(c, aid, function (e3) { finish(e3 || null); });
                            });
                        });
                    }, function (err, r) {
                        done();
                        if (err) { return internal(res, null, unwrap(err, r)); }
                        ctx.sessions.drop_account(aid);
                        audit(req, 'account_delete', row.login, 'ok', function () { res.json({ ok: true }); });
                    });
                });
            });
        });
    });

    // ── AE 관리 · 찾기 ────────────────────────────────────────────────────
    // 전체 AE(배포 572개)를 읽어 메모리에서 거르고 정렬한다. 쪽 넘기기는 (정렬값, ri) 열쇠다.
    app.get('/api/admin/aes', function (req, res) {
        var q = one(req.query.q).trim().toLowerCase();
        var linked = one(req.query.linked);
        var expired = one(req.query.expired);
        var sort = one(req.query.sort) === 'lt' ? 'lt' : 'ct';
        var cur = decode_cursor(one(req.query.cursor));
        if (cur.bad) { return fail(res, 400, 'BAD_CURSOR', '잘못된 cursor 다'); }
        var now = require('moment')().utc().format('YYYYMMDDTHHmmss');
        with_connection(res, function (conn, done) {
            db_sql.select_all_ae_rows(conn, function (err, rows) {
                if (err) { return internal(res, done, err); }
                db_sql.select_console_links_all(conn, function (err2, lks) {
                    done();
                    if (err2) { return internal(res, null, err2); }
                    var owner_of = Object.create(null);
                    lks.forEach(function (l) { owner_of[l.aei] = l; });
                    var items = rows.map(function (r) {
                        var l = owner_of[r.sri];
                        return {
                            aei: r.sri, ri: r.ri, rn: r.rn, lbl: labels_of(r.lbl), ct: r.ct, lt: r.lt, et: r.et,
                            owner: l ? l.login : null, ownerAid: l ? l.aid : null,
                            expired: !!(r.et && r.et < now)
                        };
                    }).filter(function (a) {
                        if (linked === 'yes' && !a.owner) { return false; }
                        if (linked === 'no' && a.owner) { return false; }
                        if (expired === 'yes' && !a.expired) { return false; }
                        if (q === '') { return true; }
                        return String(a.aei || '').toLowerCase().indexOf(q) === 0 ||
                            String(a.rn || '').toLowerCase().indexOf(q) === 0 ||
                            a.lbl.some(function (x) { return x.toLowerCase().indexOf(q) >= 0; }) ||
                            (a.owner !== null && a.owner.toLowerCase().indexOf(q) >= 0);
                    });
                    // 정렬값 내림차순, 같으면 ri 오름차순
                    items.sort(function (a, b) {
                        var x = String(a[sort] || ''), y = String(b[sort] || '');
                        if (x !== y) { return x < y ? 1 : -1; }
                        return a.ri < b.ri ? -1 : (a.ri > b.ri ? 1 : 0);
                    });
                    var total = items.length;
                    if (cur.value) {
                        var cv = cur.value[0], cri = cur.value[1];
                        items = items.filter(function (a) {
                            var x = String(a[sort] || '');
                            return x < cv || (x === cv && a.ri > cri);
                        });
                    }
                    var more = items.length > PAGE;
                    var page = more ? items.slice(0, PAGE) : items;
                    var last = page[page.length - 1];
                    res.json({
                        aes: page, total: total, more: more,
                        next: (more && last) ? encode_cursor([String(last[sort] || ''), last.ri]) : null
                    });
                });
            });
        });
    });

    // AE 만들기 — 사용자 경로와 같은 검사, Origin 은 aei 또는 S (adminOrigin 이 아니다). 상한은 보지 않는다(관리자가 지정한다).
    app.post('/api/admin/aes', function (req, res) {
        if (!ctx.cse) { return fail(res, 503, 'CSE_DISABLED', 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없다'); }
        var v = routes_me_write.validate_ae_create(req.body, ctx);
        if (v.error) { return fail(res, v.error.status, v.error.code, v.error.message); }
        var b = req.body;
        var owner = (b.owner === undefined || b.owner === null) ? null : parse_aid(b.owner);
        if (owner === 0) { return fail(res, 400, 'BAD_OWNER', 'owner 는 계정 번호다'); }
        var csebase = routes_me_write.csebase_of(ctx);
        var finish = routes_me_write.make_finish(ctx);
        with_connection(res, function (conn, done) {
            function check_owner(next) {
                if (owner === null) { return next(); }
                db_sql.select_console_account(conn, owner, function (e, row) {
                    if (e) { return internal(res, done, e); }
                    if (!row) { done(); return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
                    next();
                });
            }
            function check_link(next) {
                if (v.aei === '') { return next(false); }
                db_sql.select_console_link(conn, v.aei, function (e, link) {
                    if (e) { return internal(res, done, e); }
                    // 이미 이 소유자에게 연결된 aei(AE 를 지웠다 다시 만드는 경우)만 통과한다
                    if (link && (owner === null || Number(link.aid) !== Number(owner))) {
                        done();
                        return fail(res, 409, 'LINKED_ELSEWHERE', '이미 다른 계정에 연결된 aei 다');
                    }
                    next(!!link);
                });
            }
            check_owner(function () {
                check_link(function (own_link) {
                    done();   // 7579 를 기다리는 동안 커넥션을 쥐지 않는다
                    var origin = v.aei === '' ? 'S' : v.aei;
                    routes_me_write.as_owner(ctx.cse, origin, ctx).create(csebase, 2, 'm2m:ae', { rn: b.rn, api: b.api, rr: v.rr }, function (r) {
                        finish(req, res, 'resource_create', csebase + '/' + b.rn, r, function () {
                            var ae = r.body && r.body['m2m:ae'];
                            var new_aei = (ae && typeof ae.aei === 'string') ? ae.aei : '';
                            if (new_aei === '') { return fail(res, 502, 'CSE', 'Mobius 응답에 aei 가 없다'); }
                            var out = { aei: new_aei, ri: csebase + '/' + b.rn };
                            if (owner === null || own_link) { return res.status(201).json(out); }
                            with_connection(res, function (c2, done2) {
                                links.set_owner(c2, new_aei, owner, ctx, function (e2) {
                                    done2();
                                    if (e2) {
                                        if (e2.status) { return fail(res, e2.status, e2.code, e2.message); }
                                        return internal(res, null, e2);
                                    }
                                    audit(req, 'owner_set', safe_aei(new_aei) + ' → ' + owner, 'ok', function () { res.status(201).json(out); });
                                });
                            });
                        });
                    });
                });
            });
        });
    });

    // 소유자 지정·변경·해제. aid 가 null 이면 연결을 푼다.
    app.post('/api/admin/aes/owner', function (req, res) {
        var b = req.body || {};
        var aei = (typeof b.aei === 'string') ? b.aei : '';
        var unlink = (b.aid === null);
        var aid = unlink ? null : parse_aid(b.aid);
        if (aei === '' || aei.length > 45) { return fail(res, 404, 'NO_AE', '그런 AE 가 없다'); }
        if (!unlink && !aid) { return fail(res, 400, 'BAD_OWNER', 'aid 는 계정 번호 또는 null 이다'); }
        with_connection(res, function (conn, done) {
            // 막는 aei 는 AE 가 있어도 없는 것처럼 답한다
            db_sql.select_ae_rows_by_aei(conn, links.blocked_aei(aei, ctx) ? [] : [aei], function (e, rows) {
                if (e) { return internal(res, done, e); }
                if (!rows.length && !unlink) { done(); return fail(res, 404, 'NO_AE', '그런 AE 가 없다'); }
                function apply(login) {
                    links.set_owner(conn, aei, aid, ctx, function (e3) {
                        done();
                        var target = safe_aei(aei) + ' → ' + (unlink ? '-' : login);
                        if (e3) {
                            if (e3.status) { return audit(req, 'owner_set', target, e3.code, function () { fail(res, e3.status, e3.code, e3.message); }); }
                            return internal(res, null, e3);
                        }
                        audit(req, 'owner_set', target, 'ok', function () { res.json({ ok: true }); });
                    });
                }
                if (unlink) { return apply(''); }
                db_sql.select_console_account(conn, aid, function (e2, row) {
                    if (e2) { return internal(res, done, e2); }
                    if (!row) { done(); return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
                    apply(row.login);
                });
            });
        });
    });

    // ── AE 관리 · 정리 · 접근 복구 — Origin 은 콘솔 클라이언트의 기본(adminOrigin, 없으면 수퍼유저) ──
    // AE 아래의 리소스만 다룬다 — 소유 AE 가 없으면(CSEBase · 부모 없는 행 · 없는 것) 404.
    function under_ae(conn, ri, cb) {
        db_sql.select_ancestor_rows(conn, ri, function (err, rows) {
            if (err) { return cb(err); }
            if (!ownership.owning_ae(rows, ri)) { return cb(links.coded('NOT_FOUND', 404)); }
            cb(null);
        });
    }

    // 쓰기 한 건의 공통 틀 — 입구 검사 뒤 under_ae 를 확인하고 run(conn, done) 에 넘긴다
    function cleanup(req, res, ri, run) {
        if (!ctx.cse) { return fail(res, 503, 'CSE_DISABLED', 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없다'); }
        with_connection(res, function (conn, done) {
            under_ae(conn, ri, function (err) {
                if (err) {
                    done();
                    if (err.status) { return fail(res, err.status, err.code, err.message); }
                    return internal(res, null, err);
                }
                run(conn, done);
            });
        });
    }
    var finish_admin = routes_me_write.make_finish(ctx);

    app.delete('/api/admin/resources', function (req, res) {
        var ri = one(req.query.ri);
        if (ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        cleanup(req, res, ri, function (conn, done) {
            done();
            ctx.cse.remove(ri, function (r) {
                finish_admin(req, res, 'resource_delete', ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
            });
        });
    });

    app.post('/api/admin/resources/expiry', function (req, res) {
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        if (typeof b.et !== 'string' || !/^\d{8}T\d{6}$/.test(b.et)) { return fail(res, 400, 'BAD_ET', 'et 형식이 YYYYMMDDThhmmss 가 아니다'); }
        if (b.et <= require('moment')().utc().format('YYYYMMDDTHHmmss')) { return fail(res, 400, 'BAD_ET', '새 et 가 현재보다 과거다'); }
        cleanup(req, res, b.ri, function (conn, done) {
            db_sql.select_lookup(conn, b.ri, function (e, rows) {
                done();
                if (e) { return internal(res, null, e); }
                if (!rows || rows.length === 0) { return fail(res, 404, 'NOT_FOUND', '그런 리소스가 없다'); }
                var ty = parseInt(rows[0].ty, 10);
                if (ctx.expiry_policy.etExtendableTypes().indexOf(ty) < 0 || !ctx.responder.typeRsrc[String(ty)]) {
                    return fail(res, 400, 'NOT_ALLOWED', 'et 를 고칠 수 없는 타입이다');
                }
                ctx.cse.setExpiry(b.ri, 'm2m:' + ctx.responder.typeRsrc[String(ty)], b.et, function (r) {
                    finish_admin(req, res, 'expiry_extend', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                });
            });
        });
    });

    // acpi 떼기·붙이기(접근 복구). 주인이 ACP 로 자기 aei 를 막았을 때 푼다.
    app.put('/api/admin/acpi', function (req, res) {
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        if (!Array.isArray(b.acpi) || b.acpi.length > 7 ||
            b.acpi.some(function (x) { return typeof x !== 'string' || x.charAt(0) !== '/'; })) {
            return fail(res, 400, 'BAD_REQUEST', 'acpi 는 리소스 경로 0~7개의 배열이다');
        }
        cleanup(req, res, b.ri, function (conn, done) {
            db_sql.select_lookup(conn, b.ri, function (e, rows) {
                if (e) { return internal(res, done, e); }
                if (!rows || rows.length === 0) { done(); return fail(res, 404, 'NOT_FOUND', '그런 리소스가 없다'); }
                var root = ACPI_ROOT[Number(rows[0].ty)];
                if (!root) { done(); return fail(res, 400, 'NOT_ALLOWED', 'acpi 는 AE 와 컨테이너만 바꾼다'); }
                var i = 0;
                (function each() {
                    if (i >= b.acpi.length) { return put(); }
                    var item = b.acpi[i++];
                    db_sql.select_lookup(conn, item, function (e2, r2) {
                        if (e2) { return internal(res, done, e2); }
                        if (!r2 || r2.length === 0 || Number(r2[0].ty) !== 1) {
                            done();
                            return fail(res, 400, 'BAD_ACPI', 'ACP 가 아니거나 없다: ' + item.slice(0, 80));
                        }
                        each();
                    });
                }());
                function put() {
                    done();
                    ctx.cse.update(b.ri, root, { acpi: b.acpi }, function (r) {
                        finish_admin(req, res, 'acpi_set', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                    });
                }
            });
        });
    });

    // ── 콘솔 기록 ─────────────────────────────────────────────────────────
    app.get('/api/admin/log', function (req, res) {
        var before = null;
        if (one(req.query.before) !== '') {
            before = Number(req.query.before);
            if (!Number.isInteger(before) || before <= 0) { return fail(res, 400, 'BAD_CURSOR', '잘못된 before 다'); }
        }
        with_connection(res, function (conn, done) {
            db_sql.select_console_log(conn, { beforeId: before, limit: req.query.limit }, function (err, r) {
                done();
                if (err) { return internal(res, null, err); }
                res.json({ entries: r.rows, more: r.more, next: r.more ? r.nextId : null });
            });
        });
    });

    // 대기 요청을 aei 로 묶는다 — 같은 aei 를 두 사람이 요청했으면 한 묶음에 둘이 보인다.
    app.get('/api/admin/link-requests', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_console_link_requests(conn, { status: 'pending' }, function (err, reqs) {
                if (err) { return internal(res, done, err); }
                var order = [];
                var groups = Object.create(null);
                reqs.forEach(function (r) {
                    if (!groups[r.aei]) { groups[r.aei] = []; order.push(r.aei); }
                    groups[r.aei].push({ rid: r.rid, login: r.login, memo: r.memo, requested_at: r.requested_at });
                });
                db_sql.select_ae_rows_by_aei(conn, order, function (err2, rows) {
                    done();
                    if (err2) { return internal(res, null, err2); }
                    var by_aei = Object.create(null);
                    rows.forEach(function (r) { by_aei[r.sri] = r; });
                    res.json(order.map(function (aei) {
                        return { aei: aei, ae: by_aei[aei] ? { rn: by_aei[aei].rn } : null, requests: groups[aei] };
                    }));
                });
            });
        });
    });

    function decide(action, fn) {
        app.post('/api/admin/link-requests/:rid/' + action, function (req, res) {
            var rid = Number(req.params.rid);
            if (!(rid > 0) || Math.floor(rid) !== rid) { return fail(res, 404, 'NO_REQUEST', '그런 요청이 없다'); }
            with_connection(res, function (conn, done) {
                fn(conn, rid, req.console_session, function (err, aei) {
                    done();
                    var s = req.console_session;
                    var target = String(aei || rid);
                    if (err) {
                        if (err.status) {
                            console_log.record(ctx, s, 'link_' + action, target, err.code);
                            return fail(res, err.status, err.code, err.message);
                        }
                        return internal(res, null, err);
                    }
                    console_log.record(ctx, s, 'link_' + action, target, 'ok');
                    res.json({ ok: true, aei: aei });
                });
            });
        });
    }

    decide('approve', links.approve);
    decide('reject', links.reject);
};
