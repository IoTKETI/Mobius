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

var url = require('url');
var http = require('http');
var util = require('util');
var moment = require('moment');

var body = require('./body');
var responder = require('./responder');
var attr_defaults = require('./attr_defaults');

var db_sql = require('./sql_action');
var outbound = require('./outbound');
var once = require('./once');

var poa_util = require('./poa');

// ── 멤버 타입 검사 (Release 3 맞추기 6단계, 2026-12-18) ─────────────────────
//
// TS-0001 10.2.7.2(생성)·10.2.7.4(갱신): mt 가 mixed 가 아니면 멤버마다 리소스 타입이 mt 와 같은지
// 본다. '/fopt' 로 끝나는 멤버는 하위 그룹이고 그 그룹의 mt 를 본다(속성 표 — "sub-groups 안의
// 멤버까지 같은 타입이면 그 타입"). '/fopt' 가 없는 그룹 멤버는 그룹 자신(타입 9)이다.
// 어긋난 멤버가 있으면 csy 대로 — 1 ABANDON_MEMBER(기본) 그 멤버를 뺀다 · 2 ABANDON_GROUP
// 4110(400-34)으로 거절 · 3 SET_MIXED mt 를 mixed(0)로. 검증을 마치면 mtv 는 true 다
// (ATS GMG_CRE_004~007 · GMG_UPD_003~006, SET_MIXED 도 true).
//
// 멤버를 가진 CSE 에 닿지 못하면(응답 없음 · 404 가 아닌 실패 · csr 에 없는 CSE) 그 멤버는
// 판정하지 않고 남기며 mtv 를 false 로 둔다 — 원문의 "temporarily unreachable Hosting CSE".
// 원문은 닿게 되면 다시 검증하라고 하지만 그 재검증은 하지 않는다.
//
// 멤버를 가진 CSE 가 권한이 없다고 답하면 csy 와 상관없이 5105(403-10)로 거절한다(TS-0004 7.4.13.2.1 의 1항 ·
// 7.4.13.2.3, ATS GMG_CRE_002 · GMG_UPD_001, 2026-12-19). 이 CSE 의 멤버는 DB 에서 바로 읽어 권한을 묻지 않는다.
//
// 예전 check_mtv 는 이 CSE 안의 멤버를 아예 보지 않았고(원격만 GET), csy 분기가 "모두 맞을 때"
// 에 걸려 있어 뒤집혀 있었다 — 모두 맞으면 ABANDON_GROUP 이 400-34 를 냈다. 갱신은 검사하지 않았다.

var MIXED = '0';

function split_fopt(id) {
    var s = String(id);
    return /\/fopt$/.test(s) ? { base: s.slice(0, -5), fopt: true } : { base: s, fopt: false };
}

// row: 멤버 리소스의 { ty, mt } — 없으면 null
function member_verdict(mt, fopt, row) {
    if (!row) {
        return 'bad';
    }
    if (fopt) {
        return (String(row.ty) === '9' && String(row.mt) === String(mt)) ? 'ok' : 'bad';
    }
    return String(row.ty) === String(mt) ? 'ok' : 'bad';
}

// 푼 주소가 이 CSE 의 것인가. 구조 경로가 아닌 값(풀리지 않은 sri)도 이 CSE 에서 찾았는데 없는 것이다.
function is_local(ri) {
    return ri.charAt(0) !== '/' || ri.split('/')[1] === usecsebase;
}

// verdicts 는 group.mid 와 같은 순서의 'ok' · 'bad' · 'unknown'. group 을 제자리에서 고친다.
function apply_consistency(group, verdicts) {
    if (verdicts.indexOf('bad') >= 0) {
        var csy = String(group.csy);
        if (csy === '2') { // ABANDON_GROUP
            return '400-34';
        }
        if (csy === '3') { // SET_MIXED
            group.mt = MIXED;
            group.mtv = 'true';
            return '200';
        }
        // ABANDON_MEMBER
        group.mid = group.mid.filter(function (m, i) { return verdicts[i] !== 'bad'; });
        group.cnm = group.mid.length.toString();
    }
    group.mtv = (verdicts.indexOf('unknown') >= 0) ? 'false' : 'true';
    return '200';
}

