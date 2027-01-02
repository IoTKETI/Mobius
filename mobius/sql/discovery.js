// discovery — 필터 정규화부터 골격(재귀 CTE) · 자식 질의 · 타입 표 속성 채우기까지.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).

var _this = require('../sql_action');

var responder = require('../responder');
var facade = require('../db');
var not_trashed = require('./common').not_trashed;

// 에러 술어. 코어가 드라이버 코드를 직접 보지 않게 한다 — 어댑터가 붙인
// 중립 코드만 여기서 해석한다. resource.js:51 도 같은 모듈을 쓴다.
var db_errors = require('../db/errors');

const max_search_count = 2000;

// --- discovery 파라미터 정규화 ---
//
// 원래는 SQL Injection 방어였다 (한국전자기술연구원 취약점 보고,
// Mobius <=2.5.15). 필터 값을 문자열 concat 으로 WHERE 에 넣고 있어서,
// 넣기 전에 값마다 SQL 리터럴 이스케이프를 걸었다.
//
// **그 이스케이프는 없앴다.** build_search_query 가 값을 이름 바인딩으로
// 넘기므로 값이 SQL 문자열에 들어가지 않는다. 이스케이프를 남겨 두면
// 이중으로 걸려 `it's` 를 찾는 요청이 `it''s` 를 찾게 된다.
// 이스케이프는 하나만 빠져도 뚫리고 방언마다 규칙이 다르다 — 바인딩이
// 그 문제를 통째로 없앤다.
//
// 숫자 검증은 남긴다. 그 값들은 바인딩이 아니라 여전히 SQL 에 직접 들어가거나
// (limit / offset / sk_lvl) 분기 판단에 쓰인다:
//   sza / szb   바인딩이지만 parseInt 로 수가 되어야 비교가 성립한다
//   la / ofst   limit / offset 리터럴
//   lvl         재귀 깊이 상한 리터럴
//   ty          requested_ty_list / size_filter_excludes_all 이 읽는다
// 정수가 아니면 해당 필터를 **버린다**(fail-safe) — 예전과 같다.
function sanitize_discovery_query(query) {
    if (!query || typeof query !== 'object') {
        return;
    }
    var isUint = function (v) { return /^[0-9]+$/.test(String(v)); };

    // 숫자 컨텍스트: sza/szb/la/ofst/lvl 은 따옴표 없이 삽입되므로 정수만 허용
    ['sza', 'szb', 'la', 'ofst', 'lvl'].forEach(function (k) {
        if (query[k] != null && !isUint(query[k])) {
            delete query[k];
        }
    });

    // ty: 단일 정수 또는 정수 목록만 허용
    if (query.ty != null) {
        var tys = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        if (!tys.every(isUint)) {
            delete query.ty;
        }
    }

    // 문자열 필터는 **값 자체는 손대지 않지만 타입은 본다.**
    //
    // 이스케이프는 없앴다(바인딩이 하므로). 그런데 옛 esc_sql_str 이
    // String(v) 를 겸하고 있어서, 그것을 지우자 문자열이 아닌 값이 그대로
    // 바인딩까지 흘러갔다.
    //
    // express 는 query parser 기본값이 'extended'(qs)라 ?cra[x]=1 이 객체
    // { x: '1' } 가 된다. 그 객체를 바인딩하면 node-mysql 의 SqlString 이
    // objectToValues 로 펼쳐 `x` = '1' 을 SQL 에 써 넣는다:
    //
    //   ?rn[x]=1    ->  and rn = `x` = '1'        ER_BAD_FIELD_ERROR -> 500
    //   ?cra[x]=1   ->  and `x` = '1' <= ct       문법은 맞다. 0 <= ct 가 참이라
    //                                             **cra 필터가 통째로 무력화**된다
    //
    // 두 번째가 더 나쁘다 — 에러 없이 전건이 나간다. 옛 코드는 String(v) 덕에
    // '[object Object]' 가 되어 0건이었다(정답은 아니지만 fail-safe 였다).
    //
    // 그래서 스칼라가 아니면 그 필터를 **버린다**. 숫자 쪽과 같은 fail-safe 다.
    // lbl 만 배열을 허용한다 — 라벨 여럿(lbl=a&lbl=b)이 정상 요청이고
    // build_search_query 가 OR 그룹으로 묶는다.
    var isScalar = function (v) {
        return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    };

    ['rn', 'cty', 'cra', 'crb', 'ms', 'us', 'exa', 'exb', 'sts', 'stb'].forEach(function (k) {
        if (query[k] == null) { return; }
        if (!isScalar(query[k])) { delete query[k]; }
    });

    if (query.lbl != null) {
        if (Array.isArray(query.lbl)) {
            if (!query.lbl.every(isScalar)) { delete query.lbl; }
        }
        else if (!isScalar(query.lbl)) {
            delete query.lbl;
        }
    }
}
exports.sanitize_discovery_query = sanitize_discovery_query;

/**
 * discovery 필터를 WHERE 조각으로 만든다.
 *
 * **클라이언트 값은 전부 이름 바인딩으로 나간다.** 예전에는 util.format 으로
 * SQL 문자열에 직접 이어 붙였고, 그래서 sanitize_discovery_query 가 값마다
 * 손으로 이스케이프해야 했다(한국전자기술연구원 취약점 보고, Mobius <=2.5.15).
 * 이스케이프는 하나만 빠져도 뚫리고, 방언마다 규칙이 다르다.
 *
 * **위치 바인딩(?)이 아니라 이름 바인딩(:name)이어야 한다.** 값 안에 물음표가
 * 있으면 knex 가 그것까지 자리표로 세어 "Expected N bindings, saw N+1" 로
 * 죽는다. 물음표는 리소스 이름이나 라벨에 얼마든지 들어가는 평범한 글자다
 * (재현: ?fu=1&rn=what%3F -> HTTP 500). 이름 바인딩은 :name 만 찾는다.
 * 골격 CTE 의 :root_ri 도 같은 이유로 이름 바인딩이다.
 *
 * 돌려주는 것: { where, bindings }
 *   where     ' and ...' 로 시작하는 조각 (없으면 빈 문자열)
 *   bindings  { q_xxx: 값 }  — 호출부가 :root_ri 와 합쳐 넘긴다
 */
function build_search_query(query) {
    var where = '';
    var b = {};
    var n = 0;
    // 이름은 겹치면 안 된다. 라벨/타입이 여럿일 수 있어 일련번호를 붙인다.
    function bind(v) {
        var k = 'q' + (n++);
        b[k] = v;
        return ':' + k;
    }

    if (query.lbl != null) {
        // lbl 은 JSON 배열을 담은 문자열이라 like 로 찾는다. 패턴 전체를
        // 값으로 넘긴다.
        //
        // **주의: 이것이 값 안의 % 를 막아 주지는 않는다.** LIKE 는 패턴
        // 피연산자가 바인딩이어도 그 안의 % / _ 를 와일드카드로 해석한다.
        // ?lbl=a%b 는 전환 전후 모두 lbl like '%"%a%b%"%' 로 나간다.
        // 막으려면 값에서 % / _ 를 이스케이프하고 ESCAPE 절을 붙여야 하는데,
        // 그건 동작 변경이라 여기서 하지 않는다.
        //
        // 분기 조건은 예전 그대로 둔다. lbl 이 'a,b' 같은 **문자열**이면
        // 아래 else 가 query.lbl.length 로 문자열 길이를 돌아 글자 하나씩을
        // 라벨로 본다 — 원래 있던 결함이고 여기서 고치지 않는다.
        // (lbl=a&lbl=b 로 오면 배열이라 정상이다.)
        var like = function (v) { return '%"%' + v + '%"%'; };
        if (query.lbl.toString().split(',')[1] == null) {
            where += ' and lbl like ' + bind(like(query.lbl));
        }
        else {
            // 라벨 여러 개는 OR 로 묶는다. 괄호가 없으면 뒤에 오는 필터가
            // 마지막 라벨에만 걸린다 — AND 가 OR 보다 세다:
            //   and lbl~a or lbl~b and ty=3  ->  (lbl~a) or ((lbl~b) and ty=3)
            // 그러면 ty 를 줘도 첫 라벨은 타입 상관없이 다 딸려 나온다.
            var parts = [];
            for (var i = 0; i < query.lbl.length; i++) {
                parts.push('lbl like ' + bind(like(query.lbl[i])));
            }
            where += ' and (' + parts.join(' or ') + ')';
        }
    }

    if (query.ty != null) {
        // 타입은 **등치**여야 한다. MySQL 재귀 CTE 안에서는 ref 접근만 되고
        // range 가 안 되어, ty in (...) 이나 ty < 4 로 쓰면 인덱스가 pi 까지만
        // 듣고 나머지는 필터가 된다 (배포 실측 6,961ms vs 434ms).
        // 값은 예전 리터럴과 같게 문자열로 넘긴다.
        var tys = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        if (tys.length === 1) {
            where += ' and ty = ' + bind(String(tys[0]));
        }
        else {
            var ors = tys.map(function (t) { return 'ty = ' + bind(String(t)); });
            where += ' and (' + ors.join(' or ') + ')';
        }
    }

    if (query.cra != null) { where += ' and ' + bind(query.cra) + ' <= ct'; }
    if (query.crb != null) { where += ' and ct < ' + bind(query.crb); }
    if (query.ms != null) { where += ' and ' + bind(query.ms) + ' <= lt'; }
    if (query.us != null) { where += ' and lt < ' + bind(query.us); }
    if (query.exa != null) { where += ' and ' + bind(query.exa) + ' <= et'; }
    if (query.exb != null) { where += ' and et < ' + bind(query.exb); }
    if (query.sts != null) { where += ' and st < ' + bind(query.sts); }
    if (query.stb != null) { where += ' and ' + bind(query.stb) + ' <= st'; }

    // sza / szb 는 contentInstance 의 크기(cs)를 본다.
    //
    // ── 어느 테이블의 cs 를 보는가 ──────────────────────────────────────
    // 원본은 cin 에 있다. 그런데 lookup 에 사본을 두었고(011 + 백필),
    // 사본을 보면 조인이 통째로 사라진다 — 배포 실측 3배 차이다.
    //
    // 사본을 믿어도 되는지는 **데이터 상태**가 정한다. 012 가 "안 채워진 CIN 이
    // 하나도 없다" 를 확인해야만 적용되고, mobius/db_bootstrap.js 가 기동 때
    // 그 기록을 보고 이 전역을 세운다.
    //
    // **없으면 예전 경로다.** 백필 전에 사본을 보면 아직 안 채워진 옛 CIN 이
    // 조용히 사라진다(cs 가 null 이라 어떤 비교도 참이 안 된다). 에러도 안 나고
    // 결과만 줄어든다. 그래서 기본값이 안전한 쪽이어야 한다.
    //
    // 예전에는 별칭 없이 cs 라고 써서 lookup 에 붙였고, 그때는 lookup 에 그
    // 컬럼이 없어 SQL 준비 단계에서 깨져 **항상 HTTP 500** 이었다.
    // 8년 전 mobiusdb.sql 에서 컬럼을 뺄 때 이쪽을 안 고친 것이었다.
    // 지금은 컬럼이 다시 생겼으므로 그 이름이 옳다 — 다만 채워졌을 때만이다.
    //
    // 크기는 수로 비교한다 — cs 는 MySQL 이 int, SQLite 가 TEXT 다.
    var cs_col = lookup_has_cin_attrs() ? 'r.cs' : 'c.cs';
    if (query.sza != null) {
        where += ' and ' + bind(parseInt(query.sza, 10)) + ' <= ' + facade.numericExpr(cs_col);
    }
    if (query.szb != null) {
        where += ' and ' + facade.numericExpr(cs_col) + ' < ' + bind(parseInt(query.szb, 10));
    }

    if (query.rn != null) { where += ' and rn = ' + bind(query.rn); }

    // cty 절이 여기 있었다(`and c.cnf = ?`). 지원하지 않기로 해서 지웠다 —
    // presearch_action 이 400-65 로 먼저 끊으므로 여기 도달하지 않는다.
    // 이유는 mobius/reason.js 의 400-65 주석에 있다.

    return { where: where, bindings: b };
}
exports._build_search_query = build_search_query;

