// 요청 주소 → 대상 리소스 — app.js 에서 옮겼다(2026-12-24, 구조 개편 2번).
//
// get_target_url 이 주소를 풀고(CSE 상대 · SP 상대 · 절대 · 비구조 · la · ol · fopt) 대상 행을 읽어
// request.targetObject 에 둔다. get_ri_list_sri · update_route 는 다른 모듈(security · resource · fopt)이
// 전역으로 부르므로 이 파일을 require 할 때 global 에 건다 — app.js 가 기동 때 routes 를 통해 require 한다.

// 컨테이너 한도(mni · mbs) 밖의 cin 을 숨긴다 — 대상 조회 · la · ol 이 묻는다
var cin_window = require('../cin_window');

// DB 의 poa 컬럼을 안전하게 배열로 읽고(parse), 요청 주소를 던지지 않고 읽는다(parse_url)
var poa_util = require('../poa');

var url = require('url');

var db_sql = require('../sql_action');
var responder = require('../responder');
var trash_path = require('../trash_path');

exports.get_target_url = get_target_url;

/**
 * sri 목록을 ri 목록으로 — lookup 에 그 sri 행이 있으면 그 ri, 없으면 원값 그대로.
 * ACP 의 acpi 목록(security.js), acpi 검증(resource.js), 그룹 멤버(fopt.js)가 쓴다.
 *
 * 예전에는 원소마다 get_ri_sri 를 **순차로** 한 번씩 냈다(남은 일 §5.3 — ACP 조회
 * 3단 중 2단). 저장된 acpi 는 validate_acpi 를 거쳐 이미 ri 라 정상 사용에서
 * 결과가 0행인데, 옛 데이터에 sri 형이 남아 있는지는 확인할 길이 없어(acpi 컬럼
 * 훑기는 풀스캔) 단을 **빼지 않고** 한 질의로 접었다 — 의미는 글자 그대로 같다.
 * 실제로 치환이 일어나면 로그를 남긴다. 그 로그가 오래 비어 있으면 ACP 경로에서는
 * 이 호출 자체를 뺄 수 있다(그때는 fopt 의 mid 는 그대로 둔다 — 멤버는 sri 로도 온다).
 */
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
        // 같은 sri 행이 둘이면 먼저 온 것 — 옛 코드의 results[0] 과 같은 "정해지지 않은 첫 행" 이다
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
                // csr.poa 는 varchar(200) 이다. 긴 poa 배열이 비-strict sql_mode 에서
                // 잘려 저장되면 깨진 JSON 이 된다. 여기는 DB 콜백 안이라 던지면
                // 잡을 곳이 없어 워커가 죽는다 — 그리고 이 함수는 fanOutPoint 와
                // group 생성이 매번 부르는 경로다.
                //
                // 깨진 행 하나 때문에 나머지 CSE 의 경로까지 잃을 이유는 없다. 건너뛴다.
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
        else if (results.length === 0 || trash_path.is(results[0].ri)) {
            // 휴지통에 든 리소스는 행이 있어도 없는 것이다 — 그 안의 이름(`~번호~원래sri`)은 주소가 아니다
            callback(null, 404);
        }
        else if (!Object.prototype.hasOwnProperty.call(responder.typeRsrc, String(results[0].ty))) {
            // lookup 에 있는데 그 타입을 이 CSE 가 다루지 않는 경우다.
            // 지원을 걷어낸 타입의 옛 행이 남아 있으면 여기로 온다
            // (예: req/ty=17 — 논블로킹을 접으면서 제거했다).
            //
            // 예전에는 그대로 흘려보내 typeRsrc[ty] 가 undefined 인 채
            // 테이블 이름 자리에 들어갔고, 깨진 질의가 500
            // "database error" 로 나갔다. 원인을 짐작할 수 없는 응답이다.
            // 지원하지 않는 타입이라고 답한다.
            console.log('[check_resource_from_url] 지원하지 않는 타입의 행: ty=' +
                        results[0].ty + ' ' + ri);
            callback(null, 501);
        }
        else {
            // 한도(mni · mbs) 밖의 cin 은 없는 것과 같다 — 생성이 지우지 않고 숨긴다(mobius/cin_window.js,
            // ATS DMR_CRE_007 · 008). cin 이 아니면 묻지 않고, cin 이면 부모 cnt PK 한 행을 읽는다.
            cin_window.target_hidden(connection, results[0], (herr, is_hidden) => {
                if (herr) {
                    callback(null, 500);
                }
                else if (is_hidden) {
                    callback(null, 404);
                }
                else {
                    // 캐시하지 않는다. 여기서 돌려주는 객체는 이 요청만의 것이고,
                    // 호출부가 makeObject 로 제자리에서 고쳐도 남의 요청에 안 남는다.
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
                // 여기도 console.time 계측이 있었다. **지웠다** — 위
                // get_resource_from_url 과 같은 이유이고, 배포 실측도 같다.
                // 표본 1,912건: p50 1.8ms, p99 4.6ms, 최대 6.5ms, 200ms 초과 0건.
                var latestObj = [];
                // 한도 밖 cin 은 숨는다(mobius/cin_window.js) — 가장 새 cin 이 숨으면(mni 0 등) 없다
                cin_window.select_latest(connection, targetObject[rootnm], latestObj, (code) => {
                    if (code === '200') {
                        if (latestObj.length == 1) {

                            // JSON 왕복으로 프로토타입을 벗긴다.
                            //
                            // 여기 `.replace('RowDataPacket ', '')` 가 붙어
                            // 있었는데 **아무 일도 하지 않는 코드였다.**
                            // JSON.stringify 는 생성자 이름을 출력에 넣지
                            // 않으므로 그 부분 문자열은 결과에 존재할 수 없다.
                            //
                            // 실제로 필요했던 것은 왕복 자체다. 파사드가 행
                            // 객체를 정규화하지 않고 그대로 통과시켜서, MySQL
                            // 백엔드에서 여기 오는 것은 node-mysql 의
                            // RowDataPacket 인스턴스다. 아래에서 이 객체를
                            // 다시 담아 응답으로 내보내므로 평범한 객체여야 한다.
                            //
                            // 치환을 지우는 이유는 동작이 아니라 오해다 —
                            // "코어가 어느 드라이버 위에 있는지 안다" 는 잘못된
                            // 믿음이 코드로 남아 있으면, 다음 사람이 그것을
                            // 근거로 진짜 드라이버 의존 코드를 더한다.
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
                // 한도를 넘은 컨테이너면 숨은 cin 다음의 가장 오래된 것(mobius/cin_window.js)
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
    var whole = poa_util.parse_url(request.url); // 읽을 수 없으면 null — url.parse 는 '//a@[abc' 에 던진다
    request.hash = whole && whole.hash;

    var absolute_url = request.url.replace('\/_\/', '\/\/').split('#')[0];
    absolute_url = absolute_url.replace(usespid, '/~');
    absolute_url = absolute_url.replace(/\/~\/[^\/]+\/?/, '/');
    // 구조 주소의 CSEBase 이름 자리 '-'(TS-0001 7.2 표 7.2-1, ATS GEN_*_003) — 첫 조각이 정확히 '-' 일 때만 이름으로 바꾼다.
    // 바꾸지 않으면 '-' 를 sri 로 보고 404-3 이었다. test/address-shortcut.test.js
    absolute_url = absolute_url.replace(/^\/-(?=\/|\?|$)/, '/' + usecsebase);
    var absolute_url_arr = absolute_url.split('/');

    // console.log('\n' + method + ' : ' + url) 이 여기 있었다. **지웠다.**
    //
    // 요청마다 두 줄(앞의 \n 이 빈 줄 하나를 더 만든다)을 찍었는데, 같은
    // 사실이 log/access-*.log 에 이미 들어간다 — 거기에는 IP·상태·UA 까지
    // 있어 더 낫다. 배포 실측으로 이 줄과 아래 계측이 stdout 의 96.6%
    // (30,787줄 중 29,748줄)였고, pm2 로그가 6MB/시간으로 불어나
    // logrotate(10M × 10) 아래에서 **하루도 안 되어 진단 이력이 사라졌다.**
    //
    // 없앤 것은 로그가 아니라 중복이다. 도착 기록은 액세스 로그에 남는다.
    // GET/DELETE 는 본문이 없어 여기가 pc(옛 bodyObj)의 유일한 생산 지점이다.
    // POST/PUT 은 이 앞의 check_resource_supported 에서 이미 파싱했으므로
    // 덮어쓰면 안 된다 — 그러면 파싱이 다시 두 번이 된다.
    if (!request.bodyParsed) {
        request.pc = {};
    }

    // 경로가 없는 주소는 찾을 것이 없다 — '*'(빗금이 없다) · 'http://%23' · '//a@b'(호스트뿐이라 pathname 이 null) ·
    // '//a@[abc'(읽을 수 없다). 막지 않으면 아래의 첫 조각이나 404 갈래의 pathname 을 읽다가 던지는데, DB 콜백 안이라
    // 인증 없는 요청 하나로 워커가 죽었다(2026-12-30 실측). test/address-no-path.test.js
    var parsed = poa_util.parse_url(absolute_url);
    var pathname = (parsed && parsed.pathname) || '';
    if (pathname.indexOf('/') < 0) {
        callback('404-3');
        return;
    }

    request.option = '';
    // 구조 주소(첫 조각이 CSE base 이름)면 sri 로 볼 것이 없다 — ri(PK) 하나로 찾는다.
    // 비구조 주소(/~/<cseid>/<id> 가 /<id> 로 접힌 것)만 둘째 조각을 sri 로 본다.
    // 접근 로그 이틀 390,877건 중 구조 주소가 390,872건이다 (ri/sri 설계 메모 §3 A2).
    var head = absolute_url_arr[1].split('?')[0];
    request.sri = (head === usecsebase) ? null : head;
    // 가상 리소스(la · latest · ol · oldest · fopt)는 마지막 조각을 쿼리를 떼고 본다 — 'la?rcn=1' ·
    // 'fopt?rt=2' 도 가상 리소스다. 쿼리째 비교하면 그 경로를 리소스 이름으로 찾아 404 였다(2026-12-16).
    // ri 는 아래 갈래마다 absolute_url 에서 쿼리를 떼고 계산한다. test/virtual-resource-query.test.js
    var last = absolute_url_arr[absolute_url_arr.length - 1].split('?')[0];
    // fanOutPoint 는 경로 어디에 있어도 먼저 본다 — <group>/fopt/<상대 경로>(TS-0001 10.2.7.6, ATS GMG_RET_001).
    // 그룹은 'fopt' 조각 앞이고, 뒤(상대 경로와 쿼리)는 fanout.member_suffix 가 멤버마다 붙인다. 그래서
    // /g/fopt/la 는 그룹의 la 가 아니라 멤버마다의 la 이고, la·ol 의 메서드 검사(405)도 멤버가 한다.
    // 글자가 아니라 조각으로 찾는다 — 이름이 fopt 로 시작하는 리소스(foptg)를 자르지 않게. 쿼리 값은 보지 않는다.
    // 마지막 조각만 보던 때는 /g/fopt/la 가 '/g/fopt' 의 la 로 404 였다. test/fopt-relative-path.test.js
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
            // return 이 없으면 아래 get_resource_from_url 까지 실행이 흘러 콜백이 두 번
            // 불린다. 첫 호출이 409 를 보내고 핸들러가 request = null 로 지운 뒤라
            // 두 번째 호출은 error_result 에서 request.query 를 읽다 워커를 죽였다.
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
            // return 이 없으면 아래 get_resource_from_url 까지 실행이 흘러 콜백이 두 번
            // 불린다. 첫 호출이 409 를 보내고 핸들러가 request = null 로 지운 뒤라
            // 두 번째 호출은 error_result 에서 request.query 를 읽다 워커를 죽였다.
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
            // 위와 같은 이유로 return 이 필요하다 (콜백 중복 호출 -> 워커 크래시)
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
            // 위와 같은 이유로 return 이 필요하다 (콜백 중복 호출 -> 워커 크래시)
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
    // console.time('get_resource_from_url (shortid) - url') 이 여기 있었다.
    // **지웠다. 라벨을 만들려고 요청마다 돌던 shortid.generate() 도 같이.**
    //
    // 이 계측이 무엇을 재고 있었는지 배포에서 확인했다. 표본 44,126건:
    //
    //     p50 1.9ms   p99 7.7ms   p99.9 10.0ms   최대 19.1ms
    //     200ms 초과 0건
    //
    // **한 번도 느려진 적이 없다.** 그럴 수밖에 없는 것이, 이 타이머는
    // get_resource_from_url 콜백의 첫 문장에서 끝난다. 실제로 느린 쪽인
    // discovery(fu=1)는 그 콜백이 끝난 **뒤** routes.js 의 lookup_retrieve 에서
    // 시작한다 — 30초 상한에 걸리던 그 경로가 측정 구간 밖이었다.
    //
    // 즉 stdout 의 3분의 1을 쓰면서 "절대 안 느려지는 구간" 을 재고 있었다.
    // 요청 전체 시간은 이제 액세스 로그의 마지막 필드에 남는다(위 참고).
    // 쓰기 요청이면 알림을 받을 행에 구독이 있는지를 대상 조회와 같은 질의로 본다(A2, 성능 1단계,
    // 2026-12-18). 생성·갱신은 대상 자신(ri), 삭제는 대상의 부모(pi) — sgn.check 가 묻는 행이 그것이다.
    // /la · /ol · /fopt 는 대상 행이 바뀌므로 묻지 않는다. 결과는 request.target_has_sub 에 두고
    // sgn.check 가 false 일 때만 sub 조회와 커넥션 대여를 건너뛴다.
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
            // 이 CSE 가 다루지 않는 타입의 행이다. check_resource_from_url 주석 참고.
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
