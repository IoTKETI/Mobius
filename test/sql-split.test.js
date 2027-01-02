'use strict';
// sql_action.js 를 영역별 파일(mobius/sql/*.js)로 나눈 것의 계약 (2026-12-23).
//
// 순수 이동이다 — 함수 본문은 그대로이고 바뀐 것은 자리뿐이다. 여기서는 나눈 모양이 지켜야 하는 것을 본다.
//   - 모아 내보낸 이름이 나누기 전과 같다 — 호출부(app.js · resource.js · 콘솔 · 시험)가 하나도 안 바뀐다
//   - 하위 파일끼리 이름이 겹치지 않는다 — 겹치면 나중 것이 앞 것을 덮는다
//   - sql_action.js 에는 함수가 없다 — 모아 내보내기와 global.max_lim 만
//   - 하위 파일은 module.exports 를 바꿔 끼우지 않는다 — 서로 require 가 돌아서 나중에 채워지는 exports 객체를 써야 한다
//   - 모아 내보낸 함수를 바꿔 끼우면 안쪽 호출도 그것을 쓴다 — 시험들이 db_sql.<이름> = 대역 으로 바꿔 끼운다

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const sources = require('./lib/sources');
const sql_source = require('./lib/sql_source');

const ROOT = path.join(__dirname, '..');
const SQL_DIR = path.join(ROOT, 'mobius', 'sql');