// build_children_sql 에 "부모를 제한하지 마라" 를 말하는 표식.
//
// null 이나 빈 배열을 쓰면 안 된다 — 그 둘은 이미 "부모가 없다"(=답이 없다)를
// 뜻하고, 정반대인 이 뜻을 같은 값으로 나타내면 조용히 0건이 된다.
// 객체를 쓰는 이유도 그것이다: `!parents` 같은 검사에 절대 안 걸린다.
var ALL_PARENTS = { all_parents: true };
exports.ALL_PARENTS = ALL_PARENTS;

// lookup.cs / lookup.cnf 를 믿어도 되는가.
//
// 011 이 컬럼을 만들고, tools/backfill-lookup-cin-attrs.js 가 옛 행을 채우고,
// 012 가 "안 채워진 CIN 이 하나도 없다" 를 확인해야 이 전역이 참이 된다.
// mobius/db_bootstrap.js 가 기동 때 마이그레이션 기록을 보고 세운다.
//
// **기본값이 거짓이어야 한다.** 참이면 아직 안 채워진 행이 discovery 결과에서
// 조용히 사라진다 — 에러도 안 나고 답만 줄어든다. 거짓이면 예전처럼 cin 을
// 조인한다: 느리지만 맞다.
function lookup_has_cin_attrs() {
    return global.lookup_has_cin_attrs === true;
}
exports._lookup_has_cin_attrs = lookup_has_cin_attrs;

// cin 을 조인해야 하는가.
//
// sza / szb 는 CIN 의 크기를 본다. 그 값이 lookup 에도 있으면(백필 완료)
// **조인이 통째로 필요 없다** — 배포 실측으로 3배 차이다.
//
// cty 가 여기 있었다. 지원하지 않기로 해서 뺐다(400-65).
function needs_cin_join(query) {
    if (lookup_has_cin_attrs()) { return false; }
    return query.sza != null || query.szb != null;
}

// 크기 필터가 붙은 요청인가. **조인 여부와 별개다.**
//
// 골격에서 CIN 없는 부모를 빼는 판단은 조인을 하든 안 하든 똑같이 이득이다
// (부모 개수에 비용이 선형이라 그렇다). 그래서 needs_cin_join 과 나눈다 —
// 백필이 끝나 조인이 사라져도 부모 필터는 계속 걸려야 한다.
function has_size_filter(query) {
    return query.sza != null || query.szb != null;
}
exports.needs_cin_join = needs_cin_join;

// 요청이 고른 ty 목록. 없으면 null (타입을 안 가린다).
function requested_ty_list(query) {
    if (query.ty == null) { return null; }
    var raw = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
    return raw.map(function (t) { return String(t).trim(); }).filter(Boolean);
}

/**
 * 인덱스로 좁힐 수 없는 필터를 쓰면서 타입을 안 고른 요청인가.
 *
 * `lbl` 은 JSON 배열을 담은 문자열이라 `like '%..%'` 로 찾는다. 선행
 * 와일드카드라 어떤 인덱스도 못 탄다. 그래서 타입을 안 고르면 후보가
 * 골격 아래 **모든 자식**이 되고, 그 대부분이 CIN 이다(배포 1억4,560만 행).
 *
 * 배포 실측:
 *   ?fu=1&lbl=status            30초 상한 -> HTTP 500   (0건)
 *   ?fu=1&ty=3&lbl=status       774ms                  (96건)
 *
 * 레이블이 달린 행은 전체에서 극히 적다 — 배포에서 비-CIN 27,677행
 * (ty=3 이 27,333, ty=2 가 338), CIN 은 20만 표본에 9행이다.
 * 즉 후보의 99.95% 를 읽어 버리는 셈이다.
 *
 * 그래서 타입을 안 고르면 **CIN 을 뺀다.** (pi, not_cin) 인덱스가 이미 있어
 * 등치 두 개로 끝난다 — 배포 실측 1.02초 / 96건.
 *
 * CIN 의 레이블은 실제로 쓰인다(예: /Mobius/Arthall/DAQ_1/IR-UWB 의
 * ["signal","only"]). 그래서 **조용히 빼지 않는다** — 호출부가 알 수 있게
 * 표시하고, 찾으려면 ty=4 로 명시하게 한다. 그때는 대상을 좁혀야 한다.
 *
 * ── la 에서는 이 가드가 발동하지 않는다. 그게 맞다 ──────────────────────
 *
 * presearch_action(mobius/resource.js)이 la 요청에 ty='4' 를 박으므로 이
 * 함수는 la 에서 언제나 거짓이다. 클라이언트가 `?la=1&lbl=x` 라고 ty 없이
 * 썼어도 그렇다.
 *
 * **가드가 발동하면 오히려 깨진다.** 이 가드가 하는 일은 CIN 을 빼는 것인데,
 * la 는 정의상 CIN 을 찾는 요청이다. 빼면 언제나 0건이 된다.
 *
 * la 를 묶는 것은 이 가드가 아니라 같은 자리에서 함께 박히는 **lvl='1'** 이다.
 * lvl=1 이면 descendant_max_lvl 이 0 을 주고, build_skeleton_sql 의
 * `max_lvl > 0` 가드가 재귀 분기를 아예 안 만든다. 골격이 루트 한 행이 되어
 * 부모가 언제나 하나다. 그래서 후보는 "한 컨테이너의 CIN" 으로 묶인다 —
 * 전체 1억4,560만 행이 아니다.
 *
 * 남는 위험은 그 한 컨테이너가 클 때다. 배포의 590만 건 컨테이너에 `la` +
 * 맞는 것이 없는 `lbl` 을 걸면 그 5,900,000행을 다 읽는다. 상한(30초)에
 * 걸려 400 과 안내가 나가는 것이 지금의 답이고, 그 이상은 못 한다 —
 * "그 레이블을 가진 최신 CIN" 을 알려면 찾아보는 수밖에 없다.
 *
 * 요약하면 **이 가드를 la 에서 발동시키려 하지 마라.** lvl 고정이 그 자리를
 * 대신한다. test/discovery-truncation.test.js 가 둘 다 못박는다.
 */
function like_filter_without_ty(query) {
    return query.lbl != null && query.ty == null;
}
exports._like_filter_without_ty = like_filter_without_ty;

// cs / cnf 는 contentInstance(ty=4)에만 있다. 그래서 크기·형식 필터가 붙으면
// 결과는 반드시 ty=4 다. 요청이 다른 타입만 찾고 있으면 답이 있을 수 없다.
//
// 이걸 안 보면 DB 가 그 사실을 모른 채 골격 전체를 훑는다 — 배포 서버에서
// `fu=1&ty=3&sza=10` 이 컨테이너 30,281개마다 cin(249GB)을 찾아보고 0건을
// 돌려주느라 30초 상한에 걸렸다. 질의를 아예 던지지 않는 게 맞다.
function size_filter_excludes_all(query) {
    // **has_size_filter 로 판단한다.** "cs 는 CIN 에만 있으니 다른 타입만
    // 찾으면 답이 없다" 는 사실은 그 값을 어느 테이블에서 읽든 똑같다.
    // needs_cin_join 으로 물으면 백필이 끝난 뒤 이 관문이 조용히 꺼진다.
    if (!has_size_filter(query)) { return false; }
    var tys = requested_ty_list(query);
    if (tys === null) { return false; }   // ty 를 안 줬으면 CIN 도 후보다
    return tys.indexOf('4') < 0;
}
exports.size_filter_excludes_all = size_filter_excludes_all;
// search_lookup_parents 는 여기 있었다. 재귀 CTE 로 옮기면서(340b436)
// 쓰이지 않게 되어 주석 처리해 둔 것을, 76줄짜리 죽은 주석으로 남길
// 이유가 없어 지웠다. 필요하면 git 이 갖고 있다.

// 자손 수집이 훑지 않는 타입. 리프(4=cin, 23=sub, 17=req)와
// 별도 경로로 다루는 것(1=acp, 9=grp)이다.
const PRESEARCH_SKIP_TY = ['1', '9', '23', '4'];

