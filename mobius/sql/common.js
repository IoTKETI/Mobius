// Functions and constants shared by several parts and not exported; one part of mobius/sql_action.js.
// sql_action does not gather them. The part files require them by name (var put_r3 = common.put_r3).

// Adds the values of the Release 3 columns (migrations/024) to row.
//
// An attribute that was not sent (undefined) is left out with its column, because a DB without migration 024 does not have the column; resource.js rejects the new attributes there (400-25), so create and update work either way. With 024 an attribute that was not sent stays NULL. null means delete (resource.null_on_update) and is written as NULL. Lists and complex types are JSON text.
function put_r3(row, obj, cols, json_cols) {
    cols.forEach(function (c) {
        if (obj[c] === undefined) {
            return;
        }
        if (obj[c] === null) {
            row[c] = null;
            return;
        }
        row[c] = (json_cols.indexOf(c) >= 0) ? JSON.stringify(obj[c]) : obj[c];
    });
    return row;
}

// Release 3 columns (024) of the hand-written insert and update functions. For the table-driven ones (BODY_TABLES, BODY_UPDATES) they are the fourth column.
var ACP_R3 = ['adri', 'apri', 'airi'];
var AE_R3 = ['esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape'];
var AE_R3_JSON = ['esi', 'scp', 'ape'];

// Subscription rl (rateLimit) is an object, so it is written as a JSON string; bound as it is, it would become "[object Object]" or break the statement.
// A value that was not sent is an empty string. makeObject in resource.js parses it when read.
function rl_text(rl) {
    if (rl === undefined || rl === null || rl === '') {
        return '';
    }
    return (typeof rl === 'string') ? rl : JSON.stringify(rl);
}

// Key condition in (ct, ri) order: after (asc) or before (desc) the given row. The (pi, ty, ct) index holds the PK ri as well, so it is read as a range. Written out instead of the tuple comparison (ct, ri) > (?, ?) so both backends use the index.
function keyset(qb, direction, after) {
    if (!after) { return qb; }
    var op = (direction === 'desc') ? '<' : '>';
    return qb.andWhere(function () {
        this.where('ct', op, after.ct).orWhere(function () {
            this.where('ct', after.ct).andWhere('ri', op, after.ri);
        });
    });
}

// Reads a global safely: a bare reference to a missing global throws ReferenceError synchronously. The admin console does not require app.js, so usespid may be absent.
function g(name) {
    return (typeof global[name] === 'string') ? global[name] : '';
}

exports.put_r3 = put_r3;
exports.rl_text = rl_text;
exports.ACP_R3 = ACP_R3;
exports.AE_R3 = AE_R3;
exports.AE_R3_JSON = AE_R3_JSON;
exports.keyset = keyset;
exports.g = g;
