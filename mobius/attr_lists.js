'use strict';
/**
 * 리소스 타입별 속성 목록 — resource.js 에서 옮겨 왔다(2026-09-06).
 *
 * 왜 따로 두는가: 관리 콘솔이 "et 를 수정할 수 있는 타입" 을 화면 상수로 들고
 * 있다가 코어와 어긋났다. 코어에서 받으려면 이 목록을 읽어야 하는데,
 * resource.js 는 sgn·responder·타입 핸들러를 통째로 끌고 오는 파일이라 콘솔이
 * require 할 수 없었다. 목록은 순수 데이터다 — 여기 두면 어디서든 읽는다.
 *
 * 전역(create_m_attr_list 등)은 그대로 세운다. resource.js 와 타입 핸들러가
 * 전역 이름으로 읽는다. 옮기면서 그 계약은 건드리지 않았다.
 *
 * **목록에 있는 속성은 저장할 컬럼이 있어야 한다**(사용자 결정 2026-12-10). daci·esi·conr 은
 * 컬럼이 없어 받아서 돌려준 뒤 저장하지 않았다 — 그래서 목록에서 뺐다가, Release 3 맞추기
 * 2단계(2026-12-15, 사용자 결정 E6 (가))에서 컬럼을 만들고 되살렸다(아래 R3_COLUMNS). cmlk 는
 * 여전히 없다(400-25). test/attr-storage.test.js 가 목록과 두 스키마를 대조한다.
 */

// ── 여기부터 resource.js 113~256 행을 그대로 ──────────────────────────
global.create_m_attr_list = {};
create_m_attr_list.acp = ['pv', 'pvs'];
create_m_attr_list.csr = ['cb', 'csi', 'rr'];
create_m_attr_list.ae = ['api', 'rr'];
create_m_attr_list.cnt = [];
create_m_attr_list.cin = ['con'];
create_m_attr_list.sub = ['nu'];
create_m_attr_list.lcp = ['los'];
create_m_attr_list.grp = ['mnm', 'mid'];
create_m_attr_list.nod = ['ni'];
create_m_attr_list.smd = ['dcrp', 'dsp'];
// mms 는 Release 3 의 multimediaSession(46, TS-0004 7.4.56) — soi·osd 필수, asd·sst 는 생성 불가
// (resource.js 의 create_np_attr_list), soi 는 갱신 불가. 옛 sid·soid·stid 는 규격에 없다(migrations/023).
create_m_attr_list.mms =['soi', 'osd'];

create_m_attr_list.fwr = ['mgd', 'vr', 'fwnnam', 'url', 'ud'];
create_m_attr_list.bat = ['mgd', 'btl', 'bts'];
create_m_attr_list.dvi = ['mgd', 'dlb', 'man', 'mod', 'dty', 'fwv', 'swv', 'hwv'];
create_m_attr_list.dvc = ['mgd', 'can', 'att', 'cas', 'cus'];
create_m_attr_list.rbo = ['mgd'];

create_m_attr_list.fcnt = ['cnd'];
create_m_attr_list['hd_dooLk'] = ['cnd', 'lock'];
create_m_attr_list['hd_bat'] = ['cnd', 'lvl'];
create_m_attr_list['hd_tempe'] = ['cnd', 'curT0'];
create_m_attr_list['hd_binSh'] = ['cnd', 'powerSe'];
create_m_attr_list['hd_fauDn'] = ['cnd', 'sus'];
create_m_attr_list['hd_colSn'] = ['cnd', 'colSn'];
create_m_attr_list['hd_color'] = ['cnd', 'red', 'green', 'blue'];
create_m_attr_list['hd_brigs'] = ['cnd', 'brigs'];

