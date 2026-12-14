// Diagnostic A/B transform only, input src/features/codeStyle/core/issueStore.ts at a92f34cc.
const assert = require('node:assert/strict');
module.exports = function versions(source) {
    function replace(from, to) {
        assert.equal(source.split(from).length, 2, from);
        source = source.replace(from, to);
    }
    replace('private replacePair(', `private readonly expectedVersions = new Map<string, Map<string | null, number>>();
    private countVersions(pair: StoredPair, delta: 1 | -1): void {
        if (pair.stale) { return; }
        const adjust = (uri: string, version: string | null) => {
            const counts = this.expectedVersions.get(uri) ?? new Map<string | null, number>();
            const n = (counts.get(version) ?? 0) + delta;
            if (n < 0) { throw new Error('Unexpected version count'); }
            if (n) { counts.set(version, n); } else { counts.delete(version); }
            if (counts.size) { this.expectedVersions.set(uri, counts); } else { this.expectedVersions.delete(uri); }
        };
        if (pair.ticket.sourceVersion) { adjust(pair.uris.target, pair.ticket.sourceVersion); }
        for (const dep of pair.ticket.dependencies) { adjust(pair.uris.keys.get(dep.uri)!, dep.version); }
    }
    private replacePair(`);
    replace('if (previous) {' + source.match(/if \(previous\) \{(\s+this\.issueIndex\.remove\(key, buckets\);)/)[1], 'if (previous) { this.countVersions(previous, -1); this.issueIndex.remove(key, buckets);');
    replace('for (const uri of next.uris.indexed)', 'this.countVersions(next, 1); for (const uri of next.uris.indexed)');
    replace('pair.stale = true;', 'this.countVersions(pair, -1); pair.stale = true;');
    replace("if (status === 'skipped') { previous.stale = true; }",
        "if (status === 'skipped') { this.countVersions(previous, -1); previous.stale = true; }");
    replace('this.byUri.clear();', 'this.byUri.clear(); this.expectedVersions.clear();');
    replace('for (const id of this.byUri.get(file) ?? []) {', `const counts = this.expectedVersions.get(file);
                if (version !== undefined && counts?.size === 1 && counts.has(version)) { continue; }
                for (const id of this.byUri.get(file) ?? []) {`);
    return source;
};
