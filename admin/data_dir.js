'use strict';
/**
 * Where the console keeps its result files: admin/data/<sub>/ (gitignored).
 *
 * Used for orphan scan results and the self-test history. Writes go through tmp + rename so a half-written file never shows up in a listing; a broken file is listed as broken rather than silently skipped.
 */
var fs = require('fs');
var path = require('path');
var conf_write = require('../mobius/conf_write');

exports.file = function (dataDir, sub, name) {
    var dir = path.join(dataDir, sub);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, name);
};

exports.writeJson = function (file, obj) {
    conf_write.writeAtomic(file, obj);
};

exports.listJson = function (dataDir, sub) {
    var dir = path.join(dataDir, sub);
    if (!fs.existsSync(dir)) { return []; }
    return fs.readdirSync(dir)
        .filter(function (f) { return /\.json$/.test(f); })
        .map(function (f) {
            var p = path.join(dir, f);
            var st = fs.statSync(p);
            var item = { name: f, path: p, mtime: st.mtimeMs };
            try { JSON.parse(fs.readFileSync(p, 'utf8')); }
            catch (e) { item.broken = true; }
            return item;
        })
        // Newest first, ties broken by name: two files written in the same millisecond share an mtime. A file name is a runId that starts with a UTC timestamp, so descending name order is newest first.
        .sort(function (a, b) { return (b.mtime - a.mtime) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0); });
};

exports.readJson = function (file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
};

exports.keepLatest = function (dataDir, sub, n) {
    exports.listJson(dataDir, sub).slice(n).forEach(function (item) {
        try { fs.unlinkSync(item.path); } catch (e) { /* already gone */ }
    });
};
