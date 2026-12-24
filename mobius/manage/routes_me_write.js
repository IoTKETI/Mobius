'use strict';
// User writes: /api/me/aes (POST), /api/me/resources (POST, PUT, DELETE), /api/me/acpi (PUT).
//
// Every write goes to 7579 as an ordinary oneM2M request (the DB is not modified directly). **X-M2M-Origin is always the aei of the target's
// owning AE**: the server finds it in the ownership check (links.owner_check) and ignores any value the client sends.
// There is no path for the superuser or adminOrigin: the only place that sets Origin is as_owner below, and it refuses a blocked aei.

var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');
var attach_check = require('./attach_check');

var fail = http_util.fail;

// Response for a request whose address could not be determined: the name has a character outside ASCII, '?', '#' or '%' and it cannot be sent by sri either
var BAD_PATH_MESSAGE = '이 리소스의 주소에 쓸 수 없는 글자가 있어 포털에서 다룰 수 없다. 관리자에게 요청하세요';
exports.BAD_PATH_MESSAGE = BAD_PATH_MESSAGE;

var RN_RE = /^[A-Za-z0-9_-]{1,64}$/;

var HINTS = {
    '4103': '다른 원본이 만든 리소스이거나 ACP 에 aei 가 없습니다. 관리자에게 요청하세요',
    '4117': '이미 등록된 AE-ID 입니다. 연결 요청을 하세요',
    '4105': '같은 이름이 있습니다'
};

// Types and attributes allowed on create. root is the body's root name.
var CREATE = {
    3: { root: 'm2m:cnt', attrs: ['rn', 'lbl', 'mni', 'mbs', 'et'] },
    23: { root: 'm2m:sub', attrs: ['rn', 'nu', 'enc', 'nct'] },
    1: { root: 'm2m:acp', attrs: ['rn', 'pv', 'pvs'], parent_ae: true },
    4: { root: 'm2m:cin', attrs: ['con'] }
};
// Attributes allowed on update (per type)
var UPDATE = {
    2: { root: 'm2m:ae', attrs: ['lbl', 'et', 'poa', 'rr'] },
    3: { root: 'm2m:cnt', attrs: ['lbl', 'mni', 'mbs', 'et'] },
    1: { root: 'm2m:acp', attrs: ['pv'] }
};
var ACPI_ROOT = { 2: 'm2m:ae', 3: 'm2m:cnt' };

function is_obj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function is_str_list(v) { return Array.isArray(v) && v.every(function (x) { return typeof x === 'string'; }); }
function is_num(v) { return (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && /^[0-9]+$/.test(v)); }

// Checks only the shape of attribute values (7579 judges the content). Returns a message if the shape is wrong, null if it is right.
function shape_error(key, v) {
    switch (key) {
        case 'rn': return (typeof v === 'string' && RN_RE.test(v)) ? null : 'rn 은 영문·숫자·_·- 1~64자다';
        case 'lbl': case 'nu': case 'poa': return is_str_list(v) ? null : key + ' 는 문자열 목록이다';
        case 'mni': case 'mbs': case 'nct': return is_num(v) ? null : key + ' 는 0 이상의 정수다';
        case 'et': return typeof v === 'string' ? null : 'et 는 문자열이다';
        case 'rr': return (typeof v === 'boolean' || v === 'true' || v === 'false') ? null : 'rr 은 true/false 다';
        case 'pv': case 'pvs': return is_obj(v) ? null : key + ' 는 객체다';
        case 'enc':
            if (!is_obj(v) || Object.keys(v).some(function (k) { return k !== 'net'; })) { return 'enc 는 { net: [...] } 만 받는다'; }
            return (Array.isArray(v.net) && v.net.every(function (x) { return typeof x === 'number' || (typeof x === 'string' && /^[0-9]+$/.test(x)); })) ? null : 'enc.net 은 숫자 목록이다';
        case 'con': return (v === undefined || v === null) ? 'con 이 필요하다' : null;
        default: return null;
    }
}

