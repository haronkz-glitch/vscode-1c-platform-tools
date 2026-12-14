// node external.cjs <java executable> <md-sparrow-0.8.0-all.jar> from the repository root.
const { mods, project, root, token, load, fileUri, fileVersion } = require('./sources.cjs');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const [java, jarPath] = process.argv.slice(2);
assert(java && jarPath);
const runtime = { jarPath, releaseTag: 'v0.8.0' };
const cf = path.join(root, 'sample');
const objectFile = path.join(cf, 'Catalogs', 'Номенклатура.xml'), entry = path.join(cf, 'Configuration.xml');
const definition = path.join(cf, 'DefinedTypes', 'Inner.xml');
const copy = 'src/test/fixtures/codeStyle/task35-platform/cf';
fs.cpSync(copy, cf, { recursive: true });
fs.mkdirSync(path.dirname(definition), { recursive: true });

function inject(file, text) {
    const original = fs.readFileSync(file, 'utf8');
    assert(original.includes('</ChildObjects>'));
    fs.writeFileSync(file, original.replace('</ChildObjects>', text + '</ChildObjects>'));
}
inject(entry, '<DefinedType>Outer</DefinedType><DefinedType>Inner</DefinedType>');
inject(objectFile, '<Attribute uuid="b3133ee1-ec62-46bc-aa51-000000000001"><Properties><Name>External</Name><Type><v8:TypeSet>cfg:DefinedType.Outer</v8:TypeSet></Type></Properties></Attribute>');

function describe(name, type) {
    const id = name === 'Inner' ? '1' : '2';
    fs.writeFileSync(path.join(path.dirname(definition), name + '.xml'), '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20"><DefinedType uuid="b3133ee3-ec62-46bc-aa51-00000000000' + id + '"><Properties><Name>' + name + '</Name><Type>' + type + '</Type></Properties></DefinedType></MetaDataObject>');
}
let commands = 0;
const paramsPath = path.join(root, 'params.json');
mods.mdSparrowParams.runMdSparrowParamsRead = async (_, params) => {
    commands++;
    fs.writeFileSync(paramsPath, JSON.stringify(params));
    const result = spawnSync(java, ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-jar', jarPath, 'read-json', '--params', paramsPath], { windowsHide: true, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    const raw = JSON.parse(result.stdout);
    console.log('JAR', commands, JSON.stringify({ comps: raw.typeCompositions, notes: raw.notes }));
    return { ...result, exitCode: 0 };
};
load('analysis/metadata/resolveTypes');
load('sources/metadata/queries/queryMetadataDto');
const { QueryMetadataSource } = load('sources/metadata/queries/queryMetadataSource');
const source = new QueryMetadataSource({}, {});
const item = { target: { sourceKey: 'cf', name: 'Номенклатура', metadata: { objectFile, schemaVersion: 'V2_20' } }, object: { kind: 'Catalog', name: 'Номенклатура', sourceKey: 'cf' } };
const kind = { ru: 'Справочник', en: 'Catalog' }, names = { objects: new Map([[kind.ru.toLowerCase(), kind]]), tables: new Map(), params: new Map(), standardTabularSections: new Map() };

async function main() {
    const roots = [{ root: cf, key: 'cf', entry, format: 'designer', kind: 'configuration' }];
    const rootVersions = new Map([[entry, await fileVersion(fileUri(entry))]]);
    const fingerprints = new Set(), orig = mods.mdSparrowCache.fileFingerprint;
    mods.mdSparrowCache.fileFingerprint = async (...args) => { const result = await orig(...args); fingerprints.add(result); return result; };
    async function read(forMember = false) {
        const tables = await source.readLayer(item, undefined, { project, snapshot: { roots, dependencies: [] }, rootVersions, runtime, runtimeVersion: runtime.releaseTag, names, kind, revision: 0, fileVersion, token, forMember });
        assert(tables[0].complete);
        const value = tables[0].typeCompositions?.find(c => c.source === 'cfg:DefinedType.Outer')?.types?.[0];
        console.log({ forMember, value, commands });
        return value;
    }
    assert.equal(await read(), undefined);
    describe('Outer', '<v8:TypeSet>cfg:DefinedType.Inner</v8:TypeSet>');
    describe('Inner', '<v8:Type>xs:string</v8:Type>');
    assert.equal(await read(), undefined);
    assert.equal(commands, 1);
    assert.equal(await read(true), 'xs:string');
    mods.mdSparrowCache.forgetCachedReads();
    assert.equal(await read(), 'xs:string');
    describe('Inner', '<v8:Type>xs:decimal</v8:Type>');
    assert.equal(await read(), 'xs:string');
    assert.equal(await read(true), 'xs:decimal');
    mods.mdSparrowCache.forgetCachedReads();
    assert.equal(await read(), 'xs:decimal');
    assert.equal(fingerprints.size, 1);
    console.log({ commands, distinctFingerprints: fingerprints.size });
}
main().catch(e => { console.error(e); process.exitCode = 1; });