// 원격 CSE 의 답이 "권한이 없다" 인가 — X-M2M-RSC 4103(ORIGINATOR_HAS_NO_PRIVILEGE). 그 헤더가 없으면 HTTP 403 으로
// 본다. 403 의 다른 rsc(4107 보안 연결 필요 등)는 권한이 아니라 판정하지 못한 것이다.
function is_denied(res) {
    var rsc = res.headers['x-m2m-rsc'];
    return rsc ? String(rsc) === '4103' : res.statusCode == 403;
}

// 원격 멤버 하나의 { ty, mt } 를 묻는다 — callback(verdict). verdict 는 'ok' · 'bad' · 'unknown' · 'denied'
function fetch_member_type(origin, ri, poa, mt, fopt, callback) {
    // 응답 경로와 에러 경로가 둘 다 부를 수 있다 — outbound.arm 이 요청을 끊으면
    // 응답 직후 error 가 뜬다. 두 번 부르면 다음 멤버로 두 번 가고 그룹 응답이 두 번 나간다.
    callback = once(callback, 'grp member check ' + ri);
    var target = url.parse(poa);
    var options = {
        hostname: target.hostname,
        port: target.port,
        path: ri,
        method: 'get',
        headers: {
            'X-M2M-RI': require('shortid').generate(),
            // 이 CSE 는 json 만 읽는다
            'Accept': 'application/json',
            'X-M2M-Origin': origin,
            'X-M2M-RVI': uservi
        }
    };

    var req = http.request(options, function (res) {
        body.read(res, function (err, responseBody) {
            if (err) {
                console.error('[grp member check] 멤버 응답을 받지 못했다: ' + ri + ' — ' + err.message);
                callback('unknown');
                return;
            }
            if (res.statusCode == 404) {
                callback('bad');
                return;
            }
            if (is_denied(res)) {
                callback('denied');
                return;
            }
            if (res.statusCode != 200) {
                callback('unknown');
                return;
            }
            // 원격 CSE 가 준 본문이라 JSON 이 아닐 수 있다. 여기는 res 콜백 안이라 던지면 워커가 죽는다.
            var result;
            try {
                result = JSON.parse(responseBody);
            }
            catch (e) {
                console.error('[grp member check] 멤버 응답이 JSON 이 아니다: ' + ri + ' — ' + e.message);
                callback('unknown');
                return;
            }
            var root = (result && typeof result === 'object') ? result[Object.keys(result)[0]] : null;
            callback((root && typeof root === 'object') ? member_verdict(mt, fopt, root) : 'unknown');
        });
    });

    // 응답이 오지 않으면 요청을 끊는다. 파기하면 아래 error 핸들러가 뒷정리를 한다.
    outbound.arm(req, 'grp member check');
    req.on('error', function (e) {
        if (e.message != 'read ECONNRESET') {
            console.log('[grp member check] problem with request: ' + e.message);
        }
        callback('unknown');
    });

    req.end();
}

// 원격 CSE 의 poa — csr 행에서. 키는 csr 의 rn(구조 경로의 셋째 조각)이다(app.js update_route 와 같다).
function remote_poas(connection, callback) {
    db_sql.select_csr_like(connection, usecsebase, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        var poa = {};
        for (var i = 0; i < rows.length; i++) {
            var poa_arr = poa_util.parse(rows[i].poa, '[grp member check] ' + rows[i].ri);
            if (poa_arr === null) {
                continue;
            }
            for (var j = 0; j < poa_arr.length; j++) {
                var protocol = url.parse(poa_arr[j]).protocol;
                if (protocol == 'http:' || protocol == 'https:') {
                    poa[rows[i].ri.split('/')[2]] = poa_arr[j];
                }
            }
        }
        callback(null, poa);
    });
}

