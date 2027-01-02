/**
 * 타입별 쓰기 표 — 생성(create_action)과 갱신(update_action)이 ty 로 sql_action 의 쓰기 함수를 고른다.
 *
 * 두 함수에 타입마다 if-else 갈래가 있었다(생성 13갈래 · 갱신 13갈래, 갱신은 갈래마다 같은 콜백 본문 10줄을
 * 되풀이했다). 2026-12-24 에 표로 옮겼다(3단계 구조 개편 1번). **새 타입은 여기 두 표에 한 줄씩 더한다.**
 * 옮기기 전 사슬과 같은지는 test/type-writers.test.js 가 ty 0~100 전부와 mgd · moduleclass 갈래로 본다.
 *
 * 키는 String(ty) 다 — 옛 사슬의 `ty == '1'` 은 문자열 ty 를 글자 그대로, 숫자 ty 를 그 정수의 글자로 비교했고
 * 그것이 String(ty) 로 표를 찾는 것과 같다('01' · ' 1' · '3.0' 은 어느 쪽에서도 갈래에 안 맞는다).
 *
 * 쓰기 함수는 부를 때 `db_sql[이름]` 으로 찾는다 — 시험이 `db_sql.<이름> = 대역` 으로 바꿔 끼운다.
 */
'use strict';

var db_sql = require('./sql_action');
var db_errors = require('./db/errors');
var shape = require('./shape');
var responder = require('./responder');
var cin_window = require('./cin_window');
var trash = require('./trash');

// moduleclass 약칭 → 쓰기 함수 이름. 짝 판정은 shape.hd_short(생성) · shape.cnd_short(갱신).
var HD_INSERT = {
    dooLk: 'insert_hd_dooLk', bat: 'insert_hd_bat', tempe: 'insert_hd_tempe', binSh: 'insert_hd_binSh',
    fauDn: 'insert_hd_fauDn', colSn: 'insert_hd_colSn', color: 'insert_hd_color', brigs: 'insert_hd_brigs'
};
var HD_UPDATE = {
    dooLk: 'update_hd_dooLk', bat: 'update_hd_bat', tempe: 'update_hd_tempe', binSh: 'update_hd_binSh',
    fauDn: 'update_hd_fauDn', colSn: 'update_hd_colSn', color: 'update_hd_color', brigs: 'update_hd_brigs'
};

// mgmtObj 의 mgd → 쓰기 함수 이름. 다섯(1001 fwr · 1006 bat · 1007 dvi · 1008 dvc · 1009 rbo)뿐이다.
// 지금은 닿지 않는다 — type_resolver 가 mgmtObj 구체 타입을 400-3 으로 먼저 끊는다(일부러 막아 둔 것, 그 자리 주석).
var MGO_INSERT = { 1001: 'insert_fwr', 1006: 'insert_bat', 1007: 'insert_dvi', 1008: 'insert_dvc', 1009: 'insert_rbo' };
var MGO_UPDATE = { 1001: 'update_fwr', 1006: 'update_bat', 1007: 'update_dvi', 1008: 'update_dvc', 1009: 'update_rbo' };

// flexContainer 와 홈 기기 moduleclass 8종 — 생성 · 갱신 모두 이 아홉 ty 를 한 갈래로 본다
var FCNT_TY = ['28', '91', '92', '93', '94', '95', '96', '97', '98'];

function own(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
}

// ── 생성 ─────────────────────────────────────────────────────────────────────────────
//
// 표의 값: function (request, obj, rootnm) → write(conn, done) 또는 사유 코드(문자열 — 쓰지 않고 그 코드로 끝난다).
// write 는 create_action 이 연 트랜잭션의 conn 으로만 쓰고, 실패를 done 으로 올린다(create_action 머리말).

function insert(name) {
    return function (request, obj) {
        return function (conn, done) { db_sql[name](conn, obj, done); };
    };
}

