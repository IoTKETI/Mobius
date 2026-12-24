'use strict';
// Admin routes: /api/admin/*. The gate (routes_auth.js) blocks non-administrators with 403 ADMIN_ONLY.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');
var accounts = require('./accounts');
var ownership = require('./ownership');
var routes_me_write = require('./routes_me_write');
var facade = require('../db');

var fail = http_util.fail;

// BAD_PATH message shown to administrators; the user message (routes_me_write.BAD_PATH_MESSAGE) says to ask an administrator, so it is kept separate.
// The address cannot be determined in two cases: the name has a character outside ASCII, ?, # or % and sri cannot be used either (a slash, a virtual resource word, etc.),
// or lookup.sri has no unique index so the sri path is closed (cse.js; the boot log reports it then). The older routes in api.js use it too.
var BAD_PATH_MESSAGE = '이 리소스는 이름에 주소로 쓸 수 없는 글자(ASCII 밖의 글자 · ? · # · %)가 있고 sri 로도 보낼 수 없어 콘솔에서 다룰 수 없다';
exports.BAD_PATH_MESSAGE = BAD_PATH_MESSAGE;

var PAGE = 50;
var ACPI_ROOT = routes_me_write.ACPI_ROOT;
var QUOTA_MAX = 1000000;

// Unwraps db.transaction's failure convention (cb(true, error)) into cb(error); an error raised by the body passes through unchanged.
function unwrap(err, res) {
    if (err === true) { return (res instanceof Error) ? res : new Error((res && res.message) || 'transaction failed'); }
    return err;
}

function parse_aid(v) {
    var n = Number(v);
    return (Number.isInteger(n) && n > 0) ? n : 0;
}

// Only when the query value is a string (an array or object becomes an empty string)
function one(v) { return (typeof v === 'string') ? v : ''; }

// Stored lbl (JSON string) -> string list. If it is broken or not a list, it is taken as one plain string.
function labels_of(v) {
    if (Array.isArray(v)) { return v.map(String); }
    if (typeof v !== 'string' || v === '') { return []; }
    try {
        var a = JSON.parse(v);
        if (Array.isArray(a)) { return a.map(String); }
    } catch (e) { /* plain text */ }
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

    // aei for the log: blocked values (superuser, adminOrigin) are not written
    function safe_aei(aei) { return links.blocked_aei(aei, ctx) ? '(reserved)' : String(aei).slice(0, 45); }

    // ── One at a time: the last-admin guard is two steps (check, then change), so two overlapping changes would both pass ──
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
    // fn(conn, done): other account changes queue until done is called
    function exclusive(res, fn) {
        queue.push({ res: res, fn: fn });
        pump();
    }

    // ── User management ──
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

    // Reads one account and passes it to fn(row). 404 if it does not exist.
    function with_account_row(conn, done, res, aid, fn) {
        db_sql.select_console_account(conn, aid, function (err, row) {
            if (err) { return internal(res, done, err); }
            if (!row) { done(); return fail(res, 404, 'NO_ACCOUNT', '그런 계정이 없다'); }
            fn(row);
        });
    }

    // Last-admin guard: when the change is blocked it answers 409 LAST_ADMIN itself, otherwise it calls proceed(). change: 'demote' | 'suspend' | 'delete'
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
                        // Demoting drops the account's sessions so no admin cookie remains; promoting only changes the role in the session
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

    // Password reset: a suspension is left as it is (unlike the reset in the server CLI). The value is not logged.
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

    // Account delete: removes its links and all its requests. The AEs in Mobius stay. The login in the console log remains.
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

    // ── AE management: search ──
    // Reads every AE, filters and sorts in memory. Paging uses a (sort value, ri) key.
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
                    // Sort value descending, ties by ri ascending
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

    // Create AE: the same checks as the user path; Origin is aei or S (not adminOrigin). No quota (the administrator assigns the owner).
    app.post('/api/admin/aes', function (req, res) {
        if (!ctx.cse) { return fail(res, 503, 'CSE_DISABLED', 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없다'); }
        var v = routes_me_write.validate_ae_create(req.body, ctx);
        if (v.error) { return fail(res, v.error.status, v.error.code, v.error.message); }
        var b = req.body;
        var owner = (b.owner === undefined || b.owner === null) ? null : parse_aid(b.owner);
        if (owner === 0) { return fail(res, 400, 'BAD_OWNER', 'owner 는 계정 번호다'); }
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
            check_owner(function () {
                routes_me_write.check_aei_link(ctx, conn, v.aei, owner, function (e, own_link) {
                    if (e) {
                        if (e.status) { done(); return fail(res, e.status, e.code, e.message); }
                        return internal(res, done, e);
                    }
                    done();   // the connection is not held while waiting for 7579
                    routes_me_write.create_ae(ctx, finish, req, res, v, b, function (new_aei, ri) {
                        var out = { aei: new_aei, ri: ri };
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

    // Assigns, changes or clears the owner. aid null removes the link.
    app.post('/api/admin/aes/owner', function (req, res) {
        var b = req.body || {};
        var aei = (typeof b.aei === 'string') ? b.aei : '';
        var unlink = (b.aid === null);
        var aid = unlink ? null : parse_aid(b.aid);
        if (aei === '' || aei.length > 45) { return fail(res, 404, 'NO_AE', '그런 AE 가 없다'); }
        if (!unlink && !aid) { return fail(res, 400, 'BAD_OWNER', 'aid 는 계정 번호 또는 null 이다'); }
        with_connection(res, function (conn, done) {
            // A blocked aei is answered as if the AE did not exist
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

    // ── AE management: cleanup and access recovery. Origin is the console client's default (adminOrigin, else the superuser) ──
    // Only resources under an AE are handled: without an owning AE (CSEBase, a row without a parent, a missing resource) it is 404.
    function under_ae(conn, ri, cb) {
        db_sql.select_ancestor_rows(conn, ri, function (err, rows) {
            if (err) { return cb(err); }
            if (!ownership.owning_ae(rows, ri)) { return cb(links.coded('NOT_FOUND', 404)); }
            cb(null);
        });
    }

    // Common frame of one write: after the input check, confirms under_ae and passes to run(conn, done)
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
            links.address_of(conn, ri, function (aerr, addr) {
                done();
                if (aerr) { return internal(res, null, aerr); }
                if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                ctx.cse.remove(addr, function (r) {
                    finish_admin(req, res, 'resource_delete', ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                });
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
                var addr = routes_me_write.cse_address(b.ri, rows[0]);
                if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                ctx.cse.setExpiry(addr, 'm2m:' + ctx.responder.typeRsrc[String(ty)], b.et, function (r) {
                    finish_admin(req, res, 'expiry_extend', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                });
            });
        });
    });

    // Detaches or attaches acpi (access recovery). Undoes an owner locking out their own aei with an ACP.
    app.put('/api/admin/acpi', function (req, res) {
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        var acpi_bad = routes_me_write.acpi_body_error(b);
        if (acpi_bad) { return fail(res, 400, 'BAD_REQUEST', acpi_bad); }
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
                    var addr = routes_me_write.cse_address(b.ri, rows[0]);
                    if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                    ctx.cse.update(addr, root, { acpi: b.acpi }, function (r) {
                        finish_admin(req, res, 'acpi_set', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                    });
                }
            });
        });
    });

    // ── Console log ──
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

    // Groups pending requests by aei: when two people asked for the same aei, both appear in one group.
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
