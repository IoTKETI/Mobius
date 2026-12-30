'use strict';
// ty 결정의 단일 진실원.
//
// 예전에는 리소스 타입을 정하는 곳이 다섯 군데였다.
//
//   check_xm2m_headers        Content-Type 의 ty=N
//   check_resource_supported  본문 루트 이름 — 위를 무조건 덮어쓴다
//   check_type_update_resource  본문 루트 이름 — 또 다른 알고리즘
//   check_allowed_app_ids     둘이 어긋났는지 뒤늦게 검사
//   check_request_query_rt    '17' 로 바꿨다 되돌린다
//
// 덮어쓰기 때문에 Content-Type 의 ty 는 어디에도 쓰이지 않고 버려졌다.
// application/json;ty=3 에 {"m2m:ae":...} 를 보내면 AE 가 201 로 만들어졌다.
// 알고리즘이 두 벌이라 한쪽만 mgoType 을 알았고, 그래서 mgmtObj 는
// 생성이 막힌 채로 남았다.
//
// 이 모듈은 responder 의 표만 읽는 순수 동기 모듈이다. app.js 는 require 하는
// 순간 cluster.fork() 와 listen 이 돌아 단위 테스트가 불가능하므로 여기에 둔다.

var responder = require('./responder');

// oneM2M 표준에 없는 Mobius 내부 별칭이다.
//
// 91~98(hd_*)은 flexContainer(28)의 별칭이다 — resource.js:939 가 저장 직전
// 다시 '28' 로 되돌린다. 클라이언트가 Content-Type 에 넣을 수 있는 표준 값은
// 28 뿐이므로 "ty=28 인데 본문은 hd:dooLk" 는 어긋남이 아니라 정상 트래픽이다.
// WS·MQTT 프록시는 CREATE 에 항상 ty 를 붙이므로, 이것을 불일치로 보면
// 두 바인딩의 hd:* 생성이 예외 없이 전부 깨진다.
var ALIAS_OF = {
    '91': '28', '92': '28', '93': '28', '94': '28',
    '95': '28', '96': '28', '97': '28', '98': '28'
};

function canonical(ty) {
    return Object.prototype.hasOwnProperty.call(ALIAS_OF, ty) ? ALIAS_OF[ty] : ty;
}

// CSEBase srt 로 알릴 타입 — 만들 수 있는 타입(ty_list)에서 내부 별칭을 뺀 복사본.
// 별칭은 m2m:resourceType 열거에 없는 번호라 밖으로 내보내면 표준에 없는 타입을 광고하게 된다
// (Release 3 맞추기 1단계, 2026-12-15). 별칭의 표준 번호(28)는 목록에 남는다.
exports.advertised = function (ty_list) {
    return ty_list.filter(function (ty) { return !Object.prototype.hasOwnProperty.call(ALIAS_OF, String(ty)); });
};

// 'm2m:cnt' -> 'cnt', 'hd:dooLk' -> 'hd_dooLk', 접두 없는 'cnt' -> 'cnt'
//
// 접두를 떼는 규칙이 app.js 두 곳에 따로 복사돼 있었다. 한쪽만 고치면
// 두 경로의 판정이 갈린다 — 그래서 한 곳에 둔다.
exports.normalize_root_name = function (key) {
    if (typeof key !== 'string') {
        return '';
    }
    if (key.split(':')[0] === 'hd') {
        return key.replace('hd:', 'hd_');
    }
    return key.replace('m2m:', '');
};

/**
 * 본문 루트 이름과 Content-Type 의 ty 로 리소스 타입을 정한다.
 *
 * @param {string} root_key   본문 최상위 키 원문 ('m2m:cnt', 'hd:dooLk', 'cnt' ...)
 * @param {string|null} header_ty  Content-Type 의 ty 값. 헤더에 없었으면 null
 * @returns {{rsc: string, ty: string|null, rootnm: string|null}}
 *
 * ty 는 반드시 문자열이다. typeRsrc 의 키가 문자열이고, resource.js 가
 * rid.next_rn(request.ty) 로 ri 접두 문자열을 만들기 때문이다.
 *
 * header_ty 를 **뒤집지 않는다.** 어긋나면 400-42 로 끊고, 맞으면 본문 쪽
 * 값을 돌려준다(별칭 정밀화: ty=28 + hd:dooLk -> '98'). 그래서 호출부는
 * request.ty 한 필드에 넣었다 꺼내 써도 값이 모순되지 않는다.
 *
 * header_ty 가 null 이면 대조하지 않고 본문이 이긴다. WS·MQTT 는 PUT 에
 * ty 를 붙이지 않으므로(pxy_ws.js, pxy_mqtt.js) 이 경로가 필요하다.
 */
exports.resolve = function (root_key, header_ty) {
    var rootnm = exports.normalize_root_name(root_key);

    var ty = null;
    for (var key in responder.typeRsrc) {
        if (Object.prototype.hasOwnProperty.call(responder.typeRsrc, key)) {
            if (responder.typeRsrc[key] === rootnm) {
                ty = String(key);
                break;
            }
        }
    }

    if (ty === null) {
        // mgmtObj 구체 타입(fwr/bat/dvi/dvc/rbo)이 여기로 온다. typeRsrc 에는
        // 13:"mgo" 만 있고 구체 타입은 responder.mgoType 에 따로 있다.
        // 하위 계층은 이미 ty=13 + rootnm='fwr' 을 전제로 쓰여 있다
        // (mgo.js 의 build_mgo, resource.js 의 mgd 분기, sql_action 의 insert_fwr).
        //
        // **막아 둔 이유는 해소됐다.** 원래 근거는 "sql_action 의 mgo 계열
        // 10개가 이스케이프 없는 문자열 조립이라 여기서 열어 주면 요청 본문이
        // 그대로 SQL 에 들어간다" 였는데, 그 열 함수(insert/update ×
        // fwr·bat·dvi·dvc·rbo)는 이제 BODY_TABLES / BODY_UPDATES 를 통해
        // 바인딩으로 나간다. 값이 SQL 문자열에 들어가지 않는다.
        //
        // 그래도 **열지 않는다.** 여는 것은 지금까지 거절되던 리소스 타입을
        // 받기 시작하는 동작 변경이고, 그 아래 경로(build_mgo 의 mgd 분기,
        // mgo 테이블의 스키마, 조회·수정·삭제)는 한 번도 실제로 밟힌 적이
        // 없다. 열려면 그 경로를 먼저 검증해야 한다 — 별도 판단 사항이다.
        return { rsc: '400-3', ty: null, rootnm: null };
    }

    if (header_ty != null && header_ty !== '' && canonical(header_ty) !== canonical(ty)) {
        return { rsc: '400-42', ty: null, rootnm: null };
    }

    return { rsc: '200', ty: ty, rootnm: rootnm };
};

exports._ALIAS_OF = ALIAS_OF;
exports._canonical = canonical;
