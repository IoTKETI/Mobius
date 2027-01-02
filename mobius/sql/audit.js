// audit: totals, subscription endpoints, cin left only in lookup, subscription reachability audits (admin console).
// One part of mobius/sql_action.js; callers always require sql_action, which gathers and exports the parts.
// Other functions of the same module are called through _this (see the header comment of sql_action.js).

var _this = require('../sql_action');

var facade = require('../db');

// Used by the subscription reachability audit (audit_subscriptions) to read nu and poa.
var poa_util = require('../poa');


exports.select_sum_cbs = function (connection, callback) {
    // The aggregate column name (sum(cbs)) goes into the response as is, so the SQL is kept raw instead of the builder.
    facade.run(facade.raw('select sum(cbs) from cnt'), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

exports.select_sum_ae = function (connection, callback) {
    // The aggregate column name (count(*)) goes into the response as is, so the SQL is kept raw instead of the builder.
    facade.run(facade.raw('select count(*) from ae'), connection, function (err, result_Obj) {
        callback(err, result_Obj);
    });
};

/*
 * ─── Subscription endpoint rollup (admin console) ───
 *
 * Groups subscriptions by the scheme://host[:port] of their nu and counts them. Read-only. The grouped view comes first because the full list is too long to read.
 *
 * Not a full scan: it advances in ri keyset batches and stops at scanCap. No verdict (broken/suspect) is made here; audit_subscriptions is the single source of that rule, and the caller passes its result in as severityOf(ri).
 */
var SUB_ROLLUP_BATCH = 500;

/** One nu -> endpoint string; an ID-form label when it is not a URL. */
function sub_endpoint_of(nu) {
    try {
        var u = new URL(String(nu));
        return u.protocol + '//' + u.host;
    }
    catch (e) { return '(ID 형)'; }
}

exports.select_sub_endpoint_rollup = function (connection, opts, callback) {
    var o = opts || {};
    var cap = parseInt(o.scanCap, 10) || 20000;
    var limit = parseInt(o.limit, 10) || 100;
    var severityOf = (typeof o.severityOf === 'function') ? o.severityOf : function () { return null; };
    var groups = {};
    var scanned = 0;

    function finish(next, capped) {
        var list = Object.keys(groups).map(function (k) { return groups[k]; })
            .sort(function (a, b) { return b.total - a.total || (a.endpoint < b.endpoint ? -1 : 1); });
        callback(null, {
            endpoints: list.slice(0, limit),
            endpointsTruncated: list.length > limit,
            scanned: scanned,
            capped: !!capped,
            next: capped ? next : null
        });
    }

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'nu').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                rows.forEach(function (r) {
                    scanned++;
                    var sev = severityOf(r.ri);
                    (parse_json_array(r.nu) || []).forEach(function (nu) {
                        var ep = sub_endpoint_of(nu);
                        var g = groups[ep] || (groups[ep] = { endpoint: ep, total: 0, broken: 0, suspect: 0, sample: [] });
                        g.total++;
                        if (sev === 'broken') { g.broken++; }
                        else if (sev === 'suspect') { g.suspect++; }
                        if (g.sample.length < 5 && g.sample.indexOf(r.ri) < 0) { g.sample.push(r.ri); }
                    });
                });
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return finish(null, false); }
                if (scanned >= cap) { return finish(last, true); }
                step(last);
            });
    }
    step((o.after === undefined || o.after === null) ? '' : String(o.after));
};

/** Sample subscriptions of one endpoint: the same batched scan, collecting up to limit within the cap. */
exports.select_subs_by_endpoint = function (connection, opts, callback) {
    var o = opts || {};
    var endpoint = String(o.endpoint || '');
    var limit = parseInt(o.limit, 10) || 200;
    var cap = parseInt(o.scanCap, 10) || 20000;
    var out = [];
    var scanned = 0;

    function step(cursor) {
        facade.run(facade.k('sub').select('ri', 'pi', 'nu', 'enc', 'cr').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(SUB_ROLLUP_BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                var more = false;
                for (var i = 0; i < rows.length; i++) {
                    scanned++;
                    var nus = parse_json_array(rows[i].nu) || [];
                    var hit = nus.some(function (nu) { return sub_endpoint_of(nu) === endpoint; });
                    if (!hit) { continue; }
                    if (out.length >= limit) { more = true; break; }
                    out.push({ ri: rows[i].ri, pi: rows[i].pi, nu: nus, enc: rows[i].enc, cr: rows[i].cr });
                }
                if (more) { return callback(null, { rows: out, more: true, scanned: scanned, capped: false }); }
                var last = rows.length ? rows[rows.length - 1].ri : cursor;
                if (rows.length < SUB_ROLLUP_BATCH) { return callback(null, { rows: out, more: false, scanned: scanned, capped: false }); }
                if (scanned >= cap) { return callback(null, { rows: out, more: true, scanned: scanned, capped: true }); }
                step(last);
            });
    }
    step('');
};

