'use strict';
// AE 연결과 연결 요청 — 계정과 AE 를 aei(= lookup.sri)로 묶는다.
//
// 일반 사용자는 직접 연결하지 못한다. 요청을 내면 관리자가 승인해 연결이 생긴다(via 'request').
// 자기가 AE 를 만들면 곧바로 연결된다(via 'create'), 관리자가 직접 지정할 수도 있다(via 'admin').
// 연결의 주인은 aei 하나에 한 계정뿐이다(PK). 오류는 err.code · err.status 를 가진다.

var moment = require('moment');
var db = require('../db');
var db_sql = require('../sql_action');
var ownership = require('./ownership');
var accounts = require('./accounts');
var cse_mod = require('./cse');

var MEMO_MAX = 500;
exports.MEMO_MAX = MEMO_MAX;

function now() { return moment().utc().format('YYYYMMDDTHHmmss'); }

function coded(code, status) {
    var e = new Error(code);
    e.code = code;
    e.status = status;
    return e;
}
exports.coded = coded;

var is_duplicate = require('../db/errors').isDuplicateKey;

// db.transaction 의 실패 규약(cb(true, 에러))을 cb(에러) 로 푼다. 본문이 올린 에러는 그대로다.
function unwrap(err, res) {
    if (err === true) { return (res instanceof Error) ? res : Object.assign(new Error((res && res.message) || 'transaction failed'), res || {}); }
    return err;
}

// superUser · adminOrigin 과 같은 aei 는 연결하지 못한다 — 사용자 경로의 Origin 이 수퍼유저가 되면 안 된다.
// 7579 의 수퍼유저 판정(security.js: from == su || from == '/' + su)과 같은 폭으로 막는다. 헤더 값은
// 양끝 공백이 잘려 도착하므로 자르고 비교한다. cseOrigin 도 같다.
exports.blocked_aei = function (aei, ctx) {
    var c = ctx || {};
    var a = (typeof aei === 'string') ? aei.trim() : aei;
    return [c.superUser, c.cseOrigin].some(function (s) {
        if (!s || typeof s !== 'string') { return false; }
        var t = s.trim();
        return t !== '' && (a === t || a === '/' + t);
    });
};

// 사용자·관리자 출력에서 수퍼유저·adminOrigin 값을 가린다 — blocked_aei 와 같은 폭(trim · 값 · '/' + 값)으로 맞춘다.
// 막는 값이면 '(reserved)', 아니면 그대로. 문자열이 아니면 그대로 돌려준다.
exports.RESERVED_MASK = '(reserved)';
exports.mask_origin = function (v, ctx) {
    return exports.blocked_aei(v, ctx) ? exports.RESERVED_MASK : v;
};

// 7579 로 보낼 주소를 정한다 — 구조 경로를 그대로 쓸 수 있으면 질의 없이 그것을, 아니면(ASCII 밖의 글자 · '?' · '#' · '%')
// 그 행의 sri 로 만든 비구조 주소를 준다. 행이 없거나 sri 도 못 쓰면 null(부르는 쪽이 400 으로 거절한다).
// callback(err, address|null)
exports.address_of = function (conn, ri, callback) {
    var direct = cse_mod.address(ri, null);
    if (direct) { return callback(null, direct); }
    db_sql.select_lookup(conn, ri, function (err, rows) {
        if (err) { return callback(err); }
        callback(null, cse_mod.address(ri, rows && rows.length ? rows[0].sri : null));
    });
};

// 사용자가 입력하는 aei 의 모양 — 인쇄 가능한 ASCII 만(공백·제어 문자 없음, 헤더 값으로 그대로 가야 한다),
// 맨 앞 '/' 는 SP 상대 표기와 겹쳐 쓰지 않는다. 길이는 45.
exports.valid_aei_shape = function (aei) {
    return typeof aei === 'string' && aei.length >= 1 && aei.length <= 45 && /^[\x21-\x7e]+$/.test(aei) && aei.charAt(0) !== '/';
};

// 계정의 AE 상한 — 컬럼 값이 없거나 음수면 기본값
exports.quota_of = function (account) {
    var quota = Number(account && account.ae_quota);
    return (quota >= 0) ? quota : accounts.DEFAULT_QUOTA;
};

// 연결 수 + 대기 요청 수
exports.usage = function (conn, aid, callback) {
    db_sql.select_console_links_by_aid(conn, aid, function (err, links) {
        if (err) { return callback(err); }
        db_sql.select_console_link_requests_by_aid(conn, aid, { status: 'pending' }, function (err2, reqs) {
            if (err2) { return callback(err2); }
            callback(null, links.length + reqs.length);
        });
    });
};

