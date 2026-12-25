import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { formModuleFacts } from '../../features/codeStyle/analysis/forms/moduleFacts';
import { createDataPathResolver } from '../../features/codeStyle/analysis/forms/dataPaths';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { fixture } from './composition53Fixture';
import { environment, token, type Environment } from './helpers';
import { metadataWriter } from './roleRightsFormats';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';

const exec = promisify(execFile);
const doc = 'Document.Sale';
const rows = ['Principal', 'Interest', 'Repayment'];
function metadataApi(e: Environment, provider: SourceProvider) {
	const host = new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
	const target = new TargetMetadata(e.target, async (id, req) => structuredClone(await host.request(req, token, token, id)));
	return target.forRule('line-number', new Set(), new Set(), () => {}, p => p, true);
}
function paths(e: Environment, provider: SourceProvider, code: string) {
	let moduleReads = 0;
	const resolve = createDataPathResolver({ metadata: metadataApi(e, provider), check: () => {}, moduleFacts: async () => {
		moduleReads++;
		return formModuleFacts(analyzeBsl({ uri: e.target.uri, version: 'v1', text: code }, token));
	} });
	return { resolve: (path: string, itemName = 'Field') => resolve({ key: itemName, itemName, rawPath: path,
		rootsClosed: true, rootFound: true, type: { types: ['cfg:DocumentObject.Sale'] } }), reads: () => moduleReads };
}
suite('Task107: standard line number of a confirmed tabular section', () => {
	test('C2/C4: confirmed paths, aliases, actual dynamic assignment, conflict, missing section and collision', async function () {
		this.timeout(15_000);
		const e = await environment();
		try {
			const { provider, add, version } = await fixture(e);
			await add(doc, { tabularSections: [...rows.map(name => ({ name, attributes: [] })),
				{ name: 'Duplicate' }, { name: 'Duplicate' }, { name: 'Borrowed', objectBelonging: 'Adopted' },
				{ name: 'Collision', attributes: [{ name: 'LineNumber', type: { types: ['xs:string'] } }] }] });
			for (const code of ['', 'Процедура P()\nОповещение = Новый ОписаниеОповещения("Ответ", ЭтотОбъект);\nКонецПроцедуры',
				'Процедура P()\nЭлементы.Field.ПутьКДанным = "X";\nКонецПроцедуры']) {
				const api = paths(e, provider, code);
				for (const name of rows) {
					for (const alias of ['LineNumber', 'номерстроки']) {
						assert.equal((await api.resolve(`Объект.${name}.${alias}`)).state, 'present');
					}
				}
				assert.equal(api.reads(), 0);
			}
			for (const [body, state] of [['', 'missing'], ['Items.Field.DataPath = "X";', 'unknown'],
				['Элементы.Other.ПутьКДанным = "X";', 'missing'], ['P(ЭтотОбъект);', 'unknown']]) {
				const api = paths(e, provider, `Процедура P()\n${body}\nКонецПроцедуры`);
				assert.equal((await api.resolve('Объект.Principal.LineNumbber')).state, state);
			}
			for (const section of ['Missing', 'Duplicate', 'Borrowed', 'Collision']) {
				const r = await provider.readMetadataMembers(e.project, e.target, doc, section, version, token, undefined,
					{ select: 'presence', names: ['LineNumber'] });
				assert.ok(r.status === 'ready' && 'fields' in r);
				assert.equal(r.fields[0].alternatives[0].state, 'unknown', section);
			}
			const typo = await paths(e, provider, '').resolve('Объект.LineNumber');
			assert.equal(typo.state, 'missing');
			// An effective borrowed section matched only by name lacks original UUID proof.
			const layered = await fixture(e);
			await layered.add(doc, { uuid: 'O', tabularSections: [{ name: 'SharedRows' }, { name: 'MissingReference', uuid: 'Y' }, { name: 'ConfirmedRows', uuid: 'Z' }] });
			await layered.add(doc, { extendedConfigurationObject: 'O', tabularSections: [{ name: 'SharedRows', objectBelonging: 'Adopted', extendedConfigurationObject: 'X' },
				{ name: 'MissingReference', objectBelonging: 'Adopted' },
				{ name: 'ConfirmedRows', objectBelonging: 'Adopted', extendedConfigurationObject: 'Z' }] }, 'x');
			for (const [section, state] of [['SharedRows', 'unknown'], ['MissingReference', 'unknown'], ['ConfirmedRows', 'present']]) {
				const result = await layered.provider.readMetadataMembers(e.project, e.target, doc, section, layered.version, token, undefined,
					{ select: 'presence', names: ['LineNumber', 'НомерСтроки'] });
				assert.ok(result.status === 'ready' && 'fields' in result);
				assert.deepEqual(result.fields.map(f => f.alternatives[0].state), [state, state]);
				const full = await layered.provider.readMetadataMembers(e.project, e.target, doc, section, layered.version, token);
				assert.ok(full.status === 'ready' && 'members' in full);
				assert.equal(full.members.some(m => m.aliases.includes('LineNumber')), state === 'present');
			}
			// A confirmed row reference is insufficient if the containing borrowed object is name-only.
			const ownerOnly = await fixture(e);
			await ownerOnly.add(doc, { uuid: 'O', tabularSections: [{ name: 'Rows', uuid: 'X' }] });
			await ownerOnly.add(doc, { tabularSections: [{ name: 'Rows', objectBelonging: 'Adopted', extendedConfigurationObject: 'X' }] }, 'x');
			const ownerUnknown = await ownerOnly.provider.readMetadataMembers(e.project, e.target, doc, 'Rows', ownerOnly.version, token, undefined,
				{ select: 'presence', names: ['LineNumber'] });
			assert.ok(ownerUnknown.status === 'ready' && 'fields' in ownerUnknown);
			assert.equal(ownerUnknown.fields[0].alternatives[0].state, 'unknown');

		} finally { await e.cleanup(); }
	});
	test('C1/C3: real MD-Sparrow, old export, empty sections, selection via transport and changed owner file', async function () {
		const jarPath = process.env.MD_SPARROW_JAR;
		if (!jarPath) { this.skip(); return; }
		this.timeout(120_000);
		const e = await environment();
		const runtime = { java: process.env.MD_SPARROW_JAVA ?? 'java', javaVersion: 25, jarPath };
		const reads = new class extends DataReads {
			readonly calls: string[] = [];
			override async read(...args: Parameters<DataReads['read']>) {
				this.calls.push(args[2].op);
				return super.read(...args);
			}
		}(async () => {});
		try {
			const write = metadataWriter(e.write, 'designer');
			await write('Configuration', 'Configuration', 1, '<Document>Sale</Document>');
			const table = (name: string, i: number) => `<TabularSection uuid="00000000-0000-4000-8000-00000000000${i}"><Properties><Name>${name}</Name><StandardAttributes><xr:StandardAttribute name="LineNumber"/></StandardAttributes></Properties></TabularSection>`;
			const file = await write('Document', 'Sale', 2, rows.map((name, i) => table(name, i + 3)).join(''));
			const params = await e.write('structure-params.json', JSON.stringify({ op: 'cf-md-object-structure-get', objectXml: file, schemaVersion: 'V2_21' }));
			const { stdout } = await exec(process.env.MD_SPARROW_JAVA ?? 'java', ['-jar', jarPath, 'read-json', '--params', params]);
			const structure = JSON.parse(stdout) as { tabularSections: {name: string; standardAttributes: string[]}[] };
			assert.deepEqual(structure.tabularSections.map(t => t.name), rows);
			assert.ok(structure.tabularSections.every(t => t.standardAttributes.includes('LineNumber')));
			reads.set(e.project.key, { runtime, stamp: 1, support: true, storage: e.root });
			const provider = new MetadataSourceProvider(reads, reads.tree, key => e.store.inventoryRevision(key));
			const api = metadataApi(e, provider);
			const root = await api.resolveType({ types: ['cfg:DocumentObject.Sale'] });
			assert.ok(root.status === 'ready' && root.complete);
			for (const name of rows) {
				const section = await api.resolveMember(root.type, name);
				assert.ok(section.status === 'ready');
				const row = section.member.present[0]?.member?.rowType;
				assert.ok(row);
				for (const alias of ['LineNumber', 'НомерСтроки']) {
					const member = await api.resolveMember(row, alias);
					assert.ok(member.status === 'ready' && member.complete, JSON.stringify(member));
					assert.equal(member.member.present[0].member?.kind, 'standardAttribute');
					assert.equal(member.member.present[0].member?.owner?.fullName, doc);
					assert.equal(member.member.present[0].member?.type.alternatives[0].name, 'xs:decimal');
				}
				const selected = await api.members(row, { select: 'presence', names: ['LineNumber', 'Ref'] });
				assert.ok(selected.status === 'ready' && selected.fields.find(f => f.name === 'ref')?.alternatives[0].state === 'absent');
				const typed = await api.members(row, { select: 'types', names: ['LineNumber'] });
				assert.ok(typed.status === 'ready' && typed.fields[0].complete);
				const names = await api.members(row, { select: 'names' });
				assert.ok(names.status === 'ready' && names.names.includes('НомерСтроки'));
				const all = await api.members(row);
				assert.ok(all.status === 'ready' && all.members.filter(m => m.name === 'НомерСтроки').length === 1);
			}
			assert.ok(!reads.calls.includes('cf-md-object-structure-get'));
			const before = await persistedVersion(e.target.uri);
			const previous = await fs.readFile(file, 'utf8');
			await fs.writeFile(file, previous.replace('<Name>Principal</Name>', '<Name>Renamed</Name>'));
			reads.fileChanged(file, false);
			e.store.bumpInventory(e.project.key);
			await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
			assert.notEqual((await paths(e, provider, '').resolve('Объект.Principal.LineNumber')).state, 'present');
			assert.equal(await persistedVersion(e.target.uri), before);
		} finally { await reads.stop('now'); reads.dispose(); await e.cleanup(); }
	});
});
