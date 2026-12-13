import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import type { DeclaredMember } from '../../features/codeStyle/analysis/metadata/metadataMembers';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { metadataMemberTransport, omittedKnownMembers } from '../../features/codeStyle/core/metadataMemberTransport';
import type { SourceRequest } from '../../features/codeStyle/core/targetData';
import type { RuleDefinition } from '../../features/codeStyle/core/types';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { bslStandardAttributes } from '../../features/codeStyle/sources/bslStandardAttributes';
import { projectMembers } from '../../features/codeStyle/sources/metadataMemberProjection';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadataSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, token } from './helpers';
import { metadataRuntime } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const rulePath = fixturePath('codeStyle', 'issue51-members.cjs');
const rule = requireFile(rulePath) as RuleDefinition;
const fixture = fixturePath('codeStyle', 'task35-platform', 'cf');

function attribute(i: number) {
	const suffix = i.toString(16).padStart(12, '0');
	const name = i ? 'Сосед' + i : 'ИНН';
	const type = i ? `<v8:TypeSet>cfg:DefinedType.Отдельный${i}</v8:TypeSet>` :
		'<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>12</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>';
	return `<Attribute uuid="b3133ee1-ec62-46bc-aa51-${suffix}"><Properties><Name>${name}</Name><Type>${type}</Type></Properties></Attribute>`;
}

async function addDefinitions(e: Awaited<ReturnType<typeof environment>>, count: number) {
	const entry = path.join(e.dir, 'Configuration.xml');
	const configuration = await fs.readFile(entry, 'utf8');
	const names = Array.from({ length: count }, (_, i) => 'Отдельный' + (i + 1));
	await fs.writeFile(entry, configuration.replace(/<\/ChildObjects>/u,
		names.map(name => `<DefinedType>${name}</DefinedType>`).join('') + '</ChildObjects>'));
	await Promise.all(names.map((name, i) => e.write(`DefinedTypes/${name}.xml`,
		'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.21">' +
		`<DefinedType uuid="b3133ee3-ec62-46bc-aa51-${i.toString(16).padStart(12, '0')}">` +
		`<Properties><Name>${name}</Name><Type><v8:Type>xs:decimal</v8:Type></Type></Properties></DefinedType></MetaDataObject>`)));
}