/*
 * ─── CINs that remain only in lookup ───
 *
 * Rows left in lookup with ty=4 that have no row in the cin table. Their number is unknown (a full count is too slow on a large table), so they are sampled, not counted. Deletion is left to a person.
 *
 * Same shape as select_orphan_page: advance by ri keyset and check cin existence per batch with a literal whereIn (a join would not use the index because the collations differ).
 */
exports.select_lookup_only_cin_page = function (connection, opts, callback) {
    var o = opts || {};
    var limit = o.limit > 0 ? o.limit : 50;
    var cap = o.scanCap > 0 ? o.scanCap : 200000;
    var BATCH = 1000;
    var out = [];
    var scanned = 0;

    // The ty filter is deliberately not in the SQL. `where ty = '4' and ri > ? order by ri` has two candidate indexes (the ri PRIMARY and idx_lookup_ty); if the optimizer picks the ty index, every chunk reads and sorts most of the table on a deployment where nearly all lookup rows are CINs. With only the ri range the plan stays on one PRIMARY range scan, and the few non-CIN rows filtered in JS do not waste the chunk budget.
    function step(cursor) {
        facade.run(facade.k('lookup').select('ri', 'pi', 'rn', 'ct', 'ty').where('ri', '>', cursor)
                       .orderBy('ri', 'asc').limit(BATCH),
            connection, function (err, rows) {
                if (err) { return callback(err, rows); }
                if (rows.length === 0) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                scanned += rows.length;
                var cins = rows.filter(function (r) { return String(r.ty) === '4'; });
                var ris = cins.map(function (r) { return r.ri; });
                var after = function (present) {
                    var have = {};
                    (present || []).forEach(function (p) { have[p.ri] = true; });
                    var more = false;
                    for (var i = 0; i < cins.length; i++) {
                        if (have[cins[i].ri]) { continue; }
                        if (out.length >= limit) { more = true; break; }
                        out.push({ ri: cins[i].ri, pi: cins[i].pi, rn: cins[i].rn, ct: cins[i].ct });
                    }
                    var last = rows[rows.length - 1].ri;
                    if (more) { return callback(null, { rows: out, more: true, nextRi: out[out.length - 1].ri, scanned: scanned, scanCapped: false }); }
                    if (rows.length < BATCH) { return callback(null, { rows: out, more: false, nextRi: null, scanned: scanned, scanCapped: false }); }
                    if (scanned >= cap) { return callback(null, { rows: out, more: true, nextRi: last, scanned: scanned, scanCapped: true }); }
                    step(last);
                };
                if (ris.length === 0) { return after([]); }   // no CIN in this chunk: the cin table is not queried
                facade.run(facade.k('cin').select('ri').whereIn('ri', ris), connection, function (err2, present) {
                    if (err2) { return callback(err2, present); }
                    after(present);
                });
            });
    }
    step((o.afterRi === undefined || o.afterRi === null) ? '' : String(o.afterRi));
};

/** Whether a `cin` row exists for this ri. The admin console calls it right before deleting "data without content": the list may be minutes old, and if the content has reappeared in the meantime the row is normal data and must not be deleted. A single-row lookup (PRIMARY(ri,pi) and ri_UNIQUE). */
exports.select_cin_by_ri = function (connection, ri, callback) {
    facade.run(facade.k('cin').select('ri').where({ ri: ri }).limit(1), connection, callback);
};