// 나누기 직전(9b2ecef)의 Object.keys(require('./mobius/sql_action')).sort()
const NAMES = [
    'ALL_PARENTS', 'CREATOR_TABLES', 'SUB_AUDIT_REASON', 'SUB_AUDIT_SEVERITY', '_build_search_query', '_like_filter_without_ty',
    '_lookup_has_cin_attrs', '_non_cin_ty_list', '_parse_scan_cursor', 'acp_ri_context', 'adjust_cnt_counters', 'audit_subscriptions',
    'build_children_sql', 'build_new_cin_parents_sql', 'build_skeleton_sql', 'count_console_admins', 'count_expired_by_type',
    'count_orphan_lookup', 'counter_drift', 'create_cin', 'decrement_cnt_counters', 'delete_cin_one', 'delete_cnt_hide',
    'delete_console_account', 'delete_console_link', 'delete_console_link_requests_by_aid', 'delete_console_links_by_aid',
    'delete_lookup_et', 'delete_orphan_lookup', 'delete_ri_lookup', 'delete_rows', 'descendant_max_lvl', 'discovery_batch_size',
    'fold_acpi_list', 'get_cni_count', 'get_hit_all', 'get_ri_sri_in', 'insert_acp', 'insert_acp_audit', 'insert_ae',
    'insert_bat', 'insert_cb', 'insert_cin', 'insert_cnt', 'insert_console_account', 'insert_console_link',
    'insert_console_link_request', 'insert_console_log', 'insert_csr', 'insert_dvc', 'insert_dvi', 'insert_fcnt', 'insert_fwr',
    'insert_grp', 'insert_hd_bat', 'insert_hd_binSh', 'insert_hd_brigs', 'insert_hd_colSn', 'insert_hd_color', 'insert_hd_dooLk',
    'insert_hd_fauDn', 'insert_hd_tempe', 'insert_lcp', 'insert_lookup', 'insert_mms', 'insert_nod', 'insert_rbo', 'insert_smd',
    'insert_sub', 'lock_lookup_row', 'measure_cnt_counters', 'needs_cin_join', 'prune_acp_audit', 'purge_sweep', 'reconcile_cnt_counters', 'reduce_cnt_hide', 'reduce_trash_cnt',
    'reject_other_link_requests', 'resolve_acpi_entries', 'sanitize_discovery_query', 'scan_acpi_refs', 'scan_macp_refs',
    'search_lookup', 'select_acp', 'select_acp_audit', 'select_acp_cnt', 'select_acp_detail',
    'select_acp_in', 'select_acp_list', 'select_ae', 'select_ae_rows_by_aei', 'select_all_ae_rows', 'select_ancestor_rows', 'select_children_page', 'select_cin_by_ri', 'select_cin_page', 'select_cin_ri_in',
    'select_cin_side', 'select_cin_upto', 'select_cin_upto_stats', 'select_cni_parent', 'select_cnt_counters_in', 'select_cnt_cr', 'select_cnt_disr', 'select_cnt_hide_in',
    'select_console_account', 'select_console_account_by_login', 'select_console_accounts', 'select_console_link',
    'select_console_link_request', 'select_console_link_requests', 'select_console_link_requests_by_aid',
    'select_console_links_all', 'select_console_links_by_aid', 'select_console_log', 'select_container_ris', 'select_containers_in', 'select_containers_last_cin', 'select_creators_under', 'select_csr', 'select_csr_like',
    'select_expired_page', 'select_expired_resources', 'select_hide_containers', 'select_in_ri_list', 'select_latest_resource', 'select_lookup',
    'select_lookup_acpi_in', 'select_lookup_only_cin_page', 'select_member_types', 'select_non_cin_rows', 'select_oldest_after', 'select_oldest_resource',
    'select_orphan_page', 'select_over_limit', 'select_resource_from_url', 'select_resources_in', 'select_ri_lookup', 'select_spec_ri',
    'select_sub_endpoint_rollup', 'select_subs_by_endpoint', 'select_subs_by_pi', 'select_subs_under', 'select_sum_ae',
    'select_sum_cbs', 'select_target', 'set_hit', 'set_hit_n', 'size_filter_excludes_all', 'update_acp', 'update_ae', 'update_bat',
    'update_cb_csz', 'update_cb_poa_csi', 'update_cb_srv', 'update_cnt', 'update_cnt_cni', 'update_console_account',
    'update_console_link_request', 'update_csr', 'update_dvc', 'update_dvi', 'update_fcnt', 'update_fwr', 'update_grp',
    'update_hd_bat', 'update_hd_binSh', 'update_hd_brigs', 'update_hd_colSn', 'update_hd_color', 'update_hd_dooLk', 'update_hd_fauDn',
    'update_hd_tempe', 'update_lcp', 'update_lookup', 'update_mms', 'update_nod', 'update_parent_by_delete', 'update_parent_counters',
    'update_parent_st', 'update_rbo', 'update_smd', 'update_sub', 'upsert_cnt_hide',
    // 휴지통(mobius/sql/trash.js, 2027-01-02)
    'trash_table_of', 'select_subtree', 'rename_rows', 'set_cin_ct_from', 'set_lookup_pi', 'select_cnt_totals_in', 'insert_trash', 'replace_trash_cnt', 'select_trash_cnt', 'bump_lookup_st',
    'select_due_trash', 'set_trash_state', 'delete_trash', 'select_trash_cnts', 'delete_trash_cnt', 'select_trash_rows', 'lock_cnt_row',
    'select_trash_owned', 'select_trash_merged', 'select_trash_passed', 'delete_orphan_cin',
    'lock_trash', 'select_rows_in', 'select_sri_holders', 'set_lookup_spi', 'zero_cnt_counters',
    'select_trash', 'select_trash_page', 'expire_trash'
].sort();

// 영역 파일(모아 내보내는 것) — common.js 는 내보내지 않는 조각이라 뺀다
function areaFiles() {
    assert.ok(fs.existsSync(SQL_DIR), 'mobius/sql 이 없다 — sql_action.js 가 아직 한 파일이다');
    return fs.readdirSync(SQL_DIR).filter((f) => f.endsWith('.js') && f !== 'common.js').sort();
}

test('모아 내보낸 이름이 정리 뒤 목록과 같다', () => {
    const sa = require('../mobius/sql_action');
    assert.strictEqual(NAMES.length, 213);
    assert.deepStrictEqual(Object.keys(sa).sort(), NAMES);
});

