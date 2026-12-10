'use strict';
/**
 * container 의 disableRetrieval(disr) — 켜져 있으면 그 아래 contentInstance 의 조회와 삭제를
 * OPERATION_NOT_ALLOWED(405-6)로 거절한다. TS-0004 7.4.7.2.2(조회) · 7.4.7.2.4(삭제) ·
 * 7.4.27.2.2/7.4.27.2.4(latest) · 7.4.28.2.2/7.4.28.2.4(oldest), R2(V2.7.1)와 R3(V3.11.2)가 같다.
 *
 * la · ol 은 get_resource_from_url 이 대상을 그 cin 으로 바꿔 넘기므로 같은 검사를 지난다.
 *
 * 막지 않는 것 — 규격이 말하지 않는다.
 *   - cin 생성. 예전 검사가 생성 자리(app.js lookup_create)에 있었는데 저장값 "true" 를
 *     `== true` 로 비교해 한 번도 맞은 적이 없다(2026-12-10 실측). 그 자리는 지웠다.
 *   - discovery(fu=1). 주소만 돌려주고 내용을 내지 않는다.
 *   - 컨테이너 조회의 rcn=4 처럼 자식을 함께 싣는 응답, 알림 본문.
 *
 * 권한 검사(authorize_and_run) 뒤에 본다 — 권한 없는 요청자에게 disr 상태를 알리지 않는다.
 * 규격도 Recv-6.3(권한 확인)에 덧붙인 단계로 둔다. 수퍼유저도 막힌다(권한이 아니라 리소스의 상태다).
 */
var db_sql = require('./sql_action');
var responder = require('./responder');

var CIN = 4;

/**
 * 대상이 cin 이면 부모 컨테이너의 disr 을 읽어, 켜져 있으면 '405-6' 을 준다.
 * 문제가 없으면 null, DB 실패는 '500-1'.
 */
function check(connection, target, callback) {
    if (!target || target.ty != CIN || !target.pi) {
        callback(null);
        return;
    }
    db_sql.select_cnt_disr(connection, target.pi, function (err, rows) {
        if (err) {
            callback('500-1');
            return;
        }
        if (rows && rows.length > 0 && responder.as_bool(rows[0].disr)) {
            callback('405-6');
            return;
        }
        callback(null);
    });
}

/**
 * resource.retrieve · resource.delete 를 감싼다 — authorize_and_run 의 run 자리에 넣는다.
 * 콜백은 그대로 넘긴다(test/settle-done.test.js 의 통과 릴레이 금지).
 */
function guard(run) {
    return function (request, response, callback) {
        var target = request.targetObject[Object.keys(request.targetObject)[0]];
        check(request.db_connection, target, function (code) {
            if (code) {
                callback(code);
                return;
            }
            run(request, response, callback);
        });
    };
}

exports.check = check;
exports.guard = guard;