/*
 * ─── Subscription reachability audit ───
 *
 * Finds subscriptions whose receiver is gone. Read-only.
 *
 * The notification path (sgn.js) makes the same decision on every send but only logs it, and only when a notification actually fires. This reproduces the decision offline, without sending, so the admin UI can build the list without waiting for notifications.
 *
 * ── Not done here
 *
 * Subscriptions whose et has passed are not classified as undeliverable: et is not enforced anywhere at runtime, so most of them are delivering normally. Expiry is handled separately by select_expired_resources.
 *
 * ── subl is not consulted
 *
 * Delivery reads the same source as this audit: lookup(ty=23) + sub (select_subs_by_pi). There is no copy.
 */

// Finding reasons, given as codes so the admin UI can group them.
var SUB_AUDIT_REASON = {
    NO_SUB_ROW:    'no_sub_row',      // lookup has ty=23 but no sub row
    NU_EMPTY:      'nu_empty',        // nu is empty or unreadable
    NU_UNRESOLVED: 'nu_unresolved',   // ID form, but the resource does not exist (the receiver is gone)
    NU_NO_POA:     'nu_no_poa',       // the resource exists but has no address to send to
    NU_BAD_SCHEME: 'nu_bad_scheme',   // not http/https/coap/ws/mqtt
    MQTT_TOPIC_UNREGISTERED: 'mqtt_topic_unregistered'  // the topic's AE-ID is not registered
};
exports.SUB_AUDIT_REASON = SUB_AUDIT_REASON;

/**
 * Confidence grade of a reason.
 *
 *   broken   undeliverable by itself; the evidence is complete within the DB.
 *   suspect  probably undeliverable, but the DB alone cannot prove it.
 *            Must not be listed as a deletion candidate directly.
 *
 * An admin UI that mixes the two would delete working subscriptions.
 */
var SUB_AUDIT_SEVERITY = {
    no_sub_row:               'broken',
    nu_empty:                 'broken',
    nu_unresolved:            'broken',
    nu_no_poa:                'broken',
    nu_bad_scheme:            'broken',
    // A client may listen on an MQTT topic without registering as an AE. A missing registration is a strong signal but not proof; MQTT 3.1.1 gives the publisher no way to know whether a subscriber exists.
    mqtt_topic_unregistered:  'suspect'
};
exports.SUB_AUDIT_SEVERITY = SUB_AUDIT_SEVERITY;

var SUB_AUDIT_BATCH = 500;
var SUB_AUDIT_CAP = 20000;
var SUB_AUDIT_MAX_FINDINGS = 2000;
var SUB_NU_SCHEMES = ['http:', 'https:', 'coap:', 'ws:', 'mqtt:'];

function parse_json_array(raw) {
    if (Array.isArray(raw)) { return raw; }
    if (raw === null || raw === undefined || raw === '') { return []; }
    try {
        var v = JSON.parse(raw);
        return Array.isArray(v) ? v : null;
    }
    catch (e) { return null; }
}

/**
 * Finds subscriptions that cannot be notified. No DB writes.
 *
 * @param opts { batch, scanCap, maxFindings, after, targets }
 *        after is the previous result.next, passed as is.
 * @returns callback(null, {
 *            findings: [{ ri, pi, nu, reason, severity, detail }],
 *            findingsTruncated, scanned, capped, byReason, bySeverity, next })
 *          next is null when the scan is complete.
 *
 * severity is decided by SUB_AUDIT_SEVERITY: broken / suspect. Only broken goes on the deletion candidate list; the reader (admin console) must not define its own criterion, or core and console would disagree on which subscriptions may be deleted.
 */