exports.request_link = function (conn, account, aei, memo, ctx, callback) {
    if (typeof aei !== 'string' || aei === '' || aei.length > 45) { return callback(coded('NO_AE', 404)); }
    if (exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    var m = (memo === undefined || memo === null) ? '' : memo;
    if (typeof m !== 'string') { return callback(coded('MEMO_TOO_LONG', 400)); }
    if (m.length > MEMO_MAX) { return callback(coded('MEMO_TOO_LONG', 400)); }
    if (/[\u{10000}-\u{10FFFF}]/u.test(m)) { return callback(coded('MEMO_CHARSET', 400)); }
    db_sql.select_ae_rows_by_aei(conn, [aei], function (err, rows) {
        if (err) { return callback(err); }
        if (!rows.length) { return callback(coded('NO_AE', 404)); }
        db_sql.select_console_link(conn, aei, function (err2, link) {
            if (err2) { return callback(err2); }
            if (link) { return callback(coded('ALREADY_LINKED', 409)); }
            db_sql.select_console_link_requests_by_aid(conn, account.aid, { status: 'pending' }, function (err3, mine) {
                if (err3) { return callback(err3); }
                if (mine.some(function (r) { return r.aei === aei; })) { return callback(coded('ALREADY_REQUESTED', 409)); }
                db_sql.select_console_links_by_aid(conn, account.aid, function (err4, links) {
                    if (err4) { return callback(err4); }
                    if (links.length + mine.length >= exports.quota_of(account)) { return callback(coded('QUOTA', 409)); }
                    db_sql.insert_console_link_request(conn, {
                        aid: account.aid, aei: aei, memo: m, status: 'pending', requested_at: now(), decided_at: null, decided_by: null
                    }, callback);
                });
            });
        });
    });
};

// 승인 — 연결 삽입 · 요청 approved · 같은 aei 의 다른 대기 요청 rejected 가 한 트랜잭션이다.
// 이미 연결돼 있으면 409 ALREADY_LINKED 이고 요청은 대기 그대로다(관리자가 반려할지 정한다).
exports.approve = function (conn, rid, admin, callback) {
    var aei = null;
    db.transaction(conn, function (c, finish) {
        db_sql.select_console_link_request(c, rid, function (err, req) {
            if (err) { return finish(err); }
            if (!req) { return finish(coded('NO_REQUEST', 404)); }
            if (req.status !== 'pending') { return finish(coded('NOT_PENDING', 409)); }
            aei = req.aei;
            var at = now();
            db_sql.insert_console_link(c, { aei: req.aei, aid: req.aid, via: 'request', linked_at: at }, function (err2) {
                if (err2) { return finish(is_duplicate(err2) ? coded('ALREADY_LINKED', 409) : err2); }
                db_sql.update_console_link_request(c, rid, { status: 'approved', decided_at: at, decided_by: admin.aid }, function (err3) {
                    if (err3) { return finish(err3); }
                    db_sql.reject_other_link_requests(c, req.aei, rid, admin.aid, at, function (err4) {
                        finish(err4 || null);
                    });
                });
            });
        });
    }, function (err, res) {
        if (err) { return callback(unwrap(err, res)); }
        callback(null, aei);
    });
};

exports.reject = function (conn, rid, admin, callback) {
    db_sql.select_console_link_request(conn, rid, function (err, req) {
        if (err) { return callback(err); }
        if (!req) { return callback(coded('NO_REQUEST', 404)); }
        if (req.status !== 'pending') { return callback(coded('NOT_PENDING', 409)); }
        db_sql.update_console_link_request(conn, rid, { status: 'rejected', decided_at: now(), decided_by: admin.aid }, function (err2) {
            callback(err2 || null, req.aei);
        });
    });
};

// 사용자가 AE 를 만든 직후 — 곧바로 연결한다(via 'create'). 이미 연결돼 있으면 409 ALREADY_LINKED.
exports.link_created = function (conn, aid, aei, ctx, callback) {
    if (exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    db_sql.insert_console_link(conn, { aei: aei, aid: aid, via: 'create', linked_at: now() }, function (err) {
        if (err) { return callback(is_duplicate(err) ? coded('ALREADY_LINKED', 409) : err); }
        callback(null);
    });
};

// 관리자가 직접 지정한다(via 'admin'). aid 가 null 이면 연결을 해제한다. 이미 다른 계정이면 옮긴다.
exports.set_owner = function (conn, aei, aid, ctx, callback) {
    if (aid !== null && aid !== undefined && exports.blocked_aei(aei, ctx)) { return callback(coded('RESERVED_AEI', 400)); }
    db.transaction(conn, function (c, finish) {
        db_sql.delete_console_link(c, aei, function (err) {
            if (err) { return finish(err); }
            if (aid === null || aid === undefined) { return finish(null); }
            db_sql.insert_console_link(c, { aei: aei, aid: aid, via: 'admin', linked_at: now() }, function (err2) {
                finish(err2 ? (is_duplicate(err2) ? coded('ALREADY_LINKED', 409) : err2) : null);
            });
        });
    }, function (err, res) {
        if (err) { return callback(unwrap(err, res)); }
        callback(null);
    });
};

// 사용자 경로의 모든 읽기·쓰기 앞에 서는 소유 확인. 대상 ri 의 주인 AE 가 계정의 연결에 있어야 한다.
// 남의 것인지 없는 것인지 가르지 않는다 — 둘 다 404 NOT_FOUND.
exports.owner_check = function (conn, account, ri, ctx, callback) {
    db_sql.select_ancestor_rows(conn, ri, function (err, rows) {
        if (err) { return callback(err); }
        var ae = ownership.owning_ae(rows, ri);
        if (!ae || !ae.sri || exports.blocked_aei(ae.sri, ctx)) { return callback(coded('NOT_FOUND', 404)); }
        db_sql.select_console_link(conn, ae.sri, function (err2, link) {
            if (err2) { return callback(err2); }
            if (!link || Number(link.aid) !== Number(account.aid)) { return callback(coded('NOT_FOUND', 404)); }
            callback(null, { ae: ae, aei: ae.sri });
        });
    });
};
