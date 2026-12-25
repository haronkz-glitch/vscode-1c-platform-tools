import * as assert from 'node:assert/strict';
import type { BslAssignmentFact } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import { createContextAssignmentResolver } from '../../features/codeStyle/analysis/forms/contextAssignments';
import { needsFormCompatibility, writeCompatibility } from '../../features/codeStyle/analysis/forms/platformFormContext';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import type { FormContextProjection } from '../../features/codeStyle/contracts/form';

const moduleUri = 'file:///cf/CommonForms/Редактирование/Ext/Form/Module.bsl';
const range = { start: { line: 4, character: 2 }, end: { line: 4, character: 16 } };
const candidate = (name: string, rhsType = 'Array', extra?: Partial<BslAssignmentFact>): BslAssignmentFact => ({
	key: 'lhs:4:2', name, range, context: 'server', explicitBinding: 'none', rhsCertain: true, rhsType, ...extra,
});
const documentForm: FormContextProjection = {
	own: true, rootsComplete: true, mainCertain: true, compatibilityMode: 'Version8_3_27', attributes: [],
	main: { key: 'attributes/object', name: 'Объект', types: { types: ['cfg:DocumentObject.Заказ'] } },
};
const noMetadata = { properties: async (): Promise<never> => { throw Error("unneeded properties read"); }, resolveType: async (): Promise<never> => { throw new Error('unneeded metadata read'); } };
suite('Task 100: context binding and assignment compatibility', () => {
	test('ChoiceParameters (property, not opening parameter): name, context, source, RHS', async () => {
		const resolve = createContextAssignmentResolver(noMetadata);
		for (const name of ['ПараметрыВыбора', 'choicePARAMETERS']) {
			const f = await resolve(candidate(name), moduleUri, documentForm, true);
			assert.equal(f.binding, 'platform-property');
			assert.equal(f.access, 'read-write');
			assert.equal(f.compatibility, 'incompatible');
			assert.equal(f.memberId, 'ChoiceParameters');
			assert.equal(f.name, name);
			assert.equal(f.actualType, 'Array');
			assert.deepEqual(f.expectedTypes, ['FixedStructure']);
			assert.deepEqual(f.location, { uri: moduleUri, range });
		}
		assert.equal((await resolve(candidate('ChoiceParameters', 'Structure'), moduleUri, documentForm)).compatibility, 'unknown');
		assert.equal((await resolve(candidate('ChoiceParameters', 'FixedStructure'), moduleUri, documentForm)).compatibility, 'compatible');
		assert.equal((await resolve(candidate('ChoiceParameters', 'Array', { rhsCertain: false }), moduleUri, documentForm)).actualType, undefined);
		assert.equal((await resolve(candidate('МассивПараметровВыбора'), moduleUri, documentForm)).binding, 'not-resolved');
	});
	test('Extension depends on actual main type and compatibility, not on owner or lexical name', async () => {
		const resolve = createContextAssignmentResolver(noMetadata);
		const check = (extra: Partial<FormContextProjection>) => resolve(candidate('ChoiceParameters'), moduleUri, { ...documentForm, ...extra });
		for (const mode of ['DontUse', 'DONT_USE', 'VERSION_8_3_27']) {
			assert.equal((await check({ compatibilityMode: mode })).compatibility, 'incompatible', mode);
		}
		assert.equal((await check({ compatibilityMode: 'VERSION_8_3_5' })).binding, 'not-resolved');
		assert.equal((await check({ compatibilityMode: 'VERSION_OTHER' })).binding, 'unknown');
		assert.equal((await check({ compatibilityMode: 'Version8_3_5' })).binding, 'not-resolved');
		assert.equal((await check({ compatibilityMode: undefined })).binding, 'unknown');
		assert.equal((await check({ mainCertain: false })).binding, 'unknown');
		assert.equal((await check({ main: undefined })).binding, 'not-resolved');
		assert.equal((await check({ main: { key: 'list', name: 'Список', types: { types: ['cfg:DynamicList'] } } })).binding, 'not-resolved');
		assert.equal((await check({ own: false })).binding, 'unknown');
		assert.equal((await check({ rootsComplete: false })).binding, 'unknown');
		assert.equal((await check({ attributes: [{ key: 'other', name: 'ChoiceParameters' }] })).binding, 'unknown');
		assert.equal((await resolve(candidate('ChoiceParameters'), moduleUri, { ...documentForm, compatibilityMode: 'Version8_3_9' }, true)).binding, 'unknown');
		assert.equal(needsFormCompatibility(['ПАРАМЕТРЫВЫБОРА']), true);
		assert.equal(needsFormCompatibility(['Модифицированность', 'Параметры']), false);
	});
	test('Readable vs writable, proven locals and no-context require no Data', async () => {
		const resolve = createContextAssignmentResolver(noMetadata);
		const f = await resolve(candidate('Параметры', 'Structure'), moduleUri, documentForm);
		assert.equal(f.access, 'read-only');
		assert.deepEqual(f.expectedTypes, ['FormDataStructure']);
		assert.equal((await resolve(candidate('Modified', 'Boolean'), moduleUri, documentForm)).compatibility, 'compatible');
		assert.equal((await resolve(candidate('Parameters', 'Array', { explicitBinding: 'parameter' }), moduleUri)).binding, 'local');
		assert.equal((await resolve(candidate('Parameters', 'Array', { context: 'no-context' }), moduleUri)).binding, 'not-resolved');
		assert.equal((await resolve(candidate('Parameters', 'Array', { explicitBinding: 'unknown' }), moduleUri)).binding, 'unknown');
	});
	test('Complete alternatives, uncertain conversions, a distinct cache per consumer for type definitions', async () => {
		let reads = 0;
		const definition = { properties: noMetadata.properties, resolveType: async () => {
			reads++;
			return { status: 'ready' as const, complete: true, type: await resolveValueType({ types: ['xs:boolean'] }) };
		} };
		const resolve = createContextAssignmentResolver(definition);
		const form: FormContextProjection = { ...documentForm, attributes: [
			{ key: 'flag', name: 'Флаг', types: { types: ['xs:string', 'xs:boolean'] } },
			{ key: 'b', name: 'ФлагБ', types: { typeSets: ['cfg:DefinedType.Флаг'] } },
			{ key: 'c', name: 'ФлагВ', types: { typeSets: ['cfg:DefinedType.Флаг'] } },
			{ key: 'any', name: 'Любая', types: { types: ['cfg:AnyIBRef'] } },
		] };
		const facts = await Promise.all(['ФЛАГ', 'ФлагБ', 'ФлагВ', 'Любая'].map(name => resolve(candidate(name, 'Boolean'), moduleUri, form)));
		assert.deepEqual(facts.map(f => f.compatibility), ['compatible', 'compatible', 'compatible', 'unknown']);
		assert.equal(facts[0].binding, 'form-attribute');
		assert.equal(facts[0].memberId, 'flag');
		assert.equal(reads, 1);
		await createContextAssignmentResolver(definition)(candidate('ФлагБ', 'Boolean'), moduleUri, form);
		assert.equal(reads, 2);
		assert.equal(writeCompatibility('form-attribute', ['Number'], 'String'), 'unknown');
		assert.equal(writeCompatibility('form-attribute', ['FixedStructure'], 'Array'), 'unknown');
		assert.equal(writeCompatibility('platform-property', ['String', 'FixedStructure'], 'Array'), 'unknown');
	});
});