// 하위(비-리프 타입) 자손을 재귀 CTE 한 번으로 수집.
//
// max_levels 를 주면 그 깊이까지만 내려간다. 안 주면 무상한이다 —
// background subtree 삭제(resource.js 의 delete_descendants_background)가
// 그렇게 쓴다. 응답 경로에서 무상한으로 쓰면 대형 트리에서 분 단위가 걸린다.
exports.search_parents_lookup_all = function (connection, pi_list, cur_result_ri, result_ri,
                                              callback, max_levels) {
    if (pi_list.length === 0) {
        callback('200');
        return;
    }

    var bounded = (max_levels !== undefined && max_levels !== null);
    if (bounded && max_levels <= 0) {
        callback('200');
        return;
    }

    // 예전에는 pi 를 `'${id}'` 로 SQL 에 그대로 끼워 넣었다. pi 는 DB 에서 읽은
    // ri 이고 그 ri 는 클라이언트가 정한 rn 을 담으므로 2차 주입 통로였다.
    var anchor_marks = pi_list.map(function () { return '?'; }).join(',');
    var bindings = pi_list.slice();

    // ty 제외 목록도 바인딩으로 넘긴다. 앵커와 재귀 항에 각각 한 벌씩 필요하다.
    var ty_marks = PRESEARCH_SKIP_TY.map(function () { return '?'; }).join(',');
    bindings = bindings.concat(PRESEARCH_SKIP_TY);

    var depth_sel = bounded ? ', 1 AS depth' : '';
    var depth_rec = bounded ? ', p.depth + 1' : '';
    var depth_lim = '';
    if (bounded) {
        depth_lim = ' AND p.depth < ?';
    }

    var sql =
        'WITH RECURSIVE hierarchy AS (' +
        '  SELECT ri, ty, pi' + depth_sel + ' FROM lookup' +
        '   WHERE pi IN (' + anchor_marks + ') AND ty NOT IN (' + ty_marks + ')' +
        '  UNION ALL' +
        '  SELECT l.ri, l.ty, l.pi' + depth_rec + ' FROM lookup l JOIN hierarchy p ON l.pi = p.ri' +
        '   WHERE l.ty NOT IN (' + ty_marks + ')' + depth_lim +
        ') SELECT ri, ty, pi FROM hierarchy';

    bindings = bindings.concat(PRESEARCH_SKIP_TY);
    if (bounded) { bindings.push(max_levels); }

    facade.run(facade.raw(sql, bindings), connection, function (err, rows) {
        if (err) {
            console.error('[search_parents_lookup] Error:', rows);
            callback('500-1');
            return;
        }
        rows = rows || [];
        for (var i = 0; i < rows.length; i++) {
            result_ri.push(rows[i]);
        }
        callback('200');
    });
};


// discovery 로 찾은 lookup 행에 타입 테이블(cnt / cin / ae ...)의 속성을 채운다.
// 타입 테이블에 짝이 없는 행은 응답에서 뺀다 — lookup 에만 남은 고아다
// (배포 서버에 실제로 ty=3 기준 2건 있다).
//
// 예전에는 결과 **한 건마다 질의 하나**를 순차로 던졌다. resource.js 의
// retrieve 가 fu / rcn 과 무관하게 이 함수를 부르므로, lim=2000 이면
// CTE 1회 + 단건 조회 2,000회이고 그동안 커넥션 하나를 계속 쥐고 있었다.
// 타입별로 묶으면 타입 수만큼(대개 1~3회)으로 끝난다.
//
// count 인자는 그 재귀 구현의 잔재다. 호출부(resource.js)가 0 을 넘기고,
// 이제는 읽지 않는다.
exports.select_spec_ri = function (connection, found_Obj, count, callback) {
    // 키 순서가 곧 응답 순서다. 아래에서 **이미 있는 키에만 대입**하므로
    // (새 키를 만들지 않으므로) 순서가 보존된다.
    var ris = Object.keys(found_Obj);
    if (ris.length === 0) {
        callback('200');
        return;
    }

    // 타입별로 나눈다.
    var by_table = {};
    var i;
    for (i = 0; i < ris.length; i++) {
        var table = responder.typeRsrc[found_Obj[ris[i]].ty];
        if (!table) {
            // 예전에는 facade.k(undefined) 가 만든 SQL 이 깨져 500 이 났다.
            // 결과는 같게 두되 원인을 알아볼 수 있게 남긴다.
            console.error('[select_spec_ri] unknown ty=' + found_Obj[ris[i]].ty +
                          ' ri=' + ris[i] + ' — responder.typeRsrc 에 없다');
            callback('500-1');
            return;
        }
        if (!by_table[table]) { by_table[table] = []; }
        by_table[table].push(ris[i]);
    }

    // ri 는 최대 200자라 500개씩이면 IN 목록이 100KB 남짓이다.
    var CHUNK = 500;
    var tables = Object.keys(by_table);
    var spec_by_ri = {};

    function done() {
        for (var k = 0; k < ris.length; k++) {
            var ri = ris[k];
            if (spec_by_ri[ri]) { found_Obj[ri] = Object.assign(found_Obj[ri], spec_by_ri[ri]); }
            else { delete found_Obj[ri]; }
        }
        callback('200');
    }

    function next_table(ti) {
        if (ti >= tables.length) { return done(); }
        var t = tables[ti];
        var list = by_table[t];
        var pos = 0;

        function next_chunk() {
            if (pos >= list.length) { return next_table(ti + 1); }
            var chunk = list.slice(pos, pos + CHUNK);
            pos += CHUNK;

            facade.run(facade.k(t).select('*').whereIn('ri', chunk), connection,
                function (err, rows) {
                    if (err) {
                        console.error('[select_spec_ri] ' + t + ': ' + db_errors.text(rows));
                        return callback('500-1');
                    }
                    rows = rows || [];
                    for (var r = 0; r < rows.length; r++) {
                        // makeObject 가 행을 제자리에서 고치므로 키를 먼저 잡아 둔다.
                        var key = rows[r].ri;
                        makeObject(rows[r]);
                        spec_by_ri[key] = rows[r];
                    }
                    next_chunk();
                });
        }

        next_chunk();
    }

    next_table(0);
};

// discovery 는 두 백엔드 모두 재귀 CTE 로 골격을 만든 뒤, 그 골격을 부모
// 목록으로 삼아 자식을 뽑는다. **문장은 둘이다.**
//
// 예전에는 MySQL 만 "레벨별로 부모를 모아 두고 부모마다 질의" 하는 2단계였다.
// 그 방식은 레벨당 2,000개 상한이 있어 큰 트리에서 결과가 조용히 잘렸고,
// 부모 수만큼 왕복이 생겼다. SQLite 는 이미 CTE 였으므로 CTE 로 통일했다.
//
// 그 다음 단계로 골격 CTE 와 자식 질의를 **한 문장으로 붙였다가 다시 갈랐다.**
// 붙여 두면 pi 가 조인에서 오므로 MySQL 이 ref 접근을 골라 인덱스를
// (pi, ty) 까지만 쓰고, ct 는 키 범위가 아니라 ICP 로 스캔하며 거른다:
//
//   EXPLAIN FORMAT=JSON (배포 실측 2026-09-01)
//     table: r  access_type: ref  key: idx_lookup_pi_ty_ct
//     used_key_parts: ["pi", "ty"]                 <- ct 가 없다
//     index_condition: ('2026...' <= `r`.`ct`)     <- 스캔하며 거른다
//
// 그래서 부모마다 그 컨테이너의 CIN 인덱스 항목을 끝까지 훑었다.
// /Mobius/KETI_MUV/Mission_Data 는 부모 2,806개에 CIN 2,282만 건이고
// 가장 큰 컨테이너 하나가 593만 건이다 — 30초 상한에 걸려 하루 4건 500 이 났다.
// lim 은 도움이 안 된다. cra 가 "지금" 이면 매칭이 0건이라 조기 종료가
// 일어나지 않고 전부 훑는다 — **0건일 때가 가장 느리다.**
//
// pi 가 상수 목록이면 range 옵티마이저가 ct 까지 키 범위에 넣는다:
//   join skel      ref    key_len 606 (pi, ty)       30,000ms 타임아웃
//   LATERAL        ref    key_len 606                동일 — 안 된다
//   pi IN (목록)   range  key_len 671 (pi, ty, ct)      126ms
// 매칭 개수와 무관하다(부모당 O(그 부모의 행 수) -> O(log n)):
//   cra=지금 0건 0.126초 / 오늘 343건 0.12초 / 전체(후보 2,282만) 0.42초
//
// 골격은 "CIN(ty=4) 이 아닌 자식" 을 따라 넓힌다. 조건의 표현은 백엔드마다
// 다르므로 파사드가 낸다 — facade.notCinPredicate() / notCinIndexName() 참고.
// (MySQL 은 재귀 CTE 안에서 등치만 인덱스를 타므로 가상 생성 컬럼을 쓴다)

// 큰 트리에서 pathological 한 질의(ty 없이 lbl like '%..%' 등)가 커넥션을
// 오래 붙잡지 않도록 문장 단위 상한을 건다. 지원하지 않는 백엔드에서는 null 이라
// 아무것도 붙지 않는다. 배포 서버 실측: 그런 질의는 현행 코드에서도 23초 걸린다.
const DISCOVERY_TIMEOUT_MS = 30000;

// 자식 질의 하나에 넣을 부모(IN 목록)의 최대 개수.
//
// **배치는 선택이 아니라 필수다 — 안 나누면 조용히 더 나빠진다.**
// range_optimizer_max_mem_size 가 8MB 다. IN 목록이 그 예산을 넘으면 MySQL 은
// range 를 **포기하고** 전체 인덱스 스캔으로 떨어진다. 경고도 에러도 없다.
//
//   부모 수    접근                옵티마이저 추정 행
//   2,000      range                        2,015
//   5,000      range                        5,015
//   8,000      range                        8,015
//   10,000     index (전체 스캔)       61,947,616     <- 여기서 무너진다
//
// 전환점은 8,000~10,000 사이이고 **경로 문자열 길이에 따라 움직인다.**
// 그래서 여유 2배를 두고 4,000 으로 잡는다. 이 값을 올리면 어느 날 경로가
// 길어졌다는 이유만으로 전체 스캔으로 떨어진다 — test/discovery-cte.test.js
// 가 상한을 못박고 있다.
//
// CSE 루트 /Mobius 의 골격은 34,414 노드이므로 루트 최악 9배치다.
// (골격 빌드 자체는 병목이 아니다 — 루트 34,414개가 0.32초다. 단
//  force index (idx_lookup_pi_notcin) 를 빼면 25초를 넘긴다.)
//
// SQLite: 번들 sqlite3 3.44.2 에서 바인딩 999 / 5,000 / 32,766 개 전부 통과.
// 4,000 은 양쪽 백엔드에서 안전하다.
const DISCOVERY_PARENT_BATCH = 4000;

// 배치 하나를 던질 가치가 있는 최소 남은 예산.
const MIN_BATCH_BUDGET_MS = 100;

