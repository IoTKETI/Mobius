// Request address → target resource.
//
// get_target_url resolves the address (CSE-relative, SP-relative, absolute, unstructured, la, ol, fopt), reads the target row
// and keeps it in request.targetObject. get_ri_list_sri and update_route are called as globals by other modules (security,
// resource, fopt), so they are set on global when this file is required; app.js requires it at boot through routes.

// Hides the cin outside a container's mni/mbs; asked by the target lookup, la and ol
var cin_window = require('../cin_window');

// Reads the poa column safely as an array (parse) and reads request addresses without throwing (parse_url)
var poa_util = require('../poa');

var url = require('url');

var db_sql = require('../sql_action');
var responder = require('../responder');

exports.get_target_url = get_target_url;

/** sri list -> ri list: an entry that matches lookup.sri becomes that row's ri, otherwise it stays as is. Used by the acpi validation (resource.js) and group members (fopt.js). One query for the whole list; a substitution that actually happens is logged. */
global.get_ri_list_sri = function (request, sri_list, ri_list, count, callback) {
    var todo = sri_list.slice(count);
    if (todo.length === 0) {
        callback('200');
        return;
    }
    db_sql.get_ri_sri_in(request.db_connection, todo, (err, rows) => {
        if (err) {
            callback('500-1');
            return;
        }
        // With duplicate sri rows the first one wins.
        var map = Object.create(null);
        for (var i = 0; i < rows.length; i++) {
            if (!(rows[i].sri in map)) { map[rows[i].sri] = rows[i].ri; }
        }
        var resolved = 0;
        for (var j = 0; j < todo.length; j++) {
            var v = (todo[j] in map) ? map[todo[j]] : todo[j];
            if (v !== todo[j]) { resolved++; }
            ri_list[count + j] = v;
        }
        rows = null;
        if (resolved > 0) {
            console.log('[get_ri_list_sri] sri→ri 치환 ' + resolved + '/' + todo.length + ' — ' + request.method + ' ' + request.url);
        }
        callback('200');
    });
};

global.update_route = function (connection, cse_poa, callback) {
    db_sql.select_csr_like(connection, usecsebase, (err, results_csr) => {
        if (!err) {
            for (var i = 0; i < results_csr.length; i++) {
                // csr.poa may hold broken JSON (truncated by a non-strict sql_mode); one broken row must not lose the routes of the other CSEs, and a throw here (inside a DB callback) would kill the worker. Skip it.
                var poa_arr = poa_util.parse(results_csr[i].poa, '[update_route] ' + results_csr[i].ri);
                if (poa_arr === null) {
                    continue;
                }
                for (var j = 0; j < poa_arr.length; j++) {
                    if (url.parse(poa_arr[j]).protocol == 'http:' || url.parse(poa_arr[j]).protocol == 'https:') {
                        cse_poa[results_csr[i].ri.split('/')[2]] = poa_arr[j];
                    }
                }
            }
            results_csr = null;
            callback('200');
        }
        else {
            callback('500-1');
        }
    });
};

function check_resource_from_url(connection, ri, sri, sub_col, callback) {
    db_sql.select_target(connection, ri, sri, sub_col, (err, results, has_sub) => {
        if (err) {
            callback(null, 500);
        }
        else if (results.length === 0) {
            callback(null, 404);
        }
        else if (!Object.prototype.hasOwnProperty.call(responder.typeRsrc, String(results[0].ty))) {
            // A row exists in lookup but its type is not handled by this CSE (a leftover row of a removed type such as req/ty=17): answered as unsupported (501 here, 405-3 at the caller) instead of a broken query.
            console.log('[check_resource_from_url] 지원하지 않는 타입의 행: ty=' +
                        results[0].ty + ' ' + ri);
            callback(null, 501);
        }
        else {
            // A cin outside the container's limits (mni, mbs) does not exist for clients: a create hides it instead of deleting it (mobius/cin_window.js). Asked only for a cin, with one read of the parent cnt by primary key.
            cin_window.target_hidden(connection, results[0], (herr, is_hidden) => {
                if (herr) {
                    callback(null, 500);
                }
                else if (is_hidden) {
                    callback(null, 404);
                }
                else {
                    // Not cached: the object returned here belongs to this request only; the caller's makeObject modifies it in place.
                    callback(results[0], 200, has_sub);
                }
            });
        }
    });
}

