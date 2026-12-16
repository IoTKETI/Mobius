'use strict';
// sub.nct 2 → 1 — 이미 2 로 저장된 구독이 지금까지와 같은 알림(리소스 전체)을 받게 한다.
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────
// nct 를 주지 않은 구독은 2(modified attributes)로 저장됐다(attr_defaults). 발송은 1 과 2 를 같은 갈래로
// 보내 둘 다 리소스 전체를 실었다. Release 3 맞추기 4단계(2026-12-16)에서 기본값을 규격대로 1(all
// attributes)로 바꾸고, 2 는 "그 사건에서 바뀐 것만" 보낸다 — 갱신(net 1)은 바뀐 속성만, 자식 생성·삭제
// (net 3·4)는 그 자식 전체. 그러면 nct 를 주지 않고 만든 기존 구독이 갱신 알림에서 속성 일부만 받게 된다.
//
// 저장된 2 가 클라이언트가 보낸 것인지 기본값인지 가릴 수 없다. 그래서 모두 1 로 바꾼다 — 기존 구독은
// 하나도 다른 알림을 받지 않는다(사용자 결정 2026-12-16). 2 를 직접 보낸 구독(공개 nCube 는 nct 2 ·
// net [1,2,3,4] 로 만든다)도 1 이 되어 조회하면 nct 1 로 나온다. 공개 nCube 는 알림에서 m2m:cin 만 읽어
// 갱신 알림의 모양과 상관이 없다.
//
// ── 왜 autoApply 인가 ───────────────────────────────────────────────────
// 데이터를 바꾸는 마이그레이션 중 처음으로 기동 경로에 둔다. 이유는 둘이다.
//   - 코드와 같은 기동에 적용되어야 한다. 코드만 바뀌고 이것이 늦으면 그 사이 기존 구독의 갱신 알림이
//     줄어든다. 기동이 하면 워커가 요청을 받기 전에 끝난다(db_bootstrap.run 은 마스터가 포크 전에 부른다).
//   - 손으로 적용하게 두면 저장소를 받아 쓰는 다른 설치처가 모르고 지나간다.
// 오래 걸리지 않는다 — sub 는 수천 행이고(배포 3,4xx) lookup·cin 처럼 커지는 표가 아니다. 한 번 적용되면
// 이력이 남아 다시 돌지 않으므로, 그 뒤 클라이언트가 직접 보낸 nct 2 는 그대로 2 다.
//
// ── 되돌리려면 ──────────────────────────────────────────────────────────
// 되돌릴 수 없다 — 어느 행이 2 였는지 남기지 않는다. 이력 행을 지워도 다시 돌 때 바꿀 2 가 없다.

function count(ctx, cb) {
    ctx.db.run(ctx.db.raw("select count(*) as n from sub where nct = '2'"), ctx.conn, function (err, rows) {
        if (err) { return cb(err, rows); }
        cb(null, parseInt((rows && rows[0] && (rows[0].n || rows[0].N)) || 0, 10));
    });
}

module.exports = {
    id: '025-sub-nct-all-attributes',
    description: 'sub.nct 2 → 1 — 기본값을 all attributes 로 바꾸며 기존 구독의 알림을 그대로 둔다',
    backends: ['mysql', 'sqlite'],

    // **기동 시 자동 적용한다.** 위 머리말 — sub 는 작고, 코드와 같은 기동에 적용되어야 한다.
    autoApply: true,

    inspect: function (ctx, cb) {
        count(ctx, function (err, n) {
            if (err) { return cb(err, null); }
            if (n === 0) { return cb(null, 'nct 2 인 구독이 없다 — 적용하면 이력만 남긴다'); }
            cb(null, 'nct 2 인 구독 ' + n + '행을 1 로 바꾼다');
        });
    },

    up: function (ctx, cb) {
        ctx.db.run(ctx.db.raw("update sub set nct = '1' where nct = '2'"), ctx.conn, function (err, res) {
            if (err) { return cb(err, res); }
            var n = (res && res.affectedRows) || 0;
            console.log('    sub.nct 2 → 1: ' + n + '행');
            cb(null, { affectedRows: n });
        });
    }
};
