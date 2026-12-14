// In-memory scheduling experiment on a92f34cc. Run node batch.cjs from the repository root.
const assert = require('node:assert/strict'), io = require('node:fs/promises');
const { project, cf, itemPath, mods, fileUri, fileVersion, token, vscode, reset, counts } = require('./sources.cjs');
const { IssueStore } = mods.issueStore;
const keyFor = mods.identity.canonicalFileUri;
const id = t => JSON.stringify([t.projectKey, t.ruleId, t.target.targetKey]);
const setup = async (n) => {
    const target = { projectKey: project.key, sourceKey: cf.key, targetKey: 'X', sourceKind: 'metadata', objectType: 'Catalog', name: 'X', uri: fileUri(itemPath),
        metadata: { objectFile: itemPath, configurationFile: cf.entry, targetVersion: await fileVersion(fileUri(itemPath)), configurationVersion: await fileVersion(fileUri(cf.entry)) } };
    const store = new IssueStore();
    const ids = Array.from({ length: n }, (_, i) => 'R' + i);
    store.setRuleRevisions(project.key, Object.fromEntries(ids.map(k => [k, '1'])));
    const tickets = ids.map(ruleId => store.ticket({ project, projectKey: project.key, target, runId: 'R', sequence: 2, ruleId, ruleDefinitionRevision: 1, settingsRevision: '1', sourceVersion: '', cancellation: { ...token } }));
    return { store, tickets };
};

async function base(store, tickets) {
    const applied = [];
    for (const t of tickets)
        applied.push(await store.deactivatePair(t));
    return applied;
}
// Candidate for a contiguous skipped descriptor-only run. The planner must split on other statuses.
// Keep the first result even on I/O failure. Verify later tickets independently after any barrier.

async function batch(store, tickets) {
    const first = tickets[0];
    const m = first.target.metadata;
    if (tickets.length < 2 || !m?.targetVersion || !m.configurationVersion || first.target.sourceKind !== 'metadata' ||
        tickets.some(t => t.target !== first.target || t.project !== first.project || t.runId !== first.runId || t.sequence !== first.sequence ||
            t.projectKey !== first.projectKey || t.sourceVersion || t.dependencies.length || store.pairs.has(id(t))) ||
        new Set(tickets.map(t => t.ruleId)).size !== tickets.length || !store.isTicketCurrent(first, false, keyFor)) {
        return base(store, tickets);
    }
    const canonical = mods.bslBatch.bslBatchUriResolver();
    const uri = fileUri(m.configurationFile), generation = store.fileGenerationForKey(canonical(uri));
    const versioned = t => ({ ...t, sourceVersion: m.targetVersion, dependencies: [{ uri, version: m.configurationVersion, generation }] });
    const checked = versioned(first), applied = [];
    const ok = await store.verifyCurrentVersions(checked, canonical, true);
    if (ok !== true || !store.isTicketCurrent(checked, false, canonical)) {
        return [store.retryChangedInput(checked, canonical, ok === 'appeared'), ...await base(store, tickets.slice(1))];
    }
    for (const [i, t] of tickets.entries()) {
        const ticket = versioned(t);
        if (!store.isTicketCurrent(ticket, false, canonical) || store.pairs.has(id(t))) {
            return [...applied, ...await base(store, tickets.slice(i))];
        }
        const uris = store.applyEntry({ ticket, status: 'skipped', issues: [] }, new Map(), canonical);
        assert.equal(uris.length, 0);
        applied.push(true);
    }
    return applied;
}

function snapshot(store) {
    return structuredClone([store.skipped, store.skippedByUri, store.byUri, store.removedAt, store.coverage.projects,
        [...store.pairs.entries()].map(([key, pair]) => [key, pair.status, pair.stale, pair.lastSequence])]);
}

async function scenario(method, mode) {
    const { store, tickets } = await setup(7);
    const events = [];
    store.emitter.fire = e => events.push(['change', e]);
    store.dependencyChanged.fire = e => events.push(['retry', e]);
    if (mode === 'previous') {
        const t = tickets[2];
        assert(await store.commit({ ...t, sourceVersion: t.target.metadata.targetVersion, sequence: 1, dependencies: [{ uri: fileUri(cf.entry), version: t.target.metadata.configurationVersion, generation: 0 }] }, []));
    }
    if (mode === 'cancelBefore')
        tickets[0].cancellation.isCancellationRequested = true;
    if (mode === 'dirty')
        vscode.workspace.textDocuments = [{ uri: { scheme: 'file', toString: () => fileUri(itemPath) }, isDirty: true }];
    const original = io.realpath;
    let first = true;
    io.realpath = async (...args) => {
        if (first) {
            first = false;
            if (mode === 'cancel')
                tickets[3].cancellation.isCancellationRequested = true;
            if (mode === 'cancelFirst')
                tickets[0].cancellation.isCancellationRequested = true;
            if (mode === 'settings')
                store.setRuleRevisions(project.key, { R2: '2' });
            if (mode === 'configuration')
                store.generation.set(keyFor(fileUri(cf.entry)), 1);
            if (mode === 'target')
                store.generation.set(keyFor(fileUri(itemPath)), 1);
            if (mode === 'newer')
                store.removedAt.set(id(tickets[4]), 3);
            if (mode === 'fileChanged')
                await io.appendFile(cf.entry, 'changed');
            if (mode === 'failure')
                throw new Error('transient');
            if (mode === 'disabled') {
                store.sourceScope.apply(project.key, new Set());
                store.sourceScope.apply(project.key, new Set([cf.key]));
            }
        }
        return original(...args);
    };
    try {
        const result = await method(store, tickets);
        return { result, events, state: snapshot(store) };
    }
    finally {
        io.realpath = original;
        vscode.workspace.textDocuments = [];
    }
}

async function run() {
    for (const mode of ['same', 'previous', 'cancelBefore', 'cancel', 'cancelFirst', 'settings', 'configuration', 'target', 'newer', 'failure', 'dirty', 'disabled', 'fileChanged']) {
        const a = await scenario(base, mode), b = await scenario(batch, mode);
        assert.deepEqual(b, a, mode);
        console.log(mode, b.result.map(Number).join(''), b.events.length);
    }
    for (const n of [5, 7, 8]) {
        const { store, tickets } = await setup(n);
        const durations = [[], []], operations = [];
        for (let i = 0; i < 26; i++) {
            let prior;
            for (const j of i % 2 ? [0, 1] : [1, 0]) {
                const fn = j ? batch : base;
                reset();
                const start = performance.now();
                const result = await fn(store, tickets);
                const ms = performance.now() - start;
                assert(result.every(Boolean));
                operations[j] = counts();
                assert.deepEqual(operations[j], { realpath: 10 * (j ? 1 : n), stat: 4 * (j ? 1 : n) });
                const state = snapshot(store);
                if (prior)
                    assert.deepEqual(state, prior);
                prior = state;
                if (i >= 5)
                    durations[j].push(ms);
            }
        }
        const medians = durations.map(d => d.sort((a, b) => a - b)[10]);
        console.log(JSON.stringify({ n, operations, medians }));
    }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