function get_resource_from_url(connection, ri, sri, option, sub_col, callback) {
    var targetObject = {};

    check_resource_from_url(connection, ri, sri, sub_col, (result, code, has_sub) => {
        if(code === 200) {
            var ty = result.ty;
            targetObject[responder.typeRsrc[ty]] = result;
            var rootnm = Object.keys(targetObject)[0];
            makeObject(targetObject[rootnm]);

            if (option == '/latest') {
                var latestObj = [];
                // cin outside the limits are hidden (mobius/cin_window.js); when the newest one is hidden (mni 0, for example) there is none
                cin_window.select_latest(connection, targetObject[rootnm], latestObj, (code) => {
                    if (code === '200') {
                        if (latestObj.length == 1) {

                            // The JSON round trip strips the driver's row prototype (RowDataPacket on MySQL); the object is re-wrapped and sent as the response, so it must be a plain object.
                            latestObj[0] = JSON.parse(JSON.stringify(latestObj[0]));

                            targetObject = {};
                            targetObject[responder.typeRsrc[latestObj[0].ty]] = latestObj[0];
                            makeObject(targetObject[Object.keys(targetObject)[0]]);

                            callback(targetObject);
                        }
                        else {
                            callback(null, 404);
                            return '0';
                        }
                    }
                    else {
                        callback(null, 500);
                        return '0';
                    }
                });
            }
            else if (option == '/oldest') {
                var oldestObj = [];
                // For a container over its limits, the oldest cin after the hidden ones (mobius/cin_window.js)
                cin_window.select_oldest(connection, targetObject[rootnm], oldestObj, (code) => {
                    if (code === '200') {
                        if (oldestObj.length == 1) {
                            targetObject = {};
                            targetObject[responder.typeRsrc[oldestObj[0].ty]] = oldestObj[0];
                            makeObject(targetObject[Object.keys(targetObject)[0]]);
                            callback(targetObject);
                        }
                        else {
                            callback(null, 404);
                            return '0';
                        }
                    }
                    else {
                        callback(null, 500);
                        return '0';
                    }
                });
            }
            else if (option == '/fopt') {
                callback(targetObject, 200);
            }
            else {
                callback(targetObject, 200, has_sub);
            }
        }
        else {
            callback(result, code);
        }
    });
}

