import { createHash } from 'node:crypto';
import { targetQuerySemantics } from '../../features/codeStyle/ruleApi/targetQuerySemantics';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import { freezeSnapshot } from '../../features/codeStyle/core/freezeSnapshot';
import type { QueryTableField } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import { incompleteType, resolveValueType, valueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { createQueryMetadata, type ReadQueryFieldType } from '../../features/codeStyle/analysis/sdbl/queryMetadata';
import { queryPathStep, unknownQueryType } from '../../features/codeStyle/analysis/sdbl/values/queryFieldPath';
import { deferred } from './helpers';
import { combineQueryFacts } from '../../features/codeStyle/analysis/sdbl/combineQueryFacts';
import type { QueryDirectBindings } from '../../features/codeStyle/analysis/sdbl/resolution/resolveQueryFields';
import { QUERY_SEMANTIC_FACTS, type QueryMetadataAnalysisResult, type QuerySemanticAnalysisResult,
	type QuerySemanticFact } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { QueryCondition, QueryFieldBinding } from '../../features/codeStyle/analysis/sdbl/resolution/sourceResolutionTypes';
import { scalarQueryFixture, analyzeNames, balance, conflicts, goods, itemRef, items, pairedSources, partnerRef,
	partners, queryLiteral, queryModule, rangeText, readSchema, turnovers, uri } from './queryNameFixture';
import { readVirtualTableFixture } from './virtualTableFiltersFixture';

const token = { isCancellationRequested: false };

// Эталоны #65 и #79 записаны до появления номеров инструкций в #126.
function legacySnapshot(result: QuerySemanticAnalysisResult) {
	assert.equal(result.status, 'ready');
	for (const pkg of result.model.packages) {
		pkg.instructions.forEach((instruction, i) => assert.equal(instruction.instructionIndex, i));
	}
	return JSON.stringify(result, (key, value) => key === 'instructionIndex' ? undefined : value);
}

function resolved(binding: QueryFieldBinding) {
	assert.notEqual(binding.kind, 'unknown');
	if (binding.kind === 'unknown') { throw new Error('Ожидалось разрешённое поле'); }
	return binding;
}
async function analyze(query: string) {
	const text = 'Процедура Тест()\nЗапрос.Текст = "' + query.replaceAll('"', '""') + '";\nКонецПроцедуры';
	const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
	assert.equal(syntax.status, 'ready');
	assert.deepEqual(syntax.model.skippedPackages, [], query);
	const result = await analyzeQuerySemantics(syntax, token);
	assert.equal(result.status, 'ready');
	assert.equal(result.packages.length, 1, query);
	return result.packages[0];
}

function operand(condition: QueryCondition, expression: QueryCondition['operands'][number]['expression']) {
	const entry = condition.operands.find(item => item.expression === expression);
	assert.ok(entry, `Ожидался операнд ${expression.kind} из дерева условия`);
	return entry;
}

suite('Code Style: семантика запросов', () => {
	test('З60: загрузки разделяют ожидание, отсутствие и отказ только в текущем анализе', async () => {
		const parts = items.split('.');
		const schema = await readSchema(parts);
		assert.ok(schema);
		const gate = deferred<typeof schema>();
		let reads = 0;
		let cancelled = false;
		const metadata = createQueryMetadata(() => { reads++; return gate.promise; }, () => {
			if (cancelled) { throw new Error('cancelled'); }
		});
		const first = metadata.loadSchema(parts);
		const second = metadata.loadSchema(items.toUpperCase().split('.'));
		assert.equal(reads, 1);
		gate.resolve(schema);
		assert.strictEqual(await first, schema);
		assert.strictEqual(await second, schema);
		cancelled = true;
		await assert.rejects(metadata.loadSchema(parts), /cancelled/);
		assert.equal(reads, 1);

		let attempts = 0;
		const read = async () => {
			if (++attempts === 1) { throw new Error('failed'); }
			return undefined;
		};
		const failed = createQueryMetadata(read, () => {});
		await assert.rejects(failed.loadSchema(parts), /failed/);
		await assert.rejects(failed.loadSchema(parts), /failed/);
		assert.equal(attempts, 1);
		const retry = createQueryMetadata(read, () => {});
		assert.equal(await retry.loadSchema(parts), undefined);
		assert.equal(await retry.loadSchema(parts), undefined);
		assert.equal(attempts, 2);
	});

	test('З60: типы полей и переходы различают режим, имя и альтернативу', async () => {
		const metadata = createQueryMetadata(readSchema, () => {});
		const item = await resolveValueType({ types: [itemRef] });
		const partner = await resolveValueType({ types: [partnerRef] });
		const step = (types: boolean) => queryPathStep(item, 'код', metadata, undefined, types);
		const [narrow, full, repeated] = await Promise.all([step(false), step(true), step(true)]);
		assert.strictEqual(narrow.resolution.present[0].member?.type, unknownQueryType);
		assert.strictEqual(full.resolution, repeated.resolution);
		assert.notStrictEqual(full.resolution.present[0].member?.type, unknownQueryType);
		assert.equal((await queryPathStep(item, 'толькоуконтрагента', metadata)).resolution.absent.length, 1);
		assert.equal((await queryPathStep(partner, 'толькоуконтрагента', metadata)).resolution.present.length, 1);
		const field = full.proofs[0].field!;
		const pending = metadata.fieldType(full.proofs[0].schema, field);
		assert.strictEqual(metadata.fieldType(full.proofs[0].schema, field), pending);
		assert.strictEqual(await pending, full.resolution.present[0].member?.type);
		const column = { name: 'Код' };
		const missing = metadata.columns.read(column);
		assert.equal(await missing, undefined);
		metadata.columns.defer(column, async () => column);
		assert.strictEqual(metadata.columns.read(column), missing);
	});

	test('#65 Q1: имена 200 полей строятся один раз на используемое вхождение в каждом анализе', async function () {
		this.timeout(15_000);
		const baseline = createHash('sha256');
		const single = items + ' AS A', both = single + ', ' + items + ' AS B';
		const cases = [
			['SELECT A.Code, A.Код FROM ' + single, 0],
			['SELECT A.Missing FROM ' + single, 0],
			['SELECT COUNT(*) FROM ' + single, 0],
			['SELECT A.Номенклатура FROM ' + balance + '(, Номенклатура = &Item) AS A', 0],
			['SELECT A.*, B.Code FROM ' + both, 3],
			['SELECT A.*, B.* FROM ' + both, 6],
			['SELECT * FROM ' + single, 3],
			['SELECT A.* FROM ' + single, 3],
			['SELECT A.*, A.* FROM ' + single, 3],
			['SELECT A.* INTO T FROM ' + single + '; SELECT T.Code FROM T', 3],
			['SELECT S.Code FROM (SELECT A.* FROM ' + single + ') AS S', 3],
		] as const;
		for (const [query, expected] of cases) {
			const text = queryModule(query);
			const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
			const table = query.includes(balance) ? balance : items;
			const schema = await readSchema(table.split('.'));
			assert.ok(schema);
			const fields = [...schema.fields];
			while (fields.length < 200) { fields.push({ name: 'Field' + fields.length, kind: 'attribute' }); }
			let builds = 0;
			Object.defineProperty(fields, 'map', { value(callback: (field: QueryTableField) => unknown) {
				const result = Array.prototype.map.call(fields, callback);
				const first = result[0];
				if (first && typeof first === 'object' && 'text' in first && 'range' in first) { builds++; }
				return result;
			} });
			const calls: string[] = [];
			const analyze = scalarQueryFixture(token, async (id, req) => {
				assert.equal(req.kind, 'readQueryTable');
				calls.push(id + ':' + req.name.join('.'));
				return { schema: { ...schema, fields } };
			});
			const facts = ['nameProblems', 'memberAccesses', 'conditions'] as const;
			const reads = new Set([queryReadKey({ kind: 'readQueryTable', name: table.split('.') })]);
			for (const fact of facts) {
				const dependencies = new Set<string>();
				const result = await analyze(fact, async () => syntax, dependencies, { facts: [fact] });
				assert.equal(result.status, 'ready');
				assert.equal(result.packages.length, 1, query);
				assert.deepEqual(dependencies, reads, query);
				const control: QuerySemanticAnalysisResult = await analyzeQuerySemantics(syntax, token,
					async () => ({ ...schema, fields: [...fields] }), undefined, [fact]);
				assert.deepEqual(result, control, query);
				baseline.update(legacySnapshot(result));
				const before = builds;
				const clone = freezeSnapshot(structuredClone(result));
				assert.deepEqual(clone, result);
				assert.equal(JSON.stringify(clone), JSON.stringify(control));
				assert.equal(builds, before, query);
			}
			assert.deepEqual(calls, ['nameProblems:' + table], query);
			assert.equal(builds, expected, query);
			const dependencies = new Set<string>();
			const combined = await analyze('combined', async () => syntax, dependencies, { facts });
			assert.deepEqual(dependencies, reads);
			assert.equal(builds, expected);
			assert.equal(combined.status, 'ready');
			if (expected === 6) {
				const scope = combined.packages[0].scopes[0];
				const names = scope.projection.items.flatMap(item => item.expandedField ? [item.expandedField.name] : []);
				assert.deepEqual(names.filter(name => name.text === 'Код').map(name => rangeText(text, name.range)),
					[single, items + ' AS B']);
				assert.ok(!names.some(name => name.text === 'Представление'));
			}
		}
		// JSON трёх отдельных результатов каждой проекции на 00d049a5.
		assert.equal(baseline.digest('hex'), '1cbbc0d841523e35f91be45fe9b5d0a5aa1970fd42dc7a50d6896c0c8917d311');
	});

	test('З60: индекс полей принадлежит массиву и анализу, диапазоны принадлежат источникам', async () => {
		const schema = await readSchema(['Документ', 'Поставка']);
		assert.ok(schema?.nestedTables);
		let builds = 0;
		const counted = (input: typeof schema.fields) => {
			const fields = input.slice();
			fields[Symbol.iterator] = () => { builds++; return fields.values(); };
			return fields;
		};
		const fields = counted(schema.fields);
		const query = 'SELECT 1 FROM Документ.Поставка КАК A, Документ.Поставка КАК B';
		const { pkg, text } = await analyzeNames(query, async () => ({ ...schema, fields }));
		assert.equal(builds, 1);
		const [a, b] = pkg.scopes[0].sources;
		assert.notEqual(a.id, b.id);
		assert.deepEqual([a, b].map(s => rangeText(text, s.source.range)), ['Документ.Поставка КАК A', 'Документ.Поставка КАК B']);
		await analyzeNames(query + '; ' + query, async () => ({ ...schema, fields }));
		assert.equal(builds, 2);
		await analyzeNames('SELECT 1 FROM Документ.Поставка A, Документ.Другая B', async parts =>
			({ ...schema, name: parts.join('.'), nameEn: undefined, fields: counted(schema.fields) }));
		assert.equal(builds, 4);
		const nested = schema.nestedTables[0];
		const nestedTables = [{ ...nested, fields: counted(nested.fields) }];
		await analyzeNames('SELECT A.Товары.(Количество), B.Товары.(Количество) FROM Документ.Поставка A, Документ.Поставка B',
			async () => ({ ...schema, nestedTables }));
		assert.equal(builds, 5);
	});

	test('ID-042-08-0004: прямые поля, приведение типа и разыменование сохраняют порядок чтения схем', async () => {
		const loaded: string[] = [];
		const { pkg } = await analyzeNames(
			`ВЫБРАТЬ Код, Н.Код, ВЫРАЗИТЬ(Н.СмешаннаяСсылка КАК ${partners}).Код, Н.Поставщик.Код ИЗ ${items} КАК Н`,
			async parts => { loaded.push(parts.join('.')); return readSchema(parts); });
		assert.deepEqual(loaded, [items, partners]);
		assert.deepEqual(pkg.nameProblems, []);
		assert.equal(pkg.scopes[0].fields.length, 4);
	});

	test('API 3: пустая или недоступная схема сохраняет режим и пустой список проблем имён', async () => {
		const text = queryModule(`SELECT 1 FROM ${items}`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		for (const table of [undefined, { ...schema, fields: [] }]) {
			const result = await analyzeQuerySemantics(syntax, token, async () => table);
			assert.equal(result.status, 'ready');
			assert.equal(result.metadataMode, 'query-tables');
			assert.equal(result.nameResolutionVersion, 1);
			assert.deepEqual(result.packages.map(pkg => pkg.nameProblems), [[]]);
			assert.deepEqual(result.packages[0].scopes[0].sources[0].schema, table);
		}
	});

	test('М51.1: ограничение закрывает неизвестный тип, сохраняя конфликт и неподтверждённую схему', async () => {
		const text = queryModule(`ВЫБРАТЬ Н.СмешаннаяСсылка.ТолькоУКонтрагента ИЗ ${items} КАК Н
ГДЕ Н.СмешаннаяСсылка ССЫЛКА ${partners}`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const { declaration, alternatives } = await resolveValueType({ types: [itemRef, partnerRef] });
		for (const [key, ownerComplete, expectedComplete] of [
			['type-id:unknown', true, true], ['type-conflict', true, false], ['type-object:partners', true, false],
			['type-id:unknown', false, false],
		] as const) {
			const result = await analyzeQuerySemantics(syntax, token, async name => {
				const schema = await readSchema(name);
				if (schema?.name === items) {
					return { ...schema, fields: schema.fields.map(field => field.name === 'СмешаннаяСсылка'
						? { ...field, valueType: valueType(declaration, alternatives, [incompleteType(key, key)]) } : field) };
				}
				return schema && !ownerComplete ? { ...schema, complete: false, fields: [] } : schema;
			}, undefined, ['memberAccesses']);
			assert.equal(result.status, 'ready');
			const [access] = result.packages[0].memberAccesses;
			assert.equal(access.allowedType.complete, key === 'type-id:unknown');
			assert.deepEqual(access.allowedType.alternatives.map(value => value.name), [partnerRef]);
			assert.equal(access.coverage.presenceComplete, expectedComplete);
		}
	});

	test('З51: совместный ответ сохраняет факты условий, операндов, колонок и имён', async () => {
		const text = queryModule(`ВЫБРАТЬ О.Номенклатура КАК Товар ИЗ ${balance}() КАК О ГДЕ О.Номенклатура = &Товар`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const results = new Map(await Promise.all((['nameProblems', 'conditions', 'expressionBindings', 'selects'] as const).map(async fact =>
			[fact, await analyzeQuerySemantics(syntax, token, readSchema, undefined, [fact])] as const)));
		const result = combineQueryFacts(results);
		assert.equal(result.status, 'ready');
		const [pkg] = result.packages;
		const [scope] = pkg.scopes;
		assert.deepEqual(pkg.nameProblems, []);
		assert.ok(scope.where?.facts?.length);
		assert.ok(scope.where.operands.some(({ binding }) => binding?.type.alternatives.some(type => type.name === itemRef)));
		assert.deepEqual(scope.projection.columns, pkg.selects?.[0].columns);
		assert.equal(scope.projection.columns.details?.[0].valueType?.alternatives[0].name, itemRef);
		assert.ok(!('memberAccesses' in pkg));
		results.delete('conditions');
		const withoutConditions = combineQueryFacts(results);
		assert.equal(withoutConditions.status, 'ready');
		const condition = withoutConditions.packages[0].scopes[0].where;
		assert.ok(condition);
		assert.ok(condition.operands.some(({ binding }) => binding?.type.alternatives.some(type => type.name === itemRef)));
		assert.equal(condition.facts, undefined);
	});

	test('З51: совмещённые факты совпадают после прогрева каждого подмножества', async () => {
		const text = queryModule(`ВЫБРАТЬ Н.Код, О.Номенклатура.Код КАК КодТовара ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н
ЛЕВОЕ СОЕДИНЕНИЕ ${balance}(, Номенклатура = &Товар) КАК О ПО Н.Ссылка = О.Номенклатура
ГДЕ Н.Код = &Код;
ВЫБРАТЬ ВТ.КодТовара ИЗ ВТ`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const select = (mask: number) => QUERY_SEMANTIC_FACTS.filter((_, i) => mask & (1 << i));
		const all = (1 << QUERY_SEMANTIC_FACTS.length) - 1;
		const runs = new Map<number, QuerySemanticAnalysisResult>();
		for (let mask = 1; mask <= all; mask++) {
			runs.set(mask, await analyzeQuerySemantics(syntax, token, readSchema, undefined, select(mask)));
		}
		const combined = runs.get(all);
		assert.ok(combined);
		assert.equal(combined.status, 'ready');
		const [scope] = combined.packages[0].scopes;
		assert.ok(scope.where?.facts?.length);
		assert.ok(scope.sources[1].parameters?.[1].condition?.facts?.length);
		for (let mask = 1; mask <= all; mask++) {
			for (let warm = (mask - 1) & mask; warm > 0; warm = (warm - 1) & mask) {
				const projections = new Map<QuerySemanticFact, QuerySemanticAnalysisResult>();
				for (const fact of select(warm)) { projections.set(fact, runs.get(warm)!); }
				for (const fact of select(mask ^ warm)) { projections.set(fact, runs.get(mask ^ warm)!); }
				assert.deepEqual(combineQueryFacts(projections), runs.get(mask),
					`Запрошено ${select(mask).join(', ')}, ранее ${select(warm).join(', ')}`);
			}
		}
	});

	test('З51: общая прямая привязка сохраняет собственные сведения узкой и полной проекций', async () => {
		const text = queryModule(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const raw = await readSchema(items.split('.'));
		assert.ok(raw);
		const compact = { ...raw, fields: raw.fields.map(({ name, nameEn, kind }) => ({ name, nameEn, kind })) };
		for (const fullFirst of [true, false]) {
			const reused: QueryDirectBindings = new WeakMap();
			const names = () => analyzeQuerySemantics(syntax, token, async () => compact, undefined, ['nameProblems'], reused);
			const full = (): Promise<QueryMetadataAnalysisResult> =>
				analyzeQuerySemantics(syntax, token, async () => raw, undefined, undefined, reused);
			let complete = fullFirst ? await full() : undefined;
			const byNames = await names();
			complete ??= await full();
			assert.equal(byNames.status, 'ready');
			assert.equal(complete.status, 'ready');
			const [narrow] = byNames.packages[0].scopes;
			const [wide] = complete.packages[0].scopes;
			assert.deepEqual(complete.packages[0].nameProblems, byNames.packages[0].nameProblems);
			assert.equal(resolved(narrow.fields[0]).column?.type, undefined);
			assert.deepEqual(resolved(wide.fields[0]).column?.type?.types, ['xs:string']);
			assert.deepEqual(narrow.projection.columns.details?.map(column => [column.name, column.type]), [['Код', undefined]]);
			assert.deepEqual(wide.projection.columns.details?.map(column => [column.name, column.type?.types]), [['Код', ['xs:string']]]);
		}
	});

	test('З51: новое поле соседней таблицы делает прежнюю прямую привязку неоднозначной', async () => {
		const text = queryModule(`SELECT Поставщик FROM ${items} AS N, ${partners} AS K`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const reused: QueryDirectBindings = new WeakMap();
		const first = await analyzeQuerySemantics(syntax, token, readSchema, undefined, ['nameProblems'], reused);
		assert.equal(first.status, 'ready');
		const [scope] = first.packages[0].scopes;
		assert.deepEqual(first.packages[0].nameProblems, []);
		const [binding] = scope.fields;
		assert.equal(binding.kind, 'direct');
		assert.equal(binding.sourceId, scope.sources[0].id);

		const supplier = (await readSchema(items.split('.')))?.fields.find(field => field.name === 'Поставщик');
		const neighbor = await readSchema(partners.split('.'));
		assert.ok(supplier && neighbor);
		const changed = { ...neighbor, fields: [...neighbor.fields, supplier] };
		const second = await analyzeQuerySemantics(syntax, token, async parts => {
			const schema = await readSchema(parts);
			return schema === neighbor ? changed : schema;
		}, undefined, ['nameProblems'], reused);
		assert.equal(second.status, 'ready');
		const [pkg] = second.packages;
		assert.equal(pkg.scopes[0].fields[0].kind, 'unknown');
		assert.equal(pkg.nameProblems.length, 1);
		const [problem] = pkg.nameProblems;
		assert.equal(problem.kind, 'ambiguous');
		assert.equal(problem.reason, 'multiple-field-sources');
		assert.equal(rangeText(text, problem.range), 'Поставщик');
		assert.deepEqual(problem.candidates.map(candidate => candidate.sourceLabel), ['N', 'K']);
	});

	test('З51: полный и узкий режимы повторно используют вычисленные условия и покрытие перехода', async () => {
		const text = queryModule(`ВЫБРАТЬ О.Номенклатура.Код ИЗ ${balance}() КАК О ГДЕ О.Номенклатура = &Товар`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const typeCache = new Map<string, ReturnType<typeof resolveValueType>>();
		const readType: ReadQueryFieldType = (schema, field) => {
			const key = `${schema.name}:${field.name}`;
			let type = typeCache.get(key);
			if (!type) { type = resolveValueType(field.type ?? {}); typeCache.set(key, type); }
			return type;
		};
		for (const fullFirst of [true, false]) {
			const reused: QueryDirectBindings = new WeakMap();
			const full = (): Promise<QueryMetadataAnalysisResult> =>
				analyzeQuerySemantics(syntax, token, readSchema, readType, undefined, reused);
			let complete = fullFirst ? await full() : undefined;
			const narrow = await analyzeQuerySemantics(syntax, token, readSchema, readType, ['conditions', 'memberAccesses'], reused);
			complete ??= await full();
			assert.equal(narrow.status, 'ready');
			assert.equal(complete.status, 'ready');
			const [selected] = narrow.packages;
			const [legacy] = complete.packages;
			const [narrowAccess] = selected.memberAccesses;
			const [fullAccess] = legacy.memberAccesses;
			assert.strictEqual(narrowAccess.coverage, fullAccess.coverage);
			assert.strictEqual(narrowAccess.potentialCoverage, fullAccess.potentialCoverage);
			assert.ok(selected.scopes[0].where?.mandatoryKeys?.length);
			assert.strictEqual(selected.scopes[0].where.mandatoryKeys, legacy.scopes[0].where?.mandatoryKeys);
		}
	});

	test('Схемы, их вторые имена, табличные части и отрицательные ответы повторно используются между пакетами', async () => {
		const first = queryLiteral('ВЫБРАТЬ 1 ИЗ Документ.Поставка, Справочник.Отсутствует');
		const second = queryLiteral('SELECT 1 FROM Document.Поставка, Document.Поставка.Товары, Справочник.Отсутствует');
		const text = `Процедура Тест()\nА = ${first};\nБ = ${second};\nКонецПроцедуры`;
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		assert.equal(syntax.status, 'ready');
		assert.equal(syntax.model.packages.length, 2);
		const plain = await analyzeQuerySemantics(syntax, token);
		assert.equal(plain.status, 'ready');
		assert.strictEqual(plain.model, syntax.model);
		assert.equal(plain.metadataMode, undefined);
		assert.equal(plain.packages[1].nameProblems, undefined);
		const reads: string[] = [];
		const result = await analyzeQuerySemantics(syntax, token, async parts => {
			reads.push(parts.join('.'));
			return readSchema(parts);
		});
		assert.equal(result.status, 'ready');
		assert.strictEqual(result.model, syntax.model);
		assert.equal(result.metadataMode, 'query-tables');
		assert.equal(result.nameResolutionVersion, 1);
		assert.deepEqual(reads.sort(), ['Документ.Поставка', 'Справочник.Отсутствует']);
		const [owner, nested, missing] = result.packages[1].scopes[0].sources;
		assert.equal(nested.schema?.name, goods);
		assert.strictEqual(owner.schema?.nestedTables?.[0], nested.schema);
		assert.equal(missing.schema, undefined);
	});

	test('Виртуальные параметры различают пустую сигнатуру, пропуски, лишний аргумент и неизвестную таблицу', async () => {
		const { pkg } = await analyzeNames('ВЫБРАТЬ 1 ИЗ Последовательность.Заказы.Границы() КАК Г, ' +
			'РегистрНакопления.Товары.Остатки КАК О, РегистрНакопления.Товары.Остатки(,, &А) КАК Б, ' +
			'РегистрНакопления.Другие.Остатки() КАК В', readVirtualTableFixture);
		const sources = pkg.scopes[0].sources;
		assert.deepEqual(sources.map(source => source.id), [0, 1, 2, 3]);
		assert.deepEqual(sources.map(source => source.parameters?.map(parameter => parameter.argument)), [[], [null, null], undefined, undefined]);
	});

	test('ID-042-06-0002: пропуски вокруг условия счёта сохраняют позиции без условий', async () => {
		const { pkg } = await analyzeNames('SELECT 1 FROM РегистрБухгалтерии.Учет.Остатки(, Account = &A,) AS X', readVirtualTableFixture);
		assert.deepEqual(pkg.nameProblems, []);
		const parameters = pkg.scopes[0].sources[0].parameters;
		assert.ok(parameters);
		assert.deepEqual(parameters.map(p => [p.position, p.kind, p.argument === null, 'condition' in p]), [
			[0, 'period', true, false], [1, 'account', false, true],
			[2, 'extDimensions', true, false], [3, 'condition', true, false],
		]);
		assert.equal(resolved(parameters[1].condition!.fields[0]).column?.name, 'Счет');
	});

	test('ID-042-06-0002: одинаковые имена одного поля и коллизия двух полей различаются', async () => {
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		const field = schema.fields[0];
		const { pkg } = await analyzeNames(`SELECT X.UniqueName, X.SameName, X.Conflict, X.UnknownName FROM ${items} AS X`,
			async () => ({ ...schema, fields: [
				{ ...field, name: 'UniqueName', nameEn: '' }, { ...field, name: 'SameName', nameEn: 'SAMENAME' },
				{ ...field, name: 'Conflict', nameEn: 'AnotherName' }, { ...field, name: 'Other', nameEn: 'CONFLICT' },
			] }));
		assert.deepEqual(pkg.nameProblems?.map(problem => [problem.displayName, problem.kind]),
			[['X.Conflict', 'indeterminate'], ['X.UnknownName', 'not-found']]);
		const [first, same] = pkg.scopes[0].fields;
		assert.equal(resolved(first).column?.nameEn, '');
		assert.equal(resolved(same).column?.name, 'SameName');
	});

	test('Служебное имя в аргументе сохраняет неопределённую зависимость подзапроса', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ 1 ГДЕ 1 В (ВЫБРАТЬ 1 ИЗ ${turnovers}(,, День) КАК О)`);
		const { where } = pkg.scopes[0];
		assert.equal(where?.expression.kind, 'membership');
		assert.equal(operand(where, where.expression.right).possibleSourceIds, null);
	});

	test('R35 S02: конфликт связывает два видимых обращения, включая самосоединение', async () => {
		for (const sources of [pairedSources, pairedSources.replace(partners, items).replace('Поставщик', 'СамТовар')]) {
			const { pkg, text } = await analyzeNames(`ВЫБРАТЬ Н.Код ИЗ ${sources} ГДЕ Код = &Код`);
			const [scope] = pkg.scopes;
			const ids = scope.sources.map(source => source.id);
			assert.equal(new Set(ids).size, 2);
			assert.equal(conflicts(pkg).length, 1);
			const [problem] = conflicts(pkg);
			assert.equal(problem.reason, 'multiple-field-sources');
			assert.equal(problem.section, 'where');
			assert.equal(rangeText(text, problem.range), 'Код');
			assert.deepEqual(new Set(problem.candidates.map(candidate => candidate.sourceId)), new Set(ids));
			assert.deepEqual(problem.candidates.map(candidate => [candidate.interpretation, candidate.fieldPath]),
				[['unqualified', ['Код']], ['unqualified', ['Код']]]);
			assert.equal(scope.where?.expression.kind, 'binary');
			const { left } = scope.where.expression;
			const binding = scope.where.fields.find(value => value.field === left);
			assert.deepEqual(binding, { kind: 'unknown', field: left });
			assert.deepEqual(new Set(operand(scope.where, left).possibleSourceIds), new Set(ids));
			assert.deepEqual(scope.where.facts?.[0].fixedFields, []);
			const control = await analyzeNames(`ВЫБРАТЬ К.Код ИЗ ${sources} ГДЕ Н.Код = &Код`);
			assert.deepEqual(control.pkg.nameProblems, []);
			assert.equal(resolved(control.pkg.scopes[0].where!.fields[0]).sourceId, ids[0]);
		}
	});

	test('R35 S03: совпадение псевдонима с полем и проверка квалифицированного хвоста', async () => {
		for (const [alias, suffix, expected] of [
			['СамТовар', 'Код', 'ambiguous'], ['Скаляр', 'Код', 'ambiguous'], ['Поставщик', 'СамТовар', 'ambiguous'],
			['Поставщик', 'ТолькоУКонтрагента', 'not-found'], ['Поставщик', 'Несуществующее', 'not-found'],
		] as const) {
			const result = await analyzeNames(`ВЫБРАТЬ ${alias}.${suffix} КАК Результат ИЗ ${items} КАК ${alias}`);
			const [problem] = result.pkg.nameProblems!;
			assert.equal(problem?.kind, expected, `${alias}.${suffix}`);
			assert.equal(result.pkg.scopes[0].fields[0].kind, 'unknown');
			if (problem.kind === 'ambiguous') {
				assert.equal(problem.candidates.length, 2);
				assert.equal(new Set(problem.candidates.map(candidate => candidate.sourceId)).size, 1);
			}
		}
		const tail = await analyzeNames(`ВЫБРАТЬ Н.Поставщик.ТолькоУКонтрагента ИЗ ${items} КАК Н`);
		assert.deepEqual(tail.pkg.nameProblems, []);
		assert.equal(tail.pkg.scopes[0].fields[0].kind, 'dereference');
		const unnamed = await analyzeNames('ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ' +
			'ВЫБРАТЬ ВТ.Код ИЗ ВТ, (ВЫБРАТЬ 1 КАК ВТ) КАК О');
		assert.equal(conflicts(unnamed.pkg).length, 1);
		const qualifier = conflicts(unnamed.pkg)[0].candidates.find(candidate => candidate.interpretation === 'qualified');
		assert.deepEqual(qualifier?.qualifier, ['ВТ']);
		assert.equal(qualifier.qualifierKind, 'source-name');
		assert.ok(qualifier.declarationRange);
		assert.equal(rangeText(unnamed.text, qualifier.declarationRange), 'Код');
		assert.ok(qualifier.declarationRange.start.character < conflicts(unnamed.pkg)[0].range.start.character);
		const fullQualifier = await analyzeNames(`ВЫБРАТЬ ${items}.Код ИЗ ${items}, (ВЫБРАТЬ 1 КАК Справочник) КАК О`);
		assert.deepEqual(conflicts(fullQualifier.pkg).map(problem => [problem.displayName, problem.reason]),
			[[`${items}.Код`, 'qualifier-field-conflict']]);
		const wildcard = await analyzeNames(`ВЫБРАТЬ Код ИЗ (ВЫБРАТЬ Поставщик.* ИЗ ${items} КАК Поставщик) КАК Внутр, ${partners} КАК К`);
		assert.deepEqual(conflicts(wildcard.pkg).map(problem => rangeText(wildcard.text, problem.range)), ['Поставщик']);
		assert.equal(wildcard.pkg.scopes[1].projection.columns.complete, false);
	});

	test('R35 S04: неполнота не заменяет доказательства наличия или отсутствия поля', async () => {
		const partial = async (parts: readonly string[]) => {
			const schema = await readSchema(parts);
			return schema?.name === partners ? { ...schema, complete: false, fields: schema.fields.filter(field => field.name !== 'Код') }
				: schema;
		};
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Код, Отсутствует ИЗ ${items} КАК Н, ${items} КАК В, Неизвестная КАК К;\n` +
			`ВЫБРАТЬ Код, Отсутствует ИЗ ${items} КАК Н, ${partners} КАК К;\n` +
			'ВЫБРАТЬ Код ИЗ Первая КАК А, Вторая КАК Б', partial);
		assert.deepEqual(pkg.nameProblems!.map(problem => [problem.kind, problem.displayName]),
			[['ambiguous', 'Код'], ['indeterminate', 'Отсутствует'], ['indeterminate', 'Код'],
				['indeterminate', 'Отсутствует'], ['indeterminate', 'Код']]);
		assert.deepEqual(conflicts(pkg)[0].candidates.map(candidate => candidate.sourceLabel), ['Н', 'В']);
		const complete = await analyzeNames(`ВЫБРАТЬ Н.Отсутствует ИЗ ${items} КАК Н`);
		assert.deepEqual(complete.pkg.nameProblems!.map(problem => problem.kind), ['not-found']);
	});

	test('#79: явные и неявные схемы сохраняют источники, диапазоны, привязки и версии #78', async () => {
		const baseline = createHash('sha256');
		for (const [query, ...expected] of [
			[`${items}.Код, ${items}.Наименование, ${partners}.Код КАК Партнер`, [items, partners]],
			[`${items}.Код, Catalog.Номенклатура.Code`, [items]],
			[`Справочник.Нет.Код, Справочник.Нет.Имя, ${partners}.Код`, ['Справочник.Нет', partners]],
			['1'], [`${items}.Код ИЗ ${items}`, [items]],
			['* ИЗ Document.Поставка.Товары КАК Т, Документ.Поставка КАК Д', ['Документ.Поставка']],
			['* ИЗ Справочник.А, Справочник.Б, Справочник.В', ['Справочник.В', 'Справочник.Б', 'Справочник.А']],
			['Справочник.А.Код, Справочник.Б.Код, Справочник.В.Код', ['Справочник.А', 'Справочник.Б', 'Справочник.В']],
			[`* ИЗ Документ.Поставка, Catalog.Номенклатура, ${partners}; ВЫБРАТЬ * ИЗ Catalog.Номенклатура КАК Н, ${items}`,
				[items], [partners, 'Документ.Поставка']],
			[`* ИЗ ${items}; ВЫБРАТЬ ${partners}.Код, Catalog.Номенклатура.Code, Документ.Поставка.Номер`, [items], [partners, 'Документ.Поставка']],
		] as const) {
			const text = queryModule('ВЫБРАТЬ ' + query);
			const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
			const groups: string[][] = [];
			const analyze = targetQuerySemantics(token, async (id, req) => {
				assert.equal(id, 'test');
				assert.equal(req.kind, 'readKnownBatch');
				const names = req.items.map(item => {
					assert.equal(item.kind, 'readQueryTable');
					return item.name.join('.');
				});
				groups.push(names);
				return { kind: 'knownBatchResult', settledOrder: [...names.keys()].reverse(),
					items: await Promise.all(names.map(async name => ({ ok: true as const, value: { schema: await readSchema(name.split('.')) } }))) };
			});
			const load = async () => syntax;
			await analyze('base', load, new Set(), { facts: [] });
			assert.equal(groups.length, 0);
			const reads = new Set<string>();
			const result = await analyze('test', load, reads, { facts: ['nameProblems'] });
			baseline.update(legacySnapshot(result));
			assert.deepEqual([...reads], expected.flat().map(name => 'table:' + name.toLowerCase()));
			await analyze('cached', load, new Set(), { facts: ['conditions'] });
			assert.deepEqual(groups, expected, query);
		}
		// Полная выдача скалярного targetQuerySemantics из cfaf1f39.
		assert.equal(baseline.digest('hex'), '60fdfefbb5279134a7279664b5d55d8cce646700d30d2d6a81e4bab01cb4294d');
	});

	for (const query of ['* ИЗ Catalog.C, Catalog.B, Catalog.A', 'Catalog.A.Code, Catalog.B.Code, Catalog.C.Code']) {
		test('#79: ошибка B сохраняет префикс зависимостей и повтор только B — ' + query, async () => {
			const text = queryModule('ВЫБРАТЬ ' + query);
			const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
			const calls: string[][] = [];
			const analyze = targetQuerySemantics(token, async (_, req) => {
				assert.equal(req.kind, 'readKnownBatch');
				const names = req.items.map(item => { assert.equal(item.kind, 'readQueryTable'); return item.name[1]; });
				calls.push(names);
				return { kind: 'knownBatchResult', settledOrder: [...names.keys()].reverse(),
					items: names.map(name => name === 'B' && calls.length === 1 ?
						{ ok: false, code: 'sourceReadFailed', message: 'B' } : { ok: true, value: { schema: undefined } }) };
			});
			const reads = new Set<string>();
			const run = () => analyze('test', async () => syntax, reads, { facts: ['nameProblems'] });
			await assert.rejects(run(), { code: 'sourceReadFailed', message: 'B' });
			assert.deepEqual([...reads], ['table:catalog.a', 'table:catalog.b']);
			assert.equal((await run()).status, 'ready');
			assert.deepEqual([...reads], ['table:catalog.a', 'table:catalog.b', 'table:catalog.c']);
			assert.deepEqual(calls, [['A', 'B', 'C'], ['B']]);
		});
	}

	test('R35 S05: полные пути без ИЗ связываются с одним экземпляром на объект и сохраняют границу строк', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ ${items}.Код, ${items}.Наименование, ${partners}.Код КАК Партнер ПОМЕСТИТЬ ВТ`);
		const [scope] = pkg.scopes;
		assert.equal(scope.sources.length, 2);
		assert.deepEqual(scope.sources.map(source => source.implicit), [true, true]);
		assert.deepEqual(scope.fields.map(binding => resolved(binding).sourceId),
			[scope.sources[0].id, scope.sources[0].id, scope.sources[1].id]);
		assert.deepEqual(pkg.nameProblems, []);
		assert.equal(pkg.tempTables[0].rowUpperBound, null);
		const explicit = await analyzeNames(`ВЫБРАТЬ ${items}.Код ИЗ ${items}`);
		assert.deepEqual(explicit.pkg.nameProblems, []);
		assert.equal(explicit.pkg.scopes[0].fields[0].kind, 'direct');
		const mixed = await analyzeNames(`SELECT ${items}.Код AS Первый, Catalog.Номенклатура.CODE AS Второй, Code`);
		assert.equal(mixed.pkg.scopes[0].sources.length, 2);
		assert.deepEqual(conflicts(mixed.pkg).map(problem => problem.displayName), ['Code']);
		const path = await analyzeNames(`ВЫБРАТЬ ${items}.Код, Номенклатура.Код ИЗ ${items} КАК Н`);
		assert.deepEqual(path.pkg.scopes[0].fields.map(binding => binding.kind), ['unknown', 'unknown']);
		assert.deepEqual(conflicts(path.pkg), []);
		const constant = await analyzeNames('ВЫБРАТЬ 1 КАК Результат ПОМЕСТИТЬ ВТ');
		assert.deepEqual(constant.pkg.scopes[0].sources, []);
		assert.equal(constant.pkg.tempTables[0].rowUpperBound, 1);
	});

	test('R35 S06: поля ПО, ГДЕ, группировки и ИМЕЮЩИЕ и область индексов результата', async () => {
		const cases = [
			['join', `ВЫБРАТЬ Н.Код ИЗ ${pairedSources.replace('Н.Поставщик = К.Ссылка', 'Код = Н.Код')}`],
			['group-by', `ВЫБРАТЬ КОЛИЧЕСТВО(*) КАК Число ИЗ ${pairedSources} СГРУППИРОВАТЬ ПО Код`],
			['having', `ВЫБРАТЬ Н.Код, КОЛИЧЕСТВО(*) КАК Число ИЗ ${pairedSources} СГРУППИРОВАТЬ ПО Н.Код, К.Код ИМЕЮЩИЕ Код = &Код`],
			['group-by', `ВЫБРАТЬ Н.Код КАК Первый, К.Код КАК Второй ИЗ ${pairedSources}\n` +
				'СГРУППИРОВАТЬ ПО ГРУППИРУЮЩИМ НАБОРАМ ((Код), (Н.Код, К.Код))'],
		] as const;
		for (const [section, query] of cases) {
			const { pkg } = await analyzeNames(query);
			assert.deepEqual(pkg.nameProblems!.map(problem => [problem.section, problem.displayName, problem.kind]),
				[[section, 'Код', 'ambiguous']]);
		}
		for (const name of ['Результат', 'Код', 'Другое']) {
			const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.Код КАК Результат ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н ИНДЕКСИРОВАТЬ ПО ${name}`);
			assert.deepEqual(pkg.nameProblems!.map(problem => [problem.section, problem.kind]),
				name === 'Другое' ? [['index-by', 'not-found']] : []);
			assert.deepEqual(pkg.tempTables[0].columns.names.map(column => column.text), ['Результат']);
		}
		const expanded = await analyzeNames('SELECT Н.* INTO ВТ FROM Catalog.Номенклатура AS Н INDEX BY Н.Код; SELECT Code FROM ВТ');
		assert.deepEqual(expanded.pkg.nameProblems, []);
		assert.ok(expanded.pkg.tempTables[0].columns.names.some(column => column.text === 'Код'));
		assert.equal(expanded.pkg.scopes[1].fields[0].kind, 'direct');
	});

	test('R35 S06: результат имеет приоритет в сортировке, итогах и индексах на подтверждённых позициях', async () => {
		for (const [section, suffix, target] of [
			['order-by', 'УПОРЯДОЧИТЬ ПО Код', ''],
			['totals', 'ИТОГИ ПО Код', ''],
			['totals', 'ИТОГИ КОЛИЧЕСТВО(Код) ПО ОБЩИЕ', ''],
			['index-by', 'ИНДЕКСИРОВАТЬ ПО Код', ' ПОМЕСТИТЬ ВТ'],
		] as const) {
			const makeQuery = (alias: string, extra = '') =>
				`ВЫБРАТЬ Н.Код КАК ${alias}, К.Код КАК Второй${target} ИЗ ${pairedSources}\n${suffix}${extra}`;
			const { pkg } = await analyzeNames(makeQuery('Первый'));
			assert.deepEqual(pkg.nameProblems!.map(problem => [problem.section, problem.kind, problem.displayName]), [[section, 'ambiguous', 'Код']]);
			const result = await analyzeNames(makeQuery('Код'));
			assert.equal(result.pkg.scopes[0].projection.columns.names[0].text, 'Код');
			assert.deepEqual(result.pkg.nameProblems, []);
			if (section === 'order-by') {
				const expression = await analyzeNames(makeQuery('Код', ' + 1'));
				assert.deepEqual(conflicts(expression.pkg).map(problem => problem.displayName), ['Код']);
			}
		}
		const union = await analyzeNames('ВЫБРАТЬ 2 КАК Первый ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ 1 КАК Второй УПОРЯДОЧИТЬ ПО Второй');
		assert.deepEqual(union.pkg.nameProblems!.map(problem => [problem.kind, problem.displayName]), [['not-found', 'Второй']]);
		const subquery = await analyzeNames('SELECT 1 AS Marker ORDER BY 1 IN (SELECT 1)');
		assert.equal(subquery.pkg.scopes.length, 2);
		assert.deepEqual(subquery.pkg.nameProblems, []);
	});

	test('R35 S06: сортировка сохраняет ссылки на колонки с известными и неизвестными позициями', async () => {
		const { pkg, text } = await analyzeNames('SELECT N.Код AS X, 1 AS D, 2 AS D, N.Наименование AS Y, Z.*, N.Поставщик AS P ' +
			`FROM ${items} AS N ORDER BY P, Y, X, P`);
		assert.deepEqual(pkg.nameProblems!.map(problem => [problem.section, problem.kind, rangeText(text, problem.range)]),
			[['select', 'not-found', 'Z']]);
		const [{ projection, otherFieldUses }] = pkg.scopes;
		assert.deepEqual(projection.columns.details?.map(column => [column.name, column.position]),
			[['X', 0], ['Y', 3], ['P', undefined]]);
		assert.ok(otherFieldUses);
		assert.equal(otherFieldUses.length, 4);
		for (const [index, position] of [4, 3, 0, 4].entries()) {
			const binding = projection.items[position].fields[0];
			assert.ok(binding);
			assert.strictEqual(otherFieldUses[index], binding);
		}
	});

	test('R35 S07–08: повторные звёздочки учитывают пересечение основ и поздние псевдонимы', async () => {
		const { pkg } = await analyzeNames('SELECT S.*, S.*, S.*, S.*, 0 AS a4, 1 AS A11 FROM (SELECT 1 AS A, 2 AS A1) AS S');
		assert.deepEqual(pkg.nameProblems, []);
		assert.deepEqual(pkg.scopes[0].projection.columns.names.map(column => column.text),
			['A', 'A1', 'A2', 'A12', 'A3', 'A13', 'A5', 'A14', 'a4', 'A11']);
	});

	test('R35 S07–08: имена, звёздочка, тип ВТ и конфликт имён результата вложенной выборки', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.Код, Н.Поставщик.Код, Н.Поставщик.Код, Н.Поставщик ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н;\n` +
			`ВЫБРАТЬ Код, ВТ.Поставщик.ТолькоУКонтрагента ИЗ ВТ, (ВЫБРАТЬ 1 КАК Код ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ 2 КАК Другое) КАК Внутр`);
		const [state] = pkg.tempTables;
		assert.equal(state.columns.complete, true);
		assert.deepEqual(state.columns.names.map(column => column.text), ['Код', 'ПоставщикКод', 'ПоставщикКод1', 'Поставщик']);
		assert.deepEqual(state.columns.details?.find(column => column.name === 'Поставщик')?.type?.types, [partnerRef]);
		assert.deepEqual(conflicts(pkg).map(problem => [problem.displayName, problem.candidates.map(candidate => candidate.sourceLabel)]),
			[['Код', ['ВТ', 'Внутр']]]);
		const outer = pkg.scopes.find(scope => scope.sources.some(source => source.tempTableStateId === state.id));
		assert.ok(outer);
		assert.equal(outer.fields.find(binding => binding.field.segments.at(-1)?.text === 'ТолькоУКонтрагента')?.kind, 'dereference');
		const star = await analyzeNames(`ВЫБРАТЬ Н.*, Н.Представление КАК ЯвноеПредставление ИЗ ${items} КАК Н`);
		assert.deepEqual(star.pkg.nameProblems, []);
		assert.deepEqual(star.pkg.scopes[0].projection.columns.names.map(column => column.text),
			['Ссылка', 'Код', 'Наименование', 'СамТовар', 'Поставщик', 'Скаляр', 'СмешаннаяСсылка', 'ЯвноеПредставление']);
		const bilingual = await analyzeNames('SELECT T.Code INTO Tt FROM Catalog.Номенклатура AS T; SELECT X.Code, X.Код FROM Tt AS X');
		assert.deepEqual(bilingual.pkg.nameProblems, []);
		assert.deepEqual(bilingual.pkg.scopes[1].fields.map(binding => binding.kind), ['direct', 'direct']);
		const bilingualStar = await analyzeNames('SELECT X.Код, X.Code FROM (SELECT N.* FROM Catalog.Номенклатура AS N) AS X');
		assert.deepEqual(bilingualStar.pkg.nameProblems, []);
		assert.deepEqual(bilingualStar.pkg.scopes[0].fields.map(binding => binding.kind), ['direct', 'direct']);
		assert.deepEqual(bilingualStar.pkg.scopes[1].projection.columns.names.slice(0, 3).map(column => column.text),
			['Ссылка', 'Код', 'Наименование']);
	});

	test('R35 S09: корреляция В видит только ближайшую подходящую область, подзапрос ИЗ изолирован', async () => {
		for (const [projection, innerFrom, expectedScope] of [
			['Код', ` ИЗ ${partners} КАК К`, 1],
			['Скаляр', ` ИЗ ${partners} КАК К`, 0],
			['Н.Код', '', 0],
		] as const) {
			const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н ГДЕ Н.Код В (ВЫБРАТЬ ${projection}${innerFrom})`);
			assert.deepEqual(pkg.nameProblems, []);
			assert.equal(resolved(pkg.scopes[1].fields[0]).sourceId, pkg.scopes[expectedScope].sources[0].id);
		}
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н, ${partners} КАК К ГДЕ Н.Код В (ВЫБРАТЬ Код)`);
		assert.deepEqual(conflicts(pkg)[0].candidates.map(candidate => candidate.sourceLabel), ['Н', 'К']);
		const isolated = await analyzeNames(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н, (ВЫБРАТЬ Н.Поставщик КАК Поставщик) КАК К`);
		assert.equal(isolated.pkg.scopes[1].fields[0].kind, 'unknown');
		assert.deepEqual(conflicts(isolated.pkg), []);
		const visible = await analyzeNames(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н\n` +
			'ВНУТРЕННЕЕ СОЕДИНЕНИЕ Документ.Поставка КАК Д ПО Код = Д.Номер\n' +
			`ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${partners} КАК К ПО Д.Номер = К.Код`);
		assert.deepEqual(visible.pkg.nameProblems, []);
		const [scope] = visible.pkg.scopes;
		assert.equal(resolved(scope.joins[0].fields[0]).sourceId, scope.sources[0].id);
	});

	test('R35 S10: виртуальный аргумент и вложенная табличная часть имеют собственные поля', async () => {
		const { pkg } = await analyzeNames(`ВЫБРАТЬ Док.Товары.(Номенклатура, Количество), Ост.Номенклатура ИЗ Документ.Поставка КАК Док,\n` +
			`${items} КАК Номенклатура, ${balance}(, Номенклатура = &ПустаяНоменклатура) КАК Ост;\n` +
			`ВЫБРАТЬ Док.Товары.Номенклатура ИЗ Документ.Поставка КАК Док; ВЫБРАТЬ Т.Номенклатура ИЗ ${goods} КАК Т;\n` +
			`ВЫБРАТЬ О.Номенклатура ИЗ ${turnovers}(, , День, Номенклатура = &Товар) КАК О`);
		assert.deepEqual(pkg.nameProblems, []);
		const [scope, tabularPath, tabularSource] = pkg.scopes;
		assert.equal(scope.projection.columns.names[0].text, 'Товары');
		assert.equal(tabularPath.projection.columns.names[0].text, 'Товары');
		assert.equal(resolved(tabularSource.fields[0]).column?.name, 'Номенклатура');
		const argument = scope.sources.find(source => source.source.alias?.text === 'Ост')?.parameters?.[1].condition;
		assert.equal(argument?.fields.length, 1);
		assert.deepEqual(resolved(argument.fields[0]).column?.type?.types, [itemRef]);
		const missing = await analyzeNames('ВЫБРАТЬ Док.Товары.(Номенклатура) ИЗ Документ.Поставка КАК Док',
			async () => undefined);
		assert.ok(missing.pkg.nameProblems!.some(problem => problem.kind === 'indeterminate'));
		assert.deepEqual(conflicts(missing.pkg), []);
		const incomplete = await analyzeNames('ВЫБРАТЬ Док.НеизвестнаяЧасть.(Номенклатура) ИЗ Документ.Поставка КАК Док',
			async parts => {
				const schema = await readSchema(parts);
				return schema && { ...schema, nestedTablesComplete: undefined };
			});
		assert.ok(incomplete.pkg.nameProblems!.some(problem => problem.kind === 'indeterminate'));
		assert.deepEqual(conflicts(incomplete.pkg), []);
		const qualifier = await analyzeNames(`ВЫБРАТЬ Товары.Код ИЗ Документ.Поставка КАК Д, ${items} КАК Товары`);
		assert.deepEqual(conflicts(qualifier.pkg).map(problem => [problem.displayName, problem.reason]),
			[['Товары.Код', 'qualifier-field-conflict']]);
	});

	test('R35 S11: типы читаются на требуемом пути, неизвестный тип остаётся неопределённым', async () => {
		for (const known of [true, false]) {
			const reads: string[] = [];
			const { pkg } = await analyzeNames(`ВЫБРАТЬ Н.Поставщик.Код, Н.Поставщик.ТолькоУКонтрагента ИЗ ${items} КАК Н`,
				async parts => {
					const schema = await readSchema(parts);
					if (!schema) { return; }
					reads.push(schema.name);
					return known || schema.name !== items ? schema : { ...schema, fields: schema.fields.map(field =>
						field.name === 'Поставщик' ? { ...field, type: null } : field) };
				});
			assert.deepEqual(reads, known ? [items, partners] : [items]);
			assert.deepEqual(pkg.nameProblems!.map(problem => problem.kind), known ? [] : ['indeterminate', 'indeterminate']);
		}
	});

	test('R35 S11: хвост проверяется у первого корня, включая типы выходных колонок', async () => {
		const ref = `(ВЫБРАТЬ Н.Поставщик КАК Владелец ИЗ ${items} КАК Н) КАК С1`;
		const scalar = `(ВЫБРАТЬ К.ТолькоУКонтрагента КАК Владелец ИЗ ${partners} КАК К) КАК С2`;
		for (const [sources, expected] of [[`${ref}, ${scalar}`, 'ambiguous'], [`${scalar}, ${ref}`, 'not-found']] as const) {
			const { pkg } = await analyzeNames(`ВЫБРАТЬ Владелец.Код ИЗ ${sources}`);
			assert.deepEqual(pkg.nameProblems!.map(problem => [problem.kind, problem.displayName]), [[expected, 'Владелец.Код']]);
			assert.equal(pkg.scopes[0].fields[0].kind, 'unknown');
		}
		const cast = await analyzeNames(`ВЫБРАТЬ ВЫРАЗИТЬ(Н.СмешаннаяСсылка КАК ${partners}).ТолькоУКонтрагента ИЗ ${items} КАК Н`);
		assert.deepEqual(cast.pkg.nameProblems, []);
		assert.equal(cast.pkg.scopes[0].fields[0].kind, 'direct');
		assert.deepEqual(cast.pkg.scopes[0].projection.columns.names.map(column => column.text), ['Поле1']);
	});

	test('Пропуск синтаксического анализа сохраняет причину', async () => {
		const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text: 'Процедура Тест()' }, token), token);
		assert.equal(syntax.status, 'skipped');
		assert.deepEqual(await analyzeQuerySemantics(syntax, token), syntax);
		assert.deepEqual(await analyzeQuerySemantics(syntax, token, readSchema), syntax);
	});

	test('Отмена цели между инструкциями прерывает семантический проход', async () => {
		const text = 'Процедура Тест()\nА = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Код ИЗ ВТ";\nКонецПроцедуры';
		const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
		let cancelled = false;
		const pending = analyzeQuerySemantics(syntax, { get isCancellationRequested() { return cancelled; } });
		setImmediate(() => { cancelled = true; });
		await assert.rejects(pending, { code: 'cancelled' });
	});

	test('R35: отмена после чтения связанной схемы прерывает выдачу результата', async () => {
		const text = queryModule(`ВЫБРАТЬ Н.Поставщик.Код ИЗ ${items} КАК Н`);
		const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
		const requests: string[] = [];
		let cancelled = false;
		await assert.rejects(analyzeQuerySemantics(syntax, { get isCancellationRequested() { return cancelled; } }, async parts => {
			const schema = await readSchema(parts);
			requests.push(schema?.name ?? parts.join('.'));
			if (schema?.name === partners) { cancelled = true; }
			return schema;
		}), { code: 'cancelled' });
		assert.deepEqual(requests, [items, partners]);
	});

	test('Отмена при загрузке виртуальной таблицы, пути в её аргументе и перед выдачей результата', async () => {
		const text = queryModule(`ВЫБРАТЬ 1 ИЗ ${balance}(, Номенклатура.Код = &Код) КАК О`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		for (const stage of ['preload', 'argument', 'return']) {
			const requests: string[] = [];
			const cancellation = { isCancellationRequested: false };
			await assert.rejects(analyzeQuerySemantics(syntax, cancellation, async parts => {
				const name = parts.join('.');
				requests.push(name);
				if (name === (stage === 'preload' ? balance : items)) {
					if (stage === 'return') { setImmediate(() => { cancellation.isCancellationRequested = true; }); }
					else { cancellation.isCancellationRequested = true; }
				}
				return readSchema(parts);
			}), { code: 'cancelled' });
			assert.deepEqual(requests, stage === 'preload' ? [balance] : [balance, items]);
		}
	});

	test('Доказуемые границы и контрпримеры', async () => {
		const cases: readonly [string, number | null][] = [
			['ВЫБРАТЬ ПЕРВЫЕ 10 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', 10],
			['ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ', 1],
			['SELECT 1 AS Code INTO Temp WHERE Catalog.Items.Code <> 0', null],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ Т.Ссылка = &Ссылка', 1],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ &Ссылка = Т.Ссылка', 1],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары.Цены КАК Т ГДЕ Т.Ссылка = &Ссылка', null],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ Т.Ссылка = &Ссылка ИЛИ Т.Код = &Код', null],
			['ВЫБРАТЬ КОЛИЧЕСТВО(*) КАК Количество ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', 1],
			['ВЫБРАТЬ Т.Код, КОЛИЧЕСТВО(*) КАК Количество ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', null],
			['ВЫБРАТЬ Т.Код, Т.Имя ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ГДЕ Т.Код = &Код И Т.Имя = &Имя СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', 1],
			['ВЫБРАТЬ Т.Код, Т.Имя ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ГДЕ Т.Код = &Код СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', null],
			['ВЫБРАТЬ ПЕРВЫЕ 2 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ПЕРВЫЕ 3 Т.Код ИЗ Источник КАК Т', 5],
			['ВЫБРАТЬ ПЕРВЫЕ 2 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ Т.Код ИЗ Источник КАК Т', null],
			['ВЫБРАТЬ ПЕРВЫЕ 9007199254740991 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ПЕРВЫЕ 1 Т.Код ИЗ Источник КАК Т', null],
		];
		for (const [query, expected] of cases) {
			const pkg = await analyze(query);
			assert.equal(pkg.tempTables[0].rowUpperBound, expected, query);
		}
	});

	test('Одинаковые фиксированные значения в ИЛИ и независимый ЕСТЬNULL ограничивают число строк', async () => {
		const cases: readonly [string, number | null][] = [
			['Справочник.Товары КАК Т ГДЕ ((&Ссылка = Т.Ссылка И Т.Код > 0) ИЛИ ((Т.Ссылка = (&Ссылка) И Т.Код < 5) ИЛИ (Т.Ссылка = &Ссылка И Т.Код = 10)))', 1],
			['Справочник.Товары КАК Т ГДЕ Т.Ссылка = &А ИЛИ Т.Ссылка = &Б', null],
			['Источник КАК Т ГДЕ Т.Код = "A""B" ИЛИ "A""B" = Т.Код СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ Т.Код = "abc" ИЛИ Т.Код = "ABC" СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = "42" ИЛИ Т.Код = 42 СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = &Код ИЛИ Т.Имя = &Имя СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = &Код + (2 * 3) СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ ЕСТЬNULL(&Код, &Резерв) = Т.Код СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ Т.Код = ЕСТЬNULL(&Код, Т.Резерв) СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = ЕСТЬNULL(&Код, &Резерв) СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', null],
		];
		for (const [clause, expected] of cases) {
			const pkg = await analyze(`ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ ${clause}`);
			assert.equal(pkg.tempTables[0].rowUpperBound, expected, clause);
		}
		for (const clause of [
			'Справочник.Товары КАК Т ГДЕ Т.Ссылка = &Ссылка ИЛИ Т.Ссылка = &Ссылка',
			'Источник КАК Т ГДЕ Т.Код = &Код ИЛИ Т.Код = &Код СГРУППИРОВАТЬ ПО Т.Код',
			'Справочник.Товары КАК Т ГДЕ Т.Ссылка = ЕСТЬNULL(&Ссылка, &Резерв)',
			'Источник КАК Т ГДЕ Т.Код = ЕСТЬNULL(&Код, &Резерв) СГРУППИРОВАТЬ ПО Т.Код',
		]) {
			const pkg = await analyze(`ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ ${clause}; ВЫБРАТЬ ВТ.Код ИЗ ВТ ГДЕ ВТ.Код = &Код`);
			assert.equal(pkg.tempTables.length, 1, clause);
			const [state] = pkg.tempTables;
			assert.equal(state.rowUpperBound, 1, clause);
			assert.deepEqual(state.indexes, [], clause);
			assert.equal(pkg.scopes[0].where?.expression.kind, 'binary', clause);
			const bindings = pkg.scopes.flatMap(scope => scope.sources.filter(source => source.tempTableStateId !== undefined));
			assert.deepEqual(bindings, [pkg.scopes[1].sources[0]], clause);
			assert.equal(bindings[0].tempTableStateId, state.id, clause);
		}
		const pkg = await analyze('SELECT T.Code INTO Temp FROM Document.Items AS T WHERE T.Ref = ISNULL(&Ref, &Fallback)');
		assert.equal(pkg.tempTables[0].rowUpperBound, 1);
	});

	test('Операнд сохраняет исходный узел, точные зависимости и неизменяемые записи', async () => {
		const pkg = await analyze('SELECT S.Code INTO Temp FROM Source AS S; SELECT A.Code FROM Temp AS A ' +
			'JOIN Temp AS B ON A.Code = B.Code WHERE A.Code = (B.Code + B.Code + &Delta) AND A.Code = &Code');
		const [, scope] = pkg.scopes;
		const [a, b] = scope.sources;
		assert.notEqual(a.id, b.id);
		assert.equal(a.tempTableStateId, b.tempTableStateId);
		const [join] = scope.joins;
		assert.equal(join.expression.kind, 'binary');
		assert.deepEqual(join.required, [join.expression]);
		assert.deepEqual(operand(join, join.expression.left).possibleSourceIds, [a.id]);
		assert.deepEqual(operand(join, join.expression.right).possibleSourceIds, [b.id]);
		const { where } = scope;
		assert.ok(where);
		assert.equal(where.expression.kind, 'binary');
		const { left, right } = where.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(right.kind, 'binary');
		assert.equal(left.right.kind, 'group');
		assert.deepEqual(where.required, [left, right]);
		const grouped = operand(where, left.right);
		const parameter = operand(where, right.right);
		assert.deepEqual(grouped.possibleSourceIds, [b.id]);
		assert.deepEqual(parameter.possibleSourceIds, []);
		assert.ok(Object.isFrozen(where.operands));
		assert.ok(Object.isFrozen(grouped));
		assert.ok(Object.isFrozen(grouped.possibleSourceIds));
		assert.ok(Object.isFrozen(parameter.possibleSourceIds));
	});

	for (const [description, projection, complete, tempCandidate] of [
		['полная схема исключает ВТ без искомой колонки', 'S.Code', true, false],
		['полная схема включает ВТ с искомой колонкой', 'S.Code, S.Other', true, true],
		['неполная схема оставляет ВТ среди кандидатов', 'S.Code, S.*', false, true],
	] as const) {
		test(`При неоднозначном поле ${description}`, async () => {
			const pkg = await analyze(`SELECT ${projection} INTO Temp FROM Source AS S; ` +
				'SELECT T.Code FROM Temp AS T, Source1 AS S1, Source2 AS S2 WHERE T.Code = Other');
			const [, scope] = pkg.scopes;
			const [t, s1, s2] = scope.sources;
			assert.equal(pkg.tempTables.length, 1);
			const [state] = pkg.tempTables;
			assert.equal(state.columns.complete, complete);
			if (projection === 'S.Code') { assert.deepEqual(state.columns.names.map(name => name.text), ['Code']); }
			const bindings = pkg.scopes.flatMap(scope => scope.sources.filter(source => source.tempTableStateId !== undefined));
			assert.deepEqual(bindings, [t]);
			assert.equal(t.tempTableStateId, state.id);
			const { where } = scope;
			assert.ok(where);
			assert.equal(where.expression.kind, 'binary');
			assert.equal(where.fields[0].kind, 'direct');
			assert.equal(where.fields[0].sourceId, t.id);
			assert.equal(where.fields[1].kind, 'unknown');
			const possible = operand(where, where.expression.right).possibleSourceIds;
			assert.ok(possible);
			const expected = tempCandidate ? [t.id, s1.id, s2.id] : [s1.id, s2.id];
			assert.equal(possible.length, expected.length);
			assert.deepEqual(new Set(possible), new Set(expected));
		});
	}

	test('Неразрешённое имя без кандидатов и список операндов В', async () => {
		const pkg = await analyze('SELECT S.Code INTO Temp FROM Source AS S; ' +
			'SELECT T.Code FROM Temp AS T WHERE T.Code = Other AND T.Code IN (1, &Code, T.Code)');
		const [, scope] = pkg.scopes;
		const { where } = scope;
		assert.ok(where);
		assert.equal(where.expression.kind, 'binary');
		const { left, right } = where.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(where.fields.find(binding => binding.field === left.right)?.kind, 'unknown');
		assert.equal(operand(where, left.right).possibleSourceIds, null);
		assert.equal(right.kind, 'membership');
		assert.equal(right.right.kind, 'list');
		assert.deepEqual(operand(where, right.right).possibleSourceIds, [scope.sources[0].id]);
	});

	test('Граница ВТ наследуется только для неразмножающей выборки', async () => {
		const pkg = await analyze('ВЫБРАТЬ ПЕРВЫЕ 7 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т; ' +
			'ВЫБРАТЬ ВТ.Код ПОМЕСТИТЬ ВТ2 ИЗ ВТ; ' +
			'ВЫБРАТЬ А.Код ПОМЕСТИТЬ ВТ3 ИЗ ВТ КАК А ВНУТРЕННЕЕ СОЕДИНЕНИЕ ВТ КАК Б ПО А.Код = Б.Код');
		assert.deepEqual(pkg.tempTables.map(state => state.rowUpperBound), [7, 7, null]);
	});

	test('Уничтожение и создание начинают новую жизнь таблицы', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Старое ПОМЕСТИТЬ ВТ; УНИЧТОЖИТЬ ВТ; ' +
			'ВЫБРАТЬ 2 КАК Новое ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Новое ИЗ ВТ');
		assert.equal(pkg.tempTables.length, 2);
		const [oldState, newState] = pkg.tempTables;
		assert.notEqual(oldState.id, newState.id);
		assert.notEqual(oldState.createInstructionIndex, newState.createInstructionIndex);
		assert.deepEqual(oldState.columns.names.map(name => name.text), ['Старое']);
		assert.deepEqual(newState.columns.names.map(name => name.text), ['Новое']);
		assert.notDeepEqual(oldState.name.range, newState.name.range);
		const last = pkg.package.instructions[3];
		assert.equal(last.kind, 'select');
		assert.equal(pkg.scopes.find(scope => scope.branch === last.first)?.sources[0].tempTableStateId, newState.id);
		const next = await analyzeNames(`ВЫБРАТЬ Н.Поставщик КАК Поле ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н;\n` +
			`ВЫБРАТЬ Н.Поставщик КАК Поле ДОБАВИТЬ ВТ ИЗ ${items} КАК Н;\n` +
			'ВЫБРАТЬ ВТ.Поле.Код ИЗ ВТ; УНИЧТОЖИТЬ ВТ; ВЫБРАТЬ 2 КАК Новое ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Поле.Код ИЗ ВТ');
		assert.deepEqual(next.pkg.nameProblems!.map(problem => [problem.displayName, problem.kind]), [['ВТ.Поле.Код', 'not-found']]);
	});

	test('Повторное помещение делает имя неопределённым до уничтожения', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ 2 КАК Код ПОМЕСТИТЬ вт; ' +
			'ВЫБРАТЬ 3 КАК Код ДОБАВИТЬ ВТ; ВЫБРАТЬ ВТ.Код ИЗ вт; УНИЧТОЖИТЬ ВТ; ' +
			'ВЫБРАТЬ 4 КАК Код ПОМЕСТИТЬ вт; ВЫБРАТЬ ВТ.Код ИЗ ВТ');
		assert.equal(pkg.tempTables.length, 2);
		const before = pkg.package.instructions[3], after = pkg.package.instructions[6];
		assert.equal(before.kind, 'select');
		assert.equal(after.kind, 'select');
		assert.equal(pkg.scopes.find(scope => scope.branch === before.first)?.sources[0].tempTableStateId, undefined);
		assert.equal(pkg.scopes.find(scope => scope.branch === after.first)?.sources[0].tempTableStateId, pkg.tempTables[1].id);
	});

	test('Порядок составного В и локальное перекрытие псевдонима', async () => {
		const pkg = await analyze('ВЫБРАТЬ Внешний.Код ИЗ Источник КАК Внешний ' +
			'ГДЕ (Внешний.Код, Внешний.Имя) В (ВЫБРАТЬ Внешний.Имя, Внешний.Код ИЗ Другой КАК Внешний)');
		const outer = pkg.scopes.find(scope => scope.where?.memberships.length);
		assert.ok(outer?.where);
		const membership = outer.where.memberships[0];
		const pairs = membership.branches[0].pairs;
		assert.ok(pairs);
		assert.equal(pairs.length, 2);
		assert.deepEqual(pairs.map(pair => resolved(pair.left.fields[0]).name.text), ['Код', 'Имя']);
		assert.deepEqual(pairs.map(pair => resolved(pair.right.fields[0]).name.text), ['Имя', 'Код']);
		assert.notEqual(resolved(pairs[0].left.fields[0]).sourceId, resolved(pairs[0].right.fields[0]).sourceId);
		const { left, right } = membership.expression;
		assert.equal(left.kind, 'tuple');
		assert.deepEqual(operand(outer.where, left).possibleSourceIds, [outer.sources[0].id]);
		for (const item of left.items) {
			assert.deepEqual(operand(outer.where, item).possibleSourceIds, [outer.sources[0].id]);
		}
		assert.deepEqual(operand(outer.where, right).possibleSourceIds, []);
	});

	test('Корреляция В учитывает вторую ветвь UNION ALL и вложенную выборку', async () => {
		for (const correlated of [false, true]) {
			const pkg = await analyze('SELECT T.Code FROM Source AS T WHERE T.Code IN ' +
				'(SELECT U.Code FROM Source1 AS U UNION ALL SELECT V.Code FROM Source2 AS V WHERE V.Code IN ' +
				`(SELECT N.Code FROM Source3 AS N WHERE N.Code = ${correlated ? 'T' : 'V'}.Code))`);
			const outer = pkg.scopes.find(scope => scope.where?.expression.kind === 'membership' &&
				scope.where.expression.right.kind === 'subquery' && scope.where.expression.right.query.unions.length === 1);
			assert.ok(outer?.where);
			const { expression } = outer.where;
			assert.equal(expression.kind, 'membership');
			assert.equal(expression.right.kind, 'subquery');
			assert.equal(Object.hasOwn(expression.right.query, 'instructionIndex'), false);
			assert.deepEqual(operand(outer.where, expression.right).possibleSourceIds, correlated ? [outer.sources[0].id] : []);
		}
	});

	test('Корреляция В учитывает проекцию и условия даже без позиционных пар', async () => {
		for (const [subquery, hasPairs, dependency] of [
			['SELECT T.Code AS Code FROM Source1 AS U', true, 'external'],
			['SELECT U.* FROM Source1 AS U WHERE U.Code = T.Code', false, 'external'],
			['SELECT U.* FROM Source1 AS U WHERE U.Code = &Code', false, 'independent'],
			['SELECT TOP 1 U.Code FROM Source1 AS U ORDER BY T.Code', true, 'external'],
		] as const) {
			const pkg = await analyze(`SELECT T.Code FROM Source AS T WHERE T.Code IN (${subquery})`);
			const outer = pkg.scopes[0];
			const { where } = outer;
			assert.ok(where);
			const [membership] = where.memberships;
			assert.equal(membership.branches[0].pairs !== null, hasPairs, subquery);
			const expected = dependency === 'external' ? [outer.sources[0].id] : [];
			assert.deepEqual(operand(where, membership.expression.right).possibleSourceIds, expected, subquery);
		}
	});

	test('Однозначная локальная привязка исключает внешнего кандидата подзапроса', async () => {
		for (const ambiguous of [false, true]) {
			const secondSource = ambiguous ? ', AnotherSource AS J' : '';
			const pkg = await analyze('SELECT O.Code FROM OuterSource AS O WHERE O.Code IN ' +
				`(SELECT Code FROM InnerSource AS I${secondSource} WHERE Code = &Code)`);
			const [outer, inner] = pkg.scopes;
			const { where } = inner;
			assert.ok(where);
			const { expression } = where;
			assert.equal(expression.kind, 'binary');
			const localIds = inner.sources.map(source => source.id);
			const outerId = outer.sources[0].id;
			const possible = operand(where, expression.left).possibleSourceIds;
			assert.ok(possible);
			assert.equal(where.fields[0].kind, ambiguous ? 'unknown' : 'direct');
			assert.deepEqual(new Set(possible), new Set(ambiguous ? [...localIds, outerId] : localIds));
			assert.ok(outer.where);
			const [membership] = outer.where.memberships;
			assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, ambiguous ? [outerId] : []);
		}
	});

	test('ПО учитывает видимый псевдоним и не замещает скрытый источник кандидатом', async () => {
		const pkg = await analyze('SELECT Z.X FROM A JOIN B ON A.X = B.X AND A.Y = Z.Y, Z');
		const scope = pkg.scopes[0];
		const [join] = scope.joins;
		assert.equal(join.expression.kind, 'binary');
		const { left, right } = join.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(right.kind, 'binary');
		assert.deepEqual(operand(join, left.right).possibleSourceIds, [scope.sources[1].id]);
		assert.equal(operand(join, right.right).possibleSourceIds, null);
	});

	test('Скрытый локальный псевдоним в ПО не перекрывает видимый внешний', async () => {
		const pkg = await analyze('SELECT T.Code FROM Source AS T WHERE T.Code IN ' +
			'(SELECT A.Code FROM A JOIN B ON A.Code = T.Code, Other AS T)');
		const [outer, inner] = pkg.scopes;
		const outerId = outer.sources[0].id;
		const [join] = inner.joins;
		assert.equal(join.expression.kind, 'binary');
		assert.equal(resolved(join.fields[1]).sourceId, outerId);
		assert.deepEqual(operand(join, join.expression.right).possibleSourceIds, [outerId]);
		assert.ok(outer.where);
		const [membership] = outer.where.memberships;
		assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, [outerId]);
	});

	test('В сохраняет области привязок вложенного ИЗ и аргументов виртуальной таблицы', async () => {
		for (const makeSubquery of [
			(field: string) => `SELECT D.Code FROM (SELECT ${field} AS Code FROM Source2 AS V) AS D`,
			(field: string) => `SELECT V.Code FROM РегистрНакопления.Товары.Остатки(&Период, ${field} = &Code) AS V`,
		]) {
			for (const qualified of ['V', 'T']) {
				const name = `${qualified}.Code`;
				const pkg = await analyze(`SELECT T.Code FROM Source AS T WHERE T.Code IN (${makeSubquery(name)})`);
				const [outer] = pkg.scopes;
				const inner = pkg.scopes.find(scope => scope.sources.some(({ source }) => source.alias?.text === 'V'));
				assert.ok(inner);
				const binding = inner.fields.find(field => field.field.segments.map(segment => segment.text).join('.') === name);
				assert.ok(binding);
				assert.equal(binding.kind, qualified === 'V' ? 'direct' : 'dereference');
				assert.equal(resolved(binding).sourceId, inner.sources[0].id);
				assert.ok(outer.where);
				const [membership] = outer.where.memberships;
				assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, qualified === 'V' ? [] : null);
			}
		}
	});

	test('Разыменование и видимость источников в подзапросе условия соединения', async () => {
		const simple = await analyze('SELECT Ref.Phone FROM Document.Request.Items');
		assert.equal(simple.scopes[0].fields[0].kind, 'dereference');
		const pkg = await analyze('SELECT Z.X FROM A JOIN B ON A.X IN ' +
			'(SELECT C.X FROM C WHERE B.X = C.X AND Z.X = C.X), Z');
		const inner = pkg.scopes.find(scope => scope.where?.fields.some(binding => binding.field.segments[0].text === 'B'));
		assert.ok(inner?.where);
		const bindings = inner.where.fields;
		const outer = pkg.scopes.find(scope => scope.branch === (pkg.package.instructions[0].kind === 'select'
			? pkg.package.instructions[0].first : undefined));
		assert.ok(outer);
		const b = outer.sources.find(source => source.source.kind === 'table' && source.source.name.segments[0].text === 'B');
		assert.ok(b);
		assert.equal(resolved(bindings[0]).sourceId, b.id);
		assert.equal(bindings[2].kind, 'unknown');
		assert.equal(resolved(bindings[1]).sourceId, inner.sources[0].id);
		assert.equal(resolved(bindings[3]).sourceId, inner.sources[0].id);
		const condition = outer.joins[0];
		assert.equal(condition.expression.kind, 'membership');
		assert.equal(operand(condition, condition.expression.right).possibleSourceIds, null);
	});

	test('Имена колонок объединения принадлежат первой ветви, индекс — всей инструкции', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Первая ПОМЕСТИТЬ ВТ ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ 2 КАК Вторая ИНДЕКСИРОВАТЬ ПО Первая');
		assert.deepEqual(pkg.tempTables[0].columns.names.map(name => name.text), ['Первая']);
		assert.equal(pkg.tempTables[0].indexes.length, 1);
	});
});
