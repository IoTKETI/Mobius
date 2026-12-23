'use strict';
// 리소스 한 건을 7579 의 GET(rcn 1)과 같은 모양으로 낸다 — 관리 프로세스가 DB 에서 직접 읽은 행으로.
//
// 7579 가 응답을 만드는 순서를 그대로 따른다: 대상 조회(한도 밖 cin 은 없는 것) → 권한 뒤의 disr 검사 →
// makeObject → 컨테이너의 cni·cbs 를 보이는 것으로 → remove_no_value → shape.single.
// 응답을 만드는 코드는 코어의 것을 부른다(복사하지 않는다) — 코어가 바뀌면 같이 바뀐다.
//
// 코어 모듈(resource · responder)은 require 시점에 전역(usecsebase 등)을 읽는다 — 관리 프로세스는
// conf_load 가 끝난 뒤에 이 함수를 부르므로 **부를 때** 불러온다(맨 위에서 require 하지 않는다).
// 오류는 err.code 로 가른다 — NOT_VISIBLE(한도 밖 cin) · RETRIEVAL_DISABLED(부모 cnt 의 disr 이 참인 cin) ·
// UNSUPPORTED_TYPE(이 CSE 가 다루지 않는 타입의 행).

var cin_window = require('../cin_window');
var db_sql = require('../sql_action');

function coded(code) {
    var e = new Error(code);
    e.code = code;
    return e;
}

// row 는 select_resource_from_url 이 준 행(lookup + 타입 표). 제자리에서 고치지 않도록 사본을 쓴다.
// callback(err, { ty, ri, body })
//
// **던지지 않는다.** 이 함수는 DB 콜백 안에서 불려 동기 예외가 관리 프로세스를 끝낸다 — 시작 부분과 비동기 콜백 안의 어디서
// 던져도 callback(e) 로 끝낸다(한 번만). callback 자신이 던진 것은 다시 부르지 않고 기록만 한다.
exports.present = function (conn, row, callback) {
    var finished = false;
    function end(err, result) {
        if (finished) { return; }
        finished = true;
        callback(err, result);
    }
    // 비동기 콜백을 감싼다 — 안에서 던지면 end(e)
    function guard(fn) {
        return function () {
            try {
                return fn.apply(null, arguments);
            } catch (e) {
                if (finished) { console.error('[present] callback 이 던졌다: ' + ((e && e.message) || e)); return; }
                end(e);
            }
        };
    }

    try {
        var resource = require('../resource');   // global.makeObject 도 이것이 세운다
        var responder = require('../responder');

        var ty = Number(row.ty);
        var rootnm = responder.typeRsrc[ty];
        if (!rootnm) { return end(coded('UNSUPPORTED_TYPE')); }
        var copy = JSON.parse(JSON.stringify(row));
        var ri = copy.ri;   // body_of 가 제자리에서 ri 를 sri 로 바꾼다 — 구조 경로는 미리 쥐어 둔다

        var render = function () {
            global.makeObject(copy);
            var obj = {};
            obj[rootnm] = copy;
            var fake = { headers: { rootnm: rootnm }, query: {} };
            // 컨테이너는 보이는 cin 만 센다 — 넘지 않았으면 질의가 없다
            var shown = (ty === 3) ? cin_window.present : function (c, r, cb) { cb(null); };
            shown(conn, copy, guard(function (perr) {
                if (perr) { return end(perr); }
                resource.remove_no_value(fake, obj);
                var body = responder.body_of({ shape: 'single', rootnm: rootnm, body: obj }, 1);
                end(null, { ty: ty, ri: ri, body: body });
            }));
        };

        if (ty !== 4) { return render(); }

        // 한도 밖 cin 이 먼저다 — 7579 는 대상 조회에서 숨은 cin 을 404 로 내고 그 뒤에 disr 을 본다
        cin_window.target_hidden(conn, copy, guard(function (herr, is_hidden) {
            if (herr) { return end(herr); }
            if (is_hidden) { return end(coded('NOT_VISIBLE')); }
            db_sql.select_cnt_disr(conn, copy.pi, guard(function (derr, rows) {
                if (derr) { return end(derr); }
                if (rows && rows.length > 0 && responder.as_bool(rows[0].disr)) { return end(coded('RETRIEVAL_DISABLED')); }
                render();
            }));
        }));
    } catch (e) {
        end(e);
    }
};
