import * as assert from 'node:assert/strict';
import { memberResolution, resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { followQueryPath } from '../../features/codeStyle/analysis/sdbl/values/queryFieldPath';
import { createQueryMetadata } from '../../features/codeStyle/analysis/sdbl/queryMetadata';
import type { QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import type { MetadataObjectIdentity } from '../../features/codeStyle/contracts/targets';
import { analyzeNames, goods, itemRef, items, partnerRef, partners, readSchema } from './queryNameFixture';

function catalog(name: string, sourceKey = 'base'): MetadataObjectIdentity {
	return { sourceKey, targetKey: `${sourceKey}:${name}`, kind: 'Catalog', name, fullName: `Catalog.${name}`,
		displayName: `Справочник.${name}`, uri: `file:///${sourceKey}/Catalogs/${name}.xml` };
}

const refA = 'cfg:CatalogRef.A', refB = 'cfg:CatalogRef.B';
const a = catalog('A'), b = catalog('B');
const referenceId = '8d46405c-95ef-4a35-9c90-a713bb7ec001';
const objectId = '8d46405c-95ef-4a35-9c90-a713bb7ec002';
const foreignId = '8d46405c-95ef-4a35-9c90-a713bb7ec003';

suite('Code Style #50: состав типов и переходы', () => {
	test('UUID-составы ссылки и объекта, UUID-значение и неизвестный остаток', async () => {
		const type = await resolveValueType({ types: [refB, 'v8:UUID', 'УникальныйИдентификатор', 'NULL', 'Неопределено'],
			typeIds: [referenceId, objectId, foreignId] }, {
			identity: async (_kind, name) => name === b.name ? b : name === a.name ? a : undefined,
		}, [{ source: referenceId, types: [refA] }, { source: objectId, types: ['cfg:CatalogObject.A'] }]);
		assert.deepEqual(type.alternatives.map(({ kind, name, object }) => [kind, name, object?.targetKey]), [
			['reference', refB, b.targetKey], ['primitive', 'v8:UUID', undefined], ['null', 'v8:Null', undefined],
			['undefined', 'v8:Undefined', undefined], ['reference', refA, a.targetKey], ['object', 'cfg:CatalogObject.A', a.targetKey],
		]);
		assert.deepEqual(type.declaration.typeIds, [referenceId, objectId, foreignId]);
		assert.deepEqual(type.incomplete.map(reason => reason.key), [`type-id:${foreignId}`]);
		assert.deepEqual([type.single, type.composite, type.mixed, type.complete], [false, true, true, false]);
	});

	test('П3: одинаковый текст значения UUID и TypeId сохраняет их разные пространства', async () => {
		const type = await resolveValueType({ types: [referenceId, 'v8:UUID'], typeIds: [referenceId] }, {
			identity: async () => a,
		}, [{ source: referenceId, types: [refA] }]);
		assert.deepEqual(type.alternatives.map(({ name }) => name), ['v8:UUID', refA]);
		assert.equal(type.complete, false);
		assert.deepEqual(type.incomplete.map(reason => reason.key), [`type-object-uuid:${referenceId}`]);
		assert.deepEqual(type.declaration.entries.filter(entry => entry.name === referenceId).map(entry => entry.part), ['types', 'typeIds']);
	});

	test('П3: объявление обобщённой ссылки, разные источники, циклы и известная часть', async () => {
		const type = await resolveValueType({ types: ['cfg:CatalogRef'], typeSets: ['cfg:DefinedType.Внешний'] }, {
			enumerate: async () => ({ objects: [a, catalog('A', 'cfe')], complete: true }),
		}, [
			{ source: 'cfg:DefinedType.Внешний', typeSets: ['cfg:Characteristic.Характеристика'], types: ['Строка', 'STRING'] },
			{ source: 'cfg:Characteristic.Характеристика', typeSets: ['cfg:DefinedType.Внешний'] },
		]);
		assert.deepEqual(type.declaration.entries.map(({ kind }) => kind), ['broadReference', 'opaque']);
		assert.deepEqual(type.alternatives.map(({ object, name }) => object ? object.targetKey : name),
			['base:A', 'cfe:A', 'xs:string']);
		assert.equal(type.complete, false);
		assert.match(type.incomplete[0]?.key, /^type-cycle:/u);
	});

	test('Противоречивые составы схемы сохраняют известные варианты и неполноту', async () => {
		const definition = 'cfg:DefinedType.Внешний';
		const type = await resolveValueType({ typeSets: [definition] }, {
			definition: async () => assert.fail('Схема уже содержит состав определения'),
		}, [{ source: definition, types: [refA] }, { source: definition, types: [refB] }]);
		assert.deepEqual(type.alternatives.map(alternative => alternative.name).sort(), [refA, refB]);
		assert.equal(type.complete, false);
		assert.deepEqual(type.incomplete.map(reason => reason.key), ['type-conflict:cfg:definedtype.внешний']);
	});

	test('Вложенные UUID-составы сохраняют квалификатор и не скрывают цикл рядом с ним', async () => {
		const type = await resolveValueType({ typeIds: [referenceId] }, {}, [
			{ source: referenceId, typeIds: [objectId] },
			{ source: objectId, typeIds: [referenceId], types: ['xs:string'], stringQualifiers: { length: 17 } },
		]);
		assert.deepEqual(type.declaration.typeIds, [referenceId]);
		assert.deepEqual(type.alternatives.map(alternative => [alternative.name, alternative.qualifiers?.[0].stringQualifiers?.length]),
			[['xs:string', 17]]);
		assert.deepEqual(type.incomplete.map(reason => reason.key), [`type-cycle:${referenceId}`]);
	});

	test('П3: наличие члена независимо от известности типа его значения', async () => {
		const input = await resolveValueType({ types: [refA, refB, 'cfg:CatalogRef.C', 'xs:decimal'] });
		const unknown = await resolveValueType({ typeIds: [foreignId] });
		const [a, b, c, number] = input.alternatives;
		const member = memberResolution('Реквизит', input, [
			{ alternative: a, state: 'present', member: { name: 'Реквизит', aliases: [], kind: 'attribute', origin: 'A', type: unknown } },
			{ alternative: b, state: 'absent' }, { alternative: c, state: 'unknown' }, { alternative: number, state: 'not-applicable' },
		]);
		assert.deepEqual([member.present, member.absent, member.unknown, member.notApplicable].map(items => items.length), [1, 1, 1, 1]);
		assert.equal(member.present[0].member?.type.complete, false);
		assert.equal(member.presenceComplete, false);
		assert.equal(member.typeComplete, false);
	});

	test('П5: ограничение ПО применимо на дополняемой стороне и сохраняет NULL', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.СмешаннаяСсылка, М.СмешаннаяСсылка, М.СмешаннаяСсылка.Код ИЗ ${items} КАК Н
			ЛЕВОЕ СОЕДИНЕНИЕ ${items} КАК М ПО Н.СмешаннаяСсылка ССЫЛКА ${partners} И М.СмешаннаяСсылка ССЫЛКА ${partners}`);
		const projected = pkg.expressionBindings?.filter(binding => binding.section === 'select' && binding.path.at(-1) === 'СмешаннаяСсылка');
		assert.equal(projected?.length, 2);
		assert.deepEqual(projected.map(binding => binding.allowedType.alternatives.map(alternative => alternative.name).sort()),
			[[itemRef, partnerRef].sort(), [partnerRef, 'v8:Null'].sort()]);
		const access = pkg.memberAccesses?.find(access => access.name.text === 'Код');
		assert.ok(access?.type.alternatives.some(alternative => alternative.kind === 'null'));
	});

	test('П5: нижнее ПО применяется до вышестоящего ПО и сохраняет внешнее дополнение в проекции', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.СмешаннаяСсылка.Код ИЗ ${items} КАК Н
			ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${items} КАК К ПО Н.СмешаннаяСсылка ССЫЛКА ${partners}
			ПРАВОЕ СОЕДИНЕНИЕ ${items} КАК М ПО Н.СмешаннаяСсылка.ТолькоУКонтрагента = М.Наименование`);
		const projection = pkg.memberAccesses?.find(access => access.section === 'select' && access.name.text === 'Код');
		const condition = pkg.memberAccesses?.find(access => access.section === 'join' && access.name.text === 'ТолькоУКонтрагента');
		assert.ok(projection && condition);
		assert.deepEqual(projection.allowedType.alternatives.map(alternative => alternative.name).sort(), [partnerRef, 'v8:Null'].sort());
		assert.deepEqual(condition.allowedType.alternatives.map(alternative => alternative.name), [partnerRef]);
		assert.equal(condition.coverage.presenceComplete, true);
		assert.deepEqual(condition.coverage.absent, []);
	});

	test('П5: одноимённое поле табличной части обладает собственными типом и сужением', async () => {
		const supply = 'Документ.Поставка';
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Д.Основание.Код, Д.Товары.(Основание.Код) ИЗ ${supply} КАК Д
			ГДЕ Д.Основание ССЫЛКА ${partners}`, async name => {
			const schema = await readSchema(name);
			const field = { name: 'Основание', kind: 'attribute', type: { types: [itemRef, partnerRef] } };
			return schema?.name === supply ? { ...schema, fields: [...schema.fields, field], nestedTables: schema.nestedTables?.map(table =>
				table.name === goods ? { ...table, fields: [...table.fields, field] } : table) } : schema;
		});
		const uses = pkg.memberAccesses?.filter(access => access.name.text === 'Код');
		assert.equal(uses?.length, 2);
		assert.notEqual(uses[0].basis.key, uses[1].basis.key);
		assert.deepEqual(uses.map(access => access.allowedType.alternatives.map(alternative => alternative.name).sort()),
			[[partnerRef], [itemRef, partnerRef].sort()]);
	});

	test('П6: 8 и 16 шагов Next сохраняют по два перехода без перебора траекторий', async () => {
		for (const unknown of [false, true]) {
			const metrics = [];
			for (const length of [8, 16]) {
				const description = { types: [refA, refB], ...(unknown && { typeIds: [foreignId] }) };
				const tables: QueryTableSchema[] = [a, b].map(owner => ({ name: owner.displayName, nameEn: owner.fullName, owner, object: owner.fullName,
					objectKind: 'catalog', kind: 'main', complete: true, nestedTablesComplete: true, parameters: [],
					fields: [{ name: 'Next', kind: 'attribute', type: description }],
				}));
				let lookups = 0, reads = 0;
				const metadata = createQueryMetadata(async name => {
					reads++;
					return tables.find(table => table.name.toLowerCase() === name.join('.').toLowerCase());
				}, () => undefined);
				const loadSchema = metadata.loadSchema.bind(metadata);
				const instrumented = { ...metadata, loadSchema: (name: readonly string[]) => { lookups++; return loadSchema(name); } };
				const proof = await followQueryPath({ state: 'confirmed', valueType: await resolveValueType(description) },
					new Array<string>(length).fill('next'), instrumented);
				assert.equal(proof.steps.length, length);
				assert.equal(proof.state, 'confirmed');
				for (const step of proof.steps) {
					assert.deepEqual(step.resolution.present.map(({ alternative }) => alternative.name).sort(), [refA, refB].sort());
					for (const transition of step.resolution.present) {
						assert.deepEqual(transition.member?.type.alternatives.map(({ name }) => name).sort(), [refA, refB].sort());
					}
					assert.equal(step.resolution.presenceComplete, !unknown);
					assert.equal(step.resolution.type.incomplete.some(({ key }) => key === `type-id:${foreignId}`), unknown);
				}
				const transitions = proof.steps.reduce((count, step) => count + step.resolution.alternatives.length, 0);
				const uniqueTransitions = new Set(proof.steps.flatMap(step => step.resolution.present)).size;
				metrics.push({ length, lookups, reads, transitions, uniqueTransitions, bytes: Buffer.byteLength(JSON.stringify(proof)) });
				assert.equal(transitions, length * 2);
				assert.equal(reads, 2);
				assert.ok(lookups <= length * 2);
			}
			assert.ok(metrics[1].lookups <= 2 * metrics[0].lookups);
			assert.ok(metrics[1].bytes <= 2 * metrics[0].bytes);
			console.log('Issue50 transitions ' + JSON.stringify({ unknown, metrics }));
		}
	});
});
