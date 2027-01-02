/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * @file
 * @copyright KETI Korea 2018, KETI
 * @author Il Yeup Ahn [iyahn@keti.re.kr]
 */

var log_safe = require('./log_safe');
var name_limits = require('./name_limits');
var short_ri = require('./short_ri');
var url = require('url');
var http = require('http');
var https = require('https');
var moment = require('moment');
var fs = require('fs');

var sgn = require('./sgn');
var responder = require('./responder');
var csr = require('./csr');
var cnt = require('./cnt');
var cin = require('./cin');
var ae = require('./ae');
var sub = require('./sub');
var smd = require('./smd');
var lcp = require('./lcp');
var mms = require('./mms');
var acp = require('./acp');
var grp = require('./grp');
var nod = require('./nod');
var mgo = require('./mgo');
var fcnt = require('./fcnt');

var security = require('./security');
var acp_observe = require('./acp_observe');
var acp_filter = require('./acp_filter');
// DB facade.
var db = require('./db');
var db_facade = db;
var db_sql = require('./sql_action');
var db_errors = require('./db/errors');
var shape = require('./shape');
var con_value = require('./con_value');   // restores cin con to its stored type (makeObject)
var cin_window = require('./cin_window');   // hides cin outside the limits (mni, mbs) and stores the hiding boundary when a cin is deleted

var defaults = require('./defaults');
var et_rules = require('./et_rules');
var modified_attrs = require('./modified_attrs');
var sub_enc = require('./sub_enc');
var nu_resolve = require('./nu_resolve');   // nu check of a subscription (update)
var child_types = require('./child_types');
var attr_defaults = require('./attr_defaults');
var rid = require('./rid');
var type_writers = require('./type_writers');   // per-type write tables for create and update

var _this = this;

// search_action walks this list and queries the table of each type; every entry costs one query per discovery.
global.ty_list = ['1', '2', '3', '4', '5', '9', '10', '13', '14', '16', '23', '24', '28', '46', '91', '92', '93', '94', '95', '96', '97', '98'];

var create_np_attr_list = {};
create_np_attr_list.acp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.csr = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.ae = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'aei'];
// li (locationID) is NP for create and update in Release 3; a location policy fills it.
create_np_attr_list.cnt = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cni', 'cbs', 'li'];
create_np_attr_list.cin = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cs'];
create_np_attr_list.sub = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.lcp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'loi', 'lost'];
create_np_attr_list.grp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnm', 'mtv', 'ssi'];
create_np_attr_list.nod = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.smd = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'soe'];
// asd and sst cannot be sent at creation (Release 3, TS-0004 7.4.56); the session peer sets them by an update.
create_np_attr_list.mms =['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'asd', 'sst'];

create_np_attr_list.fwr = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'uds'];
create_np_attr_list.bat = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.dvi = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.dvc = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.rbo = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];

create_np_attr_list.fcnt = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_dooLk'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_bat'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_tempe'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_binSh'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_fauDn'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_colSn'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_color'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list['hd_brigs'] = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];

// The attribute lists per type live in mobius/attr_lists.js, which sets the globals.
var attr_lists = require('./attr_lists');

exports.t_isr = function (id, param1, param2, param3) {
    console.log(id, param1, param2, param3);
};

exports.set_rootnm = function (request, ty) {
    request.rootnm = responder.typeRsrc[ty];
};

exports.remove_no_value = function (request, resource_Obj) {
    var rootnm = request.rootnm;

    for (var index in resource_Obj[rootnm]) {
        if (Object.prototype.hasOwnProperty.call(resource_Obj[rootnm], index)) {
            if (request.hash) {
                if (request.hash.split('#')[1] == index) {

                }
                else {
                    delete resource_Obj[rootnm][index];
                }
            }
            else {
                // cin con is returned with the type it was sent with (mobius/con_value.js). It is mandatory, so '' is a value and is kept.
                if (index === 'con') {
                }
                else if (typeof resource_Obj[rootnm][index] === 'boolean') {
                    resource_Obj[rootnm][index] = resource_Obj[rootnm][index].toString();
                }
                else if (typeof resource_Obj[rootnm][index] === 'string') {
                    if (resource_Obj[rootnm][index] === '' && index == 'pi') {
                        resource_Obj[rootnm][index] = null;
                    }
                    // Whether to remove it is decided by the responder rule alone: '' and '[]' of a mandatory attribute are values and stay (cin con:""). typeCheckAction uses the same rule before the response.
                    else if (responder.is_no_value(shape.root_key(rootnm, resource_Obj[rootnm]), index, resource_Obj[rootnm][index])) {
                        delete resource_Obj[rootnm][index];
                    }
                }
                else if (typeof resource_Obj[rootnm][index] === 'number') {
                    resource_Obj[rootnm][index] = resource_Obj[rootnm][index].toString();
                }
                else {
                }
            }
        }
    }
};

global.make_cse_relative = function (resource_Obj) {
    for (var index in resource_Obj) {
        if (Object.prototype.hasOwnProperty.call(resource_Obj, index)) {
            resource_Obj[index] = resource_Obj[index].replace('/', '');
        }
    }
};

global.make_internal_ri = function (resource_Obj) {
    for (var index in resource_Obj) {
        if (Object.prototype.hasOwnProperty.call(resource_Obj, index)) {
            // Non-strings are left alone; the value then matches nothing in the later whereIn and is treated as an unknown ACP.
            if (typeof resource_Obj[index] !== 'string') { continue; }

            if (resource_Obj[index].split(usespid + usecseid + '/')[0] == '') { // absolute relative
                resource_Obj[index] = resource_Obj[index].replace(usespid + usecseid + '/', '/');
            }
            else if (resource_Obj[index].split(usecseid + '/' + usecsebase + '/')[0] == '') { // sp relative
                resource_Obj[index] = resource_Obj[index].replace(usecseid + '/', '/');
            }
            else if (resource_Obj[index].split(usecsebase)[0] == '') { // cse relative
                resource_Obj[index] = '/' + resource_Obj[index];
            }
        }
    }
};

// Unsupported types are rejected here: the insert_* functions below run insert_lookup first, so letting them through would leave an orphan lookup row when the body insert fails. The list belongs to the adapter.
function check_db_support(ty) {
    // A backend without restriction (MySQL) returns null and passes. This gate answers 501, so it must be fail-open; supportedResourceTypes() never throws (db/index.js).
    var allowed = db_facade.supportedResourceTypes();
    if (allowed === null) {
        return true;
    }
    return allowed.indexOf(String(ty)) >= 0;
}

// The AE-ID is already registered: 4117 (403-7). When the rn is the same, the name conflict (4105, 409-5) comes first: the AE-ID check is added to the name check of Recv-6.4 (TS-0004 7.4.5.2.1), and a client that registers again under the same rn expects 4105.
//
// The constraint the driver reports cannot tell them apart (MySQL reports the PRIMARY of lookup first, SQLite the UNIQUE of lookup.sri), so the ri is looked up once, by primary key and only for a failed registration. insert_ae removes its own lookup row before calling this, so an ri found here belongs to another resource.
function ae_duplicate_code(connection, ri, callback) {
    db_sql.select_ri_lookup(connection, ri, function (err, rows) {
        if (!err && rows && rows.length > 0) {
            callback('409-5');
        }
        else {
            callback('403-7');
        }
    });
}

function create_action(request, callback) {
    var rootnm = request.rootnm;
    var ty = request.ty;
    var resource_Obj = request.resourceObj;

    if (!check_db_support(ty)) {
        // The log does not name a backend: the gate fires because the adapter declares a support list, not because of a particular backend.
        console.log('[create_action] ty=' + ty + ' is not supported by this backend');
        callback('501-2');
        return;
    }

    // The creator (cr = X-M2M-Origin) goes into the cr column, varchar(45) in every table; a longer one is rejected (mobius/name_limits.js). Checked just before writing, so it covers every builder that fills cr.
    var too_long_cr = name_limits.check_creator(resource_Obj[rootnm].cr);
    if (too_long_cr) {
        callback(too_long_cr);
        return;
    }

    // The writes go in one transaction. Each branch sets write(conn, done) and the transaction is opened once below. The lookup row and the type table row (for cnt and cin also the parent's st and counters) land together or not at all. Both backends run a real BEGIN/COMMIT (SQLite puts a gate on its connection; header of db/sqlite.js).
    // Every failure inside is passed up: on a deadlock MySQL has already rolled back the whole transaction, so committing anyway would answer 201 for rows that are gone. A failed parent st update is therefore 500-4 too.
    // A function called inside that opens its own transaction runs as body only (the facade's nesting).
    // A branch that writes nothing (unknown type) answers without opening a transaction.
    var obj = resource_Obj[rootnm];
    // The per-type write is picked from the table (mobius/type_writers.js). A branch that writes nothing (unknown type, mgd, moduleclass) gives a reason code.
    var write = type_writers.create_write(request, obj, rootnm);
    if (typeof write === 'string') {
        callback(write);
        return;
    }

    db_facade.transaction(request.db_connection, write, function (err, results) {
        if (!err) {
            callback('200');
            return;
        }
        if (db_errors.isDuplicateKey(results)) {
            // An AE's sri is its aei, so the sri UNIQUE index (019) may reject it before ae.aei. The lookup that decides the result code runs outside the transaction, after the rollback.
            if (ty == '2' && (db_errors.isAeiDuplicate(results) || db_errors.isSriDuplicate(results))) {
                ae_duplicate_code(request.db_connection, obj.ri, callback);
                return;
            }
            callback('409-5');
            return;
        }
        console.log('[create_action] create resource error ======== ' + (results && results.code));
        callback('500-4');
    });
}


