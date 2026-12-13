import * as assert from 'node:assert/strict';
import { declareType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { validPropertiesSelection } from '../../features/codeStyle/core/requests/metadataRequest';
import type { MetadataPropertiesSelection } from '../../features/codeStyle/contracts/metadata';
import { composeQueryTables } from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import { fixture } from './composition53Fixture';
import { environment, token, type Environment } from './helpers';

suite('Code Style #53: контракт свойств', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('Один идентификатор точного регистра, без служебных полей, вложенных путей и подмены прототипа', async () => {
		for (const path of ['scalars.', 'scalars.1x', 'scalars.X.Y', 'scalars.ObjectBelonging', 'scalars.extendedConfigurationObject',
			'scalars.prototype', 'scalars.constructor', 'scalars.__proto__', 'scalars.UUID', 'catalog.code', 'register', 'toString', 42, null]) {
			assert.equal(validPropertiesSelection({ select: [path] }), false);
		}
		assert.equal(validPropertiesSelection({ select: ['scalars.Поле_1'] }), true);
		assert.equal(validPropertiesSelection(Object.create({ select: ['catalog.codeType'] }, { extra: { enumerable: true } })), false);
		const { provider, add, version } = await fixture(e);
		const ref = await add('HTTPService.Test', {
			scalars: Object.assign(Object.create({ Foreign: true }), { RootURL: '', SessionMaxAge: 0, ReuseSessions: 'AUTO_USE',
				Invalid: Infinity, Other: 'UNSUPPORTED', NoDescription: false, Inherited: true }),
			scalarMeta: Object.assign(Object.create({ Inherited: { type: 'boolean' } }), {
				RootURL: { type: 'string' }, SessionMaxAge: { type: 'number' }, ReuseSessions: { type: 'enum', allowed: ['AUTO_USE'] },
				Invalid: { type: 'number' }, Other: { type: 'enum', allowed: ['A'] }, Foreign: { type: 'boolean' },
			}),
		});
		const result = await provider.readMetadataProperties(e.project, e.target, ref, version, token, {}, {
			select: ['scalars.RootURL', 'scalars.SessionMaxAge', 'scalars.ReuseSessions', 'scalars.Invalid', 'scalars.Other',
				'scalars.NoDescription', 'scalars.Foreign', 'scalars.Inherited'],
		});
		assert.ok(result.status === 'ready' && !result.complete);
		assert.deepEqual(result.properties?.scalars, { RootURL: '', SessionMaxAge: 0, ReuseSessions: 'AUTO_USE' });
		assert.deepEqual(result.provenance?.issues, ['scalars.Foreign', 'scalars.Inherited', 'scalars.Invalid', 'scalars.NoDescription', 'scalars.Other']);
	});

	test('Скаляр проверяется в источнике значения, равные значения разных типов не подтверждают друг друга', async () => {
		const { provider, add, version } = await fixture(e);
		const ref = await add('HTTPService.Test', { scalars: { A: false, B: '', C: 'base' },
			scalarMeta: { A: { type: 'boolean' }, B: { type: 'string' }, C: { type: 'string' } } });
		const layer = await add(ref.fullName, { scalars: { A: 'USE', B: 'x', C: 'x' },
			scalarMeta: { A: { type: 'enum', allowed: ['USE'] }, B: { type: 'enum', allowed: ['x'] } },
			propertyStates: { a: 'Extended', b: 'Extended', c: 'Extended' } }, 'x');
		await add(ref.fullName, { scalars: { B: 'x' }, scalarMeta: { B: { type: 'string' } }, propertyStates: { b: 'Extended' } }, 'y');
		const read = (select: MetadataPropertiesSelection['select']) => provider.readMetadataProperties(e.project, e.target, ref,
			version, token, {}, { select });
		const result = await read(['scalars.A', 'scalars.B', 'scalars.C']);
		assert.ok(result.status === 'ready' && !result.complete);
		assert.deepEqual(result.properties?.scalars, { A: 'USE' });
		assert.deepEqual(result.propertyOrigins, { 'scalars.A': layer });
		const narrow = await read(['scalars.A']);
		assert.ok(narrow.status === 'ready' && narrow.complete);
	});

	test('Булевы флаги, периодичность, длина и иерархия не зависят от ошибок соседей', async () => {
		const { provider, add, version } = await fixture(e);
		for (const [name, block, values] of [
			['Catalog.Test', 'catalog', { hierarchical: false, hierarchyType: 'HIERARCHY_OF_ITEMS', limitLevelCount: true,
				levelCount: '02', foldersOnTop: false, descriptionLength: '0', codeLength: 0 }],
			['InformationRegister.Test', 'register', { informationRegisterPeriodicity: 'DAY', writeMode: 'INDEPENDENT' }],
			['CommonModule.Test', 'commonModule', { global: false, server: true, serverCall: false, privileged: false, clientManagedApplication: false,
				clientOrdinaryApplication: true, externalConnection: false, returnValuesReuse: 'DONT_USE' }],
		] as const) {
			const ref = await add(name, { [block]: values });
			const selection = { select: Object.keys(values).map(key => block + '.' + key) };
			assert.ok(validPropertiesSelection(selection));
			const result = await provider.readMetadataProperties(e.project, e.target, ref, version, token, {}, selection);
			assert.ok(result.status === 'ready' && result.complete);
			assert.deepEqual(result.properties?.[block], values);
		}
	});

	test('Длина и тип в разных слоях, конфликт только типа сохраняет колонку и наличие', async () => {
		for (const mode of ['type', 'both', 'conflict', 'qualifier']) {
			const { provider, add, version, snapshot } = await fixture(e);
			const ref = await add('Catalog.Goods', { catalog: { codeLength: '9', codeType: 'STRING' } });
			const changed = await add(ref.fullName, { catalog: mode === 'qualifier'
				? { codeAllowedLength: 'FIXED', propertyStates: { codeAllowedLength: 'Extended' } }
				: { codeType: 'NUMBER', propertyStates: { codeType: 'Extended' } } }, 'x');
			if (mode === 'both') { await add(ref.fullName, { catalog: { codeLength: '5', propertyStates: { codeLength: 'Extended' } } }, 'y'); }
			if (mode === 'conflict') { await add(ref.fullName, { catalog: { codeType: 'STRING', propertyStates: { codeType: 'Extended' } } }, 'y'); }
			const item = snapshot.byKey.get(ref.targetKey)!;
			const group = await provider.composition.readGroup(e.project, snapshot, item, version, token);
			const tables = await composeQueryTables(item, async ({ object: owner }) => [{
				owner, name: owner.fullName, object: owner.fullName, objectKind: owner.kind, parameters: [], complete: true,
				kind: 'main', fields: [{ name: 'Код', nameEn: 'Code', kind: 'standard', type: { types: ['xs:string'] } }],
			}], group);
			const property = await provider.readMetadataProperties(e.project, e.target, ref, version, token, {}, { select: ['catalog.codeType'] });
			assert.ok(property.status === 'ready');
			assert.equal(property.complete, mode !== 'conflict');
			assert.deepEqual(property.propertyOrigins?.['catalog.codeType'], mode === 'conflict' || mode === 'qualifier' ? undefined : changed);
			const names = await provider.readMetadataMembers(e.project, e.target, ref, undefined, version, token, undefined, { select: 'presence', names: ['Код'] });
			assert.ok(names.status === 'ready' && names.complete && 'fields' in names && names.fields[0].alternatives[0].state === 'present');
			const typed = await provider.readMetadataMembers(e.project, e.target, ref, undefined, version, token, undefined, { select: 'types', names: ['Code'] });
			assert.ok(typed.status === 'ready' && 'select' in typed && typed.select === 'types');
			const member = typed.fields[0].alternatives[0].member;
			assert.ok(member && tables?.[0].fields[0]);
			const type = tables[0].fields[0].type;
			assert.equal(member.type.complete, mode !== 'conflict');
			if (mode === 'qualifier') {
				assert.deepEqual(type?.stringQualifiers, { length: 9, allowedLength: 'FIXED' });
			} else {
				assert.deepEqual(type?.types, mode === 'conflict' ? undefined : ['xs:decimal']);
				assert.equal(type?.numberQualifiers?.digits, mode === 'conflict' ? undefined : mode === 'both' ? 5 : 9);
			}
			assert.deepEqual(declareType(type ?? {}), member.type.declaration);
		}
	});
});
