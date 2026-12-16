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
var type_resolver = require('./type_resolver');   // srt 에서 내부 별칭(91~98)을 뺀다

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

    // 3 은 Release 3 맞추기 3단계(2026-12-16) — 응답·알림 rvi 의 기본이 3 이다. 1·2·2a 를 남길지는 결정 E2.
    // 기존 설치의 cb 행은 아래 기동 갱신(update_cb_srv)이 다시 쓴다.
    resource_Obj[rootnm].srv.push('1');
    resource_Obj[rootnm].srv.push('2');
    resource_Obj[rootnm].srv.push('2a');
    resource_Obj[rootnm].srv.push('3');

    resource_Obj[rootnm].csi = usecseid;

    // CSEBase 가 클라이언트에 알리는 지원 리소스 타입.
    //
    // **ty_list 에서 만든다.** 예전에는 손으로 적은 부분집합이었고, 그래서
    // smd(24) / mms(그때 27, 지금 46) / fcnt(28) 를 실제로는 만들 수 있는데 광고하지 않았다 —
    // 목록을 믿는 클라이언트는 쓸 수 있는 것을 안 쓴다.
    //
    // 반대 방향(광고했는데 못 만드는 것)도 이제 생길 수 없다. app.js 의
    // check_xm2m_headers 가 같은 ty_list 로 요청을 거르므로 둘이 갈라지지 않는다.
    //
    // hd_* 의 내부 번호 91~98 은 뺀다 — flexContainer(28)의 별칭이라 표준 열거에 없다.
    // 28 은 남는다(Release 3 맞추기 1단계, 2026-12-15). 기동마다 update_cb_poa_csi 가
    // 다시 쓰므로 기존 설치의 cb 행도 재기동만으로 바뀐다.
    //
    // 복사본을 받는다 — 호출부가 배열을 만지면 전역이 오염된다.
    //
    // 길이 주의: cb.srt 는 varchar(255) 여야 한다(migrations/009). 좁으면
    // STRICT_TRANS_TABLES 에서 CSEBase 갱신이 실패한다.
    resource_Obj[rootnm].srt = type_resolver.advertised(ty_list);

    resource_Obj[rootnm].poa = [];
    resource_Obj[rootnm].poa.push('http://' + local_ip.address() + ':' + usecsebaseport);
//    resource_Obj[rootnm].poa.push('mqtt://' + local_ip.address() + ':' + use_mqtt_port + '/' + resource_Obj[rootnm].csi.replace('/', ''));
//    resource_Obj[rootnm].poa.push('coap://' + local_ip.address() + ':' + usecsebaseport);
//    resource_Obj[rootnm].poa.push('ws://' + local_ip.address() + ':' + usepxywsport);

    resource_Obj[rootnm].nl = '';
    resource_Obj[rootnm].ncp = '';
    resource_Obj[rootnm].cst = '1';

    // contentSerialization — 이 CSE 는 json 만 다룬다(xml·cbor 는 415-1, 4015). Release 3 의 CSEBase 속성이고
    // 컬럼은 024 가 만든다 — 그 이력이 있을 때(스위치)만 채운다. 기존 설치의 cb 행은 아래 기동 갱신이 채운다.
    var r3 = !!global.r3_attr_columns;
    if (r3) {
        resource_Obj[rootnm].csz = ['application/json'];
    }

    db_sql.select_ri_lookup(connection, resource_Obj[rootnm].ri, function (err, results_ri) {
        if(!err) {
            if(results_ri.length == 1) {
                // srv·csz 는 poa·csi 갱신 **뒤에** 쓰고 그다음에 콜백한다 — 콜백이 커넥션을 반납하므로 앞지르면
                // 반납한 커넥션에 문장이 남는다.
                var update_poa_then_csz = function (next) {
                    db_sql.update_cb_poa_csi(connection, JSON.stringify(resource_Obj[rootnm].poa), resource_Obj[rootnm].csi, JSON.stringify(resource_Obj[rootnm].srt), resource_Obj[rootnm].ri, function (err, results) {
                        if (err) {
                            next(err, results);
                            return;
                        }
                        db_sql.update_cb_srv(connection, resource_Obj[rootnm], function (verr) {
                            if (verr) {
                                // 기동을 막지 않는다 — srv 가 예전 목록으로 남을 뿐이다
                                console.error('[cb] srv 를 쓰지 못했다');
                            }
                            if (!r3) {
                                next(err, results);
                                return;
                            }
                            db_sql.update_cb_csz(connection, resource_Obj[rootnm], function (cerr) {
                                if (cerr) {
                                    // 기동을 막지 않는다 — csz 가 응답에서 빠질 뿐이다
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
                // db_sql.get_sri_sri(connection, resource_Obj[rootnm].pi, function (err, results) {
                //     if (!err) {
                        resource_Obj[rootnm].spi = '';
                        //resource_Obj[rootnm].sri = require('shortid').generate();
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
                //     }
                // });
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

