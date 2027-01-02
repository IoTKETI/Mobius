'use strict';
// 워커 경로의 카운터 갱신은 상대 증분이다 (요청 흐름 남은 일 §7.4 — CLAUDE.md 의 불변식인데 시험이 없었다).
//
// 워커가 24개다. CIN 을 만들거나 지운 워커가 `cni = cni + 1` 이 아니라 `cni = <읽은 값 + 1>`
// 로 덮어쓰면, 같은 컨테이너에 동시에 쓴 다른 워커의 증분이 사라진다. 절대값 덮어쓰기는
// 경쟁자가 없는 **주기 작업 단독** 경로(보존 정책 스윕 · 카운터 정합)에서만 허용된다.
//
// 이 시험은 sql_action.js 에서 cni/cbs 를 절대값으로 쓰는 문장을 전부 찾아, 그 소속 함수가
// 주기 작업 전용 목록 안인지 본다. 워커 경로 둘 가운데 update_parent_counters 는 raw('cni + 1') 꼴,
// update_parent_by_delete 는 0 바닥의 상대 감산(decrement_cnt_counters)이어야 한다. 주기 작업 전용 함수가 워커 경로에서
// 불리지 않는지(호출부의 소속)도 본다.

const test = require('node:test');
const assert = require('node:assert');
const sources = require('./lib/sources');

// sql_action 은 영역별 파일로 나뉘었다(2026-12-23) — 모두 이어서 본다. owner 는 마지막으로 지나온 정의라 다음
// 파일의 머리 줄도 앞 파일의 마지막 함수로 보지만, 머리에는 require 줄뿐이라 아래 검사에 걸리는 것이 없다.
const SQL_FILES = require('./lib/sql_source').files();
const SQL = SQL_FILES.map((f) => sources.code(f)).join('\n');
const LINES = SQL.split('\n');

