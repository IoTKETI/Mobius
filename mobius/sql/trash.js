// trash — 삭제 휴지통의 표(trash · trash_cnt)와 이름 바꾸기.
// mobius/sql_action.js 의 한 조각이다 — 부르는 쪽은 언제나 sql_action(모아 내보내기)을 require 한다.
// 같은 모듈의 다른 함수는 _this 로 부른다(sql_action.js 머리 주석). 순서와 규칙은 mobius/trash.js 가 정한다.

var _this = require('../sql_action');

var responder = require('../responder');
var child_types = require('../child_types');
var trash_path = require('../trash_path');
var facade = require('../db');

// 한 문장에 넣는 경로의 수
var CHUNK = 500;

// 타입 → 그 타입의 본문 표. 홈 기기 moduleclass(91~98)는 모두 fcnt 표다.
function table_of(ty) {
    var n = parseInt(ty, 10);
    return (n >= 91 && n <= 98) ? 'fcnt' : responder.typeRsrc[n];
}
exports.trash_table_of = table_of;

// list 를 CHUNK 개씩 잘라 step(조각, next) 을 차례로 부른다. next(err, detail) 가 오류면 멈춘다.
function each_chunk(list, step, callback) {
    (function next(i) {
        if (i >= list.length) { return callback(null); }
        step(list.slice(i, i + CHUNK), function (err, detail) {
            if (err) { return callback(err, detail); }
            next(i + CHUNK);
        });
    })(0);
}

// `ri in (…)` 로 잠그거나 고치는 문장은 이것으로 만든다 — ri 의 인덱스를 강제한다. 표가 작으면 MySQL 은 표를 다 훑는 쪽을 고르고, 그러면
// 상관없는 행까지 잠그거나 남이 잠근 행을 기다려 교착한다(2027-01-02, test/mysql/trash-http). 행 하나(`ri = ?`)는 언제나 인덱스로 찾는다.
function by_ri(table) {
    return facade.k(facade.raw(table + facade.indexHint(table === 'lookup' ? 'ri_UNIQUE' : 'PRIMARY')));
}

/**
 * 대상 자신과 그 아래 cin 이 아닌 행 전부 — [{ri, pi, ty, sri}]. cin 은 세지 않고 읽지 않는다(수천만 행일 수 있다).
 *
 * **부모를 잠그고 나서 그 자식을 찾는다.** 리소스 생성은 부모 행을 먼저 잠그므로(resource.js 의 create_action), 부모를 잠근 뒤에는
 * 그 아래에 새 행이 생기지 않는다. 그 전에 생긴 것이 보이려면 읽을 때마다 그 순간의 것을 봐야 한다 — 트랜잭션을 fresh 로 연다
 * (facade.transaction). SQLite 는 쓰기 트랜잭션이 하나라 잠금이 필요 없다(facade.lockRow 가 아무것도 안 붙인다).
 *
 * **찾는 읽기는 잠그지 않고, 잠그는 것은 언제나 ri 로 한다.** MySQL 은 `for update` 가 탄 인덱스 → 행 순서로 잠근다. pi 인덱스를 타며
 * 잠그면 행을 쥔 채 ri 인덱스를 기다리는데 ri 로 찾는 다른 문장은 그 반대이고, pi 인덱스에 남는 갭 잠금은 이웃 컨테이너의 생성을
 * 막는다 — 둘 다 교착이었다(2027-01-02, test/mysql/trash-http).
 *
 * 한 단계씩 pi 로 내려간다. 경로 범위(`ri like 'root/%'`)로 찾지 않는 것은 이름에 빗금이 든 형제(/Mobius/a 옆의 /Mobius/a/b)가
 * 섞이기 때문이다. (pi, not_cin) 인덱스를 강제한다 — 안 그러면 옵티마이저가 PK (pi, ri) 로 그 컨테이너의 cin 을 다 읽을 수 있다.
 *
 * cin 아래에 올 수 있는 타입(semanticDescriptor)은 타입으로 찾는다 — cin 을 거쳐 내려가지 않는다. 그 부모 cin 이 여기서 모은
 * 컨테이너의 것일 때만 더한다.
 */