/**
 * 그룹(group = { mt, csy, mid })의 멤버 타입을 검사하고 csy 대로 group 을 고친다 — mid · cnm · mt · mtv.
 * callback('200') 이면 group 을 그대로 쓰면 되고, 그 밖은 사유 코드다(400-34 · 403-10 · 500-1).
 * mt 가 mixed 면 부르지 않는다(호출부가 mtv 를 false 로 둔다).
 *
 * 멤버 주소는 fanOutPoint 와 같은 방법으로 푼다(mobius/fopt.js) — 원값이 sri 면 그 ri, 아니면 접은 값
 * (make_internal_ri)이 sri 면 그 ri, 아니면 접은 값. 이 CSE 의 멤버는 질의 하나로 타입을 읽고,
 * 원격 멤버는 하나씩 GET 한다. 그룹 생성·갱신은 드물다(배포 그룹 5개, 모두 mt 0 — 2026-12-18).
 */
exports.validate_members = function (connection, origin, group, callback) {
    callback = once(callback, 'grp validate_members');
    var parts = group.mid.map(split_fopt);
    if (parts.length === 0) {
        callback(apply_consistency(group, []));
        return;
    }

    var raw = parts.map(function (x) { return x.base; });
    var folded = raw.slice();
    make_internal_ri(folded);
    db_sql.get_ri_sri_in(connection, raw.concat(folded), function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        var by_sri = Object.create(null);
        rows.forEach(function (r) { if (!(r.sri in by_sri)) { by_sri[r.sri] = r.ri; } });
        var ris = raw.map(function (r, i) {
            return (r in by_sri) ? by_sri[r] : ((folded[i] in by_sri) ? by_sri[folded[i]] : folded[i]);
        });

        var local = ris.filter(is_local);
        db_sql.select_member_types(connection, local, function (err2, typed) {
            if (err2) {
                callback('500-1');
                return;
            }
            var by_ri = Object.create(null);
            typed.forEach(function (r) { by_ri[r.ri] = r; });

            var verdicts = [];
            var remote = [];
            ris.forEach(function (ri, i) {
                if (is_local(ri)) {
                    verdicts[i] = member_verdict(group.mt, parts[i].fopt, by_ri[ri] || null);
                }
                else {
                    remote.push(i);
                }
            });
            if (remote.length === 0) {
                callback(apply_consistency(group, verdicts));
                return;
            }

            remote_poas(connection, function (code, poa) {
                if (code) {
                    callback(code);
                    return;
                }
                (function next(k) {
                    if (k >= remote.length) {
                        callback(apply_consistency(group, verdicts));
                        return;
                    }
                    var i = remote[k];
                    var cb_name = ris[i].split('/')[1];
                    if (!poa[cb_name]) {
                        verdicts[i] = 'unknown';
                        next(k + 1);
                        return;
                    }
                    try {
                        fetch_member_type(origin, ris[i], poa[cb_name], group.mt, parts[i].fopt, function (v) {
                            if (v === 'denied') {
                                callback('403-10');
                                return;
                            }
                            verdicts[i] = v;
                            next(k + 1);
                        });
                    }
                    catch (e) {
                        // 보낼 수 없는 요청(인코딩하지 않은 한글 이름)에 Node 가 던진다 — 워커가 죽었다(2026-12-30). 물어보지 못한 것이다.
                        console.error('[grp member check] 요청을 보낼 수 없다: ' + ris[i] + ' — ' + e.message);
                        verdicts[i] = 'unknown';
                        next(k + 1);
                    }
                })(0);
            });
        });
    });
};

global.remove_duplicated_mid = function(mid) {
    var temp_mid = {};
    for(var id in mid) {
        if (Object.prototype.hasOwnProperty.call(mid, id)) {
            temp_mid[mid[id]] = mid[id];
        }
    }

    mid = [];
    for(id in temp_mid) {
        if (Object.prototype.hasOwnProperty.call(temp_mid, id)) {
            mid.push(temp_mid[id]);
        }
    }

    return mid;
};

