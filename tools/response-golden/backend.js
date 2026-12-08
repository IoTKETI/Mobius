'use strict';
// <tree-root> 의 서버가 어느 백엔드로 뜰지 — 그 트리의 conf.json 의 db 를 그대로 읽는다.
//
// 서버를 실행 인자로 고르는 길은 없다(사용자 결정 2026-11-30, mobius/conf_load.js 의
// select_backend). 그래서 도구도 인자로 백엔드를 받지 않고, 서버가 읽을 파일을 같이 읽는다 —
// sqlite 면 MOBIUS_SQLITE_PATH 로 임시 DB 를 붙여야 하기 때문이다.
//
// 서버와 같은 쪽으로 떨어진다: 파일이 없거나 깨졌거나 db 가 없거나 모르는 이름이면 'sqlite'
// (conf_load.select_backend 의 `conf.db || 'sqlite'`, 모르는 이름은 파사드의 DEFAULT_BACKEND).
// 'mysql' 로 떨어지면 서버는 sqlite 로 뜨는데 도구는 임시 DB 를 안 붙여 개발 DB 를 건드린다.
const fs = require('fs');
const path = require('path');

// 어댑터는 mobius/db/<이름>.js 를 두면 등록된다 — 목록을 여기 적지 않고 그 트리에서 본다.
function is_adapter(root, name) {
    return /^[a-z0-9_]+$/.test(name) && name !== 'index' && name !== 'errors' &&
        fs.existsSync(path.join(root, 'mobius', 'db', name + '.js'));
}

module.exports = function backend_of(root) {
    try {
        const conf = JSON.parse(fs.readFileSync(path.join(root, 'conf.json'), 'utf8'));
        return (typeof conf.db === 'string' && is_adapter(root, conf.db)) ? conf.db : 'sqlite';
    } catch (e) {
        return 'sqlite';
    }
};
