/**
 * DB 에 저장된 poa 컬럼을 배열로 읽는다.
 *
 * poa 는 접속점 목록이고 DB 에는 JSON 문자열로 들어간다. 값이 깨져 있으면
 * JSON.parse 가 던지는데, 호출부가 전부 DB 콜백 안이라 잡을 곳이 없다 —
 * uncaught exception 이 되어 워커가 죽는다.
 *
 * null 도 마찬가지다. JSON.parse(null) 은 던지지 않고 null 을 돌려주므로,
 * 다음 줄의 poa_arr.length 에서 TypeError 가 난다. 이쪽이 더 찾기 어렵다.
 *
 * poa 는 csr.js / ae.js 에서 미지정 시 [] 가 기본값이라, 비어 있는 것은
 * 예외 상황이 아니라 기본 상태다.
 */
var url = require('url');

/**
 * @param {*} raw        DB 에서 읽은 poa 값
 * @param {string} where 로그에 남길 위치 (어느 리소스인지 알 수 있게)
 * @returns {Array|null} 쓸 수 있는 값(readable)의 배열. 읽을 수 없으면 null — 호출부가 오류로 처리한다
 */
exports.parse = function (raw, where) {
    if (Array.isArray(raw)) {
        return usable(raw, where);   // 백엔드에 따라 이미 배열로 올 수 있다
    }
    if (raw == null || raw === '') {
        return [];                // 미지정. 빈 목록과 같게 다룬다
    }

    var parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (e) {
        console.error('[poa] poa 를 읽을 수 없다 (' + where + '): ' + e.message);
        return null;
    }

    if (parsed === null) {
        return [];                // "null" 문자열이 저장된 경우
    }
    if (!Array.isArray(parsed)) {
        console.error('[poa] poa 가 배열이 아니다 (' + where + ')');
        return null;
    }
    return usable(parsed, where);
};

/**
 * 주소를 읽는다 — 읽을 수 없으면 null. url.parse 는 문자열이 아닌 값과 몇몇 문자열('http://[abc', NUL 이 든 호스트)에
 * 던진다. 부르는 곳이 대개 DB 콜백 안이라 던지면 워커가 죽는다(2026-12-30 실측).
 */
exports.parse_url = function (s) {
    if (typeof s !== 'string') { return null; }
    try { return url.parse(s); }
    catch (e) { return null; }
};

// 요청을 보낼 수 있는 값인가 — 읽을 수 있고 포트가 65535 를 넘지 않는다(넘으면 http.request 가 던진다). 스킴이 없는 값
// (리소스 ID)도 통과한다. 입구(mobius/http/request_body.js)가 nu · poa 를 이것으로 본다(400-89).
exports.readable = function (s) {
    var u = exports.parse_url(s);
    return u !== null && !(Number(u.port) > 65535);
};

// 쓸 수 없는 원소는 뺀다 — 입구가 막지만 그 전에 저장된 행이 있을 수 있다.
function usable(list, where) {
    var out = list.filter(exports.readable);
    if (out.length === list.length) { return list; }
    console.error('[poa] 주소로 읽을 수 없는 poa ' + (list.length - out.length) + '개를 건너뛴다 (' + where + ')');
    return out;
}