// **예산은 부모 수가 아니라 range 조합 수다.**
//
// 위 표의 "부모 수" 는 ty 를 하나만 준 질의로 잰 값이다. ty 를 여러 개 주면
// where 가 (ty = :q0 or ty = :q1 ...) 이 되고, 옵티마이저는 부모마다 ty 값
// 수만큼 범위를 만든다 — 조합은 (부모 수 x ty 값 수)다. ty 를 넷 주면
// 부모 4,000 개가 16,000 조합이 되어 위 표의 붕괴 지점을 훌쩍 넘는다.
//
// 그래서 배치를 ty 값 수로 나눈다. ty 를 안 주면 ty 술어가 없으므로 1 이다.
function discovery_batch_size(query) {
    var n = 1;
    if (query.ty != null) {
        var list = Array.isArray(query.ty) ? query.ty : String(query.ty).split(',');
        n = list.filter(function (v) { return String(v).trim() !== ''; }).length || 1;
    }
    return Math.max(1, Math.floor(DISCOVERY_PARENT_BATCH / n));
}
exports.discovery_batch_size = discovery_batch_size;

// lvl -> 골격을 몇 레벨까지 훑을지. null 이면 무제한.
//
// 골격의 루트가 sk_lvl=0 이고 그 자식이 결과 depth 1 이다. lvl=N 이면
// 결과는 depth N 까지이므로 부모는 sk_lvl <= N-1 까지만 있으면 된다.
function descendant_max_lvl(query) {
    if (query.lvl == null) { return null; }
    var n = parseInt(query.lvl, 10);
    if (isNaN(n)) { return null; }
    return Math.max(0, n - 1);
}
exports.descendant_max_lvl = descendant_max_lvl;

// ri 아래 **골격**(자손 중 부모가 될 수 있는 노드)만 뽑는 SQL. {sql, bindings}.
//
// 마지막에 sk_ri / sk_lvl 을 그대로 내보낸다. 자식은 별도 문장이 이 목록을
// pi IN (...) 으로 받아 뽑는다 — 왜 나눴는지는 위 DISCOVERY_PARENT_BATCH
// 주석 위의 설명을 볼 것.
//
// 컬럼 이름을 sk_ 로 접두하는 이유는 그대로다: build_search_query 는 컬럼을
// alias 없이 부르므로(lbl, ty, ct ...) 골격이 ri / ty 같은 이름을 내보내면
// 자식 질의의 where 가 모호해진다.
// budget_ms 는 **이 문장 하나**에 걸 상한이다. 배치 경로는 문장이 여러 개라
// DISCOVERY_TIMEOUT_MS 를 문장마다 새로 걸면 요청 전체 상한이 그 배수로 늘어난다
// (루트 10문장 = 300초). 호출부가 남은 예산을 계산해 넘긴다.
function build_skeleton_sql(ri, query, budget_ms) {
    var C = facade.pathCollate();
    var max_lvl = descendant_max_lvl(query);

    // 재귀항에는 반드시 인덱스를 고정해야 한다.
    //
    // 안 걸면 옵티마이저가 클러스터드 PRIMARY(pi, ri, ty) 를 골라 pi 로만 찾고
    // 나머지를 **필터**로 처리한다. 그러면 골격을 넓히려고 컨테이너를 훑을
    // 때마다 그 컨테이너의 CIN 을 전부 읽는다. 어느 계획을 고르는지는 통계와
    // 캐시 상태로 뒤집혀서, 같은 질의가 아침에 751ms 오후에 80초였고 배포
    // 서버가 실제로 HTTP 500 을 내고 있었다.
    var recur_hint = facade.indexHint(facade.notCinIndexName());

    // 골격은 "CIN 이 아닌 자식" 을 따라 넓힌다 — 분기 하나면 된다.
    //
    // 예전에는 비-리프 타입마다 UNION 분기를 하나씩 만들었다(20개). MySQL 의
    // 재귀 CTE 안에서는 ref(등치) 접근만 되고 range 가 안 되기 때문이다.
    // 배포 서버 실측(2026-08-29, 전체 CSE 골격):
    //   ty in (2,3,5)     인덱스는 pi 까지만, 나머지는 Filter      6,961ms
    //   ty < 4 / ty > 4   인덱스를 고정해도 Filter 로 밀림       125,385ms
    //   ty between        마찬가지                              77,060ms
    //   ty = 'N' 등치 20개                                        4,856ms
    // 골격 30,794노드 × 20 = 616,000회 탐색이 전체 CSE discovery 5초의 대부분이고,
    // 그중 15개 타입은 이 배포에 행이 0개인데도 노드마다 찾아봤다.
    //
    // 이제 lookup 에 (pi, not_cin) 인덱스가 있다(migrations/004). not_cin 은
    // (ty <> 4) 를 담은 가상 생성 컬럼이라 "CIN 이 아니다" 가 등치가 되고,
    // 분기 하나로 끝난다 — 탐색 616,000 -> 34,243 회.
    //
    // ty <> 4 는 SUB / ACP / GRP 도 골격에 넣지만(30,794 -> 34,243) 배포 서버에서
    // 자식을 가진 노드의 타입은 2 / 3 / 5 / 14 뿐이라 결과는 같다. 오히려 앞으로
    // 어떤 타입이 자식을 갖게 되어도 목록을 고칠 필요가 없어 더 안전하다.
    var branches = '';
    // max_lvl 이 0 이면 직계 자식만 보면 되므로 재귀가 아예 필요 없다.
    if (max_lvl === null || max_lvl > 0) {
        var guard = (max_lvl === null) ? '' : ' and s.sk_lvl < ' + max_lvl;
        branches = '\n  union\n' +
            '  select l.ri' + C + ', s.sk_lvl + 1 from lookup l' + recur_hint +
            ' join skel s on l.pi = s.sk_ri' +
            ' where ' + facade.notCinPredicate('l') + guard;
    }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    // 해시 조인을 막는다. 옵티마이저가 재귀항에서 "작은 인덱스를 통째로 훑고
    // 골격의 새 행으로 해시를 만드는" 계획을 고를 때가 있는데, 재귀는 반복마다
    // 상대가 바뀌므로 그 해시를 매번 새로 만든다 (실측 15,584ms -> 4,856ms).
    var lead = 'select ' + facade.optimizerHints([timeout, facade.noHashJoinHint(['l', 's'])]);

    // 골격 컬럼의 콜레이션 조각(C)은 2026-09-06(마이그레이션 018) 뒤로 **빈 문자열**이다.
    // pi 와 ri 가 같은 utf8mb3_bin 이라 캐스트가 필요 없고, 남겨 두면 재귀 조인이
    // l.pi 쪽을 변환해 (pi, not_cin) 인덱스를 잃는다(배포 discovery 30초 타임아웃 —
    // mobius/db/mysql.js 의 pathCollate 주석). 대소문자만 다른 경로는 이제 서로 다른
    // 리소스라 UNION 이 접지 않는 것이 맞다. 아래는 018 전, pi 가 general_ci 였을 때의
    // 사정이다 — 그때는 골격 컬럼을 처음부터 ci 로 캐스트해야 했다.
    //
    // (옛) 조인할 때만 붙이면(s.sk_ri collate ...) 골격 안에 대소문자만 다른 경로가
    // 그대로 남는다. lookup.ri 는 utf8mb3_bin 이라 UNION 이 그것들을 서로 다른
    // 행으로 보기 때문이다. 그러면 같은 자식이 그 수만큼 중복으로 나오고,
    // 호출부가 found_Obj[ri] 로 합치면서 응답이 lim 보다 적어진다.
    //
    // 배포 서버 실측(2026-08-29): 골격 30,855행 중 61행이 대소문자만 다른
    // 중복이었고, ty=3 lim=2000 요청이 2,000행을 받아 1,960건만 돌려줬다.
    // 골격 컬럼을 ci 로 선언하면 UNION 이 원천에서 지운다 — 골격 30,794행,
    // 응답 2,000건, ty=3 전체도 정확히 30,281건(컨테이너 수와 일치).
    //
    // 루트는 **이름 바인딩**(:root_ri)이다. 위치 바인딩(?)을 쓰면 안 된다 —
    // 값 안의 물음표를 knex 가 자리표로 세어 "Expected N bindings, saw N+1" 로
    // 죽는다(재현: ?fu=1&rn=what%3F -> HTTP 500). 자식 질의의 :pN / :qN 도
    // 같은 이유로 이름 바인딩이다.
    // CIN 필터가 붙은 요청이면 **CIN 이 없는 부모를 골격에서 뺀다.**
    //
    // 골격의 재귀 조건은 `ty <> 4` 하나다 — "CIN 이 아닌 자식을 따라 넓힌다" 는
    // 뜻이지 "CIN 을 가진 부모만 고른다" 가 아니다. 그래서 sza / szb 요청에도
    // CIN 이 하나도 없는 컨테이너가 전부 부모 목록에 들어간다.
    //
    // 배포 실측 (/Mobius/KETI_MUV/Mission_Data):
    //   골격 2,900개 중 cni > 0 은 642개 — 나머지 2,258개(78%)가 헛부모다
    //   자식 질의  전체 골격 59ms  ->  cni>0 만 13ms   (lim=20)
    //             전체 골격 86~104ms -> 41~48ms        (lim=2000)
    //   골격 자체는 접는 비용이 0이다 (2,900행 38ms -> 749행 38ms)
    //
    // 비용이 스캔 행 수가 아니라 **부모(range) 개수에 선형**이라 그렇다.
    // range 옵티마이저가 부모마다 범위를 만들고 시크를 한 번씩 한다.
    //
    // ── inner join 은 절대 안 된다 ─────────────────────────────────────
    // cnt 에 행이 없는데 CIN 을 가진 컨테이너가 실재한다 — 배포에서
    // /Mobius/National_Park/Drone_Data/Park_Drone/2023_06_22_T_08_03 이
    // lookup 에 ty=3 으로 있고 cnt 조회는 0행인데 cin 은 475건이다.
    // inner join 이면 그 부모가 조용히 사라져 답이 줄어든다.
    // **모르면 남긴다** — `n.ri is null or n.cni > 0` 이다.
    //
    // ── 콜레이션 ────────────────────────────────────────────────────────
    // pathCollate / riCollate 는 2026-09-06(마이그레이션 018) 뒤로 **빈 조각**이다 —
    // pi · ri · cnt.ri 가 전부 utf8mb3_bin 이라 캐스트할 것이 없다. 캐스트를 남겨 두면
    // 재귀 조인이 l.pi 쪽을 변환해 (pi, not_cin) 인덱스를 잃는다(배포 discovery 30초
    // 타임아웃, mobius/db/mysql.js 참고). 호출 자리는 어댑터 계약으로 남긴다.
    // **needs_cin_join 이 아니라 has_size_filter 로 판단한다.**
    // 부모를 거르는 이득은 조인 여부와 무관하다 — 비용이 부모 개수에
    // 선형이라, 백필이 끝나 조인이 사라져도 이 필터는 계속 걸려야 한다.
    var tail = 'sk_ri, sk_lvl from skel';
    if (has_size_filter(query)) {
        tail = 'sk_ri, sk_lvl from skel s' +
               ' left join cnt n on n.ri = s.sk_ri' + facade.riCollate() +
               ' where n.ri is null or n.cni > 0';
    }

    var sql =
        'with recursive skel as (\n' +
        '  select ri' + C + ' as sk_ri, 0 as sk_lvl from lookup where ri = :root_ri' + branches + '\n' +
        ')\n' +
        lead + tail;

    // max_lvl 로 자르는 일은 호출부가 JS 에서 한다 (search_lookup 참고).
    // 재귀 분기의 s.sk_lvl < max_lvl 가드가 이미 깊이를 막고 있고, 남는 것은
    // 마지막 한 레벨을 부모 목록에서 빼는 일뿐이라 SQL 을 더 복잡하게 할
    // 이유가 없다.
    return { sql: sql, bindings: { root_ri: ri } };
}
exports.build_skeleton_sql = build_skeleton_sql;

