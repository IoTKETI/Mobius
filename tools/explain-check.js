'use strict';
// 운영 DB 에서 핵심 질의의 실행 계획을 본다 — 읽기 전용 (요청 흐름 남은 일 §7.1).
//
//   node tools/explain-check.js [dbName]        기본 mobiusdb. conf.json 의 dbpass, localhost root.
//
// MySQL 시험 레인(npm run test:mysql)은 빈 시험 DB 에서 같은 것을 보지만 표가 수천 행이라
// 규모에서만 드러나는 것(통계로 뒤집히는 계획)은 못 본다. 이 도구는 **실제 데이터**로
// 같은 경로를 밟고 EXPLAIN 한다. 아무것도 쓰지 않는다 — 실제 AE 하나 아래를 작은 lim 으로
// 검색하고(discovery 는 원래 읽기다), 기록된 문장을 EXPLAIN 한다.
//
// 배포 절차: 재기동 **전에** 서버에서 돌린다. 계획에 lookup 풀스캔이 있으면 1 로 끝난다.
// 2026-09-06 의 콜레이션 캐스트(재귀 조인이 인덱스를 잃음)가 이 도구가 잡을 결함이다.

const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const DB_NAME = process.argv[2] || 'mobiusdb';

global.NOPRINT = 'true';
global.usecsebase = 'Mobius'; global.usecseid = '/Mobius2'; global.usespid = '//explain.check'; global.uservi = '2a';
global.max_lim = 2000;

const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'conf.json'), 'utf8'));
// CSE 이름은 conf 가 안다 — 없으면 기본값
if (typeof conf.cseBase === 'string') { global.usecsebase = conf.cseBase; }
if (typeof conf.cseId === 'string') { global.usecseid = conf.cseId; }
if (typeof conf.spId === 'string') { global.usespid = conf.spId; }

global.usedb = 'mysql';
const db = require(path.join(ROOT, 'mobius', 'db'));
conf.dbName = DB_NAME;          // 어댑터가 읽는 키 — 인자로 준 DB 로 붙인다
db.applyConf(conf);
const adapter = require(path.join(ROOT, 'mobius', 'db', 'mysql.js'));
const seen = [];
const realExec = adapter.execute;
// inject 를 걸면 다음에 맞는 문장 하나는 DB 에 보내지 않고 그 행으로 답한다 — 운영에 없는 모양(침입자 뿌리가 있는
// 생성자 점검)의 문장을 얻을 때만 쓴다. 읽기 결과만 바꾼다.
let inject = null;
// answer 를 걸면 그 함수가 행을 돌려주는 문장은 DB 에 보내지 않는다(undefined 면 보낸다) — 잠그는 문장이 여럿 섞인 함수의 모양을 얻을 때 쓴다.
let answer = null;
// 휴지통 표(032)는 재기동이 만든다(autoApply). 이 도구는 재기동 **전에** 도므로 아직 없을 수 있다 — 그동안 그 표를 읽는 문장은 보내지 않고
// 빈 답을 주며, EXPLAIN 은 그 조건을 뺀 문장으로 한다(나머지 표의 계획은 그대로 본다).
let has032 = true;
const TRASH_COND = / and not exists \(select 1 from trash_cnt where trash_cnt\.ri = [^)]+\)/g;
adapter.execute = function (conn, sql, bindings, cb, opts) {
    seen.push({ sql, bindings });
    if (!has032 && /\btrash(_cnt)?\b/.test(sql)) {
        if (!/^\s*explain/i.test(sql)) { return setImmediate(() => cb(null, [])); }
        sql = sql.replace(TRASH_COND, '');
    }
    if (answer) { const rows = answer(sql, bindings); if (rows !== undefined) { return setImmediate(() => cb(null, rows)); } }
    if (inject && inject.re.test(sql)) { const rows = inject.rows; inject = null; return setImmediate(() => cb(null, rows)); }
    return realExec.call(adapter, conn, sql, bindings, cb, opts);
};

const p = (fn) => new Promise((res, rej) => fn((e, r) => (e ? rej(r instanceof Error ? r : new Error(JSON.stringify(r))) : res(r))));
let conn = null;
const raw = (s, a) => p((cb) => db.run(db.raw(s, a || []), conn, cb));
const problems = [];
// goodKeys 를 주면 그 표의 행은 그 인덱스 중 하나를 타야 한다 — 풀스캔은 아니지만 엉뚱한
// 인덱스(ty 같은 저선택도)를 타는 계획도 BAD 다. noIndexScan 이면 맞는 인덱스라도 처음부터 끝까지 훑는 계획(type index)도 BAD 다.
function check(label, plan, tables, goodKeys, noIndexScan) {
    // type 이 null 인 행은 "맞는 행이 없다(const 표)" 다 — 풀스캔이 아니다
    const bad = plan.filter((r) => tables.indexOf(String(r.table)) >= 0 &&
        (r.type === 'ALL' || (noIndexScan && r.type === 'index') ||
         (goodKeys && r.type !== null && goodKeys.indexOf(String(r.key)) < 0)));
    const line = '  ' + label.padEnd(34) + plan.map((r) => r.table + ':' + r.type + '/' + (r.key || '-')).join('  ');
    console.log((bad.length ? 'BAD ' : 'ok  ') + line);
    if (bad.length) { problems.push(label); }
}
async function explainMatching(re, label, tables, goodKeys, noIndexScan) {
    const hits = seen.filter((s) => !/^\s*explain/i.test(s.sql) && re.test(s.sql));
    if (!hits.length) {
        console.log('??  ' + label + ' — 기록된 문장이 없다. 기록: ' + seen.filter((s) => !/^\s*explain/i.test(s.sql)).map((s) => s.sql.replace(/\s+/g, ' ').slice(0, 90)).join(' || '));
        problems.push(label + ' (문장 없음)'); return;
    }
    for (const h of hits.slice(-2)) {
        const rows = await raw('explain ' + h.sql, h.bindings);
        check(label, rows.map((r) => ({ table: r.table, type: r.type, key: r.key })), tables, goodKeys, noIndexScan);
    }
}

