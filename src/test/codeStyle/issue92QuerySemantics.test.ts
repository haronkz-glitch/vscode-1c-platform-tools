import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { incompleteType, objectType, resolveValueType, unknownType, valueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import type { QueryTableField, QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import { queryProjectionAliases } from '../../features/codeStyle/analysis/sdbl/syntax/queryBranchSyntax';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import { KnownBatch } from '../../features/codeStyle/core/requests/knownBatch';
import type { KnownBatchResult, KnownReadItem, KnownReadValue, SourceRequest, WorkerPair } from '../../features/codeStyle/core/requests/targetData';
import { KnownReads } from '../../features/codeStyle/execution/knownReads';
import { createConfigurationCache, TargetSources } from '../../features/codeStyle/execution/targetSources';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { targetQuerySemantics } from '../../features/codeStyle/ruleApi/targetQuerySemantics';
import { deferred, environment, token as vscodeToken, within } from './helpers';
import { items, partnerRef, partners, queryModule, rangeText, readSchema, scalarFixture, scalarQueryFixture, token, uri } from './queryNameFixture';

suite('Code Style: #92', () => {
	test('profiles preserve facts and dependencies while sharing the source index and root binding', async () => {
		const profiles = ['nameProblems', 'memberAccesses'] as const;
		const text = queryModule(`SELECT Д.Контрагент.Код, Д.Код, Д.Code, Д.Missing FROM ${items} AS Д`);
		const syntax = () => analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const parsed = await syntax();
		const source = await readSchema(items.split('.'));
		const target = await readSchema(partners.split('.'));
		assert.ok(source && target);
		const fixture = () => {
			const work = { indexes: 0, roots: 0 };
			const root: QueryTableField = { name: 'Контрагент', kind: 'attribute' };
			Object.defineProperty(root, 'type', { get() { work.roots++; return undefined; } });
			const fields = [...source.fields, root];
			Object.defineProperty(fields, Symbol.iterator, { value() { work.indexes++; return fields.values(); } });
			const reads: string[] = [];
			const analyze = scalarQueryFixture(token, async (_rule, request) => {
				assert.ok(request.kind === 'readQueryTable' || request.kind === 'readQueryType');
				reads.push(queryReadKey(request));
				if (request.kind === 'readQueryTable') {
					return { schema: request.name.join('.') === items
						? { ...source, fields, owner: { sourceKey: 'config', targetKey: 'catalog', kind: 'catalog',
							name: 'Номенклатура', fullName: items, displayName: items, uri } }
						: target };
				}
				assert.deepEqual([request.table, request.field], [items, 'Контрагент']);
				const type = await resolveValueType({ types: [partnerRef] });
				return { status: 'ready', type, complete: type.complete };
			});
			return { work, reads, run: async (...facts: (typeof profiles)[number][]) => {
				const dependencies = new Set<string>();
				const result = await analyze(facts.join(','), async () => parsed, dependencies, { facts });
				return { result, dependencies: [...dependencies].sort() };
			} };
		};
		const names = await fixture().run(profiles[0]);
		const members = await fixture().run(profiles[1]);
		const both = await fixture().run(...profiles);
		assert.equal(names.result.status, 'ready');
		assert.deepEqual(names.result.packages[0].nameProblems?.map(value => rangeText(text, value.range)), ['Д.Missing']);
		for (const order of [profiles, [profiles[1], profiles[0]] as const]) {
			const { work, reads, run } = fixture();
			assert.deepEqual(await run(), { result: await analyzeQueriesBase(parsed), dependencies: [] });
			assert.equal(reads.length, 0);
			for (const fact of order) { assert.deepEqual(await run(fact), fact === profiles[0] ? names : members); }
			assert.deepEqual(await run(...profiles), both);
			assert.equal(reads.filter(read => read.startsWith('type:')).length, 1);
			// The source array is iterated once to validate the schema envelope and once to build the index.
			assert.deepEqual(work, { indexes: 2, roots: 1 });
		}
	});

	test('#125: разделение подготовки псевдонимов сохраняет временную таблицу в разных профилях пакета', async () => {
		const text = queryModule('ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Код КАК Результат ИЗ ВТ; УНИЧТОЖИТЬ ВТ');
		const parsed = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		assert.equal(parsed.status, 'ready');
		const [pkg] = parsed.model.packages;
		assert.equal(pkg.instructions.length, 3);
		let visits = 0;
		const instructions = pkg.instructions.map(instruction => {
			if (instruction.kind !== 'select') { return instruction; }
			const fields = instruction.first.fields.map(field => {
				const alias = field.alias;
				assert.ok(alias);
				return { ...field, alias: { range: alias.range, get text() {
					if (new Error().stack?.includes('at queryProjectionAliases (')) { visits++; }
					return alias.text;
				} } };
			});
			return { ...instruction, first: { ...instruction.first, fields } };
		});
		const snap = { ...parsed, model: { ...parsed.model, packages: [{ ...pkg, instructions }] } };
		const evaluate = scalarQueryFixture(token, async () => assert.fail('Временная таблица не требует данных источника'));
		for (const fact of [undefined, 'nameProblems', 'memberAccesses', 'conditions'] as const) {
			const dependencies = new Set<string>();
			const result = await evaluate(fact ?? 'base', async () => snap, dependencies, fact ? { facts: [fact] } : undefined);
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.packages[0].tempTables.map(table => [table.name.text, table.columns.names[0].text]), [['ВТ', 'Код']]);
			assert.deepEqual([...dependencies], []);
		}
		for (const instruction of instructions) {
			if (instruction.kind !== 'select') { continue; }
			let checks = 0;
			queryProjectionAliases(instruction.first, () => { checks++; });
			assert.equal(checks, 1);
		}
		assert.equal(visits, 2);
	});

	test('type batch preserves positions, skipped values and technical errors, and rejects malformed responses', async () => {
		const first = { kind: 'readQueryType', table: items, field: 'Контрагент' } as const;
		const second = { ...first, field: 'Договор' };
		const type = await resolveValueType({ types: [partnerRef] });
		const ready = { ok: true, value: { status: 'ready', complete: true, type } } as const;
		const skipped = { ok: true, value: { status: 'skipped', reason: 'schema unavailable' } } as const;
		const failed = { ok: false, code: 'staleSource', message: 'source changed' } as const;
		const reply = { kind: 'knownBatchResult', items: [ready, skipped], settledOrder: [1, 0] } as const;
		const submit = (response: KnownBatchResult) => {
			const batch = new KnownBatch();
			const positions = [batch.add(first), batch.add(second)];
			void batch.send(async () => response, 'rule');
			return positions;
		};
		assert.deepEqual(await Promise.all(submit(reply)), [ready.value, skipped.value]);
		const qualified = await resolveValueType({
			types: ['xs:string', 'xs:decimal', 'xs:dateTime'],
			stringQualifiers: { length: 24 }, numberQualifiers: { digits: 12, fractionDigits: 2 }, dateQualifiers: { dateFractions: 'Date' },
		});
		const qualifiedReady = { ...ready, value: { ...ready.value, type: qualified } };
		assert.deepEqual(await Promise.all(submit({ ...reply, items: [ready, qualifiedReady] })), [ready.value, qualifiedReady.value]);
		const decimal = qualified.alternatives.find(alternative => alternative.name === 'xs:decimal');
		assert.ok(decimal);
		const badNumberQualifiers = { digits: 'не число' };
		const missing = incompleteType('unknown', 'unknown type');
		const incomplete = { ...ready.value, complete: false, type: { ...type, complete: false, incomplete: [missing] }, incomplete: missing };
		assert.deepEqual(await Promise.all(submit({ ...reply, items: [ready, { ok: true, value: incomplete }] })), [ready.value, incomplete]);
		const [rejected, unchanged] = submit({ ...reply, items: [failed, skipped] });
		await assert.rejects(rejected, { code: 'staleSource', message: 'source changed' });
		assert.deepEqual(await unchanged, skipped.value);
		for (const malformed of [
			{ ...reply, items: [ready, { ...ready, value: { ...ready.value, complete: false } }] },
			{ ...reply, items: [ready, { ...skipped, value: { ...skipped.value, type } }] },
			...[
				{ ...type, declaration: { entries: [null] } },
				{ ...qualified, declaration: { ...qualified.declaration, numberQualifiers: badNumberQualifiers } },
				{ ...qualified, alternatives: [{ ...decimal, qualifiers: [{ numberQualifiers: badNumberQualifiers }] }] },
				{ ...qualified, alternatives: [{ ...decimal, qualifiers: [{ types: ['xs:string'] }] }] },
				{ ...type, alternatives: [{ key: 'x', kind: 'bogus', name: 'x' }] },
				{ ...type, alternatives: [{ key: 'x', kind: 'row', name: 'x', object: { targetKey: 'x' } }] },
			].map(type => ({ ...reply, items: [ready, { ...ready, value: { ...ready.value, type } }] }))]) {
			await Promise.all(submit(malformed as KnownBatchResult).map(position => assert.rejects(position, { code: 'workerFailed' })));
		}
	});

	test('SELECT does not consume a later type error, batch with cache hits, or prefetch later hops', async () => {
		const docs = 'Документ.Поставка';
		const source = await readSchema(items.split('.'));
		const partner = await readSchema(partners.split('.'));
		const doc = await readSchema(docs.split('.'));
		assert.ok(source && partner && doc);
		const sourceSchema = (schema: QueryTableSchema, additions: readonly string[] = []) => ({ ...schema,
			owner: { sourceKey: 'config', targetKey: schema.name, kind: schema.objectKind, name: schema.name,
				fullName: schema.name, displayName: schema.name, uri },
			fields: [...schema.fields.map(({ name, nameEn, kind }) => ({ name, nameEn, kind })),
				...additions.map(name => ({ name, kind: 'attribute' }))] });
		const schemas = new Map([sourceSchema(source, ['Контрагент', 'Договор']), sourceSchema(partner, ['Страна']),
			sourceSchema(doc)].map(schema => [schema.name, schema]));
		const rootA = { kind: 'readQueryType', table: items, field: 'Контрагент' } as const;
		const rootB = { ...rootA, field: 'Договор' };
		const next = { ...rootA, table: partners, field: 'Страна' };
		const keyA = queryReadKey(rootA), keyB = queryReadKey(rootB);
		const run = async (query: string, options?: { failPosition?: 'A' | 'B'; holdRoot?: true; omitPartnerCode?: true }) => {
			const pending = deferred<void>(), started = deferred<void>();
			let cancelled = false;
			const requests: SourceRequest[] = [];
			const scalar = async (request: SourceRequest): Promise<KnownReadValue> => {
				if (request.kind === 'readQueryTable') {
					const schema = schemas.get(request.name.join('.'));
					return { schema: schema?.name === partners && options?.omitPartnerCode
						? { ...schema, fields: schema.fields.filter(({ name }) => name !== 'Код') } : schema };
				}
				assert.equal(request.kind, 'readQueryType');
				if (request.field === rootA.field && options?.holdRoot) { started.resolve(); await pending.promise; }
				const type = await resolveValueType({ types: [request.field === next.field || request.field === 'СамТовар' ? 'cfg:CatalogRef.Номенклатура' :
					request.field === rootB.field ? 'cfg:DocumentRef.Поставка' : request.field === rootA.field ? partnerRef : 'xs:string'] });
				return { status: 'ready', type, complete: type.complete };
			};
			const physical = scalarFixture((_id, request) => scalar(request));
			const evaluate = targetQuerySemantics({ get isCancellationRequested() { return cancelled; } }, async (id, request) => {
				requests.push(request);
				if (request.kind === 'readKnownBatch' && request.items[0].kind === 'readQueryType' && options?.failPosition) {
					return { kind: 'knownBatchResult', settledOrder: [1, 0], items: [
						options.failPosition === 'A' ? { ok: false, code: 'staleSource', message: 'A changed' }
							: { ok: true, value: await scalar(request.items[0]) },
						{ ok: false, code: 'workerFailed', message: 'B failed' },
					] };
				}
				return physical(id, request);
			});
			const parsed = await analyzeQueries(analyzeBsl({ uri, version: '1', text: queryModule(query) }, token), token);
			const reads = new Set<string>();
			const result = evaluate('names', async () => parsed, reads, { facts: ['nameProblems'] });
			return { requests, reads, result, started, pending, cancel: () => { cancelled = true; }, selects: () => {
				const reads = new Set<string>();
				return evaluate('selects', async () => parsed, reads, { facts: ['selects'] }).then(result => ({ reads, result }));
			} };
		};
		const from = ` FROM ${items} AS Д`;
		const pair = 'SELECT Д.Контрагент.Код, Д.Договор.Номер' + from;
		const types = (requests: SourceRequest[]) => requests.filter(request => request.kind === 'readQueryType' ||
			request.kind === 'readKnownBatch' && request.items[0].kind === 'readQueryType');
		const expected = [{ kind: 'readKnownBatch', items: [rootA, rootB] }];
		const failed = await run(pair, { failPosition: 'A' });
		await assert.rejects(failed.result, { code: 'staleSource', message: 'A changed' });
		assert.ok(failed.reads.has(keyA));
		assert.ok(!failed.reads.has(keyB));
		assert.deepEqual(types(failed.requests), expected);
		const failedSecond = await run(pair, { failPosition: 'B' });
		await assert.rejects(failedSecond.result, { code: 'workerFailed', message: 'B failed' });
		assert.ok(failedSecond.reads.has(keyA) && failedSecond.reads.has(keyB));
		assert.deepEqual(types(failedSecond.requests), expected);
		const repeated = await run('SELECT Д.Контрагент.Код' + from + '; SELECT Д.Контрагент.Код, Д.Договор.Номер' + from);
		assert.equal((await repeated.result).status, 'ready');
		assert.deepEqual(types(repeated.requests), [rootA, rootB]);
		const adjacent = await run('SELECT ABS(Д.Контрагент.Код), Д.Контрагент.Код, Д.Договор.Номер' + from);
		assert.equal((await adjacent.result).status, 'ready');
		assert.deepEqual(types(adjacent.requests), [rootA, rootB]);
		const checked = await repeated.selects();
		assert.equal(checked.result.status, 'ready');
		assert.ok(checked.reads.has(keyA) && checked.reads.has(keyB));
		for (const [table, field] of [[partners, 'Код'], [docs, 'Номер']]) {
			const key = queryReadKey({ kind: 'readQueryType', table, field });
			assert.ok(checked.reads.has(key));
			assert.ok(!repeated.reads.has(key));
		}
		const duplicate = await run('SELECT Контрагент.Код, Договор.Номер' + from + `, ${partners} AS Д`);
		assert.equal((await duplicate.result).status, 'ready');
		assert.deepEqual(types(duplicate.requests), [rootA, rootB]);
		const chained = await run('SELECT Д.Контрагент.Страна.Код' + from, { holdRoot: true });
		await chained.started.promise;
		assert.deepEqual(types(chained.requests), [rootA]);
		chained.pending.resolve();
		assert.equal((await chained.result).status, 'ready');
		assert.deepEqual(types(chained.requests), [rootA, next]);
		const cachedChain = await run('SELECT Д.СамТовар.Код' + from +
			'; SELECT Д.СамТовар.Контрагент.Код, Д.Контрагент.Код, Д.Договор.Номер' + from);
		assert.equal((await cachedChain.result).status, 'ready');
		assert.deepEqual(types(cachedChain.requests), [{ ...rootA, field: 'СамТовар' }, rootA, rootB]);
		const old = await run(pair, { holdRoot: true });
		await old.started.promise;
		old.cancel();
		const fresh = await run(pair, { omitPartnerCode: true });
		const current = await fresh.result;
		assert.equal(current.status, 'ready');
		assert.ok(current.packages[0].nameProblems?.some(problem => problem.displayName === 'Д.Контрагент.Код'));
		assert.deepEqual(types(fresh.requests), expected);
		old.pending.resolve();
		await assert.rejects(old.result, { code: 'cancelled' });
	});

	test('type reads observe cancellation before a queued position can contact the provider', async () => {
		const requests: KnownReadItem[] = Array.from({ length: 5 }, (_, index) =>
			({ kind: 'readQueryType', table: items, field: `Field${index}` }));
		let cancelled = false;
		const waiting = { get isCancellationRequested() { return cancelled; }, onCancellationRequested: () => ({ dispose() {} }) };
		const gate = deferred<void>();
		const called: KnownReadItem[] = [];
		const reads = new KnownReads();
		const schemaRequest = { kind: 'readQueryTable', name: items.split('.') } as const;
		const schema = await readSchema(items.split('.'));
		assert.ok(schema);
		const schemaValue = { schema };
		const operations: Promise<unknown>[] = [];
		try {
			const batch = reads.run(requests, waiting, async request => {
				called.push(request);
				await gate.promise;
				return { ok: true, value: { status: 'skipped', reason: 'not applicable' } };
			});
			operations.push(batch);
			void batch.catch(() => {});
			const schemas = reads.run([schemaRequest], { ...waiting, isCancellationRequested: false }, async request => {
				called.push(request);
				return { ok: true, value: schemaValue };
			});
			operations.push(schemas);
			void schemas.catch(() => {});
			assert.deepEqual(called, requests.slice(0, 4));
			cancelled = true;
			gate.resolve();
			await within(assert.rejects(batch, { code: 'cancelled' }));
			assert.deepEqual(await within(schemas), {
				kind: 'knownBatchResult', items: [{ ok: true, value: schemaValue }], settledOrder: [0],
			});
			assert.deepEqual(called, [...requests.slice(0, 4), schemaRequest]);
		} finally {
			gate.resolve();
			await within(Promise.allSettled(operations));
		}
	});

	test('#125: известные типы ветвей составного значения начинают чтение вместе, отказ сохраняет порядок потребления', async () => {
		const e = await environment();
		const release = deferred<void>(), firstStarted = deferred<void>(), secondReady = deferred<void>();
		let pending: Promise<unknown> | undefined;
		try {
			const files = await Promise.all(['items.xml', 'partners.xml', 'value.xml', 'first.xml', 'second.xml']
				.map(async name => fileUri(await e.write(name))));
			const [itemsUri, partnersUri, valueUri, firstUri, secondUri] = files;
			const owner = (table: string, uri: string) => ({ kind: 'Catalog', name: table.split('.')[1], fullName: table,
				displayName: table, sourceKey: e.target.sourceKey, targetKey: table, uri });
			const owners = [owner(items, itemsUri), owner(partners, partnersUri)];
			const mixed = valueType(undefined, owners.map(object => objectType('reference', object)), [unknownType]);
			const scalar = await resolveValueType({ types: ['xs:string'] });
			const providerCalls: string[] = [], messages: SourceRequest[] = [];
			const host = new TargetSources(e.project, e.target, {
				async readQueryTable(_project, _target, names, version) {
					const schema = await readSchema(names);
					assert.ok(schema);
					const owner = owners.find(owner => owner.fullName === schema.name);
					assert.ok(owner);
					await version(owner.uri);
					return { ...schema, owner };
				},
				async readQueryFieldType(_project, _target, schema, field, version) {
					providerCalls.push(`${schema.name}:${field.name}`);
					if (field.name === 'СмешаннаяСсылка') {
						await version(valueUri);
						return { status: 'ready', type: mixed, complete: false, incomplete: unknownType };
					}
					if (schema.name === items) {
						await version(firstUri);
						firstStarted.resolve();
						await release.promise;
						throw new SourceDataError('staleSource', 'Версия первой позиции изменилась');
					}
					await version(secondUri);
					secondReady.resolve();
					return { status: 'ready', type: scalar, complete: true };
				},
			}, () => 0, createConfigurationCache());
			const evaluate = targetQuerySemantics(token, (id, request) => {
				if (request.kind === 'readQueryType' || request.kind === 'readKnownBatch' && request.items[0].kind === 'readQueryType') {
					messages.push(request);
				}
				return host.request(request, vscodeToken, vscodeToken, id);
			});
			const text = queryModule(`SELECT Н.СмешаннаяСсылка.Код FROM ${items} AS Н, ${partners} AS К`);
			const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
			const reads = new Set<string>();
			const result = evaluate('members', async () => syntax, reads, { facts: ['memberAccesses'] });
			pending = assert.rejects(result, { code: 'staleSource', message: 'Версия первой позиции изменилась' });
			void pending.catch(() => {});
			await within(Promise.all([firstStarted.promise, secondReady.promise]));
			const root = { kind: 'readQueryType', table: items, field: 'СмешаннаяСсылка' } as const;
			const first = { ...root, field: 'Код' }, second = { ...first, table: partners };
			assert.deepEqual(messages, [root, { kind: 'readKnownBatch', items: [first, second] }]);
			assert.deepEqual(providerCalls, [root, first, second].map(({ table, field }) => `${table}:${field}`));
			release.resolve();
			await within(pending);
			assert.ok(reads.has(queryReadKey(first)));
			assert.ok(!reads.has(queryReadKey(second)));
			const pair: WorkerPair = { ruleId: 'members', definitionRevision: 1, settingsRevision: '1', status: 'error',
				issues: [], sourceVersion: '1', usedInputs: [], usedRelatedUris: [], usedQueryReads: [...reads] };
			const retry = host.retryInputs(pair).map(input => input.uri);
			assert.ok(retry.includes(canonicalFileUri(firstUri)));
			assert.ok(!retry.includes(canonicalFileUri(secondUri)));
		} finally {
			release.resolve();
			await Promise.allSettled(pending ? [pending] : []);
			await e.cleanup();
		}
	});
});

async function analyzeQueriesBase(parsed: Awaited<ReturnType<typeof analyzeQueries>>) {
	return scalarQueryFixture(token, async () => { assert.fail('base must not read metadata'); })(
		'base', async () => parsed, new Set());
}