// macp 는 mediumtext 라 acpi 의 varchar(200) 한도가 적용되지 않는다.
// 그래도 상한은 둔다 — 개수 검사가 이 값에서 나오고, 그것이 없으면
// 배열 하나로 질의 수천 건을 만들 수 있다.
var MACP_MAX_JSON = 2000;

exports.build_grp = function(request, resource_Obj, body_Obj, callback) {
    var rootnm = request.rootnm;

    // macp 는 acpi 와 같은 길로 권한 검사에 들어간다 — app.js 의 그룹 팬아웃이
    // security.check 에 macp 를 그대로 넘긴다. 그래서 acpi 와 같은 검증이
    // 필요하다. 안 하면 원소에 숫자를 하나 넣는 것만으로 make_internal_ri 가
    // 던져 **워커가 죽었다**(그 fanOutPoint 를 치는 순간).
    if (!Object.prototype.hasOwnProperty.call(body_Obj[rootnm], 'macp')) {
        return build_rest();
    }
    validate_acpi(request, body_Obj[rootnm].macp, { maxJson: MACP_MAX_JSON },
        function (code, normalized) {
            if (code) { return callback(code); }
            body_Obj[rootnm].macp = normalized;
            build_rest();
        });

    function build_rest() {
    // body
    resource_Obj[rootnm].mnm = body_Obj[rootnm].mnm;
    resource_Obj[rootnm].mid = remove_duplicated_mid(body_Obj[rootnm].mid);

    // cr 은 서버가 정한다 — 이유는 mobius/cnt.js 의 같은 자리 주석 참조.
    resource_Obj[rootnm].cr = request.fr;
    resource_Obj[rootnm].macp = (body_Obj[rootnm].macp) ? body_Obj[rootnm].macp : attr_defaults.of('grp', 'macp');
    resource_Obj[rootnm].mt = (body_Obj[rootnm].mt) ? body_Obj[rootnm].mt : '0';
    resource_Obj[rootnm].csy = (body_Obj[rootnm].csy) ? body_Obj[rootnm].csy : '1'; // default : ABANDON_MEMBER
    resource_Obj[rootnm].cnm = resource_Obj[rootnm].mid.length.toString();
    resource_Obj[rootnm].gn = (body_Obj[rootnm].gn) ? body_Obj[rootnm].gn : attr_defaults.of('grp', 'gn');

    if(parseInt(resource_Obj[rootnm].mnm, 10) < parseInt(resource_Obj[rootnm].cnm)) {
        callback('400-33');
        return;
    }

    if(resource_Obj[rootnm].mt != MIXED) {
        exports.validate_members(request.db_connection, request.fr, resource_Obj[rootnm], function (code) {
            if(code === '200') {
                request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));
                resource_Obj = null;

                callback(code);
            }
            else {
                callback(code);
            }
        });
    }
    else {
        resource_Obj[rootnm].mtv = 'false';

        request.resourceObj = JSON.parse(JSON.stringify(resource_Obj));

        callback('200');
    }
    }
};