var CREATE = {
    '1': insert('insert_acp'),
    '2': insert('insert_ae'),

    // 자식이 생겼으니 부모 stateTag 를 올린다 — 같은 트랜잭션 안에서. 부모 lookup 행을 먼저 잠그고(st) cnt 는 읽기만
    // 한다(update_parent_st 의 EXISTS) — 컨테이너 삭제와 같은 순서다(migrations/029 머리말의 규칙).
    // 이 호출은 원래 useCert=='enable' 뒤에 있어 한 번도 실행되지 않았다(mobius.js 가 'disable' 로 하드코딩).
    // 플래그를 걷어내며 되살렸다. 갱신이 **끝난 뒤** 응답한다(남은 일 §4.1).
    // 그 경로에 지운 컨테이너의 cin 이 남아 있으면 숨긴다 — insert_cnt 뒤여야 한다(mobius/trash.js 의 hide_old_cins).
    '3': function (request, obj) {
        var parent_rootnm = Object.keys(request.targetObject)[0];
        return function (conn, done) {
            db_sql.insert_cnt(conn, obj, function (err, results) {
                if (err) { return done(err, results); }
                trash.hide_old_cins(conn, obj, function (herr, hres) {
                    if (herr) { return done(herr, hres); }
                    db_sql.update_parent_st(conn, request.targetObject[parent_rootnm], done);
                });
            });
        };
    },

    // cin 삽입 트리거(MySQL 028 · 029, SQLite 029)가 있으면 부모 cni · cbs · st 를 그 트리거가 cin insert 와 같은 문장에서
    // 올린다 — 앱은 lookup · cin 두 insert 만 보낸다. 부모 행 잠금이 마지막 문장(cin insert)에서 잡혀 바로 커밋에서
    // 풀린다(migrations/028 머리말의 실측).
    // 트리거가 없으면 앱이 부모 카운터와 st 를 두 insert 보다 먼저 올린다(같은 트랜잭션 안 — sql_action.create_cin).
    //
    // 한도(mni · mbs)를 넘어도 지우지 않는다 — 한도 밖 cin 은 읽을 때 숨고(mobius/cin_window.js,
    // TS-0004 7.4.7.2.1, ATS DMR_CRE_007 · 008) 주기 스윕이 지운다(mobius/periodic_jobs.js). 생성 요청 안에서
    // 지우던 판(옛 cin_limit.js)은 같은 컨테이너에 몰린 요청들이 같은 행의 잠금을 줄지어 기다려 꼬리 지연이
    // 길었다(2026-12-18 사용자 결정).
    '4': function (request, obj) {
        var parent_rootnm = Object.keys(request.targetObject)[0];
        obj.st = parseInt(request.targetObject[parent_rootnm].st, 10) + 1;
        request.targetObject[parent_rootnm].st = obj.st;
        return function (conn, done) {
            db_sql.create_cin(conn, obj, request.targetObject[parent_rootnm].ri, done);
        };
    },

    '9': insert('insert_grp'),
    '10': insert('insert_lcp'),

    // 다섯 mgd 중 어느 것도 아니면 400-53 — 형제 갈래와 같게 코드만 돌려준다. 이 자리는 예전에 응답을 직접 보내며
    // response_result 의 인자가 한 칸씩 밀려 X-M2M-RSC 에 [object Object] 가 가고 워커가 죽었다(2026-09-04 에 고쳤다,
    // app.js 의 check_grp 도 같은 밀림을 겪었다). mgmtObj 를 여는 날 처음 밟히는 자리다.
    '13': function (request, obj) {
        var name = own(MGO_INSERT, Number(obj.mgd));   // 옛 사슬의 obj.mgd == 1001 (느슨한 비교) 와 같다
        return name ? insert(name)(request, obj) : '400-53';
    },

    '14': insert('insert_nod'),
    '16': insert('insert_csr'),

    // 부모 lookup 행의 subl 사본을 갱신하던 자리다(update_subl). 알림 라우팅의 원천이 sub 테이블로 옮겨진 뒤로
    // (2026-09-05) 사본은 아무도 읽지 않는다 — 방금 들어간 sub 행이 곧 발송 목록이다.
    // 스펙: docs/superpowers/specs/2026-09-05-notification-routing-source-design.md
    '23': insert('insert_sub'),

    '24': insert('insert_smd'),

    // multimediaSession(Release 3). 옛 sid(sessionID)는 규격에 없어 뺐다(migrations/023).
    '46': insert('insert_mms')
};

