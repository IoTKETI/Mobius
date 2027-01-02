// 여러 영역이 같이 쓰는 내보내지 않는 함수 · 상수 — mobius/sql_action.js 의 한 조각이다.
// sql_action 이 모아 내보내지 않는다. 하위 파일이 이름으로 require 한다(var put_r3 = common.put_r3).

// Release 3 맞추기 2단계(2026-12-15)의 새 컬럼(migrations/024)에 쓸 값을 row 에 더한다.
//
// **보내지 않은 속성(undefined)은 컬럼째 뺀다.** 024 이력이 없는 DB 에는 그 컬럼이 없다 — 그때는
// resource.js 가 새 속성을 400-25 로 받지 않으므로 obj 에 없고, 문장에 컬럼이 안 나와 생성·갱신이
// 그대로 선다(코드가 024 보다 먼저 올라가도 된다). 024 뒤에 보내지 않은 속성은 NULL 로 남는다.
// null 은 갱신의 "지워라"(resource.null_on_update)라 NULL 로 쓴다. 목록·복합형은 JSON 문자열이다 —
// 배열·객체를 그대로 바인딩하면 드라이버마다 다르게 깨진다(test/attr-storage.test.js).
function put_r3(row, obj, cols, json_cols) {
    cols.forEach(function (c) {
        if (obj[c] === undefined) {
            return;
        }
        if (obj[c] === null) {
            row[c] = null;
            return;
        }
        row[c] = (json_cols.indexOf(c) >= 0) ? JSON.stringify(obj[c]) : obj[c];
    });
    return row;
}

// 손으로 쓴 생성·갱신 함수의 새 컬럼(024). 표로 접은 것(BODY_TABLES · BODY_UPDATES)은 그 표의 넷째 칸이다.
var ACP_R3 = ['adri', 'apri', 'airi'];
var AE_R3 = ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
var AE_R3_JSON = ['esi', 'scp', 'ape'];

// 구독 rl(rateLimit) — 객체라 JSON 문자열로 쓴다. 그대로 바인딩하면 생성은 "[object Object]" 가 되거나 문장이 깨지고 갱신도
// 그랬다. 보내지 않은 값은 빈 문자열이다. 읽을 때는 resource.js 의 makeObject 가 푼다.
function rl_text(rl) {
    if (rl === undefined || rl === null || rl === '') {
        return '';
    }
    return (typeof rl === 'string') ? rl : JSON.stringify(rl);
}

// 휴지통 경로(`~번호…`, mobius/trash_path.js)가 아닌 행 — 부모로 좁히지 않고 표를 훑는 질의에 건다. 값을 계산해 비교하므로 인덱스
// 조건으로 쓰이지 않는다 — 실행 계획을 바꾸지 않고 읽은 행만 거른다.
function not_trashed(col) {
    return 'substr(' + col + ", 1, 1) <> '~'";
}

// 휴지통과 상관없는 컨테이너 — 휴지통 안의 것이 아니고, 그 경로의 옛 cin 이 휴지통 항목의 것(trash_cnt)도 아니다. 스윕과 정합이
// 건다: 보관 중인 cin 을 지우면 되돌릴 수 없고, 옮기는 사이에 끼어든 cin 은 trash_cnt 에 안 세어져 있어 정합이 세면 다시 만든
// 컨테이너의 보이는 개수가 하나 많아진다. 비울 때가 되면 배치가 그 기록을 지우고, 그때부터 다시 본다(mobius/trash.js).
function free_of_trash(col) {
    return not_trashed(col) + ' and not exists (select 1 from trash_cnt where trash_cnt.ri = ' + col + ')';
}

// 휴지통이 갖고 있는 cin 이 아닌 행 — cin 은 옮기지 않아 경로로는 알 수 없다. 부모 컨테이너가 없고 그 경로가 trash_cnt 에 있는 것을
// 뺀다. 컨테이너를 다시 만들었으면 옛 cin 은 그 숨김 경계 아래에 있다 — 한도 밖으로 숨은 cin 과 같이 다룬다. t 는 lookup 의 이름이다.
function not_trash_cin(t) {
    return '(not exists (select 1 from trash_cnt where trash_cnt.ri = ' + t + '.pi) or exists (select 1 from lookup box where box.ri = ' + t + '.pi))';
}

// (ct, ri) 순서의 열쇠 조건 — after 보다 뒤(asc) 또는 앞(desc). (pi, ty, ct) 인덱스가 PK ri 까지 담고 있어 범위로 읽는다.
// 튜플 비교 (ct, ri) > (?, ?) 대신 풀어 쓴다 — 두 백엔드에서 같은 모양으로 인덱스를 탄다.
function keyset(qb, direction, after) {
    if (!after) { return qb; }
    var op = (direction === 'desc') ? '<' : '>';
    return qb.andWhere(function () {
        this.where('ct', op, after.ct).orWhere(function () {
            this.where('ct', after.ct).andWhere('ri', op, after.ri);
        });
    });
}

// 전역을 이름으로 바로 읽으면 없을 때 ReferenceError 로 **동기 throw** 한다 —
// 콜백으로도 안 나오고 함수가 통째로 죽는다. 관리 콘솔은 app.js 를 require 하지
// 않으므로 usespid 가 실제로 없다(app.js 에서만 세운다). 값이 **틀린** 경우가
// 더 나쁘다: 절대 표기를 못 접어서 "참조 없음" 으로 잘못 보고하고, 그러면
// ACP 삭제 영향 분석이 조용히 빗나간다. 그래서 읽을 때마다 안전하게 본다.
function g(name) {
    return (typeof global[name] === 'string') ? global[name] : '';
}

exports.put_r3 = put_r3;
exports.rl_text = rl_text;
exports.ACP_R3 = ACP_R3;
exports.AE_R3 = AE_R3;
exports.AE_R3_JSON = AE_R3_JSON;
exports.keyset = keyset;
exports.not_trashed = not_trashed;
exports.free_of_trash = free_of_trash;
exports.not_trash_cin = not_trash_cin;
exports.g = g;
