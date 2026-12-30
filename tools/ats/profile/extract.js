'use strict';
/*
 * ATS 의 IN 프로파일 제어 모듈에서 시험 목록을 뽑아 in-profile.json 으로 쓴다.
 *
 *   node tools/ats/profile/extract.js <OneM2M_TestControl_IN_profile.ttcn 경로>
 *   node tools/ats/profile/extract.js --r3 <OneM2M_Testcases_CSE_Release_3.ttcn 경로>   Release 3 시험 이름 → release3.json
 *
 * 원본: git.onem2m.org TST/ATS, 갈래 Release3-onwards (ttcn 원문은 저장소에 두지 않는다 — 이름과 PICS 조건만).
 * 한 줄 모양: if(PICS_X and PICS_Y) {execute (TC_CSE_...());}  — 조건이 true 면 조건 없음이다.
 * Release 3 파일의 시험은 IN 프로파일에 하나도 없다 — 제어 모듈이 부르지 않으므로 이름만 있고 PICS 조건은 없다.
 */
var fs = require('fs');
var path = require('path');

var r3 = process.argv[2] === '--r3';
var src = process.argv[r3 ? 3 : 2];
if (!src) { console.error('usage: node extract.js <OneM2M_TestControl_IN_profile.ttcn> | --r3 <OneM2M_Testcases_CSE_Release_3.ttcn>'); process.exit(1); }
var text = fs.readFileSync(src, 'utf8');
var out = [];
var seen = {};
if (r3) {
    text.replace(/^[ \t]*testcase\s+(TC_\w+)\s*\(/gm, function (all, id) { if (!seen[id]) { seen[id] = true; out.push({ id: id, pics: [] }); } return all; });
    write('release3.json', 'oneM2M TST/ATS Release3-onwards OneM2M_Testcases_CSE_Release_3.ttcn');
    process.exit(0);
}
var re = /if\s*\(([^)]*)\)\s*\{\s*execute\s*\(\s*(TC_\w+)\s*\(\s*\)\s*\)/g;
var m;
while ((m = re.exec(text))) {
    var cond = m[1].trim();
    var id = m[2];
    if (seen[id]) { seen[id].count++; continue; }
    var pics = cond === 'true' ? [] : cond.split(/\s+and\s+/).map(function (s) { return s.trim(); });
    seen[id] = { id: id, pics: pics, count: 1 };
    out.push(seen[id]);
}
out.forEach(function (e) { if (e.count === 1) { delete e.count; } });
write('in-profile.json', 'oneM2M TST/ATS Release3-onwards OneM2M_TestControl_IN_profile.ttcn');

function write(name, source) {
    var dest = path.join(__dirname, name);
    fs.writeFileSync(dest, JSON.stringify({ source: source, tests: out }, null, 1) + '\n');
    console.log(out.length + ' tests -> ' + dest);
}