exports.select_subtree = function (connection, root_ri, callback) {
    var out = [];
    var seen = Object.create(null);

    function add(rows) {
        var fresh = [];
        (rows || []).forEach(function (r) {
            if (seen[r.ri]) { return; }
            seen[r.ri] = true;
            out.push(r);
            fresh.push(r.ri);
        });
        return fresh;
    }

    // ri 로 잠그고 읽는다. 그 사이 없어진 것은 결과에 없다. next(err, 새로 얻은 경로)
    function take(ris, next) {
        var fresh = [];
        each_chunk(ris.filter(function (ri) { return !seen[ri]; }), function (part, step) {
            facade.run(facade.lockRow(by_ri('lookup').select('ri', 'pi', 'ty', 'sri').whereIn('ri', part)), connection, function (err, rows) {
                if (err) { return step(err, rows); }
                fresh = fresh.concat(add(rows));
                step(null);
            });
        }, function (err, detail) { next(err, err ? detail : fresh); });
    }

    function down(level, cb) {
        if (!level.length) { return cb(null); }
        var below = [];
        each_chunk(level, function (part, next) {
            var hint = facade.indexHint(facade.notCinIndexName());
            facade.run(facade.k(facade.raw('lookup l' + hint))
                .select('l.ri')
                .whereIn('l.pi', part)
                .whereRaw(facade.notCinPredicate('l')), connection, function (err, rows) {
                if (err) { return next(err, rows); }
                below = below.concat((rows || []).map(function (r) { return r.ri; }));
                next(null);
            });
        }, function (err, detail) {
            if (err) { return cb(err, detail); }
            take(below, function (terr, fresh) { return terr ? cb(terr, fresh) : down(fresh, cb); });
        });
    }

    // cin 아래의 행 — 부모 칸(pi = 그 cin 의 경로)이 대상 아래인 것. 컨테이너가 하나도 없으면 cin 도 없다.
    function under_cins(cb) {
        var types = child_types.children(4);
        if (!types.length || !out.some(function (r) { return parseInt(r.ty, 10) === 3; })) { return cb(null); }
        facade.run(facade.k(facade.raw('lookup l' + facade.indexHint('idx_lookup_ty')))
            .select('l.ri', 'l.pi')
            .whereIn('l.ty', types)
            .andWhere('l.pi', '>', root_ri + '/').andWhere('l.pi', '<', root_ri + '0'), connection, function (err, rows) {
            if (err) { return cb(err, rows); }
            rows = (rows || []).filter(function (r) { return !seen[r.ri]; });
            if (!rows.length) { return cb(null); }

            var mine = Object.create(null);
            each_chunk(rows.map(function (r) { return r.pi; }), function (part, next) {
                facade.run(facade.k('lookup').select('ri', 'pi').whereIn('ri', part).andWhere('ty', 4), connection,
                    function (perr, prows) {
                        if (perr) { return next(perr, prows); }
                        (prows || []).forEach(function (c) { if (seen[c.pi]) { mine[c.ri] = true; } });
                        next(null);
                    });
            }, function (perr, detail) {
                if (perr) { return cb(perr, detail); }
                take(rows.filter(function (r) { return mine[r.pi]; }).map(function (r) { return r.ri; }), function (terr, fresh) {
                    return terr ? cb(terr, fresh) : down(fresh, cb);
                });
            });
        });
    }

    take([root_ri], function (err, root) {
        if (err) { return callback(err, root); }
        down(root, function (derr, detail) {
            if (derr) { return callback(derr, detail); }
            under_cins(function (uerr, udetail) {
                if (uerr) { return callback(uerr, udetail); }
                callback(null, out);
            });
        });
    });
};

/**
 * 행들의 경로를 바꾼다. rows 는 지금 경로와 타입 [{ri, ty}] 이고, m 은 앞부분을 어떻게 바꾸는지다.
 *   head · cut          ri · pi 의 새 앞부분과 남길 첫 글자의 위치(1부터)
 *   sri_head · sri_cut  sri(와 ae.aei)의 같은 것
 *   follows             타입 표의 외래키가 lookup.ri 를 따라 바뀌는가(facade.deferForeignKeys 가 알려 준다)
 * 맨 위 리소스의 pi 는 부르는 쪽이 따로 정한다(set_lookup_pi) — 여기서는 그 pi 도 같은 식으로 바뀌어 뜻이 없는 값이 된다.
 */
