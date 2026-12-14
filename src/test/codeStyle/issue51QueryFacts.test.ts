import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import { queryConditionParts } from '../../features/codeStyle/analysis/sdbl/resolution/queryConditionFacts';
import type { QueryDirectBindings } from '../../features/codeStyle/analysis/sdbl/resolution/resolveQueryFields';
import type { ReadQueryFieldType } from '../../features/codeStyle/analysis/sdbl/queryMetadata';
import type { QueryTableField, QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import { QUERY_SEMANTIC_FACTS, type QuerySemanticFact, type QuerySemanticPackage } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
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
	const nestedWhere = `ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н ГДЕ Н.Код = &Код И ` +
		'((Н.Ссылка = &С И Н.Код = &К) ИЛИ (Н.Ссылка = &С И Н.Код = &Д))';

	test('З60: разбиение корня общее только внутри одного дерева, факты зависят от привязок', async () => {
		const parse = async () => (await syntax(nestedWhere)).parsed;
		type Mode = 'base' | 'conditions' | 'full';
		const run = async (parsed: Awaited<ReturnType<typeof parse>>, mode: Mode, bindings: QueryDirectBindings) => {
			const result = mode === 'base' ? await analyzeQuerySemantics(parsed, token) :
				mode === 'conditions' ? await analyzeQuerySemantics(parsed, token, readSchema, undefined, ['conditions'], bindings) :
					await analyzeQuerySemantics(parsed, token, readSchema, undefined, undefined, bindings);
			assert.equal(result.status, 'ready');
			const { where } = result.packages[0].scopes[0];
			assert.ok(where);
			return { result, where };
		};
		const expected = {
			base: await run(await parse(), 'base', new WeakMap()),
			conditions: await run(await parse(), 'conditions', new WeakMap()),
			full: await run(await parse(), 'full', new WeakMap()),
		};
		const roots = Object.values(expected).map(({ where }) => where);
		assert.equal(new Set(roots.map(where => where.expression)).size, 3);
		for (const shared of [true, false]) {
			for (const order of [['conditions', 'full'], ['full', 'conditions']] as const) {
				const parsed = await parse();
				const bindings: QueryDirectBindings = new WeakMap();
				const base = await run(parsed, 'base', bindings);
				assert.deepEqual(base.result, expected.base.result);
				assert.equal(base.where.mandatoryKeys, undefined);
				for (const root of roots) {
					assert.notStrictEqual(base.where.expression, root.expression);
					assert.notStrictEqual(base.where.required, root.required);
					assert.notStrictEqual(base.where.alternatives, root.alternatives);
				}
				roots.push(base.where);
				let keys: readonly string[] | undefined;
				for (const mode of order) {
					const { result, where } = await run(parsed, mode, shared ? bindings : new WeakMap());
					assert.deepEqual(result, expected[mode].result);
					assert.strictEqual(where.expression, base.where.expression);
					assert.strictEqual(where.required, base.where.required);
					assert.strictEqual(where.alternatives, base.where.alternatives);
					assert.ok(where.mandatoryKeys?.length);
					if (keys) { assert.equal(keys === where.mandatoryKeys, shared); }
					keys = where.mandatoryKeys;
				}
			}
		}
	});

	test('З60: та же структура не подменяет привязки и факты подзапроса', async () => {
		const bindings: QueryDirectBindings = new WeakMap();
		for (const query of [nestedWhere, `ВЫБРАТЬ Н.Код ИЗ ${items} Н ГДЕ Н.Код В (ВЫБРАТЬ К.Код ИЗ ${partners} К)`]) {
			const { parsed } = await syntax(query);
			const where = async (read: typeof readSchema) => {
				const result = await analyzeQuerySemantics(parsed, token, read, undefined, ['conditions'], bindings);
				assert.equal(result.status, 'ready');
				const condition = result.packages[0].scopes.find(scope => scope.where)?.where;
				assert.ok(condition);
				return condition;
			};
			const first = await where(readSchema);
			const second = await where(first.subqueryCount ? readSchema : async () => undefined);
			assert.strictEqual(first.required, second.required);
			assert.notStrictEqual(first.mandatoryKeys, second.mandatoryKeys);
			if (query === nestedWhere) {
				assert.notDeepEqual(first.fields, second.fields);
			} else {
				assert.equal(first.subqueryCount, 1);
				assert.deepEqual(first, second);
			}
		}
	});

	test('З60: отмена обхода корня допускает повтор и проверяется при попадании', async () => {
		const { parsed } = await syntax(nestedWhere);
		const [select] = parsed.model.packages[0].instructions;
		assert.ok(select.kind === 'select' && select.first.where);
		const root = select.first.where;
		let checks = 0;
		const cancel = () => { throw new Error('cancelled'); };
		assert.throws(() => queryConditionParts(root, () => { if (++checks === 3) { cancel(); } }), /cancelled/);
		const parts = queryConditionParts(root, () => {});
		assert.deepEqual(parts.alternatives.map(terms => terms.length), [1, 2]);
		assert.throws(() => queryConditionParts(root, cancel), /cancelled/);
		assert.strictEqual(queryConditionParts(root, () => {}), parts);
	});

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
			const expected = await analyzeQuerySemantics((await syntax(query)).parsed, token);
			for (const wideFirst of [false, true]) {
				const { parsed } = await syntax(query);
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
					assert.deepEqual(dependencies, new Set([queryReadKey({ kind: 'readQueryTable', name: items.split('.') })]));
					return actual;
				};
				const first = wideFirst ? await runNames() : await runBase();
				assert.equal(calls.length, wideFirst ? 1 : 0);
				await (wideFirst ? runBase() : runNames());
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

	const all = QUERY_SEMANTIC_FACTS;
	for (const groups of [[all.slice(0, 4), all.slice(4)], all.map(fact => [fact]), [all.slice(0, 3), all.slice(2)]]) {
		const grouping = groups.map(group => group.length).join('+');
		test(`З63: обход зависимостей готовых частей ${grouping} и повторная выдача правилу`, async () => {
			const { parsed } = await syntax(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н; ВЫБРАТЬ К.Код ИЗ ${partners} КАК К`);
			const keys = [partners, items].map(name => queryReadKey({ kind: 'readQueryTable', name: name.split('.') }));
			const calls: string[] = [];
			const analyze = targetQuerySemantics(token, async (_, request) => {
				assert.equal(request.kind, 'readQueryTable');
				calls.push(queryReadKey(request));
				return { schema: await readSchema(request.name) };
			});
			let passes = 0;
			const load = async () => { passes++; return parsed; };
			const parts = new Map<QuerySemanticFact, QuerySemanticPackage>();
			const expected = await analyzeQuerySemantics(parsed, token, readSchema, undefined, all);
			assert.equal(expected.status, 'ready');
			for (const facts of groups) {
				const reads = new Set<string>();
				const part = await analyze('part', load, reads, { facts });
				assert.equal(part.status, 'ready');
				assert.deepEqual([...reads], keys);
				for (const fact of facts) { if (!parts.has(fact)) { parts.set(fact, part.packages[0]); } }
			}
			assert.deepEqual(calls, keys);
			assert.equal(passes, groups.length);

			const first = new Set<string>(), repeated = new Set<string>();
			const scans = new Map<Set<string>, number>();
			const iterate = Set.prototype[Symbol.iterator];
			Set.prototype[Symbol.iterator] = function () {
				if (this.has(keys[0])) { scans.set(this, (scans.get(this) ?? 0) + 1); }
				return iterate.call(this);
			};
			try {
				const actual = await analyze('first', load, first, { facts: all });
				assert.deepEqual([...scans.values()], [...groups.map(() => 1), 1]);
				assert.strictEqual(await analyze('repeat', load, repeated, { facts: [...all].reverse() }), actual);
				assert.deepEqual([...scans.values()], [...groups.map(() => 1), 2]);
				assert.equal(actual.status, 'ready');
				assert.deepEqual(actual, expected);
				for (const fact of all) {
					if (fact !== 'conditions') { assert.strictEqual(actual.packages[0][fact], parts.get(fact)?.[fact]); }
				}
			} finally { Set.prototype[Symbol.iterator] = iterate; }
			assert.deepEqual([...first], keys);
			assert.deepEqual([...repeated], keys);
			assert.deepEqual(calls, keys);
			assert.equal(passes, groups.length);
		});
	}

	for (const [code, settled] of [['sourceReadFailed', false], ['cancelled', false], ['staleSource', false], ['staleSource', true]] as const) {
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
			if (code !== 'staleSource') {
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
