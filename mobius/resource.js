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
// req(ty=17) 는 논블로킹 요청의 임시 기록이었다. 논블로킹을 지원하지 않게
// 되면서 이 리소스를 만드는 경로가 사라져 핸들러째 걷어냈다.
var nod = require('./nod');
var mgo = require('./mgo');
var fcnt = require('./fcnt');

var security = require('./security');
var acp_observe = require('./acp_observe');
var acp_filter = require('./acp_filter');
// DB 파사드. 예전에는 db_action.js 라는 껍데기를 한 겹 거쳤다.
var db = require('./db');
// db_facade 라는 두 번째 이름이 있었다. 이제 같은 것이라 합쳤다.
var db_facade = db;
var db_sql = require('./sql_action');
var db_errors = require('./db/errors');
var shape = require('./shape');
var con_value = require('./con_value');   // cin con 을 저장한 타입으로 되돌린다 (makeObject)
var cin_window = require('./cin_window');   // 한도(mni · mbs) 밖 cin 을 숨기고, 경계를 내리기 전에 지운다

// moduleclass 약칭 -> sql_action 의 insert/update 함수 **이름**. cnd -> 약칭은
// shape.MODULE_CLASS 가 단일 진실원이고, 여기는 약칭 -> DB 함수만 안다.
// 문자열 표로 두고 db_sql[이름] 으로 늦게 묶는다 — 함수 참조를 표에 박으면
// 시험이 db_sql.insert_hd_* 를 갈아끼운 것이 안 먹고, 이름은 grep 에 잡힌다.
var HD_INSERT = {
    dooLk: 'insert_hd_dooLk', bat: 'insert_hd_bat', tempe: 'insert_hd_tempe', binSh: 'insert_hd_binSh',
    fauDn: 'insert_hd_fauDn', colSn: 'insert_hd_colSn', color: 'insert_hd_color', brigs: 'insert_hd_brigs'
};
var HD_UPDATE = {
    dooLk: 'update_hd_dooLk', bat: 'update_hd_bat', tempe: 'update_hd_tempe', binSh: 'update_hd_binSh',
    fauDn: 'update_hd_fauDn', colSn: 'update_hd_colSn', color: 'update_hd_color', brigs: 'update_hd_brigs'
};
var defaults = require('./defaults');
var et_rules = require('./et_rules');
var modified_attrs = require('./modified_attrs');
var sub_enc = require('./sub_enc');
var child_types = require('./child_types');
var attr_defaults = require('./attr_defaults');
var rid = require('./rid');

var _this = this;

// search_action 이 이 목록을 돌며 타입별 테이블을 조회한다. 여기에 있으면
// discovery 때마다 그 테이블을 한 번씩 읽는다.
//
// '17'(req)을 뺐다 — 논블로킹을 지원하지 않게 되면서 이 리소스를 만드는
// 경로가 없어졌으므로, 매 discovery 마다 req 테이블을 읽을 이유가 없다.
// 기존 배포에 남아 있는 행은 migrations/003-drop-req-table.js 가 걷어낸다.
global.ty_list = ['1', '2', '3', '4', '5', '9', '10', '13', '14', '16', '23', '24', '28', '46', '91', '92', '93', '94', '95', '96', '97', '98'];

