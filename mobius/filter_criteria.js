'use strict';
/**
 * filterCriteria 의 숫자 조건 검사 — 잘못된 값이면 400-87(4000 BAD_REQUEST).
 *
 * 형은 TS-0004 V3.11.2 6.3.5.8 표 6.3.5.8-1 이다. sts · szb · lvl 은 positiveInteger(1 이상),
 * stb · sza · lim 은 nonNegativeInteger(0 이상). ofst 도 규격은 positiveInteger 이지만 0 을 받는다 —
 * 배포 클라이언트가 ofst=0 을 보낸다(접근 로그 32일치 351만 건, 2026-12-18).
 *
 * app.js 의 check_xm2m_headers 가 fu 와 상관없이 부른다(ATS DIS_007 은 fu 없이 szb=-1 을 보낸다).
 * 통과한 값의 쓰임은 그대로다 — discovery 는 sql_action 의 sanitize_discovery_query 를 거친다.
 * 날짜 · 이름 · 라벨 같은 다른 조건은 보지 않는다.
 */

var MIN = { sts: 1, szb: 1, lvl: 1, stb: 0, sza: 0, lim: 0, ofst: 0 };

/**
 * @param {Object} query  request.query
 * @returns {string|null} 사유 키('400-87') 또는 null
 */
function check(query) {
    if (!query || typeof query !== 'object') {
        return null;
    }
    var keys = Object.keys(MIN);
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!Object.prototype.hasOwnProperty.call(query, k)) {
            continue;
        }
        var v = query[k];
        if ((typeof v !== 'string' && typeof v !== 'number') || !/^[0-9]+$/.test(String(v))) {
            return '400-87';
        }
        if (Number(v) < MIN[k]) {
            return '400-87';
        }
    }
    return null;
}

exports.check = check;
exports.MIN = MIN;
