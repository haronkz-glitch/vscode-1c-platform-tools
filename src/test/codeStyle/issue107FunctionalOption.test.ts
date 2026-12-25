import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import { createContextAssignmentResolver } from '../../features/codeStyle/analysis/forms/contextAssignments';
import type { FormContextProjection } from '../../features/codeStyle/contracts/form';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import type { MetadataObjectIdentity } from '../../features/codeStyle/contracts/targets';
import { validTypeDescription } from '../../features/codeStyle/core/requests/metadataRequest';
import { validPropertyPath } from '../../features/codeStyle/core/metadata/metadataPropertySelection';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { DataSession } from '../../features/codeStyle/workers/dataSession';
import type { Usage } from '../../features/codeStyle/workers/dataProtocol';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { environment, token } from './helpers';
import { fixture as compositionFixture } from './composition53Fixture';
import { metadataRuntime, roleFixture } from './roleRightsFormats';

const uri = 'file:///Module.bsl';
const form: FormContextProjection = {
	own: true, rootsComplete: true, mainCertain: true, compatibilityMode: 'Version8_3_21',
	attributes: [{ name: 'Flag', key: 'flag', types: { types: ['xs:boolean'] } },
		{ name: 'Count', key: 'count', types: { types: ['xs:decimal'] } }],
};
function facts(rhs: string, name = 'Flag', extra = '') {
	return assignmentFacts(analyzeBsl({ uri, version: '1',
		text: '&AtServer\nProcedure Open()\n' + name + ' = ' + rhs + ';\nEndProcedure\n' + extra }, token)).assignments[0];
}
function identity(kind: string, name: string): MetadataObjectIdentity {
	return { sourceKey: 'cf', targetKey: kind + '.' + name, kind, name,
		fullName: kind + '.' + name, displayName: name, uri: 'file:///' + kind + '/' + name };
}
function mockProperties(raw: unknown, location: unknown = 'Constant.Storage', options: { incomplete?: boolean; badIdentity?: boolean } = {}) {
	const calls: [string, unknown][] = [];
	const properties: MetadataApi['properties'] = async (ref, selection) => {
		assert.equal(typeof ref, 'string');
		const [kind, name] = (ref as string).split('.');
		calls.push([ref as string, selection]);
		const object = identity(kind, options.badIdentity ? name + 'Other' : name);
		return {
			status: 'ready', object, complete: !options.incomplete,
			properties: { kind, internalName: name, ...(kind === 'FunctionalOption'
				? { scalars: { Location: location as string } } : { constant: { type: raw } }) },
		};
	};
	return { calls, properties, resolveType: async (): Promise<never> => assert.fail('Unexpected type/tree read') };
}

