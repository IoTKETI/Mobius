'use strict';
/**
 * Step runner of the routes.
 *
 * The four routes (POST, GET, PUT, DELETE) pass their gates in order to reach the operation. Each route's order is one step
 * array, run by this runner.
 *
 * A step is function (request, response, settle, next).
 *   next()       goes to the next step
 *   next(code)   when code is the string '200', the next step; anything else (the number 200, undefined, null too)
 *                ends with settle.error(code), which is the callback contract of the gate functions as is
 *   not called   the step owns the response (forwarding to a remote CSE, fan-out, the final operation)
 *
 * When a step calls next twice, the second call and later ones are dropped and logged: running the later steps twice would
 * send two responses and kill the worker. When the last step passes on with next(), no step is left to answer, so the request
 * ends with 500-9 (so it does not hang holding a connection).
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
