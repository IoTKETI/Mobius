'use strict';
/*
 * ATS 의 IN 프로파일 제어 모듈에서 시험 목록을 뽑아 in-profile.json 으로 쓴다.
 *
 *   node tools/ats/profile/extract.js <OneM2M_TestControl_IN_profile.ttcn 경로>
 *
 * 원본: git.onem2m.org TST/ATS, 갈래 Release3-onwards (ttcn 원문은 저장소에 두지 않는다 — 이름과 PICS 조건만).
 * 한 줄 모양: if(PICS_X and PICS_Y) {execute (TC_CSE_...());}  — 조건이 true 면 조건 없음이다.
 */
var fs = require('fs');
var path = require('path');

var src = process.argv[2];
if (!src) { console.error('usage: node extract.js <OneM2M_TestControl_IN_profile.ttcn>'); process.exit(1); }
var text = fs.readFileSync(src, 'utf8');
var out = [];
var seen = {};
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
var dest = path.join(__dirname, 'in-profile.json');
fs.writeFileSync(dest, JSON.stringify({ source: 'oneM2M TST/ATS Release3-onwards OneM2M_TestControl_IN_profile.ttcn', tests: out }, null, 1) + '\n');
console.log(out.length + ' tests -> ' + dest);