exports.rename_rows = function (connection, rows, m, callback) {
    function path_of(col) { return facade.raw(facade.swapPrefixExpr(col), [m.head, m.cut]); }
    function sri_of(col) { return facade.raw(facade.swapPrefixExpr(col), [m.sri_head, m.sri_cut]); }

    each_chunk(rows, function (part, next) {
        var ris = part.map(function (r) { return r.ri; });
        var by_table = {};
        part.forEach(function (r) {
            var t = table_of(r.ty);
            if (t) { (by_table[t] = by_table[t] || []).push(r.ri); }
        });

        facade.run(by_ri('lookup')
            .update({ ri: path_of('ri'), pi: path_of('pi'), sri: sri_of('sri') })
            .whereIn('ri', ris), connection, function (err, res) {
            if (err) { return next(err, res); }

            // 타입 표 — 외래키가 따라 바꿨으면 ri 는 벌써 새 것이라, 표마다 따로 있는 칸(ae.aei · sub.pi)만 새 경로로 찾아 고친다
            var tables = Object.keys(by_table);
            (function each(i) {
                if (i >= tables.length) { return next(null); }
                var t = tables[i];
                var set = {};
                if (!m.follows) { set.ri = path_of('ri'); }
                if (t === 'ae') { set.aei = sri_of('aei'); }
                if (t === 'sub') { set.pi = path_of('pi'); }
                if (!Object.keys(set).length) { return each(i + 1); }
                var keys = m.follows ? by_table[t].map(m.to) : by_table[t];
                facade.run(by_ri(t).update(set).whereIn('ri', keys), connection, function (terr, tres) {
                    if (terr) { return next(terr, tres); }
                    each(i + 1);
                });
            })(0);
        });
    }, callback);
};

exports.set_lookup_pi = function (connection, ri, pi, callback) {
    facade.run(facade.k('lookup').update({ pi: pi }).where({ ri: ri }), connection, callback);
};

// 컨테이너들의 저장된 개수 · 바이트 — cnt 행이 없는 컨테이너는 결과에 없다.
exports.select_cnt_totals_in = function (connection, ris, callback) {
    var out = [];
    each_chunk(ris, function (part, next) {
        facade.run(facade.k('cnt').select('ri', 'cni', 'cbs').whereIn('ri', part), connection, function (err, rows) {
            if (err) { return next(err, rows); }
            out = out.concat(rows || []);
            next(null);
        });
    }, function (err, detail) { callback(err, err ? detail : out); });
};

// callback(null, tid). t.tid 를 주면 그 번호로 넣는다 — 안 주면 DB 가 정한다.
exports.insert_trash = function (connection, t, callback) {
    var row = { path: t.path, pi: t.pi, ty: t.ty, fr: t.fr, dt: t.dt, due: t.due, state: 'kept', n: t.n };
    if (t.tid) { row.tid = t.tid; }
    facade.run(facade.k('trash').insert(row), connection, function (err, res) {
        if (err) { return callback(err, res); }
        callback(null, t.tid || res.insertId);
    });
};

// 옛 cin 을 가진 경로마다 한 행 — 같은 경로가 이미 있으면 나중 항목이 갖는다.
exports.replace_trash_cnt = function (connection, tid, rows, callback) {
    each_chunk(rows, function (part, next) {
        facade.run(facade.k('trash_cnt')
            .insert(part.map(function (r) { return { ri: r.ri, tid: tid, cni: r.cni, cbs: r.cbs }; }))
            .onConflict('ri').merge(['tid', 'cni', 'cbs']), connection, next);
    }, callback);
};

exports.select_trash_cnt = function (connection, ri, callback) {
    facade.run(facade.k('trash_cnt').select('ri', 'tid', 'cni', 'cbs').where({ ri: ri }), connection, callback);
};

