import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { ReadQueryFieldType } from '../../features/codeStyle/analysis/sdbl/queryMetadata';
import type { QueryTableField, QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import type { RequestSource, SourceRequest } from '../../features/codeStyle/core/requests/targetData';
import { targetQuerySemantics } from '../../features/codeStyle/ruleApi/targetQuerySemantics';
import { deferred } from './helpers';
import { balance, items, partnerRef, partners, queryModule, rangeText, readSchema, token, uri } from './queryNameFixture';

const unrelated: readonly QueryTableField[] = Array.from({ length: 199 }, (_, i) => ({
	name: 'Сосед' + i, kind: 'attribute', type: { typeSets: ['cfg:DefinedType.Отдельный' + i] },
}));

async function syntax(query: string) {
	const text = queryModule(query);
	const parsed = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
	assert.equal(parsed.status, 'ready');
	assert.equal(parsed.model.packages.length, 1);
	assert.deepEqual(parsed.model.skippedPackages, []);
	return { text, parsed };
}

async function ownedSchema(): Promise<QueryTableSchema> {
	const sample = await readSchema(items.split('.'));
	assert.ok(sample);
	return { ...sample, owner: { kind: 'Catalog', name: 'Номенклатура',
		fullName: 'Catalog.Номенклатура', displayName: items, sourceKey: 'cf', targetKey: 'item', uri: 'file:///item.xml' } };
}

function recordTypes() {
	const fields: string[] = [];
	const read: ReadQueryFieldType = async (_schema, field) => {
		fields.push(field.name);
		return resolveValueType(field.type ?? {});
	};
	return { fields, read };
}

suite('Code Style #51: выборочные факты запросов', () => {
	test('Прямые имена и звёздочка на 200 полях обходятся без типов', async () => {
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		const fields: QueryTableField[] = [{ name: 'ИНН', nameEn: 'TaxId', kind: 'attribute', type: { types: ['xs:string'] } },
			...unrelated];
		const types = recordTypes();
		const read = async () => ({ ...schema, fields });
		for (const [query, expected] of [
			[`SELECT Н.TaxId, Н.НетПоля FROM ${items} AS Н`, [['not-found', 'Н.НетПоля']]],
			[`ВЫБРАТЬ Н.*, ИНН ИЗ ${items} КАК Н, Catalog.Номенклатура КАК М`, [['ambiguous', 'ИНН']]],
			[`ВЫБРАТЬ Н.* ИЗ ${items} КАК Н`, []],
		] as const) {
			const { text, parsed } = await syntax(query);
			const result = await analyzeQuerySemantics(parsed, token, read, types.read, ['nameProblems']);
			assert.equal(result.status, 'ready');
			const [pkg] = result.packages;
			assert.deepEqual(pkg.nameProblems.map(problem => [problem.kind, rangeText(text, problem.range)]), expected);
			assert.ok(!('memberAccesses' in pkg));
			assert.ok(!('expressionBindings' in pkg));
			assert.ok(!('selects' in pkg));
		}
		assert.deepEqual(types.fields, []);
	});

	test('Звёздочка через ВТ получает тип промежуточного звена и сверяет наличие последнего', async () => {
		const first = await readSchema(items.split('.'));
		const last = await readSchema(partners.split('.'));
		assert.ok(first && last);
		const types = recordTypes();
		const read = async (parts: readonly string[]) => {
			const schema = await readSchema(parts);
			if (schema === first) {
				return { ...first, fields: [{ name: 'Основание', kind: 'attribute', type: { types: [partnerRef] } }, ...unrelated] };
			}
			if (schema === last) {
				return { ...last, fields: [{ name: 'ИНН', kind: 'attribute', type: { typeSets: ['cfg:DefinedType.ИНН'] } }] };
			}
			return schema;
		};
		const { text, parsed } = await syntax(`ВЫБРАТЬ Н.* ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н;
ВЫБРАТЬ ВТ.Основание.ИНН, ВТ.Основание.НетПоля ИЗ ВТ`);
		const result = await analyzeQuerySemantics(parsed, token, read, types.read, ['nameProblems']);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.packages[0].nameProblems.map(problem => [problem.kind, rangeText(text, problem.range)]),
			[['not-found', 'ВТ.Основание.НетПоля']]);
		assert.deepEqual(types.fields, ['Основание']);
	});

	test('Условие виртуальной таблицы запрашивает тип используемого измерения', async () => {
		const schema = await readSchema(balance.split('.'));
		assert.ok(schema);
		const selected = schema.fields[0];
		const types = recordTypes();
		const read = async () => ({ ...schema, fields: [selected, ...unrelated] });
		const { parsed } = await syntax(`ВЫБРАТЬ Ост.Сосед0 ИЗ ${balance}() КАК Ост ГДЕ Ост.${selected.name} = &Товар`);
		const result = await analyzeQuerySemantics(parsed, token, read, types.read, ['conditions']);
		assert.equal(result.status, 'ready');
		const [pkg] = result.packages;
		const [scope] = pkg.scopes;
		assert.ok(scope.where);
		assert.ok(!('memberAccesses' in pkg));
		assert.deepEqual(types.fields, [selected.name]);
	});

	test('Базовый план сохраняет факты #28 в обоих порядках вызовов', async () => {
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		for (const query of [`ВЫБРАТЬ ${items}.Код ПОМЕСТИТЬ ВТ`,
			`ВЫБРАТЬ Н.* ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н`]) {
			const { parsed } = await syntax(query);
			const expected = await analyzeQuerySemantics(parsed, token);
			for (const wideFirst of [false, true]) {
				const calls: SourceRequest[] = [];
				const semantics = targetQuerySemantics(token, async (_id, request) => {
					assert.equal(request.kind, 'readQueryTable');
					calls.push(request);
					return { schema };
				});
				const runBase = async () => {
					const dependencies = new Set<string>();
					const actual = await semantics('base', async () => parsed, dependencies);
					assert.deepEqual(actual, expected);
					assert.equal(dependencies.size, 0);
					return actual;
				};
				const runNames = async () => {
					const dependencies = new Set<string>();
					const actual = await semantics('names', async () => parsed, dependencies, { facts: ['nameProblems'] });
					assert.equal(actual.status, 'ready');
					assert.equal(actual.metadataMode, 'query-tables');
					assert.equal(dependencies.size, 1);
					return actual;
				};
				const [first] = wideFirst ? [await runNames(), await runBase()] : [await runBase(), await runNames()];
				assert.equal(calls.length, 1);
				assert.strictEqual(first, await (wideFirst ? runNames() : runBase()));
				assert.equal(calls.length, 1);
			}
		}
	});

	test('Параллельный запрос имён сохраняет независимость от сбоя типа', async () => {
		const { parsed } = await syntax(`ВЫБРАТЬ Н.Поставщик ИЗ ${items} КАК Н`);
		const schema = await ownedSchema();
		const calls: SourceRequest[] = [];
		const serve: RequestSource = async (_id, request) => {
			calls.push(request);
			if (request.kind === 'readQueryTable') { return { schema }; }
			assert.equal(request.kind, 'readQueryType');
			throw new SourceDataError('staleSource', 'Сменилось отдельное определение типа.');
		};
		const semantics = targetQuerySemantics(token, serve);
		const usedNames = new Set<string>();
		const usedTypes = new Set<string>();
		const names = semantics('names', async () => parsed, usedNames, { facts: ['nameProblems'] });
		const types = semantics('types', async () => parsed, usedTypes, { facts: ['selects'] });
		const [actual] = await Promise.all([names, assert.rejects(types, { code: 'staleSource' })]);
		assert.equal(actual.status, 'ready');
		assert.equal(usedNames.size, 1);
		assert.equal(usedTypes.size, 0);
		assert.deepEqual(calls.map(request => request.kind), ['readQueryTable', 'readQueryType']);
		const otherDependencies = new Set<string>();
		const repeated = await semantics('names-again', async () => parsed, otherDependencies, { facts: ['nameProblems'] });
		assert.strictEqual(repeated, actual);
		assert.deepEqual(otherDependencies, usedNames);
		assert.equal(calls.length, 2);
	});

	test('Расширение набора переиспользует выданные проблемы имён и запрашивает только недостающий тип', async () => {
		const { parsed } = await syntax(`ВЫБРАТЬ Н.Поставщик ИЗ ${items} КАК Н`);
		const schema = await ownedSchema();
		const calls: SourceRequest[] = [];
		const semantics = targetQuerySemantics(token, async (_id, request) => {
			calls.push(request);
			if (request.kind === 'readQueryTable') { return { schema }; }
			assert.equal(request.kind, 'readQueryType');
			assert.equal(request.field, 'Поставщик');
			return { status: 'ready', complete: true, type: await resolveValueType({ types: [partnerRef] }) };
		});
		const load = async () => parsed;
		const names = await semantics('names', load, new Set(), { facts: ['nameProblems'] });
		assert.equal(names.status, 'ready');
		const both = await semantics('both', load, new Set(), { facts: ['nameProblems', 'selects'] });
		assert.equal(both.status, 'ready');
		assert.strictEqual(both.packages[0].nameProblems, names.packages[0].nameProblems);
		assert.ok(both.packages[0].selects?.length);
		assert.ok(!('selects' in names.packages[0]));
		assert.strictEqual(await semantics('both-reversed', load, new Set(), { facts: ['selects', 'nameProblems', 'selects'] }), both);
		assert.deepEqual(calls.map(request => request.kind), ['readQueryTable', 'readQueryType']);
	});

	for (const composed of [false, true]) {
		test(`Совпадающие наборы фактов до завершения анализа, составной=${composed}`, async () => {
			const { parsed } = await syntax(`ВЫБРАТЬ Н.Поставщик, Н.СамТовар ИЗ ${items} КАК Н`);
			const schema = await ownedSchema();
			const serve: RequestSource = async (_, req) => {
				if (req.kind === 'readQueryTable') { return { schema }; }
				assert.equal(req.kind, 'readQueryType');
				const field = schema.fields.find(f => f.name === req.field);
				assert.ok(field?.type);
				return { status: 'ready', complete: true, type: await resolveValueType(field.type) };
			};
			const calls: string[] = [];
			const analyze = targetQuerySemantics(token, async (id, req) => {
				assert.ok(req.kind === 'readQueryTable' || req.kind === 'readQueryType');
				calls.push(queryReadKey(req));
				return serve(id, req);
			});
			let passes = 0;
			const gate = deferred<void>();
			const load = async () => { passes++; return parsed; };
			const names = new Set<string>();
			const pending = composed && analyze('names', async () => {
				await gate.promise;
				return load();
			}, names, { facts: ['nameProblems'] });
			const facts = ['nameProblems', 'selects'] as const;
			const first = new Set<string>(), second = new Set<string>(), repeated = new Set<string>();
			const a = analyze('first', load, first, { facts });
			const b = analyze('second', load, second, { facts: ['selects', 'nameProblems'] });
			const table = queryReadKey({ kind: 'readQueryTable', name: items.split('.') });
			const keys = [table, ...['Поставщик', 'СамТовар'].map(field => queryReadKey({ kind: 'readQueryType', table: items, field }))];
			if (pending) {
				const selects = new Set<string>();
				await analyze('selects', load, selects, { facts: ['selects'] });
				assert.deepEqual(selects, new Set(keys));
				assert.equal(first.size, 0);
				assert.equal(second.size, 0);
				gate.resolve();
				await pending;
				assert.deepEqual(names, new Set([table]));
			}
			const actual = await a;
			assert.strictEqual(await b, actual);
			assert.strictEqual(await analyze('repeat', load, repeated, { facts }), actual);
			assert.deepEqual(actual, await targetQuerySemantics(token, serve)('cold', async () => parsed, new Set(), { facts }));
			for (const reads of [first, second, repeated]) { assert.deepEqual(reads, new Set(keys)); }
			assert.equal(passes, composed ? 2 : 1);
			assert.deepEqual(calls.sort(), keys.sort());
		});
	}

	for (const [code, settled] of [['sourceReadFailed', false], ['staleSource', false], ['staleSource', true]] as const) {
		test(`Отказ подмножества ${settled ? 'до' : 'после'} объединения, ${code}`, async () => {
			const { parsed } = await syntax(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н`);
			const analyze = targetQuerySemantics(token, async (_, req) => {
				assert.equal(req.kind, 'readQueryTable');
				return { schema: await readSchema(req.name) };
			});
			const gate = deferred<void>();
			const error = new SourceDataError(code, code);
			const failed = analyze('A', async () => { await gate.promise; throw error; }, new Set(), { facts: ['selects'] });
			const rejected = assert.rejects(failed, e => e === error);
			if (settled) {
				gate.resolve();
				await rejected;
			}
			let passes = 0;
			const load = async () => { passes++; return parsed; };
			const both = () => analyze('AB', load, new Set(), { facts: ['selects', 'nameProblems'] });
			const combined = assert.rejects(both(), e => e === error);
			const names = () => analyze('B', load, new Set(), { facts: ['nameProblems'] });
			const ready = await names();
			assert.equal(ready.status, 'ready');
			assert.equal(passes, 1);
			gate.resolve();
			await Promise.all([rejected, combined]);
			if (code === 'sourceReadFailed') {
				const retry = await both();
				assert.equal(retry.status, 'ready');
				assert.strictEqual(retry.packages[0].nameProblems, ready.packages[0].nameProblems);
				assert.equal(passes, 2);
			} else {
				await assert.rejects(both(), e => e === error);
				assert.equal(passes, 1);
			}
			assert.strictEqual(await names(), ready);
		});
	}
});