function build_resource(request, callback) {
    var body_Obj = request.pc;
    var rootnm = request.rootnm;
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    if (body_Obj[rootnm]['rn'] == 'latest' || body_Obj[rootnm]['rn'] == 'oldest' || body_Obj[rootnm]['rn'] == 'ol' || body_Obj[rootnm]['rn'] == 'la') {
        callback('405-16');   // reserved rn: OPERATION_NOT_ALLOWED (4005)
        return;
    }

    // rid.next_rn adds a worker tag and a sequence number to the timestamp so concurrent creates in the same millisecond do not collide on rn (which becomes the primary key).
    resource_Obj[rootnm].rn = rid.next_rn(request.ty);
    if (request.nm != null && request.nm != '') {
        resource_Obj[rootnm].rn = request.nm;
    }
    if (body_Obj[rootnm]['rn'] != null && body_Obj[rootnm]['rn'] != '') {
        resource_Obj[rootnm].rn = body_Obj[rootnm]['rn'];
    }

    if(91 <= parseInt(request.ty, 10) && parseInt(request.ty, 10) <= 98) {
        resource_Obj[rootnm].ty = '28';
    }
    else {
        resource_Obj[rootnm].ty = request.ty;
    }
    resource_Obj[rootnm].pi = url.parse(request.to).pathname;
    resource_Obj[rootnm].ri = resource_Obj[rootnm].pi + '/' + resource_Obj[rootnm].rn;
    // Names and paths over the schema width are rejected with 400 here instead of a MySQL 'Data too long' 500.
    var too_long = name_limits.check(resource_Obj[rootnm].rn, resource_Obj[rootnm].ri);
    if (too_long) {
        callback(too_long);
        return;
    }
    resource_Obj[rootnm].ct = moment().utc().format('YYYYMMDDTHHmmss');
    resource_Obj[rootnm].lt = resource_Obj[rootnm].ct;
    resource_Obj[rootnm].st = 0;
    // Without an explicit et the resource effectively never expires (mobius/defaults.js).
    resource_Obj[rootnm].et = defaults.DEFAULT_ET;
    if (request.ty == '3') {
        resource_Obj[rootnm].mni = '3153600000';
    }

    if (request.ty == '4') {
        resource_Obj[rootnm].cs = '0';
        resource_Obj[rootnm].cnf = '';
    }

    if (ty_list.includes(request.ty.toString())) {
        // Types in ty_list without an attribute table (cb(5), mgo(13)) are rejected here; otherwise create_np_attr_list[rootnm] would be undefined and .includes would throw inside a DB callback. mgo is abstract; only its concrete types (fwr/bat/dvi/dvc/rbo) have tables.
        if (!Object.prototype.hasOwnProperty.call(create_np_attr_list, rootnm)) {
            console.log('[build_resource] 속성표가 없는 리소스 이름이다: ' + rootnm + ' (ty=' + request.ty + ')');
            callback('405-15');
            return;
        }

        var mandatory_check_count = 0;

        // check Not_Present and check Option and check Mandatory
        for (var attr in body_Obj[rootnm]) {
            if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], attr)) {
                if (create_np_attr_list[rootnm].includes(attr)) {
                    callback('400-22');
                    return;
                }
                // Attributes stored in the columns migration 024 adds; without that migration the columns do not exist (attr_lists.R3_COLUMNS)
                else if (attr_lists.r3_unavailable(rootnm, attr)) {
                    callback('400-25');
                    return;
                }
                else {
                    if (create_opt_attr_list[rootnm].includes(attr)) {
                    }
                    else {
                        if (create_m_attr_list[rootnm].includes(attr)) {
                            // null is not a value: a mandatory attribute sent as null counts as not sent.
                            if (body_Obj[rootnm][attr] == null) {
                                callback('400-26');
                                return;
                            }
                            if(attr === 'pvs') {
                                if(Object.prototype.hasOwnProperty.call(body_Obj[rootnm][attr], 'acr')) {
                                    if(body_Obj[rootnm][attr].acr.length == 0) {
                                        callback('400-23');
                                        return;
                                    }
                                }
                                else {
                                    callback('400-23');
                                    return;
                                }
                            }
                            else if(attr === 'nu') {
                                if(body_Obj[rootnm][attr].length == 0) {
                                    callback('400-24');
                                    return;
                                }
                            }
                            resource_Obj[rootnm][attr] = body_Obj[rootnm][attr];
                            mandatory_check_count += 1;
                        }
                        else {
                            callback('400-25');
                            return;
                        }
                    }
                }
            }
        }

        if(mandatory_check_count < create_m_attr_list[rootnm].length) {
            callback('400-26');
            return;
        }
    }
    else {
        callback('405-5');
        return;
    }

    resource_Obj[rootnm].acpi = (body_Obj[rootnm].acpi) ? body_Obj[rootnm].acpi : attr_defaults.of(rootnm, 'acpi');
    // et: a past time or a wrong format is rejected, otherwise the value sent (or the default) is used. The et of the parent is not considered (mobius/et_rules.js).
    var et_got = et_rules.for_create(body_Obj[rootnm].et, et_rules.now());
    if (et_got.code) {
        callback(et_got.code);
        return;
    }
    resource_Obj[rootnm].et = et_got.et;
    resource_Obj[rootnm].lbl = (body_Obj[rootnm].lbl) ? body_Obj[rootnm].lbl : attr_defaults.of(rootnm, 'lbl');
    resource_Obj[rootnm].at = (body_Obj[rootnm].at) ? body_Obj[rootnm].at : attr_defaults.of(rootnm, 'at');
    resource_Obj[rootnm].aa = (body_Obj[rootnm].aa) ? body_Obj[rootnm].aa : attr_defaults.of(rootnm, 'aa');

    // Of the Release 3 attributes only those sent are copied: they are stored and returned only and have no default. For the others the SQL leaves the column out, it stays NULL, and the response omits it.
    (attr_lists.R3_COLUMNS[rootnm] || []).forEach(function (a) {
        if (body_Obj[rootnm][a] != null) {
            resource_Obj[rootnm][a] = body_Obj[rootnm][a];
        }
    });

    switch (request.ty) {
        case '1':
            acp.build_acp(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '2':
            ae.build_ae(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '3':
            cnt.build_cnt(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '4':
            cin.build_cin(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '9':
            grp.build_grp(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '10':
            lcp.build_lcp(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '13':
            mgo.build_mgo(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '98':
        case '97':
        case '96':
        case '95':
        case '94':
        case '93':
        case '92':
        case '91':
        case '28':
            fcnt.build_fcnt(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '14':
            nod.build_nod(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '16':
            csr.build_csr(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '23':
            sub.build_sub(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '24':
            smd.build_smd(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '46':
            mms.build_mms(request, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        default: {
            callback('405-15');
            return;
        }
    }
}

exports.create = function (request, callback) {
    var rootnm = request.rootnm;

    // The gate is here: create_action has the same check, but the type-specific builder under build_resource touches the DB first (build_grp -> update_route -> select_csr_like), and on a backend without that table the failure would surface as 500 instead of 501.
    if (!check_db_support(request.ty)) {
        console.log('[create] ty=' + request.ty + ' is not supported by this backend');
        callback('501-2');
        return;
    }

    // rcn 9 (modified attributes) compares with the requested values, so a copy is taken before acpi normalisation and the builder change the body
    var requested = (request.query && request.query.rcn == 9) ? modified_attrs.snapshot(request.pc[rootnm]) : null;

    // Only requests that actually send acpi are validated; without acpi no query is made.
    var body = request.pc && request.pc[rootnm] ? request.pc[rootnm] : {};
    if (!Object.prototype.hasOwnProperty.call(body, 'acpi')) {
        build_and_create();
        return;
    }
    validate_acpi(request, body.acpi, function (code, normalized) {
        if (code) {
            callback(code);
            return;
        }
        // Replace with the normalised value; build_resource uses it as is.
        body.acpi = normalized;
        build_and_create();
    });

    function build_and_create() {
    build_resource(request, function (code) {
        if(code === '200') {
            var resource_Obj = request.resourceObj;

            resource_Obj[rootnm].spi = request.targetObject[Object.keys(request.targetObject)[0]].sri;
            // Short ids come from short_ri, which is unique across workers.
            resource_Obj[rootnm].sri = short_ri.generate(request.ty + '-');

            if(resource_Obj[rootnm].ty == 2) {
                resource_Obj[rootnm].sri = resource_Obj[rootnm].aei;
            }

            create_action(request, (code) => {
                if(code === '200') {
                    var made = request.resourceObj[rootnm];
                    // Recorded while the connection is alive; it is released after the response.
                    record_acp_change(request, 'acp_create', null,
                        request.ty == '1' ? { pv: made.pv, pvs: made.pvs } : null,
                        made.ri, request.ty, made.cr, function () {
                    record_acp_change(request, 'acpi_set', [], acpi_of(made),
                        made.ri, request.ty, made.cr, function () {
                    after_audit();
                    });
                    });
                    return;
                }
                else {
                    callback(code);
                }

                function after_audit() {
                    _this.remove_no_value(request, request.resourceObj);

                    // Creating a subscription (23) is a child creation too; sub_source leaves out the new subscription itself
                    sgn.check(request, request.resourceObj[rootnm], 3, function (code) {

                    });

                    // Address of the created resource; the HTTP binding sends it as Content-Location (out_headers in mobius/http/settle.js).
                    // Set only when blocking (rt=3); it is not part of the rt=2 result notification (m2m:rsp).
                    var location = (request.query.rt == 3) ? request.resourceObj[rootnm].ri.replace('/', '') : undefined;


                    {
                        if (request.query.rcn == 2) { // hierarchical address
                            request.rootnm = 'uri';
                            var resource_Obj = {};
                            resource_Obj.uri = {};
                            resource_Obj.uri = request.resourceObj[rootnm].ri;
                            resource_Obj.uri = resource_Obj.uri.replace('/', ''); // make cse relative uri
                            request.resourceObj = resource_Obj;

                            // rcn=2: a single uri; single shape. The result goes up as an argument.
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: 'uri', body: request.resourceObj, location: location });
                        }
                        else if (request.query.rcn == 3) { // hierarchical address and attributes
                            request.rootnm = rootnm;
                            request.resourceObj.rce = {};
                            request.resourceObj.rce.uri = request.resourceObj[rootnm].ri;
                            request.resourceObj.rce.uri = request.resourceObj.rce.uri.replace('/', ''); // make cse relative uri
                            request.resourceObj.rce[rootnm] = request.resourceObj[rootnm];
                            delete request.resourceObj[rootnm];

                            // rcn=3: rce shape.
                            callback(null, { rsc: 'CREATED', shape: 'rce', rootnm: rootnm, body: request.resourceObj, location: location });
                        }
                        else if (request.query.rcn == 9) { // modified attributes: only what the CSE added or set differently from the request
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: rootnm, body: request.resourceObj,
                                keep: modified_attrs.keys(request.resourceObj[rootnm], requested, null), location: location });
                        }
                        else {
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: rootnm, body: request.resourceObj, location: location });
                        }
                    }
                }
            });
        }
        else {
            callback(code);
        }
    });
    }
};

// Normalises the discovery request parameters. No DB access: search_lookup fetches the descendants with one recursive CTE, so no parent pre-scan is needed.
function presearch_action(request, pi_list, found_parent_list, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(resource_Obj)[0];

    // The cty filter is rejected before the DB is touched: it compares against cin.cnf, which holds only what clients sent (mostly empty) and has no index, so the answer would be wrong and slow. sza / szb are accepted: cs is filled by the server, so the answer is correct (and lookup.cs avoids the join since migration 012).
    if (request.query.cty != null) {
        callback('400-65');
        return;
    }

    // Content-based discovery (cfs, cfq) is not implemented and answers NOT_IMPLEMENTED, as the standard asks (TS-0004 7.3.3.17.13.2).
    if (request.query.cfs != null || request.query.cfq != null) {
        callback('501-6');
        return;
    }

    request.query.cni = '0';

    // ty=2 (AE) lives directly under the CSE; no need to go deeper.
    if (request.query.ty == '2') {
        request.query.lvl = '1';
    }

    // la means 'the latest N CINs of this container': ty=4 and lvl=1 are fixed so the query is 'one parent + fixed type' and the index gives the order. On a non-container target this naturally yields 0 rows.
    if (request.query.la != null) {
        request.query.ty = '4';
        request.query.lvl = '1';
        if (resource_Obj[rootnm].ty == '3') {
            request.query.cni = parseInt(resource_Obj[rootnm].cni, 10);
        }
    }

    if (request.query.lim != null) {
        if (request.query.lim > max_lim) {
            request.query.lim = max_lim;
        }
    }
    else {
        request.query.lim = max_lim;
    }

    callback('200');
}

function search_action(request, seq, resource_Obj, ri_list, strObj, presearch_Obj, callback) {
    if (ty_list.length <= seq) {
        callback('1', strObj);
        return '0';
    }

    var finding_Obj = [];
    var tbl = ty_list[seq];

    if (request.query.ty != null) {
        tbl = request.query.ty;
        seq = ty_list.length;
    }

    db_sql.select_in_ri_list(request.db_connection, responder.typeRsrc[tbl], ri_list, 0, finding_Obj, 0, function (err, search_Obj) {
        if (!err) {
            if (search_Obj.length >= 1) {

                if (strObj.length > 1) {
                    strObj += ',';
                }
                for (var i = 0; i < search_Obj.length; i++) {
                    strObj += ('\"' + search_Obj[i].ri + '\": ' + JSON.stringify(search_Obj[i]));
                    if (i < search_Obj.length - 1) {
                        strObj += ',';
                    }
                }
            }

            if (++seq >= ty_list.length) {
                callback('1', strObj);
                return '0';
            }
            else {
                search_action(request, seq, resource_Obj, ri_list, strObj, presearch_Obj, function (rsc, strObj) {
                    callback(rsc, strObj);
                    return '0';
                });
            }
        }
        else {
            callback('1', strObj);
            return '0';
        }
    });
}

// Reads ae csz as a list. Up to version 3.1.3 it was stored differently: MySQL kept the first entry as plain text ('application/json') and SQLite kept '[object Object]'. Such rows can exist in any installation, so they are handled here instead of by a migration: plain text or a JSON string becomes a one-entry list, and '[object Object]' (the value was lost) an empty list. The next PUT rewrites it as a JSON list. Nothing is logged, since the shape is recoverable.
var CSZ_LOST = '[object Object]';
function read_csz(raw) {
    if (raw == null || raw === '' || raw === CSZ_LOST) {
        return [];
    }
    var parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (e) {
        return [raw];
    }
    if (Array.isArray(parsed)) {
        return parsed;
    }
    if (typeof parsed === 'string') {
        return (parsed === CSZ_LOST) ? [] : [parsed];
    }
    return [raw];
}

var R3_JSON_ATTRS = ['daci', 'scp', 'dcse', 'adri', 'apri', 'airi', 'hael', 'hsl', 'esi', 'ape', 'spty', 'nar', 'conr', 'gta'];

// Mark on a row makeObject has already converted; the same row given again is left alone. A parsed gta (anyType) can itself be a string ("123"), and parsing it again would make it a number. The mark is a non-enumerable Symbol, so for-in, Object.keys and JSON do not see it (a JSON copy loses it; do not run makeObject on a copy).
var MADE = Symbol('makeObject');

global.makeObject = function (obj) {
    if(getType(obj) == 'object') {
        if (obj[MADE]) {
            return;
        }
        Object.defineProperty(obj, MADE, { value: true });
        // cin con: restored to the type recorded when it was stored (con_type). Old rows without a record are read as before (JSON-shaped text becomes an object). con_type is a storage marker and is removed here, since rows are read with select * (mobius/con_value.js).
        if (Object.prototype.hasOwnProperty.call(obj, 'con')) {
            obj.con = con_value.decode(obj.con, obj.con_type);
        }
        delete obj.con_type;
        for(var attr in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, attr)) {
                if((getType(obj[attr]) == 'object' || getType(obj[attr]) == 'array')) {
                }
                else {
                    if (attr == 'csz') {
                        obj.csz = read_csz(obj.csz);
                    }
                    else if (attr == 'aa' || attr == 'at' || attr == 'lbl' || attr == 'srt' || attr == 'nu' || attr == 'acpi' || attr == 'poa' || attr == 'enc'
                        || attr == 'bn' || attr == 'pv' || attr == 'pvs' || attr == 'mid' || attr == 'uds' || attr == 'cas' || attr == 'macp'
                        || attr == 'rels' || attr == 'srv' || attr == 'mi' || attr == 'osd' || attr == 'asd') {
                        try {
                            if((obj[attr] == null) || (obj[attr] == '')) {
                                obj[attr] = '[]';
                            }

                            obj[attr] = JSON.parse(obj[attr]);
                        }
                        catch (e) {
                            console.log(e.message);
                        }
                    }
                    // Release 3 list and complex attributes (024) are stored as JSON, gta (anyType) too. NULL stays NULL: an update passes the row it read (targetObject) back to SQL, so turning NULL into an empty list would change attributes that were not sent. Both are left out of responses.
                    else if (R3_JSON_ATTRS.indexOf(attr) !== -1) {
                        if (obj[attr] !== null && obj[attr] !== undefined) {
                            try {
                                obj[attr] = JSON.parse(obj[attr] === '' ? '[]' : obj[attr]);
                            }
                            catch (e) {
                                console.log(e.message);
                            }
                        }
                    }
                    // sub rl (rateLimit) is stored as JSON (sql/create.js, sql/update.js). A row without it is empty and stays so: an update writes
                    // the row it read back as it is. A value that does not parse ("[object Object]" left by an older PUT) is kept too.
                    else if (attr == 'rl') {
                        if (obj.rl) {
                            try {
                                var rl = JSON.parse(obj.rl);
                                if (rl && typeof rl === 'object') { obj.rl = rl; }
                            }
                            catch (e) {
                            }
                        }
                    }
                    else if (attr == 'trqp') {
                        var trqp_type = getType(obj.trqp);
                        if (trqp_type === 'object' || trqp_type === 'array' || trqp_type === 'string_object') {
                            try {
                                obj.trqp = JSON.parse(obj.trqp);
                            }
                            catch (e) {
                            }
                        }
                    }
                }
            }
        }
    }
};

function get_resource(request, callback) {
    var rootnm = request.rootnm;
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    callback('1', resource_Obj);
}

function search_resource(request, callback) {
    var rootnm = 'agr';
    request.rootnm = 'agr';
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    callback('1', resource_Obj);
}

exports.retrieve = function (request, callback) {
    request.resourceObj = JSON.parse(JSON.stringify(request.targetObject));
    var rootnm = Object.keys(request.targetObject)[0];

    var ty = request.resourceObj[rootnm].ty;
    var resource_Obj = request.resourceObj;

    if (request.query.fu == 2 && request.query.rcn == 1) {
        // cni and cbs of a container count only visible cin; those outside the limits and those at or below the hiding boundary are hidden (mobius/cin_window.js). The boundary is not on the row,
        // so the counters and the boundary are read again once (select_cni_parent). No cin rows are read within the limits.
        var shown = function (cb) {
            if (ty == '3') { return cin_window.present(request.db_connection, request.resourceObj[rootnm], cb); }
            cb(null);
        };
        shown(function (perr, pres) {
            if (perr) {
                console.error('[retrieve] 컨테이너의 보이는 cin 을 세지 못했다 ri=' + request.resourceObj[rootnm].ri +
                              ' : ' + db_errors.text(pres));
                return callback('500-1');
            }
            _this.set_rootnm(request, ty);
            _this.remove_no_value(request, request.resourceObj);

            // The result goes up as an argument: an OK result object with the single shape and the current request.resourceObj as body.
            callback(null, { rsc: 'OK', shape: 'single', rootnm: request.rootnm, body: request.resourceObj });
        });
    }
    // A ?smf= parameter (semantic filter) is ignored and the request falls through to ordinary discovery; there is no semantic broker.
    else {
        // This branch yields two shapes only: uril for fu=1, grouped for rcn=4/5/6. The route gate lets rcn=7 through for GET, so fu=2&rcn=7 reaches here and is rejected with a catalogue code before discovery runs.
        if (request.query.fu != 1 &&
            !(request.query.rcn == 4 || request.query.rcn == 5 || request.query.rcn == 6)) {
            callback('400-44');
            return;
        }

        request.rootnm = 'agr';


        var found_parent_list = [];
        var ri_list = [];
        // The parent list is not collected in advance; search_lookup walks below the root with a recursive CTE, including lvl.
        var pi_list = [resource_Obj[rootnm].ri];
        var foundObj = {};

        presearch_action(request, pi_list, found_parent_list, function (code) {
            if (code == '200') {
                var cur_d = moment().add(1, 'd').utc().format('YYYY-MM-DD HH:mm:ss');
                db_sql.search_lookup(request.db_connection, resource_Obj[rootnm].ri, request.query, request.query.lim, pi_list, 0, foundObj, 0, request.query.cni, cur_d, 0, function (code, search_info) {
                    if (code === '200') {
                        db_sql.select_spec_ri(request.db_connection, foundObj, 0, function (code) {
                            if(code !== '200') { return callback(code); }
                            // Removes the cin outside the limits and those at or below the hiding boundary (mobius/cin_window.js). Like the ACP filter it works after the SQL,
                            // so a page can be shorter than lim, and CTO still counts the rows the SQL read (as with the ACP filter).
                            // For rcn=4, 5 and 6 the container rows in the result also get cni and cbs corrected to the visible values. The boundaries are read when the result has cin or (for rcn=4, 5 and 6)
                            // containers: cnt_hide once for the containers in the result, and once with the counters for parents not in the result (select_cnt_counters_in). Without either there is no query.
                            cin_window.filter_found(request.db_connection, foundObj, request.query.fu != 1,
                                function (werr, wstat) {
                            if (werr) {
                                console.error('[discovery] 숨은 cin 거르기 실패 — 결과를 내보내지 않는다: ' +
                                    db_errors.text(wstat));
                                return callback('500-1');
                            }
                            // Filter the results by per-resource ACP so a locked subtree does not leak its paths. Runs after select_spec_ri so cr is already merged (the no_acp_row and no_acr_cr branches of the evaluator read it).
                            acp_filter.filter_found(request.db_connection, request,
                                resource_Obj[rootnm].ri, foundObj, function (ferr, fstat) {
                            if (ferr) {
                                console.error('[discovery] ACP 필터 실패 — 결과를 내보내지 않는다: ' +
                                    db_errors.text(fstat));
                                return callback('500-1');
                            }
                            if (fstat.removed > 0) {
                                console.log('[acp] discovery filtered removed=' + fstat.removed +
                                    ' kept=' + fstat.kept + ' evaluated=' + fstat.evaluated +
                                    ' queries=' + fstat.queries +
                                    ' origin=' + log_safe.origin(request.fr) +
                                    ' url=' + request.to);
                            }
                            {
                                // Signal a truncated result (oneM2M: CTS=1 partial result, CTO offset to continue). The criterion is whether the SQL limit was exactly filled; search_lookup reports the limit it actually applied and the rows it returned, so the verdict cannot disagree with the SQL.
                                //
                                // Raised as cnst · cnot of the result (out): the HTTP binding sends them as X-M2M-CTS · CTO, and with rt=2 they become cnst · cnot of
                                // the notification (m2m:rsp) (out_headers in mobius/http/settle.js).
                                var params = {};
                                if (search_info && search_info.limit > 0 &&
                                    search_info.rows >= search_info.limit) {
                                    params.cnst = 1;
                                    params.cnot = search_info.offset + search_info.rows;
                                }

                                // A lbl search without ty excludes CINs (like cannot use the index, so the candidate set would be the whole cin table). The narrowing is announced in a response header and the log, so a missing CIN can be told from an unsearched one.
                                if (search_info && search_info.skippedCin) {
                                    params.partial_scope = 'ty!=4';   // X-M2M-Partial-Scope over HTTP
                                    console.log('[discovery] lbl 검색에 ty 가 없어 CIN 을 뺐다 ' +
                                        '(찾으려면 ty=4 와 더 좁은 대상) url=' + request.to);
                                }

                                // drt (Desired Identifier Result Type) is the address format of a discovery: 2 gives unstructured addresses (the sri, no slash), anything else (absent, 1, unknown) structured ones (TS-0004 7.3.3.17.11 NOTE 2). A wrong value is not rejected, like the other discovery arguments (sanitize_discovery_query).
                                var unstructured = (request.query.fu == 1 && request.query.drt == 2);
                                if (Object.keys(foundObj).length >= 1) {
                                    for (var index in foundObj) {
                                        if (Object.prototype.hasOwnProperty.call(foundObj, index)) {
                                            ri_list.push(unstructured ? foundObj[index].sri : foundObj[index].ri);
                                        }
                                    }
                                }

                                if (request.query.fu == 1) {
                                    request.rootnm = 'uril';
                                    if (!unstructured) { make_cse_relative(ri_list); }
                                    request.resourceObj = {};
                                    request.resourceObj.uril = {};
                                    request.resourceObj.uril = ri_list;

                                    // fu=1: uril shape.
                                    callback(null, Object.assign({ rsc: 'OK', shape: 'uril', rootnm: 'uril', body: request.resourceObj }, params));
                                }
                                else if (request.query.rcn == 4 || request.query.rcn == 5 || request.query.rcn == 6) {
                                    request.rootnm = 'rsp';
                                    request.resourceObj = JSON.parse(JSON.stringify(foundObj));
                                    _this.remove_no_value(request, request.resourceObj);

                                    // rcn=4/5/6: grouped shape (root name 'rsp').
                                    callback(null, Object.assign({ rsc: 'OK', shape: 'grouped', rootnm: request.rootnm, body: request.resourceObj }, params));
                                }
                                else {
                                    // Unreachable because of the rejection above; kept as a guard, because an uncatalogued '400' would become a 500.
                                    callback('400-44');
                                }
                            }
                            });
                            });
                        });
                    }
                    else {
                        callback(code);
                    }
                });
            }
            else {
                callback(code);
            }
        });
    }
};

global.update_body = function (rootnm, body_Obj, resource_Obj) {
    for (var attr in body_Obj[rootnm]) {
        if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], attr)) {
            if (typeof body_Obj[rootnm][attr] === 'boolean') {
                resource_Obj[rootnm][attr] = body_Obj[rootnm][attr].toString();
            }
            else if (typeof body_Obj[rootnm][attr] === 'string') {
                resource_Obj[rootnm][attr] = body_Obj[rootnm][attr];
            }
            else if (typeof body_Obj[rootnm][attr] === 'number') {
                resource_Obj[rootnm][attr] = body_Obj[rootnm][attr].toString();
            }
            else {
                resource_Obj[rootnm][attr] = body_Obj[rootnm][attr];
            }

            if (attr === 'aa' || attr === 'poa' || attr === 'lbl' || attr === 'acpi' || attr === 'srt' || attr === 'nu' || attr === 'mid' || attr === 'macp' || attr === 'srv') {
                if (body_Obj[rootnm][attr] === '') {
                    resource_Obj[rootnm][attr] = [];
                }

                if (attr === 'acpi') {
                    (resource_Obj[rootnm][attr]);
                }
                else if (attr === 'mid') {
                    resource_Obj[rootnm][attr] = remove_duplicated_mid(body_Obj[rootnm][attr]);
                }
            }
            else {
                if (body_Obj[rootnm][attr] === '') {
                    resource_Obj[rootnm][attr] = '';
                }
            }
        }
    }
};

function update_action(request, callback) {
    // The per-type write is picked from the table (mobius/type_writers.js). A type not in the table is 400-52.
    var rootnm = request.rootnm;
    type_writers.update_write(request, request.resourceObj[rootnm], rootnm, callback);
}


// Serialised length limit for acpi: lookup.acpi is varchar(200). With 22-character ris, 7 entries fit (176) and 8 do not (201).
var ACPI_MAX_JSON = 200;

/**
 * Validates acpi and normalises it to internal ri notation: every entry must be a string, the count and the serialised length must fit the column, sri-form entries are resolved to ri, duplicates are dropped, and every referenced ACP must exist. Only values being written are checked; stored acpi is not touched.
 *
 * @param opts.maxJson  serialised length limit; default lookup.acpi's varchar(200). grp.macp is mediumtext and passes a larger one.
 * @param callback callback(null, normalized) on success / callback(code) on rejection
 */
global.validate_acpi = function (request, acpi, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var maxJson = o.maxJson || ACPI_MAX_JSON;

    if (!Array.isArray(acpi)) {
        callback('400-8');
        return;
    }
    for (var i = 0; i < acpi.length; i++) {
        if (typeof acpi[i] !== 'string') {
            callback('400-61');
            return;
        }
    }
    if (acpi.length === 0) {
        callback(null, []);
        return;
    }

    // The element count is capped first, cheaply: the length check can only run after sri resolution (a short sri can expand into a long ri). The cap follows from the serialised limit (at least three characters per element) and is never reached in normal use.
    var max_count = Math.max(8, Math.ceil(maxJson / 3));
    if (acpi.length > max_count) {
        console.log('[acp] reject 400-62 — 원소가 ' + acpi.length + '개다 (상한 ' + max_count + ')');
        callback('400-62');
        return;
    }

    var given = acpi.slice();
    make_internal_ri(given);

    var ri_list = [];
    get_ri_list_sri(request, given, ri_list, 0, function (code) {
        if (code !== '200') {
            callback(code);
            return;
        }

        // Duplicates are dropped silently, like remove_duplicated_mid for mid.
        var normalized = [];
        for (var j = 0; j < ri_list.length; j++) {
            if (normalized.indexOf(ri_list[j]) === -1) {
                normalized.push(ri_list[j]);
            }
        }

        if (JSON.stringify(normalized).length > maxJson) {
            callback('400-62');
            return;
        }

        db_sql.select_acp_in(request.db_connection, normalized, function (err, rows) {
            if (err) {
                callback('500-1');
                return;
            }
            var found = {};
            for (var k = 0; k < rows.length; k++) { found[rows[k].ri] = true; }

            var missing = normalized.filter(function (r) { return !found[r]; });
            if (missing.length > 0) {
                // Which entry is missing cannot go into the response (msg is static); it is logged.
                console.log('[acp] reject 400-63 — 없는 ACP 를 가리킨다: ' + missing.join(', '));
                callback('400-63');
                return;
            }

            callback(null, normalized);
        });
    });
};

/**
 * Whether the requester may change acpi.
 *
 * @param acpi     the acpi currently attached, not the new one
 * @param newAcpi  the acpi to attach (for observation); optional
 */
function check_acp_update_acpi(request, acpi, cr, newAcpi, callback) {
    if (typeof newAcpi === 'function') { callback = newAcpi; newAcpi = undefined; }

    // With an ACP already attached, that ACP's pvs decides (oneM2M selfPrivileges).
    if (acpi.length > 0) {
        security.check(request, '1', acpi, '4', cr, function (code) {
            callback(code);
        });
        return;
    }

    // With no ACP attached, acpiAttachPolicy decides who may attach the first acpi. 'open' lets any authenticated originator do it; since an ACP then decides for the creator as well, the creator could be shut out and only the superuser could undo it. So the default is 'creator' (the creator and the superuser).
    //
    // When nothing is attached (an update without acpi, or an empty list) the policy is not consulted; access to the target was checked before.
    // Updates without acpi pass through here too (run_acp_check([]) in update_resource), so without this check every update by anyone but
    // the creator would be 403 under 'creator' (by anyone at all on an ACP without cr; test/acpi-attach-policy).
    var from = request.fr;
    var target_ri = request.to ? request.to.split('?')[0] : '';

    if (newAcpi === undefined || newAcpi === null || newAcpi.length === 0) {
        callback('1');
        return;
    }

    acp_observe.record('acpi_attach', {
        ri: target_ri, ty: request.ty, origin: from, cr: cr,
        before: [], after: newAcpi
    });

    if (global.acpi_attach_policy === 'creator') {
        var is_su = (from === usesuperuser || from === ('/' + usesuperuser));
        callback((is_su || (cr && from === cr)) ? '1' : '0');
        return;
    }

    callback('1');
}

// In an update, an attribute set to null is deleted (oneM2M). A resource with a deleted attribute must look like one created without it, so the attribute returns to the value a create fills in:
//
//   mandatory at creation (create_m_attr_list)          400-72, cannot be deleted
//   cnt mni and mbs                                     the retention policy value (cnt.retention_default)
//   attributes with a create default (attr_defaults)    that value
//   anything else                                       null, as a create fills nothing
function null_on_update(rootnm, attr, ri) {
    var mandatory = create_m_attr_list[rootnm];
    if (mandatory && mandatory.indexOf(attr) !== -1) {
        return { code: '400-72' };
    }
    if (rootnm === 'cnt' && (attr === 'mni' || attr === 'mbs')) {
        return { value: cnt.retention_default(ri, attr) };
    }
    if (attr_defaults.has(rootnm, attr)) {
        return { value: attr_defaults.of(rootnm, attr) };
    }
    return { value: null };
}

exports.null_on_update = null_on_update;
// For tests: runs the create branch (where insert failures become reason codes) against a real DB
exports._create_action = create_action;
// For tests: runs the update checks (attribute tables, deletion by null, the 5215 of mms) without a DB
exports._update_resource = update_resource;
// For tests: the acpiAttachPolicy decision
exports._check_acp_update_acpi = check_acp_update_acpi;
// For tests: runs the create checks and type builders without a DB
exports._build_resource = build_resource;
// For tests: checks against a real DB that a container update and a cin delete store a hiding boundary instead of deleting hidden cin (cin_window.freeze)
exports._update_action = update_action;
exports._delete_action = delete_action;

function update_resource(request, callback) {
    var rootnm = request.rootnm;
    var body_Obj = request.pc;
    var resource_Obj = {};
    resource_Obj[rootnm] = request.targetObject[Object.keys(request.targetObject)[0]];

    if (ty_list.includes(request.ty.toString())) {
        // Same guard as in build_resource; UPDATE has no parent-child validation in front of it, so a body naming a type without an attribute table (m2m:cb) would otherwise reach here with an undefined table.
        if (!Object.prototype.hasOwnProperty.call(update_np_attr_list, rootnm)) {
            console.log('[update_resource] 속성표가 없는 리소스 이름이다: ' + rootnm + ' (ty=' + request.ty + ')');
            callback('405-15');
            return;
        }

        var mandatory_check_count = 0;
        // nct:null of a subscription: the default to go back to depends on the net after the update, so it is set below
        var nct_cleared = rootnm === 'sub' && body_Obj[rootnm].nct === null;

        // check Not Present and check Option and check Mandatory
        for (var attr in body_Obj[rootnm]) {
            if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], attr)) {
                if (update_np_attr_list[rootnm].includes(attr)) {
                    callback('400-22');
                    return;
                }
                else if (attr_lists.r3_unavailable(rootnm, attr)) {
                    callback('400-25');
                    return;
                }
                else {
                    if (update_opt_attr_list[rootnm].includes(attr)) {
                        if (body_Obj[rootnm][attr] === null) {
                            var gone = null_on_update(rootnm, attr, resource_Obj[rootnm].ri);
                            if (gone.code) {
                                callback(gone.code);
                                return;
                            }
                            // update_body copies the body values as they are, so changing them here is enough
                            body_Obj[rootnm][attr] = gone.value;
                        }

                        if(attr === 'nu') {
                            if(body_Obj[rootnm][attr].length === 0) {
                                callback('400-24');
                                return;
                            }
                        }
                        // pv/pvs are optional attributes of acp and never reach the mandatory branch below, so they are validated here; an invalid pvs would otherwise be stored and lock the ACP for everyone but the superuser.
                        else if (attr === 'pv' || attr === 'pvs') {
                            var v = acp.validate_privileges(body_Obj[rootnm][attr], attr);
                            for (var wi = 0; wi < v.warnings.length; wi++) {
                                console.log('[acp] warn ' + v.warnings[wi].rule + ' at ' +
                                    v.warnings[wi].path + ' — ' + v.warnings[wi].message);
                            }
                            if (v.code !== null) {
                                console.log('[acp] reject ' + v.code + ' at ' + v.path);
                                callback(v.code);
                                return;
                            }
                        }
                    }
                    else {
                        if (update_m_attr_list[rootnm].includes(attr)) {
                            if(attr === 'pvs') {
                                if(Object.prototype.hasOwnProperty.call(body_Obj[rootnm][attr], 'acr')) {
                                    if(body_Obj[rootnm][attr].acr.length === 0) {
                                        callback('400-23');
                                        return;
                                    }
                                }
                            }
                            mandatory_check_count += 1;
                        }
                        else {
                            callback('400-25');
                            return;
                        }
                    }
                }
            }
        }

        // multimediaSession (46): while the session is ONLINE (sst 2), an update that does not set sst to 1 (OFFLINE) cannot change osd or asd (TS-0004 7.4.56.2.3, 5215). resource_Obj still holds the stored values (update_body runs later). sst: null in the body has already become the default 1 and counts as setting OFFLINE.
        if (rootnm === 'mms' && String(resource_Obj[rootnm].sst) === '2' &&
            (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'osd') || Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'asd')) &&
            String(body_Obj[rootnm].sst) !== '1') {
            callback('403-8');
            return;
        }

        // Subscription: whether the nct after the update fits the net of the enc after the update (400-86), and whether the chty of the body can be children of the subscribed resource (TS-0004 7.4.8.2.3 Recv-6.5, 400-85). The shape was checked at the entry (mobius/sub_enc.js).
        // Without enc or nct in the body the combination is not checked: the other attributes of a subscription created before this check must stay changeable.
        // The type of the subscribed resource is read only when chty was sent; a missing parent row does not block the update.
        if (rootnm === 'sub') {
            var sub_body = body_Obj[rootnm];
            var enc_after = Object.prototype.hasOwnProperty.call(sub_body, 'enc') ? sub_body.enc : resource_Obj[rootnm].enc;
            var nct_after = Object.prototype.hasOwnProperty.call(sub_body, 'nct') ? sub_body.nct : resource_Obj[rootnm].nct;
            if (nct_cleared) { nct_after = sub_body.nct = sub_enc.default_nct(enc_after); }
            var combined = Object.prototype.hasOwnProperty.call(sub_body, 'enc') || Object.prototype.hasOwnProperty.call(sub_body, 'nct');
            var nct_code = combined ? sub_enc.check_nct(nct_after, enc_after) : null;
            if (nct_code) {
                callback(nct_code);
                return;
            }
            if (sub_body.enc && Array.isArray(sub_body.enc.chty) && sub_body.enc.chty.length) {
                db_sql.select_lookup(request.db_connection, resource_Obj[rootnm].pi, function (err, rows) {
                    if (err) {
                        callback('500-1');
                        return;
                    }
                    var chty_code = (rows && rows.length) ? sub_enc.check_chty(sub_body.enc, rows[0].ty) : null;
                    if (chty_code) {
                        callback(chty_code);
                        return;
                    }
                    check_nu();
                });
                return;
            }
        }
        check_nu();

        // nu of a subscription: the same check as create (sub.build_sub). A nu that points to a missing resource is refused (500-2).
        // Without it the update would answer 200 and the notifications would simply not arrive.
        function check_nu() {
            if (rootnm !== 'sub' || !Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'nu')) {
                check_et();
                return;
            }
            nu_resolve.verify(request.db_connection, body_Obj[rootnm].nu, function (ok) {
                if (!ok) {
                    callback('500-2');
                    return;
                }
                check_et();
            });
        }

        function check_et() {
        // et: only a past time or a wrong format is rejected; an earlier or later value is taken as sent and children are not considered (mobius/et_rules.js). et: null in the body has already become the default.
        if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'et')) {
            var et_got = et_rules.for_update(body_Obj[rootnm].et, et_rules.now());
            if (et_got.code) {
                callback(et_got.code);
                return;
            }
        }
        after_et();
        }

        function after_et() {
        // macp takes the same path into the access check as acpi (the group fan-out in app.js passes it to security.check), so it is validated the same way.
        if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'macp')) {
            validate_acpi(request, body_Obj[rootnm].macp, { maxJson: 2000 },
                function (mcode, mnorm) {
                    if (mcode) { return callback(mcode); }
                    body_Obj[rootnm].macp = mnorm;
                    after_macp();
                });
            return;
        }
        after_macp();

        function after_macp() {
        if (!Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'acpi')) {
            run_acp_check([]);
            return;
        }

        // Access is checked with the acpi currently attached, not the new one; resource_Obj still holds the row as read from the DB (update_body runs later).
        var existingAcpi = resource_Obj[rootnm].acpi;

        // A PUT that only changes acpi passes here too; what app.js skips is authorize_and_run (access to the target), not update_resource.
        validate_acpi(request, body_Obj[rootnm].acpi, function (code, normalized) {
            if (code) {
                callback(code);
                return;
            }
            // update_body copies body values as is, so replacing it here is enough.
            body_Obj[rootnm].acpi = normalized;
            run_acp_check(existingAcpi, normalized);
        });

        function run_acp_check(updateAcpiList, newAcpi) {
        check_acp_update_acpi(request, updateAcpiList, resource_Obj[rootnm].cr, newAcpi, function (code) {
            if (code === '1') {
                update_body(rootnm, body_Obj, resource_Obj);

                resource_Obj[rootnm].st = (parseInt(resource_Obj[rootnm].st, 10) + 1).toString();
                resource_Obj[rootnm].lt = moment().utc().format('YYYYMMDDTHHmmss');

                // When the mid of a group changes, cnm is counted again and, unless mt is mixed, the types of the new members are checked (TS-0001 10.2.7.4, validate_members in mobius/grp.js). mt and csy cannot be updated, so the stored values apply. With ABANDON_GROUP the update is refused with 400-34 (4110) and the group is unchanged. When the number of members after the update exceeds mnm it is 400-33 (6010 MAX_NUMBER_OF_MEMBER_EXCEEDED, TS-0004 7.4.13.2.3).
                if (rootnm === 'grp' && (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'mid') || Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'mnm'))) {
                    var group = resource_Obj[rootnm];
                    if (Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'mid')) {
                        group.cnm = group.mid.length.toString();
                    }
                    if (parseInt(group.mnm, 10) < parseInt(group.cnm, 10)) {
                        callback('400-33');
                        return;
                    }
                }
                if (rootnm === 'grp' && Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'mid')) {
                    if (String(group.mt) !== '0') {
                        grp.validate_members(request.db_connection, request.fr, group, function (gcode) {
                            if (gcode !== '200') {
                                callback(gcode);
                                return;
                            }
                            request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
                            callback('200');
                        });
                        return;
                    }
                }

                request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));

                callback('200');
            }
            else if (code === '0') {
                callback('403-3');
            }
            else {
                callback(code);
            }
        });
        }
        }
        }
    }
    else {
        callback('405-5');
    }
}