// ris 가운데 휴지통이 옛 cin 을 갖고 있고 지금 컨테이너가 없는 경로 — callback(null, {경로: true}). 그 아래 cin 은 부모가 없지만
// 미연결이 아니라 지운 것이다. 옮기기는 trash_cnt 와 경로 바꾸기를 한 트랜잭션으로 쓰므로, 부모가 없는 것을 본 뒤에 물으면 빠뜨리지 않는다.
exports.select_trash_owned = function (connection, ris, callback) {
    var out = Object.create(null);
    each_chunk(ris, function (part, next) {
        facade.run(facade.k('trash_cnt').select('ri').whereIn('ri', part)
            .whereRaw('not exists (select 1 from lookup where lookup.ri = trash_cnt.ri)'), connection, function (err, rows) {
            if (err) { return next(err, rows); }
            (rows || []).forEach(function (r) { out[r.ri] = true; });
            next(null);
        });
    }, function (err, detail) { callback(err, err ? detail : out); });
};

// 옛 cin 을 지운 만큼 내린다 — 상대값이고 0 밑으로 가지 않는다. 그 경로의 기록이 없으면 0행이다.
exports.reduce_trash_cnt = function (connection, ri, n, bytes, callback) {
    var cni = facade.numericExpr('cni');
    var cbs = facade.numericExpr('cbs');
    facade.run(facade.k('trash_cnt').update({
        cni: facade.raw('case when ' + cni + ' > ? then ' + cni + ' - ? else 0 end', [n, n]),
        cbs: facade.raw('case when ' + cbs + ' > ? then ' + cbs + ' - ? else 0 end', [bytes, bytes])
    }).where({ ri: ri }), connection, callback);
};

// ── 비우기(trash.purge_tick) ─────────────────────────────────────────────────

// 배치가 할 항목 n 개 [{tid, path, dt, state}] — 비울 때(due)가 지난 것, 비우다 만 것(purging), 되돌렸고 정리가 남은 것(restored).
exports.select_due_trash = function (connection, now, n, callback) {
    facade.run(facade.k('trash').select('tid', 'path', 'dt', 'state').whereIn('state', ['purging', 'restored'])
        .orWhere(function () { this.where({ state: 'kept' }).andWhere('due', '<=', now); })
        .orderBy('tid', 'asc').limit(n), connection, callback);
};

// 콜백의 둘째 값은 바꾼 항목 수다 — 0 이면 그 항목이 없다.
exports.set_trash_state = function (connection, tid, state, callback) {
    facade.run(facade.k('trash').update({ state: state }).where({ tid: tid }), connection, affected(callback));
};

exports.delete_trash = function (connection, tid, callback) {
    facade.run(facade.k('trash').where({ tid: tid }).del(), connection, affected(callback));
};

// 한 항목이 갖고 있는 옛 cin 의 경로 n 개
exports.select_trash_cnts = function (connection, tid, n, callback) {
    facade.run(facade.k('trash_cnt').select('ri', 'cni', 'cbs').where({ tid: tid }).orderBy('ri', 'asc').limit(n), connection, callback);
};

// 항목이 갖고 있는 경로 가운데 지금 컨테이너가 있는 것 n 개 [{ri, sri}] — 되돌리며 새 컨테이너에 합친 것이다(trash.js 의 finish_merge).
exports.select_trash_merged = function (connection, tid, n, callback) {
    facade.run(facade.k('trash_cnt').join('lookup', 'lookup.ri', 'trash_cnt.ri').select('lookup.ri', 'lookup.sri')
        .where({ 'trash_cnt.tid': tid, 'lookup.ty': 3 }).limit(n), connection, callback);
};

// ris 가운데 데이터가 다른 항목의 것이 되었고 지금 컨테이너가 있는 경로와 그 숨김 경계 [{ri, ct, cri}]. 경계(cnt_hide)는 컨테이너가
// 있을 때만 있다.
exports.select_trash_passed = function (connection, tid, ris, callback) {
    facade.run(facade.k('trash_cnt').join('cnt_hide', 'cnt_hide.ri', 'trash_cnt.ri').select('cnt_hide.ri', 'cnt_hide.ct', 'cnt_hide.cri')
        .whereIn('trash_cnt.ri', ris).whereNot('trash_cnt.tid', tid), connection, callback);
};