// ── Release 3 맞추기 2단계 (2026-12-15, 사용자 결정 E6 (가)) ──────────────────────
// TS-0004 V3.11.2 의 속성 표(생성/갱신 O·M·NP)에 맞췄다. 새 속성은 **저장하고 돌려주기만 한다** —
// daci 의 동적 권한 상담 · grp spty 의 멤버 검사 · acp adri/apri/airi 의 평가 같은 동작은 없다.
// 새 속성은 마이그레이션 024 가 만든 컬럼에 저장한다(R3_COLUMNS). 그 이력이 없는 DB(스위치
// global.r3_attr_columns 가 꺼짐)에서는 resource.js 가 400-25 로 받지 않는다 — 컬럼이 없는 DB 에
// 쓰면 생성이 전부 실패한다(020 의 cin_has_con_type 과 같은 방식, mobius/db_bootstrap.js).
//
// 생성·갱신 허용도 고쳤다: sub nfu · nod hcl · fcnt aa·at · cnt disr 갱신 허용, fcnt or · grp cr 생성
// 허용, cnt li 는 생성·갱신 모두 불가(NP NP). 갱신 불가인 새 속성은 lcp aid · grp spty · nod hsl 이다.
// CSE 가 채우는 속성(nod rms·nid · grp ssi · smd svd · fcnt cs)은 받지 않는다 — 6단계에서 동작과 함께.
// flexContainer(28)와 그 특수화 hd_* 가 함께 갖는 새 속성
var FCNT_R3 = ['daci', 'or', 'nl'];

global.create_opt_attr_list = {};
create_opt_attr_list.acp = ['rn', 'et', 'lbl', 'aa', 'at', 'adri', 'apri', 'airi'];
create_opt_attr_list.csr = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cst', 'poa', 'mei', 'tri', 'nl', 'srv',
                            'daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'];
create_opt_attr_list.ae = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'apn', 'poa', 'or', 'nl', 'csz', 'srv',
                           'daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
create_opt_attr_list.cnt = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr', 'mni', 'mbs', 'mia', 'or', 'disr', 'daci'];
create_opt_attr_list.cin = ['rn', 'et', 'lbl', 'aa', 'at', 'cr', 'cnf', 'or', 'conr'];
create_opt_attr_list.sub = ['rn', 'acpi', 'et', 'lbl', 'cr', 'enc', 'exc', 'gpi', 'nfu', 'bn', 'rl', 'psn', 'pn', 'nsp', 'ln', 'nct', 'nec', 'su', 'daci'];
create_opt_attr_list.lcp = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'lou', 'lot', 'lor', 'lon',
                            'daci', 'lit', 'gta', 'gec', 'aid', 'rlkl', 'luec'];
create_opt_attr_list.grp = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'mt', 'macp', 'csy', 'gn', 'cr', 'daci', 'spty', 'nar'];
create_opt_attr_list.nod = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'hcl', 'mgca', 'daci', 'hael', 'hsl'];
create_opt_attr_list.smd = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr', 'or', 'rels', 'daci', 'vlde'];
create_opt_attr_list.mms =['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'daci'];

create_opt_attr_list.fwr = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.bat = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.dvi = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc'];
create_opt_attr_list.dvc = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc', 'ena', 'dis'];
create_opt_attr_list.rbo = ['rn', 'acpi', 'et', 'lbl', 'objs', 'obps', 'dc', 'rbo', 'far'];

create_opt_attr_list.fcnt = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_dooLk'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_bat'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_tempe'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_binSh'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_fauDn'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_colSn'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_color'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);
create_opt_attr_list['hd_brigs'] = ['rn', 'acpi', 'et', 'lbl', 'aa', 'at', 'cr'].concat(FCNT_R3);

global.update_np_attr_list = {};
update_np_attr_list.acp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt'];
update_np_attr_list.csr = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cst', 'cb', 'csi'];
update_np_attr_list.ae = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'api', 'aei'];
update_np_attr_list.cnt = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'cni', 'cbs', 'li'];
update_np_attr_list.sub = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'psn', 'su'];
update_np_attr_list.lcp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'los', 'lot', 'lor', 'loi', 'lon', 'lost', 'aid'];
update_np_attr_list.grp = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr', 'mt', 'cnm', 'mtv', 'csy', 'ssi', 'spty'];
update_np_attr_list.nod = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'hsl'];
update_np_attr_list.smd = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cr'];
update_np_attr_list.mms =['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'soi'];

update_np_attr_list.fwr = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.bat = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.dvi = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.dvc = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];
update_np_attr_list.rbo = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'mgd', 'objs', 'obps'];

