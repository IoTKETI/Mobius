'use strict';
/**
 * 라우트의 단계 실행기.
 *
 * 네 라우트(POST · GET · PUT · DELETE)는 관문을 차례로 지나 연산에 닿는다. 관문마다 콜백 안에
 * 다음 관문을 적던 것을 단계 배열 하나와 이 실행기로 바꿨다 — 순서는 배열이 말한다.
 *
 * 단계는 function (request, response, settle, next) 이다.
 *   next()       다음 단계로 간다
 *   next(code)   code 가 문자열 '200' 이면 다음 단계, 그 밖(숫자 200 · undefined · null 도)은
 *                settle.error(code) 로 끝낸다 — 관문 함수의 콜백 계약을 그대로 받는다
 *   부르지 않음   그 단계가 응답을 맡는다(원격 CSE 전달 · 팬아웃 · 마지막 연산)
 *
 * 한 단계가 next 를 두 번 부르면 두 번째부터는 버리고 로그를 남긴다 — 뒤 단계가 두 번 돌면
 * 응답을 두 번 보내 워커가 죽는다. 마지막 단계가 next() 로 넘기면 응답할 단계가 없으므로
 * 500-9 로 끝낸다(요청이 매달려 커넥션이 묶이지 않게).
 */

function step_name(step, i) {
    return (step && step.name) ? step.name : ('#' + i);
}

exports.run = function (steps, request, response, settle) {
    function at(i) {
        var called = false;
        steps[i](request, response, settle, function next(code) {
            if (called) {
                console.error('[step_runner] next called twice in step ' + step_name(steps[i], i));
                return;
            }
            called = true;
            if (arguments.length > 0 && code !== '200') {
                settle.error(code);
                return;
            }
            if (i + 1 >= steps.length) {
                console.error('[step_runner] last step ' + step_name(steps[i], i) + ' passed on — no step answers the request');
                settle.error('500-9');
                return;
            }
            at(i + 1);
        });
    }
    at(0);
};