exports.audit_subscriptions = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};

    var batch = Math.min(Math.max(parseInt(o.batch, 10) || SUB_AUDIT_BATCH, 1), 5000);
    var cap = parseInt(o.scanCap, 10) || SUB_AUDIT_CAP;
    var maxFindings = parseInt(o.maxFindings, 10) || SUB_AUDIT_MAX_FINDINGS;
    var after = (o.after === undefined || o.after === null) ? '' : String(o.after);

    // targets: report only subscriptions pointing at these resources.
    //
    // Used by the admin UI before deleting an AE to ask 'whose notifications stop if this is deleted'. nu values are mostly URL form, so ID matching alone is not enough; the AE-ID of mqtt topics (mqtt://host/<AE-ID>) is matched as well.
    var targets = null;
    if (Array.isArray(o.targets) && o.targets.length > 0) {
        targets = {};
        o.targets.forEach(function (t) {
            var s = String(t);
            targets[s] = true;
            // Match whether the target is given as a structured path or as an ID.
            var tail = s.split('/').filter(Boolean).pop();
            if (tail) { targets[tail] = true; }
        });
    }

    // Whether this finding matches targets; without targets everything passes.
    function inTargets(hit) {
        if (targets === null) { return true; }
        for (var i = 0; i < hit.length; i++) {
            if (hit[i] && targets[hit[i]]) { return true; }
        }
        return false;
    }

    var findings = [];
    var byReason = {};
    var bySeverity = {};
    var scanned = 0;
    var truncated = false;

    // hit: the candidate targets this finding points at (structured path / AE-ID etc.); the targets filter is decided on these.
    function note(ri, pi, nu, reason, detail, hit) {
        if (!inTargets(hit || [])) { return; }
        var sev = SUB_AUDIT_SEVERITY[reason] || 'broken';
        byReason[reason] = (byReason[reason] || 0) + 1;
        bySeverity[sev] = (bySeverity[sev] || 0) + 1;
        if (findings.length >= maxFindings) { truncated = true; return; }
        findings.push({ ri: ri, pi: pi, nu: nu, reason: reason,
                        severity: sev, detail: detail || '' });
    }

    function done(next, capped) {
        callback(null, {
            findings: findings,
            findingsTruncated: truncated,
            scanned: scanned,
            capped: !!capped,
            byReason: byReason,
            // broken and suspect are reported separately; mixing them would delete working subscriptions.
            bySeverity: bySeverity,
            // A continuation cursor is given only when the cap was hit; nothing is truncated silently.
            next: capped ? next : null
        });
    }

    // Splits an ID-form nu into the absolute path and its first segment.
    //
    // Same method as get_nu_arr in sgn.js, so the decisions agree. Resolution is two-step: the first segment (sri) finds the resource's ri, which replaces the head of the path, and the full path then finds the target.
    function split_id_nu(nu) {
        var s = String(nu);
        s = s.replace(usespid + usecseid + '/', '/');
        s = s.replace(usecseid + '/', '/');
        if (s.charAt(0) !== '/') { s = '/' + s; }
        var parts = s.split('/');
        return { abs: s, head: (parts[1] || '').split('?')[0] };
    }

    function classify(found, pending, next) {
        pending.forEach(function (p) {
            var target = found[p.target_path];
            if (!target) {
                // This is the 'receiver is gone' subscription: when an AE deregisters, every subscription with that AE as nu lands here.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_UNRESOLVED, '대상: ' + p.target_path,
                     [p.target_path, p.head]);
                return;
            }
            if (!POA_TABLE[String(target.ty)]) {
                // A type other than AE/CSEBase/remoteCSE has no poa at all; a configuration mistake such as a container written as nu lands here.
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA,
                     '대상 ty=' + target.ty + ' 는 poa 를 갖지 않는다');
                return;
            }
            var poa = poa_util.parse(target.poa, '[audit] ' + target.ri);
            if (poa === null || poa.length === 0) {
                note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.NU_NO_POA, '대상: ' + target.ri,
                     [target.ri, target.sri]);
            }
        });
        next();
    }

    // Extracts the AE-ID sgn_man uses for the topic from an mqtt nu.
    //
    // Same method as sgn_man.request_noti_mqtt so the decisions agree:
    //   var aeid = url.parse(nu).pathname.replace('/', '').split('?')[0];
    // Only the first slash is removed; a value with a remaining slash goes into the AE-ID position as is.
    function mqtt_topic_id(parsed) {
        if (!parsed.pathname) { return ''; }
        return parsed.pathname.replace('/', '').split('?')[0];
    }

    // Checks in one query whether the topics' AE-IDs are registered AEs.
    function resolve_aeids(wantAei, pendingMqtt, next) {
        var keys = Object.keys(wantAei);
        if (keys.length === 0) { return next(); }

        // ae.aei has a UNIQUE index (aei_UNIQUE in mobiusdb.sql).
        facade.run(facade.k('ae').select('aei').whereIn('aei', keys),
            connection, function (err, rows) {
                if (err) { return callback(true, rows); }

                var known = {};
                (rows || []).forEach(function (r) { known[r.aei] = true; });

                pendingMqtt.forEach(function (p) {
                    if (known[p.topic]) { return; }
                    note(p.ri, p.pi, p.nu, SUB_AUDIT_REASON.MQTT_TOPIC_UNREGISTERED,
                         '토픽 ' + p.topic + ' 로 등록된 AE 가 없다', [p.topic]);
                });
                next();
            });
    }

    // Resolves targets in two steps, batched per page; one query per subscription would cost one round trip each.
    //
    // poa is not in lookup but in the type tables (ae/cb/csr), so one more read follows, as in select_resource_from_url.
    function resolve_targets(want, pending, next) {
        var heads = Object.keys(want);
        if (heads.length === 0) { return next(); }

        // Step 1: the first segment (sri) finds the resource's ri.
        facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', heads),
            connection, function (err, head_rows) {
                if (err) { return callback(true, head_rows); }

                var head_ri = {};
                (head_rows || []).forEach(function (r) { head_ri[r.sri] = r.ri; });

                // Step 2: the substituted full path finds the target. When the first segment is not found the path is used as is, as in sgn.js.
                var paths = {};
                pending.forEach(function (p) {
                    var hr = head_ri[p.head];
                    p.target_path = hr ? p.abs.replace('/' + p.head, hr) : p.abs;
                    p.target_path = p.target_path.split('?')[0];
                    paths[p.target_path] = true;
                });

                var keys = Object.keys(paths);
                if (keys.length === 0) { return next(); }

                facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('ri', keys),
                    connection, function (err2, rows) {
                        if (err2) { return callback(true, rows); }

                        var found = {};
                        (rows || []).forEach(function (r) { found[r.ri] = r; });

                        // Not found by ri: try sri as well, because select_resource_from_url looks at both.
                        var miss = keys.filter(function (k) { return !found[k]; });
                        if (miss.length === 0) { return fetch_poa(found, pending, next); }

                        facade.run(facade.k('lookup').select('ri', 'sri', 'ty').whereIn('sri', miss),
                            connection, function (err3, rows2) {
                                if (err3) { return callback(true, rows2); }
                                (rows2 || []).forEach(function (r) { found[r.sri] = r; });
                                fetch_poa(found, pending, next);
                            });
                    });
            });
    }

    // Only ae(2) / cb(5) / csr(16) carry a poa. Any other type as nu target has no address to send to.
    var POA_TABLE = { '2': 'ae', '5': 'cb', '16': 'csr' };

    function fetch_poa(found, pending, next) {
        var byTable = {};
        Object.keys(found).forEach(function (k) {
            var t = POA_TABLE[String(found[k].ty)];
            if (!t) { return; }              // a type without poa; classify handles it
            if (!byTable[t]) { byTable[t] = []; }
            byTable[t].push(found[k].ri);
        });

        var tables = Object.keys(byTable);
        if (tables.length === 0) { return classify(found, pending, next); }

        var poa_by_ri = {};
        var at = 0;
        (function step() {
            if (at >= tables.length) {
                Object.keys(found).forEach(function (k) {
                    found[k].poa = poa_by_ri[found[k].ri];
                });
                return classify(found, pending, next);
            }
            var t = tables[at++];
            facade.run(facade.k(t).select('ri', 'poa').whereIn('ri', byTable[t]),
                connection, function (err, rows) {
                    if (err) { return callback(true, rows); }
                    (rows || []).forEach(function (r) { poa_by_ri[r.ri] = r.poa; });
                    step();
                });
        })();
    }

    function scan(cursor) {
        // ty equality uses idx_lookup_ty; a leading-wildcard LIKE or a global COUNT(*) would be a full scan.
        var qb = facade.k('lookup')
            .select('ri', 'pi', 'rn', 'ct', 'lt', 'et')
            .where({ ty: 23 })
            .andWhere('ri', '>', cursor)
            .orderBy('ri', 'asc')
            .limit(batch);

        function advance(last_ri) {
            if (scanned >= cap) { return done(last_ri, true); }
            setImmediate(scan, last_ri);
        }

        facade.run(qb, connection, function (err, rows) {
            if (err) { return callback(true, rows); }
            if (!rows || rows.length === 0) { return done(null, false); }

            scanned += rows.length;
            // The cursor is the last row returned; a computed one would be off by one.
            var last = rows[rows.length - 1].ri;
            var ri_list = rows.map(function (r) { return r.ri; });
            var by_ri = {};
            rows.forEach(function (r) { by_ri[r.ri] = r; });

            // sub's primary key is ri, so whereIn uses the index.
            facade.run(facade.k('sub').select('ri', 'nu').whereIn('ri', ri_list),
                connection, function (err2, subs) {
                    if (err2) { return callback(true, subs); }

                    var have = {};
                    (subs || []).forEach(function (s) { have[s.ri] = s; });

                    // Collect what this page has to check; one query per subscription would cost one round trip each.
                    var want = {};          // first segment of ID-form nu
                    var pending = [];
                    var wantAei = {};       // AE-ID of mqtt topics
                    var pendingMqtt = [];

                    ri_list.forEach(function (ri) {
                        var row = by_ri[ri];
                        var s = have[ri];
                        if (!s) {
                            // Does not happen normally because of FK ON DELETE CASCADE; if it does, it is itself worth reporting.
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NO_SUB_ROW, 'sub 행이 없다');
                            return;
                        }
                        var nu_arr = parse_json_array(s.nu);
                        if (nu_arr === null) {
                            note(ri, row.pi, String(s.nu), SUB_AUDIT_REASON.NU_EMPTY, 'nu 를 읽을 수 없다');
                            return;
                        }
                        if (nu_arr.length === 0) {
                            note(ri, row.pi, '', SUB_AUDIT_REASON.NU_EMPTY, 'nu 가 비어 있다');
                            return;
                        }
                        nu_arr.forEach(function (nu) {
                            var parsed = poa_util.parse_url(String(nu));
                            if (parsed === null) {
                                note(ri, row.pi, String(nu), SUB_AUDIT_REASON.NU_EMPTY, 'nu 를 주소로 읽을 수 없다');
                                return;
                            }
                            if (parsed.protocol === null) {
                                // ID form: the target resource has to be checked.
                                var split = split_id_nu(nu);
                                if (split.head === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY, 'nu 형식을 읽을 수 없다');
                                    return;
                                }
                                want[split.head] = true;
                                pending.push({ ri: ri, pi: row.pi, nu: nu,
                                               head: split.head, abs: split.abs });
                                return;
                            }
                            if (parsed.protocol === 'mqtt:') {
                                // MQTT cannot be judged by the send result (QoS 0, and MQTT 3.1.1 gives the publisher no way to know whether a subscriber exists).
                                //
                                // The DB can check one thing: sgn_man takes the first path segment of nu as the AE-ID and publishes to /oneM2M/req/<cseid>/<AE-ID>/<bodytype>. An unregistered AE-ID probably has no listener.
                                //
                                // Not a proof: a client may listen on the topic without registering as an AE, so the grade is suspect.
                                var topic = mqtt_topic_id(parsed);
                                if (topic === '') {
                                    note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_EMPTY,
                                         'mqtt nu 에 토픽이 없다');
                                    return;
                                }
                                wantAei[topic] = true;
                                pendingMqtt.push({ ri: ri, pi: row.pi, nu: nu, topic: topic });
                                return;
                            }
                            if (SUB_NU_SCHEMES.indexOf(parsed.protocol) < 0) {
                                note(ri, row.pi, nu, SUB_AUDIT_REASON.NU_BAD_SCHEME, parsed.protocol);
                            }
                            // URL form: reachability cannot be known here; the notification result signal ([noti] log) answers that.
                        });
                    });

                    // ID-form check -> mqtt topic check -> next page
                    function afterIds() {
                        if (pendingMqtt.length === 0) { return advance(last); }
                        resolve_aeids(wantAei, pendingMqtt, function () { advance(last); });
                    }
                    if (pending.length === 0) { return afterIds(); }
                    resolve_targets(want, pending, afterIds);
                });
        });
    }

    scan(after);
};
