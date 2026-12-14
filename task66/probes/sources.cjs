// Run from repository root on a92f34cc with Node >=22 and installed TypeScript.
// Real file metadata and Code Style methods. VS Code, JAR responses and tree enumeration use fixtures.
// The S9 candidate is applied to an in-memory copy only.
const fs = require('node:fs'), io = require('node:fs/promises'), p = require('node:path'), assert = require('node:assert/strict');
const ts = require(p.resolve('node_modules/typescript'));
const { pathToFileURL, fileURLToPath } = require('node:url');
class CancellationTokenSource {
    token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };
    dispose() { }
}
const vscode = { CancellationTokenSource, workspace: {}, EventEmitter: class {
        event = () => ({ dispose() { } });
        fire() { }
    }, Uri: { file: pathToFileURL, parse: s => ({ scheme: 'file', fsPath: fileURLToPath(s) }) } };
vscode.workspace.getConfiguration = () => ({ get: (k, v) => v });
vscode.workspace.textDocuments = [];
const mods = { vscode, queryObjectKinds: { queryTableObjectKind: () => undefined }, resolveTypes: { typeCompositions: () => [] }, logger: { logger: { scope: () => ({}) } }, projectLayout: { directoryKey: f => process.platform === 'win32' ? p.resolve(f).toLowerCase() : p.resolve(f), sourceEntry: r => p.join(r.dir, 'Configuration.xml') } };
let stats = {}, calls = [];
for (const name of ['realpath', 'stat', 'readdir', 'lstat']) {
    const fn = io[name];
    io[name] = function (f, ...args) { stats[name] = (stats[name] || 0) + 1; return fn.call(this, f, ...args); };
}

function load(filename, adjust = s => s) {
    const src = adjust(fs.readFileSync(p.resolve('src/features/codeStyle', filename + '.ts'), 'utf8'));
    const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exp = {};
    new Function('exports', 'require', out)(exp, n => n.startsWith('node:') ? require(n) : mods[p.basename(n)] ?? {});
    return mods[p.basename(filename)] = exp;
}
for (const file of ['../../shared/fileVersion', '../../shared/objectPaths', 'core/sourceError', 'core/stableIdentity', 'core/identity', 'core/sourceVersion', 'cache/internal', 'cache/hostCache', 'cache/cache', '../metadata/mdSparrowCache', 'sources/project/projectSource', 'sources/metadata/metadataInventory', 'sources/metadata/queries/queryMetadataDto', 'sources/metadata/rights/roleRightsDto', 'core/metadata/roleRights', 'core/requests/querySourceProjection', 'execution/targetSources', 'core/bslBatch', 'core/sourceScope', 'contracts/diagnostics', 'core/issueIndex', 'core/resultCoverage', 'core/issueStore'])
    load(file);
