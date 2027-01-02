'use strict';
// 휴지통 항목을 되돌릴 때 행마다 무엇을 할지 정한다 — DB 를 모르는 값 → 값이다. 실행은 mobius/trash.js 의 restore 가 한다.
//
// 규칙은 하나다: **그 사이 새로 만든 리소스를 건드리지 않고, 비어 있는 경로만 되돌린다.**
//   그 경로가 비어 있다              되돌린다
//   같은 타입이 있다                 새 것을 둔다. 그 아래는 계속 본다. 컨테이너면 옛 cin 을 새 컨테이너에 합친다
//   다른 타입이 있다                 그 행과 그 아래를 모두 버린다. 맨 위면 되돌리기를 거절한다
//   부모를 되돌리지 못한다           버린다
//
// entry 는 항목 {tid, path, pi, ty}, rows 는 휴지통 행 [{ri, pi, ty, sri}](경로는 `~번호…`), live 는 Map(원래 경로 → {ri, pi, ty, sri})
// 이다. live 에는 원래 경로에 지금 있는 것과, 맨 위의 부모와, cin_parents 가 준 cin 가운데 이 항목이 갖고 있는 것이 든다.

var child_types = require('./child_types');
var trash_path = require('./trash_path');

function type_of(r) { return parseInt(r.ty, 10); }

// 부모 → 자식. cin 은 옮기지 않으므로 cin 아래의 행은 부모가 rows 에 없다 — 그것은 strays 다
function tree(entry, rows) {
    var by = Object.create(null), kids = Object.create(null), strays = [];
    rows.forEach(function (r) { by[r.ri] = r; });
    rows.forEach(function (r) {
        if (r.pi === trash_path.ROOT_PI) { return; }
        if (by[r.pi]) { (kids[r.pi] = kids[r.pi] || []).push(r); }
        else { strays.push(r); }
    });
    return {
        root: by[trash_path.root(entry.tid)],
        kids: function (r) { return kids[r.ri] || []; },
        strays: strays
    };
}

/** 원래 경로를 위에서 아래로 한 단계씩 — restore 가 이 순서로 잠근다(부모 먼저). */
exports.levels = function (entry, rows) {
    var t = tree(entry, rows);
    var out = [];
    [t.root ? [t.root] : [], t.strays].forEach(function (level) {
        while (level.length) {
            out.push(level.map(function (r) { return trash_path.from(entry.tid, entry.path, r.ri); }));
            level = level.reduce(function (next, r) { return next.concat(t.kids(r)); }, []);
        }
    });
    return out;
};

/** 부모가 cin 인 행이 있으면 그 cin 들의 경로 */
exports.cin_parents = function (entry, rows) {
    var seen = Object.create(null);
    return tree(entry, rows).strays.map(function (r) { return trash_path.from(entry.tid, entry.path, r.pi); })
        .filter(function (ri) { var fresh = !seen[ri]; seen[ri] = true; return fresh; });
};

/**
 * @returns {{refuse: null|'NO_PARENT'|'TYPE_CHANGED', restore: Array, merge: Array, drop: Array}}
 *   restore  [{ri, to, ty, sri, spi}]  휴지통 경로 → 원래 경로. sri 는 원래의 것, spi 는 부모가 지금 있는 리소스일 때 그 sri, 아니면 null
 *            (부모도 함께 되돌아오면 spi 는 옮길 때 그대로라 고칠 것이 없다)
 *   merge    [{ri, sri}]   옛 cin 을 합칠 지금의 컨테이너
 *   drop     버릴 휴지통 경로
 */
exports.plan = function (entry, rows, live) {
    var out = { refuse: null, restore: [], merge: [], drop: [] };
    var t = tree(entry, rows);
    var above = live.get(entry.pi);
    if (!above || !t.root || !child_types.allowed(type_of(t.root), type_of(above))) { out.refuse = 'NO_PARENT'; return out; }
    var there = live.get(entry.path);
    if (there && type_of(there) !== type_of(t.root)) { out.refuse = 'TYPE_CHANGED'; return out; }

    var restored = Object.create(null);     // 되돌리는 휴지통 경로
    var boxes = Object.create(null);        // 되돌리거나 합치는 컨테이너의 원래 경로 — 그 아래 cin 이 다시 보인다

    function visit(r, spi) {
        var todo = [{ r: r, spi: spi }];
        for (var i = 0; i < todo.length; i++) {
            var x = todo[i];
            var to = trash_path.from(entry.tid, entry.path, x.r.ri);
            var now = live.get(to);
            var ty = type_of(x.r);
            if (now && type_of(now) !== ty) { continue; }
            if (ty === 3) { boxes[to] = true; }
            if (!now) {
                restored[x.r.ri] = true;
                out.restore.push({ ri: x.r.ri, to: to, ty: ty, sri: trash_path.sri_from(entry.tid, x.r.sri), spi: x.spi });
            }
            else if (ty === 3) { out.merge.push({ ri: to, sri: now.sri }); }
            var below = now ? now.sri : null;
            t.kids(x.r).forEach(function (k) { todo.push({ r: k, spi: below }); });
        }
    }

    visit(t.root, above.sri);
    t.strays.forEach(function (r) {
        var cin = live.get(trash_path.from(entry.tid, entry.path, r.pi));
        if (cin && type_of(cin) === 4 && boxes[cin.pi]) { visit(r, cin.sri); }
    });
    out.drop = rows.filter(function (r) { return !restored[r.ri]; }).map(function (r) { return r.ri; });
    return out;
};
