'use strict';
/**
 * 숫자·불리언 속성의 입구 검사 — app.js 의 parse_body_format 이 부른다.
 *
 * 숫자 대상은 응답에서 숫자로 되돌리는 속성(responder.typeCheckAction 의 목록) 가운데
 * 클라이언트가 생성·갱신 본문에 보낼 수 있는 것이다. test/numeric-attrs.test.js 가
 * 두 목록을 대조한다 — 한쪽에만 더하면 실패한다.
 *
 * 불리언 대상(BOOLEAN)도 같은 규칙이다 — 응답에서 불리언으로 되돌리는 속성 가운데
 * 클라이언트가 보낼 수 있는 것 전부(ae·csr rr · cnt disr · sub ln · mgmtObj 의 불리언).
 * 시험이 대조한다. 응답 쪽 grp mtv 는 CSE 가 채우는 값이라 대상이 아니다.
 * 운영 DB(2026-12-10, 읽기 전용): ae rr 572행이 모두 "true"·"false", cnt disr 40,364행이
 * 모두 빈 값, csr 0행 — 이미 등록한 클라이언트가 다시 등록해도 막히지 않는다.
 *
 * 왜 입구인가: 숫자가 아닌 값을 받아 두면 백엔드마다 다르게 끝났다(2026-12-09 실측).
 *   SQLite  cnt mni:"abc" 201 · 응답 mni:null — 무엇이든 저장한다
 *   MySQL   같은 요청이 500 (bigint/int 컬럼이 거부), 갱신 mni:"" · -5 도 500
 *   둘 다   grp mnm:"" 201(필수 속성인데 없음) · mnm:1.5 는 1 로 잘림 · sub nct:"abc" 201
 * 빌더마다 따로 검사하면 다시 갈라진다. 한 곳에서 막는다.
 *
 * 입구(make_short_nametype)가 숫자·불리언을 이미 문자열로 바꾼 뒤라, "0 이상의 정수를
 * 적은 문자열인가" 로 본다. 1.5 · -1 · true · "abc" · 객체 · 배열은 400-73 이다.
 *
 * 빈 문자열은 "값 없음" 이다(responder.is_no_value 와 같은 판정). null 로 바꿔 넘겨
 * null 과 같은 길을 가게 한다 — 생성의 선택 속성이면 기본값, 생성의 필수 속성이면
 * 400-26, 갱신이면 resource.null_on_update(기본값·비움·필수면 400-72). 생성의
 * cnt mni:"" 가 두 백엔드에서 기본값으로 201 이던 것을 그대로 둔다.
 *
 * 상한은 저장 컬럼이 받는 값이다. 넘으면 MySQL strict 모드가 500 을 낸다.
 *   mia            cnt.mia int unsigned
 *   나머지         bigint unsigned(mni·mbs) 와 varchar(45) 를 둘 다 담는 2^53-1
 * 범위(열거값 — mt 1~?, nct 1~3 …)는 보지 않는다. 정수인지와 저장할 수 있는지만 본다.
 */
var attr_lists = require('./attr_lists');

var MAX_SAFE = 9007199254740991;
var LIMIT = { mia: 4294967295 };

// 뒤의 여섯은 hd_*(홈 도메인 moduleclass) — 응답의 hd 갈래가 parseInt 로 되돌린다(2026-12-10).
// 저장 컬럼이 문자열(fcnt 표 varchar(45))이라 받아 두면 무엇이든 저장되고 응답이 바꿔 냈다 —
// lvl:1.5 → 1, lvl:"12abc" → 12, lvl:"abc" → null, 모두 201. 잔량·밝기·채도·RGB 라 음수는
// 뜻이 없어 다른 숫자와 같은 규칙(0 이상의 정수)이다. 0~100 · 0~255 같은 범위는 보지 않는다.
// sst 는 mms(46)의 sessionState — 1 OFFLINE · 2 ONLINE(Release 3). 옛 Mobius 는 'OFFLINE' 문자열을 받았다.
// Release 3 맞추기 2단계(2026-12-15)의 새 정수 — ae regs(AERegistrationStatus) · csr trn(unsignedInt)·mtcc
// (MulticastCapability) · lcp lit(LocationInformationType)·gec(GeofenceEventCriteria)·luec(LocationUpdateEventCriteria).
// 열거값의 범위는 다른 숫자처럼 보지 않는다.
var NUMERIC = ['mni', 'mbs', 'mia', 'mnm', 'mt', 'csy', 'nct', 'exc', 'los', 'cst', 'mgd', 'btl', 'bts',
               'psn', 'pn', 'nsp', 'nec', 'sst',
               'regs', 'trn', 'mtcc', 'lit', 'gec', 'luec',
               'lvl', 'colSn', 'red', 'green', 'blue', 'brigs'];

