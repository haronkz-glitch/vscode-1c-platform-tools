// Intentionally unsafe upper-bound experiment. Demonstrates why !pairChanged cannot authorize reuse.
const assert=require('node:assert/strict');
module.exports=function reuse(source) {
    const anchor='const issues = copyIssues(entry.issues);';
    assert.equal(source.split(anchor).length,2);
    return source.replace('if (status !== \'cancelled\') {\n\t\t\tconst changed = pairChanged(', 'let changed = true; if (status !== \'cancelled\') {\n\t\t\tchanged = pairChanged(')
        .replace(anchor,`if (!changed && previous && status === 'completed' && !unchecked?.length &&
            previous.ticket.target.uri === ticket.target.uri && !previous.uncheckedIssues) {
            for (const [id, partition] of this.issueIndex.byPair.get(key) ?? []) buckets.set(id, {...partition.key});
            this.pairs.set(key,{...previous,ticket:storedTicket,lastSequence:ticket.sequence});
            this.removedAt.delete(key);
            return presentationUris(previous);
        }
        ${anchor}`);
};