// Records history only when acpi / pv / pvs actually changed. Not deferred with setImmediate: by then the response is out and the connection returned to the pool, so the INSERT would run inside another request's transaction. insert_acp_audit is best-effort; a failure does not fail the request.
function record_acp_change(request, op, before, after, ri, ty, cr, done) {
    var cb = done || function () {};
    if (global.acp_audit === 'off') { return cb(); }
    if (JSON.stringify(before) === JSON.stringify(after)) { return cb(); }

    db_sql.insert_acp_audit(request.db_connection, {
        op: op, ri: ri, ty: ty,
        origin: request.fr,
        cr: cr, before: before, after: after
    }, cb);
}

function acpi_of(obj) {
    if (!obj) { return []; }
    var v = obj.acpi;
    if (Array.isArray(v)) { return v; }
    if (typeof v !== 'string' || v === '') { return []; }
    try {
        var o = JSON.parse(v);
        return Array.isArray(o) ? o : [];
    }
    catch (e) { return []; }
}

exports.update = function (request, callback) {
    var rootnm = request.rootnm;
    var updateObj = request.targetObject;

    // rootnm is the body's root name and updateObj is keyed by the target row's type; when they differ updateObj[rootnm] is undefined. check_type_update_resource in app.js cannot catch this because the request.ty it compares was derived from the same body.
    if (!updateObj[rootnm]) {
        console.log('[update] 본문 루트(' + rootnm + ')가 대상 행의 타입(' +
                    Object.keys(updateObj).join(',') + ')과 다르다: ' + request.to);
        callback('400-42');
        return;
    }

    var ty = updateObj[Object.keys(updateObj)[0]].ty;

    if(ty == 2) {
        updateObj[rootnm].cr = updateObj[rootnm].aei;
    }
    else if (ty == 16) {
        updateObj[rootnm].cr = updateObj[rootnm].cb;
    }

    // rcn 9 (modified attributes) and the updated attributes of a notification (atr and nct 2 of a subscription, sub_enc.updated_attrs) compare with the values before the update and the requested ones, so copies are taken before update_resource changes the target row and the body in place
    var rcn9 = !!(request.query && request.query.rcn == 9);
    var before_all = modified_attrs.snapshot(updateObj[rootnm]);
    var requested = modified_attrs.snapshot(request.pc[rootnm]);

    // Capture the old values before update_resource builds a new resourceObj.
    var before_acpi = acpi_of(updateObj[rootnm]);
    var before_pv = updateObj[rootnm].pv;
    var before_pvs = updateObj[rootnm].pvs;

    update_resource(request, function (code) {
        if(code === '200') {
            update_action(request, function (code) {
                if (code == '200') {
                    var now = request.resourceObj[rootnm];
                    // Recorded while the connection is alive; it is released after the response.
                    record_acp_change(request, 'acpi_set', before_acpi, acpi_of(now),
                        now.ri, ty, now.cr, function () {
                    record_acp_change(request, 'acp_update',
                        ty == 1 ? { pv: before_pv, pvs: before_pvs } : null,
                        ty == 1 ? { pv: now.pv, pvs: now.pvs } : null,
                        now.ri, ty, now.cr, function () {

                    _this.remove_no_value(request, request.resourceObj);

                    // The updated attributes are passed along; the atr of a subscription enc and nct 2 use them
                    sgn.check(request, request.resourceObj[rootnm], 1, function (code) {

                    }, sub_enc.updated_attrs(request.resourceObj[rootnm], requested, before_all));

                    // The result goes up as an argument: UPDATED, single shape.
                    var out = { rsc: 'UPDATED', shape: 'single', rootnm: rootnm, body: request.resourceObj };
                    if (rcn9) {
                        out.keep = modified_attrs.keys(request.resourceObj[rootnm], requested, before_all);
                    }
                    callback(null, out);
                    });
                    });
                }
                else {
                    callback(code);
                }
            });
        }
        else {
            callback(code);
        }
    });
};