// ── "이 시각 뒤에 생긴 cin" 은 골격을 재귀로 만들지 않는다 (2026-12-19) ────────
//
// 배포 discovery 시간의 88.7% 가 ty=4&cra 하나다(접근 로그 하루, 2026-12-18) — AE 26개에 1분마다
// 묻고 거의 늘 0건이다. 재귀는 대상 아래 노드를 다 모으고(KETI_MUV 2,851개) 자식 질의는 그 노드마다
// 범위를 하나씩 찾는다. cin 의 부모는 컨테이너뿐이고(child_types), 가장 새 cin 이 cra 보다 오래된
// 컨테이너에는 답이 없다. 그래서 대상 아래 컨테이너를 인덱스로 훑으며 가장 새 cin 한 건씩만 본다.
//
// 배포 DB 실측(2026-12-19, 이 함수를 실제 요청처럼 26개 동시에 · 10바퀴, 재귀 → 이쪽): 26건을 다 받을 때까지
// 83 → 21ms, 한 건 p90 57.5 → 16.3 · 최대 119.5 → 26.0ms. 답은 26곳 × 세 기간(2분 · 하루 · 30일) 624,570행이
// 모두 같았다. 처음 읽는 구간은 차이가 더 크다(/Mobius/KETI_MUV 2,171 → 82ms, CSEBase 는 재귀가 12초 안에
// 못 끝났고 이쪽은 6.8초).
//
// 깊이 제한(lvl)은 재귀가 센 깊이로 걸리므로 재귀로 간다. la 는 부모가 언제나 하나라 볼 것이 없다.
function only_new_cin(query) {
    if (typeof query.cra !== 'string' || query.la != null || descendant_max_lvl(query) !== null) { return false; }
    if (has_size_filter(query)) { return true; }      // 크기는 cin 에만 있다 — 다른 타입만 찾는 요청은 앞에서 끝났다
    var tys = requested_ty_list(query);
    return tys !== null && tys.length === 1 && tys[0] === '4';
}

// 대상 아래 컨테이너 가운데 cra 뒤의 cin 이 있는 것. {sql, bindings}, 행은 (sk_ri, sk_pi).
//
//   바깥   idx_lookup_ty (ty) + PK (pi, ri, ty) = (ty, pi, ri). 'root/' 이상 'root0' 미만이 곧 root 아래다 —
//          '0' 은 '/' 바로 다음 글자다. 강제하지 않으면 pi 로 시작하는 인덱스를 골라 cin 까지 훑을 수 있다
//   안쪽   idx_lookup_pi_ty_ct 를 거꾸로 한 칸. **정렬에 pi · ty 를 같이 적어야 한다** — 등치라 뜻은 같은데
//          ct 만 적으면 MySQL 이 filesort 를 골라 컨테이너의 cin 을 다 읽는다(배포 EXPLAIN · 10초 상한 초과)
//
// 경로로 고른 것이라 고아(중간 행이 지워진 컨테이너)와 남의 자손(이름에 빗금이 든 형제 — 'ae' 와 'ae/x')이
// 섞인다. 재귀라면 닿지 못할 행이다 — 호출부가 pi 를 따라 확인해 뺀다(unread_ancestors · attached).
function build_new_cin_parents_sql(ri, query, budget_ms) {
    var lead = 'select ' + facade.optimizerHints([facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS)]);
    return {
        sql: lead + 'l.ri as sk_ri, l.pi as sk_pi from lookup l' + facade.indexHint('idx_lookup_ty') + '\n' +
            ' where l.ty = 3 and (l.pi = :root_ri or (l.pi >= :below and l.pi < :beyond))\n' +
            ' and (select c.ct from lookup c' + facade.indexHint('idx_lookup_pi_ty_ct') +
            ' where c.pi = l.ri and c.ty = 4 order by c.pi desc, c.ty desc, c.ct desc limit 1) >= :cra',
        bindings: { root_ri: ri, below: ri + '/', beyond: ri + '0', cra: query.cra }
    };
}
exports.build_new_cin_parents_sql = build_new_cin_parents_sql;

// 대상까지 이어지는지 알려면 더 읽어야 하는 조상의 ri — pi_of(ri → pi)에 아직 없는 것.
// 조상은 언제나 경로의 앞부분이라(ri = pi + '/' + rn) 빗금마다 자른 것 안에 있다. 이름에 빗금이 들면
// 없는 경로도 섞이지만 읽어서 안 나올 뿐이다.
function unread_ancestors(pi_of, root) {
    var want = new Set();
    pi_of.forEach(function (pi) {
        for (var p = pi; p.length > root.length; p = p.slice(0, p.lastIndexOf('/'))) {
            if (want.has(p)) { break; }              // 그 앞은 이미 담았다
            if (!pi_of.has(p)) { want.add(p); }
        }
    });
    return Array.from(want);
}

// ri 에서 pi 를 따라 올라가 root 에 닿는가
function attached(pi_of, ri, root) {
    for (var cur = ri; ;) {
        var pi = pi_of.get(cur);
        if (pi === root) { return true; }
        if (pi === undefined || pi.length >= cur.length) { return false; }
        cur = pi;
    }
}

/**
 * 골격의 한 배치를 부모로 삼아 자식을 뽑는 SQL. {sql, bindings} 를 준다.
 *
 * parents 는 이 배치의 sk_ri 문자열 배열이다. **값은 전부 이름 바인딩(:pN)
 * 으로 나간다** — SQL 문자열에 경로를 넣으면 안 된다. 경로에 물음표가 들어간
 * 실제 500 사례가 있다. 필터 쪽 이름(:qN)과 겹치지 않게 접두사를 나눈다.
 *
 * lim / ofst 는 **이 배치 안에서의** 한도와 오프셋이다. 전역 오프셋을 배치마다
 * 그대로 주면 배치 수만큼 건너뛰어 틀리므로, 호출부가 앞 배치들의 행 수를
 * 먼저 소진시킨 뒤 **남은 만큼만** 여기에 넘긴다(search_lookup 참고).
 *
 * count_cap 을 주면 행 대신 **개수**를 세는 문장을 만든다. 그때 바깥 select 는
 * `select count(*) from (select 1 ... limit count_cap) t` 라 최대 count_cap 행만
 * 훑는다. 경계 없는 count 는 쓰면 안 된다 — 배포 실측으로 ty=4 한 건이
 * 25초 상한에 걸렸고, 경계를 주면 같은 질의가 0.05초다.
 */