update_np_attr_list.fcnt = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_dooLk'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_bat'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_tempe'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_binSh'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_fauDn'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_colSn'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_color'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];
update_np_attr_list['hd_brigs'] = ['rn', 'ty', 'ri', 'pi', 'ct', 'lt', 'st', 'cnd'];

global.update_m_attr_list = {};
update_m_attr_list.acp = [];
update_m_attr_list.csr = [];
update_m_attr_list.ae = [];
update_m_attr_list.cnt = [];
update_m_attr_list.sub = [];
update_m_attr_list.lcp = [];
update_m_attr_list.grp = [];
update_m_attr_list.nod = [];
update_m_attr_list.smd = [];
update_m_attr_list.mms = [];

update_m_attr_list.fwr = [];
update_m_attr_list.bat = [];
update_m_attr_list.dvi = [];
update_m_attr_list.dvc = [];
update_m_attr_list.rbo = [];

update_m_attr_list.fcnt = [];
update_m_attr_list['hd_dooLk'] = [];
update_m_attr_list['hd_bat'] = [];
update_m_attr_list['hd_tempe'] = [];
update_m_attr_list['hd_binSh'] = [];
update_m_attr_list['hd_fauDn'] = [];
update_m_attr_list['hd_colSn'] = [];
update_m_attr_list['hd_color'] = [];
update_m_attr_list['hd_brigs'] = [];

global.update_opt_attr_list = {};
update_opt_attr_list.acp = ['et', 'lbl', 'aa', 'at', 'pv', 'pvs', 'adri', 'apri', 'airi'];
update_opt_attr_list.csr = ['acpi', 'et', 'lbl', 'aa', 'at', 'poa', 'mei', 'rr', 'nl', 'tri', 'srv',
                            'daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'];