// Types that cannot have children need no background subtree delete; the parent-child table decides (child_types.has_children).

// Asynchronous subtree delete: the response goes out right after the root row is deleted and the descendants are deleted in the background on a separate connection. Orphans left by a crash mid-way are not removed automatically; the admin console lists them (count_orphan_lookup, select_orphan_page).
function delete_descendants_background(root_ri, attempt) {
    attempt = attempt || 1;

    // The connection comes from the facade.
    {
        db.getConnection(function (code, connection) {
            if (code === '200') {
                run(connection);
            }
            else {
                // No connection available: retry every 5 seconds with a counter, and give up after a bounded number of attempts; the orphans can be cleaned later.
                if (attempt >= 12) {          // 5 s x 12 = 1 minute
                    console.error('[delete_descendants] ' + root_ri +
                                  ' 커넥션을 ' + attempt + '번 못 빌려 포기한다. 자손이 고아로 남는다.');
                    return;
                }
                if (attempt === 1) {
                    console.error('[delete_descendants] ' + root_ri +
                                  ' 커넥션을 못 빌렸다 — 5초 뒤 재시도 (풀 고갈?)');
                }
                setTimeout(delete_descendants_background, 5000, root_ri, attempt + 1);
            }
        });
    }

    function run(connection) {
        var pi_list = [root_ri];
        var result_ri = [];
        db_sql.search_parents_lookup_all(connection, pi_list, [], result_ri, function (code) {
            if (code !== '200') {
                // The descendant list could not be built. The root is already gone, so the whole subtree becomes orphaned; logged.
                console.error('[delete_descendants] ' + root_ri +
                              ' 의 자손 목록을 만들지 못했다 (code=' + code +
                              '). 자손이 통째로 고아로 남는다.');
                if (connection) db.release(connection);
                return;
            }
            for (var i = 0; i < result_ri.length; i++) {
                pi_list.push(result_ri[i].ri);
            }
            pi_list.reverse();
            db_sql.delete_lookup(connection, pi_list, 0, [], 0, function (code) {
                // A delete that stopped mid-way is logged with the number of targets, so orphans can be traced (candidates: InnoDB deadlocks between workers deleting overlapping subtrees, the 60 s query timeout on large subtrees, a dropped connection).
                if (code !== '200') {
                    console.error('[delete_descendants] ' + root_ri +
                                  ' subtree 삭제가 끝나지 못했다 (code=' + code +
                                  ', 대상 ' + pi_list.length + '개). 남은 것은 고아가 된다.');
                }
                if (connection) db.release(connection);
            });
        });
    }
}