function build_children_sql(parents, query, search, lim, budget_ms, ofst, count_cap) {
    // 자식 질의는 (pi, ty, ct) 를 고정한다. 여기는 요청의 ty 로 거르는데,
    // lbl 처럼 인덱스 밖 컬럼이 끼면 옵티마이저가 PRIMARY 를 골라 ty 를 범위에서
    // 빼 버리고 부모마다 CIN 을 전부 읽는다 — 배포 서버에서 60초를 넘겼다.
    //
    // 타입을 안 고르고 lbl 로 찾는 경우는 (pi, not_cin) 을 쓴다. 그래야
    // 부모마다 CIN 을 건너뛰고 비-CIN 자식만 읽는다 — like_filter_without_ty
    // 주석 참고.
    var skip_cin = like_filter_without_ty(query);
    var hint = facade.indexHint(skip_cin ? facade.notCinIndexName() : 'idx_lookup_pi_ty_ct');
    var skip_cin_where = skip_cin ? (' and ' + facade.notCinPredicate('r')) : '';

    // **la 는 인덱스를 강제하지 않는다.**
    //
    // la 는 `order by ct desc, ri desc limit N` 이라 정렬이 붙는다. 인덱스를
    // 강제하면 MySQL 이 ref 접근을 골라 그 정렬을 filesort 로 처리한다 —
    // 배포 실측(부모 하나, CIN 593만):
    //
    //   pi IN (...) + force index    ref     filesort    30초 상한 초과
    //   pi IN (...) 강제 없음        range   정렬 없음   즉시
    //
    // 강제를 빼면 옵티마이저가 인덱스를 역방향 range 로 훑어 정렬이 사라진다.
    // 강제가 필요했던 이유(옵티마이저가 PRIMARY 를 골라 CIN 을 전부 읽는 것)는
    // 정렬이 없는 질의의 이야기라 la 에는 해당하지 않는다.
    //
    // pi 가 **상수**여야 한다는 조건도 같이 필요하다. 골격을 조인하면 상수가
    // 아니라 강제를 빼도 filesort 다 — 그래서 la 도 이 배치 경로(pi IN)를 탄다.
    if (query.la != null) { hint = ''; }

    // **부모를 제한하지 않으면 인덱스도 강제하지 않는다.**
    //
    // 위 두 후보(idx_lookup_pi_ty_ct, idx_lookup_pi_notcin)는 **둘 다 pi 로
    // 시작한다.** 강제가 필요했던 이유는 `pi IN (...)` 이 있는데도 옵티마이저가
    // PRIMARY 를 골라 부모마다 CIN 을 전부 읽는 것을 막으려는 것이었다.
    // ALL_PARENTS 는 그 pi 술어 자체가 없다(where 1 = 1). 전제가 사라진다.
    //
    // 전제가 사라진 자리에 강제가 남으면 **쓸 수 있는 접두사가 없어서 MySQL 이
    // 강제 인덱스를 아예 포기하고 풀 테이블 스캔으로 떨어진다.** 배포 EXPLAIN:
    //
    //   force index (idx_lookup_pi_ty_ct)   type ALL   key NULL             rows 59,987,529
    //   강제 없음                           type ref   key idx_lookup_ty    rows      78,896
    //
    // 실제로 루트의 ty=3&rn=Mission_Data 가 30초 상한에 걸렸다. CSEBase 전체
    // 검색 단축(아래 whole_tree)을 넣으면서 pi IN 을 없앴는데 힌트를 같이
    // 안 뺀 것이 원인이다. 손으로 잰 73~150ms 는 힌트 없이 잰 값이었고,
    // 실제로 나가는 SQL 에는 힌트가 붙어 있었다.
    //
    // ty 가 없는 요청(lbl 만 주는 것 등)에도 강제를 빼는 것이 맞다. 그때는
    // 어느 인덱스도 안 맞아 어차피 스캔인데, pi 로 시작하는 인덱스를 강제하면
    // 인덱스를 훑고 **다시 행까지 찾아가서** 맨 스캔보다 나쁘다.
    if (parents === ALL_PARENTS) { hint = ''; }

    var timeout = facade.statementTimeoutHint(budget_ms || DISCOVERY_TIMEOUT_MS);
    var lead = 'select ' + facade.optimizerHints([timeout]);

    // sza / szb / cty 를 쓰면 cin 을 조인한다. 그 값(cs / cnf)은 lookup 에 없다.
    //
    // 조인 키를 (pi, ri) 둘 다로 잡는다. 두 컬럼 모두 lookup 쪽과 콜레이션이
    // 같아 별도 지정이 필요 없다 (pi 는 양쪽 general_ci, ri 는 양쪽 bin).
    //
    // 여기 "cin_ri_idx(pi, ri, cs) 가 cs 까지 담고 있어 sza / szb 는 인덱스만으로
    // 끝난다" 고 적혀 있었다. **배포 EXPLAIN 으로 확인하니 사실이 아니다.**
    // 옵티마이저는 cin_ri_idx 가 아니라 PRIMARY(ri, pi) 로 조인하고, InnoDB 에서
    // PRIMARY 는 곧 행이므로 후보마다 클러스터드 인덱스를 한 번씩 찾아간다.
    // cs 를 보든 cnf 를 보든 비용이 같다(실측 cost 1271.55, 세 경우 동일).
    // using_index 가 뜨는 것은 cin 컬럼을 **아무것도 안 볼 때**뿐이다.
    //
    // 그래서 sza / szb 도 후보 수에 비례한다. 한 subtree 에 CIN 2,280만 건이면
    // 그만큼 찾아간다 — 상한(30초)에 걸리면 500-6 으로 범위를 좁히라고 안내한다.
    //
    // inner join 이 맞다 — cs / cnf 가 없는 리소스(컨테이너 등)는 크기·형식으로
    // 거를 대상이 아니므로 결과에서 빠져야 한다.
    var cin_join = needs_cin_join(query)
        ? ' join cin c on c.pi = r.pi and c.ri = r.ri' : '';

    // 크기·형식 필터가 붙으면 결과는 반드시 ty=4 다 (cs / cnf 가 cin 에만 있다).
    // 조인만으로도 결과는 같지만, 이 조건을 명시해야 (pi, ty) 인덱스가 CIN 만
    // 집어낸다. 없으면 옵티마이저가 골격의 모든 자식을 후보로 놓고 cin 을
    // 하나씩 찾아본다 — 249GB 테이블에 대한 임의 접근이라 매우 비싸다.
    // **has_size_filter 로 판단한다.** 조인이 사라져도 이 절은 남아야 한다.
    //
    // cs 는 CIN 에만 있다(다른 타입은 null). 조인이 있을 때는 조인만으로도
    // 결과가 같지만, 조인이 없어진 뒤에는 이 절이 **유일하게** 후보를 CIN 으로
    // 좁힌다. 없으면 (pi, ty) 인덱스가 골격의 모든 자식을 후보로 놓는다.
    var cin_ty = has_size_filter(query) ? " and r.ty = '4'" : '';

    // 빈 목록은 `in ()` 이라는 문법 오류 SQL 이 된다. 호출부가 이미 막지만
    // 이 함수는 export 돼 있으므로 여기서도 막는다 — null 을 주면 호출부가
    // "던질 것이 없다" 를 알 수 있다.
    //
    // **ALL_PARENTS 는 예외다.** "부모가 없다"(답이 없다)와 "부모를 제한하지
    // 않는다"(전부가 답이다)는 정반대인데, null 이나 빈 배열로 후자를 나타내면
    // 이 줄에 걸려 조용히 0건이 된다. 그래서 표식을 따로 둔다.
    if (parents !== ALL_PARENTS && (!parents || parents.length === 0)) { return null; }

    var bindings = {};
    var slots = [];
    for (var i = 0; i < parents.length; i++) {
        bindings['p' + i] = parents[i];
        slots.push(':p' + i);
    }

    // 개수만 셀 때는 컬럼을 읽지 않는다 — 인덱스만으로 끝난다.
    var cols = (count_cap != null) ? '1' : 'r.*';

    // **부모 제한이 없는 경우** — 호출부가 parents 로 null 을 준다.
    //
    // CSEBase 아래 전체를 찾는 요청이 그렇다. 그때는 골격이 모든 노드를
    // 돌려주므로 `pi in (...)` 이 아무것도 안 거른다. 넣으면 낭비를 넘어
    // 실제로 해롭다 — 34,415개짜리 IN 목록을 9번 나눠 던지게 되고,
    // 선택도 높은 필터가 붙으면 배치마다 후보를 전부 훑는다(실측 배치당 6초).
    //
    // 절을 빼면 옵티마이저가 남은 조건(ty 등)으로 인덱스를 고른다 —
    // 배포 실측 54초 -> 73~150ms.
    //
    // 부모를 제한하지 않으면 휴지통에 든 행도 걸린다 — 그것만 뺀다.
    var where_head = (parents === ALL_PARENTS)
        ? ' where ' + not_trashed('r.ri')
        : ' where r.pi in (' + slots.join(', ') + ')';

    var sql = lead + cols + ' from lookup r' + hint + cin_join + '\n' +
        where_head + cin_ty + skip_cin_where + search.where;

    // limit / offset 은 리터럴이다. 값은 호출부가 정수로 계산해 준다
    // (sanitize_discovery_query 가 la / ofst / lim 을 정수로 강제한다).
    if (count_cap != null) {
        // **경계 있는 count.** 안쪽 limit 이 없으면 후보를 전부 훑는다 —
        // 배포 실측: ty=4 (후보 2,282만) 에서 경계 없음 25초 상한 초과,
        // 경계 있음(limit 2001) 0.05초.
        sql = 'select count(*) as n from (' + sql +
              ' limit ' + Math.max(0, Math.floor(count_cap)) + ') t';
    }
    else {
        // la 는 "최신 N건" 이다. ct 는 초 단위라 동점이 흔해 ri 로 가려야
        // 안정적이다 — 없앴을 때 la 가 10회 모두 진짜 최신이 아닌 건을
        // 돌려준 실측이 있다(2026-08-28). 위에서 인덱스 강제를 뺐으므로
        // 옵티마이저가 이 정렬을 인덱스 역방향 스캔으로 처리한다.
        //
        // presearch_action 이 la 요청에 lvl=1 을 박으므로 부모는 언제나
        // 하나다. 즉 이 정렬은 배치 안이 곧 전역이다.
        if (query.la != null) { sql += ' order by r.ct desc, r.ri desc'; }
        sql += ' limit ' + Math.max(0, Math.floor(lim));
        if (ofst > 0) { sql += ' offset ' + Math.floor(ofst); }
    }

    // 필터의 :qN 을 합쳐 넘긴다. 이름이 겹치지 않게 부모는 p, 필터는 q 다.
    Object.keys(search.bindings).forEach(function (k) {
        bindings[k] = search.bindings[k];
    });

    return { sql: sql, bindings: bindings };
}
exports.build_children_sql = build_children_sql;

