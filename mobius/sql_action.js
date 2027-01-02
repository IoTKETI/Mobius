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

// ── Gathers and exports the per-area files ──
//
// The functions that build SQL live in mobius/sql/<area>.js: hit, ids, create, read, discovery, edge, acp, update,
// counters, delete, expiry, orphan, audit, console, plus unexported pieces shared by several areas (common). This file only
// copies their exports into one object. Callers always require this file and never require a part file directly.
//
// Each part file requires this file at its top and keeps it as _this. The requires are circular, so at that moment it receives this
// exports object still partly filled, and calls into it only after it is complete. Inner calls (_this.insert_lookup(…) etc.) go through
// this object at call time, so a stand-in a test swaps in here (db_sql.update_lookup = …) also applies to inner calls.
// So neither this file nor the part files replace module.exports.
//
// Tests build a new facade (./db) and then delete only this file from require.cache and load it again. The part files must be reloaded
// then as well to see the new facade, so their cache entries are deleted before loading. On the first load they are not cached and nothing happens.
//
// If two files export the same name, this throws: a later one must not silently overwrite an earlier one.


global.max_lim = 2000;

var PARTS = ['hit', 'ids', 'create', 'read', 'discovery', 'edge', 'acp', 'update', 'counters', 'delete', 'expiry', 'orphan', 'audit', 'console', 'unused'];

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
