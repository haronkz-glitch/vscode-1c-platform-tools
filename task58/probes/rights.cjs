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
        sourceOwnership: { compositionSources: () => ({ roots: [source], unconfirmedSources: new Set() }) },
        objectPaths: { METADATA_TYPES: [] },
        mdSparrowCache: { runtimeSalt: async () => 'salt' },
        mdSparrowBootstrap: { ensureMdSparrowRuntime: async () => ({ jarPath: 'jar' }) },
        queryObjectKinds: { queryTableObjectKind: () => undefined },
        resolveTypes: { typeRecord: value => value ?? {} },
        isAdopted: { isAdopted: () => false },
    };
    function read(file) {
        let src = execFileSync('git', ['show', ref + ':src/features/codeStyle/' + file + '.ts'], { encoding: 'utf8' });
        if (guard && file.endsWith('/roleRightsSource')) {
            const needle = 'const cache = getOrCreate(this.compositions';
            assert.ok(src.includes(needle));
            src = src.replace(needle, 'if (revision !== this.inventoryRevision(project.key)) { stale(); }\n' + needle);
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
    mods.sourceVersion.verifyDescriptorVersion = fileVersion;
    mods.stableIdentity = { compareText: (a, b) => a.localeCompare(b) };
    mods.objectPaths.objectFile = (_, kind, name) => name;
    mods.objectPaths.roleRightsFileOf = file => file + '.rights';
    mods.mdSparrowParams = { runMdSparrowParamsRead: async (_, { op }) => ({
        exitCode: 0,
        stdout: JSON.stringify(op === 'cf-enum-labels' ? { rightsByKind: { Role: [] } } : {
            objects: [], setForNewObjects: false, setForAttributesByDefault: false, independentRightsOfChildObjects: false,
        }),
    }) };
    mods.mdSparrowCache.cachedByFiles = (_, files, salt, read) => read();
    read('sources/metadata/rights/roleRightsDto');
    read('sources/metadata/rights/roleRightsSource');
    return mods;
}

async function run(ref, guard = false) {
    const mods = load(ref, guard);
    let rev = 1, builds = 0, scans = 0;
    const provider = {
        fullInventoryCovering: async () => {
            scans++;
            return { targets: [root, target('a'), target('b'), target('c')], errors: [], complete: true };
        },
    };
    const inventory = new mods.metadataInventory.MetadataInventory(provider, () => rev);
    const target = name => {
        const uri = path.join(source.root, name);
        return { ...role, name, targetKey: name, uri, metadata: { ...role.metadata, objectFile: uri, schemaVersion: 'v' } };
    };
    const rights = new mods.roleRightsSource.RoleRightsSource({}, { inventory }, () => rev);
    const original = rights.compose.bind(rights);
    rights.compose = (...args) => { builds++; return original(...args); };
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    mods.sourceVersion.verifyDescriptorVersion = async descriptor => {
        if (descriptor.name === 'a') {
            started.resolve();
            await gate.promise;
        }
        return 'v';
    };
    const check = name => rights.read(project, target(name), fileVersion, token);
    const a = check('a').catch(error => error.code);
    await started.promise;
    rev++;
    const b = await check('b');
    gate.resolve('v');
    const error = await a;
    const c = await check('c');

    console.log({ ref, guard, error, same: b.objects === c.objects, builds, scans });
    assert.equal(error, 'staleSource');
    assert.equal(c.status, 'ready');
    assert.equal(b.objects === c.objects, guard);
    assert.equal(builds, guard ? 1 : 3);
}
(async () => {
    await run('52b0645');
    await run('50c9034');
    await run('50c9034', true);
})();