// 줄 번호 → 그 줄을 감싸는 함수 이름 (마지막으로 지나온 정의)
function owner(lineNo) {
    let f = '(top)';
    for (let i = 0; i < lineNo; i++) {
        const m = /^(?:exports\.([A-Za-z_]+)\s*=\s*function|function ([A-Za-z_]+)\s*\()/.exec(LINES[i]);
        if (m) { f = m[1] || m[2]; }
    }
    return f;
}
function linesMatching(re) {
    const out = [];
    LINES.forEach((l, i) => { if (re.test(l)) { out.push(i + 1); } });
    return out;
}

// 절대값으로 cni/cbs 를 쓰는 곳 — 주기 작업 단독 경로만
const MASTER_ONLY = ['delete_oldest', 'update_cnt_cni', 'reconcile_cnt_counters'];
// 휴지통에서 되돌린 컨테이너를 비우는 것 — 그 트랜잭션이 방금 그 경로로 옮긴 행이라, 커밋할 때까지 아무도 그 행에 더할 수 없다
const HELD_ROW = ['zero_cnt_counters'];

test('cni/cbs 절대값 덮어쓰기는 주기 작업 전용 함수 안에만 있다', () => {
    const abs = linesMatching(/\.update\(\s*\{\s*cni\s*:/).map((n) => ({ line: n, fn: owner(n) }));
    // 둘이다 — delete_oldest 의 드리프트 보정(트리거 없을 때)과 정합의 update_cnt_cni. 정리 뒤의 절대값 대입은
    // 2026-12-18 에 없어졌다(mobius/cin_window.js 의 purge 가 지운 만큼 상대로 내린다 — 워커도 부르므로).
    assert.ok(abs.length >= 2, '절대값 갱신을 ' + abs.length + '곳만 찾았다 — 정규식이 낡았다');
    const outside = abs.filter((a) => MASTER_ONLY.concat(HELD_ROW).indexOf(a.fn) < 0);
    assert.deepStrictEqual(outside, [], '워커가 부를 수 있는 함수에서 카운터를 덮어쓴다 — 동시 증분이 사라진다');
});

test('그 행을 쥔 트랜잭션 밖에서는 0 으로 쓰지 않는다 — 부르는 곳은 되돌리기 하나다', () => {
    const calls = sources.grep(/\bzero_cnt_counters\(/, { scope: 'core', allow: ['mobius/trash.js'] });
    assert.deepStrictEqual(calls, []);
    const at = sources.code('mobius/trash.js');
    assert.strictEqual(at.split('zero_cnt_counters(').length, 2);
    assert.match(at, /db_sql\.zero_cnt_counters\(t, ri,/, '트랜잭션의 커넥션으로 부르지 않는다');
});

// exports 정의 하나의 몸통(다음 exports 정의 전까지)
function bodyOf(fn) {
    const start = linesMatching(new RegExp('^exports\\.' + fn + '\\s*=\\s*function'))[0];
    assert.ok(start, fn + ' 이 없다');
    let end = LINES.length;
    for (let i = start; i < LINES.length; i++) { if (/^exports\.[A-Za-z_]+\s*=\s*function/.test(LINES[i])) { end = i; break; } }
    return LINES.slice(start, end).join('\n');
}

test('워커 경로(CIN 생성·삭제)는 raw 상대 증분이다', () => {
    // 생성 — 올리기만 하므로 그대로 더한다
    const up = bodyOf('update_parent_counters');
    assert.match(up, /raw\(\s*'cni \+ 1'\s*\)/, 'update_parent_counters 의 cni 가 상대 증분이 아니다');
    assert.match(up, /raw\(\s*'cbs \+ \?'/, 'update_parent_counters 의 cbs 가 상대 증분이 아니다');
    assert.doesNotMatch(up, /cni\s*:\s*(obj|new_|actual_|real_)/, 'update_parent_counters 이 절대값을 쓴다');

    // 삭제 — 0 밑으로 가지 않는 상대 감산(decrement_cnt_counters)에 한 건과 그 바이트를 넘긴다(2026-12-24 — 그냥 'cni - 1' 이면
    // 저장값 0 에서 SQLite 는 -1 을 저장하고 MySQL 은 unsigned 라 문장이 실패했다)
    const down = bodyOf('update_parent_by_delete');
    assert.match(down, /_this\.decrement_cnt_counters\(\s*conn\s*,\s*obj\.ri\s*,\s*1\s*,\s*cs\s*,/,
        'update_parent_by_delete 가 decrement_cnt_counters 로 한 건을 내리지 않는다');
    assert.doesNotMatch(down, /cni\s*:/, 'update_parent_by_delete 가 cni 를 직접 쓴다');
    const dec = bodyOf('decrement_cnt_counters');
    assert.match(dec, /cni:\s*facade\.raw\('case when ' \+ cni \+ ' > \? then ' \+ cni \+ ' - \? else 0 end'/,
        'decrement_cnt_counters 의 cni 가 0 바닥의 상대 감산이 아니다');
    assert.match(dec, /cbs:\s*facade\.raw\('case when ' \+ cbs \+ ' > \? then ' \+ cbs \+ ' - \? else 0 end'/,
        'decrement_cnt_counters 의 cbs 가 0 바닥의 상대 감산이 아니다');
});

test('주기 작업 전용 함수는 그 경로에서만 불린다', () => {
    // update_cnt_cni 는 reconcile 만, delete_oldest 는 purge_sweep 만 부른다.
    // app.js 나 다른 모듈이 부르면 워커 경로에 절대값 갱신이 생긴다.
    const callers = (name) => {
        const inSql = linesMatching(new RegExp('\\b' + name + '\\(')).map((n) => ({ line: n, fn: owner(n) }))
            .filter((c) => c.fn !== name && !new RegExp('^(exports\\.)?' + name + '\\s*=|^function ' + name).test(LINES[c.line - 1]));
        const elsewhere = sources.grep(new RegExp('\\b' + name + '\\('), { scope: 'core', allow: SQL_FILES });
        return { inSql: inSql.map((c) => c.fn), elsewhere: elsewhere.map((h) => h.file + ':' + h.line) };
    };
    const u = callers('update_cnt_cni');
    assert.deepStrictEqual(u.elsewhere, [], 'update_cnt_cni 를 sql_action 밖에서 부른다');
    assert.deepStrictEqual([...new Set(u.inSql)], ['reconcile_cnt_counters'], 'update_cnt_cni 의 호출부: ' + u.inSql.join(','));
    const d = callers('delete_oldest');
    assert.deepStrictEqual(d.elsewhere, [], 'delete_oldest 를 sql_action 밖에서 부른다');
    assert.ok(d.inSql.length > 0 && d.inSql.every((f) => /purge_sweep|delete_oldest/.test(f)),
        'delete_oldest 의 호출부가 purge_sweep 이 아니다: ' + d.inSql.join(','));
});
