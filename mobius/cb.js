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

var util = require('util');
var local_ip = require('./local_ip');
var http = require('http');
var moment = require('moment');

var db_sql = require('./sql_action');
var defaults = require('./defaults');
var short_ri = require('./short_ri');
var type_resolver = require('./type_resolver');   // leaves the internal aliases (91 to 98) out of srt

function cb_create_action(connection, callback) {
    var rootnm = 'cb';
    var rspObj = {};
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    var cur_d = new Date();

    resource_Obj[rootnm].ty = '5';
    resource_Obj[rootnm].rn = usecsebase;
    resource_Obj[rootnm].pi = '';
    resource_Obj[rootnm].ri = resource_Obj[rootnm].pi + '/' + resource_Obj[rootnm].rn;
    resource_Obj[rootnm].ct = moment().utc().format('YYYYMMDDTHHmmss');
    resource_Obj[rootnm].lt = resource_Obj[rootnm].ct;
    resource_Obj[rootnm].et = defaults.DEFAULT_ET;
    resource_Obj[rootnm].acpi = [];
    resource_Obj[rootnm].lbl = [];
    resource_Obj[rootnm].lbl[0] = resource_Obj[rootnm].rn;
    resource_Obj[rootnm].at = [];
    resource_Obj[rootnm].aa = [];
    resource_Obj[rootnm].st = '0';
    resource_Obj[rootnm].srv = [];

    // The supported release versions. The cb row of an existing installation is rewritten by the boot update below (update_cb_srv).
    resource_Obj[rootnm].srv.push('1');
    resource_Obj[rootnm].srv.push('2');
    resource_Obj[rootnm].srv.push('2a');
    resource_Obj[rootnm].srv.push('3');

    resource_Obj[rootnm].csi = usecseid;

    // Resource types the CSEBase advertises (srt). Built from ty_list, so the advertised list equals what check_xm2m_headers accepts; the internal numbers 91 to 98 of hd_* are left out because they are aliases of flexContainer (28). update_cb_poa_csi rewrites it at every boot. A copy is passed so callers cannot modify the global. cb.srt must be varchar(255) (migrations/009).
    resource_Obj[rootnm].srt = type_resolver.advertised(ty_list);

    resource_Obj[rootnm].poa = [];
    resource_Obj[rootnm].poa.push('http://' + local_ip.address() + ':' + usecsebaseport);

    resource_Obj[rootnm].nl = '';
    resource_Obj[rootnm].ncp = '';
    resource_Obj[rootnm].cst = '1';

    // contentSerialization: this CSE handles JSON only. The column comes from migration 024, so it is filled only when that migration is recorded. The boot update below fills it for an existing cb row.
    var r3 = !!global.r3_attr_columns;
    if (r3) {
        resource_Obj[rootnm].csz = ['application/json'];
    }

    db_sql.select_ri_lookup(connection, resource_Obj[rootnm].ri, function (err, results_ri) {
        if(!err) {
            if(results_ri.length == 1) {
                // srv and csz are written after the poa/csi update and before the callback, because the callback releases the connection.
                var update_poa_then_csz = function (next) {
                    db_sql.update_cb_poa_csi(connection, JSON.stringify(resource_Obj[rootnm].poa), resource_Obj[rootnm].csi, JSON.stringify(resource_Obj[rootnm].srt), resource_Obj[rootnm].ri, function (err, results) {
                        if (err) {
                            next(err, results);
                            return;
                        }
                        db_sql.update_cb_srv(connection, resource_Obj[rootnm], function (verr) {
                            if (verr) {
                                // Does not stop the boot; srv only keeps its previous list
                                console.error('[cb] srv 를 쓰지 못했다');
                            }
                            if (!r3) {
                                next(err, results);
                                return;
                            }
                            db_sql.update_cb_csz(connection, resource_Obj[rootnm], function (cerr) {
                                if (cerr) {
                                    // Does not stop the boot; csz is only missing from the response
                                    console.error('[cb] csz 를 쓰지 못했다');
                                }
                                next(err, results);
                            });
                        });
                    });
                };
                update_poa_then_csz(function (err, results) {
                    if (!err) {
                        usecseid = resource_Obj[rootnm].csi;
                        rspObj.rsc = '2004';
                        rspObj.ri = resource_Obj[rootnm].ri;
                        rspObj = '';
                        callback(rspObj);
                    }
                    else {
                        rspObj.rsc = '5000';
                        rspObj.ri = resource_Obj[rootnm].ri;
                        rspObj = results.message;
                        callback(rspObj);
                    }
                });
            }
            else {
                        resource_Obj[rootnm].spi = '';
                        resource_Obj[rootnm].sri = short_ri.generate('5-');
                            db_sql.insert_cb(connection, resource_Obj[rootnm], function (err, results) {
                            if (!err) {
                                rspObj.rsc = '2001';
                                rspObj.ri = resource_Obj[rootnm].ri;
                                rspObj = '';
                            }
                            else {
                                rspObj.rsc = '5000';
                                rspObj.ri = resource_Obj[rootnm].ri;
                                rspObj = results.message;
                            }
                            callback(rspObj);
                        });
            }
        }
        else {
            rspObj.rsc = '5000';
            rspObj.ri = resource_Obj[rootnm].ri;
            rspObj = results_ri.message;
            callback(rspObj);
        }
    });
}

exports.create = function(connection, callback) {
    db_sql.set_hit(connection, '', function (err, results) {
        cb_create_action(connection, function(rspObj) {
            callback(rspObj);
        });
    });


};