var create_np_attr_list = {};
create_np_attr_list.acp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.csr = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.ae = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'aei'];
// li(locationID)는 Release 3 에서 생성·갱신 모두 불가다(NP NP) — 위치 정책이 채운다(2026-12-15).
create_np_attr_list.cnt = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cni', 'cbs', 'li'];
create_np_attr_list.cin = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cs'];
create_np_attr_list.sub = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.lcp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'loi', 'lost'];
create_np_attr_list.grp = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnm', 'mtv', 'ssi'];
create_np_attr_list.nod = ['ty', 'ri', 'pi', 'ct', 'lt', 'st'];
create_np_attr_list.smd = ['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'soe'];
// asd·sst 는 생성 불가다(Release 3 TS-0004 7.4.56) — 세션 상대가 갱신으로 채운다.
create_np_attr_list.mms =['ty', 'ri', 'pi', 'ct', 'lt', 'st', 'asd', 'sst'];
// req(17)의 속성표는 걷어냈다. 논블로킹을 지원하지 않게 되면서 이 리소스를
// 만드는 경로가 없고(ty_list / typeRsrc 에서 빠졌다), app.js 가 ty=17 요청을
// 405-2 로 막는다. 테이블도 migrations/003 이 지웠다.
// 표만 남겨 두면 "만들 수 있는 타입" 으로 읽힌다.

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

// 타입별 속성 목록은 mobius/attr_lists.js 에 있다 — 전역을 거기서 세운다.
var attr_lists = require('./attr_lists');

exports.t_isr = function (id, param1, param2, param3) {
    console.log(id, param1, param2, param3);
};

exports.set_rootnm = function (request, ty) {
    request.headers.rootnm = responder.typeRsrc[ty];
};

exports.remove_no_value = function (request, resource_Obj) {
    var rootnm = request.headers.rootnm;

    for (var index in resource_Obj[rootnm]) {
        if (resource_Obj[rootnm].hasOwnProperty(index)) {
            if (request.hash) {
                if (request.hash.split('#')[1] == index) {

                }
                else {
                    delete resource_Obj[rootnm][index];
                }
            }
            else {
                // cin 의 con 은 받은 타입 그대로 낸다 — 0 과 "0" 은 다르다(mobius/con_value.js).
                // 필수 속성이라 '' 도 값이다(2번 규칙), 지울 것이 없다.
                if (index === 'con') {
                }
                else if (typeof resource_Obj[rootnm][index] === 'boolean') {
                    resource_Obj[rootnm][index] = resource_Obj[rootnm][index].toString();
                }
                else if (typeof resource_Obj[rootnm][index] === 'string') {
                    if (resource_Obj[rootnm][index] === '' && index == 'pi') {
                        resource_Obj[rootnm][index] = null;
                    }
                    // 지울지는 responder 의 판정 하나로 정한다 — 필수 속성의
                    // '' · '[]' 는 값이라 남긴다(cin con:""). 응답 직전의
                    // typeCheckAction 도 같은 판정을 쓴다.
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
        if (resource_Obj.hasOwnProperty(index)) {
            resource_Obj[index] = resource_Obj[index].replace('/', '');
        }
    }
};

global.make_internal_ri = function (resource_Obj) {
    for (var index in resource_Obj) {
        if (resource_Obj.hasOwnProperty(index)) {
            // 문자열이 아니면 건드리지 않는다. 예전에는 .split 이 TypeError 를
            // 던졌는데, 호출부가 전부 DB 콜백 안이거나 security.check 안이라
            // 잡을 곳이 없어 **워커가 죽었다.** 그룹의 macp 에 숫자를 하나
            // 넣고 그 fanOutPoint 를 치면 재현된다(app.js 의 그룹 권한 검사가
            // macp 를 그대로 여기로 넘긴다).
            //
            // 값을 그대로 두면 뒤의 whereIn 에서 아무것과도 안 맞아 "그런 ACP 가
            // 없다" 로 처리된다 — 잘못된 값을 통과시키는 것이 아니다.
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

// 지원하지 않는 타입은 여기서 막아야 한다. create_action 아래의 insert_* 는
// 내부에서 insert_lookup 을 먼저 실행하므로, 그대로 흘려보내면 lookup 행만 남고
// 본문 insert 가 실패해 고아 행이 생긴다. 그 고아 행은 이후 discovery 를 깨뜨린다.
//
// **목록은 어댑터가 갖는다.** 예전에는 여기 SQLITE_SUPPORTED_TY 라는 이름으로
// 있었다 — 코어에, 한 백엔드 이름을 달고. 그래서 다른 백엔드가 다른 부분집합을
// 지원하려면 이 파일을 고쳐야 했고, 그것은 "어댑터 파일 하나로 붙는다" 가
// 깨지는 자리였다.
function check_db_support(ty) {
    // 제한이 없는 백엔드(MySQL)는 null 을 준다 — 그냥 통과한다.
    // 이 게이트는 501 을 내보내므로 반드시 fail-open 이어야 한다.
    // supportedResourceTypes() 는 던지지 않는 계약이다(db/index.js).
    var allowed = db_facade.supportedResourceTypes();
    if (allowed === null) {
        return true;
    }
    return allowed.indexOf(String(ty)) >= 0;
}

// 같은 AE-ID 로 다시 등록했다 — 4117(403-7). 단, 같은 rn 이면 rn 충돌(4105, 409-5)이 먼저다.
// 원문은 AE-ID 검사를 Recv-6.4(이름 충돌 검사)에 "덧붙인다"(TS-0004 7.4.5.2.1). 같은 rn 으로
// 다시 등록하는 클라이언트(nCube)는 4105 를 받아야 "이미 있다" 로 보고 조회로 넘어간다.
//
// 드라이버가 알려 주는 제약으로는 가를 수 없다. 같은 rn·같은 AE-ID 삽입에서 MySQL 은 lookup
// 의 PRIMARY 를, SQLite 는 lookup.sri UNIQUE 를 먼저 보고한다(2026-12-15 실측). 그래서 ri 가
// 이미 있는지 한 번 본다 — 실패한 등록에서만 도는 PK 조회 하나다. insert_ae 는 ae 삽입이
// 실패하면 자기가 넣은 lookup 행을 지운 뒤 부르므로 여기서 보이는 ri 는 남의 것이다.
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

function create_action(request, response, callback) {
    var rootnm = request.headers.rootnm;
    var ty = request.ty;
    var resource_Obj = request.resourceObj;
    var body_Obj = {};

    if (!check_db_support(ty)) {
        // 백엔드 이름을 적지 않는다 — 여기 'the sqlite backend' 라고 적혀 있었다.
        // 아래 create 의 같은 게이트(1065행 근처)는 'this backend' 라고 적어서
        // 두 로그가 서로 달랐다. 어느 쪽이든 이 게이트는 어댑터가 지원 목록을
        // 선언했을 때 걸리는 것이지 SQLite 라서 걸리는 것이 아니다.
        console.log('[create_action] ty=' + ty + ' is not supported by this backend');
        callback('501-2');
        return;
    }

    // 생성자(cr = X-M2M-Origin)는 cr 컬럼(11개 표 모두 varchar(45))에 들어간다. 넘으면 MySQL 이
    // 500 을 냈고 SQLite 는 받아서 두 백엔드가 갈렸다. 넓히지 않고 45 로 맞춘다(사용자 결정 A,
    // mobius/name_limits.js). 쓰기 직전이라 cr 을 채우는 빌더가 어디든 여기서 본다.
    var too_long_cr = name_limits.check_creator(resource_Obj[rootnm].cr);
    if (too_long_cr) {
        callback(too_long_cr);
        return;
    }

    if (ty == '1') {
        db_sql.insert_acp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '2') {
        //resource_Obj[rootnm].sri = resource_Obj[rootnm].aei;
        db_sql.insert_ae(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    // AE 의 sri 는 aei 다 — sri UNIQUE(019)가 ae.aei 보다 먼저 막는다
                    if(db_errors.isAeiDuplicate(results) || db_errors.isSriDuplicate(results)) {
                        ae_duplicate_code(request.db_connection, resource_Obj[rootnm].ri, callback);
                    }
                    else {
                        callback('409-5');
                    }
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '3') {
        db_sql.insert_cnt(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                var cnt_parent_rootnm = Object.keys(request.targetObject)[0];

                // 자식이 생겼으니 부모 stateTag 를 올린다.
                // 이 호출은 원래 useCert=='enable' 뒤에 있어 한 번도 실행되지 않았다
                // (mobius.js 가 'disable' 로 하드코딩). 플래그를 걷어내며 되살렸다.
                // 부모 st 갱신이 **끝난 뒤** 응답한다. 예전에는 빈 콜백을 주고 곧바로
                // callback('200') 을 불렀다 — 응답 뒤 정산기가 커넥션을 반납하는데 그
                // 위에서 이 UPDATE 가 아직 돌고 있었다(남은 일 §4.1, sgn.js 의 D17 과
                // 같은 유형). :455 의 update_parent_counters 가 옳은 모양이다.
                // 갱신 실패는 예전처럼 응답을 바꾸지 않는다 — 로그만 남긴다.
                db_sql.update_parent_st(request.db_connection,
                    request.targetObject[cnt_parent_rootnm], function (err) {
                        if (err) { console.log('[create_action] update_parent_st failed: ' + err); }
                        callback('200');
                    });
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '4') {
        // 20180322 removed <-- update stateTag for every resources
        var parent_rootnm = Object.keys(request.targetObject)[0];
        resource_Obj[rootnm].st = parseInt(request.targetObject[parent_rootnm].st, 10) + 1;
        request.targetObject[parent_rootnm].st = resource_Obj[rootnm].st;

        var cin_failed = function (results) {
            if (db_errors.isDuplicateKey(results)) {
                callback('409-5');
            }
            else {
                console.log('[create_action] create resource error ======== ' + (results && results.code));
                callback('500-4');
            }
        };

        // cin 삽입 트리거(028, MySQL)가 있으면 부모 cni · cbs · st 를 그 트리거가 cin insert 와 같은 문장에서 올린다.
        // 앱은 lookup · cin 두 insert 만 트랜잭션 하나로 보낸다 — 커밋(디스크 동기화)이 한 번이고, 부모 행 잠금은 마지막
        // 문장(cin insert)에서 잡혀 바로 커밋에서 풀린다. **묶어야 한다** — cin 삽입이 실패해 lookup 을 지우면 lookup 삭제
        // 트리거(026)가 삽입 트리거가 세지 않은 행을 뺀다. 트랜잭션이면 그 삭제째 되돌린다(migrations/028 머리말).
        if (global.cin_insert_trigger) {
            db_facade.transaction(request.db_connection, function (conn, finish) {
                db_sql.insert_cin(conn, resource_Obj[rootnm], finish);
            }, function (err, results) {
                if (err) { return cin_failed(results); }
                callback('200');
            });
            return;
        }

        db_sql.insert_cin(request.db_connection, resource_Obj[rootnm], (err, results) => {
            if (!err) {
                var cs = parseInt(resource_Obj[rootnm].cs, 10);
                var parent_ri = request.targetObject[parent_rootnm].ri;

                // 부모 카운터를 그 자리에서 올린다. 문장 두 개, 둘 다 PK 인덱스다.
                //
                // 예전에는 cnt_man 이 pi 별 델타를 메모리에 모아 1초 debounce 로
                // flush 했다. 배포 실측이 그 전제를 무너뜨렸다 — 전체 요청이
                // 초당 3.6건이고 컨테이너가 30,284개라 묶을 것이 없었다. 대신
                // 델타가 인메모리라 재시작하면 최대 11초분이 사라졌다.
                //
                // 한도(mni · mbs)를 넘어도 지우지 않는다 — 한도 밖 cin 은 읽을 때 숨고(mobius/cin_window.js,
                // TS-0004 7.4.7.2.1, ATS DMR_CRE_007 · 008) 주기 스윕이 지운다(mobius/periodic_jobs.js). 생성 요청 안에서
                // 지우던 판(옛 cin_limit.js)은 같은 컨테이너에 몰린 요청들이 같은 행의 잠금을 줄지어 기다려 꼬리 지연이
                // 길었다(2026-12-18 사용자 결정).
                db_sql.update_parent_counters(request.db_connection, parent_ri, cs,
                    function () {
                        results = null;
                        callback('200');
                    });
            }
            else {
                cin_failed(results);
            }
        });
    }
    else if (ty == '9') {
        db_sql.insert_grp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '10') {
        db_sql.insert_lcp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '13') {
        if (resource_Obj[rootnm].mgd == 1001) {
            db_sql.insert_fwr(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else if (resource_Obj[rootnm].mgd == 1006) {
            db_sql.insert_bat(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else if (resource_Obj[rootnm].mgd == 1007) {
            db_sql.insert_dvi(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else if (resource_Obj[rootnm].mgd == 1008) {
            db_sql.insert_dvc(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else if (resource_Obj[rootnm].mgd == 1009) {
            db_sql.insert_rbo(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else {
            // 다섯(1001 fwr · 1006 bat · 1007 dvi · 1008 dvc · 1009 rbo) 중
            // 어느 것도 아닌 mgd 다. 형제 분기와 같게 **코드만 돌려준다.**
            //
            // ── 예전에는 여기서 응답을 직접 보냈다 (2026-09-04 에 고쳤다)
            //
            //     body_Obj = {};
            //     body_Obj['dbg'] = "this resource of mgmtObj is not supported";
            //     responder.response_result(request, response, 400, body_Obj, 4000,
            //                               request.url, body_Obj['dbg']);
            //     callback('0', resource_Obj);
            //
            // response_result 의 시그니처는 여섯 개인데(request, response,
            // status, rsc, cap, callback) 일곱 개를 넘겼다. 넷째부터 한 칸씩
            // 당겨져 **rsc 자리에 객체가** 가고(-> X-M2M-RSC: [object Object])
            // **callback 자리에 request.url 문자열이** 갔다(-> callback() 에서
            // TypeError -> 워커 사망). 게다가 응답을 보내고 callback('0') 까지
            // 불러서, 카탈로그에 없는 '0' 이 위로 올라가 이중 정산이 됐다.
            //
            // 같은 밀림을 app.js 의 check_grp 에서도 겪었다(그쪽 주석에 재현법
            // 이 있다). 거기서도 해결은 "호출부가 응답하게 두고 이 호출을
            // 지운다" 였다.
            //
            // ── 지금 도달하지 않는다. 그래도 고친 이유
            //
            // mgmtObj 구체 타입(fwr/bat/dvi/dvc/rbo)은 typeRsrc 에 없어서
            // type_resolver 가 400-3 으로 먼저 끊는다 — **일부러 막아 둔 것**
            // 이고 그 근거는 type_resolver.js 의 그 자리 주석에 있다.
            // 실측(2026-09-04): 정상 조합 fwr+1001 조차 400-3 이다.
            //
            // 즉 이 자리는 mgmtObj 를 여는 날 처음 밟힌다. 그날 [object Object]
            // 헤더와 워커 사망이 기다리고 있으면 안 된다. **덫을 치우는 것이다.**
            //
            // 문구는 그대로다 — 카탈로그의 400-53 이 글자까지 같고, mgmtObj
            // update 경로 두 곳이 이미 그 코드를 쓴다.
            callback('400-53');
        }
    }
    else if (ty == '28' || ty == '98' || ty == '97' || ty == '96' || ty == '95' || ty == '94' || ty == '93' || ty == '92' || ty == '91') {
        // moduleclass 약칭. 디바이스(fcnt)가 아니면서 null 이면 모르는 짝이다.
        var hd = shape.hd_short(rootnm, resource_Obj[rootnm].cnd);
        if (rootnm == 'fcnt' && resource_Obj[rootnm].cnd.includes('org.onem2m.home.device.')) {
            db_sql.insert_fcnt(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else if (hd !== null) {
            // 여덟 갈래 (rootnm == 'hd_X' && cnd == '...Y') -> insert_hd_X 가 여기
            // 있었다. 콜백 본문은 여덟이 글자까지 같았다. 짝 판정은 shape.hd_short,
            // 함수 선택은 HD_INSERT 이름 표다. 1단계 5번(2026-09-05).
            db_sql[HD_INSERT[hd]](request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    if (db_errors.isDuplicateKey(results)) {
                        callback('409-5');
                    }
                    else {
                        console.log('[create_action] create resource error ======== ' + results.code);
                        callback('500-4');
                    }
                }
            });
        }
        else {
            callback('405-15');
        }
    }
    else if (ty == '14') {
        db_sql.insert_nod(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '16') {
        db_sql.insert_csr(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '23') {
        db_sql.insert_sub(request.db_connection, resource_Obj[rootnm], (err, results) => {
            if (!err) {
                // 부모 lookup 행의 subl 사본을 여기서 갱신하던 자리다(update_subl —
                // 트랜잭션 + 행 잠금). 알림 라우팅의 원천이 sub 테이블로 옮겨진 뒤로
                // (2026-09-05) 사본은 아무도 읽지 않으므로 갱신도 하지 않는다. 방금
                // 들어간 sub 행이 곧 발송 목록이다.
                // 스펙: docs/superpowers/specs/2026-09-05-notification-routing-source-design.md
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '24') {
        db_sql.insert_smd(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else if (ty == '46') {
        // multimediaSession(Release 3). 옛 sid(sessionID)는 규격에 없어 뺐다(migrations/023).
        db_sql.insert_mms(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                if (db_errors.isDuplicateKey(results)) {
                    callback('409-5');
                }
                else {
                    console.log('[create_action] create resource error ======== ' + results.code);
                    callback('500-4');
                }
            }
        });
    }
    else {
        callback('400-36');
    }
}


function build_resource(request, response, callback) {
    var body_Obj = request.bodyObj;
    var rootnm = request.headers.rootnm;
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    if (body_Obj[rootnm]['rn'] == 'latest' || body_Obj[rootnm]['rn'] == 'oldest' || body_Obj[rootnm]['rn'] == 'ol' || body_Obj[rootnm]['rn'] == 'la') {
        callback('405-16');   // 예약어 rn — OPERATION_NOT_ALLOWED(4005), ATS DMR_CRE_010·011
        return;
    }

    // 타임스탬프만으로 만들면 같은 밀리초에 들어온 두 건이 같은 rn 을 갖고,
    // rn 은 그대로 ri(PK)가 되므로 뒤엣것이 409 로 실패한다.
    // 실측: CIN 40건 동시 POST 중 23건 유실. mobius/rid.js 주석 참고.
    resource_Obj[rootnm].rn = rid.next_rn(request.ty);
    if (request.headers['x-m2m-nm'] != null && request.headers['x-m2m-nm'] != '') {
        resource_Obj[rootnm].rn = request.headers['x-m2m-nm'];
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
    resource_Obj[rootnm].pi = url.parse(request.url).pathname;
    resource_Obj[rootnm].ri = resource_Obj[rootnm].pi + '/' + resource_Obj[rootnm].rn;
    // 스키마 폭(rn 45 · 경로 200)을 넘으면 여기서 400 — MySQL 의 "Data too long" 500 이 되지 않게
    var too_long = name_limits.check(resource_Obj[rootnm].rn, resource_Obj[rootnm].ri);
    if (too_long) {
        callback(too_long);
        return;
    }
    resource_Obj[rootnm].ct = moment().utc().format('YYYYMMDDTHHmmss');
    resource_Obj[rootnm].lt = resource_Obj[rootnm].ct;
    resource_Obj[rootnm].st = 0;
    // et 를 명시하지 않으면 사실상 만료하지 않는다 (mobius/defaults.js 주석 참조).
    resource_Obj[rootnm].et = defaults.DEFAULT_ET;
    if (request.ty == '3') {
        resource_Obj[rootnm].mni = '3153600000';
    }

    if (request.ty == '4') {
        resource_Obj[rootnm].cs = '0';
        resource_Obj[rootnm].cnf = '';
    }

    if (ty_list.includes(request.ty.toString())) {
        // ty_list 에는 있는데 속성표에는 없는 타입이 있다 — cb(5)와 mgo(13)다.
        // 그대로 두면 create_np_attr_list[rootnm] 이 undefined 이고
        // .includes 가 TypeError 를 낸다. 여기는 db.getConnection 콜백 안이라
        // uncaughtException 핸들러도 없어 워커가 죽고 빌린 커넥션도 새어 나간다.
        //
        // 실측: POST /Mobius/<nod> 에 {"m2m:mgo":{...}} 하나로 워커가 죽었다.
        // mgo 는 추상 타입이라 표가 없는 것이 맞다 — 구체 타입(fwr/bat/dvi/dvc/rbo)
        // 에는 표가 있다. 즉 이것은 '표를 채워야 할 누락' 이 아니라
        // '도달하면 안 되는 조합' 이므로 거절이 옳다.
        if (!create_np_attr_list.hasOwnProperty(rootnm)) {
            console.log('[build_resource] 속성표가 없는 리소스 이름이다: ' + rootnm + ' (ty=' + request.ty + ')');
            callback('405-15');
            return;
        }

        var mandatory_check_count = 0;

        // check Not_Present and check Option and check Mandatory
        for (var attr in body_Obj[rootnm]) {
            if (body_Obj[rootnm].hasOwnProperty(attr)) {
                if (create_np_attr_list[rootnm].includes(attr)) {
                    callback('400-22');
                    return;
                }
                // 024 가 만든 컬럼에 저장하는 속성 — 이력이 없는 DB 에는 그 컬럼이 없다(attr_lists.R3_COLUMNS)
                else if (attr_lists.r3_unavailable(rootnm, attr)) {
                    callback('400-25');
                    return;
                }
                else {
                    if (create_opt_attr_list[rootnm].includes(attr)) {
                    }
                    else {
                        if (create_m_attr_list[rootnm].includes(attr)) {
                            // null 은 값이 아니다 — 필수 속성을 null 로 보낸 것은 안 보낸 것과 같다.
                            // 거르지 않으면 null 이 필수로 세어져 타입 핸들러까지 가고, 거기서
                            // 역참조로 워커가 죽었다(cin 의 con · fcnt 의 cnd, 2026-12-08 실측).
                            // ae 의 api·rr 은 죽지 않고 DB 에서 500 이 났다.
                            if (body_Obj[rootnm][attr] == null) {
                                callback('400-26');
                                return;
                            }
                            if(attr === 'pvs') {
                                if(body_Obj[rootnm][attr].hasOwnProperty('acr')) {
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
    // et — 지난 값·틀린 형식은 거절하고, 그 밖은 받은 값(안 주면 기본값)이다. 부모 et 는 보지 않는다
    // (사용자 결정 2026-12-17, mobius/et_rules.js 머리말).
    var et_got = et_rules.for_create(body_Obj[rootnm].et, et_rules.now());
    if (et_got.code) {
        callback(et_got.code);
        return;
    }
    resource_Obj[rootnm].et = et_got.et;
    resource_Obj[rootnm].lbl = (body_Obj[rootnm].lbl) ? body_Obj[rootnm].lbl : attr_defaults.of(rootnm, 'lbl');
    resource_Obj[rootnm].at = (body_Obj[rootnm].at) ? body_Obj[rootnm].at : attr_defaults.of(rootnm, 'at');
    resource_Obj[rootnm].aa = (body_Obj[rootnm].aa) ? body_Obj[rootnm].aa : attr_defaults.of(rootnm, 'aa');

    // Release 3 의 새 속성(024 의 컬럼)은 보낸 것만 옮긴다 — 저장·반환만 하고 기본값이 없다.
    // 보내지 않은 것은 SQL 이 컬럼을 쓰지 않아 NULL 로 남고, 응답에서 빠진다.
    (attr_lists.R3_COLUMNS[rootnm] || []).forEach(function (a) {
        if (body_Obj[rootnm][a] != null) {
            resource_Obj[rootnm][a] = body_Obj[rootnm][a];
        }
    });

    switch (request.ty) {
        case '1':
            acp.build_acp(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '2':
            ae.build_ae(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '3':
            cnt.build_cnt(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '4':
            cin.build_cin(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '9':
            grp.build_grp(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '10':
            lcp.build_lcp(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '13':
            mgo.build_mgo(request, response, resource_Obj, body_Obj, function (code) {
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
            fcnt.build_fcnt(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '14':
            nod.build_nod(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '16':
            csr.build_csr(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '23':
            sub.build_sub(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '24':
            smd.build_smd(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        case '46':
            mms.build_mms(request, response, resource_Obj, body_Obj, function (code) {
                callback(code);
            });
            break;
        default: {
            callback('405-15');
            return;
        }
    }
}

exports.create = function (request, response, callback) {
    var rootnm = request.headers.rootnm;

    // **게이트는 여기다.** create_action 에도 같은 검사가 있지만 그것만으로는
    // 늦다 — build_resource 아래의 타입별 빌더가 먼저 DB 를 친다.
    //
    // 실측(등가성 하네스, SQLite): grp(9) 생성이 501 이 아니라 500 "database
    // error" 로 나갔다. build_grp -> update_route -> select_csr_like 가
    // `select * from csr` 를 쏘는데 mobiusdb_sqlite.sql 에는 csr 테이블이 없다.
    // 그 실패는 로그도 안 남기고 500-1 로 뭉개져서, 클라이언트는 "이 백엔드가
    // 이 타입을 안 받는다" 대신 "DB 가 고장났다" 를 듣는다.
    //
    // 예전에는 안 보였다. db_action.getResult 가 usesqlite 와 무관하게 항상
    // MySQL 로 나갔기 때문이다(241f553 에서 파사드로 옮기며 사라진 동작).
    // 즉 SQLite 모드에서 grp 를 만들면 조용히 MySQL 의 csr 을 읽고 있었다.
    if (!check_db_support(request.ty)) {
        console.log('[create] ty=' + request.ty + ' is not supported by this backend');
        callback('501-2');
        return;
    }

    // rcn 9(modified attributes)는 요청한 값과 견준다 — acpi 정규화·빌더가 본문을 고치기 전에 뜬다
    var requested = (request.query && request.query.rcn == 9) ? modified_attrs.snapshot(request.bodyObj[rootnm]) : null;

    // acpi 를 실제로 보낸 요청에만 붙는다. 안 보내면 질의가 한 번도 안 나간다
    // (배포 34,313 비-CIN 행 중 acpi 가 채워진 것은 2건이다).
    var body = request.bodyObj && request.bodyObj[rootnm] ? request.bodyObj[rootnm] : {};
    if (!body.hasOwnProperty('acpi')) {
        build_and_create();
        return;
    }
    validate_acpi(request, response, body.acpi, function (code, normalized) {
        if (code) {
            callback(code);
            return;
        }
        // 정규화한 값으로 갈아끼운다. build_resource 가 이 값을 그대로 쓴다.
        body.acpi = normalized;
        build_and_create();
    });

    function build_and_create() {
    build_resource(request, response, function (code) {
        if(code === '200') {
            var resource_Obj = request.resourceObj;

            resource_Obj[rootnm].spi = request.targetObject[Object.keys(request.targetObject)[0]].sri;
            // 짧은 id 는 short_ri 가 만든다 — 옛 '시각 + 난수 세 자리' 는 워커끼리 겹쳤다 (ri/sri 설계 메모 §3 A1)
            resource_Obj[rootnm].sri = short_ri.generate(request.ty + '-');

            if(resource_Obj[rootnm].ty == 2) {
                resource_Obj[rootnm].sri = resource_Obj[rootnm].aei;
            }

            create_action(request, response, (code) => {
                if(code === '200') {
                    var made = request.resourceObj[rootnm];
                    // 커넥션이 살아 있는 동안 남긴다 — 응답 뒤에는 반납된다.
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

                    if(request.ty != 23) {
                        sgn.check(request, request.resourceObj[rootnm], 3, function (code) {

                        });
                    }

                    if (request.query.rt == 3) {
                        response.header('Content-Location', request.resourceObj[rootnm].ri.replace('/', ''));
                    }

                    // 여기서 시맨틱 브로커로 POST 하던 것을 걷어냈다 (2026-08-31).
                    // 사용자가 브로커를 쓰지 않기로 했다. semanticDescriptor(ty=24)
                    // 리소스 자체는 그대로 만들어지고 저장된다 — 이 호출은
                    // fire-and-forget 이라 응답 코드에 영향을 준 적도 없다.

                    // req(ty=17) 를 만들었을 때 202 를 돌려주던 분기는 걷어냈다.
                    // 논블로킹을 지원하지 않게 되면서 req 를 만드는 경로가 없고,
                    // '202-1'/'202-2' 를 받아 응답하는 곳도 없다.
                    {
                        if (request.query.rcn == 2) { // hierarchical address
                            request.headers.rootnm = 'uri';
                            var resource_Obj = {};
                            resource_Obj.uri = {};
                            resource_Obj.uri = request.resourceObj[rootnm].ri;
                            resource_Obj.uri = resource_Obj.uri.replace('/', ''); // make cse relative uri
                            request.resourceObj = resource_Obj;

                            // rcn=2 는 uri 하나 — single 모양. 결과가 인자로 올라간다. 2단계 9번.
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: 'uri', body: request.resourceObj });
                        }
                        else if (request.query.rcn == 3) { // hierarchical address and attributes
                            request.headers.rootnm = rootnm;
                            request.resourceObj.rce = {};
                            request.resourceObj.rce.uri = request.resourceObj[rootnm].ri;
                            request.resourceObj.rce.uri = request.resourceObj.rce.uri.replace('/', ''); // make cse relative uri
                            request.resourceObj.rce[rootnm] = request.resourceObj[rootnm];
                            delete request.resourceObj[rootnm];

                            // rcn=3 은 rce 모양 — 옛 라우트가 '201-3' 을 보고 rcn3 갈래를 골랐다.
                            callback(null, { rsc: 'CREATED', shape: 'rce', rootnm: rootnm, body: request.resourceObj });
                        }
                        else if (request.query.rcn == 9) { // modified attributes — CSE 가 넣거나 요청과 다르게 정한 것만
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: rootnm, body: request.resourceObj,
                                keep: modified_attrs.keys(request.resourceObj[rootnm], requested, null) });
                        }
                        else {
                            callback(null, { rsc: 'CREATED', shape: 'single', rootnm: rootnm, body: request.resourceObj });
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

// discovery 요청 파라미터를 정규화한다.
//
// 예전에는 여기서 트리 전체의 부모 목록을 레벨별로 긁어 왔다
// (search_parents_lookup). 이제 search_lookup 이 재귀 CTE 한 문장으로
// 자손을 직접 뽑으므로 그 사전 탐색이 필요 없다 — 배포 서버에서 이 단계만
// 25회 왕복 / 626ms 였고, 레벨당 2,000개 상한 때문에 큰 트리에서는 결과가
// 조용히 잘리기까지 했다.
//
// 남은 일은 뒤 단계가 의존하는 질의 파라미터 보정뿐이라 DB 를 건드리지 않는다.
function presearch_action(request, response, pi_list, found_parent_list, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(resource_Obj)[0];

    // cty 는 받지 않는다. **DB 를 건드리기 전에 끊는다.**
    //
    // 이 필터는 cin.cnf 와 정확 일치로 견주는데, cnf 에는 클라이언트가 보낸
    // 값만 들어가고 대부분 비어 있다(배포 표본). 그래서 답이 거의 언제나
    // 틀리고, 게다가 cnf 에 인덱스가 없어 후보를 건당 찾아간다 —
    // 배포 EXPLAIN 으로 한 subtree 에서 rows 27,084,214 다.
    //
    // 예전에는 그 질의를 던지고 30초 상한에 걸려 500-6 이 나갔다. 30초를
    // 태운 뒤에 "범위를 좁혀라" 라고 말하는 셈이었는데, 범위를 좁혀도 답은
    // 여전히 틀린다. 지원하지 않는다고 먼저 말하는 편이 정직하다.
    //
    // sza / szb 는 그대로 받는다. **빠르기 때문이 아니다.**
    //
    // 여기 "cs 는 cin_ri_idx(pi, ri, cs) 에 담겨 있어 인덱스만으로 끝난다"
    // 고 적혀 있었다. **배포 EXPLAIN 으로 거짓임이 확인됐다** — 옵티마이저는
    // cin_ri_idx 가 아니라 PRIMARY(ri, pi) 로 조인하고, InnoDB 에서 PRIMARY 는
    // 곧 행이라 후보마다 클러스터드 인덱스를 찾아간다. cs 를 보든 cnf 를 보든
    // 비용이 같았다(mobius/sql_action.js 의 같은 자리 주석에 실측이 있다).
    //
    // 하필 이 문장이 "무엇을 DB 에 보내기 전에 끊을 것인가" 를 정하는 자리에
    // 근거로 적혀 있었다. 다음 사람이 이 줄을 읽고 sza 를 안전한 것으로
    // 취급하게 된다 — 이 저장소가 네 번 겪은 함정과 같은 배치다.
    //
    // **진짜 이유는 답이 맞는가다.** cnf 는 값이 대부분 비어 있어 cty 필터가
    // 조용히 틀린 답을 낸다. cs 는 서버가 채우므로 답이 맞다. 느린 것은
    // 별도로 다뤘다 — lookup.cs 로 옮겨 조인을 없앴다(마이그레이션 012).
    if (request.query.cty != null) {
        callback('400-65');
        return;
    }

    // 내용 기반 탐색(cfs · cfq)은 구현하지 않는다 — 원문대로 NOT_IMPLEMENTED 로 답한다(TS-0004
    // 7.3.3.17.13.2). 예전에는 두 조건을 버리고 거르지 않은 결과를 냈다. cin con 을 JSON 경로로
    // 훑어야 해서 cin(6,200만 행)에서 인덱스를 탈 수 없다(Release 3 맞추기 결정 E7, 2026-12-15).
    if (request.query.cfs != null || request.query.cfq != null) {
        callback('501-6');
        return;
    }

    request.query.cni = '0';

    // ty=2(AE)는 CSE 바로 아래에만 있다. 더 내려갈 이유가 없다.
    if (request.query.ty == '2') {
        request.query.lvl = '1';
    }

    // la 는 "이 컨테이너의 최신 CIN N건" 이다.
    //
    // **컨테이너에만 적용되고, 대상은 그 컨테이너의 직속 CIN 이다.**
    // 그래서 여기서 ty=4 와 lvl=1 을 못박는다. 그러면 질의가 "부모 하나 +
    // ty 고정" 이 되어 인덱스가 정렬을 그대로 준다 — 배포 실측으로
    // MySQL 이 Backward index scan 을 골라 0.00초다.
    //
    // 안 박으면 골격 전체를 훑고 **타입 무관하게** 최신 N 건을 고른다.
    // 실제 결함이 둘이었다(배포 실측 2026-09-01):
    //   - 컨테이너 2,806개에 걸친 전역 정렬이 되어 filesort -> 30초 상한 500
    //   - CIN 이 아닌 리소스(구독 등)도 결과에 섞였다
    // 여러 부모에 걸친 ORDER BY 는 인덱스로 못 푼다(MySQL/SQLite 동일).
    //
    // 컨테이너가 아닌 대상에 la 를 걸면 ty=4 + lvl=1 이 자연히 0건을 준다.
    // "la 는 컨테이너에만 적용된다" 가 그대로 성립하므로 따로 분기하지 않는다.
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

function search_action(request, response, seq, resource_Obj, ri_list, strObj, presearch_Obj, callback) {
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
                    //strObj += ('\"' + responder.typeRsrc[ty_list[ty]] + '-' + i + '\": ' + JSON.stringify(search_Obj[i]));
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
                search_action(request, response, seq, resource_Obj, ri_list, strObj, presearch_Obj, function (rsc, strObj) {
                    callback(rsc, strObj);
                    return '0';
                });
            }
        }
        else {
            /*spec_Obj = {};
            spec_Obj['dbg'] = spec_Obj.message;
            responder.response_result(request, response, 500, spec_Obj, 5000, request.url, spec_Obj['dbg']);
            callback('0', resource_Obj);
            return '0';*/
            callback('1', strObj);
            return '0';
        }
    });
}

// ae csz 를 목록으로 읽는다. 저장 모양이 판마다 달랐다 — 6a294c2(릴리즈 3.1.3)까지 insert_ae 가
// 배열을 그대로 바인딩해서 MySQL 에는 첫 원소만 평문('application/json'), SQLite 에는
// '[object Object]' 가 남았다. 953fe5a 부터 JSON 목록으로 저장하는데, 이 함수 전까지는 그 옛 행을
// PUT 하면 JSON 문자열('"application/json"' · '"[object Object]"')로 다시 썼다.
// 옛 행은 다른 설치처의 DB 에 있을 수 있어 마이그레이션 대신 여기서 받는다 — 평문·JSON 문자열은
// 원소 하나의 목록(옛 MySQL 이 남긴 것이 첫 원소다), '[object Object]' 는 원래 값이 없어 빈 목록.
// 다음 PUT 이 JSON 목록으로 다시 쓴다(test/csz-legacy.test.js).
// 로그를 남기지 않는다 — 고칠 수 있는 모양이라 읽을 때마다 찍으면 소음이다.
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

// makeObject 가 고친 행에 붙이는 표시. 같은 행을 다시 받으면 아무것도 하지 않는다 — gta(anyType)는
// 푼 값이 다시 문자열일 수 있어("123"), 한 번 더 풀면 숫자가 된다. 저장된 JSON 글과 푼 문자열은 모양으로
// 가를 수 없어 행 단위로 막는다. 열거되지 않는 Symbol 이라 for-in · Object.keys · JSON 에 나오지 않는다
// (JSON 으로 복사한 사본에는 없다 — 사본을 다시 makeObject 하는 곳은 없다).
var MADE = Symbol('makeObject');

global.makeObject = function (obj) {
    if(getType(obj) == 'object') {
        if (obj[MADE]) {
            return;
        }
        Object.defineProperty(obj, MADE, { value: true });
        // cin 의 con — 저장할 때 적은 타입(con_type)으로 되돌린다. 표시가 없는 옛 행은 지금까지처럼
        // 읽는다(JSON 모양이면 객체). con_type 은 저장소의 표시라 응답에 내지 않는다 —
        // 행을 select * 로 읽으므로 여기서 지우지 않으면 그대로 샌다(mobius/con_value.js).
        if (obj.hasOwnProperty('con')) {
            obj.con = con_value.decode(obj.con, obj.con_type);
        }
        delete obj.con_type;
        for(var attr in obj) {
            if (obj.hasOwnProperty(attr)) {
                if((getType(obj[attr]) == 'object' || getType(obj[attr]) == 'array')) {
                }
                else {
                    if (attr == 'csz') {
                        obj.csz = read_csz(obj.csz);
                    }
                    // subl(부모 행의 구독 사본)이 여기 있었다 — 컬럼째 지웠다(015, 2026-09-06).
                    else if (attr == 'aa' || attr == 'at' || attr == 'lbl' || attr == 'srt' || attr == 'nu' || attr == 'acpi' || attr == 'poa' || attr == 'enc'
                        || attr == 'bn' || attr == 'pv' || attr == 'pvs' || attr == 'mid' || attr == 'uds' || attr == 'cas' || attr == 'macp'
                        || attr == 'rels' || attr == 'srv' || attr == 'mi' || attr == 'osd' || attr == 'asd') {
                        try {
                            //console.log(attr);
                            if((obj[attr] == null) || (obj[attr] == '')) {
                                obj[attr] = '[]';
                            }

                            obj[attr] = JSON.parse(obj[attr]);
                        }
                        catch (e) {
                            console.log(e.message);
                        }
                    }
                    // Release 3 의 새 목록·복합 속성(024) — JSON 으로 저장한다. gta(anyType)도 JSON 이다.
                    // **NULL 은 NULL 그대로 둔다.** 위 갈래처럼 빈 목록으로 바꾸면, 갱신이 읽은 행(targetObject)을 그대로
                    // SQL 에 넘기므로 보내지 않은 속성이 PUT 마다 NULL → '[]' 로 바뀐다. 응답에서는 둘 다 빠진다.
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
    var rootnm = request.headers.rootnm;
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    callback('1', resource_Obj);
}

function search_resource(request, callback) {
    var rootnm = 'agr';
    request.headers.rootnm = 'agr';
    var resource_Obj = {};
    resource_Obj[rootnm] = {};

    callback('1', resource_Obj);
}

exports.retrieve = function (request, response, callback) {
    request.resourceObj = JSON.parse(JSON.stringify(request.targetObject));
    var rootnm = Object.keys(request.targetObject)[0];

    var ty = request.resourceObj[rootnm].ty;
    var resource_Obj = request.resourceObj;

    if (request.query.fu == 2 && request.query.rcn == 1) {
        // 컨테이너의 cni · cbs 는 보이는 cin 만 센다 — 한도 밖 cin 은 숨는다(mobius/cin_window.js). 넘지 않았으면 질의가 없다.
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

            // 결과가 인자로 올라간다 — 코드 '200' 이 아니라 결과 객체다. 본문은
            // 이 시점의 request.resourceObj 그대로(심는 곳은 안 건드렸다). 모양은
            // 옛 라우트가 '200' 을 보고 고르던 response_result 와 같다. 2단계 8번.
            callback(null, { rsc: 'OK', shape: 'single', rootnm: request.headers.rootnm, body: request.resourceObj });
        });
    }
    // 여기 있던 smf(시맨틱 필터) 분기를 걷어냈다 (2026-08-31).
    //
    // 외부 시맨틱 브로커에 물어보는 경로였는데, 사용자가 그 브로커를 쓰지
    // 않기로 했다. 주소가 mobius.js 에 사설 IP 로 박혀 있었고 배포에서
    // 닿지도 않았다 — 이 분기로 들어오면 아웃바운드 타임아웃(기본 10초)을
    // 다 쓰고 404-2 가 나갔다.
    //
    // 이제 ?smf= 가 와도 그 파라미터를 무시하고 **일반 discovery 로 떨어진다.**
    // 400 을 주지 않는 이유: smf 는 oneM2M 표준 파라미터이고, 우리가 그
    // 기능을 제공하지 않는 것이지 요청이 잘못된 것이 아니다. 거절하면
    // 지금까지 10초 뒤 404 를 받던 클라이언트가 즉시 400 을 받게 되는데,
    // 어느 쪽도 원하는 답이 아니라면 결과를 주는 쪽이 낫다.
    else {
        // 이 갈래가 낼 수 있는 모양은 둘뿐이다 — fu=1 이면 uril, rcn=4/5/6 이면 grouped.
        // 라우트 게이트는 GET 에 rcn=7 도 통과시키므로(옛 조건식 그대로) fu=2&rcn=7 이
        // 여기까지 온다. 예전에는 discovery 를 **다 돌린 뒤** 카탈로그에 없는 '400' 을
        // 올려 500 이 나갔다(남은 일 §3.1). 돌리기 전에 카탈로그 코드로 거절한다.
        if (request.query.fu != 1 &&
            !(request.query.rcn == 4 || request.query.rcn == 5 || request.query.rcn == 6)) {
            callback('400-44');
            return;
        }

        request.headers.rootnm = 'agr';


        var found_parent_list = [];
        var ri_list = [];
        // 부모 목록을 미리 모으지 않는다 — search_lookup 이 재귀 CTE 로
        // 루트 아래를 직접 훑는다. lvl 도 그 안에서 처리된다.
        var pi_list = [resource_Obj[rootnm].ri];
        var foundObj = {};

        presearch_action(request, response, pi_list, found_parent_list, function (code) {
            if (code == '200') {
                var cur_d = moment().add(1, 'd').utc().format('YYYY-MM-DD HH:mm:ss');
                db_sql.search_lookup(request.db_connection, resource_Obj[rootnm].ri, request.query, request.query.lim, pi_list, 0, foundObj, 0, request.query.cni, cur_d, 0, function (code, search_info) {
                    if (code === '200') {
                        db_sql.select_spec_ri(request.db_connection, foundObj, 0, function (code) {
                            if(code !== '200') { return callback(code); }
                            // 한도 밖 cin 을 뺀다(mobius/cin_window.js) — ACP 필터와 같이 SQL 뒤에서 거른다. 그래서 한 쪽이
                            // lim 보다 짧을 수 있고 CTO 는 SQL 이 읽은 행 수 그대로다(ACP 필터와 같다). rcn=4·5·6 은 결과의
                            // 컨테이너 행도 cni · cbs 를 보이는 것으로 고친다. 넘은 컨테이너가 없으면 질의가 없다.
                            cin_window.filter_found(request.db_connection, foundObj, request.query.fu != 1,
                                function (werr, wstat) {
                            if (werr) {
                                console.error('[discovery] 숨은 cin 거르기 실패 — 결과를 내보내지 않는다: ' +
                                    db_errors.text(wstat));
                                return callback('500-1');
                            }
                            // 탐색은 요청 대상 하나만 검사하고 결과를 그대로 냈다.
                            // 그래서 AE 아래 컨테이너 하나만 잠가도 그 경로가
                            // 상위 탐색 결과에 나왔다 — 내용은 안 새고 이름·구조·
                            // 개수·생성 시각이 샜다. select_spec_ri 뒤라 cr 이
                            // 이미 붙어 있다(평가기의 no_acp_row · no_acr_cr 이 본다).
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
                                    ' origin=' + log_safe.origin(request.headers['x-m2m-origin']) +
                                    ' url=' + request.url);
                            }
                            {
                                // 결과가 잘렸으면 알린다 (oneM2M: CTS=1 은 부분 결과,
                                // CTO 는 이어받을 오프셋).
                                //
                                // 판정은 **SQL 이 건 한도를 정확히 채웠는가** 다.
                                // 예전에는 세 가지가 틀렸다:
                                //   1. 상수 max_lim(2000)과 비교해서 lim<2000 요청은
                                //      결과가 잘려도 아무 신호를 못 받았다
                                //   2. la 요청의 실효 한도는 query.la 인데 그걸 안 봤다
                                //   3. select_spec_ri 가 고아 행을 걷어낸 **뒤**의 건수를
                                //      썼다. DB 는 그만큼을 이미 건너뛰었으므로 다음
                                //      오프셋이 모자라 클라이언트가 앞을 다시 읽는다
                                // search_lookup 이 SQL 에 실제로 건 한도와 돌려준 행 수를
                                // 그대로 넘겨주므로 판정이 SQL 과 어긋날 수 없다.
                                if (search_info && search_info.limit > 0 &&
                                    search_info.rows >= search_info.limit) {
                                    response.header('X-M2M-CTS', 1);
                                    response.header('X-M2M-CTO',
                                        search_info.offset + search_info.rows);
                                }

                                // lbl 로 찾으면서 ty 를 안 주면 CIN 을 뺀다.
                                // like 는 인덱스를 못 타서 안 빼면 후보가
                                // 1억4,560만 행이 되고 30초 상한에 걸린다.
                                //
                                // **조용히 좁히지 않는다.** CIN 의 레이블은
                                // 실제로 쓰이므로, 안 찾아본 것과 없는 것을
                                // 구별할 수 있어야 한다. 찾으려면 ty=4 를 주고
                                // 대상을 좁힌다.
                                if (search_info && search_info.skippedCin) {
                                    response.header('X-M2M-Partial-Scope', 'ty!=4');
                                    console.log('[discovery] lbl 검색에 ty 가 없어 CIN 을 뺐다 ' +
                                        '(찾으려면 ty=4 와 더 좁은 대상) url=' + request.url);
                                }

                                // drt(Desired Identifier Result Type)는 discovery 의 주소 형식이다 — 2 면
                                // 비구조 주소(밖으로 나가는 ri 인 sri, 빗금이 없다), 그 밖(없음 · 1 · 모르는 값)은
                                // 구조 주소(TS-0004 7.3.3.17.11 NOTE 2, ATS DIS_004 · DIS_010 · DIS_011).
                                // 잘못된 값을 거절하지 않는 것은 다른 discovery 인자와 같다(sanitize_discovery_query).
                                var unstructured = (request.query.fu == 1 && request.query.drt == 2);
                                if (Object.keys(foundObj).length >= 1) {
                                    for (var index in foundObj) {
                                        if (foundObj.hasOwnProperty(index)) {
                                            ri_list.push(unstructured ? foundObj[index].sri : foundObj[index].ri);
                                        }
                                    }
                                }

                                if (request.query.fu == 1) {
                                    request.headers.rootnm = 'uril';
                                    if (!unstructured) { make_cse_relative(ri_list); }
                                    request.resourceObj = {};
                                    request.resourceObj.uril = {};
                                    request.resourceObj.uril = ri_list;

                                    // fu=1 은 uril 모양 — 옛 search_result 가 rootnm 으로 갈랐다. 2단계 8번.
                                    callback(null, { rsc: 'OK', shape: 'uril', rootnm: 'uril', body: request.resourceObj });
                                }
                                else if (request.query.rcn == 4 || request.query.rcn == 5 || request.query.rcn == 6) {
                                    request.headers.rootnm = 'rsp';
                                    request.resourceObj = JSON.parse(JSON.stringify(foundObj));
                                    _this.remove_no_value(request, request.resourceObj);

                                    // rcn=4/5/6 은 grouped 모양(rootnm 'rsp'). 2단계 8번.
                                    callback(null, { rsc: 'OK', shape: 'grouped', rootnm: request.headers.rootnm, body: request.resourceObj });
                                }
                                else {
                                    // 위의 앞선 거절 때문에 도달하지 않는다. 남겨 두는 것은 방어 —
                                    // 카탈로그에 없는 '400' 을 올리면 500 이 된다.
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
        if (body_Obj[rootnm].hasOwnProperty(attr)) {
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

function update_action(request, response, callback) {
    var rootnm = request.headers.rootnm;
    var resource_Obj = request.resourceObj;
    var ty = request.ty;
    var body_Obj = {};

    if (ty == '1') {
        db_sql.update_acp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '2') {
        db_sql.update_ae(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '3') {
        // 한도를 **높이면** 숨어 있던 cin(옛 한도 밖)이 다시 보이게 된다 — 새 한도를 쓰기 전에 지운다(mobius/cin_window.js).
        // 정리는 DB 의 지금 한도(옛 한도)로 경계를 구하므로 그 사이 들어온 cin 까지 맞다. 낮추는 PUT 은 지우지 않는다 —
        // 숨고, 주기 스윕이 지운다. 정리에 예산이 없다: 끝까지 지우지 않고 한도를 올리면 남은 것이 다시 보인다.
        var before = request.targetObject && request.targetObject[rootnm];
        var raises = !!before && (parseInt(resource_Obj[rootnm].mni, 10) > parseInt(before.mni, 10) ||
                                  parseInt(resource_Obj[rootnm].mbs, 10) > parseInt(before.mbs, 10));
        var purge_first = raises ? function (cb) { cin_window.purge(request.db_connection, resource_Obj[rootnm].ri, {}, cb); }
                                 : function (cb) { cb(null); };
        purge_first(function (perr, pres) {
            if (perr) {
                console.log('[update_action] ty=' + ty + ' 숨은 cin 정리 실패: ' + db_errors.text(pres));
                return callback('500-1');
            }
            db_sql.get_cni_count(request.db_connection, resource_Obj[rootnm], function (cni, cbs, st) {
                resource_Obj[rootnm].cni = cni;
                resource_Obj[rootnm].cbs = cbs;
                resource_Obj[rootnm].st = st + 1;
                db_sql.update_cnt(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (err) {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        return callback('500-1');
                    }
                    // 응답의 cni · cbs 는 보이는 cin 만 — update_cnt 는 둘을 쓰지 않으므로 저장값과 상관없다.
                    cin_window.present(request.db_connection, resource_Obj[rootnm], function (verr, vres) {
                        if (verr) {
                            console.log('[update_action] ty=' + ty + ' 보이는 cin 을 세지 못했다: ' + db_errors.text(vres));
                        }
                        callback('200');
                    });
                });
            });
        });
    }
    else if (ty == '9') {
        db_sql.update_grp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '10') {
        db_sql.update_lcp(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '13') {
        if (responder.mgoType[resource_Obj[rootnm].mgd] == rootnm) {
            if (resource_Obj[rootnm].mgd == 1001) {
                db_sql.update_fwr(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (!err) {
                        callback('200');
                    }
                    else {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        callback('500-1');
                    }
                });
            }
            else if (resource_Obj[rootnm].mgd == 1006) {
                db_sql.update_bat(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (!err) {
                        callback('200');
                    }
                    else {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        callback('500-1');
                    }
                });
            }
            else if (resource_Obj[rootnm].mgd == 1007) {
                db_sql.update_dvi(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (!err) {
                        callback('200');
                    }
                    else {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        callback('500-1');
                    }
                });
            }
            else if (resource_Obj[rootnm].mgd == 1008) {
                // **옛 위치인자 시그니처가 여기만 남아 있었다.**
                //
                // update_dvc 는 형제들(update_fwr/bat/dvi/rbo)과 같이
                // (connection, obj, callback) 로 바뀌었는데 이 호출부만 안 고쳤다.
                // 그래서 obj 자리에 lt 문자열이, callback 자리에 acpi JSON 문자열이
                // 들어갔다. 재현 결과:
                //
                //   update_dvc undefined: 11ms          ← obj.ri 가 undefined
                //   TypeError: callback is not a function
                //
                // 그 throw 는 update_lookup 의 콜백 **안**에서 난다. 실제 DB 는
                // 비동기라 try 로 감쌀 수 있는 자리가 아니고, 곧장 미처리 예외가
                // 되어 **워커가 죽는다.** mgd=1008(dvc) 를 PUT 하는 요청이
                // 하나만 와도 그 워커가 내려간다.
                db_sql.update_dvc(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (!err) {
                        callback('200');
                    }
                    else {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        callback('500-1');
                    }
                });
            }
            else if (resource_Obj[rootnm].mgd == 1009) {
                db_sql.update_rbo(request.db_connection, resource_Obj[rootnm], function (err, results) {
                    if (!err) {
                        callback('200');
                    }
                    else {
                        console.log('[update_action] ty=' + ty + ' error: ' +
                                    (results.driverCode || results.code) + ' / ' + results.message);
                        callback('500-1');
                    }
                });
            }
            else {
                callback('400-53');
            }
        }
        else {
            callback('400-51');
        }
    }
    else if (ty == '28' || ty == '98' || ty == '97' || ty == '96' || ty == '95' || ty == '94' || ty == '93' || ty == '92' || ty == '91') {
        // UPDATE 는 cnd 만 본다 — rootnm 은 안 본다. 옛 코드의 비대칭이고 그대로 둔다.
        var hd = shape.cnd_short(resource_Obj[rootnm].cnd);
        if (resource_Obj[rootnm].cnd.includes('org.onem2m.home.device.')) {
            db_sql.update_fcnt(request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    console.log('[update_action] ty=' + ty + ' error: ' +
                                (results.driverCode || results.code) + ' / ' + results.message);
                    callback('500-1');
                }
            });
        }
        else if (hd !== null) {
            // 여덟 갈래 (cnd == '...Y') -> update_hd_X 가 여기 있었다. 1단계 5번.
            db_sql[HD_UPDATE[hd]](request.db_connection, resource_Obj[rootnm], function (err, results) {
                if (!err) {
                    callback('200');
                }
                else {
                    console.log('[update_action] ty=' + ty + ' error: ' +
                                (results.driverCode || results.code) + ' / ' + results.message);
                    callback('500-1');
                }
            });
        }
        else {
            callback('400-53');
        }
    }
    else if (ty == '14') {
        db_sql.update_nod(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '16') {
        db_sql.update_csr(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '23') {
        db_sql.update_sub(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                // 부모 lookup 행을 다시 읽어 subl 사본의 항목을 갈아 끼우던 자리다
                // (배포의 "낡은 nu 194건" 이 여기서 났다). 원천이 sub 테이블로 옮겨진
                // 뒤로(2026-09-05) 사본은 읽히지 않으므로 갱신도, 부모 조회도 없다 —
                // 방금 고친 sub 행이 곧 발송 목록이다.
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '24') {
        db_sql.update_smd(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else if (ty == '46') {
        db_sql.update_mms(request.db_connection, resource_Obj[rootnm], function (err, results) {
            if (!err) {
                callback('200');
            }
            else {
                console.log('[update_action] ty=' + ty + ' error: ' +
                            (results.driverCode || results.code) + ' / ' + results.message);
                callback('500-1');
            }
        });
    }
    else {
        callback('400-52');
    }
}

// create_resource 를 여기서 지웠다 (2026-09-04). **다시 넣지 말 것.**
//
// 53줄짜리 함수였고 **아무도 부르지 않았다** — 저장소 전체 고정 문자열
// 검색에 정의 한 줄만 나왔고, export 도 없고, 이 파일에는 eval 이나
// new Function, this[...] 같은 동적 호출 수단도 없다.
//
// ── 살아 있는 쌍둥이가 따로 있다
//
// 같은 일(NP / Optional / Mandatory 속성 검증)을 build_resource 가 한다.
// 같은 표(create_np_attr_list · create_opt_attr_list · create_m_attr_list)를
// 쓰고, 네 갈래가 그대로 대응된다:
//
//     지운 것 (옛 방식)                 build_resource (지금)
//     필수 속성 누락  -> 400 + dbg      callback('400-26')
//     NP 속성 존재    -> 400 + dbg      callback('400-22')
//     정의 안 된 속성 -> 400 + dbg      callback('400-25')
//     ty_list 밖      -> 405 + dbg      callback('405-5')
//
// 생성 경로는 app.js 의 authorize_and_run(..., resource.create, ...) 에서
// exports.create -> build_resource -> create_action 으로 간다. 지운 함수는
// 그 사슬 어디에도 없었다.
//
// ── 왜 남겨 두면 안 됐나
//
// 옛 방식은 **응답을 직접 보냈다.** 그것도 인자가 밀린 채로:
//
//     responder.response_result(request, response, 400, body_Obj, 4000,
//                               request.url, body_Obj['dbg']);
//
// 시그니처는 (request, response, status, rsc, cap, callback) 여섯 개다.
// 일곱 개를 넘기니 넷째부터 한 칸씩 당겨져 rsc 자리에 객체가 가고
// (-> X-M2M-RSC: [object Object]) callback 자리에 request.url 문자열이
// 간다(-> callback() 에서 TypeError -> 워커 사망).
//
// **같은 부류를 app.js 의 check_grp 에서 이미 한 번 겪었다** — 그 주석
// (app.js 의 fanOutPoint 판정 부분)에 재현법까지 적혀 있다. 죽은 코드로
// 남겨 두면 다음 사람이 이것을 본보기로 삼는다.
//
// 되살릴 일이 생기면 build_resource 를 고치는 것이 맞다.

// acpi 직렬화 길이 한도. lookup.acpi 가 varchar(200) 이다.
// ri 가 22자면 7개(176자)까지 들어가고 8개는 201자라 넘친다.
var ACPI_MAX_JSON = 200;

/**
 * acpi 를 검증하고 내부 ri 표기로 정규화한다.
 *
 * 지금까지 acpi 는 존재·타입·개수 무엇도 검사하지 않고 클라이언트 원문 그대로
 * 저장됐다. 그 결과가 셋이다.
 *
 *   - 없는 ACP 를 가리켜도 200 이다. 그러면 잠금이 "생성자만 통과" 로 조용히
 *     풀리는데 아무 로그도 없다. 배포의 /Mobius/sch8 이 그 상태다.
 *   - 8개째부터 varchar(200) 을 넘겨 400 이 아니라 **HTTP 500** 이 난다.
 *     500 은 서버 오류라 운영자가 원인을 못 찾는다.
 *   - 숫자를 넣으면 make_internal_ri 의 .split 이 TypeError 를 던져 워커가 죽는다.
 *   - 절대/SP상대/CSE상대 세 표기가 그대로 저장돼 역참조 조회가 조용히 어긋난다.
 *
 * **새로 쓰는 값만 본다.** 이미 저장된 acpi 는 건드리지 않는다.
 *
 * @param opts.maxJson  직렬화 길이 한도. 기본은 lookup.acpi 의 varchar(200).
 *                      grp.macp 는 mediumtext 라 더 넉넉하다.
 * @param callback callback(null, normalized) 통과 / callback(code) 거부
 */
global.validate_acpi = function (request, response, acpi, opts, callback) {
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

    // **원소 수를 먼저 막는다.** get_ri_list_sri 는 원소마다 질의를 한 번씩
    // 내므로, 개수를 안 보면 클라이언트가 배열 하나로 질의 수천 건을 만든다.
    // 길이 검사는 sri 해석이 끝난 뒤에야 할 수 있어서(짧은 sri 가 긴 ri 로
    // 풀린다) 그 전에 값싼 상한을 하나 둔다.
    //
    // 한도는 직렬화 한도에서 나온다 — 원소 하나가 최소 세 글자("x",)라고 보면
    // maxJson 을 넘길 수 없는 개수의 상한이 이만큼이다. 정상 사용(ACP 7개,
    // 그룹 macp 도 한 자리)에는 걸리지 않는다.
    var max_count = Math.max(8, Math.ceil(maxJson / 3));
    if (acpi.length > max_count) {
        console.log('[acp] reject 400-62 — 원소가 ' + acpi.length + '개다 (상한 ' + max_count + ')');
        callback('400-62');
        return;
    }

    var given = acpi.slice();
    make_internal_ri(given);

    var ri_list = [];
    get_ri_list_sri(request, response, given, ri_list, 0, function (code) {
        if (code !== '200') {
            callback(code);
            return;
        }

        // 중복은 거부하지 않고 조용히 없앤다 — mid 의 remove_duplicated_mid 와 같은 취급.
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
                // 어느 것이 없는지는 응답에 못 담는다(msg 가 정적이다). 로그에 남긴다.
                console.log('[acp] reject 400-63 — 없는 ACP 를 가리킨다: ' + missing.join(', '));
                callback('400-63');
                return;
            }

            callback(null, normalized);
        });
    });
};

/**
 * acpi 를 바꿀 권한이 있는가.
 *
 * @param acpi     **지금 걸려 있는** acpi. 새로 걸 것이 아니다.
 * @param newAcpi  새로 걸 acpi (관측용). 없으면 관측만 건너뛴다.
 */
function check_acp_update_acpi(request, response, acpi, cr, newAcpi, callback) {
    if (typeof newAcpi === 'function') { callback = newAcpi; newAcpi = undefined; }

    // 이미 ACP 가 걸려 있으면 그 ACP 의 pvs 가 정한다. oneM2M 의 selfPrivileges 다.
    if (acpi.length > 0) {
        security.check(request, response, '1', acpi, '4', cr, function (code) {
            callback(code);
        });
        return;
    }

    // ACP 가 안 걸린 리소스에 처음 붙이는 자리. acpiAttachPolicy 가 open 이면 인증된 아무나 남의 리소스에
    // 자기 ACP 를 붙여 잠글 수 있고, ACP 가 걸리면 생성자도 그 ACP 로만 판정하므로(2026-12-18) 생성자가
    // 밀려난다 — 되돌릴 수 있는 것은 수퍼유저뿐이다. 그래서 기본은 creator(생성자·수퍼유저만)다.
    // 배포 acp_audit 의 부착 59건 중 생성자가 아닌 쪽이 붙인 것은 검증용 _vf_ae 40건뿐이었다.
    //
    // 붙이는 것이 없으면(acpi 를 안 보낸 갱신 · 빈 목록) 정책을 보지 않는다 — 대상 권한은 앞에서 봤다.
    // 안 보낸 갱신도 이 함수를 지나므로(update_resource 의 run_acp_check([])), 이 줄이 없으면 creator 에서
    // 생성자가 아닌 쪽의 모든 갱신이 403 이다(cr 이 없는 ACP 는 언제나 — ATS 12건, test/acpi-attach-policy).
    var from = request.headers['x-m2m-origin'];
    var target_ri = request.url ? request.url.split('?')[0] : '';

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

// 갱신에서 속성을 null 로 보내면 "그 속성을 지워라" 다(oneM2M). 지운 리소스는 처음부터 그
// 속성 없이 만든 리소스와 같아야 하므로, 생성 때 채우는 값으로 돌아간다.
//
//   생성 필수 속성(create_m_attr_list)    400-72 — 지울 수 없다
//   cnt 의 mni·mbs                        보존 정책 값(cnt.retention_default)
//   생성 기본값이 있는 속성(attr_defaults)  그 값
//   그 밖                                 null 그대로 — 생성 때도 아무것도 안 채운다
//
// 2026-12-08 실측 — null 을 그대로 저장하려 했더니 NOT NULL 컬럼(et · apn · or · mni · mbs ·
// mia · li · gn · lou)은 DB 에서 500, 필수 속성(smd dcrp·dsp · nod ni · csr rr · mms asd)은
// 200 으로 비었고, sub 의 enc 는 200 뒤에 그 구독의 알림이 조용히 끊겼다.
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
// 시험용 — 생성 분기(삽입 실패를 사유 코드로 가르는 자리)를 실제 DB 로 돌린다
exports._create_action = create_action;
// 시험용 — 갱신 검사(속성 표 · null 지우기 · mms 의 5215)를 DB 없이 돈다
exports._update_resource = update_resource;
// 시험용 — acpiAttachPolicy 판정(test/acpi-attach-policy)
exports._check_acp_update_acpi = check_acp_update_acpi;
// 시험용 — 생성 검사와 타입 빌더(속성 표 · Release 3 새 속성의 스위치)를 DB 없이 돈다
exports._build_resource = build_resource;
// 시험용 — 컨테이너 갱신 · cin 삭제가 숨은 cin 을 먼저 지우는지 실제 DB 로 돈다(test/cin-window)
exports._update_action = update_action;
exports._delete_action = delete_action;

function update_resource(request, response, callback) {
    var rootnm = request.headers.rootnm;
    var body_Obj = request.bodyObj;
    var resource_Obj = {};
    resource_Obj[rootnm] = request.targetObject[Object.keys(request.targetObject)[0]];

    if (ty_list.includes(request.ty.toString())) {
        // build_resource 와 같은 이유의 방어다. UPDATE 쪽이 더 넓다 —
        // CREATE 는 부모-자식 검증이 cb 를 먼저 막아 주지만 UPDATE 에는
        // 그런 관문이 없다.
        //
        // 실측: PUT /Mobius/<아무 리소스> 에 {"m2m:cb":{"lbl":["x"]}} 하나로
        // 워커가 죽었다. 본문을 {"m2m:cb":{"acpi":[...]}} 로 하면
        // updates_beyond_acpi 가 ACP 검사까지 건너뛰므로 인증만 되면 누구나 할 수 있었다.
        if (!update_np_attr_list.hasOwnProperty(rootnm)) {
            console.log('[update_resource] 속성표가 없는 리소스 이름이다: ' + rootnm + ' (ty=' + request.ty + ')');
            callback('405-15');
            return;
        }

        var mandatory_check_count = 0;

        // check Not Present and check Option and check Mandatory
        for (var attr in body_Obj[rootnm]) {
            if (body_Obj[rootnm].hasOwnProperty(attr)) {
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
                            // update_body 가 본문 값을 그대로 옮기므로 여기만 바꾸면 된다
                            body_Obj[rootnm][attr] = gone.value;
                        }

                        if(attr === 'nu') {
                            if(body_Obj[rootnm][attr].length === 0) {
                                callback('400-24');
                                return;
                            }
                        }
                        // pv/pvs 는 acp 의 **옵션** 속성이라 아래 mandatory 분기의
                        // pvs 검사에 영영 닿지 않았다(update_m_attr_list.acp 가 []).
                        // 그래서 pvs 를 {} 로 바꾸는 UPDATE 가 그대로 통과했고,
                        // acp 테이블에 cr 컬럼이 없어 그 순간 수퍼유저 말고는
                        // 아무도 그 ACP 를 못 고치게 됐다.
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
                                if(body_Obj[rootnm][attr].hasOwnProperty('acr')) {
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

        // multimediaSession(46) — 세션이 ONLINE(sst 2)이면 sst 를 1(OFFLINE)로 바꾸지 않는 갱신은 osd·asd 를
        // 바꿀 수 없다(TS-0004 7.4.56.2.3, 5215). resource_Obj 는 아직 저장된 값이다(update_body 는 뒤에 돈다).
        // 본문의 sst:null 은 위에서 기본값 1 로 바뀌었으므로 OFFLINE 으로 바꾸는 것으로 센다.
        if (rootnm === 'mms' && String(resource_Obj[rootnm].sst) === '2' &&
            (body_Obj[rootnm].hasOwnProperty('osd') || body_Obj[rootnm].hasOwnProperty('asd')) &&
            String(body_Obj[rootnm].sst) !== '1') {
            callback('403-8');
            return;
        }

        // 구독 — 갱신 뒤의 nct 가 갱신 뒤의 enc 와 맞는가(4 는 net 6 이 있을 때만, 400-86), 본문 enc 의 chty 가 구독한
        // 리소스의 자식 타입인가(TS-0004 7.4.8.2.3 Recv-6.5, 400-85). 모양은 입구가 봤다(mobius/sub_enc.js, 4단계 2026-12-16).
        // 구독한 리소스(부모)의 타입은 chty 를 보낸 갱신에서만 읽는다. 부모 행이 없으면(옛 데이터) 막지 않는다.
        if (rootnm === 'sub') {
            var sub_body = body_Obj[rootnm];
            var enc_after = sub_body.hasOwnProperty('enc') ? sub_body.enc : resource_Obj[rootnm].enc;
            var nct_after = sub_body.hasOwnProperty('nct') ? sub_body.nct : resource_Obj[rootnm].nct;
            var nct_code = sub_enc.check_nct(nct_after, enc_after);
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
                    check_et();
                });
                return;
            }
        }
        check_et();

        function check_et() {
        // et — 지난 값·틀린 형식만 거절한다. 앞당기든 늦추든 받은 값이고 자식은 보지 않는다(사용자 결정
        // 2026-12-17, mobius/et_rules.js 머리말). 본문의 et:null 은 위에서 기본값(2099)으로 바뀌었다.
        if (body_Obj[rootnm].hasOwnProperty('et')) {
            var et_got = et_rules.for_update(body_Obj[rootnm].et, et_rules.now());
            if (et_got.code) {
                callback(et_got.code);
                return;
            }
        }
        after_et();
        }

        function after_et() {
        // macp 도 같은 길로 권한 검사에 들어간다(app.js 의 그룹 팬아웃이
        // security.check 에 macp 를 그대로 넘긴다). 검증을 안 하면 원소에
        // 숫자 하나로 워커가 죽는다.
        if (body_Obj[rootnm].hasOwnProperty('macp')) {
            validate_acpi(request, response, body_Obj[rootnm].macp, { maxJson: 2000 },
                function (mcode, mnorm) {
                    if (mcode) { return callback(mcode); }
                    body_Obj[rootnm].macp = mnorm;
                    after_macp();
                });
            return;
        }
        after_macp();

        function after_macp() {
        if (!body_Obj[rootnm].hasOwnProperty('acpi')) {
            run_acp_check([]);
            return;
        }

        // **지금 걸려 있는** acpi 로 권한을 본다. 새로 걸 ACP 가 아니다 —
        // 새 값으로 보면 "내가 만든 ACP 를 붙이겠다" 가 언제나 통과한다.
        // resource_Obj 는 아직 DB 에서 읽은 그대로다(update_body 는 뒤에 돈다).
        var existingAcpi = resource_Obj[rootnm].acpi;

        // acpi 만 바꾸는 PUT 도 여기를 지난다 — app.js 가 건너뛰는 것은
        // authorize_and_run(대상 리소스 권한)이지 update_resource 가 아니다.
        validate_acpi(request, response, body_Obj[rootnm].acpi, function (code, normalized) {
            if (code) {
                callback(code);
                return;
            }
            // update_body 가 body 값을 그대로 옮기므로 여기만 갈아끼우면 된다.
            body_Obj[rootnm].acpi = normalized;
            run_acp_check(existingAcpi, normalized);
        });

        function run_acp_check(updateAcpiList, newAcpi) {
        check_acp_update_acpi(request, response, updateAcpiList, resource_Obj[rootnm].cr, newAcpi, function (code) {
            if (code === '1') {
                update_body(rootnm, body_Obj, resource_Obj); // (attr == 'aa' || attr == 'poa' || attr == 'lbl' || attr == 'acpi' || attr == 'srt' || attr == 'nu' || attr == 'mid' || attr == 'macp')

                resource_Obj[rootnm].st = (parseInt(resource_Obj[rootnm].st, 10) + 1).toString();
                resource_Obj[rootnm].lt = moment().utc().format('YYYYMMDDTHHmmss');

                // 그룹의 mid 를 바꾸면 cnm 을 다시 세고, mt 가 mixed 가 아니면 새 멤버의 타입을 검사한다
                // (TS-0001 10.2.7.4, Release 3 맞추기 6단계 2026-12-18 — mobius/grp.js 의 validate_members).
                // mt · csy 는 갱신할 수 없으니 저장된 값이다. ABANDON_GROUP 이면 400-34(4110)로 거절하고 그룹은 그대로 둔다.
                // 갱신 뒤 멤버 수가 mnm 을 넘으면 400-33(6010 MAX_NUMBER_OF_MEMBER_EXCEEDED, TS-0004 7.4.13.2.3, ATS GMG_UPD_007 · 008).
                if (rootnm === 'grp' && (body_Obj[rootnm].hasOwnProperty('mid') || body_Obj[rootnm].hasOwnProperty('mnm'))) {
                    var group = resource_Obj[rootnm];
                    if (body_Obj[rootnm].hasOwnProperty('mid')) {
                        group.cnm = group.mid.length.toString();
                    }
                    if (parseInt(group.mnm, 10) < parseInt(group.cnm, 10)) {
                        callback('400-33');
                        return;
                    }
                }
                if (rootnm === 'grp' && body_Obj[rootnm].hasOwnProperty('mid')) {
                    if (String(group.mt) !== '0') {
                        grp.validate_members(request.db_connection, request.headers['x-m2m-origin'], group, function (gcode) {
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

// acpi / pv / pvs 가 실제로 바뀐 경우에만 이력을 남긴다.
//
// **setImmediate 로 미루지 않는다.** 미루면 그 사이 응답이 나가고
// request.db_connection 이 풀에 반납된다. 반납된 핸들로 질의하면 그 커넥션을
// 이미 빌려 간 **다른 요청의 트랜잭션 안으로** INSERT 가 섞여 들어가고,
// 그쪽이 롤백하면 이력이 조용히 사라진다. 최악은 남의 트랜잭션을 방해하는 것이다.
//
// 대신 값이 실제로 바뀐 경우에만 부른다. 배포에서 acpi 를 바꾸는 요청은
// 사실상 없으므로(채워진 행 2개) 일상 트래픽에 INSERT 가 늘지 않는다.
// insert_acp_audit 은 best-effort 라 실패해도 요청을 실패시키지 않는다 —
// 감사 때문에 운영이 멈추면 감사부터 꺼진다.
function record_acp_change(request, op, before, after, ri, ty, cr, done) {
    var cb = done || function () {};
    if (global.acp_audit === 'off') { return cb(); }
    if (JSON.stringify(before) === JSON.stringify(after)) { return cb(); }

    db_sql.insert_acp_audit(request.db_connection, {
        op: op, ri: ri, ty: ty,
        origin: request.headers ? request.headers['x-m2m-origin'] : undefined,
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

exports.update = function (request, response, callback) {
    var rootnm = request.headers.rootnm;
    var updateObj = request.targetObject;

    // rootnm 은 **본문**의 루트 이름이고 updateObj 는 **대상 행**의 타입으로
    // 키가 잡힌 객체다. 둘이 어긋나면 updateObj[rootnm] 이 undefined 다.
    //
    // app.js 의 check_type_update_resource 관문은 이것을 못 잡는다. 거기서
    // 대조하는 request.ty 는 방금 그 본문에서 뽑은 값이라 본문끼리 비교하는
    // 항등식이기 때문이다. 그래서 대상이 AE 인데 {"m2m:cnt":{...}} 를 PUT 하면
    // 바로 아래 updateObj['cnt'].aei 에서 워커가 죽었다 — 요청 한 줄로
    // 재현되고, 본문이 acpi 만 건드리면 ACP 검사도 건너뛴다.
    if (!updateObj[rootnm]) {
        console.log('[update] 본문 루트(' + rootnm + ')가 대상 행의 타입(' +
                    Object.keys(updateObj).join(',') + ')과 다르다: ' + request.url);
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

    // rcn 9(modified attributes)의 응답과 알림의 "갱신된 속성"(구독 enc 의 atr · nct 2, sub_enc.updated_attrs)은
    // 갱신 전 값과 요청한 값에 견준다 — update_resource 가 대상 행과 본문(null → 기본값)을 제자리에서 고치기 전에 뜬다
    var rcn9 = !!(request.query && request.query.rcn == 9);
    var before_all = modified_attrs.snapshot(updateObj[rootnm]);
    var requested = modified_attrs.snapshot(request.bodyObj[rootnm]);

    // update_resource 가 resourceObj 를 새로 만들기 전에 옛 값을 붙잡는다.
    var before_acpi = acpi_of(updateObj[rootnm]);
    var before_pv = updateObj[rootnm].pv;
    var before_pvs = updateObj[rootnm].pvs;

    update_resource(request, response, function (code) {
        if(code === '200') {
            update_action(request, response, function (code) {
                if (code == '200') {
                    var now = request.resourceObj[rootnm];
                    // 커넥션이 살아 있는 동안 남긴다 — 응답 뒤에는 반납된다.
                    record_acp_change(request, 'acpi_set', before_acpi, acpi_of(now),
                        now.ri, ty, now.cr, function () {
                    record_acp_change(request, 'acp_update',
                        ty == 1 ? { pv: before_pv, pvs: before_pvs } : null,
                        ty == 1 ? { pv: now.pv, pvs: now.pvs } : null,
                        now.ri, ty, now.cr, function () {

                    _this.remove_no_value(request, request.resourceObj);

                    // 갱신된 속성을 함께 넘긴다 — 구독 enc 의 atr 와 nct 2(갱신된 속성만 담는다)가 쓴다
                    sgn.check(request, request.resourceObj[rootnm], 1, function (code) {

                    }, sub_enc.updated_attrs(request.resourceObj[rootnm], requested, before_all));

                    // 결과가 인자로 올라간다 — 옛 라우트가 '200' 을 보고 result 200/2004 를 골랐다. 2단계 9번.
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

// update_cnt_by_delete 는 여기 있었다. pi 로 부모를 조회한 뒤
// update_parent_by_delete 를 부르는 래퍼였는데, 삭제 경로가 바로 위 select_lookup
// 으로 이미 부모를 들고 있어서 같은 행을 두 번 읽고 있었다. 호출부에서 직접
// update_parent_by_delete 를 부르도록 바꾸고 제거했다.

// 자식을 가질 수 없는 타입은 background subtree 삭제가 필요 없다. 어느 타입이 자식을 가질 수 있는지는
// 부모·자식 타입 표(child_types.has_children)가 정한다 — 손으로 적은 목록(1·4·9·23)이 표와 달리 ACP · 그룹 · cin 을
// 자식 없는 타입으로 둬서, 그 아래 구독 · semanticDescriptor 의 lookup 행이 남아 경로로 그대로 읽혔다(2026-12-18,
// ATS 실행마다 4개, test/delete-subtree-types). 배포의 HTTP DELETE 는 30일 236건이라 cin 삭제에 붙는 정리 한 번은 짐이 아니다.

// R4 방식 비동기 subtree 삭제: 응답은 루트 행 삭제 직후 나가고,
// 자손은 별도 커넥션으로 백그라운드 삭제한다. 도중에 프로세스가 죽어
// 고아 행이 남으면 자동으로 치우지 않는다 — 관리 콘솔의 "미연결 리소스"(count_orphan_lookup ·
// select_orphan_page)로 사람이 본다. delete_orphan_lookup 의 주기 실행은 뺐다(app.js 의 같은 자리 주석).
function delete_descendants_background(root_ri, attempt) {
    attempt = attempt || 1;

    // 커넥션은 파사드가 준다. 예전에는 SQLite 면 run(null) 로 갔는데, 그것은
    // 커넥션 원천이 MySQL 풀로 고정되어 있어 SQLite 모드가 그 풀을 안 건드리게
    // 하려던 우회였다. 원천이 파사드로 옮겨졌으니 그 우회가 필요 없다.
    {
        db.getConnection(function (code, connection) {
            if (code === '200') {
                run(connection);
            }
            else {
                // 커넥션을 못 빌렸다. 예전에는 5초마다 무한히 다시 시도했고
                // 로그가 없어, 풀이 고갈된 동안 이 재시도가 몇 개나 돌고 있는지
                // 알 수 없었다. 횟수를 세어 남기고, 일정 횟수 뒤에는 포기한다 —
                // 포기해도 고아 정리로 치울 수 있고, 영원히 도는 것보다 낫다.
                if (attempt >= 12) {          // 5초 x 12 = 1분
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
                // 자손 목록을 못 만들었다. 루트는 이미 지워졌으므로 그 아래가
                // 통째로 고아가 된다. 예전에는 조용히 return 했다.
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
                // 예전에는 이 code 를 아예 보지 않았다. 삭제가 중간에 멈춰도
                // 흔적이 없어서, 고아가 왜 생기는지 물어도 답할 근거가 없었다.
                //
                // 원인 후보는 여럿이다 — 워커 16개가 겹치는 서브트리를 동시에
                // 지울 때의 InnoDB 데드락, 대형 서브트리의 60초 쿼리 타임아웃,
                // 커넥션 끊김. 어느 것인지는 로그를 봐야 안다.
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

function delete_action(request, response, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(request.resourceObj)[0];

    // 한도를 넘은 컨테이너에서 보이는 cin 을 지우면 보이는 칸이 하나 비어 숨어 있던 cin 하나가 다시 보인다 — 숨은 cin 을
    // 먼저 지운다(mobius/cin_window.js). 넘지 않았으면 cnt PK 한 행을 읽고 끝난다. 숨은 cin 자신은 대상 조회가 404 로 막는다.
    if (String(resource_Obj[rootnm].ty) === '4' && resource_Obj[rootnm].pi) {
        cin_window.purge(request.db_connection, resource_Obj[rootnm].pi, {}, function (perr, pres) {
            if (perr) {
                console.log('[delete_action] 숨은 cin 정리 실패: ' + db_errors.text(pres));
                return callback('500-1');
            }
            delete_resource_row(request, response, callback);
        });
        return;
    }
    delete_resource_row(request, response, callback);
}

function delete_resource_row(request, response, callback) {
    var resource_Obj = request.resourceObj;
    var rootnm = Object.keys(request.resourceObj)[0];

    db_sql.delete_ri_lookup(request.db_connection, resource_Obj[rootnm].ri, function (err) {
        if(!err) {
            if (child_types.has_children(resource_Obj[rootnm].ty)) {
                setImmediate(delete_descendants_background, resource_Obj[rootnm].ri);
            }

                            // for sgn
                            db_sql.select_lookup(request.db_connection, resource_Obj[rootnm].pi, function (err, results) {
                                if (!err) {
                                    if (results.length === 0) {
                                        // 부모 행이 이미 없음(고아 리소스 삭제 또는 동시 subtree 삭제 경쟁).
                                        // 리소스 자체는 지워졌으므로 부모 갱신만 생략하고 성공 처리.
                                        callback('200');
                                        return;
                                    }
                                    var ty = results[0].ty;
                                    request.targetObject = {};
                                    request.targetObject[responder.typeRsrc[ty]] = results[0];
                                    var parent_rootnm = Object.keys(request.targetObject)[0];
                                    makeObject(request.targetObject[parent_rootnm]);

                                    if (resource_Obj[rootnm].ty == '23') {
                                        if(resource_Obj[rootnm].hasOwnProperty('su')) {
                                            if(resource_Obj[rootnm].su != '') {
                                                var notiObj = JSON.parse(JSON.stringify(resource_Obj[rootnm]));
                                                _this.remove_no_value(request, notiObj);
                                                sgn.check(request, notiObj, 128, function (code) {

                                                });
                                            }
                                        }

                                        // 부모 lookup 행의 subl 사본에서 이 구독을 빼던 자리다(update_subl).
                                        // 여기가 실패하면 sub 행은 FK CASCADE 로 사라졌는데 사본에 남아
                                        // **영구히 알림을 계속 보내는 유령**이 됐다 — 배포의 유령 9,475건.
                                        // 원천이 sub 테이블로 옮겨진 뒤로(2026-09-05) 행이 사라지는 것이
                                        // 곧 발송 중단이라 할 일이 없다.
                                        //
                                        // update_lookup 은 st 를 obj.st 그대로 다시 쓴다(대입).
                                        // 자식이 지워졌으니 부모 stateTag 는 올라가야 한다.
                                        // 갱신이 끝난 뒤 응답한다 — create_action 의 같은 자리 주석 참조 (§4.1).
                                        db_sql.update_parent_st(request.db_connection,
                                            request.targetObject[parent_rootnm], function (err) {
                                                if (err) { console.log('[delete_action] update_parent_st failed: ' + err); }
                                                callback('200');
                                            });
                                    }
                                    else if (resource_Obj[rootnm].ty == '4') {
                                        // 부모는 위 select_lookup 으로 이미 조회했다.
                                        // 예전에는 update_cnt_by_delete 가 pi 로 한 번 더 찾았다 —
                                        // 같은 행을 두 번 읽던 것이라 직접 부른다.
                                        //
                                        // cs(지워진 CIN 의 contentSize)를 빠뜨리면 부모 cbs 가
                                        // 엉뚱한 값으로 줄거나 쿼리가 통째로 실패한다.
                                        db_sql.update_parent_by_delete(request.db_connection,
                                            request.targetObject[parent_rootnm],
                                            parseInt(resource_Obj[rootnm].cs, 10) || 0,
                                            function () {
                                            });

                                        callback('200');
                                    }
                                    else {
                                        // CIN 외의 자식이 지워져도 부모 stateTag 는 올라가야 한다.
                                        // 갱신이 끝난 뒤 응답한다 — create_action 의 같은 자리 주석 참조 (§4.1).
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
        else {
            callback('500-1');
        }
    });
}

// net 2(Delete_of_Resource) — 지울 리소스와 그 자손에 걸린 구독 중 net 에 2 가 있는 것을 구독한 리소스별로 묶는다
// (Release 3 맞추기 4단계, 2026-12-16 사용자 결정). **지우기 전에** 부른다 — 지운 뒤에는 sub 행이 CASCADE 로 사라진다
// (sql_action.select_subs_under). 묶음은 { ri, res, rows } — res 는 알림 본문으로 쓸 리소스다. 지울 리소스 자신은 받은
// 객체를 그대로 두고(응답과 같은 정리를 거친 뒤 보낸다), 자손은 한 번에 읽어 둔다. 조건(enc 의 crb~szb)·nct 는
// 보낼 때 sgn.check_deleted 가 본다. 읽다 실패하면 삭제를 막지 않고 알림만 건너뛴다 — 알림은 fire-and-forget 이다.
function deleted_subs(request, root, callback) {
    // 자손 어디에도 구독이 올 수 없는 타입(sub · lcp · mgmtObj …)은 묻지 않는다. cin 은 묻는다 — 그 아래 smd 아래에
    // 구독을 만들 수 있다(child_types 의 표)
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

// 시험용 — net 2 구독 모으기를 실제 DB 로 돈다
exports._deleted_subs = deleted_subs;

exports.delete = function (request, response, callback) {
    request.resourceObj = JSON.parse(JSON.stringify(request.targetObject));
    var rootnm = Object.keys(request.resourceObj)[0];

    // DELETE 에는 본문이 없어 request.ty 가 null 이다(app.js check_xm2m_headers).
    // 지우는 대상 자신의 ty 를 쓴다 — retrieve 와 같은 방식이다.
    //
    // 예전에는 request.ty 를 넘겼는데 그 값이 기본값 '99' 였고 typeRsrc['99']
    // 가 'rsp' 라 headers.rootnm 이 늘 'rsp' 였다. 실측으로 확인한 결과 두 가지:
    //
    //  1) remove_no_value 가 resource_Obj['rsp'] 를 도느라 한 바퀴도 안 돌았다.
    //     그래서 숫자→문자열 변환이 빠졌고, 뒤이은 typeCheckforJson 이 0 을
    //     "값 없음" 으로 보고 지웠다 — cnt 를 지우면 응답에서 st/cni/cbs 가
    //     통째로 빠졌다(GET 응답에는 있다).
    //  2) sgn.check 가 headers.rootnm 을 그대로 쓰므로(mobius/sgn.js:553, 473)
    //     삭제 알림이 표준에 없는 nev.rep['m2m:rsp'] 를 실어 날랐다.
    var ty = request.resourceObj[rootnm].ty;

    _this.set_rootnm(request, ty);

    deleted_subs(request, request.resourceObj[rootnm], function (net2_groups) {
    delete_action(request, response, function (code) {
        if (code === '200') {
            var gone = request.resourceObj[rootnm];
            var gone_ty = ty;   // 위에서 대상 행에서 읽은 값이다
            // ACP 를 지우면 그것을 참조하던 리소스는 "생성자만 통과" 로 조용히
            // 풀린다. 무엇이 사라졌는지 남겨야 되돌릴 수 있다.
            // 커넥션이 살아 있는 동안 남긴다 — 응답 뒤에는 반납된다.
            record_acp_change(request, 'acp_delete',
                gone_ty == '1' ? { pv: gone.pv, pvs: gone.pvs } : null, null,
                gone.ri, gone_ty, gone.cr, function () {

            _this.remove_no_value(request, request.resourceObj);

            sgn.check(request, request.resourceObj[rootnm], 4, function (code) {

            });

            // net 2 — 지운 리소스와 그 자손에 걸린 구독. 지운 리소스 자신의 묶음은 위 remove_no_value 를 거친
            // request.resourceObj[rootnm] 를 그대로 가리킨다(deleted_subs)
            sgn.check_deleted(net2_groups, function () {

            });

            // useCert 플래그 제거(2026-08-27). 여기 있던 부모 갱신 호출은 인증서
            // 모드에서만 돌았으므로 실측상 한 번도 실행되지 않았고, 실행됐다면
            // 깨졌을 코드다 — targetObject 는 삭제 대상 자신이지 부모가 아니라서
            // ty=4 이면 `update cin set cni = ...` 이 되고 cin 에는 그 컬럼이 없다.
            //
            // 그래서 지금 CIN 을 지워도 부모 cnt 의 cni/cbs 가 줄지 않는다.
            // 올바른 복원 방안은
            // docs/superpowers/specs/2026-08-27-counter-maintenance-review.md 참조.
            //
            // 결과가 인자로 올라간다 — 옛 라우트가 '200' 을 보고 result 200/2002 를 골랐다. 2단계 9번.
            callback(null, { rsc: 'DELETED', shape: 'single', rootnm: rootnm, body: request.resourceObj });
            });
        }
        else {
            callback(code);
        }
    });
    });
};


// request_update_cnt 는 여기 있었다. use_cnt_man_port 로 자기 자신에게 HTTP PUT /cnt
// 을 보내 부모 카운터를 갱신하던 옛 구조의 흔적으로, 호출부가 하나도 없었다.
// 지금은 cnt_man 이 같은 프로세스 안에서 배치로 처리한다.