update_opt_attr_list.ae = ['acpi', 'et', 'lbl', 'aa', 'at', 'apn', 'poa', 'or', 'nl', 'rr', 'csz', 'srv',
                           'daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
update_opt_attr_list.cnt = ['acpi', 'et', 'lbl', 'aa', 'at', 'mni', 'mbs', 'mia', 'or', 'disr', 'daci'];
update_opt_attr_list.sub = ['acpi', 'et', 'lbl', 'enc', 'exc', 'nu', 'gpi', 'nfu', 'bn', 'rl', 'pn', 'nsp', 'ln', 'nct', 'nec', 'daci'];
update_opt_attr_list.lcp = ['acpi', 'et', 'lbl', 'aa', 'at', 'lou', 'daci', 'lit', 'gta', 'gec', 'rlkl', 'luec'];
update_opt_attr_list.grp = ['acpi', 'et', 'lbl', 'aa', 'at', 'mnm', 'mid', 'macp', 'gn', 'daci', 'nar'];
update_opt_attr_list.nod = ['acpi', 'et', 'lbl', 'aa', 'at', 'ni', 'mgca', 'hcl', 'daci', 'hael'];
update_opt_attr_list.smd = ['acpi', 'et', 'lbl', 'aa', 'at', 'dcrp', 'soe', 'dsp', 'or', 'rels', 'daci', 'vlde'];
update_opt_attr_list.mms =['acpi', 'et', 'lbl', 'aa', 'at', 'asd', 'osd', 'sst', 'daci'];
// cr 이 옵션 목록에 있었다. update_body 는 본문 속성을 전부 그대로 옮기므로
// PUT {"m2m:tr":{"cr":"남"}} 하나로 소유권이 넘어갔다 — ACP 없는 리소스의 기본
// 정책(수정·삭제는 생성자만)이 cr 을 보므로 그것이 곧 권한 탈취다. 다른 타입은 전부 np 목록에 있다.

update_opt_attr_list.fwr = ['acpi', 'et', 'lbl', 'dc', 'vr', 'fwnnam', 'url', 'ud', 'uds'];
update_opt_attr_list.bat = ['acpi', 'et', 'lbl', 'dc', 'btl', 'bts'];
update_opt_attr_list.dvi = ['acpi', 'et', 'lbl', 'dc', 'dlb', 'man', 'mod', 'dty', 'fwv', 'swv', 'hwv'];
update_opt_attr_list.dvc = ['acpi', 'et', 'lbl', 'dc', 'can', 'att', 'cas', 'cus', 'ena', 'dis'];
update_opt_attr_list.rbo = ['acpi', 'et', 'lbl', 'dc', 'rbo', 'far'];

update_opt_attr_list.fcnt = ['acpi', 'et', 'lbl', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_dooLk'] = ['acpi', 'et', 'lbl', 'lock', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_bat'] = ['acpi', 'et', 'lbl', 'lvl', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_tempe'] = ['acpi', 'et', 'lbl', 'curT0', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_binSh'] = ['acpi', 'et', 'lbl', 'powerSe', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_fauDn'] = ['acpi', 'et', 'lbl', 'sus', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_colSn'] = ['acpi', 'et', 'lbl', 'colSn', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_color'] = ['acpi', 'et', 'lbl', 'red', 'green', 'blue', 'aa', 'at'].concat(FCNT_R3);
update_opt_attr_list['hd_brigs'] = ['acpi', 'et', 'lbl', 'brigs', 'aa', 'at'].concat(FCNT_R3);
// ── 여기까지 ─────────────────────────────────────────────────────────

// 마이그레이션 024 가 만든 컬럼에 저장하는 속성(타입별). 이력이 없는 DB 에서는 받지 않는다 —
// resource.js 의 생성·갱신 검사가 400-25 로 돌린다(r3_unavailable). daci 는 lookup, 나머지는
// 그 타입의 표다. migrations/024-release3-attrs.js 의 컬럼 표와 같아야 한다(test/release3-attrs).
var R3_COLUMNS = {
    acp: ['adri', 'apri', 'airi'],
    ae: ['daci', 'esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'],
    csr: ['daci', 'esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape'],
    cnt: ['daci'],
    cin: ['conr'],
    sub: ['daci'],
    lcp: ['daci', 'lit', 'gta', 'gec', 'aid', 'rlkl', 'luec'],
    grp: ['daci', 'spty', 'nar'],
    nod: ['daci', 'hael', 'hsl'],
    smd: ['daci', 'vlde'],
    mms: ['daci'],
    fcnt: FCNT_R3
};
['hd_dooLk', 'hd_bat', 'hd_tempe', 'hd_binSh', 'hd_fauDn', 'hd_colSn', 'hd_color', 'hd_brigs'].forEach(function (t) {
    R3_COLUMNS[t] = FCNT_R3;
});

// 024 이력이 없는 DB 라 아직 저장할 컬럼이 없는 속성인가
function r3_unavailable(rootnm, attr) {
    return !global.r3_attr_columns && (R3_COLUMNS[rootnm] || []).indexOf(attr) !== -1;
}

exports.R3_COLUMNS = R3_COLUMNS;
exports.r3_unavailable = r3_unavailable;
exports.create_m_attr_list = global.create_m_attr_list;
exports.create_opt_attr_list = global.create_opt_attr_list;
exports.update_np_attr_list = global.update_np_attr_list;
exports.update_m_attr_list = global.update_m_attr_list;
exports.update_opt_attr_list = global.update_opt_attr_list;