// tid 를 같이 본다 — 같은 경로를 또 지우면 나중 항목이 그 기록을 갖는다(replace_trash_cnt).
exports.delete_trash_cnt = function (connection, tid, ri, callback) {
    facade.run(facade.k('trash_cnt').where({ ri: ri, tid: tid }).del(), connection, affected(callback));
};

// 한 항목의 휴지통 행 [{ri, pi, ty, sri}] — `~7` 과 `~7/…`. 앞부분만 같은 번호(`~70`)는 아니다. n 이 없으면 모두.
exports.select_trash_rows = function (connection, tid, n, callback) {
    var head = trash_path.root(tid);
    var qb = facade.k('lookup').select('ri', 'pi', 'ty', 'sri').where({ ri: head })
        .orWhere(function () { this.where('ri', '>', head + '/').andWhere('ri', '<', head + '0'); });      // '0' 은 '/' 의 다음 글자
    facade.run(n ? qb.limit(n) : qb, connection, callback);
};

// 그 경로의 컨테이너(cnt) 행을 잠그고 읽는다. **없으면 없는 자리가 잠긴다**(MySQL 의 갭 잠금) — 트랜잭션이 끝날 때까지 같은 이름의
// 컨테이너가 생기지 못하고 기다린다. REPEATABLE READ 에서만 그렇다 — fresh 트랜잭션에서 부르지 않는다.
exports.lock_cnt_row = function (connection, ri, callback) {
    facade.run(facade.lockRow(facade.k('cnt').select('ri').where({ ri: ri })), connection, callback);
};

// ── 되돌리기(trash.restore) ─────────────────────────────────────────────────

// 항목 한 줄을 잠그고 읽는다 — 비우기가 시작되지 못하게(set_trash_state 가 기다린다).
exports.lock_trash = function (connection, tid, callback) {
    facade.run(facade.lockRow(facade.k('trash').select('tid', 'path', 'pi', 'ty', 'state').where({ tid: tid })), connection, callback);
};

// 경로들의 lookup 행 [{ri, pi, ty, sri}]. lock 이면 잠근다. 없는 경로는 결과에 없다.
exports.select_rows_in = function (connection, ris, lock, callback) {
    var out = [];
    each_chunk(ris, function (part, next) {
        var qb = by_ri('lookup').select('ri', 'pi', 'ty', 'sri').whereIn('ri', part);
        facade.run(lock ? facade.lockRow(qb) : qb, connection, function (err, rows) {
            if (err) { return next(err, rows); }
            out = out.concat(rows || []);
            next(null);
        });
    }, function (err, detail) { callback(err, err ? detail : out); });
};

// 이 sri 들을 지금 쓰고 있는 리소스 [{ri, sri}]
exports.select_sri_holders = function (connection, sris, callback) {
    var out = [];
    each_chunk(sris, function (part, next) {
        facade.run(facade.k('lookup').select('ri', 'sri').whereIn('sri', part), connection, function (err, rows) {
            if (err) { return next(err, rows); }
            out = out.concat(rows || []);
            next(null);
        });
    }, function (err, detail) { callback(err, err ? detail : out); });
};

// 부모의 sri 칸 — 응답의 pi 로 나간다.
exports.set_lookup_spi = function (connection, ris, spi, callback) {
    each_chunk(ris, function (part, next) {
        facade.run(by_ri('lookup').update({ spi: spi }).whereIn('ri', part), connection, next);
    }, callback);
};

exports.zero_cnt_counters = function (connection, ri, callback) {
    facade.run(facade.k('cnt').update({ cni: 0, cbs: 0 }).where({ ri: ri }), connection, callback);
};

// ── 콘솔의 목록(manage/routes_trash.js) ─────────────────────────────────────

exports.select_trash = function (connection, tid, callback) {
    facade.run(facade.k('trash').where({ tid: tid }), connection, callback);
};

