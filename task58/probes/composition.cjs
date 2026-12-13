// Run from the repository root with Node 22+ and local TypeScript.
// Real source modules from each Git revision, all service and file data in memory.
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require(require.resolve('typescript', { paths: [process.cwd()] }));

// All consumers remain active in this schedule.
const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
class CancellationTokenSource {
    token = token;
    dispose() {}
}

const source = { kind: 'configuration', key: 'cf', entry: 'cfg', root: 'root' };
const project = { key: 'project', root: 'root' };
const root = {
    uri: 'cfg', isSourceRoot: true, sourceKind: 'metadata', projectKey: 'project',
    sourceKey: 'cf', targetKey: 'cfroot', objectType: 'Configuration', name: 'cfg',
    metadata: { objectFile: 'cfg', configurationFile: 'cfg', configurationVersion: 'v' },
};
const role = {
    ...root, uri: 'role', isSourceRoot: false, targetKey: 'role', objectType: 'Role', name: 'role',
    metadata: { ...root.metadata, objectFile: 'role' },
};
const fileVersion = async () => 'v';

function load(ref, guard) {
    const mods = {
        vscode: { CancellationTokenSource },
        projectSource: {
            fileUri: s => s, filePath: s => s, sameFile: (a, b) => a === b,
            prepareProjectSources: () => ({ sourceForFile: () => source }),
        },
        sourceOwnership: { bslSource: () => source, compositionSources: () => ({ roots: [source], unconfirmedSources: new Set() }) },
        objectPaths: { METADATA_TYPES: [] },
        mdSparrowCache: { runtimeSalt: async () => 'salt' },
        mdSparrowBootstrap: { ensureMdSparrowRuntime: async () => ({ jarPath: 'jar' }) },
        queryObjectKinds: { queryTableObjectKind: () => undefined },
        resolveTypes: { typeRecord: value => value ?? {} },
        isAdopted: { isAdopted: () => false },
    };
    function read(file) {
        let src = execFileSync('git', ['show', ref + ':src/features/codeStyle/' + file + '.ts'], { encoding: 'utf8' });
        if (guard && file.endsWith('/metadataComposition')) {
            const needle = 'const cache = getOrCreate(this.inventories';
            assert.ok(src.includes(needle));
            src = src.replace(needle, 'if (revision !== this.revision(project.key)) { stale(); }\n' + needle);
        }
        const code = ts.transpileModule(src, {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText;
        const ex = {};
        new Function('exports', 'require', code)(ex, k => k.startsWith('node:') ? require(k) : mods[path.basename(k)] ?? {});
        mods[path.basename(file)] = ex;
    }
    read('core/sourceError');
    mods.sourceVersion = { ...mods.sourceError, persistedVersion: fileVersion };
    if (ref !== '52b0645') read('core/cache');
    for (const file of ['sharedMetadataRead', 'metadataInventory', 'composition/metadataLayers', 'composition/metadataComposition']) {
        read('sources/metadata/' + file);
    }
    return mods;
}

async function run(ref, guard = false) {
    const mods = load(ref, guard);
    let rev = 1, builds = 0, scans = 0, reads = 0;
    const provider = {
        fullInventoryCovering: async () => {
            scans++;
            return { targets: [root, role], errors: [], complete: true };
        },
        read: async () => {
            reads++;
            return { dto: { internalName: 'role', kind: 'Role' } };
        },
    };
    const inventory = new mods.metadataInventory.MetadataInventory(provider, () => rev);
    const composition = new mods.metadataComposition.MetadataComposition({}, { inventory, read: provider.read }, () => rev);
    const original = composition.inventory.bind(composition);
    composition.inventory = (...args) => { builds++; return original(...args); };
    const gate = Promise.withResolvers();
    const snapshot = (name, reader = fileVersion) => composition.snapshot(project,
        { projectKey: project.key, sourceKey: source.key, sourceKind: 'bsl', uri: name + '.bsl' }, reader, token, {});
    const group = s => composition.readGroup(project, s, s.byKey.get('role'), fileVersion, token);

    const a = snapshot('a', () => gate.promise).catch(error => error.code);
    rev++;
    const b = await snapshot('b');
    await group(b);
    gate.resolve('v');
    const error = await a;
    const c = await snapshot('c');
    await group(c);

    console.log({ ref, guard, error, revision: c.revision, same: b === c, builds, scans, reads });
    assert.equal(error, 'staleSource');
    assert.equal(c.revision, 2);
    assert.equal(b === c, guard);
    assert.equal(reads, guard ? 1 : 2);
}
(async () => {
    await run('52b0645');
    await run('50c9034');
    await run('50c9034', true);
})();