// 인자 목록은 예전 2단계 구현의 것을 그대로 둔다 — 호출부(resource.js)와
// 테스트가 이 형태를 쓴다. pi_list / pi_index / skipped / cni / cur_d /
// loop_cnt / search_tid 는 여기서 더는 읽지 않는다.
//
// 콜백은 callback(code, info) 다. 성공하면 info 에
//   { rows, limit, offset }   실제로 취한 행 수와 건 한도/오프셋
// 이 담긴다. 호출부는 이것으로 "결과가 잘렸는가" 를 판정하고 다음 오프셋을
// 계산한다 (X-M2M-CTS / X-M2M-CTO).
//
// **rows 는 select_spec_ri 가 고아 행을 걷어내기 전 수**다. 다음 오프셋은
// DB 가 실제로 건너뛴 만큼이어야 하므로 응답 건수가 아니라 이 값을 써야 한다.
// 안 그러면 클라이언트가 다음 페이지에서 고아 수만큼 앞을 다시 읽는다.
//
// ── 경로는 하나다 ────────────────────────────────────────────────────────
// 여기 "배치 경로는 ofst 가 없고 la 도 없는 요청에만 쓴다" 라고 적혀 있었다.
// 지금은 거짓이다 — **모든 요청이 배치 경로를 탄다.** 아래 "경로 선택" 절이
// 왜 하나여야 하는지 적어 두었다. 예전의 한 문장 경로(build_descendant_sql)는 지웠다 — 이유 셋:
//   · 골격을 조인하면 pi 가 상수가 아니라 filesort 다(배포 590만 건 컨테이너에서 30초 상한 초과, 2026-09-01).
//   · ofst 페이지마다 경로가 다르면 행 순서가 달라진다(배포에서 2,806건 중 248건 유실).
//   · 그래서 한 질의 모양은 언제나 배치 경로를 탄다. 되살리려면 이 셋을 먼저 무너뜨려야 한다.
//
// 배치 경로의 왕복은 골격 1회 + ceil(부모수 / 배치크기) 회다. 보통 요청은
// 2회(ty=4 & cra 에서 새 cin 이 있으면 조상 확인이 더해져 3회). **부모마다 던지던 시절(배포 실측 4,080회)로 돌아가면 안 된다.**
//
// ── 행 순서 ──────────────────────────────────────────────────────────────
// 한 문장이던 시절의 순서는 (골격 순서 × 부모별 인덱스 순서)였다. 배치로
// 나눈 뒤에는 배치 안에서 range 접근이 pi 오름차순으로 준다. 둘 다
// **결정적**이라 결과가 빠지지는 않는다.
//
// 페이징이 어긋나지 않는 것은 두 페이지가 **같은 경로**를 타기 때문이다.
// 예전에 ofst 만 옛 경로로 보냈더니 1페이지와 2페이지의 순서가 달라
// 배포에서 2,806건 중 248건이 사라졌다.
exports.search_lookup = function (connection, ri, query, cur_lim, pi_list, pi_index, found_Obj, skipped, cni, cur_d, loop_cnt, callback) {
    // 숫자로 쓰이는 파라미터만 거른다. 문자열 값은 이제 바인딩으로 나가므로
    // 이스케이프하지 않는다 (build_search_query 주석 참고).
    sanitize_discovery_query(query);

    var search = build_search_query(query);
    var max_lvl = descendant_max_lvl(query);
    var la_mode = (query.la != null);

    // 실효 한도. la 가 있으면 그 값이 한도다.
    var lim = parseInt(la_mode ? query.la : cur_lim, 10);
    if (isNaN(lim) || lim < 0) { lim = max_search_count; }

    var ofst = 0;
    if (query.ofst != null) {
        var o = parseInt(query.ofst, 10);
        if (!isNaN(o) && o > 0) { ofst = o; }
    }

    var info = {
        rows: 0, limit: lim, offset: ofst,
        // 이 요청에서 CIN 을 뺐는가. 호출부가 응답에 표시하고 로그에 남긴다 —
        // 조용히 좁히면 "없다" 와 "안 찾아봤다" 를 구별할 수 없다.
        skippedCin: like_filter_without_ty(query)
    };

    // 답이 있을 수 없는 조합이면 DB 를 건드리지 않는다.
    // (크기·형식 필터 + ty=4 를 뺀 타입 지정 — size_filter_excludes_all 주석 참고)
    if (size_filter_excludes_all(query)) {
        return callback('200', info);
    }

    // 콜백은 정확히 한 번이다. 배치 루프에서 두 번 부르기 쉽다.
    var settled = false;

    // 파사드 규약: 실패는 cb(true, errObj) 다 — 에러 객체는 **둘째** 인자로 온다
    // (mobius/db/index.js 의 run 참고). 첫 인자를 에러로 착각하면 err 는 그냥
    // boolean true 라서 err.code / err.message 가 전부 undefined 가 되고,
    // 로그에 '[search_lookup] true' 한 줄만 남아 원인을 알 수 없게 된다.
    function bail(res) {
        if (settled) { return; }
        settled = true;

        // 문장 상한은 DB 고장이 아니라 "이 질의가 감당 못 할 범위"라는 뜻이다.
        // 구분해서 남긴다.
        //
        // 대표적인 형태가 ty 없이 lbl like '%..%' 다. 그러면 후보에
        // CIN 이 전부 들어오는데(배포 서버 6,620만 행) LIKE 는 인덱스를
        // 못 타므로 어떤 계획으로도 빠를 수 없다. 인덱스를 강제해도
        // 안 해도 30초를 넘긴다(2026-08-29 실측). 예전 구현은 lbl 패턴이
        // 아예 안 맞아 늘 빈 결과였다(커밋 83e8461).
        //
        // 여기 `res.driverCode === 'ER_MAX_EXECUTION_TIME_EXCEEDED' || res.errno === 3024`
        // 이라고 적혀 있었다. 그 이름은 이 드라이버에 없어서(실제 이름은
        // ER_QUERY_TIMEOUT) **죽은 가지**였고, 숫자는 MySQL 것이라 다른
        // 백엔드에서는 뜻이 없다. 어댑터가 붙인 중립 코드만 본다.
        if (db_errors.isStatementTimeout(res)) {
            console.error('[search_lookup] statement timeout (' + DISCOVERY_TIMEOUT_MS +
                          'ms) ri=' + ri + ' query=' + JSON.stringify(query) +
                          ' — 대상을 좁히거나(더 깊은 경로) ty 를 함께 준다');
            // 상한에 걸린 것은 DB 고장이 아니라 "이 범위를 감당 못 한다" 다.
            // 500 "database error" 로 뭉개면 호출자가 무엇을 고쳐야 할지 모른다.
            return callback('400-67');
        }
        // 인덱스가 없으면 force index 때문에 discovery 가 **전부** 실패한다.
        // 코드만 올리고 마이그레이션을 안 돌린 경우다 — 원인을 바로 알려준다.
        // (새로 설치하면 mobiusdb.sql 이 만들어 주므로 이 경우는 업그레이드뿐)
        else if (db_errors.isMissingIndex(res)) {
            // 복구 명령에 백엔드 이름을 박지 않는다. migrate.js 는 백엔드
            // 인자가 **선택**이라 안 적으면 설정을 따라간다.
            console.error('[search_lookup] 인덱스가 없다: ' + db_errors.text(res) +
                          ' — node tools/migrate.js --check 로 확인하고 적용할 것');
        }
        else {
            console.error('[search_lookup] ' + db_errors.text(res));
        }
        return callback('500-1');
    }

    // ── 경로 선택 ────────────────────────────────────────────────────────
    // **한 질의 모양은 언제나 같은 경로를 탄다.** 이게 규칙이다.
    //
    // 처음에는 ofst 가 있으면 예전 경로로 보냈는데, 그러면 같은 페이징의
    // 1페이지(ofst 없음)와 2페이지(ofst 있음)가 **서로 다른 경로**를 타게 된다.
    // 두 경로는 행 순서가 다르다 — 배치 경로는 range 접근이라 pi 오름차순이고,
    // 예전 경로는 조인 순서다. 그래서 offset N 이 1페이지가 준 것과 다른 N 건을
    // 건너뛴다. 배포 실측(2026-09-01): ty=3 자손 2,806건을 페이징으로 모으니
    // **2,558건에 중복 248건** — 248건이 조용히 빠졌다.
    //
    // 그래서 ofst 는 배치 경로가 직접 처리한다(아래 next_batch 참고).
    //
    // **la 도 배치 경로를 탄다.** 한때 예전 한 문장으로 보냈는데, 그 경로는
    // 골격을 조인하므로 pi 가 상수가 아니고, 그러면 `order by ct desc, ri desc`
    // 가 filesort 가 되어 30초 상한에 걸렸다(배포 실측, CIN 593만). pi 를 상수로
    // 주고 인덱스 강제를 빼야 옵티마이저가 인덱스 역방향 range 로 정렬을
    // 없앤다 — 그 둘을 build_children_sql 이 한다.
    //
    // presearch_action 이 la 요청에 ty=4 / lvl=1 을 박으므로 부모는 언제나
    // 하나다. 배치가 하나뿐이라 배치 안의 정렬이 곧 전역 정렬이다.

    // 여기부터 배치 경로다. 오프셋은 아래 next_batch 가 배치별로 소진한다.
    var skip = ofst;
    var need = lim;
    var taken = 0;

    // **요청 하나의 DB 예산은 여전히 DISCOVERY_TIMEOUT_MS 다.**
    // 문장이 1 + N 개가 되었으므로 문장마다 30초를 새로 걸면 요청 상한이
    // 그 배수로 늘어난다(루트 10문장 = 300초). 남은 예산을 계산해 넘기고,
    // 다 쓰면 상한에 걸린 것과 같이 취급한다.
    var started = Date.now();
    function budget_left() {
        return DISCOVERY_TIMEOUT_MS - (Date.now() - started);
    }
    function out_of_budget() {
        console.error('[search_lookup] statement timeout (' + DISCOVERY_TIMEOUT_MS +
                      'ms) ri=' + ri + ' query=' + JSON.stringify(query) +
                      ' — 대상을 좁히거나(더 깊은 경로) ty 를 함께 준다');
        if (settled) { return; }
        settled = true;
        return callback('400-67');
    }

    var batch_size = discovery_batch_size(query);

    function finish() {
        if (settled) { return; }
        settled = true;
        info.rows = taken;
        callback('200', info);
    }

    // 골격 질의의 결과. next_batch 가 여기서 배치를 잘라 간다.
    var parents = [];

    // ── CSEBase 아래 전체를 찾는 요청은 골격을 만들지 않는다 ──────────────
    //
    // 골격은 "이 subtree 로 한정한다" 를 위해 있다. 그런데 대상이 CSEBase 면
    // **한정할 것이 없다** — 모든 리소스가 그 아래다. 배포 실측으로 골격이
    // 34,415개를 만들고, 그것을 4,000개씩 9번의 `pi in (...)` 로 넣는데,
    // 그 목록이 아무것도 안 거른다.
    //
    // 그냥 낭비가 아니라 **실제로 실패한다.** 선택도 높은 필터가 붙으면
    // `limit` 이 조기 종료를 못 한다 — 맞는 것을 찾으려고 후보를 전부 훑기
    // 때문이다. 배포 실측(2026-09-02, ty=3 + rn=Mission_Data):
    //
    //   골격 34,415개                          384ms
    //   자식배치(부모 4,000, ty=3 + rn)      6,067ms  -> 24행
    //   자식배치(부모 4,000, ty=3 만)           93ms  -> 2,000행
    //   배치 9개  =>  54초  ->  30초 상한 초과 (모니터가 네 번 잡았다)
    //
    //   부모 제한을 빼면 같은 24행을 73~150ms 에 준다. 새 인덱스도 필요 없다 —
    //   기존 idx_lookup_ty 를 탄다.
    //
    // ── 결과가 같은가 ────────────────────────────────────────────────────
    // 부모 목록이 걸러 내는 유일한 것은 **고아**다(부모가 지워진 리소스).
    // 배포 실측으로 ty=2 와 ty=3 의 고아가 각각 0건이다. 고아가 생겨도
    // 이 CSE 안의 리소스이므로 CSEBase 검색에 나오는 것이 오히려 옳다.
    //
    // ── 왜 lvl 이 있으면 안 되는가 ───────────────────────────────────────
    // lvl 은 깊이를 제한하는데, 그 제한은 골격이 sk_lvl 로 건다. 골격이 없으면
    // 깊이를 알 방법이 없다. 그래서 lvl 이 있으면 예전 경로로 간다.
    //
    // ── 왜 cra / crb 가 있으면 안 되는가 ─────────────────────────────────
    // **부모 제한을 버리면 ct 를 담은 인덱스도 같이 버려진다.**
    //
    // idx_lookup_pi_ty_ct 는 (pi, ty, ct) 다. pi 가 있어야 ty 로 내려가고
    // 그 다음에야 ct 가 범위를 좁힌다. pi 를 빼면 그 인덱스를 쓸 수 없어
    // idx_lookup_ty(ty) 로 떨어지고, ct 는 인덱스가 아니라 행에서 보게 된다.
    //
    // 배포 EXPLAIN — 같은 요청(ty=4 & cra)을 두 경로로:
    //
    //   부모 제한 없음   type ref     key idx_lookup_ty         rows 29,993,764
    //   부모 제한 + 힌트 type range   key idx_lookup_pi_ty_ct   rows 1
    //
    // 3,000만 대 1이다. 루트의 ty=4&cra 가 30초 상한에 걸렸다.
    //
    // ct 를 이 인덱스에 넣은 것 자체가 la 를 빠르게 하려고 한 일이다.
    // 단축이 그 성과를 되돌리면 안 된다 — 시간 범위가 걸린 요청은 골격을
    // 만드는 값을 한다. 골격 34,415개가 384ms 이고, 그 뒤 배치는 부모마다
    // 범위 접근이라 거의 공짜다. (ty=4 & cra 는 골격 대신 새 cin 이 있는
    // 컨테이너만 부모로 삼는다 — build_new_cin_parents_sql)
    // ── 왜 ty 없는 lbl 요청이 있으면 안 되는가 ───────────────────────────
    // **이것이 같은 뿌리의 세 번째다.** cra/crb 와 이유가 글자까지 같다 —
    // 부모 제한을 버리면 그 인덱스도 같이 버려진다.
    //
    // ty 를 안 주고 lbl 로 찾는 요청은 like_filter_without_ty 경로를 탄다.
    // 그쪽이 기대는 것은 idx_lookup_pi_notcin **(pi, not_cin)** 이고, not_cin
    // 을 담은 인덱스는 저장소에 그것 하나뿐이다(mobius/db/mobiusdb.sql:372).
    // pi 가 선두라 pi 술어가 없으면 접두사가 없어 못 쓴다. select r.* 라
    // 커버링도 안 된다.
    //
    // 배포 EXPLAIN — 같은 lbl 요청을 두 경로로:
    //
    //   부모 제한 없음    type ALL   key NULL                  rows 60,105,584
    //   부모 제한 + 힌트  type ref   key idx_lookup_pi_notcin  rows         32
    //
    // 6,010만 대 32다. 게다가 lbl 은 선택도가 높아(라벨 붙은 비-CIN 27,677건 중
    // 'status' 는 96건) limit 20 이 조기 종료를 못 한다 — 끝까지 훑고 30초
    // 상한에 걸린다. like_filter_without_ty 최적화가 고쳐 둔 그 사고를
    // 루트에서만 되살릴 뻔했다.
    var root_ri = '/' + (global.usecsebase || '');
    var has_ct_bound = (query.cra != null) || (query.crb != null);
    var whole_tree = (ri === root_ri) && (max_lvl === null) &&
                     !has_ct_bound && !like_filter_without_ty(query);

    if (whole_tree) {
        // 부모 제한 없이 **한 번만** 던진다. 배치로 나눌 이유가 없다 —
        // 나누는 것은 IN 목록이 너무 길어지지 않게 하려던 것이고,
        // 여기는 목록 자체가 없다.
        return fetch_batch(0, ALL_PARENTS);
    }

    if (only_new_cin(query)) { return find_new_cin_parents(); }

    var skel = build_skeleton_sql(ri, query, budget_left());
    facade.run(facade.raw(skel.sql, skel.bindings), connection, function (err, res) {
        if (err) { return bail(res); }

        // lvl 로 결과 깊이를 제한한 요청은 마지막 레벨의 노드가 부모가 될 수
        // 없다. 재귀 분기의 s.sk_lvl < max_lvl 가드가 골격의 깊이를 이미
        // 막았으므로 여기서는 한 레벨만 걷어내면 된다.
        var srows = res || [];
        for (var i = 0; i < srows.length; i++) {
            if (max_lvl !== null && Number(srows[i].sk_lvl) > max_lvl) { continue; }
            parents.push(srows[i].sk_ri);
        }

        // 부모가 0개면 DB 를 더 칠 이유가 없다 (없는 ri, 또는 lvl 로 전부 잘림).
        if (parents.length === 0) { return finish(); }

        next_batch(0);
    });

    // cra 뒤의 cin 이 있는 컨테이너만 부모로 삼는다(build_new_cin_parents_sql). 대상 자신은 늘 넣는다 —
    // 컨테이너일 수 있고, 아니면 자식 질의가 범위 하나를 헛찾을 뿐이다.
    function find_new_cin_parents() {
        var pi_of = new Map();
        var q = build_new_cin_parents_sql(ri, query, budget_left());
        facade.run(facade.raw(q.sql, q.bindings), connection, function (err, res) {
            if (err) { return bail(res); }
            var hits = (res || []).map(function (r) { pi_of.set(r.sk_ri, r.sk_pi); return r.sk_ri; });
            read_ancestors(unread_ancestors(pi_of, ri), 0, function () {
                parents = [ri].concat(hits.filter(function (h) { return attached(pi_of, h, ri); }));
                next_batch(0);
            });
        });

        function read_ancestors(list, start, then) {
            if (start >= list.length) { return then(); }
            var left = budget_left();
            if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }
            var b = {};
            var slots = list.slice(start, start + DISCOVERY_PARENT_BATCH).map(function (p, i) { b['a' + i] = p; return ':a' + i; });
            facade.run(facade.raw('select ' + facade.optimizerHints([facade.statementTimeoutHint(left)]) +
                'ri, pi from lookup where ri in (' + slots.join(', ') + ')', b), connection, function (err, res) {
                if (err) { return bail(res); }
                (res || []).forEach(function (r) { pi_of.set(r.ri, r.pi); });
                read_ancestors(list, start + DISCOVERY_PARENT_BATCH, then);
            });
        }
    }

    function next_batch(start) {
        if (settled) { return; }
        // 한도를 채웠으면 남은 배치를 던지지 않는다 (조기 종료).
        if (need === 0) { return finish(); }
        if (start >= parents.length) { return finish(); }

        // 예산이 거의 없으면 던지지 않는다. MAX_EXECUTION_TIME(3) 같은 값은
        // 서버가 곧바로 3024 로 죽여서 결과는 같고 왕복만 버린다.
        var left = budget_left();
        if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }

        var batch = parents.slice(start, start + batch_size);

        // ── 오프셋 소진 ──────────────────────────────────────────────────
        // 남은 오프셋이 있으면 이 배치가 몇 건을 가졌는지부터 센다.
        //   센 값 <= skip   이 배치는 통째로 건너뛴다. 행을 하나도 안 받는다.
        //   센 값 >  skip   이 배치 안에서 skip 건을 건너뛰고 받는다.
        //
        // **경계를 반드시 준다(limit skip+1).** 경계가 없으면 후보를 전부
        // 훑는다 — 배포 실측으로 ty=4(후보 2,282만)가 25초 상한을 넘겼고,
        // 경계를 주면 같은 질의가 0.05초다. skip+1 만 넘으면 "더 있다" 를
        // 아는 데 충분하다.
        if (skip > 0) {
            var cq = build_children_sql(batch, query, search, 0, left, 0, skip + 1);
            if (cq === null) { return finish(); }
            return facade.run(facade.raw(cq.sql, cq.bindings), connection,
                function (err, res) {
                    if (err) { return bail(res); }
                    var n = (res && res[0] && Number(res[0].n)) || 0;
                    if (n <= skip) {
                        // 이 배치는 전부 오프셋 안쪽이다. 행을 안 받고 넘어간다.
                        skip -= n;
                        return next_batch(start + batch_size);
                    }
                    fetch_batch(start, batch);
                });
        }

        fetch_batch(start, batch);
    }

    function fetch_batch(start, batch) {
        if (settled) { return; }
        var left = budget_left();
        if (left < MIN_BATCH_BUDGET_MS) { return out_of_budget(); }

        var q = build_children_sql(batch, query, search, need, left, skip);
        if (q === null) { return finish(); }

        facade.run(facade.raw(q.sql, q.bindings), connection, function (err, res) {
            if (err) { return bail(res); }
            // 이 배치에서 오프셋을 다 썼다. 다음 배치부터는 앞에서부터 받는다.
            skip = 0;
            var rows = res || [];
            for (var j = 0; j < rows.length && need > 0; j++) {
                found_Obj[rows[j].ri] = rows[j];
                taken++;
                need--;
            }
            next_batch(start + batch_size);
        });
    }
};