function delete_action(request, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(request.resourceObj)[0];
    var obj = resource_Obj[rootnm];

    // Deleting a visible cin of a container over its limits frees a visible slot, and one hidden cin would become visible again. Hidden cin are not deleted: the boundary in effect
    // at that moment is stored as b and the cin is deleted in the same transaction (freeze in mobius/cin_window.js). Only the periodic sweep deletes hidden cin.
    // The container lookup row is locked even when nothing is hidden: the target lookup ran before the lock, so whether a cin created meanwhile pushed the target out of the limits
    // is checked again under the lock. If it did, the target is a hidden cin: 404-1, and nothing is deleted (no parent st and no notification).
    // The oldest cin is the one the next create hides, so this happens most with DELETE …/ol.
    // The parent update (update_parent_by_delete: the parent st, and cni and cbs on a server without the triggers) runs in the same transaction right after the row is deleted.
    // Done separately after the commit, cni would exceed the real rows by one in that gap, and another freeze running in the gap (a delete or a limit update on the same container)
    // would count the oldest side by that counter, hide one more and store that boundary: a cin of a container within its limits would stay hidden for good and the sweep would delete it.
    // The lock order is unchanged: freeze has already locked the parent lookup row, and update_parent_by_delete raises the lookup st before it changes cnt. The transaction that function
    // opens when the application counts is nested and only its body runs (db/index.js). On failure the cin delete is rolled back as well and the answer is 500-1: on a deadlock MySQL has
    // already rolled the transaction back, so swallowing the error and committing would answer 200 with the cin not deleted (the same rule as the create transaction).
    // The parent of a cin is always a container (4: [3] in child_types). cs is on the cin row to delete (given by the target lookup).
    if (String(obj.ty) === '4' && obj.pi) {
        cin_window.freeze(request.db_connection, obj.pi, { ct: obj.ct, ri: obj.ri }, function (t, done) {
            db_sql.delete_ri_lookup(t, obj.ri, function (derr, dres) {
                if (derr) { return done(derr, dres); }
                db_sql.update_parent_by_delete(t, { ri: obj.pi, ty: 3 }, parseInt(obj.cs, 10) || 0, done);
            });
        }, function (ferr, fres) {
            if (ferr) {
                console.log('[delete_action] cin 삭제 실패 ri=' + obj.ri + ' : ' + db_errors.text(fres));
                return callback('500-1');
            }
            if (fres.hidden) { return callback('404-1'); }
            after_row_deleted(request, callback);
        });
        return;
    }
    delete_resource_row(request, callback);
}