const root = fs.mkdtempSync(p.join(require('node:os').tmpdir(), 'code-style-66-'));
process.on('exit', () => {
    if (p.dirname(root) === p.resolve(require('node:os').tmpdir()) && /^code-style-66-[a-z0-9]+$/i.test(p.basename(root))) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
const make = (dir, isExtension = false) => ({ dir: p.join(root, dir), format: 'designer', isExtension });
const project = { key: root.toLowerCase(), root, excludedRoots: [], layout: { configuration: make('cf'), extensions: [make('e1', true), make('e2', true)], others: [], testExtensions: [], processors: [], reports: [], testProcessors: [] } };
const { fileUri, sourceRoots } = mods.projectSource;
const roots = sourceRoots(project), cf = roots[0];
const kind = { ru: 'Справочник', en: 'Catalog' }, token = new vscode.CancellationTokenSource().token;
const runtime = { jarPath: 'x.jar', releaseTag: 'test' }, names = { objects: new Map([[kind.ru.toLowerCase(), kind]]), tables: new Map() };
const put = path => { fs.mkdirSync(p.dirname(path), { recursive: true }); fs.writeFileSync(path, 'data'); };
for (const r of roots) {
    put(r.entry);
    fs.mkdirSync(p.join(r.root, 'CommonAttributes'), { recursive: true });
}
const itemPath = p.join(cf.root, 'Catalogs', 'X.xml');
put(itemPath);
const item = { target: { sourceKey: cf.key, name: 'X', metadata: { objectFile: itemPath, schemaVersion: 'V2_17' } }, object: { kind: 'Catalog', name: 'X', sourceKey: cf.key } };
const fileVersion = uri => mods.sourceVersion.persistedVersion(uri);
let answer = 'valid';
mods.mdSparrowBootstrap = { ensureMdSparrowRuntime: async () => runtime };
mods.mdSparrowParams = { runMdSparrowParamsRead: async (_, params) => {
        calls.push(params.op);
        const o = kind.ru + '.X';
        const main = { kind: 'main', name: o, fields: [], params: [] };
        const section = { kind: 'tabularSection', name: o + '.Rows', fields: [], params: [] };
        const tables = {
            valid: [main], section: [section], duplicate: [main, main],
            dropped: [{ kind: 'main', name: o, fields: [] }, section],
            field: [{ ...main, fields: [{}] }], notes: [main], bad: [{}]
        }[answer];
        const dto = params.op === 'cf-md-query-tables' ? { object: o, kind: 'Catalog', tables, ...(answer === 'notes' && { notes: ['incomplete'] }) } : params.op === 'cf-enum-labels' ? { rightsByKind: { Catalog: ['Delete', 'InteractiveDelete'] } } : { objects: [], setForNewObjects: false, setForAttributesByDefault: false, independentRightsOfChildObjects: false };
        return { exitCode: 0, stdout: JSON.stringify(dto) };
    } };

function edit(source, from, to) {
    assert.equal(source.split(from).length, 2, from);
    return source.replace(from, to);
}

function guard(s) {
    s = edit(s, 'const read = async (active: Token) => {', 'let structurallyComplete = false; const read = async (active: Token) => {');
    s = edit(s, 'return queryTables(JSON.parse(result.stdout) as unknown, names,', 'const dto = JSON.parse(result.stdout); const tables = queryTables(dto, names,');
    s = edit(s, 'true, item.object);', 'true, item.object); structurallyComplete = !!tables && tables.length === dto.tables.length && tables.filter(t => t.kind === "main").length <= 1; return tables;');
    return edit(s, 'value => value?.every(', 'value => structurallyComplete && value?.every(');
}
const queries = 'sources/metadata/queries/queryMetadataSource';
const q = new (load(queries).QueryMetadataSource)({}, {}), guarded = new (load(queries, guard).QueryMetadataSource)({}, {}), rightsClass = load('sources/metadata/rights/roleRightsSource').RoleRightsSource;

async function measure(tag, fn) {
    stats = {};
    calls = [];
    const start = performance.now();
    const result = await fn();
    console.log(JSON.stringify({ tag, stats, calls, ms: +(performance.now() - start).toFixed(3) }));
    return result;
}

async function main() {
    const rootVersions = new Map(await Promise.all(roots.map(async (r) => [r.entry, await fileVersion(fileUri(r.entry))])));
    const known = new Map();
    const capture = uri => known.get(uri);
    async function add(file) { known.set(fileUri(file), await fileVersion(fileUri(file))); }
    await add(itemPath);
    const dependencies = [];
    for (const count of [0, 8, 32]) {
        while (dependencies.length < count) {
            const objectFile = p.join(cf.root, 'CommonAttributes', 'F' + dependencies.length + '.xml');
            put(objectFile);
            await add(objectFile);
            dependencies.push({ target: { sourceKey: cf.key, objectType: 'CommonAttribute', metadata: { objectFile } } });
        }
        const layer = (forMember = false) => q.readLayer(item, undefined, { project, snapshot: { roots, dependencies }, rootVersions, runtime, runtimeVersion: 'test', names, kind, revision: 0, fileVersion: capture, token, forMember });
        const cold = await measure('miss-' + count, layer);
        assert(cold[0].complete);
        assert.deepEqual(stats, { stat: 7 * (4 + count) + 4 * count, readdir: 12 });
        const hot = await measure('hit-' + count, layer);
        assert.equal(hot, cold);
        assert.deepEqual(stats, { stat: 5 * (4 + count) + 3 * count, readdir: 9 });
        assert.deepEqual(await measure('member-' + count, () => layer(true)), cold);
        assert.deepEqual(stats, { stat: 6 * (4 + count) + 3 * count, readdir: 9 });
        if (count === 0) {
            for (const [mode, reader] of [['base', q], ['guard', guarded]]) {
                const read = () => reader.readLayer(item, undefined, { project, snapshot: { roots, dependencies }, rootVersions, runtime, runtimeVersion: 'test', names, kind, revision: 0, fileVersion: capture, token, forMember: false });
                for (const scenario of ['section', 'dropped', 'duplicate', 'field', 'notes', 'bad']) {
                    mods.mdSparrowCache.forgetCachedReads();
                    answer = 'valid';
                    calls = [];
                    await read();
                    await read();
                    assert.equal(calls.length, 1);
                    fs.appendFileSync(itemPath, 'x');
                    await add(itemPath);
                    calls = [];
                    answer = scenario;
                    const first = await read();
                    answer = 'valid';
                    const retry = await read();
                    const cached = scenario === 'section' || mode === 'base' && ['dropped', 'duplicate'].includes(scenario);
                    assert.equal(calls.length, cached ? 1 : 2);
                    assert.equal(retry === first, cached);
                    if (!cached)
                        assert.equal(retry[0].kind, 'main');
                    await read();
                    assert.equal(calls.length, cached ? 1 : 2);
                    console.log(JSON.stringify({ mode, scenario, providerCalls: calls.length, cached }));
                }
            }
        }
    }
    const role = p.join(cf.root, 'Roles', 'R.xml'), rights = mods.objectPaths.roleRightsFileOf(role);
    put(role);
    put(rights);
    const target = { sourceKey: cf.key, projectKey: project.key, targetKey: 'R', name: 'R', objectType: 'Role', sourceKind: 'metadata', uri: fileUri(role), metadata: { objectFile: role, configurationFile: cf.entry, schemaVersion: 'V2_17', configurationVersion: rootVersions.get(cf.entry), targetVersion: await fileVersion(fileUri(role)) } };
    const byName = new Map(), byKey = new Map();
    const inventory = { get: async () => ({ byName, byKey, complete: true, objectsComplete: true }) };
    const provider = new rightsClass({}, { inventory });
    const engine = { readRoleRights: provider.read.bind(provider) };
    const sources = new mods.targetSources.TargetSources(project, target, engine, () => 0, mods.targetSources.createConfigurationCache());
    const read = names => sources.request({ kind: 'readRoleRights', selection: { names } }, token, token, target.metadata.targetVersion, 'r');
    const first = await measure('role rights, first', () => read(['Delete']));
    assert.deepEqual(stats, { realpath: 10, stat: 15 });
    await measure('role rights, second rule', () => read(['InteractiveDelete']));
    assert.deepEqual(stats, {});
    const dependenciesR = await sources.dependencies({ ruleId: 'r', usedRoleUris: first.uris, usedRelatedUris: [], usedInputs: [] });
    const config = dependenciesR.filter(d => d.uri === mods.identity.canonicalFileUri(fileUri(cf.entry)));
    console.log('deps', dependenciesR.map(d => [p.basename(mods.projectSource.filePath(d.uri)), d.inventory]));
    const ticket = { project, projectKey: project.key, target, sourceVersion: target.metadata.targetVersion, dependencies: dependenciesR };
    for (const [label, deps] of [['role', dependenciesR], ['descriptor', config], ['ad hoc dedup', dependenciesR.filter(d => d.uri !== mods.identity.canonicalFileUri(target.uri))]]) {
        const v = await measure('verifyCurrentVersions ' + label, () => mods.issueStore.IssueStore.prototype.verifyCurrentVersions({ ...ticket, dependencies: deps }, mods.bslBatch.bslBatchUriResolver()));
        assert.equal(v, true);
        assert.deepEqual(stats, { realpath: 5 * (1 + deps.length), stat: 2 * (1 + deps.length) });
    }
    await measure('role ready S8, versions already captured', () => provider.read(project, target, async (uri) => dependenciesR.find(d => d.uri === mods.identity.canonicalFileUri(uri)).version, token));
    assert.deepEqual(stats, { stat: 10 });
}

async function inventoryProbe() {
    // The candidate changes only the internal S1 fallback for a source outside the current snapshot.
    const { compositionSources } = load('sources/project/sourceOwnership');
    const { MetadataSourceProvider } = load('sources/metadata/metadataSource');
    const { MetadataInventory } = mods.metadataInventory;
    const isolated = load('sources/metadata/metadataInventory', s => edit(s, 'this.provider.enumerate(project, { sourceKeys }, token)', 'this.provider.loadOne(project, source.key, token)')).MetadataInventory;
    const layout = { ...project.layout, extensions: [1, 2, 3, 4].map(i => make('e' + i, true)) };
    const p5 = { ...project, layout };
    const paths = mods.projectSource.prepareProjectSources(p5);
    const base = paths.roots[0];
    const ordered = compositionSources(p5, base, paths).roots;
    assert.equal(ordered.length, 5);
    for (const r of ordered)
        put(r.entry);
    const descriptors = await Promise.all(ordered.map(async (r) => {
        const version = await fileVersion(fileUri(r.entry));
        return { uri: fileUri(r.entry), sourceKey: r.key, projectKey: p5.key, targetKey: r.key, name: p.basename(r.root), isSourceRoot: true, sourceKind: 'metadata',
            objectType: r.kind === 'configuration' ? 'Configuration' : 'ConfigurationExtension',
            metadata: { objectFile: r.entry, configurationFile: r.entry, targetVersion: version, configurationVersion: version } };
    }));
    function createProvider(calls) {
        return Object.assign(Object.create(MetadataSourceProvider.prototype), {
            inventoryRevision: () => 1, fullInventories: new WeakMap(),
            loadOne(project, key, token) {
                const active = this.fullInventories.get(project);
                if (active?.revision === this.inventoryRevision(project.key) && active.sourceKeys && !active.sourceKeys.has(key)) {
                    return this.readInventory(project, { sourceKeys: [key] }, token);
                }
                return this.enumerate(project, { sourceKeys: [key] }, token);
            },
            readInventory: async (_project, selection) => {
                const targets = descriptors.filter(d => !selection.sourceKeys || selection.sourceKeys.includes(d.sourceKey));
                calls.push(targets.map(t => t.name));
                return { complete: true, targets, errors: [] };
            }
        });
    }
    for (const [mode, Inventory] of [['base', MetadataInventory], ['isolated', isolated]])
        for (const order of [[0, 2, 4], [0, 1, 2]]) {
            const selection = { sourceKeys: order.map(i => ordered[i].key) };
            const calls = [];
            const provider = createProvider(calls);
            const inventory = new Inventory(provider, () => 1);
            await provider.enumerate(p5, selection, token);
            for (const [i, r] of ordered.entries()) {
                const result = await inventory.get(p5, r, descriptors[i].metadata.configurationVersion, 1, token);
                assert.equal(result.complete, true);
            }
            assert.equal(calls.length, mode === 'base' && order[1] === 2 ? 5 : 3);
            console.log(JSON.stringify({ mode, enumerations: calls }));
        }
    for (const mode of ['none', 'differentRevision', 'incomplete', 'wrongVersion', 'covered']) {
        const calls = [];
        const provider = createProvider(calls);
        const inventory = new isolated(provider, () => 1);
        const first = descriptors[0];
        const active = { sourceKeys: new Set([first.sourceKey]), revision: 1, inventory: Promise.resolve({ complete: true, targets: [first], errors: [] }) };
        if (mode === 'differentRevision') {
            active.revision = 0;
            active.sourceKeys = new Set([ordered[1].key]);
        }
        if (mode === 'incomplete')
            active.inventory = Promise.resolve({ complete: false, targets: [first], errors: [] });
        if (mode === 'wrongVersion')
            active.inventory = Promise.resolve({ complete: true, targets: [{ ...first, metadata: { ...first.metadata, configurationVersion: 'old' } }], errors: [] });
        if (mode !== 'none')
            provider.fullInventories.set(p5, active);
        const result = await inventory.get(p5, base, first.metadata.configurationVersion, 1, token);
        assert(result.complete);
        assert.equal(calls.length, mode === 'covered' ? 0 : 1);
        const cover = await provider.fullInventoryCovering(p5, [base.key], 1);
        assert(cover?.complete);
        assert.equal(cover.targets[0].metadata.configurationVersion, first.metadata.configurationVersion);
        console.log(JSON.stringify({ mode, loads: calls.length, covered: cover.complete }));
    }
}
module.exports = { project, cf, itemPath, mods, fileUri, fileVersion, token, vscode, load, root, reset: () => { stats = {}; }, counts: () => ({ ...stats }) };
if (require.main === module)
    main().then(inventoryProbe).catch(e => { console.error(e); process.exitCode = 1; });