suite('Task107: functional option assignment facts', () => {
	test('A1: literal RU/EN calls through actual syntax facts; exact type and per-consumer cache', async () => {
		for (const [rhs, type, lhs, expected] of [
			['ПолучитьФункциональнуюОпцию("Опция")', 'xs:boolean', 'Flag', 'Boolean'],
			['(getFUNCTIONALOPTION(\n"Опция"))', 'xs:decimal', 'Count', 'Number'],
		]) {
			const metadata = mockProperties({ types: [type] });
			const resolve = createContextAssignmentResolver(metadata);
			const a = facts(rhs, lhs);
			assert.equal(a.rhsFunctionalOption, 'Опция');
			assert.equal(a.rhsCertain, false);
			for (let i = 0; i < 2; i++) {
				const result = await resolve(a, uri, form);
				assert.equal(result.key, a.key);
				assert.deepEqual(result.location.range, a.range);
				assert.equal(result.actualType, expected);
				assert.equal(result.compatibility, 'compatible');
				assert.equal(result.reason, undefined);
			}
			assert.deepEqual(metadata.calls, [
				['FunctionalOption.Опция', { select: ['scalars.Location'] }],
				['Constant.Storage', { select: ['constant.type'] }],
			]);
			await createContextAssignmentResolver(metadata)(a, uri, form);
			assert.equal(metadata.calls.length, 4, 'second consumer observes own reads');
		}
	});

	test('A2: only confirmed literal calls, properties and primitive declarations; never enumerate or guess', async () => {
		const a = facts('GetFunctionalOption("Flag")');
		assert.ok(a.rhsFunctionalOption);
		for (const [raw, location, opts] of [
			[{ types: ['xs:boolean', 'xs:string'] }, 'Constant.Storage', {}],
			[{ types: ['cfg:AnyIBRef'] }, 'Constant.Storage', {}],
			[{ types: ['xs:boolean'], typeIds: ['00000000-0000-0000-0000-000000000000'] }, 'Constant.Storage', {}],
			[{ types: ['xs:boolean'], typeSets: ['cfg:DefinedType.X'] }, 'Constant.Storage', {}],
			[{ types: ['v8:UUID'] }, 'Constant.Storage', {}],
			[{ types: ['xs:boolean', null] }, 'Constant.Storage', {}],
			[{ types: ['xs:boolean'] }, 'InformationRegister.Some', {}],
			[{ types: ['xs:boolean'] }, '', {}],
			[{ types: ['xs:boolean'] }, 'Constant.Storage', { badIdentity: true }],
			[{ types: ['xs:boolean'] }, 'Constant.Storage', { incomplete: true }],
		] as const) {
			const metadata = mockProperties(raw, location, opts);
			const result = await createContextAssignmentResolver(metadata)(a, uri, form);
			assert.equal(result.actualType, undefined);
			assert.equal(result.compatibility, 'unknown');
			assert.ok(result.reason);
		}
		for (const rhs of ['GetFunctionalOption(Flag)', 'GetFunctionalOption("Flag", Extra)',
			'GetFunctionalOption("F" + "lag")', 'Other.GetFunctionalOption("Flag")',
			'GetFunctionalOption("Flag").Get()', 'GetFunctionalOption("Flag") + 1']) {
			const metadata = mockProperties({ types: ['xs:boolean'] });
			const result = await createContextAssignmentResolver(metadata)(facts(rhs), uri, form);
			assert.equal(result.compatibility, 'unknown', rhs);
			assert.deepEqual(metadata.calls, [], rhs);
		}
		const metadata = mockProperties({ types: ['xs:boolean'] });
		const resolve = createContextAssignmentResolver(metadata);
		assert.equal((await resolve({ ...a, explicitBinding: 'parameter' }, uri, form)).binding, 'local');
		assert.equal((await resolve(a, uri, { ...form, own: false })).binding, 'unknown');
		assert.deepEqual(metadata.calls, []);
		assert.equal(validPropertyPath('constant.type'), true);
	});


	test('A2: UUID-confirmed CFE composition accepted; name-only or conflicting adopted layers stay unknown', async () => {
		const e = await environment();
		try {
			for (const mode of ['joined', 'name-only', 'conflict', 'invalid-type', 'empty-type'] as const) {
				const { provider, add, version } = await compositionFixture(e);
				try {
					await add('FunctionalOption.Feature', { uuid: 'optionUuid',
						scalars: { Location: 'Constant.Storage' }, scalarMeta: { Location: { type: 'string' } } });
					const types = mode === 'invalid-type' ? ['xs:boolean', 'not a type'] : mode === 'empty-type' ? [] : ['xs:boolean'];
					await add('Constant.Storage', { uuid: 'constUuid', constant: { type: { types } } });
					await add('FunctionalOption.Feature', { extendedConfigurationObject: 'optionUuid' }, 'x');
					await add('Constant.Storage', mode === 'name-only' ? {} :
						{ extendedConfigurationObject: mode === 'conflict' ? 'otherUuid' : 'constUuid' }, 'x');
					const metadata: Pick<MetadataApi, 'properties' | 'resolveType'> = {
						properties: (ref, selection) => provider.readMetadataProperties(e.project, e.target, ref, version, token, undefined, selection),
						resolveType: async () => assert.fail('Unexpected type lookup'),
					};
					const storage = await metadata.properties('Constant.Storage', { select: ['constant.type'] });
					if (mode === 'joined') {
						assert.ok(storage.status === 'ready' && storage.complete, JSON.stringify(storage));
						assert.equal(storage.provenance?.sources.length, 2);
						assert.deepEqual(storage.provenance?.issues, []);
						assert.ok(!storage.provenance?.matchedByName?.length);
						const option = await metadata.properties('FunctionalOption.Feature', { select: ['scalars.Location'] });
						assert.ok(option.status === 'ready' && option.complete && option.provenance?.sources.length === 2, JSON.stringify(option));
					}
					if (mode === 'invalid-type' || mode === 'empty-type') {
						assert.ok(storage.status === 'ready' && !storage.complete, JSON.stringify(storage));
						assert.equal(storage.properties?.constant, undefined, 'Invalid declaration must not reach consumers as selected property');
						assert.equal(validTypeDescription({ types }), mode === 'empty-type', 'general request still accepts empty descriptions');
					}
					const result = await createContextAssignmentResolver(metadata)(facts('GetFunctionalOption("Feature")'), uri, form);
					assert.equal(result.actualType, mode === 'joined' ? 'Boolean' : undefined, JSON.stringify({ mode, storage, result }));
					assert.equal(result.compatibility, mode === 'joined' ? 'compatible' : 'unknown');
				} finally { provider.reads.dispose(); }
			}
		} finally { await e.cleanup(); }
	});

	for (const format of ['designer', 'edt'] as const) {
		test('A3/A4 actual MD-Sparrow + narrow Data properties: ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); return; }
			this.timeout(180_000);
			const e = await environment();
			const runtime = metadataRuntime(e.root, jar);
			try {
				const designer = format === 'designer';
				const entries = [['FunctionalOption', 'Feature'], ['Constant', 'Storage'], ['Constant', 'Other']];
				const { object, configure } = await roleFixture(e, format, entries);
				const writeOption = (name: string) => object('FunctionalOption', 'Feature', 10, '',
					designer ? '<Location>Constant.' + name + '</Location>' : '<location>Constant.' + name + '</location>');
				const writeConstant = (name: string, type: 'Boolean' | 'String') => object('Constant', name, name === 'Storage' ? 11 : 12, '',
					designer ? '<Type><v8:Type>xs:' + type.toLowerCase() + '</v8:Type></Type>' : '<type><types>' + type + '</types></type>');
				const optionPath = await writeOption('Storage');
				const storagePath = await writeConstant('Storage', 'Boolean');
				const otherPath = await writeConstant('Other', 'Boolean');
				const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), key => e.store.inventoryRevision(key));
				const inventory = await provider.enumerate(e.project, {}, token);
				const initialTarget = inventory.targets.find(t => t.objectType === 'Role' && t.name === 'Test');
				assert.ok(initialTarget, JSON.stringify(inventory.errors));
				let target = initialTarget;
				let operationId = 0;
				const candidate = facts('GetFunctionalOption("Feature")');
				const run = async (expected: string | undefined, expectedPaths: readonly string[], absentName?: string) => {
					const rules = ['rule1', 'rule2'].map(id => ({ id, definitionRevision: 1, settingsRevision: 'r1' }));
					const id = ++operationId;
					const data = new DataSession({ operationId: id, runId: 'option-' + id, projectKey: e.project.key,
						target, rules, flags: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 3), indices: [1, 2] },
						e.project, provider, createConfigurationCache(), uri => e.store.fileGeneration(uri), async () => {});
					const requests: string[] = [], usages: Usage[] = [];
					const metadata = new TargetMetadata(target, async (rule, request) => {
						assert.equal(request.kind, 'readMetadataProperties');
						if (request.kind !== 'readMetadataProperties') { return assert.fail('Unexpected metadata operation'); }
						requests.push(String(request.object));
						return structuredClone(await data.request(rule, request));
					});
					try {
						for (const rule of rules) {
							const observed = new Set<string>();
							const api = metadata.forRule(rule.id, observed, new Set(), () => {}, p => p, true);
							const result = await createContextAssignmentResolver(api)(candidate, uri, form);
							assert.equal(result.actualType, expected, JSON.stringify(result));
							assert.equal(result.compatibility, expected === 'Boolean' ? 'compatible' : 'unknown');
							assert.equal(observed.size, requests.length);
							usages.push({ ruleId: rule.id, definitionRevision: 1, settingsRevision: 'r1', status: 'completed',
								usedInputs: [], usedMetadataReads: [...observed] });
						}
						const receipt = await data.finish(usages);
						for (const proof of receipt.proofs) {
							assert.equal(proof.error, undefined, JSON.stringify(proof));
							if (absentName) {
								assert.ok(proof.dependencies.some(dep => dep.usages?.some(usage => usage.reason === 'lookup' &&
									usage.name === absentName && usage.complete && usage.candidates.length === 0)), JSON.stringify(proof));
							}
							for (const file of expectedPaths) {
								assert.ok(proof.dependencies.some(dep => dep.uri === canonicalFileUri(fileUri(file))),
									JSON.stringify(proof.dependencies));
							}
						}
						assert.equal(requests.length, new Set(requests).size, 'same reads reused for both consumers');
					} finally { data.dispose(); }
				};
				const changed = async (file: string, structural = false) => {
					provider.reads.fileChanged(file, structural);
					e.store.invalidateUri(fileUri(file));
					// Each scan uses a new saved-file survey, like the changes planner.
					provider.invalidateSources(e.project);
					e.store.bumpInventory(e.project.key);
					const listing = await provider.enumerate(e.project, {}, token);
					const current = listing.targets.find(t => t.objectType === 'Role' && t.name === 'Test');
					assert.ok(current, JSON.stringify(listing.errors));
					target = current;
				};
				const direct = await provider.readMetadataProperties(e.project, target, 'FunctionalOption.Feature',
					persistedVersion, token, undefined, { select: ['scalars.Location'] });
				assert.ok(direct.status === 'ready' && direct.complete, JSON.stringify(direct));
				assert.equal(direct.properties?.scalars?.Location, 'Constant.Storage');
				await run('Boolean', [optionPath, storagePath]);
				const constant = await provider.readMetadataProperties(e.project, target, 'Constant.Storage',
					persistedVersion, token, undefined, { select: ['constant.type'] });
				assert.ok(constant.status === 'ready' && constant.complete, JSON.stringify(constant));
				assert.deepEqual(Object.keys(constant.properties ?? {}).sort(), ['constant', 'internalName', 'kind']);
				await writeOption('Other');
				await changed(optionPath);
				await run('Boolean', [optionPath, otherPath]);
				await writeConstant('Other', 'String');
				await changed(otherPath);
				await run('String', [optionPath, otherPath]);
				await fs.unlink(otherPath);
				entries.pop();
				await configure();
				await changed(otherPath, true);
				await run(undefined, [optionPath], 'constant.other');
				await writeConstant('Other', 'Boolean');
				entries.push(['Constant', 'Other']);
				await configure();
				await changed(otherPath, true);
				await run('Boolean', [optionPath, otherPath]);
				await fs.unlink(optionPath);
				entries.shift();
				await configure();
				await changed(optionPath, true);
				await run(undefined, [], 'functionaloption.feature');
				await writeOption('Other');
				entries.unshift(['FunctionalOption', 'Feature']);
				await configure();
				await changed(optionPath, true);
				await run('Boolean', [optionPath, otherPath]);
				provider.reads.dispose();
			} finally {
				await stopMdSparrowResidents();
				runtime.mock.restore();
				await e.cleanup();
			}
		});
	}
});
