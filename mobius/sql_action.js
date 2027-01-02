/**
 * Copyright (c) 2018, KETI
 * All rights reserved.
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
 * 3. The name of the author may not be used to endorse or promote products derived from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * Created by Il Yeup, Ahn in KETI on 2016-07-13.
 */

// ── 영역별 파일을 모아 내보낸다 (2026-12-23) ─────────────────────────────────────
//
// SQL 을 만드는 함수는 mobius/sql/<영역>.js 에 있다 — hit · ids · create · read · discovery · edge · acp · update ·
// counters · delete · expiry · orphan · audit, 그리고 여러 영역이 같이 쓰는 내보내지 않는 조각(common). 이 파일은 그
// 내보내기를 한 객체에 옮겨 담기만 한다. 부르는 쪽은 언제나 이 파일을 require 하고 하위 파일을 직접 require 하지
// 않는다. 함수 본문은 한 파일이던 때(9b2ecef) 그대로다.
//
// 하위 파일은 머리에서 이 파일을 require 해 _this 로 둔다 — 서로 require 가 돌아서 그때는 아직 덜 찬 이 exports
// 객체를 받고, 다 찬 뒤에 부른다. 안쪽 호출(_this.insert_lookup(…) 등)이 부르는 순간 이 객체를 거치므로, 시험이
// 여기에 바꿔 끼운 대역(db_sql.update_lookup = …)이 안쪽 호출에도 먹는다 — 한 파일일 때 _this = this 가 하던 일이다.
// 그래서 이 파일도 하위 파일도 module.exports 를 바꿔 끼우지 않는다.
//
// 시험은 파사드(./db)를 새로 만든 뒤 이 파일만 require.cache 에서 지우고 다시 읽는다. 하위 파일도 그때 새로 읽어야
// 새 파사드를 본다 — 그래서 읽기 전에 하위 파일의 캐시를 지운다. 처음 읽을 때는 캐시에 없어 아무 일도 없다.
//
// 같은 이름을 두 파일이 내보내면 던진다 — 나중 것이 앞 것을 조용히 덮게 두지 않는다.

// var db = require('./db_action') 이 여기 있었다. 마지막 db.getResult 호출이
// 사라지면서(손으로 쓴 SQL 0개) 죽은 require 가 되어 지웠다. db_action.js 와
// db_sqlite.js 자체도 같은 커밋에서 없앴다 — 파사드 위에 아무것도 더하지
// 않는 껍데기였고, 유일하게 남아 있던 임대 장부는 파사드로 옮겼다.

global.max_lim = 2000;

// MAX_PURGE_PER_PASS(한 바퀴 100건) 와 purge_plan(지울 건수 추정)은 여기 있었다. 한도 밖 cin 을 숨기게 되면서
// (mobius/cin_window.js, 2026-12-18) 정리는 경계 이하를 PURGE_CHUNK 건씩, 컨테이너마다 시간 예산 안에서 지운다 —
// 몇 건을 지울지 추정하지 않는다. lookup 삭제가 행당 약 40ms(265GB cin 표, FK CASCADE)라는 실측은 그대로이고,
// 그래서 한 조각(트랜잭션)에 10건씩 지운다.

// set_tuning 은 여기 있었다. MySQL 인스턴스의 **전역** 설정 네 개를
// 기동할 때마다 SET GLOBAL 로 바꾸는 함수였다:
//
//   max_connections = 2000
//   innodb_flush_log_at_trx_commit = 0        커밋 유실 1초 허용
//   sync_binlog = 0                           binlog fsync 안 함
//   transaction_isolation = READ-UNCOMMITTED  인스턴스 전체 더티 리드
//
// 애플리케이션이 할 일이 아니다. 배포 서버의 my.cnf 는
// innodb_flush_log_at_trx_commit = 1 / max_connections = 300 이라고 적어
// 두었는데 이 함수가 부팅마다 뒤집고 있었다 — 설정 파일과 도는 값이 달랐다.
//
// 값은 그대로 두고 자리만 옮겼다 (2026-09-01, 배포 서버에 SET PERSIST).
// 자세한 것은 app.js 의 호출부 자리 주석 참고.
//
// 파사드의 capabilities.serverTuning 은 이 함수 하나를 위한 것이었다.
// 어댑터 선언은 남겨 둔다 — 서버 파라미터를 바꿀 일이 또 생기면 같은
// 관문을 쓰면 되고, 지금 지우면 그 관문이 있었다는 사실이 사라진다.

var PARTS = ['hit', 'ids', 'create', 'read', 'discovery', 'edge', 'acp', 'update', 'counters', 'delete', 'expiry', 'orphan', 'audit', 'console', 'unused', 'trash'];

['common'].concat(PARTS).forEach(function (p) {
    delete require.cache[require.resolve('./sql/' + p)];
});

PARTS.forEach(function (p) {
    var m = require('./sql/' + p);
    Object.keys(m).forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(exports, k)) {
            throw new Error('sql_action: ' + k + ' 를 두 파일이 내보낸다 (mobius/sql/' + p + '.js)');
        }
        exports[k] = m[k];
    });
});