exports.select_in_ri_list = function (connection, tbl, ri_list, ri_index, found_Obj, loop_cnt, callback) {
    var cur_ri = [];

    for (var idx = 0; idx < 8; idx++) {
        if (ri_index < ri_list.length) {
            cur_ri.push(ri_list[ri_index++]);
        }
        else {
            break;
        }
    }

    // 예전에는 IN 목록을 JSON.stringify 로 만들었다:
    //   where ri in ("a","b")
    // MySQL 은 큰따옴표를 문자열로 받아 주지만 **표준 SQL 에서 그것은
    // 식별자**다. 다른 백엔드에서는 "그런 컬럼이 없다" 가 된다.
    // 게다가 값이 SQL 안으로 들어가 이스케이프에 의존한다.
    // whereIn 은 방언에 맞게 인용하고 값은 바인딩으로 나간다.
    //
    // tbl 은 responder.typeRsrc 의 값이라 내부에서만 온다(클라이언트 입력이
    // 아니다). 그래도 식별자는 빌더가 인용하게 둔다.
    facade.run(facade.k(tbl).select('*').whereIn('ri', cur_ri), connection, function (err, search_Obj) {
        if (!err) {
            for (var i = 0; i < search_Obj.length; i++) {
                found_Obj.push(search_Obj[i]);
            }

            if (ri_index >= ri_list.length) {
                callback(err, found_Obj);
            }
            else {
                setTimeout(function () {
                    _this.select_in_ri_list(connection, tbl, ri_list, ri_index, found_Obj, loop_cnt, function (err, found_Obj) {
                        callback(err, found_Obj);
                    });
                }, 0);
            }
        }
        else {
            callback(err, search_Obj);
        }
    });
};
