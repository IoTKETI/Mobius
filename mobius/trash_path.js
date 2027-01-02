'use strict';
// 휴지통 이름 규칙 — 지운 리소스 하나가 휴지통 항목(번호 tid) 하나이고, 그 리소스와 그 아래 행의 경로(lookup.ri)를 `~번호` 로 시작하게 바꾼다.
//   /Mobius/ae1        → ~7
//   /Mobius/ae1/c1/c2  → ~7/c1/c2
// 리소스의 경로는 언제나 `/<CSEBase>` 로 시작하므로 `~` 로 시작하는 경로와 겹치지 않는다.
//
// sri(밖으로 나가는 짧은 id)는 `~7~<원래값>` 이다. lookup.sri 가 유일이고 AE 는 그것이 AE-ID 라, 같은 AE 를 두 번 지워도
// 겹치지 않게 번호를 넣는다.
//
// 값 → 값이다. 그 항목의 것이 아닌 경로를 주면 던진다 — 엉뚱한 리소스를 옮기거나 되돌리는 것보다 낫다. DB 콜백 안에서 부르는 쪽은
// 감싼다.

// 휴지통에 든 리소스의 부모 칸(lookup.pi). 어느 리소스의 경로도 아니다.
exports.ROOT_PI = '~';

exports.root = function (tid) { return '~' + tid; };

exports.is = function (ri) { return typeof ri === 'string' && ri.charAt(0) === '~'; };

function swap(from, to, value, what) {
    if (value === from) { return to; }
    if (typeof value === 'string' && value.indexOf(from + '/') === 0) { return to + value.slice(from.length); }
    throw new Error('[trash_path] ' + what + ' — ' + value + ' 는 ' + from + ' 의 것이 아니다');
}

exports.to = function (tid, root_ri, ri) { return swap(root_ri, exports.root(tid), ri, '옮길 경로'); };

exports.from = function (tid, root_ri, tri) { return swap(exports.root(tid), root_ri, tri, '되돌릴 경로'); };

exports.sri_to = function (tid, sri) { return exports.root(tid) + '~' + sri; };

exports.sri_from = function (tid, tsri) {
    var head = exports.root(tid) + '~';
    if (typeof tsri !== 'string' || tsri.indexOf(head) !== 0) {
        throw new Error('[trash_path] 되돌릴 sri — ' + tsri + ' 는 ' + head + ' 의 것이 아니다');
    }
    return tsri.slice(head.length);
};