// moduleclass 약칭. 디바이스(fcnt)가 아니면서 짝(rootnm, cnd)이 아니면 모르는 짝이다 — 405-15.
// 여덟 갈래 (rootnm == 'hd_X' && cnd == '...Y') -> insert_hd_X 가 여기 있었다(1단계 5번, 2026-09-05).
function create_fcnt(request, obj, rootnm) {
    var hd = shape.hd_short(rootnm, obj.cnd);
    if (rootnm == 'fcnt' && obj.cnd.includes('org.onem2m.home.device.')) {
        return insert('insert_fcnt')(request, obj);
    }
    if (hd !== null) {
        return insert(HD_INSERT[hd])(request, obj);
    }
    return '405-15';
}
FCNT_TY.forEach(function (ty) { CREATE[ty] = create_fcnt; });

/**
 * 생성의 쓰기. write(conn, done) 를 돌려주거나, 쓰지 않을 때는 사유 코드를 돌려준다(표에 없는 타입은 400-36).
 */
exports.create_write = function (request, obj, rootnm) {
    var make = own(CREATE, String(request.ty));
    return make ? make(request, obj, rootnm) : '400-36';
};

// ── 갱신 ─────────────────────────────────────────────────────────────────────────────
//
// 표의 값: function (request, obj, rootnm, callback). callback('200') 성공 · callback(사유 코드) 실패.
// 갱신은 대개 묶지 않는다 — 요청의 커넥션(request.db_connection)으로 바로 쓴다. 예외는 컨테이너(3)다: 본문에 mni · mbs 가
// 있으면 숨김 경계를 세우는 트랜잭션(cin_window.freeze) 안에서 update_cnt 를 쓴다(아래 '3').

function write_failed(ty, results) {
    console.log('[update_action] ty=' + ty + ' error: ' +
                (results.driverCode || results.code) + ' / ' + results.message);
}

function update(name) {
    return function (request, obj, rootnm, callback) {
        db_sql[name](request.db_connection, obj, function (err, results) {
            if (!err) {
                callback('200');
                return;
            }
            write_failed(request.ty, results);
            callback('500-1');
        });
    };
}

