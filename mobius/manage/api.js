'use strict';
/**
 * The admin console's /api/* routes.
 *
 * server.js reads conf, connects to the DB and listens; the routes are here, so tests can mount the same routes on a scratch port with an adapter stand-in and a fake CSE.
 *
 * **The console keys of conf.json (admin*) are read by server.js**; here they arrive through ctx.
 * test/conf-schema.test.js looks for their reader in mobius/manage/server.js.
 */
var express = require('express');
var moment = require('moment');
var routes_auth = require('./routes_auth');
var routes_me = require('./routes_me');
var routes_admin = require('./routes_admin');
var routes_read = require('./routes_read');
var routes_me_write = require('./routes_me_write');
var attach_check = require('./attach_check');
var links = require('./links');
var console_log = require('./console_log');
var http_util = require('./http_util');

/** Number of targets one job may handle; larger sets are split. */
var MAX_TARGETS = 5000;
var SCAN_MAX_PASSES = 50;

exports.install = function (app, ctx) {
    var conf = ctx.conf;
    var db = ctx.db;
    var db_sql = ctx.db_sql;
    var responder = ctx.responder;
    var acp_simulate = ctx.acp_simulate;
    var acp_lint = ctx.acp_lint;
    var acp_rules = ctx.acp_rules;
    var jobs = ctx.jobs;
    var cse = ctx.cse;

    app.use(express.json({ limit: '256kb' }));

    // Login, signup, session and the /api gate are installed first by routes_auth.js.
    // The routes below are reached only by a signed-in administrator (or, for /me/*, any signed-in account).
    routes_auth.install(app, ctx);
    // User (/api/me/*) and admin (/api/admin/*) routes; the gate has already split them by role.
    routes_me.install(app, ctx);
    routes_me_write.install(app, ctx);
    routes_admin.install(app, ctx);
    // Reads (tree, resource, cin): the same routes under two prefixes. Only the ownership check differs.
    routes_read.install(app, ctx, { prefix: '/api/me', authorize: routes_read.user_authorize(ctx) });
    routes_read.install(app, ctx, { prefix: '/api/admin', authorize: routes_read.admin_authorize(ctx) });

    // Borrows one DB connection for the handler and always returns it.
    function with_connection(res, fn) {
        db.getConnection(function (code, connection) {
            if (code !== '200') {
                return res.status(503).json({ error: 'database unavailable', code: code });
            }
            var released = false;
            function done() {
                if (released) { return; }
                released = true;
                db.release(connection);
            }
            try {
                fn(connection, done);
            } catch (e) {
                done();
                res.status(500).json({ error: String(e.message || e) });
            }
        });
    }

    function now_et() {
        return moment().utc().format('YYYYMMDDTHHmmss');
    }

    // Console log of administrator writes: records, then calls next. Only the target is recorded, not values (pv, body).
    function audit(req, action, target, result, next) {
        console_log.record(ctx, req.console_session, action, target, result, next);
    }
    // Result text of a CSE response: ok on success, otherwise rsc or the status
    function result_of(r) {
        if (r.ok) { return 'ok'; }
        return r.rsc || (r.status ? String(r.status) : 'unreachable');
    }

    app.get('/api/session', function (req, res) {
        var me = req.console_session;
        // Server settings (backend, CSE address, ACP settings) are not sent to the user role or to an account with a credential change pending
        if (me.role !== 'admin' || me.must_change) {
            return res.json({ ok: true, login: me.login, role: me.role, mustChange: !!me.must_change });
        }
        res.json({
            ok: true,
            login: me.login,
            role: me.role,
            mustChange: !!me.must_change,
            // The name the facade chose, passed as is; the screen relies on it.
            backend: db.backendName(),
            // The screen needs to know whether writes are possible and where that authority comes from. The origin value itself is not sent: superUser is a shared secret.
            write: {
                enabled: cse !== null,
                target: cse ? (ctx.cseHost + ':' + ctx.csePort) : null,
                superuser: ctx.cseOrigin === ctx.superUser
            },
            // ACP settings. What the console reads is conf.json, not the workers' actual state: workers hold these values in their own process memory, which the console cannot reach, so the two differ until a restart after editing conf. The screen says the values are from the configuration.
            acp: {
                observeMode: conf.acpObserveMode || 'off',
                // Same rule as conf_load: only a written 'open' is open, anything else is the default creator.
                attachPolicy: conf.acpiAttachPolicy === 'open' ? 'open' : 'creator',
                defaultPolicy: conf.defaultAccessPolicy || 'disable',
                audit: conf.acpAudit || 'on',
                denyLog: conf.acpDenyLog || 'sample',
                // When 'off', the paths of locked containers appear as is in parent discovery and the simulator's "deny" overstates the real protection; the screen shows a warning.
                discoveryFilter: conf.acpDiscoveryFilter || 'on'
            }
        });
    });

    /** Expiry policy, taken from the core functions (mobius/expiry_policy.js). undeletableTypes is structure, not policy: the CSEBase is the root of the tree and cannot be deleted (405-9). */
    app.get('/api/expired/policy', function (req, res) {
        res.json({
            autoDeletedTypes: ctx.expiry_policy.autoDeletedTypes(),
            etExtendableTypes: ctx.expiry_policy.etExtendableTypes(),
            undeletableTypes: [5],
            typeNames: responder.typeRsrc
        });
    });

    /** Expired resource summary: counts per type, contentInstances left out, counted to the end (mobius/sql/expiry.js). */
    app.get('/api/expired/summary', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.count_expired_by_type(conn, now_et(), function (err, result) {
                done();
                if (err) { return res.status(500).json({ error: String((result && result.message) || err) }); }
                res.json({ asOf: now_et(), counted: result.count, byType: result.byType, typeNames: responder.typeRsrc });
            });
        });
    });

    /**
     * Expired resource list, (et, ri) keyset paging.
     *
     * Without types, everything but contentInstances is shown, AE and CNT included: those are the ones that keep piling up because they are not cleaned up automatically, and they are what the administrator wants to see.
     */
    app.get('/api/expired', function (req, res) {
        var limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
        var types = null;
        if (req.query.types) {
            types = String(req.query.types).split(',')
                .map(function (s) { return parseInt(s, 10); })
                .filter(function (n) { return !isNaN(n); });
        }
        with_connection(res, function (conn, done) {
            db_sql.select_expired_page(conn, now_et(), {
                limit: limit,
                types: types,
                afterEt: req.query.afterEt || null,
                afterRi: req.query.afterRi || null
            }, function (err, page) {
                done();
                if (err) { return res.status(500).json({ error: String((page && page.message) || err) }); }
                res.json({
                    asOf: now_et(),
                    rows: page.rows,
                    more: page.more,
                    nextEt: page.nextEt,
                    nextRi: page.nextRi,
                    typeNames: responder.typeRsrc
                });
            });
        });
    });

    // ── Orphans (batch results); the screen calls them unconnected resources, the code calls them orphans ──
    //
    // There is no live scan. Detection runs as a job through POST /api/jobs/orphan-scan,
    // and the screen reads only the last result file (admin/data/orphans/). See mobius/manage/orphan_scan.js.
    var orphan_scan = require('./orphan_scan');
    var data_dir = require('./data_dir');

    app.post('/api/jobs/orphan-scan', function (req, res) {
        var b = req.body || {};
        // resume:true continues from the cursor of the last result; without one, or with nothing to continue, the scan starts from the beginning. result.resumable decides when the screen offers to continue.
        var job = orphan_scan.start(ctx, { scanCap: b.scanCap, sampleCap: b.sampleCap, resume: !!b.resume,
            by: req.console_session && req.console_session.login });
        if (!job) {
            return audit(req, 'job_start', 'orphan-scan', 'conflict', function () {
                res.status(409).json({ error: '이미 도는 작업이 있다. 끝나거나 취소된 뒤에 시작한다.', active: jobs.active().view() });
            });
        }
        audit(req, 'job_start', 'orphan-scan', 'ok', function () { res.status(202).json(job.view()); });
    });

    app.get('/api/orphans/last', function (req, res) {
        var list = data_dir.listJson(ctx.dataDir, 'orphans').filter(function (x) { return !x.broken; });
        if (!list.length) { return res.json({ none: true }); }
        var r = data_dir.readJson(list[0].path);
        r.typeNames = responder.typeRsrc;
        res.json(r);
    });

    // ── Resources unused for a long time ──
    //
    // The same frame as unlinked resources: a job scans once and leaves the result in admin/data/unused/, and the screen reads only the last result.
    // It only finds. mobius/manage/unused_scan.js.
    var unused_scan = require('./unused_scan');

    app.post('/api/jobs/unused-scan', function (req, res) {
        var months = req.body && req.body.months !== undefined ? req.body.months : 12;
        if (unused_scan.MONTHS.indexOf(months) < 0) {
            return res.status(400).json({ error: '기간은 ' + unused_scan.MONTHS.join(' · ') + '개월 가운데 하나입니다.' });
        }
        var job = unused_scan.start(ctx, { months: months, by: req.console_session && req.console_session.login });
        if (!job) {
            return audit(req, 'job_start', 'unused-scan', 'conflict', function () {
                res.status(409).json({ error: '이미 도는 작업이 있다. 끝나거나 취소된 뒤에 시작한다.', active: jobs.active().view() });
            });
        }
        audit(req, 'job_start', 'unused-scan', 'ok', function () { res.status(202).json(job.view()); });
    });

    app.get('/api/unused/last', function (req, res) { res.json(unused_scan.last_result(ctx) || { none: true }); });

    // ── No configuration or process control here ──
    //
    // Configuration holds the master keys (dbpass, superUser) and belongs to whoever logs in over SSH (npm run conf); starting and stopping belongs to the environment (pm2, a terminal). The web console handles resources only. That boundary is the privilege boundary.

    // ── ACP (access control) ──
    //
    // The purpose of these screens is to find policies that are attached wrongly and to preview the result before locking something, not to display permissions.

    /**
     * Runs a cursor-paged scan to the end.
     *
     * These results are the evidence for whether an ACP can be deleted; a truncated list would report no references where there are some, so the screen must never present a partial result as complete.
     *
     * The cursor is one opaque string (result.next -> opts.after). The core keeps it as a single value so it cannot be split; the old two-part arguments are refused with BAD_CURSOR.
     *
     * @param call   call(after, cb); after is null for the first page
     * @param merge  merge(acc, page); adds a page to the accumulator
     */
    function drain(call, acc, merge, callback) {
        var passes = 0;
        function step(after) {
            call(after, function (err, page) {
                if (err) { return callback(err, page); }
                merge(acc, page);
                if (!page.next) { return callback(null, acc); }
                if (++passes >= SCAN_MAX_PASSES) {
                    // The loop ends on !page.next. This cap is insurance against the core failing to advance the cursor, and hitting it is reported, not hidden.
                    acc.capped = true;
                    return callback(null, acc);
                }
                step(page.next);
            });
        }
        step(null);
    }

    /** Every resource that references this ACP. */
    function scan_refs_all(conn, acpRi, callback) {
        var acc = { refs: [], refsTruncated: false, byAcp: {}, scanned: 0,
                    capped: false, broken: 0, unresolved: {} };
        drain(
            function (after, cb) {
                var o = { acpRi: acpRi };
                if (after) { o.after = after; }
                db_sql.scan_acpi_refs(conn, o, cb);
            },
            acc,
            function (a, p) {
                a.refs = a.refs.concat(p.refs);
                a.refsTruncated = a.refsTruncated || p.refsTruncated;
                a.scanned += p.scanned;
                a.broken += p.broken;
                (p.unresolved || []).forEach(function (u) { a.unresolved[u] = 1; });
                Object.keys(p.byAcp || {}).forEach(function (k) {
                    a.byAcp[k] = (a.byAcp[k] || 0) + p.byAcp[k];
                });
            },
            function (err, a) {
                if (err) { return callback(err, a); }
                a.unresolved = Object.keys(a.unresolved);
                callback(null, a);
            });
    }

    /** All acpi reference checks. This is the first screen, so it especially must not look complete when it is not. */
    function lint_refs_all(conn, opts, callback) {
        var acc = { rows: [], counts: { error: 0, warn: 0, clean: 0 }, scanned: 0,
                    capped: false, broken: 0, refsTruncated: false, unresolved: {} };
        drain(
            function (after, cb) {
                var o = { batch: opts.batch, scanCap: opts.scanCap, maxRefs: opts.maxRefs };
                if (after) { o.after = after; }
                acp_lint.lint_acpi_refs(conn, o, cb);
            },
            acc,
            function (a, p) {
                a.rows = a.rows.concat(p.rows);
                a.counts.error += p.counts.error;
                a.counts.warn += p.counts.warn;
                a.counts.clean += p.counts.clean;
                a.scanned += p.scanned;
                a.broken += p.broken;
                a.refsTruncated = a.refsTruncated || p.refsTruncated;
                (p.unresolved || []).forEach(function (u) { a.unresolved[u] = 1; });
            },
            function (err, a) {
                if (err) { return callback(err, a); }
                a.unresolved = Object.keys(a.unresolved);
                callback(null, a);
            });
    }

    /** ACP list. ty equality, so it uses idx_lookup_ty. */
    app.get('/api/acp', function (req, res) {
        var limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
        with_connection(res, function (conn, done) {
            db_sql.select_acp_list(conn, { limit: limit, afterRi: req.query.afterRi || '' },
                function (err, r) {
                    done();
                    if (err) { return res.status(500).json({ error: String((r && r.message) || err) }); }
                    res.json(r);
                });
        });
    });

    /**
     * Everything about one ACP: its body, the resources that use it and the group macp references.
     *
     * scan_macp_refs is called as well because fanOutPoint decides by grp.macp, not acpi; leaving it out of the deletion impact would silently lock group fan-out.
     */
    app.get('/api/acp/detail', function (req, res) {
        var ri = req.query.ri;
        if (!ri) { return res.status(400).json({ error: 'ri 가 필요하다' }); }
        with_connection(res, function (conn, done) {
            db_sql.select_acp_detail(conn, ri, function (err, detail) {
                if (err) { done(); return res.status(500).json({ error: String((detail && detail.message) || err) }); }
                if (!detail) { done(); return res.status(404).json({ error: 'ACP 를 찾을 수 없다' }); }

                // Each scan can fail on its own. One failure does not turn the whole page into a 500, but a failure is never shown as zero results either: "0 group references" reads as permission to delete the ACP, so something that was not checked must not be reported as absent.
                scan_refs_all(conn, ri, function (err2, refs) {
                    var refsErr = err2 ? String((refs && refs.message) || err2) : null;
                    db_sql.scan_macp_refs(conn, { acpRi: ri }, function (err3, macp) {
                        done();
                        var macpErr = err3 ? String((macp && macp.message) || err3) : null;
                        // The problems of this ACP come with the detail, so nobody has to go to another screen to find out why it does not take effect.
                        var problems = acp_lint._problems_of(detail.pv, 'pv', ri)
                            .concat(acp_lint._problems_of(detail.pvs, 'pvs', ri));
                        res.json({
                            detail: detail,
                            refs: refsErr ? null : refs,
                            refsError: refsErr,
                            macpRefs: macpErr ? null : macp,
                            macpError: macpErr,
                            problems: problems
                        });
                    });
                });
            });
        });
    });

    /** ACP body checks. This list is the console's first screen. */
    app.get('/api/acp/lint', function (req, res) {
        var limit = Math.min(parseInt(req.query.limit, 10) || 200, 500);
        with_connection(res, function (conn, done) {
            acp_lint.lint_acp(conn, { limit: limit, afterRi: req.query.afterRi || '' },
                function (err, r) {
                    done();
                    if (err) { return res.status(500).json({ error: String((r && r.message) || err) }); }
                    res.json(r);
                });
        });
    });

    /**
     * acpi reference check: finds resources that point to an ACP that does not exist (dangling).
     *
     * Paging is not exposed to the screen; the server runs the scan to the end. This list is the console's first screen and must be the whole answer to what is attached wrongly. Looking complete while cut at a cap is the worst outcome.
     */
    app.get('/api/acp/lint-refs', function (req, res) {
        with_connection(res, function (conn, done) {
            lint_refs_all(conn, {
                batch: Math.min(parseInt(req.query.batch, 10) || 5000, 20000),
                scanCap: Math.min(parseInt(req.query.scanCap, 10) || 200000, 2000000),
                maxRefs: Math.min(parseInt(req.query.maxRefs, 10) || 500, 2000)
            }, function (err, r) {
                done();
                if (err) { return res.status(500).json({ error: String((r && r.message) || err) }); }
                res.json(r);
            });
        });
    });

    /**
     * Access simulator.
     *
     * The console cannot verify policies through itself: adminOrigin is superUser, which security.js always lets through, so an HTTP round trip proves nothing. The simulator uses the evaluation function of security.js directly.
     */
    app.post('/api/acp/simulate', function (req, res) {
        var b = req.body || {};
        if (!b.ri) { return res.status(400).json({ error: 'ri 가 필요하다' }); }
        if (!Array.isArray(b.origins) || b.origins.length === 0) {
            return res.status(400).json({ error: 'origins 가 필요하다' });
        }
        if (!Array.isArray(b.ops) || b.ops.length === 0) {
            return res.status(400).json({ error: 'ops 가 필요하다' });
        }
        with_connection(res, function (conn, done) {
            var opts = { ri: b.ri, origins: b.origins, ops: b.ops };
            if (b.ip) { opts.ip = b.ip; }
            // Ask with unsaved state. This is how a lock is previewed before it is applied.
            if (Array.isArray(b.acpiOverride)) { opts.acpiOverride = b.acpiOverride; }
            if (Array.isArray(b.acpRowsOverride)) { opts.acpRowsOverride = b.acpRowsOverride; }
            // source, acpi, inherited_from and resolved are properties of the resource, not of an origin. The core reads them from the first result that actually resolved acpi, so the origin order does not matter. When every origin is decided as superuser, source is null (not 'none', which would read as 'no ACP') and a source_unknown warning is attached.
            // The core guarantees this, so the console does not compute the value a second time.
            acp_simulate.simulate_many(conn, opts, function (err, r) {
                done();
                if (err) {
                    // Exceeding the limit is an input problem, not a server error. The refusal is passed on as is instead of silently truncating.
                    if (r && r.code === 'TOO_MANY') { return res.status(400).json(r); }
                    return res.status(500).json({ error: String((r && r.message) || err) });
                }
                res.json(r);
            });
        });
    });

    /** Check before saving. A synchronous pure function that does not touch the DB, so no connection is needed. */
    app.post('/api/acp/validate', function (req, res) {
        var b = req.body || {};
        var field = (b.field === 'pvs') ? 'pvs' : 'pv';
        if (!b.value || typeof b.value !== 'object') {
            return res.status(400).json({ error: 'value 가 필요하다' });
        }
        // The server blocks with the same function, but its response msg is static and cannot say which value is wrong. Only this function returns path.
        res.json(acp_rules.validate_privileges(b.value, field));
    });

    /**
     * Saves an ACP body; only pv / pvs that were sent are changed.
     *
     * The server (Mobius) applies the same guard rails, but the check runs here first: the response msg is static and cannot say which value is wrong, and only validate_privileges returns the path. It is not a double check but a way for the screen to point at the place to fix.
     *
     * The write goes through a oneM2M PUT so that acp_audit records the change.
     */
    app.post('/api/acp/save', function (req, res) {
        if (!require_write(res)) { return; }
        var b = req.body || {};
        if (typeof b.ri !== 'string' || b.ri.charAt(0) !== '/') {
            return res.status(400).json({ error: 'ri 가 필요하다' });
        }
        var attrs = {};
        var problems = [];
        ['pv', 'pvs'].forEach(function (f) {
            if (b[f] === undefined) { return; }
            if (!b[f] || typeof b[f] !== 'object') {
                problems.push({ field: f, code: '400-57', path: f, message: f + ' 가 객체가 아니다' });
                return;
            }
            var v = acp_rules.validate_privileges(b[f], f);
            if (v.code) { problems.push({ field: f, code: v.code, path: v.path, message: v.message || '' }); }
            attrs[f] = b[f];
        });
        if (problems.length) { return res.status(400).json({ error: '값이 올바르지 않다', problems: problems }); }
        if (Object.keys(attrs).length === 0) {
            return res.status(400).json({ error: 'pv 또는 pvs 중 하나는 보내야 한다' });
        }

        with_connection(res, function (conn, done) {
            links.address_of(conn, b.ri, function (aerr, addr) {
                done();
                if (aerr) { return res.status(500).json({ error: 'DB 조회 실패' }); }
                if (addr === null) { return http_util.fail(res, 400, 'BAD_PATH', routes_admin.BAD_PATH_MESSAGE); }
                cse.update(addr, 'm2m:acp', attrs, function (r) {
                    audit(req, 'acp_save', b.ri, result_of(r), function () {
                        if (r.ok) { return res.json({ ok: true, status: r.status, rsc: r.rsc }); }
                        // The server's reason for refusing is passed on as is. If the server blocks a value the console accepted, that difference is itself worth knowing.
                        res.status(r.status >= 400 && r.status < 500 ? 400 : 502).json({
                            error: describe(r),
                            status: r.status,
                            rsc: r.rsc,
                            body: r.body
                        });
                    });
                });
            });
        });
    });

    /** The type of one ri in lookup; null when absent. */
    function type_of(conn, ri, cb) {
        db_sql.select_lookup(conn, ri, function (e, rows) {
            if (e) { return cb('DB 조회 실패: ' + String((rows && rows.message) || e)); }
            if (!rows || rows.length === 0) { return cb(null, null); }
            cb(null, String(rows[0].ty));
        });
    }

    function cse_failure(res, r) {
        res.status(r.status >= 400 && r.status < 500 ? 400 : 502).json({
            error: describe(r), status: r.status, rsc: r.rsc, body: r.body
        });
    }

    /** Creates a new ACP. The parent is an AE: the unit of locking is one AE, so there is no path to place an ACP under a container. Check, then one CSE POST; nothing is applied partially. */
    app.post('/api/acp/create', function (req, res) {
        if (!require_write(res)) { return; }
        var b = req.body || {};
        if (typeof b.parentRi !== 'string' || b.parentRi.charAt(0) !== '/') {
            return res.status(400).json({ error: 'parentRi 가 필요하다' });
        }
        if (typeof b.rn !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.rn)) {
            return res.status(400).json({ error: 'rn 은 영문·숫자·_·- 1~64자다' });
        }
        var problems = [];
        ['pv', 'pvs'].forEach(function (f) {
            if (!b[f] || typeof b[f] !== 'object') {
                problems.push({ field: f, code: '400-57', path: f, message: f + ' 가 객체가 아니다' });
                return;
            }
            var v = acp_rules.validate_privileges(b[f], f);
            if (v.code) { problems.push({ field: f, code: v.code, path: v.path, message: v.message || '' }); }
        });
        if (problems.length) { return res.status(400).json({ error: '값이 올바르지 않다', problems: problems }); }

        with_connection(res, function (conn, done) {
            type_of(conn, b.parentRi, function (e, ty) {
                if (e) { done(); return res.status(500).json({ error: e }); }
                if (ty !== '2') { done(); return res.status(400).json({ error: '부모는 AE 여야 한다 (잠금 단위는 AE 하나다)' }); }
                links.address_of(conn, b.parentRi, function (aerr, addr) {
                    done();
                    if (aerr) { return res.status(500).json({ error: 'DB 조회 실패' }); }
                    if (addr === null) { return http_util.fail(res, 400, 'BAD_PATH', routes_admin.BAD_PATH_MESSAGE); }
                    cse.create(addr, 1, 'm2m:acp', { rn: b.rn, pv: b.pv, pvs: b.pvs }, function (r) {
                        audit(req, 'acp_create', b.parentRi + '/' + b.rn, result_of(r), function () {
                            if (!r.ok) { return cse_failure(res, r); }
                            res.status(201).json({ ok: true, ri: b.parentRi + '/' + b.rn, status: r.status, rsc: r.rsc });
                        });
                    });
                });
            });
        });
    });

    /**
     * Attaches or detaches acpi. Replaces the whole acpi of the AE (a oneM2M UPDATE changes only the attributes sent, so only acpi is sent). At most 7 entries, because lookup.acpi is varchar(200). No manual input: the screen picks from a list, and each ri is checked here to be an ACP.
     *
     * Before saving it looks for origins the change would block (acp_simulate.attach_check). If there are any, or not all could be checked, it answers 409 WILL_BLOCK and does not save; sending the request again with confirm: true saves it. The check is here and not in the screen because the console connects as superuser and never feels the lock it creates.
     */
    app.post('/api/acp/attach', function (req, res) {
        if (!require_write(res)) { return; }
        var b = req.body || {};
        if (typeof b.targetRi !== 'string' || b.targetRi.charAt(0) !== '/') {
            return res.status(400).json({ error: 'targetRi 가 필요하다' });
        }
        if (!Array.isArray(b.acpi) || b.acpi.length > 7) {
            return res.status(400).json({ error: 'acpi 는 0~7개의 배열이다 (컬럼 폭 200)' });
        }
        for (var i = 0; i < b.acpi.length; i++) {
            if (typeof b.acpi[i] !== 'string' || b.acpi[i].charAt(0) !== '/') {
                return res.status(400).json({ error: 'acpi 원소가 리소스 경로가 아니다: ' + String(b.acpi[i]).slice(0, 80) });
            }
        }
        with_connection(res, function (conn, done) {
            type_of(conn, b.targetRi, function (e, ty) {
                if (e) { done(); return res.status(500).json({ error: e }); }
                if (ty !== '2') { done(); return res.status(400).json({ error: '대상은 AE 여야 한다 (잠금 단위는 AE 하나다)' }); }
                var idx = 0;
                (function check() {
                    if (idx >= b.acpi.length) {
                        if (b.confirm === true) { return put(); }
                        return attach_check.attach_check(conn, ctx, b.targetRi, b.acpi, function (e3, r) {
                            if (e3) { done(); return res.status(500).json({ error: '붙이기 전 점검 실패: ' + String((r && r.message) || e3) }); }
                            if (!r.blocked.length && !r.unchecked) { return put(); }
                            done();
                            res.status(409).json({ error: '이 ACP 를 붙이면 막히는 원본이 있다', code: 'WILL_BLOCK', check: r });
                        });
                    }
                    var ri = b.acpi[idx++];
                    type_of(conn, ri, function (e2, t) {
                        if (e2) { done(); return res.status(500).json({ error: e2 }); }
                        if (t !== '1') { done(); return res.status(400).json({ error: 'ACP 가 아니거나 없다: ' + ri }); }
                        check();
                    });
                }());

                function put() {
                    links.address_of(conn, b.targetRi, function (aerr, addr) {
                        done();
                        if (aerr) { return res.status(500).json({ error: 'DB 조회 실패' }); }
                        if (addr === null) { return http_util.fail(res, 400, 'BAD_PATH', routes_admin.BAD_PATH_MESSAGE); }
                        cse.update(addr, 'm2m:ae', { acpi: b.acpi }, function (r) {
                            audit(req, 'acp_attach', b.targetRi, result_of(r), function () {
                                if (!r.ok) { return cse_failure(res, r); }
                                res.json({ ok: true, status: r.status, rsc: r.rsc });
                            });
                        });
                    });
                }
            });
        });
    });

    /** Change history. Newest first, so the cursor means "ids below this one". */
    app.get('/api/acp/audit', function (req, res) {
        var limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
        with_connection(res, function (conn, done) {
            db_sql.select_acp_audit(conn, {
                ri: req.query.ri || undefined,
                op: req.query.op || undefined,
                limit: limit,
                afterId: req.query.afterId ? parseInt(req.query.afterId, 10) : undefined
            }, function (err, r) {
                done();
                if (err) {
                    // Before migration 007 the table does not exist. A 500 would read as a broken server, so the response says what to do.
                    return res.status(503).json({
                        error: 'acp_audit 테이블을 읽을 수 없다. ' +
                               '마이그레이션이 적용되지 않았을 수 있다: ' +
                               'node tools/migrate.js --apply mysql --only 007-acp-audit-table',
                        detail: String((r && r.message) || err)
                    });
                }
                res.json(r);
            });
        });
    });

    // ── Statistics (observation) ──
    //
    // The core's former /hit, /total_ae and /total_cbs, served here behind the session gate. The queries are the core's own.

    function first_value(rows) {
        if (!rows || !rows.length) { return 0; }
        var r = rows[0];
        var k = Object.keys(r)[0];
        return Number(r[k]) || 0;
    }

    app.get('/api/stats/hit', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.get_hit_all(conn, function (err, rows) {
                done();
                if (err) { return res.status(500).json({ error: String((rows && rows.message) || err) }); }
                res.json({ asOf: now_et(), rows: rows });
            });
        });
    });
    app.get('/api/stats/total-ae', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_sum_ae(conn, function (err, rows) {
                done();
                if (err) { return res.status(500).json({ error: String((rows && rows.message) || err) }); }
                res.json({ total: first_value(rows) });
            });
        });
    });
    app.get('/api/stats/total-cbs', function (req, res) {
        with_connection(res, function (conn, done) {
            db_sql.select_sum_cbs(conn, function (err, rows) {
                done();
                if (err) { return res.status(500).json({ error: String((rows && rows.message) || err) }); }
                res.json({ total: first_value(rows) });
            });
        });
    });

    // ── Subscriptions (endpoint rollup) ──
    //
    // The first screen groups subscriptions by the endpoint of their nu, because the full list is too long to read. The verdict (broken/suspect) comes only from the core's audit_subscriptions; here its result is turned into a map by ri and passed to the rollup. The console does not define criteria of its own.

    /** Runs the audit to the end and builds ri -> { severity, reason }. */
    function audit_map(conn, callback) {
        var map = {};
        var acc = { scanned: 0, capped: false, findingsTruncated: false, bySeverity: {}, byReason: {} };
        drain(
            function (after, cb) {
                var o = { batch: 500, scanCap: 20000, maxFindings: 2000 };
                if (after) { o.after = after; }
                db_sql.audit_subscriptions(conn, o, cb);
            },
            acc,
            function (a, p) {
                a.scanned += p.scanned;
                a.capped = a.capped || p.capped;
                a.findingsTruncated = a.findingsTruncated || !!p.findingsTruncated;
                Object.keys(p.bySeverity || {}).forEach(function (k) { a.bySeverity[k] = (a.bySeverity[k] || 0) + p.bySeverity[k]; });
                Object.keys(p.byReason || {}).forEach(function (k) { a.byReason[k] = (a.byReason[k] || 0) + p.byReason[k]; });
                (p.findings || []).forEach(function (f) { map[f.ri] = { severity: f.severity, reason: f.reason }; });
            },
            function (err, a) { callback(err, map, a); });
    }

    app.get('/api/subs/endpoints', function (req, res) {
        var limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
        var scanCap = Math.min(parseInt(req.query.scanCap, 10) || 20000, 200000);
        with_connection(res, function (conn, done) {
            audit_map(conn, function (err, map, audit) {
                if (err) { done(); return res.status(500).json({ error: String((audit && audit.message) || err) }); }
                db_sql.select_sub_endpoint_rollup(conn, {
                    limit: limit, scanCap: scanCap,
                    severityOf: function (ri) { return map[ri] ? map[ri].severity : null; }
                }, function (err2, r) {
                    done();
                    if (err2) { return res.status(500).json({ error: String((r && r.message) || err2) }); }
                    r.audit = audit;
                    res.json(r);
                });
            });
        });
    });

    app.get('/api/subs/sample', function (req, res) {
        var endpoint = req.query.endpoint;
        if (!endpoint) { return res.status(400).json({ error: 'endpoint 가 필요하다' }); }
        var limit = Math.min(parseInt(req.query.limit, 10) || 200, 1000);
        with_connection(res, function (conn, done) {
            audit_map(conn, function (err, map, audit) {
                if (err) { done(); return res.status(500).json({ error: String((audit && audit.message) || err) }); }
                db_sql.select_subs_by_endpoint(conn, { endpoint: String(endpoint), limit: limit }, function (err2, r) {
                    done();
                    if (err2) { return res.status(500).json({ error: String((r && r.message) || err2) }); }
                    r.rows = r.rows.map(function (row) {
                        var f = map[row.ri];
                        row.severity = f ? f.severity : null;
                        row.reason = f ? f.reason : null;
                        return row;
                    });
                    res.json(r);
                });
            });
        });
    });

    // ── Batch jobs ──

    /** Borrows one connection for fn and always returns it. Borrowed briefly per job item. */
    function borrow(fn) {
        db.getConnection(function (code, connection) {
            if (code !== '200') { return fn('database unavailable (' + code + ')', null, function () {}); }
            var released = false;
            fn(null, connection, function () {
                if (released) { return; }
                released = true;
                db.release(connection);
            });
        });
    }

    /** Validates a target list; returns a string when something is wrong. */
    function bad_targets(ris) {
        if (!Array.isArray(ris) || ris.length === 0) { return '대상이 비어 있다'; }
        if (ris.length > MAX_TARGETS) { return '한 번에 ' + MAX_TARGETS + '건까지 처리한다'; }
        for (var i = 0; i < ris.length; i++) {
            if (typeof ris[i] !== 'string' || ris[i][0] !== '/') {
                return '리소스 경로가 아니다: ' + String(ris[i]).slice(0, 80);
            }
        }
        return null;
    }

    /**
     * Delete worker. Re-reads the current state from the DB before deleting.
     *
     * The list may be minutes old. If someone extended et in the meantime, deleting on the stale list cannot be undone, so one extra query per item is worth it.
     */
    function make_delete_worker(guard) {
        return function (ri, cb) {
            borrow(function (err, conn, done) {
                if (err) { done(); return cb('failed', err); }
                db_sql.select_lookup(conn, ri, function (e, rows) {
                    if (e) { done(); return cb('failed', 'DB 조회 실패: ' + String((rows && rows.message) || e)); }
                    if (!rows || rows.length === 0) { done(); return cb('skipped', '이미 없음', 'settled'); }
                    var row = rows[0];
                    // guard answers with next(reason, category). category is one of SKIP_CATEGORIES in jobs.js; without it the skip counts as unresolved (needs another look).
                    guard(conn, row, function (reason, category) {
                        done();
                        if (reason) { return cb('skipped', reason, category); }
                        var addr = require('./cse').address(ri, row.sri);
                        if (addr === null) { return cb('failed', routes_admin.BAD_PATH_MESSAGE); }
                        cse.remove(addr, function (r) {
                            if (r.ok) { return cb('ok'); }
                            if (r.status === 404) { return cb('skipped', '이미 없음', 'settled'); }
                            cb('failed', describe(r));
                        });
                    });
                });
            });
        };
    }

    function describe(r) {
        if (r.error) { return r.error; }
        var msg = 'HTTP ' + r.status + (r.rsc ? ' rsc=' + r.rsc : '');
        if (r.status === 403) { msg += ' (권한 없음 — adminOrigin 이 ACP 를 통과하지 못한다)'; }
        return msg;
    }

    function require_write(res) {
        if (!cse) {
            res.status(503).json({
                error: 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없다. ' +
                       'conf.json 에 csebaseport(또는 adminCsePort)를 넣는다.'
            });
            return false;
        }
        return true;
    }

    function start_or_conflict(req, res, spec) {
        spec.by = req.console_session && req.console_session.login;
        var job = jobs.start(spec);
        if (!job) {
            return audit(req, 'job_start', spec.kind, 'conflict', function () {
                res.status(409).json({
                    error: '이미 도는 작업이 있다. 끝나거나 취소된 뒤에 시작한다.',
                    active: jobs.active().view()
                });
            });
        }
        audit(req, 'job_start', spec.kind + ' ' + spec.targets.length + '건', 'ok', function () {
            res.status(202).json(job.view());
        });
    }

    /** Deletes expired resources. et is checked again right before running, and a resource is deleted only while it is still expired. */
    app.post('/api/jobs/expired-delete', function (req, res) {
        if (!require_write(res)) { return; }
        var ris = req.body && req.body.ris;
        var bad = bad_targets(ris);
        if (bad) { return res.status(400).json({ error: bad }); }

        var asOf = now_et();
        start_or_conflict(req, res, {
            kind: 'expired-delete',
            title: '만료 리소스 삭제 ' + ris.length + '건',
            note: '지우기 직전에 만료 시각(et)을 다시 확인합니다. 그사이 만료가 풀린 것은 건너뜁니다.',
            targets: ris,
            concurrency: 4,
            worker: make_delete_worker(function (conn, row, next) {
                // An empty et means the resource has no notion of expiry. Even if it came from the expiry screen, it is not expired now, so it is left alone.
                if (!row.et) { return next('et 가 없음 — 만료 개념이 없는 리소스', 'excluded'); }
                if (row.et >= asOf) { return next('만료가 해제됨 (et=' + row.et + ')', 'excluded'); }
                next(null);
            })
        });
    });

    /**
     * Deletes unconnected resources (orphans in the code). Right before running, it checks again that the parent really does not exist.
     *
     * If the parent has come back, the row is live data, not an orphan, and must not be deleted on a stale list.
     */
    app.post('/api/jobs/orphan-delete', function (req, res) {
        if (!require_write(res)) { return; }
        var ris = req.body && req.body.ris;
        var bad = bad_targets(ris);
        if (bad) { return res.status(400).json({ error: bad }); }

        start_or_conflict(req, res, {
            kind: 'orphan-delete',
            title: '미연결 리소스 삭제 ' + ris.length + '건',
            note: '지우기 직전에 부모가 여전히 없는지 다시 확인합니다. ' +
                  '끊긴 지점을 지우면 그 자식들이 새 미연결 리소스가 되어 다음 탐지에 올라옵니다 — ' +
                  '그중 일부는 배경 정리가 곧 지울 것들이니, 잠시 뒤 다시 탐지해 확인하세요.',
            targets: ris,
            concurrency: 4,
            worker: make_delete_worker(function (conn, row, next) {
                if (!row.pi) { return next('부모 경로가 비어 있음 (CSEBase) — 지울 수 없다', 'excluded'); }
                db_sql.select_lookup(conn, row.pi, function (e, prows) {
                    if (e) { return next('부모 확인 실패 — 안전을 위해 건너뜀', 'unresolved'); }
                    if (prows && prows.length > 0) { return next('부모가 다시 생김 — 미연결이 아님', 'excluded'); }
                    next(null);
                });
            })
        });
    });

    /**
     * Deletes "data without content": a lookup row with ty=4 that has no matching row in the cin table.
     *
     * Safe to delete because the content is already gone; only the list row pointing to it remains, so nothing is lost. A CSE DELETE answers 200 (2002) and cleans up the lookup row.
     *
     * These rows are not deleted automatically because the cause of the missing cin rows is unknown; here a person picks them one by one.
     *
     * Preflight: right before deleting, it checks again that the cin row is still missing. If it has come back, the row is normal data and is left alone.
     */
    app.post('/api/jobs/cin-missing-delete', function (req, res) {
        if (!require_write(res)) { return; }
        var ris = req.body && req.body.ris;
        var bad = bad_targets(ris);
        if (bad) { return res.status(400).json({ error: bad }); }

        start_or_conflict(req, res, {
            kind: 'cin-missing-delete',
            title: '내용이 없는 데이터 삭제 ' + ris.length + '건',
            note: '지우기 직전에 내용이 여전히 없는지 다시 확인합니다. ' +
                  '그사이 내용이 되살아난 것은 정상 데이터이므로 건너뜁니다.',
            targets: ris,
            concurrency: 4,
            worker: make_delete_worker(function (conn, row, next) {
                if (String(row.ty) !== '4') { return next('데이터(CIN)가 아님 (ty=' + row.ty + ')', 'excluded'); }
                db_sql.select_cin_by_ri(conn, row.ri, function (e, crows) {
                    if (e) { return next('내용 확인 실패 — 안전을 위해 건너뜀', 'unresolved'); }
                    if (crows && crows.length > 0) { return next('내용이 되살아남 — 정상 데이터다', 'excluded'); }
                    next(null);
                });
            })
        });
    });

    /** Deletes subscriptions. The subscription screen preselects only broken ones. Right before deleting, it checks that the ri is still a subscription (ty=23), since the list may be stale. */
    app.post('/api/jobs/sub-delete', function (req, res) {
        if (!require_write(res)) { return; }
        var ris = req.body && req.body.ris;
        var bad = bad_targets(ris);
        if (bad) { return res.status(400).json({ error: bad }); }
        start_or_conflict(req, res, {
            kind: 'sub-delete',
            title: '구독 삭제 ' + ris.length + '건',
            note: '지우기 직전에 대상이 여전히 구독인지 다시 확인합니다.',
            targets: ris,
            concurrency: 4,
            worker: make_delete_worker(function (conn, row, next) {
                if (String(row.ty) !== '23') { return next('구독이 아님 (ty=' + row.ty + ')', 'excluded'); }
                next(null);
            })
        });
    });

    /** Extends et. Takes an absolute time: computing "in N days" on the server could make the stored value differ from what the screen showed. */
    app.post('/api/jobs/expired-extend', function (req, res) {
        if (!require_write(res)) { return; }
        var ris = req.body && req.body.ris;
        var et = req.body && req.body.et;
        var bad = bad_targets(ris);
        if (bad) { return res.status(400).json({ error: bad }); }
        if (typeof et !== 'string' || !/^\d{8}T\d{6}$/.test(et)) {
            return res.status(400).json({ error: 'et 형식이 YYYYMMDDThhmmss 가 아니다' });
        }
        if (et <= now_et()) {
            return res.status(400).json({ error: '새 et 가 현재보다 과거다 — 연장이 되지 않는다' });
        }

        start_or_conflict(req, res, {
            kind: 'expired-extend',
            title: 'et 연장 ' + ris.length + '건 → ' + et,
            note: 'CIN 은 oneM2M 표준상 수정할 수 없어 건너뜁니다.',
            targets: ris,
            concurrency: 4,
            worker: function (ri, cb) {
                borrow(function (err, conn, done) {
                    if (err) { done(); return cb('failed', err); }
                    db_sql.select_lookup(conn, ri, function (e, rows) {
                        done();
                        if (e) { return cb('failed', 'DB 조회 실패: ' + String((rows && rows.message) || e)); }
                        if (!rows || rows.length === 0) { return cb('skipped', '이미 없음', 'settled'); }
                        var ty = String(rows[0].ty);
                        var extendable = ctx.expiry_policy.etExtendableTypes();
                        if (extendable.indexOf(parseInt(ty, 10)) < 0) {
                            // The runtime message carries no Korean particle after the type name, since the right particle depends on the name's final sound.
                            var nm = responder.typeRsrc[ty] || ('ty' + ty);
                            return cb('skipped', nm.toUpperCase() + ' — et 를 수정할 수 없는 타입', 'excluded');
                        }
                        var addr = require('./cse').address(ri, rows[0].sri);
                        if (addr === null) { return cb('failed', routes_admin.BAD_PATH_MESSAGE); }
                        cse.setExpiry(addr, 'm2m:' + responder.typeRsrc[ty], et, function (r) {
                            if (r.ok) { return cb('ok'); }
                            if (r.status === 404) { return cb('skipped', '이미 없음', 'settled'); }
                            cb('failed', describe(r));
                        });
                    });
                });
            }
        });
    });

    app.get('/api/jobs', function (req, res) {
        res.json({ jobs: jobs.list() });
    });

    app.get('/api/jobs/:id', function (req, res) {
        var job = jobs.get(req.params.id);
        if (!job) { return res.status(404).json({ error: 'no such job' }); }
        res.json(job.view());
    });

    app.post('/api/jobs/:id/cancel', function (req, res) {
        if (!jobs.cancel(req.params.id)) {
            return res.status(409).json({ error: '취소할 수 없다 — 이미 끝났거나 없는 작업이다' });
        }
        res.json(jobs.get(req.params.id).view());
    });

    // Error handler, kept last. The response shape is described at http_util.error_handler. server.js adds it once more after the screen routes.
    app.use(http_util.error_handler);
};
