// console — 콘솔 계정 표(console_account)의 질의(관리 프로세스).
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 콜백은 callback(err, result) 이고 err 는 어댑터가 정규화한 에러(code 가 DUPLICATE_KEY 등)다.

// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석).
var _this = require('../sql_action');

var facade = require('../db');
var not_trashed = require('./common').not_trashed;

// update_console_account 가 바꿀 수 있는 컬럼 — 아이디 · 생성 시각은 바꾸지 않는다(아이디 변경은 login 만)
var UPDATABLE = ['login', 'pw_hash', 'role', 'status', 'must_change', 'ae_quota', 'last_login'];

// facade.run 의 실패 규약(cb(true, 에러))을 cb(에러) 로 푼다.
function wrap(callback, pick) {
    return function (err, res) {
        if (err) { return callback(res && typeof res === 'object' ? res : new Error(String(res))); }
        callback(null, pick ? pick(res) : undefined);
    };
}

exports.insert_console_account = function (connection, row, callback) {
    facade.run(facade.k('console_account').insert(row), connection, wrap(callback, function (res) {
        return res && res.insertId !== undefined ? Number(res.insertId) : undefined;
    }));
};

exports.select_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.select_console_account_by_login = function (connection, login, callback) {
    facade.run(facade.k('console_account').where({ login: login }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

exports.update_console_account = function (connection, aid, fields, callback) {
    var set = {};
    var bad = null;
    Object.keys(fields || {}).forEach(function (k) {
        if (UPDATABLE.indexOf(k) < 0) { bad = k; return; }
        set[k] = fields[k];
    });
    if (bad !== null) { return callback(new Error('update_console_account: 바꿀 수 없는 컬럼 ' + bad)); }
    if (Object.keys(set).length === 0) { return callback(null); }
    facade.run(facade.k('console_account').where({ aid: aid }).update(set), connection, wrap(callback));
};

// 계정 행만 지운다 — 연결(console_ae_link)·요청 정리는 부르는 쪽이 정한다.
exports.delete_console_account = function (connection, aid, callback) {
    facade.run(facade.k('console_account').where({ aid: aid }).del(), connection, wrap(callback));
};

// 활성 관리자 수. opts.settled 면 비밀번호를 한 번이라도 바꾼(must_change = 0) 관리자만 센다.
exports.count_console_admins = function (connection, opts, callback) {
    var qb = facade.k('console_account').where({ role: 'admin', status: 'active' });
    if (opts && opts.settled) { qb = qb.where({ must_change: 0 }); }
    facade.run(qb.count({ n: '*' }), connection, wrap(callback, function (rows) {
        return rows && rows.length ? Number(rows[0].n) : 0;
    }));
};

var moment = require('moment');
var LOG_LIST_MAX = 200;

// 콘솔 기록 한 줄. 실패는 로그만 남기고 부르는 쪽에는 알리지 않는다(insert_acp_audit 와 같다) —
// 기록이 안 남았다고 로그인·가입이 막히면 안 된다.
exports.insert_console_log = function (connection, entry, callback) {
    var cb = callback || function () {};
    var e = entry || {};
    var row = {
        at: moment().utc().format('YYYYMMDDTHHmmss'),
        aid: (e.aid === undefined || e.aid === null) ? null : e.aid,
        login: String(e.login === undefined ? '' : e.login),
        role: String(e.role === undefined ? '' : e.role),
        action: String(e.action === undefined ? '' : e.action),
        target: String(e.target === undefined ? '' : e.target),
        result: String(e.result === undefined ? '' : e.result)
    };
    facade.run(facade.k('console_log').insert(row), connection, function (err, res) {
        if (err) {
            console.error('[console_log] 기록을 남기지 못했다 (' + row.action + '): ' + ((res && res.message) || ''));
        }
        cb(null);
    });
};

/**
 * @param opts { beforeId=null, limit=50(상한 200) }
 * @returns callback(null, { rows, more, nextId })
 */
exports.select_console_log = function (connection, opts, callback) {
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    var o = opts || {};
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 50, 1), LOG_LIST_MAX);
    var qb = facade.k('console_log').orderBy('lid', 'desc').limit(limit + 1);
    // 최신순이므로 커서는 "이 lid 보다 작은 것" 이다.
    if (o.beforeId) { qb = qb.where('lid', '<', o.beforeId); }
    facade.run(qb, connection, wrap(callback, function (rows) {
        rows = rows || [];
        var more = rows.length > limit;
        if (more) { rows = rows.slice(0, limit); }
        return { rows: rows, more: more, nextId: rows.length ? rows[rows.length - 1].lid : null };
    }));
};

// 전체 목록 + 연결된 AE 수(ae_count)
exports.select_console_accounts = function (connection, callback) {
    var qb = facade.k('console_account as a')
        .select('a.*', facade.raw('(select count(*) from console_ae_link l where l.aid = a.aid) as ae_count'))
        .orderBy('a.aid', 'asc');
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

// ── 소유 확인 (ownership.js 가 쓴다) ──────────────────────────────────────

// ri 를 `/` 마다 자른 접두 전부(자기 포함)를 한 번에 읽는다. 컬럼은 ri · pi · ty · sri.
exports.select_ancestor_rows = function (connection, ri, callback) {
    var paths = require('../manage/ownership').ancestor_paths(ri);
    if (paths.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'pi', 'ty', 'sri').whereIn('ri', paths), connection,
        wrap(callback, function (rows) { return rows || []; }));
};

// aei(= lookup.sri) 로 AE 행을 읽는다.
exports.select_ae_rows_by_aei = function (connection, aeis, callback) {
    if (!aeis || aeis.length === 0) { return callback(null, []); }
    facade.run(facade.k('lookup').select('ri', 'rn', 'sri', 'lbl', 'ct', 'lt', 'et', 'acpi').where({ ty: 2 }).whereIn('sri', aeis),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// 모든 AE 행 — 관리자 AE 목록용. 관리 프로세스가 메모리에서 거르고 정렬한다(배포 572개).
// lookup 의 ty = 2 는 idx_lookup_ty 로 읽는다. 휴지통에 든 것은 뺀다.
exports.select_all_ae_rows = function (connection, callback) {
    facade.run(facade.k('lookup').select('ri', 'rn', 'sri', 'lbl', 'ct', 'lt', 'et').where({ ty: 2 }).whereRaw(not_trashed('ri')),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// ── AE 연결 (console_ae_link) ─────────────────────────────────────────────

exports.select_console_links_by_aid = function (connection, aid, callback) {
    facade.run(facade.k('console_ae_link').where({ aid: aid }).orderBy('linked_at', 'asc').orderBy('aei', 'asc'),
        connection, wrap(callback, function (rows) { return rows || []; }));
};

// 모든 연결 + 소유자 아이디 — 관리자 AE 목록이 소유자를 붙이는 데 쓴다.
exports.select_console_links_all = function (connection, callback) {
    var qb = facade.k('console_ae_link as l').join('console_account as a', 'a.aid', 'l.aid')
        .select('l.aei', 'l.aid', 'l.via', 'l.linked_at', 'a.login');
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.select_console_link = function (connection, aei, callback) {
    facade.run(facade.k('console_ae_link').where({ aei: aei }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

// 같은 aei 가 이미 있으면 중복 키 오류(code DUPLICATE_KEY)다.
exports.insert_console_link = function (connection, row, callback) {
    facade.run(facade.k('console_ae_link').insert(row), connection, wrap(callback));
};

exports.delete_console_link = function (connection, aei, callback) {
    facade.run(facade.k('console_ae_link').where({ aei: aei }).del(), connection, wrap(callback));
};

exports.delete_console_links_by_aid = function (connection, aid, callback) {
    facade.run(facade.k('console_ae_link').where({ aid: aid }).del(), connection, wrap(callback));
};

// ── 연결 요청 (console_link_request) ──────────────────────────────────────

var REQUEST_UPDATABLE = ['status', 'decided_at', 'decided_by'];

exports.insert_console_link_request = function (connection, row, callback) {
    facade.run(facade.k('console_link_request').insert(row), connection, wrap(callback, function (res) {
        return res && res.insertId !== undefined ? Number(res.insertId) : undefined;
    }));
};

exports.select_console_link_request = function (connection, rid, callback) {
    facade.run(facade.k('console_link_request').where({ rid: rid }).limit(1), connection, wrap(callback, function (rows) {
        return rows && rows.length ? rows[0] : null;
    }));
};

// 관리자 목록 — 요청자 login 을 붙인다. opts.status 가 있으면 그 상태만.
exports.select_console_link_requests = function (connection, opts, callback) {
    var qb = facade.k('console_link_request as r')
        .join('console_account as a', 'a.aid', 'r.aid')
        .select('r.rid', 'r.aid', 'r.aei', 'r.memo', 'r.status', 'r.requested_at', 'r.decided_at', 'r.decided_by', 'a.login')
        .orderBy('r.rid', 'asc');
    if (opts && opts.status) { qb = qb.where('r.status', opts.status); }
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.select_console_link_requests_by_aid = function (connection, aid, opts, callback) {
    var qb = facade.k('console_link_request').where({ aid: aid }).orderBy('rid', 'asc');
    if (opts && opts.status) { qb = qb.where({ status: opts.status }); }
    facade.run(qb, connection, wrap(callback, function (rows) { return rows || []; }));
};

exports.update_console_link_request = function (connection, rid, fields, callback) {
    var set = {};
    var bad = null;
    Object.keys(fields || {}).forEach(function (k) {
        if (REQUEST_UPDATABLE.indexOf(k) < 0) { bad = k; return; }
        set[k] = fields[k];
    });
    if (bad !== null) { return callback(new Error('update_console_link_request: 바꿀 수 없는 컬럼 ' + bad)); }
    if (Object.keys(set).length === 0) { return callback(null); }
    facade.run(facade.k('console_link_request').where({ rid: rid }).update(set), connection, wrap(callback));
};

// 같은 aei 의 다른 대기 요청을 모두 반려한다.
exports.reject_other_link_requests = function (connection, aei, except_rid, decided_by, at, callback) {
    facade.run(facade.k('console_link_request').where({ aei: aei, status: 'pending' }).whereNot({ rid: except_rid })
        .update({ status: 'rejected', decided_at: at, decided_by: decided_by }), connection, wrap(callback));
};

// opts.status 가 있으면 그 상태의 요청만 지운다.
exports.delete_console_link_requests_by_aid = function (connection, aid, opts, callback) {
    var qb = facade.k('console_link_request').where({ aid: aid });
    if (opts && opts.status) { qb = qb.where({ status: opts.status }); }
    facade.run(qb.del(), connection, wrap(callback));
};

// ── 사용자 화면의 조회 (mobius/manage/routes_read.js) ─────────────────────────
// 둘 다 열쇠 쪽 나누기다(offset 이 아니다) — 컨테이너 하나에 cin 이 수백만 건일 수 있다.
// 읽는 것은 (pi, ty, ct) 인덱스의 범위이고, 인덱스가 PK ri 까지 담아 (ct, ri) 순서가 곧 인덱스 순서다.

var PAGE_DEFAULT = 50;
var PAGE_MAX = 200;

function page_limit(n) {
    var x = parseInt(n, 10);
    if (!(x >= 1)) { return PAGE_DEFAULT; }
    return Math.min(x, PAGE_MAX);
}

// 한 건 더 읽어 다음 쪽이 있는지 안다. next 는 마지막으로 낸 행의 열쇠다.
function paged(rows, limit, key_of) {
    var more = rows.length > limit;
    var out = more ? rows.slice(0, limit) : rows;
    return { rows: out, more: more, next: more ? key_of(out[out.length - 1]) : null };
}

// 한 부모의 cin 이 아닌 자식 — 순서 ty, ct, ri. after = [ty, ct, ri] 다음부터.
// callback(err, { rows, more, next }) — rows 는 ri, rn, ty, ct, lt, et, sri.
exports.select_children_page = function (connection, pi, opts, callback) {
    var o = opts || {};
    var limit = page_limit(o.limit);
    var qb = facade.k('lookup').select('ri', 'rn', 'ty', 'ct', 'lt', 'et', 'sri').where('pi', pi).andWhere('ty', '<>', 4);
    if (o.after) {
        var a = o.after;
        qb = qb.andWhere(function () {
            this.where('ty', '>', a[0]).orWhere(function () {
                this.where('ty', a[0]).andWhere(function () {
                    this.where('ct', '>', a[1]).orWhere(function () {
                        this.where('ct', a[1]).andWhere('ri', '>', a[2]);
                    });
                });
            });
        });
    }
    qb = qb.orderBy([{ column: 'ty', order: 'asc' }, { column: 'ct', order: 'asc' }, { column: 'ri', order: 'asc' }]).limit(limit + 1);
    facade.run(qb, connection, wrap(callback, function (rows) {
        return paged(rows || [], limit, function (r) { return [Number(r.ty), r.ct, r.ri]; });
    }));
};

// 한 컨테이너의 cin — 순서 ct desc, ri desc(최신부터). before = [ct, ri] 보다 오래된 것(다음 쪽),
// upto = [ct, ri](숨는 경계, cin_window 의 w) 보다 뒤(더 새것)만. callback(err, { rows, more, next }) — rows 는 ri, rn, ct, cs.
exports.select_cin_page = function (connection, pi, opts, callback) {
    var o = opts || {};
    var limit = page_limit(o.limit);
    var qb = facade.k('lookup').select('ri', 'rn', 'ct', 'cs').where('pi', pi).andWhere('ty', 4);
    if (o.before) {
        var b = o.before;
        qb = qb.andWhere(function () {
            this.where('ct', '<', b[0]).orWhere(function () { this.where('ct', b[0]).andWhere('ri', '<', b[1]); });
        });
    }
    if (o.upto) {
        var u = o.upto;
        qb = qb.andWhere(function () {
            this.where('ct', '>', u[0]).orWhere(function () { this.where('ct', u[0]).andWhere('ri', '>', u[1]); });
        });
    }
    qb = qb.orderBy([{ column: 'ct', order: 'desc' }, { column: 'ri', order: 'desc' }]).limit(limit + 1);
    facade.run(qb, connection, wrap(callback, function (rows) {
        return paged(rows || [], limit, function (r) { return [r.ct, r.ri]; });
    }));
};
