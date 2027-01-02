'use strict';
/**
 * Resolves the ID-form entries of a subscription's nu list into delivery URLs using three queries in total:
 *   1) pure classification: URLs stay as they are; IDs get their absolute path and first segment
 *   2) queries: get_ri_sri_in once, select_resources_in once
 *   3) pure reassembly in the original order: an ID becomes its poa URLs (one or more), unresolved IDs are dropped
 *
 * A poa without protocol becomes http://localhost:7579 + absolute path; a trailing '/' is removed. When the batch query fails every ID entry is dropped with a log line and URL entries are still delivered. Does not load sgn_man.
 */
var url = require('url');
var db_sql = require('./sql_action');
var poa_util = require('./poa');

// ID detection and folding. Returns null for URLs. The caller checks first that the value can be read (locate).
function classify(nu) {
    if (url.parse(nu).protocol != null) { return null; }
    var absolute_url = nu.replace(usespid + usecseid + '/', '/').replace(usecseid + '/', '/');
    if (absolute_url.charAt(0) != '/') { absolute_url = '/' + absolute_url; }
    var seg_raw = absolute_url.split('/')[1];              // may carry a query string
    return { absolute_url: absolute_url, seg_raw: seg_raw, sri: seg_raw.split('?')[0] };
}

// Finds the resource each ID entry of the nu list points to: it.row when found, it.why (the reason) when not. it.id is null for URLs.
// An entry that cannot be read as an address has only it.why, without it.id: the entry check refuses it (400-89), but stored rows and the X-M2M-RTU header (rt=2) can bring one.
// Used by both sending (resolve) and the check at subscription create and update (verify). Without an ID entry no query is made.
function locate(connection, nu_arr, callback) {
    var items = nu_arr.map(function (nu) {
        var ok = poa_util.parse_url(String(nu)) !== null;
        return { nu: nu, id: ok ? classify(String(nu)) : null, ri: null, row: null, why: ok ? null : '주소로 읽을 수 없다' };
    });
    var ids = items.filter(function (it) { return it.id; });
    if (ids.length === 0) { callback(items); return; }

    function fail_all(why) {
        ids.forEach(function (it) { it.why = why; });
        callback(items);
    }

    db_sql.get_ri_sri_in(connection, ids.map(function (it) { return it.id.sri; }), function (err, rows) {
        if (err) { fail_all('nu 해석 중 DB 오류'); return; }
        var map = {};
        (rows || []).forEach(function (r) { if (!(r.sri in map)) { map[r.sri] = r.ri; } });
        ids.forEach(function (it) {
            // Replace '/' + <first segment, query included> with the resolved ri.
            if (it.id.sri in map) {
                it.id.absolute_url = it.id.absolute_url.replace('/' + it.id.seg_raw, map[it.id.sri]);
            }
            it.ri = it.id.absolute_url.split('?')[0];
        });

        db_sql.select_resources_in(connection,
            ids.map(function (it) { return it.ri; }),
            ids.map(function (it) { return it.id.sri; }),
            function (err2, found) {
                if (err2) { fail_all('받을 리소스 조회 중 DB 오류'); return; }
                ids.forEach(function (it) {
                    for (var i = 0; i < found.length && !it.row; i++) { if (found[i].ri === it.ri) { it.row = found[i]; } }
                    for (var j = 0; j < found.length && !it.row; j++) { if (found[j].sri === it.id.sri) { it.row = found[j]; } }
                    if (!it.row) { it.why = '받을 리소스가 없다: ' + it.ri; }
                });
                callback(items);
            });
    });
}

/**
 * Checks the nu received by a subscription create or update: whether the resource each ID entry points to exists in this CSE. It is looked up by the
 * same rules as sending, so a nu that passes also resolves when a notification is sent.
 * URLs are not checked. An empty poa is fine: the AE may fill it later.
 *
 * When no resource has the address, sending also tries the sri of the first segment (Cae1/none goes to the poa of Cae1). The check needs the address itself to exist.
 *
 * @param callback    callback(ok), false when any is missing
 */
exports.verify = function (connection, nu_arr, callback) {
    locate(connection, nu_arr, function (items) {
        var bad = items.filter(function (it) { return it.id ? !(it.row && it.row.ri === it.ri) : it.why; });
        bad.forEach(function (it) { console.log('[sub] nu 를 받지 않는다 - nu=' + it.nu + ' (' + (it.why || '받을 리소스가 없다: ' + it.ri) + ')'); });
        callback(bad.length === 0);
    });
};

/**
 * @param connection  DB handle (unused when there is no ID entry)
 * @param nu_arr      the subscription's nu list
 * @param sub_ri      subscription ri for the log line
 * @param callback    callback(resolved): array of URL strings in the original order; IDs may expand or drop out
 */
exports.resolve = function (connection, nu_arr, sub_ri, callback) {
    function fail(it, why) {
        console.error('[noti] fail - sub=' + (sub_ri || '?') + ' nu=' + it.nu + ' (' + why + ')');
    }

    locate(connection, nu_arr, function (items) {
        var out = [];
        items.forEach(function (it) {
            if (it.why) { fail(it, it.why); return; }
            if (!it.id) { out.push(it.nu); return; }

            var poa_arr = poa_util.parse(it.row.poa, '[sgn_action] ' + it.ri);
            if (poa_arr === null || poa_arr.length === 0) { fail(it, '받을 리소스에 poa 가 없다: ' + it.ri); return; }

            poa_arr.forEach(function (p) {
                if (url.parse(p).protocol == null) { out.push('http://localhost:7579' + it.id.absolute_url); return; }
                out.push((p.charAt(p.length - 1) == '/') ? p.slice(0, -1) : p);
            });
        });
        callback(out);
    });
};