function delete_resource_row(request, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(request.resourceObj)[0];

    db_sql.delete_ri_lookup(request.db_connection, resource_Obj[rootnm].ri, function (err) {
        if (err) {
            callback('500-1');
            return;
        }
        after_row_deleted(request, callback);
    });
}

// After the resource row is deleted: schedules the descendant cleanup, reads the parent row the notification looks at (request.targetObject) and updates the parent (sud and st for a subscription, st otherwise).
// A cin comes here after the transaction that stored the boundary, deleted the row and updated the parent has committed (delete_action); only the parent row is read here.
function after_row_deleted(request, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(request.resourceObj)[0];

    if (child_types.has_children(resource_Obj[rootnm].ty)) {
        setImmediate(delete_descendants_background, resource_Obj[rootnm].ri);
    }

    // for sgn
    db_sql.select_lookup(request.db_connection, resource_Obj[rootnm].pi, function (err, results) {
        if (!err) {
            if (results.length === 0) {
                // The parent row is already gone (orphan delete or a concurrent subtree delete). The resource itself is deleted, so the parent update is skipped and the delete succeeds.
                callback('200');
                return;
            }
            var ty = results[0].ty;
            request.targetObject = {};
            request.targetObject[responder.typeRsrc[ty]] = results[0];
            var parent_rootnm = Object.keys(request.targetObject)[0];
            makeObject(request.targetObject[parent_rootnm]);

            if (resource_Obj[rootnm].ty == '23') {
                if(Object.prototype.hasOwnProperty.call(resource_Obj[rootnm], 'su')) {
                    if(resource_Obj[rootnm].su != '') {
                        var notiObj = JSON.parse(JSON.stringify(resource_Obj[rootnm]));
                        _this.remove_no_value(request, notiObj);
                        sgn.check(request, notiObj, 128, function (code) {

                        });
                    }
                }

                // Nothing else to do for the sub table: the row disappears by FK CASCADE, which ends delivery. The parent's stateTag goes up because a child was deleted; the response is sent after the update.
                db_sql.update_parent_st(request.db_connection,
                    request.targetObject[parent_rootnm], function (err) {
                        if (err) { console.log('[delete_action] update_parent_st failed: ' + err); }
                        callback('200');
                    });
            }
            else if (resource_Obj[rootnm].ty == '4') {
                // The parent update (update_parent_by_delete) already ran inside the freeze transaction of delete_action; doing it again here would raise st twice
                // and, on a server where the application counts, lower cni and cbs twice. The parent row was read above for the notification (request.targetObject of sgn.check).
                callback('200');
            }
            else {
                // Any deleted child raises the parent's stateTag; the response is sent after the update.
                db_sql.update_parent_st(request.db_connection,
                    request.targetObject[parent_rootnm], function (err) {
                        if (err) { console.log('[delete_action] update_parent_st failed: ' + err); }
                        callback('200');
                    });
            }
        }
        else {
            callback('500-1');
        }
    });
}

