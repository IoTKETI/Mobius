'use strict';
// <tree-root> 의 서버가 어느 백엔드로 뜰지 — 그 트리의 conf.json 의 db 를 그대로 읽는다.
//
// 서버를 실행 인자로 고르는 길은 없다(사용자 결정 2026-11-30, mobius/conf_load.js 의
// select_backend). 그래서 도구도 인자로 백엔드를 받지 않고, 서버가 읽을 파일을 같이 읽는다 —
// sqlite 면 MOBIUS_SQLITE_PATH 로 임시 DB 를 붙여야 하기 때문이다.
//
// 서버와 같은 쪽으로 떨어진다: 파일이 없거나 깨졌거나 db 가 없으면 'mysql'.
// 모르는 이름은 그대로 돌려준다 — 서버의 파사드가 mysql 로 가므로 'sqlite' 와 견주는
// 호출부도 임시 DB 를 붙이지 않는다.
const fs = require('fs');
const path = require('path');

module.exports = function backend_of(root) {
    try {
        const conf = JSON.parse(fs.readFileSync(path.join(root, 'conf.json'), 'utf8'));
        return (typeof conf.db === 'string' && conf.db) ? conf.db : 'mysql';
    } catch (e) {
        return 'mysql';
    }
};