(async () => {
    const t0 = Date.now();
    await p((cb) => db.connect((rsc) => cb(rsc === '1' ? null : new Error('connect ' + rsc))));
    conn = await p((cb) => db.getConnection((code, c) => cb(code === '200' ? null : new Error('getConnection ' + code), c)));
    const which = (await raw('select database() as d'))[0].d;
    console.log('DB ' + which + ' (' + DB_NAME + ')');
    const sql = require(path.join(ROOT, 'mobius', 'sql_action'));
    has032 = Number((await raw("select count(*) as n from information_schema.tables where table_schema = database() and table_name in ('trash', 'trash_cnt')"))[0].n) === 2;
    if (!has032) { console.log('    휴지통 표(032)가 아직 없다 — 재기동이 만든다(autoApply). 그 표를 읽는 조건은 빼고 본다'); }

    // 실제 표본 — 자식이 가장 많은 AE 하나, 그 아래 CIN 이 있는 컨테이너 하나, 구독 하나. 휴지통에 든 것(`~번호…`)은 고르지 않는다
    const ae = (await raw("select l.ri from lookup l where l.ty = 2 and substr(l.ri, 1, 1) <> '~' order by (select count(*) from lookup c where c.pi = l.ri) desc limit 1"))[0];
    const cnt = (await raw('select pi from lookup where ty = 4 and pi like ? limit 1', [ae.ri + '/%']))[0];
    const sub = (await raw("select pi from sub where substr(ri, 1, 1) <> '~' limit 1"))[0];
    console.log('표본 AE ' + ae.ri + ' · 컨테이너 ' + (cnt ? cnt.pi : '-') + ' · 구독 부모 ' + (sub ? sub.pi : '-'));

    seen.length = 0;
    await p((cb) => sql.select_resource_from_url(conn, ae.ri, null, cb));
    await explainMatching(/from `lookup` where `ri` = \?/, '구조 주소 (ri)', ['lookup']);

    const sri = (await raw('select sri from lookup where ri = ?', [ae.ri]))[0].sri;
    seen.length = 0;
    await p((cb) => sql.select_resource_from_url(conn, null, sri, cb));
    await explainMatching(/from `lookup` where `sri` = \?/, '비구조 주소 (sri)', ['lookup']);

    if (cnt) {
        const parent = (await raw('select * from lookup where ri = ?', [cnt.pi]))[0];
        seen.length = 0;
        const latest = []; await p((cb) => sql.select_latest_resource(conn, parent, 0, latest, (code) => cb(code === '200' ? null : new Error(code))));
        await explainMatching(/from `lookup`.*order by/i, 'la (최신 CIN)', ['lookup']);

        // 한도 밖 cin 의 경계(mobius/cin_window.js) — 양쪽 끝에서 n 건씩, 열쇠(after)로 쪽을 넘긴다. 읽기만 한다.
        // (pi, ty, ct) 인덱스를 정렬 없이 타야 한다. filesort 면 그 컨테이너의 cin 을 전부 읽는다 — 넘은 컨테이너의
        // 조회마다 O(n) 이라 BAD 로 본다.
        // 표본은 저장된 cni 가 가장 큰 컨테이너다(cnt 표만 읽는다). PK 가 (pi, ri, ty) 라 idx_lookup_ty 는 속으로
        // (ty, pi, ri) 이고, cin 이 한두 건인 컨테이너에서는 옵티마이저가 그것(ref ty·pi + filesort)을 골라도 비용이
        // 같다 — 개발 DB 의 cin 1건짜리 표본에서 그렇게 나왔고, 같은 DB 의 166 · 860건 컨테이너는 (pi, ty, ct) 를 탔다.
        // 비용이 갈리는 것은 큰 컨테이너다.
        const bigc = (await raw("select ri, cni from cnt where substr(ri, 1, 1) <> '~' order by cni desc limit 1"))[0];
        const epi = bigc ? bigc.ri : cnt.pi;
        console.log('    경계 표본 컨테이너 ' + epi + ' (저장 cni ' + (bigc ? bigc.cni : '-') + ')');
        const edge_plan = async (label, re) => {
            const h = seen.filter((s) => re.test(s.sql)).pop();
            const plan = h ? await raw('explain ' + h.sql, h.bindings) : [];
            const lk = plan.find((r) => r.table === 'lookup');
            const bad = !lk || lk.type === 'ALL' || String(lk.key) !== 'idx_lookup_pi_ty_ct' || /filesort/i.test(String(lk.Extra));
            console.log((bad ? 'BAD ' : 'ok  ') + '  ' + label.padEnd(34) +
                plan.map((r) => r.table + ':' + r.type + '/' + (r.key || '-') + (/filesort/i.test(String(r.Extra)) ? '+filesort' : '')).join('  '));
            if (bad) { problems.push(label); }
        };
        const newest = (await raw("select ri, ct from lookup where pi = ? and ty = 4 order by ct desc, ri desc limit 1", [epi]))[0];
        seen.length = 0;
        await p((cb) => sql.select_cin_side(conn, epi, 'asc', null, 2, cb));
        await edge_plan('숨김 경계 (오래된 쪽)', /from `lookup` where/);
        seen.length = 0;
        await p((cb) => sql.select_cin_side(conn, epi, 'desc', newest ? { ct: newest.ct, ri: newest.ri } : null, 2, cb));
        await edge_plan('숨김 경계 (새 쪽, 열쇠 다음 쪽)', /from `lookup` where/);

        // 컨테이너를 만들 때마다 그 경로의 가장 새 cin 을 본다(trash.hide_old_cins) — 지운 것을 같은 이름으로 다시 만들면 옛 cin 이
        // 수십만 건 남아 있을 수 있다. 한 칸만 읽어야 한다.
        seen.length = 0;
        await p((cb) => sql.select_cin_side(conn, epi, 'desc', null, 1, cb));
        await edge_plan('컨테이너 만들기: 가장 새 옛 cin', /from `lookup` where/);

        // 휴지통으로 옮기기 전에 자손을 찾는 두 문장(select_subtree) — cin 을 읽지 않아야 한다. 함수가 행을 잠그므로 아무 문장도
        // 보내지 않는다(answer). 맨 위만 있다고 답해 두 문장의 모양을 얻는다.
        seen.length = 0;
        let roots = 0;
        answer = (s) => (/^\s*explain/i.test(s) ? undefined : (/for update\s*$/i.test(s) && !roots++ ? [{ ri: epi, pi: ae.ri, ty: 3, sri: 'x' }] : []));
        await p((cb) => sql.select_subtree(conn, epi, cb));
        answer = null;
        await explainMatching(/from lookup l.*`l`\.`pi` in/, '휴지통: 자식 찾기 (cin 뺌)', ['l'], ['idx_lookup_pi_notcin'], true);
        await explainMatching(/from lookup l.*`l`\.`ty` in/, '휴지통: cin 아래의 행', ['l'], ['idx_lookup_ty'], true);

        // 정리가 지우기 전에 경계를 한 문장으로 다시 보는 질의 — 경계 이하를 센다. 실제 경계로 돌리면 그만큼 읽으므로
        // 맞는 행이 없는 경계로 문장 모양만 얻어 EXPLAIN 한다.
        seen.length = 0;
        const W0 = { ct: '00000000T000000', ri: '' };
        await p((cb) => sql.select_cin_upto_stats(conn, epi, W0, cb));
        const sh = seen.filter((s) => /from `cnt`/.test(s.sql)).pop();
        if (sh) {
            const sp = await raw('explain ' + sh.sql, sh.bindings);
            check('숨김 경계 확인 (한 문장)', sp.map((r) => ({ table: r.table, type: r.type, key: r.key })), ['cnt', 'lookup'],
                ['PRIMARY', 'idx_lookup_pi_ty_ct']);
        } else { console.log('??  숨김 경계 확인 — 기록된 문장이 없다'); problems.push('숨김 경계 확인 (문장 없음)'); }

        // 정리가 지울 행을 고르는 질의 — 두 단계 모두 경계 이하를 오래된 것부터 한 조각 읽고(select_cin_upto) ri 로 한 건씩
        // 지운다(2026-12-24 — 범위 DELETE 한 문장은 같은 초 생성과 교착해 쓰지 않는다, mobius/cin_window.js 의 take).
        // 경계는 그 컨테이너의 가장 새 cin 이다 — 운영에서 경계 이하에 행이 많을 때의 계획을 본다(맞는 행이 없는 경계는
        // 옵티마이저가 범위가 비었다고 보고 다른 계획을 고를 수 있다). 문장은 DB 에 보내지 않고(inject) 모양만 얻어 EXPLAIN 한다.
        // (pi, ty, ct) 를 정렬 없이 타야 한다 — filesort 면 컨테이너의 자식을 전부 읽는다.
        seen.length = 0;
        inject = { re: /from `lookup` where/, rows: [] };
        await p((cb) => sql.select_cin_upto(conn, epi, newest ? { ct: newest.ct, ri: newest.ri } : W0, 10, cb));
        inject = null;
        await edge_plan('숨긴 cin 정리 고르기 (경계 = 가장 새 cin)', /from `lookup` where/);

        // 고른 행 가운데 cin 행이 있는 것(select_cin_ri_in) — 한 조각(10건)의 ri 로 cin 의 ri 유일 인덱스를 찾아야 한다.
        // 카운터와 hn · hb 를 cin 행 단위로 내리려고 정리가 조각마다 묻는다. ri 는 그 컨테이너의 오래된 cin 열 건(읽기 —
        // 위 경계 질의와 같은 인덱스)이고, 문장은 DB 에 보내지 않고(inject) 모양만 얻어 EXPLAIN 한다.
        {
            const oldest = await p((cb) => sql.select_cin_side(conn, epi, 'asc', null, 10, cb));
            const ris = (oldest || []).map((r) => r.ri);
            seen.length = 0;
            inject = { re: /from `cin` where `ri` in/, rows: [] };
            await p((cb) => sql.select_cin_ri_in(conn, ris.length ? ris : [epi + '/none'], cb));
            inject = null;
            const ch = seen.filter((s) => /from `cin` where `ri` in/.test(s.sql)).pop();
            if (ch) {
                const cp = await raw('explain ' + ch.sql, ch.bindings);
                check('숨긴 cin 정리: cin 행 가리기 (' + ris.length + '건)', cp.map((r) => ({ table: r.table, type: r.type, key: r.key })),
                    ['cin'], ['ri_UNIQUE', 'PRIMARY'], true);
            } else { console.log('??  숨긴 cin 정리: cin 행 가리기 — 기록된 문장이 없다'); problems.push('cin 행 가리기 (문장 없음)'); }
        }

        // 사용자 화면의 조회(mobius/manage/routes_read.js) — 자식 목록과 cin 목록의 열쇠 쪽 나누기. 둘 다 (pi, ty, ct) 인덱스를
        // 정렬 없이 타야 한다(filesort 면 컨테이너의 자식을 전부 읽는다). 표본은 위와 같은 가장 큰 컨테이너다.
        seen.length = 0;
        await p((cb) => sql.select_children_page(conn, epi, { limit: 50 }, cb));
        await edge_plan('사용자 화면: 자식 목록 (첫 쪽)', /from `lookup` where `pi` = \?/);
        seen.length = 0;
        await p((cb) => sql.select_children_page(conn, epi, { after: [3, '20000101T000000', epi + '/'], limit: 50 }, cb));
        await edge_plan('사용자 화면: 자식 목록 (열쇠 다음 쪽)', /from `lookup` where `pi` = \?/);
        seen.length = 0;
        await p((cb) => sql.select_cin_page(conn, epi, { limit: 50 }, cb));
        await edge_plan('사용자 화면: cin 목록 (첫 쪽)', /from `lookup` where `pi` = \?/);
        seen.length = 0;
        await p((cb) => sql.select_cin_page(conn, epi, { before: newest ? [newest.ct, newest.ri] : ['99991231T235959', '~'], upto: ['00000000T000000', ''], limit: 50 }, cb));
        await edge_plan('사용자 화면: cin 목록 (경계 · 열쇠)', /from `lookup` where `pi` = \?/);

        // 정합·스윕의 실측 — 실제 컨테이너로 돌리면 자식 전부를 센다(운영에서 무거울 수 있다). 없는 ri 로 한 번 돌려
        // 문장 모양만 얻고, 바인딩을 가장 큰 컨테이너로 바꿔 EXPLAIN 한다. 모든 컨테이너가 지나는 문장 하나다(cnt 와 cin 만).
        {
            const label = '카운터 실측 (026)';
            seen.length = 0;
            await p((cb) => sql.measure_cnt_counters(conn, '/explain-check/none', 0, cb));
            const mh = seen.filter((s) => /from `cnt`/.test(s.sql)).pop();
            if (mh) {
                const mp = await raw('explain ' + mh.sql, mh.bindings.map((b) => (b === '/explain-check/none' ? epi : b)));
                check(label, mp.map((r) => ({ table: r.table, type: r.type, key: r.key })), ['cnt', 'cin'],
                    ['PRIMARY', 'cin_ri_idx']);
                const cn = mp.filter((r) => r.table === 'cin' && r.key !== 'cin_ri_idx');
                if (cn.length) { console.log('BAD   ' + label + ' — 커버링 인덱스를 타지 않는다'); problems.push(label); }
            } else { console.log('??  ' + label + ' — 기록된 문장이 없다'); problems.push(label + ' (문장 없음)'); }
        }

        // 숨김 경계(cnt_hide, 031 — mobius/cin_window.js). 컨테이너 조회 · cin 대상 조회 · /ol · 경계를 세우는 갱신 · 삭제가 카운터와
        // 함께 읽고(select_cni_parent — cnt_hide LEFT JOIN), la 와 스윕 1단계는 cnt_hide 를 ri 로 읽고(select_cnt_hide_in), 스윕은 경계가
        // 있는 컨테이너를 고른다(select_hide_containers). cnt · lookup 은 ri 로 한 행씩(PRIMARY · ri_UNIQUE)이어야 한다.
        // cnt_hide 는 경계가 있는 동안만 행이 있어 운영에서는 보통 비었거나 몇 행이다 — 그때 옵티마이저가 통째로 읽거나(ALL) 해시
        // 조인을 고르는 것은 맞다(로컬 8.0 실측 0 · 1행은 ALL, 10행부터 eq_ref). 그래서 cnt_hide 만 ALL 을 허용하고, 인덱스를 탄다면
        // PRIMARY 인지만 본다. cnt · lookup 기준은 늦추지 않는다.
        // 031 은 autoApply 라 재기동이 표를 만든다 — 이 도구는 재기동 전에 돌므로 표가 아직 없으면 그 셋은 판정하지 않고 알린다.
        // 컨테이너 lookup 행 잠금(lock_lookup_row — freeze 와 스윕 조각이 트랜잭션 처음에 건다)은 FOR UPDATE 다. 운영에서 잠그지
        // 않도록 그 문장은 DB 에 보내지 않고(inject) 모양만 얻어, FOR UPDATE 를 뗀 같은 select 를 EXPLAIN 한다.
        {
            const KEYS = ['PRIMARY', 'ri_UNIQUE'];
            const hide_check = (label, plan) => {
                const bad = plan.filter((r) => r.type !== null && (r.table === 'cnt_hide'
                    ? (r.type !== 'ALL' && String(r.key) !== 'PRIMARY')
                    : ((r.table === 'cnt' || r.table === 'lookup') && (r.type === 'ALL' || r.type === 'index' || KEYS.indexOf(String(r.key)) < 0))));
                console.log((bad.length ? 'BAD ' : 'ok  ') + '  ' + label.padEnd(34) +
                    (plan.length ? plan.map((r) => r.table + ':' + r.type + '/' + (r.key || '-')).join('  ') : '(계획 없음)'));
                if (bad.length) { problems.push(label); }
            };
            const explain_seen = async (label, re) => {
                const h = seen.filter((s) => !/^\s*explain/i.test(s.sql) && re.test(s.sql)).pop();
                if (!h) { console.log('??  ' + label + ' — 기록된 문장이 없다'); problems.push(label + ' (문장 없음)'); return; }
                hide_check(label, (await raw('explain ' + h.sql, h.bindings)).map((r) => ({ table: r.table, type: r.type, key: r.key })));
            };

            seen.length = 0;
            inject = { re: /\sfor update\s*$/i, rows: [] };
            await p((cb) => sql.lock_lookup_row(conn, epi, cb));
            inject = null;
            const lh = seen.filter((s) => /\sfor update\s*$/i.test(s.sql)).pop();
            if (lh) {
                const plain = lh.sql.replace(/\s+for update\s*$/i, '');
                hide_check('컨테이너 행 잠금 (FOR UPDATE 뗌)', (await raw('explain ' + plain, lh.bindings)).map((r) => ({ table: r.table, type: r.type, key: r.key })));
            } else { console.log('??  컨테이너 행 잠금 — FOR UPDATE 문장이 기록되지 않았다'); problems.push('컨테이너 행 잠금 (문장 없음)'); }

            const has031 = Number((await raw("select count(*) as n from information_schema.tables where table_schema = database() and table_name = 'cnt_hide'"))[0].n) > 0;
            if (has031) {
                const hn = Number((await raw('select count(*) as n from cnt_hide'))[0].n);
                console.log('    cnt_hide ' + hn + '행');
                seen.length = 0;
                await p((cb) => sql.select_cni_parent(conn, epi, cb));
                await explain_seen('숨김 경계: 카운터와 b (컨테이너)', /from `cnt` inner join `lookup`.*left join `cnt_hide`/);
                seen.length = 0;
                await p((cb) => sql.select_cnt_hide_in(conn, [epi], cb));
                await explain_seen('숨김 경계: b 읽기 (ri)', /from `cnt_hide` where `ri` in/);
                seen.length = 0;
                await p((cb) => sql.select_hide_containers(conn, cb));
                await explain_seen('스윕 — 경계 있는 컨테이너', /from `cnt_hide` inner join `cnt`/);
            } else {
                console.log('--  ' + '숨김 경계 (cnt_hide)'.padEnd(34) + '031 이 아직 없다 — 재기동이 만든다(autoApply). 세 질의를 판정하지 않는다');
            }
        }

        seen.length = 0;
        const found = {};
        await p((cb) => sql.search_lookup(conn, cnt.pi, { fu: '1', ty: '4', lim: 20 }, 20, [cnt.pi], 0, found, 0, '0', '2026-01-02 00:00:00', 0, (code) => cb(code === '200' ? null : new Error(code))));
        // 자식 질의는 raw 문장이다(force index 가 붙는다) — `from lookup r`
        await explainMatching(/from lookup r\b/i, 'discovery 자식 (ty=4, lim 20)', ['lookup', 'r']);
    }

    seen.length = 0;
    const found2 = {};
    await p((cb) => sql.search_lookup(conn, ae.ri, { fu: '1', ty: '3', lim: 50 }, 50, [ae.ri], 0, found2, 0, '0', '2026-01-02 00:00:00', 0, (code) => cb(code === '200' ? null : new Error(code))));
    await explainMatching(/with recursive skel/i, 'discovery 골격 (AE 아래, 재귀 CTE)', ['lookup', 'l', 'r']);
    console.log('  골격 검색 결과 ' + Object.keys(found2).length + '건');

    // CSEBase 전체에서 찾기 — 부모를 제한하지 않아 휴지통의 행을 값으로 거른다(substr). 그 조건이 계획을 바꾸면 안 된다.
    const rootri = '/' + global.usecsebase;
    seen.length = 0;
    await p((cb) => sql.search_lookup(conn, rootri, { fu: '1', ty: '3', lim: 50 }, 50, [rootri], 0, {}, 0, '0', '2026-01-02 00:00:00', 0, (code) => cb(code === '200' ? null : new Error(code))));
    await explainMatching(/from lookup r\b/i, 'discovery 전체 (ty=3, lim 50)', ['r', 'lookup'], ['idx_lookup_ty'], true);

    // "이 시각 뒤에 생긴 cin"(ty=4 & cra) — 재귀 대신 컨테이너마다 가장 새 cin 한 건만 본다(build_new_cin_parents_sql).
    // 맞는 것이 없는 시각으로 돌려 부모만 찾는다. 안쪽에 filesort 가 붙으면 컨테이너마다 cin 을 전부 읽으므로 BAD.
    seen.length = 0;
    await p((cb) => sql.search_lookup(conn, ae.ri, { fu: '1', ty: '4', cra: '20991231T000000', lim: 20 }, 20, [ae.ri], 0, {}, 0, '0', '', 0, (code) => cb(code === '200' ? null : new Error(code))));
    const nh = seen.filter((s) => / as sk_pi from lookup l\b/i.test(s.sql)).pop();
    const np = nh ? await raw('explain ' + nh.sql, nh.bindings) : [];
    const nl = np.find((r) => r.table === 'l'), nc = np.find((r) => r.table === 'c');
    // 맞는 컨테이너가 없는 AE 면 표 이름 없이 no matching row 로 나온다 — 판정할 계획이 없다
    const nbad = !nh || (np.some((r) => r.table) && (!nl || nl.key !== 'idx_lookup_ty' || nl.type !== 'range' ||
        !nc || nc.key !== 'idx_lookup_pi_ty_ct' || /filesort/i.test(String(nc.Extra))));
    console.log((nbad ? 'BAD ' : 'ok  ') + '  ' + 'discovery 새 cin 의 부모 (ty=4, cra)'.padEnd(34) +
        np.map((r) => r.table + ':' + r.type + '/' + (r.key || '-') + (/filesort/i.test(String(r.Extra)) ? '+filesort' : '')).join('  '));
    if (nbad) { problems.push('discovery 새 cin 의 부모 (ty=4, cra)'); }

    if (sub) {
        seen.length = 0;
        await p((cb) => sql.select_subs_by_pi(conn, sub.pi, cb));
        await explainMatching(/from `sub` where `pi` = \?/, '구독 조회 (pi)', ['sub']);
    }

    seen.length = 0;
    await p((cb) => sql.select_acp_in(conn, ['/Mobius/none'], cb));
    await explainMatching(/from `acp` where `ri` in/, 'ACP IN 조회', ['acp']);

    // 보존 스윕이 한도를 넘긴 컨테이너를 찾는 질의 — 10초마다 돈다. 함수 인덱스(027)로 넘은 것만 읽어야 한다.
    // 027 은 손으로 적용하므로 아직 없으면 판정하지 않고 알리기만 한다(그때는 cnt 를 전수로 읽는다 — 답은 같다).
    const has027 = Number((await raw("select count(*) as n from information_schema.statistics where table_schema = database() and table_name = 'cnt' and index_name = 'idx_cnt_over_limit'"))[0].n) > 0;
    seen.length = 0;
    await p((cb) => sql.select_over_limit(conn, 100, cb));
    if (has027) {
        await explainMatching(/from `cnt` inner join `lookup`/, '스윕 — 한도를 넘긴 컨테이너', ['cnt'], ['idx_cnt_over_limit']);
    } else {
        console.log('--  ' + '스윕 — 한도를 넘긴 컨테이너'.padEnd(34) + '027 이 아직 없다 — cnt 를 전수로 읽는다. node tools/migrate.js --apply mysql --only 027-cnt-over-limit-index');
    }

    // 비울 때가 지난 휴지통 항목 — 주기 작업이 1분마다 묻는다. 항목 표는 작아 통째로 읽어도 된다(ALL 을 허용한다).
    if (has032) {
        seen.length = 0;
        await p((cb) => sql.select_due_trash(conn, '00000000T000000', 100, cb));
        await explainMatching(/from `trash` where/, '휴지통: 비울 항목', []);
    }

    // 관리 콘솔 고아 탐지의 둘째 단계 — lookup 에만 남은 CIN 을 ri 키셋으로 훑는다
    // (ri > ? · order by ri · limit 1000, ty 는 JS 에서 거른다). ty 를 SQL 에 두었을 때는
    // 로컬에서도 idx_lookup_ty 를 골랐다(2026-09-07) — 배포에서는 ty=4 가 표의 99% 라 조각
    // (기본 40개)마다 수천만 행 정렬이다. ri 인덱스(PRIMARY·ri_UNIQUE)가 아니면 BAD.
    // 표본은 첫 1,000행만 읽는다(scanCap). 콘솔 2판 최종 리뷰 I-1.
    // 작은 표(로컬 1,944행)에서는 옵티마이저가 정당하게 ALL 을 고른다(limit 1000 이 표의 절반) —
    // 그건 결함이 아니라 규모다. 추정 행수(information_schema, 즉시)가 10만 미만이면 계획만 찍고
    // 판정하지 않는다. 이 검사가 뜻을 갖는 곳은 배포 DB 다.
    const est = (await raw("select table_rows as n from information_schema.tables where table_schema = database() and table_name = 'lookup'"))[0];
    const big = est && Number(est.n) >= 100000;
    seen.length = 0;
    await p((cb) => sql.select_lookup_only_cin_page(conn, { limit: 1, scanCap: 1000 }, cb));
    if (big) {
        await explainMatching(/from `lookup` where `ri` > \? order by `ri`/, 'lookup 전용 CIN 조각 (ri 키셋)', ['lookup'], ['PRIMARY', 'ri_UNIQUE']);
    } else {
        const h = seen.find((s) => /from `lookup` where `ri` > \? order by `ri`/.test(s.sql));
        const rows = h ? await raw('explain ' + h.sql, h.bindings) : [];
        console.log('--  ' + 'lookup 전용 CIN 조각 (ri 키셋)'.padEnd(34) + rows.map((r) => r.table + ':' + r.type + '/' + (r.key || '-')).join('  ') +
                    '   (lookup 추정 ' + (est ? est.n : '?') + '행 — 10만 미만이라 판정하지 않는다)');
    }

    // 관리 콘솔(관리 프로세스, mobius/manage/)의 lookup · 타입 표 질의 — 소유 확인 · AE 목록 · ACP 붙이기 전 생성자 점검.
    // 콘솔 표(030)는 계정 · 연결 · 기록만 담는 작은 표이고 운영에 아직 없을 수 있어 보지 않는다. 모두 읽기다.
    {
        const RI_KEYS = ['PRIMARY', 'ri_UNIQUE', 'resourceid_UNIQUE', 'path_UNIQUE'];
        const tableRows = async (t) => {
            const r = (await raw('select table_rows as n from information_schema.tables where table_schema = database() and table_name = ?', [t]))[0];
            return r ? Number(r.n) : 0;
        };
        // 소유 확인은 대상의 조상(`/` 마다 자른 접두)을 ri 로 한 번에 읽는다 — lookup 의 PK 가 (pi, ri, ty) 라 ri_UNIQUE 를 타야 한다
        const leaf = cnt ? (await raw('select ri from lookup where pi = ? limit 1', [cnt.pi]))[0] : null;
        seen.length = 0;
        await p((cb) => sql.select_ancestor_rows(conn, leaf ? leaf.ri : ae.ri, cb));
        await explainMatching(/from `lookup` where `ri` in/, '콘솔: 소유 확인 (조상 행)', ['lookup'], ['ri_UNIQUE'], true);
        seen.length = 0;
        await p((cb) => sql.select_ae_rows_by_aei(conn, [sri], cb));
        await explainMatching(/from `lookup` where `ty` = \? and `sri` in/, '콘솔: AE 행 (aei)', ['lookup'],
            ['idx_lookup_sri_unique', 'idx_lookup_sri'], true);
        seen.length = 0;
        await p((cb) => sql.select_all_ae_rows(conn, cb));
        await explainMatching(/from `lookup` where `ty` = \? and substr/, '콘솔: AE 전체 (관리자 목록)', ['lookup'], ['idx_lookup_ty'], true);

        // 생성자 점검(select_creators_under) — 침입자 뿌리(이름에 빗금이 든 형제) 한 질의와 타입 표마다 ri 범위 집계 하나.
        // 뿌리 질의는 `pi in (대상의 앞 경로들) and ri 범위` 다. (pi, ri) 로 읽으면 몇 행이지만, ri 범위(ri_UNIQUE)로 읽으면
        // 대상의 자손 전부(cin 포함)를 훑는다 — 자손이 적으면 옵티마이저가 그쪽을 골라도 맞다(로컬 개발 DB 에서 그랬다).
        // 그래서 인덱스 이름이 아니라 **추정 행 수**로 본다(1,000 넘으면 BAD). 표본은 가장 큰 AE 와 저장 cni 가 가장 큰 컨테이너다.
        // 뿌리가 있는 모양은 운영에 없으므로 가짜 뿌리를 주입해 문장만 얻는다(그 뿌리는 없는 ri 다).
        // 타입 표가 1,000행 미만이면 옵티마이저가 정당하게 ALL 을 고를 수 있어 계획만 찍는다.
        const creators = async (label, target, fakeRoot) => {
            seen.length = 0;
            if (fakeRoot) { inject = { re: /from `lookup` where `pi` in/, rows: [{ ri: fakeRoot }] }; }
            await p((cb) => sql.select_creators_under(conn, target, cb));
            inject = null;
            const lh = seen.filter((s) => /from `lookup` where `pi` in/.test(s.sql)).pop();
            if (!fakeRoot) {
                if (lh) {
                    const lp = await raw('explain ' + lh.sql, lh.bindings);
                    const lbad = lp.some((r) => r.table === 'lookup' && (r.type === 'ALL' || r.type === 'index' || Number(r.rows) > 1000));
                    console.log((lbad ? 'BAD ' : 'ok  ') + '  ' + (label + ' — 침입자 뿌리').padEnd(34) +
                        lp.map((r) => r.table + ':' + r.type + '/' + (r.key || '-') + ' ~' + r.rows + '행').join('  '));
                    if (lbad) { problems.push(label + ' — 침입자 뿌리'); }
                } else { console.log('??  ' + label + ' — 침입자 뿌리 문장이 없다'); problems.push(label + ' 침입자 뿌리 (문장 없음)'); }
            }
            for (const t of sql.CREATOR_TABLES) {
                const h = seen.filter((s) => new RegExp('from `' + t + '` where `ri` > \\?').test(s.sql)).pop();
                if (!h) { console.log('??  ' + label + ' — ' + t + ' 문장이 없다'); problems.push(label + ' ' + t + ' (문장 없음)'); continue; }
                if (fakeRoot && !/ and not \(/.test(h.sql)) { console.log('??  ' + label + ' — ' + t + ' 에 뿌리 조건이 없다'); problems.push(label + ' ' + t + ' (뿌리 조건 없음)'); continue; }
                const pl = (await raw('explain ' + h.sql, h.bindings)).map((r) => ({ table: r.table, type: r.type, key: r.key }));
                const n = await tableRows(t);
                if (n < 1000) {
                    console.log('--  ' + ('  ' + label + ' — ' + t).padEnd(36) + pl.map((r) => r.table + ':' + r.type + '/' + (r.key || '-')).join('  ') +
                        '   (추정 ' + n + '행 — 판정하지 않는다)');
                    continue;
                }
                check(label + ' — ' + t, pl, [t], RI_KEYS, true);
            }
        };
        await creators('콘솔: 생성자 점검 (AE)', ae.ri);
        const bigcnt = (await raw("select ri from cnt where substr(ri, 1, 1) <> '~' order by cni desc limit 1"))[0];
        if (bigcnt) { await creators('콘솔: 생성자 점검 (큰 컨테이너)', bigcnt.ri); }
        await creators('콘솔: 생성자 점검 (뿌리 있음)', ae.ri, ae.ri + '/explain-check-root');
        seen.length = 0;
        await p((cb) => sql.select_cnt_cr(conn, cnt ? cnt.pi : ae.ri, cb));
        await explainMatching(/from `cnt` where `ri` = \?/, '콘솔: 컨테이너 생성자', ['cnt'], RI_KEYS, true);

        // 만료 목록과 오래 쓰지 않은 리소스 찾기(2026-12-30) — 넷은 idx_lookup_ty 로 cin 이 아닌 행만 읽어야 한다. 컨테이너의
        // 마지막 cin 은 (pi, ty, ct) 를 거꾸로 한 칸이다 — filesort 면 컨테이너마다 cin 을 전부 읽는다.
        // 앞의 넷은 cin 이 표의 대부분일 때만 뜻이 있다. 작은 표에서는 옵티마이저가 ALL 을 골라도 맞아 판정하지 않는다.
        const by_type = async (label, re, call) => {
            seen.length = 0;
            await p(call);
            if (big) { return explainMatching(re, label, ['lookup'], ['idx_lookup_ty', 'idx_lookup_pi_notcin'], true); }
            const h = seen.filter((s) => re.test(s.sql)).pop();
            const rows = h ? await raw('explain ' + h.sql, h.bindings) : [];
            console.log('--  ' + label.padEnd(34) + rows.map((r) => r.table + ':' + r.type + '/' + (r.key || '-')).join('  ') + '   (표가 작아 판정하지 않는다)');
        };
        await by_type('콘솔: 만료 목록 (cin 뺌)', /from `lookup` where `et` < \?/, (cb) => sql.select_expired_page(conn, '20000101T000000', { limit: 50 }, cb));
        await by_type('콘솔: 만료 집계 (cin 뺌)', /group by `ty`/, (cb) => sql.count_expired_by_type(conn, '20000101T000000', cb));
        await by_type('콘솔: 컨테이너 ri 전부', /select `ri` from `lookup` where `ty` = \?/, (cb) => sql.select_container_ris(conn, cb));
        await by_type('콘솔: cin · 컨테이너가 아닌 행', /from `lookup` where `ty` in/, (cb) => sql.select_non_cin_rows(conn, cb));
        if (bigcnt) {
            seen.length = 0;
            await p((cb) => sql.select_containers_last_cin(conn, [bigcnt.ri], cb));
            const h = seen.filter((s) => /from `lookup` as `p`/.test(s.sql)).pop();
            const plan = h ? await raw('explain ' + h.sql, h.bindings) : [];
            const pp = plan.find((r) => r.table === 'p'), pc = plan.find((r) => r.table === 'c');
            const bad = !pp || pp.type === 'ALL' || pp.type === 'index' || !pc || pc.key !== 'idx_lookup_pi_ty_ct' || /filesort/i.test(String(pc.Extra));
            console.log((bad ? 'BAD ' : 'ok  ') + '  ' + '콘솔: 컨테이너의 마지막 cin'.padEnd(34) +
                plan.map((r) => r.table + ':' + r.type + '/' + (r.key || '-') + (/filesort/i.test(String(r.Extra)) ? '+filesort' : '')).join('  '));
            if (bad) { problems.push('콘솔: 컨테이너의 마지막 cin'); }
        }
    }

    console.log((problems.length ? 'FAILED ' + problems.length + '건: ' + problems.join(', ') : 'ALL OK') + ' (' + (Date.now() - t0) + 'ms)');
    try { db.release(conn); } catch (e) { /* */ }
    adapter.end(() => process.exit(problems.length ? 1 : 0));
})().catch((e) => { console.error('ERR ' + (e && e.message)); try { db.release(conn); } catch (x) { /* */ } adapter.end(() => process.exit(2)); });
