// node --expose-gc memory.cjs layers1.json
// Serial replay of real leaders only, cycling real SSL 3.1 fixture payloads by key.
// Not a timing model of the host. Heap includes materialized fixture schemas, not UT.
const fs = require('node:fs'), assert = require('node:assert/strict');
const { mods, load, token } = require('./sources.cjs');
load('analysis/metadata/resolveTypes');
const { queryTables } = load('sources/metadata/queries/queryMetadataDto');
const { cachedByFiles, forgetCachedReads } = mods.mdSparrowCache;
const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).filter(x => x.leader && !x.member);
assert(rows.every(x => x.ok && x.full));
const fixture = Object.values(require(require('node:path').resolve('src/test/fixtures/dcs/query-tables-ssl31.json')).objects);
const names = { objects: new Map(), tables: new Map(), standardTabularSections: new Map(), params: new Map() };

function opened(dto) {
    return dto.typeCompositions?.length > 0 || dto.tables.some(t => [...t.params, ...t.fields].some(f => f.type?.typeSets?.some(x => x.startsWith('cfg:DefinedType.') || x.startsWith('cfg:Characteristic.'))));
}

function parse(json) {
    const dto = JSON.parse(json);
    return queryTables(dto, names, dto.object, true, { targetKey: dto.object, sourceKey: 'CF' });
}
const payloads = [];
for (const { description: d } of fixture) {
    names.objects.set(d.object.split('.')[0].toLowerCase(), { en: d.kind, ru: d.object.split('.')[0] });
    const json = JSON.stringify(d);
    const tables = parse(json);
    if (tables?.every(t => t.complete && t.nestedTablesComplete !== false) && tables.length === d.tables.length) {
        payloads.push({ json, open: opened(d) });
    }
}
const assignments = new Map();
for (const x of rows) {
    const k = [x.key, x.rev, x.fp].join('/');
    if (!assignments.has(k))
        assignments.set(k, payloads[assignments.size % payloads.length]);
    x.id = k;
    x.payload = assignments.get(k);
}

function heap() { for (let i = 0; i < 3; i++)
    global.gc(); return process.memoryUsage().heapUsed; }
const mb = x => +(x / 1048576).toFixed(2);

function scope() { return mods.cache.createWeakCache(() => mods.hostCache.createHostCache()); }

async function run(mode, n = rows.length) {
    forgetCachedReads();
    const before = heap();
    let owner = {}, loads = 0, epochs = 0, checks = 0, reads = 0;
    const local = scope();
    const useScope = async () => cachedByFiles('probe-s9-scope', [], ['v0.8.0'], async () => { epochs++; return scope(); }, () => true);
    const start = performance.now();
    for (let i = 0; i < n; i++) {
        const x = rows[i];
        const read = async () => { loads++; return parse(x.payload.json); };
        let tables;
        if (mode === 'fifo100') {
            tables = await cachedByFiles(x.id, [], [x.id], read, () => true);
        }
        else {
            const current = mode === 'direct' ? local : await useScope();
            const cache = current.getOrCompute(owner);
            const closed = mode !== 'closed' || !x.payload.open;
            tables = await cache.getOrCompute(x.id, String(x.fp), token, read, () => closed);
            if (mode === 'pressure' && (i + 1) % 250 === 0) {
                // Force loss of owner after each 250 requests; not an observed S8 schedule.
                for (let j = 0; j < 100; j++)
                    await cachedByFiles('other' + i + '-' + j, [], [], async () => 0, () => true);
            }
        }
        reads++;
        checks += tables.length;
    }
    const cpuAndWallMs = +(performance.now() - start).toFixed(1);
    const retained = heap() - before;
    assert(owner && local);
    const weak = new WeakRef(owner);
    owner = undefined;
    await new Promise(resolve => setImmediate(resolve));
    return { weak, before, mode, reads, loads, epochs, checks, cpuAndWallMs, retainedMiB: mb(retained) };
}

async function main() {
    assert(global.gc);
    console.log({ payloads: payloads.length, closed: payloads.filter(p => !p.open).length, keys: assignments.size });
    await run('warmup', 256);
    for (const mode of ['fifo100', 'direct', 'scope', 'closed', 'pressure']) {
        const { weak, before, ...summary } = await run(mode);
        await new Promise(resolve => setImmediate(resolve));
        const releasedMiB = mb(heap() - before);
        assert.equal(weak.deref(), undefined);
        console.log(JSON.stringify({ ...summary, releasedMiB }));
    }
    const a = await cachedByFiles('reset', [], [], async () => scope(), () => true);
    forgetCachedReads();
    const b = await cachedByFiles('reset', [], [], async () => scope(), () => true);
    assert.notEqual(a, b);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