// exports.modify_grp = function(request, response, resource_Obj, body_Obj, callback) {
//     var rootnm = request.headers.rootnm;
//
//     // check M
//     for (var attr in update_m_attr_list[rootnm]) {
//         if (update_m_attr_list[rootnm].hasOwnProperty(attr)) {
//             if (body_Obj[rootnm].includes(attr)) {
//             }
//             else {
//                 body_Obj = {};
//                 body_Obj['dbg'] = 'BAD REQUEST: ' + attr + ' is \'Mandatory\' attribute';
//                 responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//                 callback('0', resource_Obj);
//                 return '0';
//             }
//         }
//     }
//
//     // check NP and body
//     for (attr in body_Obj[rootnm]) {
//         if (body_Obj[rootnm].hasOwnProperty(attr)) {
//             if (update_np_attr_list[rootnm].includes(attr)) {
//                 body_Obj = {};
//                 body_Obj['dbg'] = 'BAD REQUEST: ' + attr + ' is \'Not Present\' attribute';
//                 responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//                 callback('0', resource_Obj);
//                 return '0';
//             }
//             else {
//                 if (update_opt_attr_list[rootnm].includes(attr)) {
//                 }
//                 else {
//                     body_Obj = {};
//                     body_Obj['dbg'] = 'NOT FOUND: ' + attr + ' attribute is not defined';
//                     responder.response_result(request, response, 404, body_Obj, 4004, request.url, body_Obj['dbg']);
//                     callback('0', resource_Obj);
//                     return '0';
//                 }
//             }
//         }
//     }
//
//     update_body(rootnm, body_Obj, resource_Obj); // (attr == 'aa' || attr == 'poa' || attr == 'lbl' || attr == 'acpi' || attr == 'srt' || attr == 'nu' || attr == 'mid' || attr == 'macp')
//
//     resource_Obj[rootnm].st = (parseInt(resource_Obj[rootnm].st, 10) + 1).toString();
//
//     var cur_d = new Date();
//     resource_Obj[rootnm].lt = cur_d.toISOString().replace(/-/, '').replace(/-/, '').replace(/:/, '').replace(/:/, '').replace(/\..+/, '');
//
//     if (resource_Obj[rootnm].et != '') {
//         if (resource_Obj[rootnm].et < resource_Obj[rootnm].ct) {
//             body_Obj = {};
//             body_Obj['dbg'] = 'expiration time is before now';
//             responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//             callback('0', resource_Obj);
//             return '0';
//         }
//     }
//
//     if(body_Obj[rootnm].mid) {
//         resource_Obj[rootnm].mid = body_Obj[rootnm].mid;
//
//         if(resource_Obj[rootnm].mt != '0') {
//             check_mtv(resource_Obj[rootnm].mt, resource_Obj[rootnm].mid, function(rsc, results_mid) {
//                 if(rsc == '0') { // mt inconsistency
//                     if(results_mid.length == '0') {
//                         body_Obj = {};
//                                     body_Obj['dbg'] = 'can not create group because mid is empty after validation check of mt requested';
//                         responder.response_result(request, response, 400, body_Obj, 4000, request.url, body_Obj['dbg']);
//                         callback('0', body_Obj);
//                         return '0';
//                     }
//                     else {
//                         if (resource_Obj[rootnm].csy == '1') { // ABANDON_MEMBER
//                             resource_Obj[rootnm].mid = results_mid;
//                             resource_Obj[rootnm].cnm = body_Obj[rootnm].mid.length.toString();
//                             resource_Obj[rootnm].mtv = 'true';
//                         }
//                         else if (resource_Obj[rootnm].csy == '2') { // ABANDON_GROUP
//                             body_Obj = {};
//                                             body_Obj['dbg'] = 'can not create group because csy is ABANDON_GROUP when MEMBER_TYPE_INCONSISTENT';
//                             responder.response_result(request, response, 400, body_Obj, 6011, request.url, body_Obj['dbg']);
//                             callback('0', body_Obj);
//                             return '0';
//                         }
//                         else { // SET_MIXED
//                             resource_Obj[rootnm].mt = '0';
//                             resource_Obj[rootnm].mtv = 'false';
//                         }
//                     }
//                 }
//                 else if(rsc == '1') {
//                     resource_Obj[rootnm].mtv = 'true';
//                 }
//                 else { // db error
//                     body_Obj = {};
//                             body_Obj['dbg'] = results_mid.message;
//                     responder.response_result(request, response, 500, body_Obj, 5000, request.url, body_Obj['dbg']);
//                     callback('0', body_Obj);
//                     return '0';
//                 }
//
//                 callback('1', resource_Obj);
//             });
//         }
//         else {
//             resource_Obj[rootnm].mtv = 'false';
//             callback('1', resource_Obj);
//         }
//     }
//     else {
//         callback('1', resource_Obj);
//     }
// };