test('하위 파일끼리 내보내는 이름이 겹치지 않는다 — 모은 것과 하나하나 같은 함수다', () => {
    const sa = require('../mobius/sql_action');
    const owner = {};
    const dup = [];
    const files = areaFiles();
    assert.ok(files.length >= 10, '영역 파일이 ' + files.length + '개뿐이다');
    files.forEach((f) => {
        // sql_action 이 이미 읽었으므로 캐시의 그 인스턴스다
        const m = require(path.join(SQL_DIR, f));
        Object.keys(m).forEach((k) => {
            if (owner[k]) { dup.push(k + ' (' + owner[k] + ', ' + f + ')'); }
            owner[k] = f;
            assert.strictEqual(sa[k], m[k], k + ' 가 ' + f + ' 의 것과 다르다');
        });
    });
    assert.deepStrictEqual(dup, []);
    assert.deepStrictEqual(Object.keys(owner).sort(), NAMES);
    // 내보내지 않는 조각은 모으지 않는다
    const common = require(path.join(SQL_DIR, 'common.js'));
    Object.keys(common).forEach((k) => { assert.strictEqual(sa[k], undefined, 'common 의 ' + k + ' 가 모아 내보내졌다'); });
});

test('sql_action.js 에는 함수 정의가 없다 — 모아 내보내기와 global.max_lim 만', () => {
    const code = sources.code('mobius/sql_action.js');
    assert.doesNotMatch(code, /function\s+[A-Za-z_$][\w$]*\s*\(/, '이름 있는 함수가 있다');
    assert.doesNotMatch(code, /exports\.[A-Za-z_$][\w$]*\s*=/, 'exports.<이름> = 이 있다');
    assert.doesNotMatch(code, /\bfacade\b|\bknex\b/, 'SQL 을 만든다');
    assert.doesNotMatch(code, /module\.exports\s*=/, 'module.exports 를 바꿔 끼운다');
    const at = code.indexOf('global.max_lim = 2000;');
    assert.ok(at >= 0, 'global.max_lim 이 없다');
    assert.ok(at < code.indexOf('require('), 'global.max_lim 을 하위 파일보다 늦게 세운다');
});

test('하위 파일은 module.exports 를 바꿔 끼우지 않고, 영역 파일은 머리에서 sql_action 을 _this 로 둔다', () => {
    areaFiles().concat(['common.js']).forEach((f) => {
        const code = sources.code('mobius/sql/' + f);
        assert.doesNotMatch(code, /module\.exports\s*=/, f + ' 가 module.exports 를 바꿔 끼운다');
        assert.doesNotMatch(code, /var _this\s*=\s*this\b/, f + ' 의 _this 가 자기 exports 다 — 대역이 안쪽 호출에 안 먹는다');
    });
    areaFiles().forEach((f) => {
        const code = sources.code('mobius/sql/' + f);
        assert.match(code, /^var _this = require\('\.\.\/sql_action'\);$/m, f + ' 머리에 _this 가 없다');
        assert.doesNotMatch(code, /\bexports\.[A-Za-z_$][\w$]*\s*\(/, f + ' 가 exports.<이름>( 으로 부른다 — _this 로');
    });
    // common 은 sql_action 을 모른다 — 영역 파일만 모은다
    assert.doesNotMatch(sources.code('mobius/sql/common.js'), /sql_action/);
});

test('하위 파일의 상대 require 는 있는 파일을 가리킨다 — 한 칸 아래로 옮기며 ./ 를 그대로 두면 함수가 불릴 때 죽는다', () => {
    const bad = [];
    fs.readdirSync(SQL_DIR).filter((f) => f.endsWith('.js')).forEach((f) => {
        const code = sources.code('mobius/sql/' + f);
        const re = /require\('(\.{1,2}\/[^']+)'\)/g;
        let m;
        while ((m = re.exec(code)) !== null) {
            try { require.resolve(path.join(SQL_DIR, m[1])); }
            catch (e) { bad.push(f + ': ' + m[1]); }
        }
    });
    assert.deepStrictEqual(bad, []);
});

test('sql_source 는 모든 조각을 읽고, file_of 는 정의한 파일을 준다', () => {
    const files = sql_source.files();
    assert.ok(files.indexOf('mobius/sql_action.js') >= 0);
    areaFiles().forEach((f) => { assert.ok(files.indexOf('mobius/sql/' + f) >= 0, f); });
    const all = sql_source.read();
    ['exports.search_lookup = function', 'exports.audit_subscriptions = function', 'global.max_lim = 2000;'].forEach((s) => {
        assert.ok(all.indexOf(s) >= 0, s);
    });
    assert.match(sql_source.file_of('search_lookup'), /^mobius\/sql\/\w+\.js$/);
    assert.throws(() => sql_source.file_of('select_cb'), /0개/);
});

// ── 바꿔 끼운 대역이 안쪽 호출에 먹는다 ─────────────────────────────────────
//
// 안쪽 호출이 하위 파일 자기 exports 를 거치면 대역이 안 먹는다 — 그 시험들은 진짜 함수가 돌아 DB 를 찾다가 엉뚱하게
// 실패하거나, 더 나쁘게는 통과한다.

function withStubs(sa, stubs, fn) {
    const saved = {};
    Object.keys(stubs).forEach((k) => { saved[k] = sa[k]; sa[k] = stubs[k]; });
    try { return fn(); }
    finally { Object.keys(saved).forEach((k) => { sa[k] = saved[k]; }); }
}

// 첫 인자 몇 개를 무시하고 마지막 콜백에 err 를 준다
function stubFor(calls, name, err) {
    return function () {
        calls.push(name);
        const cb = arguments[arguments.length - 1];
        cb(err === undefined ? 'stub:' + name : err, name);
    };
}

[
    // [바꿔 끼울 것, 그것을 안쪽에서 부르는 것, 부르는 인자(콜백 앞)]
    ['update_lookup', 'update_cnt', [{}, { ri: '/M/c' }]],
    ['insert_lookup', 'insert_cnt', [{}, { ri: '/M/c' }]],
    ['insert_lookup', 'insert_sub', [{}, { ri: '/M/s' }]],
    ['insert_lookup', 'insert_grp', [{}, { ri: '/M/g' }]],          // BODY_TABLES 로 만든 것
    ['update_lookup', 'update_fwr', [{}, { ri: '/M/f' }]],          // BODY_UPDATES 로 만든 것
    ['update_lookup', 'update_hd_bat', [{}, { ri: '/M/h' }]],       // HD_UPDATES 로 만든 것
    ['select_target', 'select_resource_from_url', [{}, '/M/a', '']],
    ['select_cni_parent', 'get_cni_count', [{}, { ri: '/M/c' }]],
    ['select_over_limit', 'purge_sweep', [{}, {}]]
].forEach(([inner, outer, args]) => {
    test('sql_action.' + inner + ' 를 바꿔 끼우면 ' + outer + ' 가 그것을 부른다', () => {
        const sa = require('../mobius/sql_action');
        const calls = [];
        let got = null;
        withStubs(sa, { [inner]: stubFor(calls, inner) }, () => {
            sa[outer].apply(null, args.concat([function () { got = Array.prototype.slice.call(arguments); }]));
        });
        assert.deepStrictEqual(calls, [inner], outer + ' 가 바꿔 끼운 ' + inner + ' 를 안 불렀다');
        assert.ok(got, outer + ' 가 콜백을 안 불렀다');
    });
});

test('create_cin 은 바꿔 끼운 lock_lookup_row · update_parent_counters · insert_cin 을 부른다 — 트리거 스위치 두 갈래', () => {
    const sa = require('../mobius/sql_action');
    const saved = global.cin_insert_trigger;
    try {
        [[false, ['lock_lookup_row', 'update_parent_counters', 'insert_cin']], [true, ['insert_cin']]].forEach(([sw, want]) => {
            global.cin_insert_trigger = sw;
            const calls = [];
            let got = null;
            withStubs(sa, { lock_lookup_row: stubFor(calls, 'lock_lookup_row', null), update_parent_counters: stubFor(calls, 'update_parent_counters', null),
                            insert_cin: stubFor(calls, 'insert_cin', null) }, () => {
                sa.create_cin({}, { ri: '/M/c/i', cs: '3' }, '/M/c', function (err, res) { got = [err, res]; });
            });
            assert.deepStrictEqual(calls, want, '스위치 ' + sw);
            assert.deepStrictEqual(got, [null, 'insert_cin']);
        });
    } finally {
        global.cin_insert_trigger = saved;
    }
});