var UPDATE = {
    '1': update('update_acp'),
    '2': update('update_ae'),

    // 한도를 **높이면** 숨어 있던 cin(옛 한도 밖)이 한도 안에 들어와 다시 보이게 된다. 숨은 cin 을 지우지 않고 그 순간의 실제
    // 경계를 b 로 저장한 뒤 새 한도를 같은 트랜잭션에서 쓴다(mobius/cin_window.js 의 freeze) — b 이하는 한도와 상관없이 숨는다.
    // 숨은 cin 을 요청 안에서 지우던 판은 시간 제한이 없어, 큰 컨테이너(배포 최대 cin 593만 건)의 한도를 낮췄다 올리면 그 요청이
    // 배포 속도로 이틀 넘게 돌 수 있었다(설계 2026-12-24 §1, 사용자 결정). 지우는 것은 주기 스윕뿐이다.
    // 경계는 DB 의 지금 한도(옛 한도)로 구하므로 그 사이 들어온 cin 까지 맞다. 올리는 것만 고르지 않는다 — 본문에 mni · mbs 가
    // 있으면(null 로 보존 정책 값에 되돌려도) 세운다. 경계를 세우는 것은 보이는 cin 을 바꾸지 않아 언제 해도 되고, 판단을 DB 의
    // 값으로 하는 편이 단순하다. 본문에 둘이 없으면 한도가 그대로라 잠그지 않는다.
    '3': function (request, obj, rootnm, callback) {
        var ty = request.ty;
        var body = request.pc && request.pc[rootnm];
        var limits = !!body && (Object.prototype.hasOwnProperty.call(body, 'mni') ||
                                Object.prototype.hasOwnProperty.call(body, 'mbs'));
        function write(conn, done) {
            db_sql.get_cni_count(conn, obj, function (cni, cbs, st) {
                obj.cni = cni;
                obj.cbs = cbs;
                obj.st = st + 1;
                db_sql.update_cnt(conn, obj, done);
            });
        }
        var run = limits
            ? function (cb) {
                cin_window.freeze(request.db_connection, obj.ri, null, write, function (err, res) {
                    cb(err, err ? res : res.res);
                });
            }
            : function (cb) { write(request.db_connection, cb); };
        run(function (err, results) {
            if (err) {
                console.log('[update_action] ty=' + ty + ' error: ' + db_errors.text(results));
                return callback('500-1');
            }
            // 응답의 cni · cbs 는 보이는 cin 만 — update_cnt 는 둘을 쓰지 않으므로 저장값과 상관없다. 커밋 뒤라 방금 세운 b 를 본다.
            cin_window.present(request.db_connection, obj, function (verr, vres) {
                if (verr) {
                    console.log('[update_action] ty=' + ty + ' 보이는 cin 을 세지 못했다: ' + db_errors.text(vres));
                }
                callback('200');
            });
        });
    },

    '9': update('update_grp'),
    '10': update('update_lcp'),

    // 본문 루트가 그 mgd 의 이름이어야 한다(아니면 400-51). 1008(dvc) 호출부에만 옛 위치인자 시그니처가 남아 있어
    // obj 자리에 lt 문자열, callback 자리에 acpi 문자열이 가서 워커가 죽었다 — 표로 옮겨 다섯이 한 모양이다.
    '13': function (request, obj, rootnm, callback) {
        if (responder.mgoType[obj.mgd] != rootnm) {
            callback('400-51');
            return;
        }
        var name = own(MGO_UPDATE, Number(obj.mgd));
        if (!name) {
            callback('400-53');
            return;
        }
        update(name)(request, obj, rootnm, callback);
    },

    '14': update('update_nod'),
    '16': update('update_csr'),

    // 부모 lookup 행을 다시 읽어 subl 사본의 항목을 갈아 끼우던 자리다(배포의 "낡은 nu 194건" 이 여기서 났다).
    // 원천이 sub 테이블로 옮겨진 뒤로(2026-09-05) 사본은 읽히지 않는다 — 방금 고친 sub 행이 곧 발송 목록이다.
    '23': update('update_sub'),

    '24': update('update_smd'),
    '46': update('update_mms')
};

// UPDATE 는 cnd 만 본다 — rootnm 은 안 본다. 생성(짝을 본다)과 다른 옛 비대칭이고 그대로 둔다.
// 여덟 갈래 (cnd == '...Y') -> update_hd_X 가 여기 있었다(1단계 5번).
function update_fcnt(request, obj, rootnm, callback) {
    var hd = shape.cnd_short(obj.cnd);
    if (obj.cnd.includes('org.onem2m.home.device.')) {
        update('update_fcnt')(request, obj, rootnm, callback);
    }
    else if (hd !== null) {
        update(HD_UPDATE[hd])(request, obj, rootnm, callback);
    }
    else {
        callback('400-53');
    }
}
FCNT_TY.forEach(function (ty) { UPDATE[ty] = update_fcnt; });

/**
 * 갱신의 쓰기. callback('200') 또는 callback(사유 코드). 표에 없는 타입은 400-52.
 */
exports.update_write = function (request, obj, rootnm, callback) {
    var run = own(UPDATE, String(request.ty));
    if (!run) {
        callback('400-52');
        return;
    }
    run(request, obj, rootnm, callback);
};

// 시험이 표의 키를 본다
exports._CREATE_TYPES = Object.keys(CREATE);
exports._UPDATE_TYPES = Object.keys(UPDATE);
