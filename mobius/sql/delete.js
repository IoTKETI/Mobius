// delete — 리소스 삭제.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var facade = require('../db');

exports.delete_ri_lookup = function (connection, ri, callback) {
    facade.run(facade.k('lookup').where({ ri: ri }).del(), connection, callback);
};

// delete_ri_lookup_in 은 여기 있었다. 호출부가 하나도 없었고,
// `DELETE ... LIMIT` 은 MySQL 전용이라 SQLite 에서는 애초에 못 쓰는 문장이었다.

function delete_lookup_action(connection, pi_list, req_count, callback) {
    if (pi_list.length <= req_count) {
        callback('200');
        return;
    }

    var pi = pi_list[req_count];

    // 파사드가 결과를 {affectedRows} 로 정규화하므로 예전의
    // (changes || affectedRows) 백엔드별 분기가 필요 없다.
    facade.run(facade.k('lookup').where({ pi: pi }).del(), connection,
        function (err, deleted_Obj) {
            if (err) {
                // 예전에는 아무것도 남기지 않고 '500-1' 만 돌려줬다. 위로
                // 올라가도 호출부가 코드를 안 보기 때문에(아래 delete_lookup 과
                // resource.js 의 delete_descendants_background), subtree 삭제가
                // 중간에 멈춰도 흔적이 하나도 없었다.
                //
                // 그래서 "고아가 왜 생기나" 를 물으면 답할 근거가 없었다.
                // 데드락인지, 60초 쿼리 타임아웃인지, 커넥션이 끊긴 것인지
                // 구분할 수 없다. 드라이버 코드를 남긴다.
                console.error('[delete_lookup_action] ' + pi + ' 삭제 실패: ' +
                              ((deleted_Obj && (deleted_Obj.driverCode || deleted_Obj.code)) || '?') +
                              ' / ' + ((deleted_Obj && deleted_Obj.message) || ''));
                callback('500-1');
                return;
            }
            console.log('deleted ' + deleted_Obj.affectedRows + ' resource(s) of ' + pi);
            delete_lookup_action(connection, pi_list, ++req_count, callback);
        });
}

exports.delete_lookup = function (connection, pi_list, pi_index, found_Obj, found_Cnt, callback) {
    var cur_pi = [];
    var batch_start = pi_index;      // 실패 시 어느 구간이었는지 알려면 필요하다

    for (var idx = 0; idx < 32; idx++) {
        if (pi_index < pi_list.length) {
            cur_pi.push(pi_list[pi_index++]);
        }
        else {
            break;
        }
    }

    delete_lookup_action(connection, cur_pi, 0, function (code) {
        if (code === '200') {
            if (pi_index >= pi_list.length) {
                callback(code);
            }
            else {
                _this.delete_lookup(connection, pi_list, pi_index, found_Obj, found_Cnt, function (err, found_Obj) {
                    callback(err, found_Obj);
                });
            }
        }
        else {
            // 한 배치(32개)에서 실패하면 남은 것을 건드리지 않고 멈춘다.
            // 어디까지 가고 멈췄는지를 남긴다 — 이게 없으면 subtree 가
            // 반만 지워진 채로 끝나도 아무도 모른다.
            //
            // 배치의 *시작* 인덱스를 적는다. pi_index 는 이미 배치 끝까지
            // 전진해 있어서 그대로 쓰면 진행도를 과장한다. 실패는 이 배치
            // 안 어딘가에서 났고, 그 앞(batch_start 개)까지는 지워졌다.
            console.error('[delete_lookup] ' + batch_start + '/' + pi_list.length +
                          ' 까지 지우고 다음 배치에서 멈췄다 (code=' + code +
                          '). 나머지는 고아로 남는다.');
            callback(code);
        }
    });
};