// 실수 속성 — hd_tempe 의 curT0(온도, 음수·소수). 응답의 hd 갈래가 parseFloat 로 되돌린다.
// 유한한 숫자와 그것을 적은 문자열(지수 표기 포함)만 받고, 그 밖은 400-78 이다 — "warm" ·
// "1e400" 이 201 로 저장되고 응답이 null 을 냈다. 받은 문자열을 그대로 저장하므로 길이는
// 저장 컬럼(fcnt.curT0 varchar(45)) 안이어야 한다. 시험이 스키마와 대조한다.
var FLOAT = ['curT0'];
var FLOAT_MAX_LEN = 45;
var FLOAT_TEXT = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

// 불리언 속성 — true · false 와 그것을 적은 문자열("true" · "false")만 받는다. 입구가
// 불리언을 이미 문자열로 바꾼 뒤라 둘을 가르지 않는다(숫자 검사가 "5" 를 받는 것과 같다).
// 그 밖의 값(1 · "yes" · 객체)은 400-76 이고, 빈 문자열은 숫자와 같이 null 로 바꾼다.
// 받아 두면 그대로 저장되고 응답은 false 로 나간다 — rr:"yes" 로 등록한 AE 가 rr:false 를 받는다.
// ae rr 은 필수라 빈 문자열(→ null)이 생성은 400-26, 갱신은 400-72 다.
// 뒤의 셋은 hd_* 의 lock · powerSe · sus(2026-12-10) — lock:"yes" 가 201 로 false, lock:1 이 true 였다.
// trps·tren(ae·csr) · rlkl(lcp) · vlde(smd)는 Release 3 맞추기 2단계(2026-12-15)의 새 불리언이다.
var BOOLEAN = ['rr', 'disr', 'ln', 'ud', 'att', 'cus', 'ena', 'dis', 'rbo', 'far',
               'trps', 'tren', 'rlkl', 'vlde',
               'lock', 'powerSe', 'sus'];

// 그 타입의 생성·갱신 목록에 있는 속성만 본다. 같은 이름이 다른 타입에서는 숫자가
// 아닐 수 있고, 목록에 없는 속성(cni·ty 처럼 CSE 가 채우는 것)은 뒤 단계가 거부한다.
function settable(rootnm, attr) {
    var lists = [attr_lists.create_m_attr_list, attr_lists.create_opt_attr_list,
                 attr_lists.update_m_attr_list, attr_lists.update_opt_attr_list];
    for (var i = 0; i < lists.length; i++) {
        if ((lists[i][rootnm] || []).indexOf(attr) !== -1) {
            return true;
        }
    }
    return false;
}

function within(digits, max) {
    var s = digits.replace(/^0+(?=\d)/, '');
    return s.length <= 16 && Number(s) <= max;
}

function is_count(v, max) {
    if (typeof v === 'number') {
        return Number.isInteger(v) && v >= 0 && v <= max;
    }
    return typeof v === 'string' && /^[0-9]+$/.test(v) && within(v, max);
}

function is_bool(v) {
    return v === true || v === false || v === 'true' || v === 'false';
}

function is_real(v) {
    if (typeof v === 'number') {
        return Number.isFinite(v);
    }
    return typeof v === 'string' && v.length <= FLOAT_MAX_LEN && FLOAT_TEXT.test(v) && Number.isFinite(Number(v));
}

/**
 * body 는 접두를 뗀 본문 안쪽(request.bodyObj[rootnm]). 빈 문자열은 그 자리에서 null 로
 * 바꾼다. 문제가 없으면 null, 정수가 틀리면 '400-73', 불리언이 틀리면 '400-76',
 * 실수가 틀리면 '400-78' 을 돌려준다.
 */
function check(rootnm, body) {
    if (body === null || typeof body !== 'object') {
        return null;
    }
    for (var attr in body) {
        if (!Object.prototype.hasOwnProperty.call(body, attr) || !settable(rootnm, attr)) {
            continue;
        }
        var numeric = NUMERIC.indexOf(attr) !== -1;
        var real = FLOAT.indexOf(attr) !== -1;
        if (!numeric && !real && BOOLEAN.indexOf(attr) === -1) {
            continue;
        }
        var v = body[attr];
        if (v === null || v === undefined) {
            continue;
        }
        if (v === '') {
            body[attr] = null;
            continue;
        }
        if (numeric) {
            if (!is_count(v, LIMIT[attr] || MAX_SAFE)) {
                return '400-73';
            }
        }
        else if (real) {
            if (!is_real(v)) {
                return '400-78';
            }
        }
        else if (!is_bool(v)) {
            return '400-76';
        }
    }
    return null;
}

exports.check = check;
exports.NUMERIC = NUMERIC;
exports.BOOLEAN = BOOLEAN;
exports.FLOAT = FLOAT;
exports.FLOAT_MAX_LEN = FLOAT_MAX_LEN;
exports.LIMIT = LIMIT;
exports.MAX_SAFE = MAX_SAFE;