function get_target_url(request, callback) {
    request.url = request.url.replace('%23', '#'); // convert '%23' to '#' of url
    var whole = poa_util.parse_url(request.url); // null when it cannot be read: url.parse throws on '//a@[abc'
    request.hash = whole && whole.hash;

    var absolute_url = request.url.replace('\/_\/', '\/\/').split('#')[0];
    absolute_url = absolute_url.replace(usespid, '/~');
    absolute_url = absolute_url.replace(/\/~\/[^\/]+\/?/, '/');
    // '-' in place of the CSEBase name in a structured address (TS-0001 table 7.2-1): replaced only when the first segment is exactly '-'.
    absolute_url = absolute_url.replace(/^\/-(?=\/|\?|$)/, '/' + usecsebase);
    var absolute_url_arr = absolute_url.split('/');

    // GET/DELETE have no body, so this is the only place that sets pc for them.
    // POST/PUT already parsed it in check_resource_supported and must not be overwritten (it would be parsed twice).
    if (!request.bodyParsed) {
        request.pc = {};
    }

    // An address without a path has nothing to find: '*' (no slash), 'http://%23', '//a@b' (a host only, so pathname is null),
    // '//a@[abc' (unreadable). Without this check, reading the first segment below or the pathname in the 404 branch would throw inside a DB callback,
    // and a single unauthenticated request would end the worker.
    var parsed = poa_util.parse_url(absolute_url);
    var pathname = (parsed && parsed.pathname) || '';
    if (pathname.indexOf('/') < 0) {
        callback('404-3');
        return;
    }

    request.option = '';
    // A structured address (first segment is the CSEBase name) is looked up by ri (the primary key) only. Only an unstructured address (/~/<cseid>/<id> folded to /<id>) uses the second segment as sri.
    var head = absolute_url_arr[1].split('?')[0];
    request.sri = (head === usecsebase) ? null : head;
    // Virtual resources (la, latest, ol, oldest, fopt) are matched on the last segment without its query, so 'la?rcn=1' and 'fopt?rt=2' match too. Each branch below computes ri from absolute_url without the query.
    var last = absolute_url_arr[absolute_url_arr.length - 1].split('?')[0];
    // fanOutPoint is looked for first, anywhere in the path: <group>/fopt/<relative path> (TS-0001 10.2.7.6). The group is what comes before the 'fopt' segment; fanout.member_suffix appends the rest (relative path and query) to each member. So /g/fopt/la is the la of each member, not of the group, and the members do the method check (405) for la and ol. It is matched as a segment, not as text, so a resource whose name starts with fopt is not cut.
    var path_arr = absolute_url.split('?')[0].split('/');
    var fopt_at = path_arr.indexOf('fopt', 1);
    if (fopt_at > 0) {
        request.ri = path_arr.slice(0, fopt_at).join('/');
        request.option = '/fopt';
    }
    else if (last == 'la') {
        if (request.method.toLowerCase() == 'get' || request.method.toLowerCase() == 'delete') {
            request.ri = absolute_url.split('?')[0];
            request.ri = request.ri.substr(0, request.ri.length-3);
            request.option = '/latest';
        }
        else {
            // Without the return the flow would continue into get_resource_from_url and the callback would run twice.
            callback('405-13');
            return;
        }
    }
    else if (last == 'latest') {
        if (request.method.toLowerCase() == 'get' || request.method.toLowerCase() == 'delete') {
            request.ri = absolute_url.split('?')[0];
            request.ri = request.ri.substr(0, request.ri.length-7);
            request.option = '/latest';
        }
        else {
            // Without the return the flow would continue into get_resource_from_url and the callback would run twice.
            callback('405-13');
            return;
        }
    }
    else if (last == 'ol') {
        if (request.method.toLowerCase() == 'get' || request.method.toLowerCase() == 'delete') {
            request.ri = absolute_url.split('?')[0];
            request.ri = request.ri.substr(0, request.ri.length-3);
            request.option = '/oldest';
        }
        else {
            // return is required for the same reason (a duplicate callback kills the worker)
            callback('405-14');
            return;
        }
    }
    else if (last == 'oldest') {
        if (request.method.toLowerCase() == 'get' || request.method.toLowerCase() == 'delete') {
            request.ri = absolute_url.split('?')[0];
            request.ri = request.ri.substr(0, request.ri.length-7);
            request.option = '/oldest';
        }
        else {
            // return is required for the same reason (a duplicate callback kills the worker)
            callback('405-14');
            return;
        }
    }
    else {
        request.ri = absolute_url.split('?')[0];
        request.option = '';
    }

    request.absolute_url = absolute_url;
    absolute_url = null;
    // For a write, the target query also tells whether the row whose subscribers are notified has a subscription: the target itself (ri) for create and update, its parent (pi) for delete, the same rows sgn.check asks about. /la, /ol and /fopt replace the target row, so it is not asked there. The result is kept in request.target_has_sub; sgn.check skips the sub query and the connection lease only when it is false.
    var sub_col = null;
    if (request.option === '') {
        var write_method = request.method.toLowerCase();
        sub_col = (write_method === 'post' || write_method === 'put') ? 'ri' : (write_method === 'delete') ? 'pi' : null;
    }

    get_resource_from_url(request.db_connection, request.ri, request.sri, request.option, sub_col, (targetObject, status, has_sub) => {
        request.target_has_sub = has_sub;
        if (status == 404) {
            if (pathname.split('/')[1] == usecsebase) {
                callback('404-1');
            }
            else {
                callback('301-1');
            }
        }
        else if (status == 500) {
            callback('500-1');
        }
        else if (status == 501) {
            // A row of a type this CSE does not handle; see check_resource_from_url.
            callback('405-3');
        }
        else {
            if (targetObject) {
                request.targetObject = JSON.parse(JSON.stringify(targetObject));
                targetObject = null;

                callback('200');
            }
            else {
                callback('404-1');
            }
        }
    });
}