// net 2 (Delete_of_Resource): collects the subscriptions with 2 in their net on the resource being deleted and on its descendants, grouped by subscribed resource. Must be called before the delete, because the sub rows go with the CASCADE (sql_action.select_subs_under). A group is { ri, res, rows }; res is the resource used as the notification body. For the deleted resource itself the object received is kept as is (sent after the same cleanup as the response); descendants are read here. The conditions of enc (crb to szb) and nct are applied by sgn.check_deleted when sending. A read failure does not stop the delete; only the notification is skipped.
function deleted_subs(request, root, callback) {
    // Types under which no subscription can exist at any depth (sub, lcp, mgmtObj and others) are not asked. cin is asked: a subscription can be created under an smd below it (child_types table).
    if (!child_types.may_contain(23, root.ty)) {
        callback([]);
        return;
    }
    db_sql.select_subs_under(request.db_connection, root.ri, function (err, rows) {
        if (err) {
            console.error('[delete] net 2 구독을 읽지 못해 삭제 알림을 건너뛴다 — ' + root.ri);
            callback([]);
            return;
        }
        var groups = [];
        var by_ri = {};
        (rows || []).forEach(function (row) {
            var net = sub_enc.net_of(row.enc);
            if (!net || net.indexOf(2) === -1) { return; }
            if (!by_ri[row.pi]) {
                by_ri[row.pi] = { ri: row.pi, res: (row.pi === root.ri) ? root : null, rows: [] };
                groups.push(by_ri[row.pi]);
            }
            by_ri[row.pi].rows.push(row);
        });
        var need = groups.filter(function (g) { return g.res === null; }).map(function (g) { return g.ri; });
        if (need.length === 0) {
            callback(groups);
            return;
        }
        db_sql.select_resources_in(request.db_connection, need, [], function (err2, found) {
            if (err2) {
                console.error('[delete] net 2 구독의 리소스를 읽지 못해 자손의 삭제 알림을 건너뛴다 — ' + root.ri);
            }
            (err2 ? [] : (found || [])).forEach(function (r) {
                if (by_ri[r.ri] && by_ri[r.ri].res === null) {
                    makeObject(r);
                    by_ri[r.ri].res = r;
                }
            });
            callback(groups.filter(function (g) { return g.res !== null; }));
        });
    });
}