suite('Code Style #51: выборка реквизитов', () => {
	test('Проекции не вычисляют соседние типы и различают отсутствие, конфликт и неизвестность', async () => {
		const declared: DeclaredMember[] = Array.from({ length: 200 }, (_, i) => ({
			name: i ? 'Сосед' + i : 'ИНН', aliases: i === 1 || i === 2 ? ['Conflict'] : i ? [] : ['TaxId'],
			kind: 'attribute', description: () => i ? { typeSets: ['cfg:DefinedType.Отдельный' + i] } : { types: ['xs:string'] },
		}));
		const resolutions: string[] = [];
		const resolve = async (field: DeclaredMember) => {
			resolutions.push(field.name);
			return { name: field.name, kind: field.kind, aliases: field.aliases, origin: 'Catalog.Тест',
				type: await resolveValueType(field.description()) };
		};
		const presence = await projectMembers(declared, true, { select: 'presence', names: ['ИНН', 'TaxId', 'taxid', 'Missing'] }, resolve);
		assert.ok(presence.status === 'ready' && 'select' in presence && presence.select === 'presence');
		assert.deepEqual(new Map(presence.fields.map(field => [field.name, field.alternatives[0].state])),
			new Map([['инн', 'present'], ['taxid', 'present'], ['missing', 'absent']]));
		const names = await projectMembers(declared, true, { select: 'names' }, resolve);
		assert.ok(names.status === 'ready' && 'select' in names && names.select === 'names');
		assert.equal(names.names.length, 200);
		assert.deepEqual(resolutions, []);
		const types = await projectMembers(declared, false, { select: 'types', names: ['TaxId', 'Conflict', 'Missing'] }, resolve);
		assert.ok(types.status === 'ready' && 'select' in types && types.select === 'types');
		const alternatives = new Map(types.fields.map(field => [field.name, field.alternatives[0]]));
		assert.equal(alternatives.get('taxid')?.member?.type.alternatives[0].name, 'xs:string');
		assert.equal(alternatives.get('conflict')?.state, 'unknown');
		assert.equal(alternatives.get('conflict')?.incomplete?.key, 'metadata-member-ambiguous');
		assert.equal(alternatives.get('missing')?.state, 'unknown');
		assert.equal(alternatives.get('missing')?.incomplete?.key, 'metadata-composition');
		assert.deepEqual(resolutions, ['ИНН']);
	});

	test('Код и Номер отражают подтверждённые настройки существования и типа', () => {
		for (const [kind, alias, prefix] of [['Catalog', 'Code', 'code'], ['Document', 'Number', 'number']]) {
			const field = (properties: Readonly<Record<string, unknown>>) => bslStandardAttributes(kind, 'Тест', properties)
				.fields.find(member => member.aliases.includes(alias));
			assert.deepEqual(field({ [prefix + 'Length']: '12', [prefix + 'Type']: 'STRING' })?.description(),
				{ types: ['xs:string'], stringQualifiers: { length: 12 } });
			assert.deepEqual(field({ [prefix + 'Length']: 7, [prefix + 'Type']: 'NUMBER' })?.description(),
				{ types: ['xs:decimal'], numberQualifiers: { digits: 7, fractionDigits: 0 } });
			assert.equal(field({ [prefix + 'Length']: 0, [prefix + 'Type']: 'STRING' }), undefined);
			assert.equal(field({})?.availability, 'unknown');
			assert.deepEqual(field({ [prefix + 'Length']: 9 })?.description(), {});
			assert.equal(field({ [prefix + 'Length']: 9 })?.availability, undefined);
		}
	});

	test('После полной выборки псевдоним сохраняет свой факт без повторной отправки типа', async () => {
		const fields: DeclaredMember[] = [
			{ name: 'ИНН', aliases: ['TaxId'], kind: 'attribute', description: () => ({ types: ['xs:string'] }) },
			{ name: 'Другое', aliases: ['ИНН'], kind: 'attribute', description: () => ({ types: ['xs:boolean'] }) },
		];
		const resolve = async (field: DeclaredMember) => ({ name: field.name, kind: field.kind, aliases: field.aliases,
			origin: 'Catalog.Тест', type: await resolveValueType(field.description()) });
		const owner = { kind: 'readMetadataMembers', object: 'Catalog.Тест' } as const;
		const selected = { ...owner, selection: { select: 'types', names: ['taxid', 'инн'] } } as const;
		const calls: Extract<SourceRequest, { kind: 'readMetadataMembers' }>[] = [];
		const request = metadataMemberTransport(async (_id, req) => {
			assert.equal(req.kind, 'readMetadataMembers');
			calls.push(req);
			const response = omittedKnownMembers(req, await projectMembers(fields, true, req.selection, resolve));
			if (Array.isArray(req.knownNames) && req.knownNames.length) {
				assert.ok('fields' in response);
				assert.deepEqual(response.fields, []);
			}
			return response;
		});
		await request('full', owner);
		const result = await request('types', selected);
		const independent = await projectMembers(fields, true, selected.selection, resolve);
		assert.deepEqual(result, independent);
		assert.deepEqual(calls[1].knownNames, ['taxid', 'инн']);
	});

	test('На прогретом инвентаре ИНН стоит одинаково среди 1 и 200 объявлений', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(120_000);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		const engine = new CodeStyleEngine();
		const bindings = new Map([[rule.id, {
			id: rule.id, kind: 'module' as const, definitionRevision: 1, path: rulePath, fingerprint: fingerprint(rulePath),
		}]]);
		const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker.prototype;
		const inbound = mock.method(worker, 'emit');
		const outbound = mock.method(worker, 'postMessage');
		const samples = new Map<string, { bytes: number; dependencies: unknown; responses: number }>();
		try {
			await pool.start();
			let sequence = 0;
			for (const width of [1, 200]) {
				const e = await environment();
				const config = metadataRuntime(e.root, jar);
				try {
					await fs.cp(fixture, e.dir, { recursive: true });
					const catalog = path.join(e.dir, 'Catalogs/Номенклатура.xml');
					const xml = await fs.readFile(catalog, 'utf8');
					await fs.writeFile(catalog, xml.replace(/<ChildObjects>[\s\S]*?<\/ChildObjects>/u,
						'<ChildObjects>' + Array.from({ length: width }, (_, i) => attribute(i)).join('') + '</ChildObjects>'));
					const partner = path.join(e.dir, 'Catalogs/Контрагенты.xml');
					if (width === 1) {
						const description = await fs.readFile(partner, 'utf8');
						await fs.writeFile(partner, description.replace(/<\/ChildObjects>/u,
							attribute(0).replace('b3133ee1', 'b3133ee2')
								.replace(/<Type>.*?<\/Type>/u, '<Type><v8:Type>xs:decimal</v8:Type></Type>') + '</ChildObjects>'));
					} else { await addDefinitions(e, width - 1); }
					const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
					const bsl = new BslSourceProvider(provider);
					const inventory = await provider.enumerate(e.project, {}, token);
					assert.ok(inventory.complete, JSON.stringify(inventory.errors));
					const original = provider.read.bind(provider);
					// md-sparrow 0.8.0 не выдаёт состав DefinedType в свойствах Designer.
					const properties = mock.method(provider, 'read', async (...args: Parameters<typeof original>) => {
						const [, target] = args;
						if (target.objectType !== 'DefinedType') { return original(...args); }
						return { kind: 'metadata' as const, uri: target.uri, version: target.metadata!.targetVersion!,
							dto: { kind: 'definedType', internalName: target.name!, definedType: { type: { types: ['xs:decimal'] } } } };
					});
					const projections = ['empty', 'presence', 'types', 'names', 'full'];
					if (width === 1) { projections.push('compound'); }
					for (const select of projections) {
						const settings = { [rule.id]: { ...effective, options: { select, width } } };
						inbound.mock.resetCalls();
						outbound.mock.resetCalls();
						properties.mock.resetCalls();
						const start = performance.now();
						const result = await engine.checkTarget(e.project, e.target, bsl, [rule], settings, token,
							() => 0, undefined, undefined, { runId: 'members-' + ++sequence, bindings, pool,
								dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() });
						const elapsedMs = performance.now() - start;
						assert.equal(result.pairs.length, 1);
						const [pair] = result.pairs;
						assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
						const requests = inbound.mock.calls.flatMap(({ arguments: [event, value] }) => {
							const message = value as WorkerMessage;
							return event === 'message' && message.type === 'sourceRequest' && message.request.kind === 'readMetadataMembers'
								? [message.requestId] : [];
						});
						const replies = outbound.mock.calls.flatMap(({ arguments: [value] }) => {
							const message = value as HostMessage;
							return message.type === 'sourceResponse' && message.ok && requests.includes(message.requestId) ? [message.value] : [];
						});
						const bytes = replies.reduce((sum, response) => sum + serialize(response).length, 0);
						const neighborReads = properties.mock.calls.filter(({ arguments: [, target] }) => /^Отдельный/u.test(target.name ?? '')).length;
						const dependencies = pair.dependencies.map(dep =>
							[decodeURI(dep.uri).split('/configuration/').at(-1), dep.version === null, dep.inventory ?? false]);
						if (select === 'empty') {
							assert.equal(requests.length + properties.mock.callCount() + dependencies.length, 0);
						} else if (select !== 'compound') {
							assert.equal(requests.length, 1);
						}
						if (select === 'presence' || select === 'types' || select === 'names') {
							assert.ok(!dependencies.some(([file]) => typeof file === 'string' && /отдельный/i.test(file)));
							assert.equal(neighborReads, 0);
						}
						if (select === 'full') { assert.equal(neighborReads, width - 1); }
						if (select === 'presence' || select === 'types') {
							assert.ok(!JSON.stringify(replies).includes('Сосед'));
							const measured = { bytes, dependencies, responses: replies.length };
							if (width === 1) { samples.set(select, measured); }
							else { assert.deepEqual(measured, samples.get(select)); }
						}
						const host = await engine.checkTarget(e.project, e.target, bsl, [rule], settings, token, () => 0);
						assert.deepEqual(host.pairs, result.pairs);
						console.log('Issue51 members ' + JSON.stringify({ select, width, bytes, requests: requests.length,
							neighborReads, dependencies: dependencies.length, absentDependencies: dependencies.filter(([, missing]) => missing).length, elapsedMs }));
					}
				} finally {
					config.mock.restore();
					await e.cleanup();
				}
			}
		} finally {
			inbound.mock.restore();
			outbound.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
		}
	});
});