// Checks that attrs has only keys from allowed; otherwise returns { code, message }
function check_attrs(attrs, allowed) {
    if (!is_obj(attrs) || Object.keys(attrs).length === 0) { return { code: 'BAD_REQUEST', message: 'attrs 가 필요하다' }; }
    var keys = Object.keys(attrs);
    for (var i = 0; i < keys.length; i++) {
        if (allowed.indexOf(keys[i]) < 0) { return { code: 'NOT_ALLOWED', message: '고칠 수 없는 속성이다: ' + keys[i].slice(0, 40) }; }
        var m = shape_error(keys[i], attrs[keys[i]]);
        if (m) { return { code: 'BAD_REQUEST', message: m }; }
    }
    return null;
}

// The acpi column, stored as a string list (JSON string or array), as a list
function acpi_of(row) {
    var v = row && row.acpi;
    if (Array.isArray(v)) { return v; }
    if (typeof v === 'string' && v) { try { var a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
    return [];
}

/**
 * Client that sends to 7579 with the owning AE's aei. **The only place on the user path that sets Origin.**
 * Returns the same methods (retrieve, remove, update, create), all with { origin: aei }.
 * When aei is empty or is the superuser or adminOrigin (the last line of defence; the ownership check must filter first), nothing is sent to 7579
 * and the callback receives { ok: false, guard: true }. It does not throw: throwing inside a DB callback would kill the admin process.
 */
function as_owner(cse, aei, ctx) {
    var refused = (typeof aei !== 'string' || aei === '' || links.blocked_aei(aei, ctx));
    var o = { origin: aei };
    function guarded(send) {
        return function () {
            var cb = arguments[arguments.length - 1];
            if (refused) { return cb({ ok: false, status: 0, rsc: null, guard: true, error: '사용자 경로의 Origin 으로 쓸 수 없는 aei 다' }); }
            send.apply(null, arguments);
        };
    }
    return {
        retrieve: guarded(function (ri, cb) { cse.retrieve(ri, cb, o); }),
        remove: guarded(function (ri, cb) { cse.remove(ri, cb, o); }),
        update: guarded(function (ri, root, attrs, cb) { cse.update(ri, root, attrs, cb, o); }),
        create: guarded(function (parent, ty, root, attrs, cb) { cse.create(parent, ty, root, attrs, cb, o); })
    };
}
exports.as_owner = as_owner;


// Picks the address to send to from a row read by select_lookup (which has sri): the query-free version of links.address_of
function cse_address(ri, row) { return require('./cse').address(ri, row && row.sri); }
exports.cse_address = cse_address;

function csebase_of(ctx) { return '/' + (ctx.cseBase || global.usecsebase || 'Mobius'); }
exports.csebase_of = csebase_of;

/**
 * Checks the body of an AE create request; shared by the user route (/api/me/aes) and the admin route (/api/admin/aes).
 * On success { aei, rr } (aei is '' when empty), otherwise { error: { status, code, message } }.
 * The blocked aei values (superuser, adminOrigin) and the shape rules are in this one place.
 */
function validate_ae_create(b, ctx) {
    b = b || {};
    var aei = (b.aei === undefined || b.aei === null) ? '' : b.aei;
    function bad(status, code, message) { return { error: { status: status, code: code, message: message } }; }
    if (typeof aei !== 'string') { return bad(400, 'BAD_REQUEST', 'aei 는 문자열이다'); }
    if (aei !== '' && !links.valid_aei_shape(aei)) {
        return bad(400, 'BAD_AEI', 'aei 는 공백 없는 인쇄 가능한 ASCII 45자 이하이고 /로 시작하지 않는다');
    }
    if (typeof b.rn !== 'string' || !RN_RE.test(b.rn)) { return bad(400, 'BAD_REQUEST', 'rn 은 영문·숫자·_·- 1~64자다'); }
    if (typeof b.api !== 'string' || b.api === '' || b.api.length > 200) { return bad(400, 'BAD_REQUEST', 'api 가 필요하다'); }
    if (!(typeof b.rr === 'boolean' || b.rr === 'true' || b.rr === 'false')) { return bad(400, 'BAD_REQUEST', 'rr 은 true/false 다'); }
    if (aei !== '' && links.blocked_aei(aei, ctx)) { return bad(400, 'RESERVED_AEI', '쓸 수 없는 aei 다'); }
    return { aei: aei, rr: (b.rr === true || b.rr === 'true') };
}
exports.validate_ae_create = validate_ae_create;

/**
 * Builds the function that turns a 7579 response into an admin API response. On success it records the log line, then calls on_ok(r).
 * It answers after recording ok (or the failure), so the caller can read the log right after the response.
 */
function make_finish(ctx) {
    return function finish(req, res, action, target, r, on_ok) {
        var s = req.console_session;
        function logged(result, next) { console_log.record(ctx, s, action, target, result, next); }
        if (r.ok) { return logged('ok', function () { on_ok(r); }); }
        if (r.guard) {
            return logged('refused', function () { fail(res, 500, 'ORIGIN_REFUSED', '이 Origin 으로는 보낼 수 없다'); });
        }
        if (r.error || !r.status) {
            return logged('unreachable', function () { fail(res, 502, 'CSE_UNREACHABLE', 'Mobius 에 닿지 못했다'); });
        }
        logged(r.rsc || String(r.status), function () {
            var dbg = (r.body && typeof r.body === 'object' && typeof r.body['m2m:dbg'] === 'string') ? r.body['m2m:dbg'] : '';
            res.status(r.status >= 400 && r.status < 500 ? 400 : 502).json({
                error: 'CSE', status: r.status, rsc: r.rsc, dbg: dbg, hint: HINTS[String(r.rsc)] || ''
            });
        });
    };
}
exports.make_finish = make_finish;

/**
 * Link check of the entered aei; shared by AE create on the user and admin paths.
 * If it is already linked to another account, a 409 LINKED_ELSEWHERE error; if linked to the same account (owner_aid), own_link=true.
 * With owner_aid null (an administrator creating without an owner), any link is 409. An empty aei is not checked.
 * callback(err, own_link)
 */
function check_aei_link(ctx, conn, aei, owner_aid, callback) {
    if (aei === '') { return callback(null, false); }
    ctx.db_sql.select_console_link(conn, aei, function (e, link) {
        if (e) { return callback(e); }
        if (link && (owner_aid === null || owner_aid === undefined || Number(link.aid) !== Number(owner_aid))) {
            return callback(links.coded('LINKED_ELSEWHERE', 409));
        }
        callback(null, !!link);
    });
}
exports.check_aei_link = check_aei_link;

/**
 * Creates an AE through 7579; Origin is aei or S (set only in as_owner). On success calls after(new_aei, ri).
 * No aei in the response gives 502 CSE. finish handles the log line and the failure response.
 */
function create_ae(ctx, finish, req, res, v, b, after) {
    var csebase = csebase_of(ctx);
    var origin = v.aei === '' ? 'S' : v.aei;
    as_owner(ctx.cse, origin, ctx).create(csebase, 2, 'm2m:ae', { rn: b.rn, api: b.api, rr: v.rr }, function (r) {
        finish(req, res, 'resource_create', csebase + '/' + b.rn, r, function () {
            var ae = r.body && r.body['m2m:ae'];
            var new_aei = (ae && typeof ae.aei === 'string') ? ae.aei : '';
            if (new_aei === '') { return fail(res, 502, 'CSE', 'Mobius 응답에 aei 가 없다'); }
            after(new_aei, csebase + '/' + b.rn);
        });
    });
}
exports.create_ae = create_ae;

// Masks superuser and adminOrigin values in the blocked list of 409 WILL_BLOCK: a copy with only the origin field changed
function mask_blocked_with(ctx) {
    return function (list) {
        return (list || []).map(function (b) {
            if (b && typeof b === 'object' && typeof b.origin === 'string') { return Object.assign({}, b, { origin: links.mask_origin(b.origin, ctx) }); }
            return b;
        });
    };
}

// Shape of an acpi request body: a message (if wrong) or null. Shared by the user and admin routes.
function acpi_body_error(b) {
    if (!Array.isArray(b.acpi) || b.acpi.length > 7 ||
        b.acpi.some(function (x) { return typeof x !== 'string' || x.charAt(0) !== '/'; })) {
        return 'acpi 는 리소스 경로 0~7개의 배열이다';
    }
    return null;
}
exports.acpi_body_error = acpi_body_error;
exports.ACPI_ROOT = ACPI_ROOT;

exports.install = function (app, ctx) {
    var db = ctx.db;
    var db_sql = ctx.db_sql;
    var with_connection = http_util.with_connection(db);
    var internal = http_util.internal('/api/me');

    function csebase() { return csebase_of(ctx); }

    var load_account = http_util.load_active_account(ctx);

    // Turns an account or ownership check error into the response. The connection is released here.
    function denied(res, done, err) {
        if (err && err.status) { done(); return fail(res, err.status, err.code, err.message); }
        return internal(res, done, err);
    }

    function with_account(req, res, fn) {
        if (!ctx.cse) { return fail(res, 503, 'CSE_DISABLED', 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없다'); }
        with_connection(res, function (conn, done) {
            load_account(conn, req, function (err, acct) {
                if (err) { return internal(res, done, err); }
                if (!acct) { done(); return fail(res, 401, 'NO_SESSION', '계정이 없다'); }
                fn(conn, done, acct);
            });
        });
    }

    var finish = make_finish(ctx);
    var mask_blocked = mask_blocked_with(ctx);

    // Create an AE
    app.post('/api/me/aes', function (req, res) {
        var v = validate_ae_create(req.body, ctx);
        if (v.error) { return fail(res, v.error.status, v.error.code, v.error.message); }
        var b = req.body;
        var aei = v.aei;
        var rr = v.rr;
        with_account(req, res, function (conn, done, acct) {
            var own_link = false;      // aei already linked to this account (an AE deleted and created again): already counted in the quota
            function go() {
                links.usage(conn, acct.aid, function (e, used) {
                    if (e) { return internal(res, done, e); }
                    if (!own_link && used >= links.quota_of(acct)) { done(); return fail(res, 409, 'QUOTA', 'AE 상한에 닿았다'); }
                    done();                       // the connection is not held while waiting for 7579
                    create_ae(ctx, finish, req, res, v, b, function (new_aei, ri) {
                        if (own_link) { return res.status(201).json({ aei: new_aei, ri: ri }); }
                        with_connection(res, function (c2, done2) {
                            links.link_created(c2, acct.aid, new_aei, ctx, function (e2) {
                                done2();
                                if (e2) {
                                    if (e2.status) { return fail(res, e2.status, e2.code, e2.message); }
                                    return internal(res, null, e2);
                                }
                                res.status(201).json({ aei: new_aei, ri: ri });
                            });
                        });
                    });
                });
            }
            check_aei_link(ctx, conn, aei, acct.aid, function (e, own) {
                if (e) { return denied(res, done, e); }
                own_link = own;
                go();
            });
        });
    });

    // Create resource
    app.post('/api/me/resources', function (req, res) {
        var b = req.body || {};
        if (typeof b.parent !== 'string' || b.parent.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'parent 가 필요하다'); }
        var spec = Object.prototype.hasOwnProperty.call(CREATE, b.ty) ? CREATE[b.ty] : null;
        if (!spec) { return fail(res, 400, 'NOT_ALLOWED', '만들 수 없는 타입이다'); }
        var bad = check_attrs(b.attrs, spec.attrs);
        if (bad) { return fail(res, 400, bad.code, bad.message); }
        with_account(req, res, function (conn, done, acct) {
            links.owner_check(conn, acct, b.parent, ctx, function (err, who) {
                if (err) { return denied(res, done, err); }
                if (spec.parent_ae && b.parent !== who.ae.ri) { done(); return fail(res, 400, 'NOT_ALLOWED', 'ACP 는 AE 아래에만 만든다'); }
                links.address_of(conn, b.parent, function (aerr, addr) {
                    done();
                    if (aerr) { return internal(res, null, aerr); }
                    if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                    as_owner(ctx.cse, who.aei, ctx).create(addr, Number(b.ty), spec.root, b.attrs, function (r) {
                        finish(req, res, 'resource_create', b.parent + (b.attrs.rn ? '/' + b.attrs.rn : ''), r, function () {
                            res.status(201).json({ ok: true, rsc: r.rsc });
                        });
                    });
                });
            });
        });
    });

    // Target row and owning AE: ownership check and type in one go
    function owned(conn, acct, ri, cb) {
        links.owner_check(conn, acct, ri, ctx, function (err, who) {
            if (err) { return cb(err); }
            db_sql.select_lookup(conn, ri, function (e2, rows) {
                if (e2) { return cb(e2); }
                if (!rows || rows.length === 0) { return cb(links.coded('NOT_FOUND', 404)); }
                cb(null, who, rows[0]);
            });
        });
    }

    // Update resource
    app.put('/api/me/resources', function (req, res) {
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        with_account(req, res, function (conn, done, acct) {
            owned(conn, acct, b.ri, function (err, who, row) {
                if (err) { return denied(res, done, err); }
                var spec = Object.prototype.hasOwnProperty.call(UPDATE, Number(row.ty)) ? UPDATE[Number(row.ty)] : null;
                if (!spec) { done(); return fail(res, 400, 'NOT_ALLOWED', '고칠 수 없는 타입이다'); }
                var bad = check_attrs(b.attrs, spec.attrs);
                if (bad) { done(); return fail(res, 400, bad.code, bad.message); }
                done();
                var addr = cse_address(b.ri, row);
                if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                as_owner(ctx.cse, who.aei, ctx).update(addr, spec.root, b.attrs, function (r) {
                    finish(req, res, 'resource_update', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                });
            });
        });
    });

    // Delete resource
    app.delete('/api/me/resources', function (req, res) {
        var ri = (typeof req.query.ri === 'string') ? req.query.ri : '';
        if (ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        var confirm_aei = (typeof req.query.confirmAei === 'string') ? req.query.confirmAei : '';
        with_account(req, res, function (conn, done, acct) {
            owned(conn, acct, ri, function (err, who, row) {
                if (err) { return denied(res, done, err); }
                if (Number(row.ty) === 2 && confirm_aei !== who.aei) {
                    done();
                    return fail(res, 400, 'CONFIRM_AEI', 'AE 를 지우려면 confirmAei 에 그 aei 를 적는다');
                }
                done();
                var addr = cse_address(ri, row);
                if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                as_owner(ctx.cse, who.aei, ctx).remove(addr, function (r) {
                    finish(req, res, 'resource_delete', ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                });
            });
        });
    });

    // Change acpi
    app.put('/api/me/acpi', function (req, res) {
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') { return fail(res, 400, 'BAD_REQUEST', 'ri 가 필요하다'); }
        var acpi_bad = acpi_body_error(b);
        if (acpi_bad) { return fail(res, 400, 'BAD_REQUEST', acpi_bad); }
        with_account(req, res, function (conn, done, acct) {
            owned(conn, acct, b.ri, function (err, who, row) {
                if (err) { return denied(res, done, err); }
                var root = ACPI_ROOT[Number(row.ty)];
                if (!root) { done(); return fail(res, 400, 'NOT_ALLOWED', 'acpi 는 AE 와 컨테이너만 바꾼다'); }
                // Every entry must be an ACP of the same account
                var i = 0;
                (function each() {
                    if (i >= b.acpi.length) { return after_items(); }
                    var item = b.acpi[i++];
                    owned(conn, acct, item, function (e2, w2, r2) {
                        if (e2) { return denied(res, done, e2); }
                        if (Number(r2.ty) !== 1) { done(); return fail(res, 400, 'BAD_ACPI', 'ACP 가 아니다: ' + item.slice(0, 80)); }
                        each();
                    });
                }());

                function after_items() {
                    var have = acpi_of(row);
                    var added = b.acpi.filter(function (x) { return have.indexOf(x) < 0; });
                    if (added.length === 0 || b.confirm === true) { return put(); }
                    var owner_aei = Number(row.ty) === 2 ? null : who.aei;
                    attach_check.attach_check(conn, ctx, b.ri, b.acpi, function (e3, r) {
                        if (e3) { return internal(res, done, (r && r.message) ? new Error(r.message) : e3); }
                        if (!r.blocked.length && !r.unchecked) { return put(); }
                        done();
                        res.status(409).json({
                            error: 'WILL_BLOCK', message: '이 ACP 를 붙이면 막히는 원본이 있다',
                            blocked: mask_blocked(r.blocked), unchecked: r.unchecked || 0
                        });
                    }, owner_aei);
                }

                function put() {
                    done();
                    var addr = cse_address(b.ri, row);
                    if (addr === null) { return fail(res, 400, 'BAD_PATH', BAD_PATH_MESSAGE); }
                    as_owner(ctx.cse, who.aei, ctx).update(addr, root, { acpi: b.acpi }, function (r) {
                        finish(req, res, 'acpi_set', b.ri, r, function () { res.json({ ok: true, rsc: r.rsc }); });
                    });
                }
            });
        });
    });
};