// For tests: collects the net 2 subscriptions against a real DB
exports._deleted_subs = deleted_subs;

exports.delete = function (request, callback) {
    request.resourceObj = JSON.parse(JSON.stringify(request.targetObject));
    var rootnm = Object.keys(request.resourceObj)[0];

    // DELETE has no body, so request.ty is null (app.js check_xm2m_headers); the type of the deleted resource itself is used, as in retrieve.
    var ty = request.resourceObj[rootnm].ty;

    _this.set_rootnm(request, ty);

    deleted_subs(request, request.resourceObj[rootnm], function (net2_groups) {
    delete_action(request, function (code) {
        if (code === '200') {
            var gone = request.resourceObj[rootnm];
            var gone_ty = ty;   // read from the target row above
            // Deleting an ACP silently opens the resources that referenced it (creator only), so what disappeared is recorded. Recorded while the connection is alive; it is released after the response.
            record_acp_change(request, 'acp_delete',
                gone_ty == '1' ? { pv: gone.pv, pvs: gone.pvs } : null, null,
                gone.ri, gone_ty, gone.cr, function () {

            _this.remove_no_value(request, request.resourceObj);

            sgn.check(request, request.resourceObj[rootnm], 4, function (code) {

            });

            // net 2: subscriptions on the deleted resource and its descendants. The group of the deleted resource itself refers to request.resourceObj[rootnm], which went through remove_no_value above (deleted_subs)
            sgn.check_deleted(net2_groups, function () {

            });

            // The result goes up as an argument: DELETED, single shape.
            callback(null, { rsc: 'DELETED', shape: 'single', rootnm: rootnm, body: request.resourceObj });
            });
        }
        else {
            callback(code);
        }
    });
    });
};