/**
 * 최신부터 한 쪽. o.before 는 이 번호보다 앞의 것만, callback(null, {rows, next}) — next 는 다음 쪽의 before, 없으면 null.
 * rows 는 [{tid, path, ty, fr, dt, due, state, rows, cins, bytes, exists, parent}] — cins · bytes 는 아직 남은 데이터, exists 는 원래 경로에
 * 지금 리소스가 있는가, parent 는 부모가 있는가.
 */
exports.select_trash_page = function (connection, o, callback) {
    var qb = facade.k('trash').select('tid', 'path', 'pi', 'ty', 'fr', 'dt', 'due', 'state', 'n').orderBy('tid', 'desc').limit(o.limit + 1);
    if (o.before) { qb = qb.where('tid', '<', o.before); }
    facade.run(qb, connection, function (err, list) {
        if (err) { return callback(err, list); }
        var more = list.length > o.limit;
        list = list.slice(0, o.limit);
        if (!list.length) { return callback(null, { rows: [], next: null }); }

        facade.run(facade.k('trash_cnt').select('tid').sum({ cins: facade.raw(facade.numericExpr('cni')), bytes: facade.raw(facade.numericExpr('cbs')) })
            .whereIn('tid', list.map(function (e) { return e.tid; })).groupBy('tid'), connection, function (cerr, sums) {
            if (cerr) { return callback(cerr, sums); }
            var ris = list.reduce(function (a, e) { return a.concat(e.path, e.pi); }, []);
            _this.select_rows_in(connection, ris, false, function (lerr, now) {
                if (lerr) { return callback(lerr, now); }
                var of = Object.create(null), there = Object.create(null);
                sums.forEach(function (s) { of[s.tid] = s; });
                now.forEach(function (r) { there[r.ri] = true; });
                callback(null, {
                    rows: list.map(function (e) {
                        var s = of[e.tid] || {};
                        return { tid: e.tid, path: e.path, ty: Number(e.ty), fr: e.fr, dt: e.dt, due: e.due, state: e.state, rows: Number(e.n),
                            cins: Number(s.cins) || 0, bytes: Number(s.bytes) || 0, exists: !!there[e.path], parent: !!there[e.pi] };
                    }),
                    next: more ? list[list.length - 1].tid : null
                });
            });
        });
    });
};

// 비울 때를 now 로 — 다음 배치가 지운다. 콜백의 둘째 값이 0 이면 그 항목이 없거나 벌써 비우는 중이다.
exports.expire_trash = function (connection, tid, now, callback) {
    facade.run(facade.k('trash').update({ due: now }).where({ tid: tid, state: 'kept' }), connection, affected(callback));
};

function affected(callback) {
    return function (err, res) { callback(err, err ? res : ((res && res.affectedRows) || 0)); };
}

// 컨테이너 pi 의 cin 가운데 생성 시각이 from 과 같거나 뒤인 것을 to 로 — trash.hide_old_cins 의 같은 초 갈래(보통 몇 건).
// 골라서 ri 로 바꾼다 — 한 문장으로 쓰면 MySQL 이 바꾸는 칸(ct)이 든 인덱스를 피해 PRIMARY 로 그 컨테이너의 cin 을 모두 훑고 잠근다.
exports.set_cin_ct_from = function (connection, pi, from, to, callback) {
    facade.run(facade.k(facade.raw('lookup' + facade.indexHint('idx_lookup_pi_ty_ct'))).select('ri')
        .where({ pi: pi, ty: '4' }).andWhere('ct', '>=', from), connection, function (err, rows) {
        if (err) { return callback(err, rows); }
        each_chunk((rows || []).map(function (r) { return r.ri; }), function (part, next) {
            facade.run(by_ri('lookup').update({ ct: to }).whereIn('ri', part), connection, next);
        }, callback);
    });
};

// 부모의 stateTag 를 하나 올린다 — 자식이 지워졌다. 부모가 없으면 0행이다.
exports.bump_lookup_st = function (connection, ri, callback) {
    facade.run(facade.k('lookup').update({ st: facade.raw('st + 1') }).where({ ri: ri }), connection, callback);
};
