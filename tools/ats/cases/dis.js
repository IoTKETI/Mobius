'use strict';
/*
 * DIS — 탐색(fu=1). ATS f_CSE_DIS_001 ~ 011. 모두 시험이 만든 AE · 컨테이너를 대상으로 탐색한다(CSEBase 에서 찾는 시험은 없다).
 * 앞준비는 대개 AE → 컨테이너 → 그 아래 컨테이너이고, 위 컨테이너를 대상으로 찾는다(대상 자신은 결과에 없다).
 *   001  fu=1 → 2000 · m2m:uril 원소 하나
 *   002  아래 컨테이너에 lbl VALUE_1 · fu=1&lbl=VALUE_1 → 원소 하나
 *   003  fu=1&lbl=NotFoundLabel → 빈 목록
 *   004  drt=2 → 원소 하나 · 비구조 주소
 *   005  DISCOVER 가 빠진 ACP(acop 31)를 아래 컨테이너에 → 빈 목록
 *   006  AE/nonexisting 을 탐색(요청자는 ATS 대로 수퍼유저 — f_getOriginator(-1)) → 4004
 *   007  szb=-1(fu 없음) → 4000
 *   008  서로 어긋나는 조건 둘(crb<cra · us<ms · sts<stb · exb<exa) · fu=1 → 빈 목록
 *   009  ACP 를 acop 31 로 갱신한 뒤 그 ACP 와 lbl VALUE_1 을 단 컨테이너 → AE 에서 fu=1&lbl=VALUE_1 → 빈 목록
 *   010  drt=1 → 원소 하나 · 구조 주소
 *   011  fu=1 → 원소 하나 · 구조 주소
 * 판정 mw_responseDiscovery: rsc 2000 · 본문 m2m:uril · rvi 가 있다.
 */
var M = require('../lib/match');

async function tree(t, child_attrs) {
    var ae = await t.register_ae();
    var cnt = await t.aux(ae, 'cnt');
    var child = await t.aux(cnt, 'cnt', { attrs: child_attrs || {} });
    return { ae: ae, cnt: cnt, child: child };
}

function find(t, rec, query) {
    return t.retrieve(rec, { query: query });
}

// mw_responseDiscovery — 목록을 돌려준다
function uril(t, r) {
    t.expect_rsc(r, 2000);
    t.expect_body(r, { 'm2m:uril': M.is.list });
    t.expect(r.rvi !== undefined, '응답에 X-M2M-RVI 가 없다');
    return r.pc['m2m:uril'];
}

function expect_len(t, list, n) {
    t.expect(list.length === n, 'm2m:uril 원소 ' + list.length + '개 (기대 ' + n + ') ' + JSON.stringify(list).slice(0, 160));
}

var cases = [
    {
        id: 'TC_CSE_DIS_001',
        run: async function (t) {
            var s = await tree(t);
            expect_len(t, uril(t, await find(t, s.cnt, { fu: 1 })), 1);
        }
    },
    {
        id: 'TC_CSE_DIS_002',
        run: async function (t) {
            var s = await tree(t, { lbl: ['VALUE_1'] });
            expect_len(t, uril(t, await find(t, s.cnt, { fu: 1, lbl: ['VALUE_1'] })), 1);
        }
    },
    {
        id: 'TC_CSE_DIS_003',
        run: async function (t) {
            var s = await tree(t);
            expect_len(t, uril(t, await find(t, s.cnt, { fu: 1, lbl: ['NotFoundLabel'] })), 0);
        }
    },
    {
        id: 'TC_CSE_DIS_004',
        run: async function (t) {
            var s = await tree(t);
            var list = uril(t, await find(t, s.cnt, { fu: 1, drt: 2 }));
            expect_len(t, list, 1);
            t.expect(M.non_hierarchical(list[0]), '비구조 주소가 아니다: ' + list[0]);
        }
    },
    {
        id: 'TC_CSE_DIS_005',
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var acp = await t.acp_aux({ acop: 31 });
            var ae = await t.register_ae();
            var cnt = await t.aux(ae, 'cnt');
            await t.aux(cnt, 'cnt', { attrs: { acpi: [t.addr(acp)] } });
            expect_len(t, uril(t, await find(t, cnt, { fu: 1 })), 0);
        }
    },
    {
        id: 'TC_CSE_DIS_006',
        run: async function (t) {
            var ae = await t.register_ae();
            // ATS: f_getOriginator(v_resourceIndex) 인데 v_resourceIndex 가 -1 이라 PX_SUPER_AE_ID
            var r = await t.send({ op: 'retrieve', to: t.addr(ae) + '/nonexisting', fr: t.origin_for(null), query: { fu: 1 } });
            t.expect_rsc(r, 4004);
        }
    },
    {
        id: 'TC_CSE_DIS_007',
        run: async function (t) {
            var s = await tree(t);
            t.expect_rsc(await find(t, s.cnt, { szb: -1 }), 4000);
        }
    },
    {
        id: 'TC_CSE_DIS_009',
        run: async function (t) {
            t.require_pics('PICS_ACP_SUPPORT');
            var acp = await t.acp_aux();
            var ae = await t.register_ae();
            // f_cse_updateAcpAuxResource(int31) — pv 를 acor PX_ACOR · acop 31 로
            var u = await t.update(acp, { pv: { acr: [{ acor: ['all'], acop: 31 }] } });
            if (!(u.rsc >= 2000 && u.rsc < 3000)) { t.inconc('앞준비: ACP 갱신이 ' + (u.rsc || u.status || u.error)); }
            await t.aux(ae, 'cnt', { attrs: { acpi: [t.addr(acp)], lbl: ['VALUE_1'] } });
            expect_len(t, uril(t, await find(t, ae, { fu: 1, lbl: ['VALUE_1'] })), 0);
        }
    },
    {
        id: 'TC_CSE_DIS_010',
        run: async function (t) {
            var s = await tree(t);
            var list = uril(t, await find(t, s.cnt, { fu: 1, drt: 1 }));
            expect_len(t, list, 1);
            t.expect(!M.non_hierarchical(list[0]), '구조 주소가 아니다: ' + list[0]);
        }
    },
    {
        id: 'TC_CSE_DIS_011',
        run: async function (t) {
            var s = await tree(t);
            var list = uril(t, await find(t, s.cnt, { fu: 1 }));
            expect_len(t, list, 1);
            t.expect(!M.non_hierarchical(list[0]), '구조 주소가 아니다: ' + list[0]);
        }
    }
];

// 008 — 서로 어긋나는 조건 둘이면 아무것도 맞지 않는다
var DIS008 = {
    CRB_CRA: { crb: '20171231T012345', cra: '20181231T012345' },
    MS_US: { us: '20171231T012345', ms: '20181231T012345' },
    STS_STB: { sts: 1, stb: 2 },
    EXB_EXA: { exb: '20171231T012345', exa: '20181231T012345' }
};
Object.keys(DIS008).forEach(function (sfx) {
    cases.push({
        id: 'TC_CSE_DIS_008_' + sfx,
        run: async function (t) {
            var s = await tree(t);
            var q = Object.assign({}, DIS008[sfx], { fu: 1 });
            expect_len(t, uril(t, await find(t, s.cnt, q)), 0);
        }
    });
});

module.exports = cases;
