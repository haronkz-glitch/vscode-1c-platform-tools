import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { columnAt, findColumnDetail } from '../../features/codeStyle/analysis/sdbl/values/queryColumnIndex';
import type { QuerySemanticFact } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { QueryColumnDetail } from '../../features/codeStyle/analysis/sdbl/resolution/sourceResolutionTypes';
import { queryNamesSchema, queryReadKey, querySchemaTypes } from '../../features/codeStyle/core/requests/querySourceProjection';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import type { RequestSource } from '../../features/codeStyle/core/requests/targetData';
import { targetQuerySemantics } from '../../features/codeStyle/ruleApi/targetQuerySemantics';
import { deferred } from './helpers';
import { balance, items, queryModule, readSchema, token, uri } from './queryNameFixture';

const syntax = (query: string) => analyzeQueries(analyzeBsl({ uri, version: '1', text: queryModule(query) }, token), token);

suite('Code Style #53: поиск колонок и повторные наборы фактов', () => {
	test('Один проход списка на каждый индекс, первое имя приоритетнее псевдонима, без чтения типа', () => {
		for (const size of [1, 200, 1000]) {
			let names = 0, positions = 0;
			const details: QueryColumnDetail[] = Array.from({ length: size }, (_, i) => ({
				get name() { names++; return 'П' + i; }, nameEn: i ? 'Alias' : 'П1',
				get position() { positions++; return 2 * i; },
				get type(): never { return assert.fail('Обращение к типу'); },
			}));
			const columns = { complete: true, names: [], details };
			for (let i = 0; i < size; i++) {
				assert.strictEqual(findColumnDetail(columns, 'п' + i), details[i]);
				assert.strictEqual(columnAt(columns, 2 * i), details[i]);
				assert.equal(columnAt(columns, 2 * i + 1), undefined);
			}
			assert.strictEqual(findColumnDetail(columns, 'alias'), details[1]);
			assert.equal(findColumnDetail(columns, 'alias', true), undefined);
			assert.equal(names, size);
			assert.equal(positions, size);
		}
	});

	test('ВТ, звёздочка, объединение и добавление сохраняют три исходные позиции каждой колонки', async function () {
		this.timeout(30_000);
		for (const size of [1, 200, 1000]) {
			const row = Array.from({ length: size }, (_, i) => i + ' КАК П' + i).join(', ');
			const parsed = await syntax(`ВЫБРАТЬ ${row} ПОМЕСТИТЬ ВТ ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ${row};
ВЫБРАТЬ ${row} ДОБАВИТЬ ВТ; ВЫБРАТЬ * ИЗ ВТ`);
			const analyze = targetQuerySemantics(token, async () => assert.fail('Запрос метаданных'));
			const result = await analyze('columns', async () => parsed, new Set(), { facts: ['selects'] });
			assert.equal(result.status, 'ready');
			const columns = result.packages[0].selects?.at(-1)?.columns.details;
			assert.equal(columns?.length, size);
			for (const [i, column] of columns.entries()) {
				assert.equal(column.name, 'П' + i);
				const origins = column.origins?.[0].projection?.origins;
				assert.equal(origins?.length, 3);
				assert.equal(new Set(origins.map(origin => origin.branch)).size, 3);
				assert.ok(origins.every(origin => origin.projection?.name === column.name));
			}
		}
	});

	test('Из готового прямого набора убираются только проблемы имён, совпадают результаты и чтения', async () => {
		for (const query of [`ВЫБРАТЬ ${items}.Код ПОМЕСТИТЬ ВТ`,
			`ВЫБРАТЬ Н.*, М.Код, Код ИЗ ${items} КАК Н, ${items} КАК М`,
			`ВЫБРАТЬ О.Номенклатура.Код ИЗ ${balance}(, Номенклатура = &Товар) КАК О ГДЕ О.Номенклатура = &Товар`]) {
			const parsed = await syntax(query);
			const serve: RequestSource = async (_, req) => {
				assert.equal(req.kind, 'readQueryTable');
				return { schema: await readSchema(req.name) };
			};
			for (const fact of ['conditions', 'selects', 'memberAccesses', 'expressionBindings'] as const) {
				let passes = 0;
				const analyze = targetQuerySemantics(token, serve);
				const run = async (facts: QuerySemanticFact[], cold = false) => {
					const reads = new Set<string>();
					const invoke = cold ? targetQuerySemantics(token, serve) : analyze;
					const result = await invoke('test', async () => { if (!cold) { passes++; } return parsed; }, reads, { facts });
					assert.equal(result.status, 'ready');
					assert.equal(result.packages.length, 1);
					return { reads, result };
				};
				const first = await run(['nameProblems', fact]);
				const second = await run([fact]);
				assert.equal(passes, 1);
				assert.deepEqual(second, await run([fact], true));
				assert.deepEqual(first.reads, second.reads);
				assert.ok(!('nameResolutionVersion' in second.result) && !('nameProblems' in second.result.packages[0]));
				if (fact === 'conditions') {
					assert.deepEqual(await run([fact, 'memberAccesses']), await run([fact, 'memberAccesses'], true));
					assert.equal(passes, 2);
				}
			}
		}
	});

	for (const code of ['sourceReadFailed', 'staleSource']) {
		test(`names → full: отказ typesOnly, ${code}`, async () => {
			const parsed = await syntax(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н`);
			const schema = await readSchema(items.split('.'));
			assert.ok(schema);
			const error = new SourceDataError(code, code);
			const calls: string[] = [];
			const analyze = targetQuerySemantics(token, async (_, req) => {
				assert.equal(req.kind, 'readQueryTable');
				if (!req.full) {
					calls.push('names');
					return { schema: queryNamesSchema(schema) };
				}
				assert.ok(req.typesOnly);
				calls.push('typesOnly');
				if (calls.length === 2) { throw error; }
				return { types: querySchemaTypes(schema) };
			});
			const reads = new Set<string>();
			const full = () => analyze('full', async () => parsed, reads, { metadata: true });
			await analyze('names', async () => parsed, new Set(), { facts: ['nameProblems'] });
			await assert.rejects(full(), e => e === error);
			assert.deepEqual(calls, ['names', 'typesOnly']);
			if (code === 'staleSource') {
				await assert.rejects(full(), e => e === error);
				assert.deepEqual(calls, ['names', 'typesOnly']);
			} else {
				assert.equal((await full()).status, 'ready');
				assert.deepEqual(calls, ['names', 'typesOnly', 'typesOnly']);
				const table = { kind: 'readQueryTable' as const, name: items.split('.') };
				const expected = new Set([queryReadKey(table)]);
				expected.add(queryReadKey({ ...table, full: true }));
				assert.deepEqual(reads, expected);
			}
		});
	}

	test('Успешный full даёт имена локально, отсутствие схемы не требует typesOnly', async () => {
		const parsed = await syntax(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н`);
		for (const fullFirst of [true, false]) {
			let calls = 0;
			const analyze = targetQuerySemantics(token, async (_, req) => {
				assert.equal(req.kind, 'readQueryTable');
				assert.equal(!!req.full, fullFirst);
				calls++;
				return { schema: fullFirst ? await readSchema(req.name) : undefined };
			});
			for (const full of [fullFirst, !fullFirst]) {
				const reads = new Set<string>();
				const result = await analyze('test', async () => parsed, reads, full ? { metadata: true } : { facts: ['nameProblems'] });
				assert.equal(result.status, 'ready');
				const table = { kind: 'readQueryTable' as const, name: items.split('.') };
				const expected = new Set([queryReadKey(table)]);
				if (fullFirst && full) { expected.add(queryReadKey({ ...table, full: true })); }
				assert.deepEqual(reads, expected);
			}
			assert.equal(calls, 1);
		}
	});

	test('Лёгкий запрос не ждёт full, ошибка дополнительного чтения допускает повтор', async () => {
		const parsed = await syntax(`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н`);
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		const started = deferred<void>(), release = deferred<void>();
		let calls = 0;
		const analyze = targetQuerySemantics(token, async (_, req) => {
			assert.equal(req.kind, 'readQueryTable');
			calls++;
			if (!req.full) { return { schema: queryNamesSchema(schema) }; }
			if (req.typesOnly) { return { types: querySchemaTypes(schema) }; }
			started.resolve();
			await release.promise;
			throw new Error('Отказ чтения');
		});
		const full = () => analyze('full', async () => parsed, new Set(), { metadata: true });
		const error = assert.rejects(full(), /Отказ чтения/u);
		await started.promise;
		const narrow = await analyze('narrow', async () => parsed, new Set(), { facts: ['conditions'] });
		assert.equal(narrow.status, 'ready');
		release.resolve();
		await error;
		assert.equal((await full()).status, 'ready');
		assert.equal(calls, 3);
	});
});
