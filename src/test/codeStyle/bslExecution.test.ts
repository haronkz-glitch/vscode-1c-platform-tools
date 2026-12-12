import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { BslAnalysisResult } from '../../features/codeStyle/analysis/bsl/types';
import * as normalization from '../../features/codeStyle/core/normalizeIssues';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as trust from '../../shared/workspaceTrust';
import type * as runner from '../../features/codeStyle/core/targetRunner';
import * as sources from '../../features/codeStyle/core/targetSources';
import type { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import * as identity from '../../features/codeStyle/core/identity';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import type { RangeDto, RuleDefinition, SourceProvider } from '../../features/codeStyle/core/types';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import * as projects from '../../features/codeStyle/sources/projectSource';
import { logger } from '../../shared/logger';
import { deferred, effective, environment, rule, token, type Environment } from './helpers';
import { loadSubject } from './loadSubject';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { items, partners, queryModule, readSchema } from './queryNameFixture';
import { queryTableFixture } from './virtualTableFiltersFixture';

const semanticsConsumer = require(fixturePath('codeStyle', 'query-semantics-consumer.cjs')) as
	RuleDefinition['check'] & { text(ambiguous: boolean): string; metadataText: string; expectedRange: RangeDto };

suite('Code Style: общий контекст BSL', () => {
	let e: Environment;
	let engine: CodeStyleEngine;
	let targetRunner: typeof runner;
	let analyses: number;
	let relatedReads: string[];
	let ownershipChecks: string[];
	let failAnalysis: boolean;
	let queryAnalyses: number;
	let semanticAnalyses: number;
	const provider = new BslSourceProvider();
	setup(async () => {
		e = await environment();
		analyses = 0;
		queryAnalyses = 0;
		semanticAnalyses = 0;
		failAnalysis = false;
		relatedReads = [];
		ownershipChecks = [];
		targetRunner = await loadSubject<typeof runner>('core/targetRunner.ts', {
			'../analysis/bsl/analyzeBsl': { analyzeBsl: (...args: Parameters<typeof analyzeBsl>) => {
				analyses++;
				if (failAnalysis) { throw new Error('Ошибка анализатора'); }
				return analyzeBsl(...args);
			} },
			'../analysis/sdbl/analyzeQueries': { analyzeQueries: async (...args: Parameters<typeof analyzeQueries>) => {
				queryAnalyses++;
				return analyzeQueries(...args);
			} },
			'../analysis/sdbl/analyzeQuerySemantics': { analyzeQuerySemantics: async (...args: Parameters<typeof analyzeQuerySemantics>) => {
				semanticAnalyses++;
				return analyzeQuerySemantics(...args);
			} },
			'./freezeSnapshot': versions, './normalizeIssues': normalization, './sourceError': errors,
		});
		const projectSource = { ...projects, ensureOwnedUri: (...args: Parameters<typeof projects.ensureOwnedUri>) => {
			ownershipChecks.push(args[1]);
			return projects.ensureOwnedUri(...args);
		} };
		const targetSources = await loadSubject<typeof sources>('core/targetSources.ts', {
			vscode,
			'../sources/projectSource': projectSource, './identity': identity, './stableIdentity': identity,
			'./sourceError': errors, './sourceVersion': { ...versions, readPersisted: (...args: Parameters<typeof versions.readPersisted>) => {
				relatedReads.push(args[0]);
				return versions.readPersisted(...args);
			} },
		});
		const subject = await loadSubject<{ CodeStyleEngine: typeof CodeStyleEngine }>('core/engine.ts', {
			vscode, '../../../shared/logger': { logger }, '../../../shared/workspaceTrust': trust,
			'./sourceVersion': versions, './sourceError': errors, './targetRunner': targetRunner,
			'./targetSources': targetSources, './stableIdentity': identity, '../sources/projectSource': projectSource,
		});
		engine = new subject.CodeStyleEngine();
	});
	teardown(async () => { await e.cleanup(); });
	const run = (rules: RuleDefinition[], cancellationForRule = (_id: string) => token) =>
		engine.checkTarget(e.project, e.target, provider, rules, Object.fromEntries(rules.map(r => [r.id, effective])),
			token, () => 0, cancellationForRule);

	test('Отключённое правило и дескриптор без версии не запускают проверку', async () => {
		const definition = rule('test', { check: () => assert.fail('Правило запущено') });
		const disabled = await engine.checkTarget(e.project, e.target, provider, [definition],
			{ test: { ...effective, enabled: false } }, token, () => 0);
		assert.deepEqual(disabled.pairs, []);
		const missingVersion = await engine.checkTarget(e.project, { ...e.target, sourceVersion: undefined },
			provider, [definition], { test: effective }, token, () => 0);
		assert.equal(missingVersion.pairs[0].error?.code, 'sourceReadFailed');
		assert.equal(analyses, 0);
		assert.deepEqual(ownershipChecks, []);
	});

	test('Резервный decode принимает только байты текущего назначения и использует исходный URI', async () => {
		const targetSources = new sources.TargetSources(e.project, e.target, provider, () => 0, new Map());
		const bytes = new Uint8Array([0, 65, 66, 0]).subarray(1, 3);
		const request = { kind: 'decodeBslTarget' as const, bytes };
		const version = e.target.sourceVersion!;
		const read = () => targetSources.request(request, token, token, version);
		const decode = mock.method(vscode.workspace, 'decode');
		const providerRead = mock.method(provider, 'read');
		try {
			await assert.rejects(read(), { code: 'workerFailed' });
			targetSources.issueWorkerBslInput(provider.prepareWorkerBslRead(e.project, e.target), false);
			assert.deepEqual(await read(), { kind: 'decodedBslTarget', text: 'AB' });
			await assert.rejects(read(), { code: 'workerFailed' });
			await assert.rejects(targetSources.request({ kind: 'readTarget' }, token, token, version), { code: 'workerFailed' });
			assert.equal(decode.mock.callCount(), 1);
			assert.strictEqual(decode.mock.calls[0].arguments[0], bytes);
			assert.equal(decode.mock.calls[0].arguments[1]?.uri?.toString(), e.target.uri);
			assert.equal(providerRead.mock.callCount(), 0);
		} finally {
			decode.mock.restore();
			providerRead.mock.restore();
		}
	});

	for (const outcome of ['dirtySource', 'cancelled'] as const) {
		test('Поздний результат резервного decode отклоняется при ' + outcome, async () => {
			const targetSources = new sources.TargetSources(e.project, e.target, provider, () => 0, new Map());
			targetSources.issueWorkerBslInput(provider.prepareWorkerBslRead(e.project, e.target), true);
			const cancellation = new vscode.CancellationTokenSource();
			const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(e.target.uri));
			const entered = deferred<void>(), release = deferred<string>();
			const decode = mock.method(vscode.workspace, 'decode', () => {
				entered.resolve();
				return release.promise;
			});
			const read = targetSources.request({ kind: 'decodeBslTarget', bytes: new Uint8Array([65]) },
				cancellation.token, token, e.target.sourceVersion!);
			const rejected = assert.rejects(read, { code: outcome });
			try {
				await Promise.race([entered.promise, read]);
				if (outcome === 'dirtySource') {
					const edit = new vscode.WorkspaceEdit();
					edit.insert(document.uri, new vscode.Position(0, 0), '// unsaved');
					assert.ok(await vscode.workspace.applyEdit(edit));
				} else { cancellation.cancel(); }
				release.resolve('A');
				await rejected;
			} finally {
				release.resolve('A');
				await Promise.allSettled([rejected]);
				decode.mock.restore();
				cancellation.dispose();
				if (document.isDirty) { await document.save(); }
			}
		});
	}

	test('Свой readRelated разделяет снимок, анализ ленив и живёт один запуск', async () => {
		const textRule = rule('text', { check: async ctx => {
			const snapshot = await ctx.read();
			assert.strictEqual(await ctx.readRelated(identity.canonicalFileUri(ctx.target.uri)), snapshot);
			assert.equal(snapshot.version, ctx.sourceVersion);
			return [];
		} });
		const onlyText = await run([textRule]);
		assert.equal(onlyText.pairs[0].status, 'completed');
		assert.deepEqual(onlyText.pairs[0].dependencies, []);
		assert.equal(analyses, 0);
		const models: BslAnalysisResult[] = [];
		const parsed = rule('parse', { check: async ctx => {
			const concurrent = await Promise.all([ctx.analyzeBsl(), ctx.analyzeBsl()]);
			assert.strictEqual(concurrent[0], concurrent[1]);
			models.push(concurrent[0]);
			return [];
		} });
		for (let i = 0; i < 2; i++) {
			const result = await run([parsed, { ...parsed, id: 'parse-again' }]);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['completed', 'completed']);
		}
		assert.equal(analyses, 2);
		assert.strictEqual(models[0], models[1]);
		assert.strictEqual(models[2], models[3]);
		assert.notStrictEqual(models[0], models[2]);
		assert.deepEqual(relatedReads, []);
		assert.deepEqual(ownershipChecks, []);
	});

	test('ID-038-05-0001: обращение к общему анализу отмечает вход у каждого правила', async () => {
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
		const rules = ['a', 'b', 'descriptor'].map(id => ({ id, definitionRevision: 1, kind: 'host' as const, settings: effective }));
		const pairs = await targetRunner.runTarget(data, rules, ({ id }) => rule(id, { check: async ctx => {
			if (id !== 'descriptor') { await ctx.analyzeBsl(); }
			return [];
		} }), token, () => token, async () => ({ kind: 'bsl', uri: e.target.uri, version: '1', text: 'A = 1;' }));
		assert.equal(analyses, 1);
		assert.deepEqual(pairs.map(pair => [pair.status, pair.usedInputs]),
			[['completed', ['target']], ['completed', ['target']], ['completed', []]]);
		const [unsupported] = await targetRunner.runTarget({ ...data, target: { ...e.target, sourceKind: 'metadata' } },
			rules.slice(0, 1), ({ id }) => rule(id, { check: ctx => { void ctx.analyzeBsl(); return []; } }),
			token, () => token, async () => assert.fail('Запрос данных метаданных'));
		assert.equal(unsupported.error?.code, 'unsupportedSource');
		assert.deepEqual(unsupported.usedInputs, []);
	});

	test('ID-038-07-0001: ошибки результата проверяются в прежнем порядке до запроса внешнего URI', async () => {
		const good = e.issue();
		const external = { ...good, location: { ...good.location, uri: projects.fileUri(await e.write('Other.bsl')) } };
		const unverified = { ...good, propertyFindings: [{ propertyKey: 'key', message: 'Ошибка' }] };
		const { pairs } = await run([
			rule('overlap', { check: () => ({ issues: [external], checkedPropertyKeys: ['key'], unverifiedPropertyKeys: ['key'] }) }),
			rule('message', { check: () => [unverified, { ...good, message: '' }] }),
			rule('property', { check: () => [unverified, good] }),
			rule('ok'),
		]);
		assert.deepEqual(Object.fromEntries(pairs.map(pair => [pair.ruleId, pair.error?.message])), {
			overlap: 'Проверенное свойство помечено как непроверенное.',
			message: 'Правило вернуло некорректную локацию или сообщение.',
			property: 'Замечание относится к непроверенному свойству.',
			ok: undefined,
		});
		assert.deepEqual(ownershipChecks, []);
		const valid = await run([rule('valid', { check: () => [external] })]);
		assert.equal(valid.pairs[0].status, 'completed');
		assert.deepEqual(ownershipChecks, [identity.canonicalFileUri(external.location.uri)]);
	});

	test('Отмена одного правила позволяет соседнему получить общий анализ', async () => {
		const one = new vscode.CancellationTokenSource();
		try {
			const result = await run([rule('a', { check: async ctx => {
				one.cancel();
				await ctx.analyzeBsl();
				return [];
			} }), rule('b', { check: async ctx => {
				assert.equal((await ctx.analyzeBsl()).status, 'ready');
				return [];
			} })], id => id === 'a' ? one.token : token);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['cancelled', 'completed']);
			assert.equal(analyses, 1);
		} finally { one.dispose(); }
	});

	test('Анализ запросов ленив и разделяется правилами в рамках одного запуска', async () => {
		const results: unknown[] = [];
		const check: RuleDefinition['check'] = async ctx => {
			const pair = await Promise.all([ctx.analyzeQueries(), ctx.analyzeQueries()]);
			assert.strictEqual(pair[0], pair[1]);
			results.push(pair[0]);
			return [];
		};
		await run([rule('text')]);
		assert.equal(queryAnalyses, 0);
		for (let i = 0; i < 2; i++) {
			const result = await run([rule('query-a', { check }), rule('query-b', { check })]);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['completed', 'completed']);
		}
		assert.equal(queryAnalyses, 2);
		assert.equal(analyses, 2);
		assert.strictEqual(results[0], results[1]);
		assert.strictEqual(results[2], results[3]);
		assert.notStrictEqual(results[0], results[2]);
		assert.equal(semanticAnalyses, 0);
	});

	test('Семантический анализ ленив и разделяется правилами в рамках запуска', async () => {
		const results: unknown[] = [];
		const check: RuleDefinition['check'] = async ctx => {
			const [first, second] = await Promise.all([ctx.analyzeQuerySemantics(), ctx.analyzeQuerySemantics()]);
			assert.strictEqual(first, second);
			results.push(first);
			return [];
		};
		for (let i = 0; i < 2; i++) {
			const result = await run([rule('semantic-a', { check }), rule('semantic-b', { check })]);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['completed', 'completed']);
		}
		assert.equal(semanticAnalyses, 2);
		assert.strictEqual(results[0], results[1]);
		assert.strictEqual(results[2], results[3]);
		assert.notStrictEqual(results[0], results[2]);
	});

	test('Семантика недоступна для цели метаданных', async () => {
		const definition = rule('metadata-semantics', { sourceKinds: ['metadata'], check: async ctx => {
			await ctx.analyzeQuerySemantics();
			return [];
		} });
		const result = await engine.checkTarget(e.project, { ...e.target, sourceKind: 'metadata' }, provider,
			[definition], { 'metadata-semantics': effective }, token, () => 0);
		assert.equal(result.pairs[0].error?.code, 'unsupportedSource');
		assert.equal(semanticAnalyses, 0);
	});

	test('Отмена одного правила не отменяет общий семантический анализ', async () => {
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const result = await run([rule('cancel-semantic', { check: async ctx => {
				cancellation.cancel();
				await ctx.analyzeQuerySemantics();
				return [];
			} }), rule('next-semantic', { check: async ctx => {
				await ctx.analyzeQuerySemantics();
				return [];
			} })], id => id === 'cancel-semantic' ? cancellation.token : token);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['cancelled', 'completed']);
			assert.equal(semanticAnalyses, 1);
		} finally { cancellation.dispose(); }
	});

	test('Host передаёт через контекст оба пакета с временными таблицами', async () => {
		const text = 'Процедура Тест()\nА = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ Типы.Код ИЗ ВТ КАК Типы";\n' +
			'Б = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ2 ИЗ РегистрНакопления.Товары.Обороты(&Начало, &Конец, День, ); ВЫБРАТЬ ВТ2.Код ИЗ ВТ2";\nКонецПроцедуры';
		await vscode.workspace.fs.writeFile(vscode.Uri.parse(e.target.uri), new TextEncoder().encode(text));
		e.target = { ...e.target, sourceVersion: await versions.persistedVersion(e.target.uri) };
		const result = await run([rule('queries', { check: async ctx => {
			const analysis = await ctx.analyzeQueries();
			assert.equal(analysis.status, 'ready');
			assert.deepEqual(analysis.model.skippedPackages, []);
			assert.deepEqual(analysis.model.packages.map(item => item.instructions.length), [2, 2]);
			const read = analysis.model.packages[0].instructions[1];
			assert.equal(read.kind, 'select');
			const field = read.first.fields[0].expression;
			assert.equal(field.kind, 'name');
			if (field.kind === 'name') { assert.deepEqual(field.segments.map(item => item.text), ['Типы', 'Код']); }
			const create = analysis.model.packages[1].instructions[0];
			assert.equal(create.kind, 'select');
			const source = create.first.sources[0];
			assert.equal(source.kind, 'virtual-table');
			if (source.kind === 'virtual-table') { assert.equal(source.arguments.length, 4); assert.equal(source.arguments[3], null); }
			return [];
		} })]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['completed']);
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const cancelled = await run([rule('cancel-query', { check: async ctx => {
				cancellation.cancel();
				await ctx.analyzeQueries();
				return [];
			} }), rule('next-query', { check: async ctx => {
				const analysis = await ctx.analyzeQueries();
				assert.equal(analysis.status, 'ready');
				assert.deepEqual(analysis.model.packages.map(item => item.instructions.length), [2, 2]);
				return [];
			} })], id => id === 'cancel-query' ? cancellation.token : token);
			assert.deepEqual(cancelled.pairs.map(pair => pair.status), ['cancelled', 'completed']);
		} finally { cancellation.dispose(); }
	});

	for (const ambiguous of [false, true]) {
		test('Host: семантический контекст самосоединения, неоднозначность=' + ambiguous, async () => {
			const expectedText = semanticsConsumer.text(ambiguous);
			await vscode.workspace.fs.writeFile(vscode.Uri.parse(e.target.uri), new TextEncoder().encode(expectedText));
			e.target = { ...e.target, sourceVersion: await versions.persistedVersion(e.target.uri) };
			const definition = rule('semantics', { check: semanticsConsumer });
			const result = await engine.checkTarget(e.project, e.target, provider, [definition],
				{ semantics: { ...effective, options: { expectedText, ambiguous } } }, token, () => 0);
			assert.equal(result.pairs[0].status, 'completed', result.pairs[0].error?.message ?? 'Host result');
		});
	}

	for (const metadataFirst of [false, true]) {
		test('Host: семантика с метаданными разделяет AST, metadataFirst=' + metadataFirst, async () => {
			const { metadataText } = semanticsConsumer;
			await vscode.workspace.fs.writeFile(vscode.Uri.parse(e.target.uri), new TextEncoder().encode(metadataText));
			e.target = { ...e.target, sourceVersion: await versions.persistedVersion(e.target.uri) };
			const requests: string[][] = [];
			const readQueryTable: NonNullable<SourceProvider['readQueryTable']> = async (_project, _target, name) => {
				requests.push([...name]);
				return queryTableFixture(name);
			};
			const queryProvider = Object.assign(new BslSourceProvider(), { readQueryTable });
			const legacy = rule('old', { check: async context => {
				await context.analyzeBsl();
				await context.analyzeQueries();
				assert.equal((await context.analyzeQuerySemantics()).status, 'ready');
				return [];
			} });
			const first = await engine.checkTarget(e.project, e.target, queryProvider, [legacy], { old: effective }, token, () => 0);
			assert.equal(first.pairs[0].status, 'completed', first.pairs[0].error?.message ?? 'Host legacy result');
			assert.deepEqual(requests, []);
			const definitions = ['semantic-a', 'semantic-b'].map(id => rule(id, { check: semanticsConsumer }));
			const settings = { ...effective, options: { metadata: true, metadataFirst } };
			const result = await engine.checkTarget(e.project, e.target, queryProvider, definitions,
				{ 'semantic-a': settings, 'semantic-b': settings }, token, () => 0);
			for (const pair of result.pairs) {
				assert.equal(pair.status, 'completed', pair.error?.message ?? 'Host result');
				assert.equal(pair.issues.length, 1);
				assert.deepEqual(pair.issues[0].location.range, semanticsConsumer.expectedRange);
				assert.match(pair.issues[0].message, /Неоднозначное поле «Склад».*«А».*«Б»/u);
			}
			assert.equal(semanticAnalyses, 3);
			assert.deepEqual(requests, [['РегистрНакопления', 'Товары', 'Остатки']]);
		});
	}

	test('Host: связанная схема читается один раз за снимок и входит в зависимости обоих потребителей', async () => {
		const related = identity.canonicalFileUri(projects.fileUri(await e.write('Catalogs/Контрагенты.xml', 'Код')));
		const text = queryModule(`ВЫБРАТЬ Поставщик.Код, Поставщик.Код ИЗ ${items} КАК Н, ${items} КАК М`);
		await vscode.workspace.fs.writeFile(vscode.Uri.parse(e.target.uri), new TextEncoder().encode(text));
		e.target = { ...e.target, sourceVersion: await versions.persistedVersion(e.target.uri) };
		const requests: string[] = [];
		let changeDuringRead = false;
		const readQueryTable: NonNullable<SourceProvider['readQueryTable']> = async (_project, _target, parts, fileVersion) => {
			const schema = await readSchema(parts);
			assert.ok(schema);
			requests.push(schema.name);
			if (schema.name !== partners) { return schema; }
			const captured = await fileVersion(related);
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(related));
			if (changeDuringRead) { await e.write('Catalogs/Контрагенты.xml', 'ПолеИзменилосьВоВремяЧтения'); }
			if (captured !== await versions.persistedVersion(related)) {
				throw new errors.SourceDataError('staleSource', 'Изменена связанная схема');
			}
			return { ...schema, fields: schema.fields.filter(field =>
				field.name !== 'Код' || new TextDecoder().decode(bytes) === 'Код') };
		};
		const queryProvider = Object.assign(new BslSourceProvider(), { readQueryTable });
		let kind = 'ambiguous';
		const check: RuleDefinition['check'] = async ctx => {
			const result = await ctx.analyzeQuerySemantics!({ metadata: true });
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.packages[0].nameProblems?.map(problem => problem.kind), [kind, kind]);
			return [];
		};
		const rules = ['a', 'b'].map(id => rule(id, { check }));
		const scan = async () => {
			const version = await versions.persistedVersion(related);
			const result = await engine.checkTarget(e.project, e.target, queryProvider, rules, { a: effective, b: effective }, token, () => 0);
			for (const pair of result.pairs) {
				assert.equal(pair.status, 'completed', pair.error?.message ?? 'Host result');
				assert.deepEqual(pair.dependencies, [{ uri: related, version, generation: 0 }]);
			}
			return version;
		};
		const before = await scan();
		assert.deepEqual(requests, [items, partners]);
		await e.write('Catalogs/Контрагенты.xml', 'СкрытоеУдалённоеПоле');
		kind = 'not-found';
		assert.notEqual(await scan(), before);
		assert.deepEqual(requests, [items, partners, items, partners]);
		changeDuringRead = true;
		const stale = await engine.checkTarget(e.project, e.target, queryProvider, rules, { a: effective, b: effective }, token, () => 0);
		assert.deepEqual(stale.pairs.map(pair => [pair.status, pair.error?.code, pair.issues.length]),
			[['stale', 'staleSource', 0], ['stale', 'staleSource', 0]]);
		assert.deepEqual(requests, [items, partners, items, partners, items, partners]);
	});

	test('Ошибка анализа повторно не запускает его и сохраняет результат текстового правила', async () => {
		failAnalysis = true;
		const check: RuleDefinition['check'] = async ctx => { await ctx.analyzeBsl(); return []; };
		const result = await run([rule('a', { check }), rule('b', { check }), rule('c', { check: async ctx => {
			await ctx.read();
			return [];
		} })]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['error', 'error', 'completed']);
		assert.equal(analyses, 1);
	});

	test('Локации и чтения стороннего файла используют общую версию и отдельные зависимости правил', async () => {
		const uri = identity.canonicalFileUri(projects.fileUri(await e.write('Related.bsl')));
		const location = { ...e.issue().location, uri };
		const located = rule('a', { check: () => [{ message: 'Связанный файл', location, relatedLocations: [location] }] });
		const read = rule('b', { check: async ctx => {
			assert.strictEqual(await ctx.readRelated(uri), await ctx.readRelated(uri));
			return [{ message: 'Связанный файл', location }];
		} });
		await run([located, { ...located, id: 'b' }]);
		assert.deepEqual(relatedReads, []);
		assert.deepEqual(ownershipChecks, [uri]);
		ownershipChecks.length = 0;
		const skipped = rule('c', { check: async ctx => { await ctx.readRelated(uri); return { status: 'skipped' }; } });
		const result = await run([located, read, skipped, rule('d')]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['completed', 'completed', 'skipped', 'completed']);
		assert.deepEqual(ownershipChecks, [uri]);
		assert.deepEqual(relatedReads, [uri]);
		const expected = [{ uri, version: await versions.persistedVersion(uri), generation: 0 }];
		assert.deepEqual(result.pairs.map(pair => pair.dependencies), [expected, expected, expected, []]);
	});
});
