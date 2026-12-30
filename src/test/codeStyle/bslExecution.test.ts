import * as methodDeclarations from '../../features/codeStyle/analysis/bsl/methodDeclarations';
import * as bslSelection from '../../features/codeStyle/ruleApi/bslSelection';
import * as layoutSelection from '../../features/codeStyle/ruleApi/bslLayoutSelection';
import * as querySelection from '../../features/codeStyle/ruleApi/querySelection';
import * as flowCalls from '../../features/codeStyle/ruleApi/flowCalls';
import * as orderedGroups from '../../features/codeStyle/analysis/bsl/orderedGroups';
import * as hostCache from '../../features/codeStyle/cache/hostCache';
import { callbackEngine } from './callbackEngine';
import * as exportsSelection from '../../features/codeStyle/ruleApi/bslExportsSelection';
import * as exportsApi from '../../features/codeStyle/ruleApi/targetBslExports';
import * as prospectiveScope from '../../features/codeStyle/analysis/bsl/prospectiveCallScope';
import * as providerMethodCache from '../../features/codeStyle/analysis/bsl/providerMethodCache';
import * as localValueFacts from '../../features/codeStyle/analysis/bsl/localValueFacts';
import * as flowSelection from '../../features/codeStyle/ruleApi/bslFlowSelection';
import * as flowApi from '../../features/codeStyle/ruleApi/targetBslFlow';
import * as flowIndexApi from '../../features/codeStyle/analysis/bsl/flowIndex';
import { FormModelInput } from '../../features/codeStyle/execution/formModelInput';
import * as callsApi from '../../features/codeStyle/ruleApi/targetBslCalls';
import * as callsSelection from '../../features/codeStyle/ruleApi/bslCallsSelection';
import * as layoutApi from '../../features/codeStyle/ruleApi/targetBslLayout';
import * as statements from '../../features/codeStyle/analysis/bsl/statementLayout';
import * as syntaxNodes from '../../features/codeStyle/analysis/sdbl/syntax/querySyntaxNodes';
import treeSitter = require('web-tree-sitter');
import * as namingAnalysis from '../../features/codeStyle/ruleApi/targetNamingAnalysis';
import { sourceCalls } from './sourceCalls';
import { createHash } from 'node:crypto';
import { completeIssue } from '../../features/codeStyle/execution/completeIssue';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import * as callFacts from '../../features/codeStyle/analysis/bsl/callFacts';
import * as callArguments from '../../features/codeStyle/analysis/forms/callArguments';
import * as assignmentFacts from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import * as pathAssignments from '../../features/codeStyle/analysis/bsl/pathAssignments';
import * as assignmentScopes from '../../features/codeStyle/analysis/bsl/assignmentScopes';
import * as assignmentSelection from '../../features/codeStyle/analysis/forms/assignmentSelection';
import * as platformFormContext from '../../features/codeStyle/analysis/forms/platformFormContext';
import * as selection from '../../features/codeStyle/analysis/forms/selection';
import * as formSelection from '../../features/codeStyle/analysis/forms/formSelection';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import * as analyzeForm from '../../features/codeStyle/analysis/forms/analyzeForm';
import * as moduleFacts from '../../features/codeStyle/analysis/forms/moduleFacts';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import type * as branchTracker from '../../features/codeStyle/analysis/bsl/branchTracker';
import * as moduleInfo from '../../features/codeStyle/analysis/bsl/moduleInfo';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import * as queryExpressions from '../../features/codeStyle/analysis/sdbl/syntax/queryExpressions';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { BslModuleInfo, CommonModuleFlags } from '../../features/codeStyle/analysis/bsl/types';
import * as normalization from '../../features/codeStyle/execution/normalizeIssues';
import * as cache from '../../features/codeStyle/cache/cache';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as trust from '../../shared/workspaceTrust';
import * as roleRightsPath from '../../features/codeStyle/sources/metadata/rights/roleRightsPath';
import * as roleRights from '../../features/codeStyle/core/metadata/roleRights';
import * as roleRightsTransport from '../../features/codeStyle/core/requests/roleRightsTransport';
import * as metadataApi from '../../features/codeStyle/ruleApi/metadataApi';
import * as metadataRequest from '../../features/codeStyle/core/requests/metadataRequest';
import * as metadataMemberTransport from '../../features/codeStyle/core/requests/metadataMemberTransport';
import { descriptor, flags, messageExport, server } from './task119Fixtures';
import * as syntaxFacts from '../../features/codeStyle/analysis/sdbl/syntax/querySyntaxFacts';
import * as queryResults from '../../features/codeStyle/ruleApi/queryResults';
import * as memberAccesses from '../../features/codeStyle/analysis/bsl/memberAccesses';
import * as callSyntax from '../../features/codeStyle/analysis/bsl/callSyntax';
import * as bodySpacing from '../../features/codeStyle/analysis/bsl/bodySpacing';
import * as alignment from '../../features/codeStyle/analysis/bsl/alignment';
import * as methodLayout from '../../features/codeStyle/analysis/bsl/methodLayout';
import * as knownBatch from '../../features/codeStyle/core/requests/knownBatch';
import * as knownReads from '../../features/codeStyle/execution/knownReads';
import * as querySourceProjection from '../../features/codeStyle/core/requests/querySourceProjection';
import * as semanticTypes from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import * as combineQueryFacts from '../../features/codeStyle/analysis/sdbl/combineQueryFacts';
import type * as runner from '../../features/codeStyle/execution/targetRunner';
import * as inputGroups from '../../features/codeStyle/sources/freshness/inputGroups';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as mergeDependency from '../../features/codeStyle/execution/mergeDependency';
import * as util from 'node:util';
import * as sources from '../../features/codeStyle/execution/targetSources';
import type { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import * as identity from '../../features/codeStyle/core/identity';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import type { RangeDto } from '../../features/codeStyle/contracts/diagnostics';
import type { BslFlowResult } from '../../features/codeStyle/contracts/bslFlow';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { logger } from '../../shared/logger';
import { issuedTicket, deferred, effective, environment, rule, token, type Environment } from './helpers';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import * as dataOperation from '../../features/codeStyle/workers/dataOperation';
import * as dataProtocol from '../../features/codeStyle/workers/dataProtocol';
import { loadSubject } from './loadSubject';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { items, partners, queryModule, rangeText, readSchema, scalarFixture } from './queryNameFixture';
import { queryTableFixture } from './virtualTableFiltersFixture';

const semanticsConsumer = require(fixturePath('codeStyle', 'query-semantics-consumer.cjs')) as
	RuleDefinition['check'] & { text(ambiguous: boolean): string; metadataText: string; expectedRange: RangeDto };

suite('Code Style: общий контекст BSL', () => {
	let e: Environment;
	let engine: CodeStyleEngine;
	let targetRunner: typeof runner;
	let trackers: typeof branchTracker;
	let lexed: number;
	suiteSetup(async () => {
		trackers = await loadSubject('analysis/bsl/branchTracker.ts', {
			'../../cache/cache': {
				createWeakCache: <K extends object, V>(compute: (key: K) => V) =>
					cache.createWeakCache((key: K) => { lexed++; return compute(key); }),
			},
		});
	});
	let analyses: number;
	let relatedReads: string[];
	let relatedRequests: string[];
	let ownershipChecks: string[];
	let failAnalysis: boolean;
	let failRelatedRead: boolean;
	let computeLayout = false;
	let callBuilds = 0, exportBuilds = 0, syntaxBuilds = 0;
	let projections = queryResults;
	const layoutModules = {
		'../analysis/bsl/orderedGroups': orderedGroups, '../cache/cache': cache, './bslLayoutSelection': layoutSelection,
		'../analysis/bsl/bodySpacing': bodySpacing, '../analysis/bsl/alignment': alignment,
		'../analysis/bsl/methodLayout': methodLayout, '../core/freezeSnapshot': versions,
	};
	let layoutBoundary = layoutApi;
	let namingBoundary = namingAnalysis;
	let flowBoundary = flowApi;
	let memberBuilds = 0, memberComputations = 0;
	let scopeBuilds: number;
	let queryAnalyses: number;
	let localBuilds: number;
	let semanticAnalyses: number;
	let flagsDto: CommonModuleFlags | undefined;
	let flagsReads: string[];
	const provider = Object.assign(new BslSourceProvider(), {
		readCommonModuleFlags: async (_project: unknown, _target: unknown, _name: string, uri: string, version: (uri: string) => Promise<string>) => {
			try { await version(uri); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
				throw error;
			}
			flagsReads.push(uri);
			if (failRelatedRead) { throw new Error('Файл недоступен'); }
			return flagsDto;
		},
	});
	setup(async () => {
		e = await environment();
		computeLayout = false;
		callBuilds = exportBuilds = syntaxBuilds = 0;
		projections = queryResults;
		layoutBoundary = layoutApi;
		namingBoundary = namingAnalysis;
		flowBoundary = flowApi;
		memberBuilds = memberComputations = 0;
		scopeBuilds = 0;
		analyses = 0;
		lexed = 0;
		queryAnalyses = 0;
		localBuilds = 0;
		semanticAnalyses = 0;
		failAnalysis = false;
		failRelatedRead = false;
		relatedReads = [];
		relatedRequests = [];
		ownershipChecks = [];
		flagsDto = undefined;
		flagsReads = [];
		const queryRunner = await loadSubject<typeof import('../../features/codeStyle/ruleApi/targetQuerySemantics')>('ruleApi/targetQuerySemantics.ts', {
			'../cache/cache': cache,
			'../analysis/sdbl/analyzeQuerySemantics': { analyzeQuerySemantics: (...args: Parameters<typeof analyzeQuerySemantics>) => {
				semanticAnalyses++;
				return analyzeQuerySemantics(...args);
			} },
			'../analysis/sdbl/semanticTypes': semanticTypes, '../analysis/sdbl/combineQueryFacts': combineQueryFacts,
			'../core/requests/knownBatch': knownBatch,
			'../core/requests/querySourceProjection': querySourceProjection, '../core/freezeSnapshot': versions,
		});
		targetRunner = await loadSubject<typeof runner>('execution/targetRunner.ts', {
			'../ruleApi/bslSelection': bslSelection, '../ruleApi/bslLayoutSelection': layoutSelection,
			'../ruleApi/querySelection': querySelection, '../ruleApi/flowCalls': flowCalls, '../analysis/bsl/branchTracker': trackers,
			'../analysis/bsl/callFacts': { ...callFacts,
				callFacts: (...args: Parameters<typeof callFacts.callFacts>) => { callBuilds++; return callFacts.callFacts(...args); },
				commonMethodSnapshot: (...args: Parameters<typeof callFacts.commonMethodSnapshot>) => { exportBuilds++; return callFacts.commonMethodSnapshot(...args); },
			}, '../analysis/forms/callArguments': callArguments,
			'../ruleApi/bslExportsSelection': exportsSelection, '../ruleApi/targetBslExports': exportsApi,
			'../analysis/bsl/prospectiveCallScope': prospectiveScope, '../analysis/bsl/providerMethodCache': providerMethodCache,
			'../analysis/bsl/localValueFacts': { ...localValueFacts,
				createLocalValueFacts: (...args: Parameters<typeof localValueFacts.createLocalValueFacts>) => {
					localBuilds++;
					return localValueFacts.createLocalValueFacts(...args);
				},
			},
			'../analysis/bsl/assignmentFacts': assignmentFacts,
			'../analysis/bsl/assignmentScopes': {
				buildVariableScopes: (...args: Parameters<typeof assignmentScopes.buildVariableScopes>) => {
					scopeBuilds++;
					return assignmentScopes.buildVariableScopes(...args);
				},
			},
			'../ruleApi/bslFlowSelection': flowSelection, '../analysis/bsl/flowIndex': flowIndexApi,
			'../analysis/bsl/pathAssignments':pathAssignments,
			'../ruleApi/targetBslFlow': { ...flowApi,
				computeMemberAccesses: (...args: Parameters<typeof flowApi.computeMemberAccesses>) => {
					memberComputations++;
					return flowBoundary.computeMemberAccesses(...args);
				},
				projectFlow: (...args: Parameters<typeof flowApi.projectFlow>) => flowBoundary.projectFlow(...args),
			},
			'../ruleApi/targetBslCalls': callsApi, '../ruleApi/bslCallsSelection': callsSelection,
			'../ruleApi/targetBslLayout': {
				...layoutApi,
				targetBslLayout: (...args: Parameters<typeof layoutApi.targetBslLayout>) => layoutBoundary.targetBslLayout(...args),
			},
			'../ruleApi/targetNamingAnalysis': { ...namingAnalysis,
				targetNamingAnalysis: (...args: Parameters<typeof namingAnalysis.targetNamingAnalysis>) => namingBoundary.targetNamingAnalysis(...args),
				requiresWorker: () => !computeLayout && namingAnalysis.requiresWorker() }, '../analysis/forms/assignmentSelection': assignmentSelection,
			'../analysis/forms/selection': selection,
			'../analysis/forms/formSelection': formSelection,
			'../analysis/forms/analyzeForm': analyzeForm,
			'../analysis/forms/moduleFacts': moduleFacts,
			'../cache/cache': cache,
			'../analysis/bsl/memberAccesses': {
				memberAccessIndex: (...args: Parameters<typeof memberAccesses.memberAccessIndex>) => {
					memberBuilds++;
					return memberAccesses.memberAccessIndex(...args);
				},
			},
			'../analysis/bsl/callSyntax': { callSyntax: (...args: Parameters<typeof callSyntax.callSyntax>) => {
				syntaxBuilds++;
				return callSyntax.callSyntax(...args);
			} },
			'../analysis/bsl/moduleInfo': moduleInfo,
			'../analysis/sdbl/syntax/queryExpressions': queryExpressions,
			'../analysis/bsl/analyzeBsl': { analyzeBsl: (...args: Parameters<typeof analyzeBsl>) => {
				analyses++;
				if (failAnalysis) { throw new Error('Ошибка анализатора'); }
				return analyzeBsl(...args);
			} },
			'../analysis/sdbl/analyzeQueries': { analyzeQueries: async (...args: Parameters<typeof analyzeQueries>) => {
				queryAnalyses++;
				return analyzeQueries(...args);
			} },
			'../ruleApi/queryResults': { ...queryResults, targetQueryResults: (...args: Parameters<typeof queryResults.targetQueryResults>) =>
				projections.targetQueryResults(...args) }, '../ruleApi/targetQuerySemantics': queryRunner,
			'../core/freezeSnapshot': versions, '../ruleApi/metadataApi': metadataApi, './normalizeIssues': normalization, '../core/sourceError': errors,
		});
		const paths = inputs.sourceInputs(e.project).paths;
		const resolve = paths.resolve.bind(paths);
		mock.method(paths, 'resolve', (file: string) => {
			const path = resolve(file);
			if (path.uri !== identity.canonicalFileUri(e.target.uri)) { ownershipChecks.push(path.uri); }
			return path;
		});
		const targetSources = await loadSubject<typeof sources>('execution/targetSources.ts', {
			'../cache/hostCache': hostCache,
			'../analysis/forms/platformFormContext': platformFormContext,
			'../analysis/forms/formSelection': formSelection,
			'../core/sourcePlatform': { sourcePlatform },
			'../sources/freshness/inputGroups': inputGroups, '../sources/freshness/inputs': inputs, 'node:util': util,
			'../cache/cache': cache,
			'../sources/metadata/rights/roleRightsPath': roleRightsPath,
			'../core/requests/metadataRequest': metadataRequest, '../core/metadata/roleRights': roleRights,
			'../core/requests/roleRightsTransport': roleRightsTransport,
			'./knownReads': knownReads,
			'../core/requests/metadataMemberTransport': metadataMemberTransport,
			'../core/requests/querySourceProjection': querySourceProjection,
			'./formModelInput': { FormModelInput },
			vscode, '../analysis/bsl/moduleInfo': moduleInfo,
			'../sources/project/sourcePaths': projects, '../core/identity': identity, '../core/stableIdentity': identity,
			'../core/sourceError': errors, '../core/sourceVersion': { ...versions, readSnapshotText: (...args: Parameters<typeof versions.readSnapshotText>) => {
				relatedReads.push(args[0]);
				if (failRelatedRead) { throw new Error('Файл недоступен'); }
				return versions.readSnapshotText(...args);
			} },
		});
		const request = targetSources.TargetSources.prototype.request;
		targetSources.TargetSources.prototype.request = function (req, ...args) {
			if (req.kind === 'readRelated') { relatedRequests.push(req.uri); }
			return request.call(this, req, ...args);
		};
		const subject = await loadSubject<{ CodeStyleEngine: typeof CodeStyleEngine }>('execution/engine.ts', {
			'./mergeDependency': mergeDependency,
			'../workers/dataOperation': dataOperation, '../workers/dataProtocol': dataProtocol,
			'../sources/freshness/inputs': inputs,
			'../cache/cache': cache,
			vscode, '../../../shared/logger': { logger }, '../../../shared/workspaceTrust': trust,
			'../core/sourceVersion': versions, '../core/sourceError': errors, './targetRunner': targetRunner,
			'./targetSources': targetSources, '../core/stableIdentity': identity, '../sources/project/projectSource': projects,
		});
		engine = callbackEngine(new subject.CodeStyleEngine(), targetRunner.runTarget);
	});
	teardown(async () => { await e.cleanup(); });
	const run = (rules: RuleDefinition[], cancellationForRule = (_id: string) => token) =>
		engine.checkTarget(e.project, e.target, provider, rules, Object.fromEntries(rules.map(r => [r.id, effective])),
			token, () => 0, cancellationForRule);

	test('ID-042-08-0002: пустые зависимости требуют подтверждения входов и отсутствия корня метаданных', async () => {
		const pair = { ruleId: 'test-a', definitionRevision: 1, settingsRevision: 'r1', status: 'completed',
			issues: [], sourceVersion: 'v', usedInputs: [], usedRelatedUris: [] } as const;
		const bsl = new sources.TargetSources(e.project, e.target, provider, () => 0, sources.createConfigurationCache());
		assert.deepEqual(await bsl.dependencies(pair), []);
		for (const input of ['target', 'configuration'] as const) {
			await assert.rejects(bsl.dependencies({ ...pair, usedInputs: [input] }), { code: 'workerFailed' });
		}
		const configurationFile = path.join(e.dir, 'Configuration.xml');
		const target = { ...e.target, sourceKind: 'metadata' as const,
			uri: projects.fileUri(path.join(e.dir, 'Object.xml')),
			metadata: { configurationFile, configurationVersion: 'cfg', targetVersion: 'v', objectFile: path.join(e.dir, 'Object.xml') } };
		const metadata = new sources.TargetSources(e.project, target, provider, () => 7, sources.createConfigurationCache());
		assert.deepEqual(await metadata.dependencies(pair), [
			{ uri: identity.canonicalFileUri(projects.fileUri(configurationFile)), generation: 7, version: 'cfg' },
		]);
	});

	test('Движок разделяет снимок проекта по ссылке и различает объекты с одним ключом', async () => {
		const snapshots: Environment['project'][] = [];
		const reader = rule('reader', { check: ({ project }) => { snapshots.push(project); return []; } });
		const original = e.project;
		await run([reader]);
		await run([reader]);
		e.project = structuredClone(original);
		await run([reader]);
		assert.equal(snapshots.length, 3);
		assert.strictEqual(snapshots[0], snapshots[1]);
		assert.notStrictEqual(snapshots[0], snapshots[2]);
		for (const [snapshot, input] of [[snapshots[0], original], [snapshots[2], e.project]]) {
			assert.notStrictEqual(snapshot, input);
			assert.deepEqual(snapshot, input);
			assert.ok(Object.isFrozen(snapshot.layout));
		}
	});

	for (const kind of ['readQueryTable', 'readMetadataProperties'] as const) {
		test('Host: перекрывающиеся ' + kind + ' разделяют отказ, повтор и точные зависимости', async () => {
			const x = identity.canonicalFileUri(projects.fileUri(await e.write('Catalogs/X.xml', 'X')));
			const y = identity.canonicalFileUri(projects.fileUri(await e.write('Catalogs/Y.xml', 'Y-updated')));
			const req = kind === 'readQueryTable' ? { kind, name: items.split('.'), full: true } as const :
				{ kind, object: 'Catalog.Y' } as const;
			const reads = req.kind === 'readQueryTable' ? { usedQueryReads: [querySourceProjection.queryReadKey(req)] } :
				{ usedMetadataReads: [metadataRequest.metadataRequestKey(req)!] };
			const pair = { ruleId: 'a', definitionRevision: 1, settingsRevision: 'r1', status: 'completed',
				issues: [], sourceVersion: 'v', usedInputs: [], usedRelatedUris: [], ...reads } as const;
			const properties = { status: 'ready', complete: true, object: { sourceKey: e.target.sourceKey,
				targetKey: 'y', name: 'Y', displayName: 'Y', kind: 'Catalog', fullName: 'Catalog.Y', uri: y } } as const;
			for (const code of ['sourceReadFailed', 'dirtySource', 'staleSource']) {
				const gate = deferred<void>();
				const error = new errors.SourceDataError(code, code);
				let calls = 0;
				const read = async (fileVersion: (uri: string) => Promise<string>) => {
					const first = ++calls === 1;
					await gate.promise;
					await fileVersion(first ? x : y);
					if (first) { throw error; }
				};
				const controlled = Object.assign(new BslSourceProvider(), {
					async readQueryTable(_project, _target, parts, fileVersion) {
						await read(fileVersion);
						return readSchema(parts);
					},
					async readMetadataProperties(_project, _target, _object, fileVersion) {
						await read(fileVersion);
						return properties;
					},
				} satisfies Partial<SourceProvider>);
				const source = new sources.TargetSources(e.project, e.target, controlled, uri => uri === y ? 9 : 4, sources.createConfigurationCache());
				const request = (id: string) => source.request(req, token, token, id);
				await assert.rejects(source.dependencies(pair), { code: 'workerFailed' });
				assert.equal(calls, 0);
				const pending = ['a', 'b'].map(id => assert.rejects(request(id), reason => reason === error));
				assert.equal(calls, 1);
				gate.resolve();
				await Promise.all(pending);
				assert.equal(calls, 1);
				if (code === 'staleSource') {
					await assert.rejects(request('c'), reason => reason === error);
					assert.equal(calls, 1);
					continue;
				}
				const expected = req.kind === 'readQueryTable' ? { schema: await readSchema(req.name) } : properties;
				const dependencies = [{ uri: y, version: await versions.persistedVersion(y), generation: 9 }];
				for (const ruleId of ['c', 'd']) {
					assert.deepEqual(await request(ruleId), expected);
					assert.deepEqual(await source.dependencies({ ...pair, ruleId }), dependencies);
					if (kind === 'readMetadataProperties') {
						assert.deepEqual(await source.dependencies({ ...pair, ruleId, usedMetadataReads: [] }), dependencies);
					}
				}
				assert.equal(calls, 2);
			}
		});
	}

	test('API 3: вложенные ветви RU/EN независимо ведут две системы масок', async () => {
		const text = [
			'# If ExternalConnection Or MobileAppServer Then // комментарий',
			'#Если НЕ (Клиент ИЛИ ExternalConnection) Тогда', '#Область Тест', '#КонецОбласти',
			'#ИначеЕсли Клиент Тогда', '#Else', '#КонецЕсли', '#ElsIf CLIENT Then', '#Иначе', '#EndIf',
			'#If Client Or Server And Not Client Then', '#EndIf',
			'#Если Клиент И Неизвестно Тогда', '#Иначе', '#КонецЕсли',
			'#If Client And ( Then', '#Else', '#EndIf',
		].join('\n');
		const result = analyzeBsl({ text, uri: e.target.uri, version: '1' }, token);
		assert.equal(result.status, 'ready');
		assert.equal(lexed, 0);
		const flags = ['externalconnection', 'mobileappserver', 'клиент', 'externalconnection', 'клиент', 'client',
			'client', 'server', 'client', 'клиент', 'неизвестно', 'client'];
		const calls = { full: [] as string[], simple: [] as string[] };
		const make = {
			full: (create: typeof trackers.createBranchTracker) => create(15, name => {
				calls.full.push(name);
				switch (name) {
					case 'client': case 'клиент': return [3, 12];
					case 'server': case 'mobileappserver': return [4, 11];
					case 'externalconnection': return [8, 7];
				}
			}),
			simple: (create: typeof trackers.createBranchTracker) => create(3, name => {
				calls.simple.push(name);
				switch (name) {
					case 'client': case 'клиент': return [1, 2];
					case 'server': case 'mobileappserver': return [2, 1];
				}
			}),
		};
		const expected = [
			[12, 3], [4, 2], [4, 2], [4, 2], [0, 1], [8, 2], [12, 3], [3, 1], [0, 0], [15, 3],
			[7, 3], [15, 3], [3, 1], [15, 3], [15, 3], [15, 3], [15, 3], [15, 3],
		];
		const full = make.full(trackers.createBranchTracker), simple = make.simple(trackers.createBranchTracker);
		assert.deepEqual(result.model.codeTokens.map(token => [full(token), simple(token)]), expected);
		assert.deepEqual(calls, { full: flags, simple: flags });
		assert.equal(lexed, 18);
		const second = analyzeBsl({ text, uri: e.target.uri, version: '2' }, token);
		assert.equal(second.status, 'ready');
		for (const [i, id] of (['full', 'simple'] as const).entries()) {
			assert.deepEqual(second.model.codeTokens.map(make[id](trackers.createBranchTracker)), expected.map(pair => pair[i]));
		}
		assert.deepEqual(calls, { full: flags.concat(flags), simple: flags.concat(flags) });
		assert.equal(lexed, 36);

		const mutable = { ...result.model.codeTokens[0], text: '#If Client Then//первый // второй' };
		const track = make.simple(trackers.createBranchTracker);
		assert.equal(track(mutable), 1);
		mutable.text = '#Else';
		assert.equal(track(mutable), 2);
		assert.equal(lexed, 36);
	});

	for (const format of ['designer', 'edt'] as const) {
		const edt = format === 'edt';
		const descriptor = edt ? 'src/CommonModules/Test/Test.mdo' : 'CommonModules/Test.xml';
		const selectCommon = async () => {
			if (!edt) { return; }
			const configuration = { ...e.project.layout.configuration!, format };
			e.project = { ...e.project, layout: { ...e.project.layout, configuration } };
			const uri = projects.fileUri(await e.write('src/CommonModules/Test/Module.bsl'));
			const result = await provider.enumerate(e.project, { files: [uri] }, token);
			assert.equal(result.targets.length, 1);
			e.target = result.targets[0];
		};

		test('API 3: вид модуля и базовый корень без чтения файлов, ' + format, async () => {
			const config = edt ? 'Configuration' : 'Ext';
			const ext = edt ? '' : 'Ext/';
			const form = edt ? 'Module.bsl' : 'Ext/Form/Module.bsl';
			const root = { ...e.project.layout.configuration!, format };
			const sourceRoot = edt ? path.join(e.dir, 'src') : e.dir;
			const kinds = [
				[`${config}/ManagedApplicationModule.bsl`, 'managedApplication'],
				[`${config}/OrdinaryApplicationModule.bsl`, 'ordinaryApplication'],
				[`${config}/SessionModule.bsl`, 'session'],
				[`CommonForms/Main/${form}`, 'form'], [`Catalogs/C/Forms/Main/${form}`, 'form'],
				[`CommonCommands/Run/${ext}CommandModule.bsl`, 'command'],
				[`Documents/D/Commands/Run/${ext}CommandModule.bsl`, 'command'],
				[`HTTPServices/S/${ext}Module.bsl`, 'service'], [`WebServices/W/${ext}Module.bsl`, 'service'],
				[`Catalogs/C/${ext}ObjectModule.bsl`, 'other'],
			] as const;
			for (const layout of [{ others: [root] }, { extensions: [{ ...root, isExtension: true }] }, {}]) {
				const project = { ...e.project, layout: { ...e.project.layout, configuration: undefined, ...layout } };
				const checkKind = async (relative: string, expected: BslModuleInfo) => {
					const uri = projects.fileUri(path.join(sourceRoot, relative));
					const target = { ...e.target, format, sourceRoot, uri };
					const context = moduleInfo.createModuleInfo(project, target);
					const info = context.moduleInfo();
					assert.ok(Object.isFrozen(info));
					assert.strictEqual(context.moduleInfo(), info);
					assert.deepEqual(info, expected, relative);
					if (info.kind !== 'common') {
						assert.equal(context.commonModuleUri(), undefined);
					}
				};
				await checkKind(`CommonModules/Модуль/${ext}Module.bsl`, { kind: 'common', name: 'Модуль', isBase: 'others' in layout });
				if ('others' in layout) {
					for (const [file, kind] of kinds) { await checkKind(file, { kind }); }
				}
			}
		});

		test('API 3: свойства общего модуля читаются только для потребителей, ' + format, async () => {
			await selectCommon();
			flagsDto = { clientManagedApplication: true, clientOrdinaryApplication: false, server: false, externalConnection: true };
			const uri = identity.canonicalFileUri(projects.fileUri(await e.write(descriptor, 'metadata fixture')));
			for (const count of [0, 1, 2]) {
				const flags: CommonModuleFlags[] = [];
				const infos: BslModuleInfo[] = [];
				flagsReads.length = 0;
				const { pairs } = await run(['test-a', 'test-b'].map((id, index) => rule(id, {
					requires: ['bsl.moduleInfo', 'bsl.readCommonModuleFlags'], check: async ctx => {
						infos.push(ctx.bsl.moduleInfo());
						if (index < count) {
							const value = await ctx.bsl.readCommonModuleFlags();
							assert.ok(value && Object.isFrozen(value));
							flags.push(value);
						}
						return [{ message: id, location: { uri: ctx.target.uri, range: e.issue().location.range } }];
					},
				})));
				assert.deepEqual(pairs.map(pair => pair.status), ['completed', 'completed']);
				assert.deepEqual(infos[0], { kind: 'common', name: 'Test', isBase: true });
				assert.strictEqual(infos[1], infos[0]);
				assert.deepEqual(flagsReads.map(uri => identity.canonicalFileUri(uri)), count ? [uri] : []);
				assert.deepEqual(relatedReads, []);
				const dependency = { uri, version: await versions.persistedVersion(uri), generation: 0 };
				for (const [index, pair] of pairs.entries()) {
					assert.deepEqual(pair.dependencies, index < count ? [dependency] : []);
					if (count === 1) {
						const ticket = issuedTicket(e.store, { ...await e.ticket(1, pair.ruleId), project: e.project, target: e.target,
							sourceVersion: pair.sourceVersion, dependencies: pair.dependencies });
						assert.ok(await e.store.commit(ticket, pair.issues));
					}
				}
				if (count) {
					assert.deepEqual(flags[0], { clientManagedApplication: true, clientOrdinaryApplication: false,
						server: false, externalConnection: true });
				}
				if (count === 2) { assert.strictEqual(flags[1], flags[0]); }
			}
			await e.write(descriptor, 'updated metadata fixture');
			flagsDto = { clientManagedApplication: false, clientOrdinaryApplication: false, server: false, externalConnection: false };
			assert.equal(e.store.invalidateUri(uri).length, 1);
			assert.deepEqual(e.store.getIssues().map(issue => issue.ruleId), ['test-b']);
			const disabled = await run([rule('flags', { requires: ['bsl.readCommonModuleFlags'], check: async ctx => {
				assert.deepEqual(await ctx.bsl.readCommonModuleFlags(), { clientManagedApplication: false,
					clientOrdinaryApplication: false, server: false, externalConnection: false });
				return [];
			} })]);
			assert.equal(disabled.pairs[0].status, 'completed', disabled.pairs[0].error?.message ?? descriptor);
		});

		test('API 3: сохраняет неизвестные флаги общего модуля, ' + format, async () => {
			await selectCommon();
			await e.write(descriptor, 'metadata fixture');
			flagsDto = { server: true };
			const def = rule('flags', { requires: ['bsl.readCommonModuleFlags'], check: async ctx => {
				assert.deepEqual(await ctx.bsl.readCommonModuleFlags(), { server: true });
				return [];
			} });
			assert.equal((await run([def])).pairs[0].status, 'completed');
		});

		test('API 3: отсутствие файла или блока отличается от ошибки чтения, ' + format, async () => {
			await selectCommon();
			const read = rule('flags', { requires: ['bsl.readCommonModuleFlags'], check: async ctx => {
				assert.equal(await ctx.bsl.readCommonModuleFlags(), undefined);
				return [];
			} });
			const uri = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, descriptor)));
			const optional = rule('optional', { requires: ['readRelated'], check: async ctx => {
				assert.equal(await ctx.readRelated(uri, { optional: true }), undefined);
				return [];
			} });
			const absent = await run([read, optional, { ...optional, id: 'copy' }, rule('independent'), rule('required', { check: async ctx => { await ctx.readRelated(uri); return []; } })]);
			assert.deepEqual(absent.pairs.map(pair => pair.status), ['completed', 'completed', 'completed', 'completed', 'error']);
			assert.equal(absent.pairs[4].error?.code, 'sourceReadFailed');
			const absentFile = [{ uri, version: null, generation: 0 }];
			assert.deepEqual(absent.pairs.map(pair => pair.dependencies), [absentFile, absentFile, [], absentFile, []]);
			assert.deepEqual(relatedRequests, []);
			await e.write(descriptor, '<Other><Server>true</Server></Other>');
			const missing = await run([read, { ...read, id: 'second' }]);
			assert.deepEqual(missing.pairs.map(pair => [pair.status, pair.dependencies[0]?.uri]),
				[['completed', uri], ['completed', uri]]);
			assert.deepEqual(relatedReads, []);
			assert.deepEqual(flagsReads.map(uri => identity.canonicalFileUri(uri)), [uri]);
			failRelatedRead = true;
			const { pairs } = await run([read, rule('neighbor')]);
			assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.error?.code]), [['flags', 'sourceReadFailed'], ['neighbor', undefined]]);
		});
	}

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
		const targetSources = new sources.TargetSources(e.project, e.target, provider, () => 0, sources.createConfigurationCache());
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
		test('Резервный decode учитывает отмену и оставляет сверку Store при ' + outcome, async () => {
			const targetSources = new sources.TargetSources(e.project, e.target, provider, () => 0, sources.createConfigurationCache());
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
			const rejected = outcome === 'cancelled' ? assert.rejects(read, { code: outcome }) : read.then(value => {
				assert.deepEqual(value, { kind: 'decodedBslTarget', text: 'A' });
				return assert.rejects(versions.persistedVersion(e.target.uri), { code: 'dirtySource' });
			});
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

	test('Optional ENOENT не даёт права размещать замечание и не скрывает выход за источник', async () => {
		const absent = projects.fileUri(path.join(e.dir, 'Missing.xml'));
		const outside = projects.fileUri(path.join(e.root, 'Missing.xml'));
		const { pairs } = await run([rule('outside', { requires: ['readRelated'], async check(ctx) {
			await ctx.readRelated(outside, { optional: true });
			return [];
		} }), rule('location', { requires: ['readRelated'], async check(ctx) {
			assert.equal(await ctx.readRelated(absent, { optional: true }), undefined);
			return [{ message: 'absent', location: { uri: absent, range: e.issue().location.range } }];
		} })]);
		assert.deepEqual(pairs.map(pair => [pair.status, pair.issues.length, pair.dependencies]), [['error', 0, []], ['error', 0, []]]);
	});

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
		computeLayout = true;
		const models: unknown[] = [];
		const parsed = rule('parse', { check: async ctx => {
			const concurrent = await Promise.all([ctx.bsl.tokens({ filter: { kinds: ['comment'] } }), ctx.bsl.tokens({ filter: { kinds: ['comment'] } })]);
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

	// Count at the syntax boundaries of the real runner; D1 exercises the unmodified main-thread guard.
	test('#111 D3: two consumers share one parse/index and independently register flags, metadata and module dependencies', async () => {
		computeLayout = true;
		const refs = ['bsp-single-read-in-loop', 'independent-consumer'].map(id => ({kind: 'builtin' as const, id, definitionRevision: 1, settings: effective}));
		const script: RuleDefinition = require(fixturePath('../../../user-rules/bsp-single-read-in-loop.js'));
		const uri = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, 'CommonModules/Common/Ext/Module.bsl')));
		const provider = {sourceKey: e.target.sourceKey, targetKey: 'CommonModule.Common', kind: 'CommonModule', name: 'Common',
			displayName: 'Common', fullName: 'CommonModule.Common', uri: vscode.Uri.file(path.join(e.dir, 'CommonModules/Common.xml')).toString()};
		const text = ['Procedure Run(Rows)', 'For Each Row In Rows Do',
			...Array.from({length: 100}, () => '    Value = Common.ObjectAttributeValue(Row, "Code");'), 'EndDo;', 'EndProcedure'].join('\n');
		const single = 'Function ObjectAttributeValue(Ref, Name) Export\nEndFunction';
		const batch = '\nFunction ObjectsAttributeValue(Refs, Name) Export\nEndFunction';
		const flags = {clientManagedApplication: false, clientOrdinaryApplication: false, externalConnection: false, server: true};
		const data = {project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: 'v1', prefetched: {}};
		async function inspect(providerText: string, available: boolean, cancelAt?: 'flags' | 'related') {
			const cancel = new vscode.CancellationTokenSource(), reads: string[] = [];
			try {
				const pairs = await targetRunner.runTarget(data, refs, ref => ({...script, id: ref.id}), token,
					id => id === refs[0].id ? cancel.token : token, async (_id, req) => {
						reads.push(req.kind);
						switch (req.kind) {
							case 'readTarget': return {kind: 'bsl', uri: e.target.uri, version: 'v1', text};
							case 'readCommonModuleFlags':
								if (cancelAt === 'flags' && _id === refs[0].id) {
									cancel.cancel(); throw new errors.SourceDataError('cancelled','A cancelled');
								}
								return {flags, uris: []};
							case 'readMetadataProperties':
								assert.equal(String(req.object).toLowerCase(), 'commonmodule.common');
								return {status: 'ready', complete: true, object: provider, properties: {commonModule: {
									...flags, server: available, serverCall: false, clientOrdinaryApplication: true, externalConnection: true, global: false,
								}}};
							case 'resolveLocations': return req.uris.map(ref => [ref, identity.canonicalFileUri(ref)] as [string,string]);
							case 'readRelated':
								assert.equal(req.uri, uri);
								if (cancelAt === 'related' && _id === refs[0].id) {
									cancel.cancel(); throw new errors.SourceDataError('cancelled','A cancelled');
								}
								return {uri, text: providerText, version: available && providerText === single + batch ? 'p1' : 'p2'};
							default: return assert.fail('Unexpected '+req.kind);
						}
					});
				return {pairs, reads};
			} finally { cancel.dispose(); }
		}
		const both = await inspect(single + batch, true);
		assert.deepEqual(both.pairs.map(p => p.error), [undefined, undefined]);
		assert.deepEqual(both.pairs.map(p => p.issues.length), [100, 100]);
		for (const p of both.pairs) {
			assert.deepEqual(p.usedInputs, ['target']); assert.deepEqual(p.usedRelatedUris, [uri]);
			assert.equal(p.usedCommonModuleFlags, true); assert.equal(p.usedMetadataReads?.length, 1);
		}
		assert.deepEqual(both.pairs[0].usedMetadataReads, both.pairs[1].usedMetadataReads);
		for (const key of ['readMetadataProperties', 'readCommonModuleFlags', 'readTarget', 'readRelated']) {
			assert.equal(both.reads.filter(k => k === key).length, 1, key);
		}
		assert.deepEqual([analyses, callBuilds, exportBuilds, queryAnalyses, semanticAnalyses], [2, 1, 1, 0, 0]);
		for (const other of [await inspect(single, true), await inspect(single + batch, false)]) {
			assert.deepEqual(other.pairs.map(p => [p.status,p.issues.length]), [['completed',0],['completed',0]]);
		}
		for (const cancelAt of ['flags','related'] as const) {
			const partial = await inspect(single + batch, true, cancelAt);
			assert.deepEqual(partial.pairs.map(p => [p.status,p.issues.length]), [['cancelled',0],['completed',100]]);
		}
	});

	test('#111 D3: a qualified self-call in a common module reuses that target’s parse and declaration index', async () => {
		computeLayout = true;
		const caller = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, 'CommonModules', 'Common', 'Ext', 'Module.bsl')));
		const target = { ...e.target, uri: caller }, sourceVersion = 'v1';
		const script: RuleDefinition = require(fixturePath('../../../user-rules/bsp-single-read-in-loop.js'));
		const text = ['Procedure Run(Rows)', 'For Each Row In Rows Do', 'Result = Common.ObjectAttributeValue(Row, "Code");',
			'EndDo;', 'EndProcedure', 'Function ObjectAttributeValue(Ref, Name) Export', 'EndFunction',
			'Function ObjectsAttributeValue(Refs, Name) Export', 'EndFunction'].join('\n');
		const flags = {server:true, clientManagedApplication:false, clientOrdinaryApplication:false, externalConnection:false};
		const [pair] = await targetRunner.runTarget({project:e.project,target,targetUri:caller,sourceVersion,prefetched:{}},
			[{kind:'builtin',id:script.id,definitionRevision:1,settings:effective}], () => script, token, () => token, async (_id,req) => {
				switch (req.kind) {
					case 'readTarget': return {kind:'bsl',uri:caller,version:sourceVersion,text};
					case 'readCommonModuleFlags': return {flags,uris:[]};
					case 'readMetadataProperties': return {status:'ready',complete:true,
						object:{sourceKey:target.sourceKey,targetKey:'CommonModule.Common',kind:'CommonModule',name:'Common',displayName:'Common',
							fullName:'CommonModule.Common',uri:vscode.Uri.file(path.join(e.dir,'CommonModules','Common.xml')).toString()},
						properties:{commonModule:{...flags,global:false,serverCall:false}}};
					case 'resolveLocations': return req.uris.map(uri => [uri, identity.canonicalFileUri(uri)] as [string,string]);
					default: return assert.fail('A call to the same saved module cannot need '+req.kind);
				}
			});
		assert.equal(pair.status,'completed',JSON.stringify(pair.error)); assert.equal(pair.issues.length,1);
		assert.deepEqual([analyses,callBuilds,exportBuilds],[1,1,0]);
		assert.deepEqual(pair.usedInputs,['target']); assert.deepEqual(pair.usedRelatedUris,[]);
		assert.equal(pair.usedCommonModuleFlags,true); assert.equal(pair.usedMetadataReads?.length,1);
	});

	async function checkSnapshot(text: string, ids: readonly string[], check: (ctx: RuleContext, id: string) => Promise<void>,
		version = '1') {
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: version, prefetched: {} };
		const refs = ids.map(id => ({ id, definitionRevision: 1, settings: effective }));
		const reads: string[] = [];
		const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { async check(ctx) {
			await check(ctx, id);
			return [];
		} }), token, () => token, async (_, request) => {
			reads.push(request.kind);
			assert.equal(request.kind, 'readTarget');
			return { kind: 'bsl', uri: data.targetUri, version, text };
		});
		assert.deepEqual(reads, ['readTarget']);
		assert.deepEqual(pairs.map(pair => [pair.status, pair.usedInputs, pair.usedQueryReads ?? []]),
			refs.map(() => ['completed', ['target'], []]), JSON.stringify(pairs));
	}

	test('#126: базовые тела на Host и независимый скрипт с полным и узким отбором', async () => {
		const text = ['Процедура П()', 'Если А Тогда Действие(); Иначе Б(); КонецЕсли;',
			'Если А Тогда', 'Иначе', 'КонецЕсли;', 'Если А Тогда', 'Иначе', 'Б();', 'КонецЕсли;', 'КонецПроцедуры'].join('\n');
		const script: RuleDefinition = require(fixturePath('codeStyle', 'inline-else.cjs'));
		const shared: unknown[] = [];
		await checkSnapshot(text, ['all', 'else'], async (ctx, id) => {
			const { tokens, bodies } = ctx.bsl;
			const [lexical, full, selected] = await Promise.all([tokens(), bodies(), bodies({ filter: { kinds: ['else'] } })]);
			assert.equal(lexical.status, 'ready');
			assert.equal(full.status, 'ready');
			assert.equal(selected.status, 'ready');
			assert.strictEqual(full, await bodies({}));
			assert.deepEqual(selected.records.map(r => [r.bodyId, r.body.inlineStart, r.spacing?.nonBlankLines]),
				[[2, true, undefined], [4, false, undefined], [6, false, 1]]);
			for (const row of selected.records) {
				assert.strictEqual(row, full.records[row.bodyId]);
				assert.strictEqual(row.parent, full.records[0].body);
				assert.strictEqual(row.firstBranch, full.records[row.bodyId - 1].body);
				assert.strictEqual(lexical.codeTokens[row.body.headerStart.codeIndex!], row.body.headerStart);
			}
			const refs = [full, selected, selected.records[0].body, selected.records[0].firstBranch];
			if (id === 'all') { shared.push(...refs); }
			else { refs.forEach((ref, i) => assert.strictEqual(ref, shared[i])); }
			const issues = await script.check({ ...ctx, settings: { ...ctx.settings, options: { onlyElse: id === 'else' } } });
			assert.ok(Array.isArray(issues));
			assert.deepEqual(issues.map(issue => [issue.location.uri, issue.location.range.start.line, rangeText(text, issue.location.range)]),
				[[e.target.uri, 1, 'Иначе']]);
		});
		assert.deepEqual([analyses, callBuilds, syntaxBuilds, scopeBuilds, queryAnalyses], [1, 0, 0, 0, 0]);
	});

	test('#126: синтаксис всего модуля, маски скрипта, аргументы разных арностей и пропуски', async () => {
		computeLayout = true;
		const text = ['#Если ВебКлиент Тогда', 'А = Новый МойКласс;', '#КонецЕсли', '#Если ТонкийКлиент Тогда',
			'А = Новый МойКласс;', '#КонецЕсли', 'Init();', 'Функция П()', 'Возврат (Ф());', 'КонецФункции',
			'Function Run()', 'One("A"); Two("B", , "C");', 'Return (Lib.Wrap(F()));', 'EndFunction'].join('\n');
		const script: RuleDefinition = require(fixturePath('codeStyle', 'client-mask.cjs'));
		await checkSnapshot(text, ['web', 'thin'], async (ctx, id) => {
			const { tokens, bodies, callSites, calls } = ctx.bsl;
			const syntax = await callSites();
			const lexical = await tokens();
			const methods = await bodies();
			assert.equal(syntax.status, 'ready');
			assert.equal(lexical.status, 'ready');
			assert.equal(methods.status, 'ready');
			const web = ctx.bsl.createBranchTracker(3, flag => flag === 'вебклиент' ? [1, 2] : [2, 1]);
			const reverse = ctx.bsl.createBranchTracker(3, flag => flag === 'вебклиент' ? [2, 1] : [1, 2]);
			const narrow = await tokens({ filter: { kinds: ['preprocessor'] } });
			assert.equal(narrow.status, 'ready');
			const directives = narrow.codeTokens;
			assert.deepEqual(directives.map(t => t.codeIndex), [0, 6, 7, 13]);
			for (const t of directives) { assert.strictEqual(t, lexical.codeTokens[t.codeIndex!]); }
			assert.deepEqual(directives.map(t => [web(t), reverse(t)]), [[1,2],[3,3],[2,1],[3,3]]);
			assert.deepEqual(syntax.records.map(r => r.calleeName), ['МойКласс', 'МойКласс', 'Init', 'Ф', 'One', 'Two', 'Wrap', 'F']);
			assert.equal(syntax.records[6].receiverName, 'Lib');
			assert.strictEqual(methods.records[0].body.headerStart, lexical.codeTokens[methods.records[0].body.headerStart.codeIndex!]);
			for (const row of syntax.records) {
				assert.strictEqual(lexical.codeTokens[row.index], row.callee);
				assert.equal(row.index, row.callee.codeIndex);
			}
			const subset = await callSites({ filter: { calleeNames: ['Wrap', 'мойкласс', 'МойКласс'] } });
			assert.equal(subset.status, 'ready');
			assert.equal(subset.records.length, 3);
			const local = await calls({ resolve:'none' });
			assert.equal(local.status, 'ready');
			assert.deepEqual(local.records.map(row => row.calleeName), ['Ф', 'One', 'Two', 'Wrap', 'F']);
			[0, 1, 6].forEach((index, i) => assert.strictEqual(subset.records[i], syntax.records[index]));
			const issues = await script.check({ ...ctx, settings: { ...ctx.settings, options: { thin: id === 'thin' } } });
			assert.ok(Array.isArray(issues));
			assert.deepEqual(issues.map(issue => [issue.location.uri, issue.location.range.start.line, rangeText(text, issue.location.range)]),
				[[e.target.uri, id === 'thin' ? 4 : 1, 'МойКласс']]);
			const request = { resolve:'none', filter: { calleeNames: ['Two','One'] } } as const;
			const [all, specific, empty, absent] = await Promise.all([calls({ ...request, argumentIndexes: 'all' }),
				calls({ ...request, argumentIndexes: [0] }), calls({ ...request, argumentIndexes: [] }), calls(request)]);
			assert.equal(all.status, 'ready');
			assert.equal(specific.status, 'ready');
			assert.equal(empty.status, 'ready');
			assert.equal(absent.status, 'ready');
			assert.deepEqual(all.records.map(r => [r.calleeName, r.argumentCount, r.arguments?.map(a =>
				[a.index, a.literalString, rangeText(text, a.range)])]), [['One', 1, [[0, 'A', '"A"']]], ['Two', 3, [[0, 'B', '"B"'], [2, 'C', '"C"']]]]);
			assert.deepEqual(empty.records.map(r => r.arguments), [[], []]);
			assert.deepEqual(absent.records.map(r => Object.hasOwn(r, 'arguments')), [false, false]);
			for (const [i, row] of all.records.entries()) {
				assert.strictEqual(row.arguments![0], specific.records[i].arguments![0]);
				assert.strictEqual(row.callee, syntax.records[i + 4].callee);
			}
		});
		assert.deepEqual([analyses, syntaxBuilds, callBuilds, queryAnalyses], [1, 1, 1, 0]);
	});

	test('#126: прямые вызовы с Flow и без него учитывают и получателя, и вызывающий метод', async () => {
		computeLayout = true;
		const text = ['&AtClient', 'Procedure One()', 'Lib.F(); Other.F();', 'EndProcedure',
			'&AtClient', 'Procedure Two()', 'Lib.F();', 'EndProcedure'].join('\n');
		await checkSnapshot(text, ['filters'], async ({ bsl }) => {
			const request = { resolve: 'direct', filter: { receiverNames: ['lib'], callerMethods: ['one'] } } as const;
			for (const selection of [request, { ...request, flow: {} }]) {
				const result = await bsl.calls(selection);
				assert.equal(result.status, 'ready');
				assert.deepEqual(result.records.map(r => r.location.range.start), [{ line: 2, character: 4 }]);
			}
		});
	});

	test('#126: форма с пустым отбором не читает модуль, отбор без совпадений возвращает версию модуля', async () => {
		computeLayout = true;
		const uri = projects.fileUri(path.join(e.dir, 'Form.xml')), moduleUri = projects.fileUri(path.join(e.dir, 'Module.bsl'));
		const target = { ...e.target, sourceKind: 'form' as const, uri, form: { own: true, descriptorUri: uri, moduleUri } };
		const data = { project:e.project, target, targetUri:uri, sourceVersion:'form-v1', prefetched:{} };
		const refs = ['empty','unmatched','paths'].map(id => ({ id, definitionRevision:1, settings:effective }));
		const reads: string[] = [];
		const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { async check(ctx) {
			const empty = id === 'empty';
			if (id!=='paths') {
				const result = await ctx.bsl.calls({ resolve:'direct', flow:{}, filter:{ calleeNames:empty ? [] : ['Missing'] } });
				assert.deepEqual(result, { status:'ready', complete:true, records:[], providers:[],
					uri:empty ? uri : moduleUri, sourceVersion:empty ? 'form-v1' : 'module-v2' });
			}
			const paths=await ctx.bsl.flow({section:'pathAssignments',filter:{memberNames:empty?[]:['Missing']}});
			assert.deepEqual(paths,{status:'ready',section:'pathAssignments',complete:true,records:[],
				...(!empty && {uri:moduleUri,sourceVersion:'module-v2'})});
			return [];
		} }), token, () => token, async (id, request) => {
			if (request.kind === 'resolveLocations') { return request.uris.map(u => [u,u] as [string,string]); }
			assert.equal(request.kind, 'readRelated');
			reads.push(id);
			assert.equal(request.uri, moduleUri);
			return { uri:moduleUri, version:'module-v2', text:'Procedure Run()\nAction();\nEndProcedure' };
		});
		assert.deepEqual(reads, ['unmatched']);
		assert.deepEqual(pairs.map(p => [p.status, p.usedInputs, p.usedRelatedUris]),
			[['completed', [], []], ['completed', [], [moduleUri]], ['completed', [], [moduleUri]]], JSON.stringify(pairs));
	});

	test('#111 A2: actual Host rejects work without I/O, invalid selections and unsupported source cannot execute', async () => {
		const refs = (['module','builtin'] as const).map(kind => ({kind,id:kind,definitionRevision:1,settings:effective}));
		const data = {project:e.project,target:e.target,targetUri:e.target.uri,sourceVersion:'v1',prefetched:{}};
		const noRead = async (): Promise<never> => assert.fail('worker-only guard must precede reading');
		const pairs = await targetRunner.runTarget(data,refs,r => rule(r.id,{check:async ctx => {
			const result = await ctx.bsl.calls({resolve:'none'});
			assert.deepEqual(await ctx.bsl.calls({resolve:'direct',flow:{}}), {status:'skipped',reason:'worker-required'});
			assert.deepEqual(await ctx.bsl.callSites({filter:{calleeNames:['Test']}}),
				{status:'skipped', reason:'worker-required'});
			assert.deepEqual(await ctx.bsl.memberAccesses(),
				{status:'skipped', reason:'worker-required'});
			assert.deepEqual(result,{status:'skipped',reason:'worker-required'}); assert.ok(Object.isFrozen(result));
			return [];
		}}),token,() => token,noRead);
		assert.deepEqual(pairs.map(p => [p.error,p.usedInputs]),[[undefined,[]],[undefined,[]]]);
		const others = await targetRunner.runTarget({...data,target:{...e.target,sourceKind:'metadata'}},refs,
			r => rule(r.id,{check:async ctx => {
				await ctx.bsl.calls(r.id === 'module' ? {resolve:'direct',flow:{}} : {resolve:'direct'});
				return [];
			}}),token,() => token,noRead);
		assert.deepEqual(others.map(p => [p.error?.code, p.usedInputs]), refs.map(() => ['unsupportedSource', []]));
		computeLayout = true;
		for (const bad of [{resolve:'none', providerExports:[]}, {resolve:'direct',filter:{typo:[]}},
			{resolve:'none',flow:{}}, {resolve:'none',filter:{transfers:[]}}, {resolve:'none',filter:{calleeKinds:[]}},
			{resolve:'syntax',filter:{}}, {resolve:'syntax',filter:{calleeNames:[1]}},
			{resolve:'syntax',filter:{calleeNames:[]},argumentIndexes:[0]}]) {
			const [rejected] = await targetRunner.runTarget(data,refs.slice(1),r => rule(r.id,{check:async ctx => {
				await ctx.bsl.calls(bad as never); return [];
			}}),token,() => token,noRead);
			assert.equal(rejected.error?.code,'ruleCheckFailed');
			assert.doesNotMatch(rejected.error.message,/guard must precede/);
			assert.deepEqual(rejected.usedInputs, []);
		}
		const [form] = await targetRunner.runTarget({ ...data, target: { ...e.target, sourceKind: 'form' } },
			refs.slice(0, 1), r => rule(r.id, { check: async ctx => {
				for (const selection of [{resolve:'direct'}, {resolve:'direct',flow:{}}] as const) {
					assert.deepEqual(await ctx.bsl.calls(selection), {status:'skipped', reason:'not-applicable'});
				}
				assert.deepEqual(await ctx.bsl.callSites({ filter: { calleeNames: ['X'] } }),
					{ status: 'skipped', reason: 'not-applicable' });
				assert.deepEqual(await ctx.bsl.memberAccesses(),
					{ status: 'skipped', reason: 'not-applicable' });
				return [];
			} }), token, () => token, noRead);
		assert.deepEqual([form.status, form.usedInputs], ['completed', []]);
		for (const invalid of [{ section: 'memberAccesses', kinds: [] },
			{ section: 'calls', calls: { resolve: 'syntax', filter: { calleeNames: ['X'] } } }]) {
			assert.throws(() => flowSelection.normalizeBslFlowSelection(invalid), /Недопустимый отбор/);
		}
		assert.throws(() => selection.normalizeFormSelection({ select: [{ section: 'callArguments', filter: { resolve: 'syntax' } }] }),
			/Недопустимый отбор/);
		const [empty] = await targetRunner.runTarget(data,refs.slice(1),r => rule(r.id,{check:async ctx => {
			assert.deepEqual(await ctx.bsl.callSites({filter:{calleeNames:[]}}),
				{status:'ready', records:[]});
			const result = await ctx.bsl.calls({resolve:'direct',filter:{calleeNames:[]}});
			assert.deepEqual(result,{status:'ready',complete:true,records:[],providers:[]}); return [];
		}}),token,() => token,noRead);
		assert.equal(empty.status,'completed',JSON.stringify(empty.error));
		assert.deepEqual(empty.usedInputs, []);
		assert.equal(analyses,0);
	});

	test('#104: именование и пересечение отборов сохраняют ID тел с вложенным условием', async () => {
		computeLayout = true;
		const text = [
			'#Область СлужебныеПроцедурыИФункции // helper',
			'Процедура ЗагрузкаОстатков()', 'If A Then Work(); EndIf;', 'КонецПроцедуры',
			'#Region Details', 'Procedure ЗаполнениеДокумента()', 'EndProcedure',
			'#Region Interface', 'Procedure ПрограммныйМетод()', 'EndProcedure', '#EndRegion',
			'Procedure Экспортная() Export', 'EndProcedure', '#EndRegion', '#КонецОбласти // helper',
			'#Region InternalProceduresAndFunctions', 'Function Проверка()', 'EndFunction', '#EndRegion',
			'#Область Internal', 'Процедура Служебная()', 'КонецПроцедуры', '#КонецОбласти',
			'Procedure ВнеОбласти()', 'EndProcedure',
		].join('\n');
		await checkSnapshot(text, ['names'], async ({ bsl }) => {
			const include = { naming: true } as const;
			const selected = await bsl.bodies({ include, filter: {
				kinds: ['procedure', 'procedure'], regions: ['private'], exported: false,
			} });
			const full = await bsl.bodies({ include });
			assert.equal(selected.status, 'ready');
			assert.equal(full.status, 'ready');
			assert.deepEqual(full.records.map(({ body, exported }) => [
				body.kind, 'name' in body ? body.name.text : undefined, exported,
			]), [
				['procedure', 'ЗагрузкаОстатков', false], ['if', undefined, undefined],
				['procedure', 'ЗаполнениеДокумента', false], ['procedure', 'ПрограммныйМетод', false],
				['procedure', 'Экспортная', true], ['function', 'Проверка', false],
				['procedure', 'Служебная', false], ['procedure', 'ВнеОбласти', false],
			]);
			assert.deepEqual(selected.records.map(row => {
				const { bodyId, body, naming } = row;
				assert.strictEqual(row, full.records[bodyId]);
				assert.ok(body.kind === 'procedure');
				return [bodyId, body.name.text, naming?.firstWord];
			}), [[0, 'ЗагрузкаОстатков', 'Загрузка'], [2, 'ЗаполнениеДокумента', 'Заполнение']]);
			const first = selected.records[0].body;
			assert.ok(first.kind === 'procedure');
			assert.deepEqual(first.name.range, { start: { line: 1, character: 10 }, end: { line: 1, character: 26 } });
		});
	});

	test('#124: лёгкая разметка не строит Flow, комментарии делятся между двумя секциями', async () => {
		computeLayout = true;
		let comments = 0, builds = 0, layouts = 0, names = 0;
		let commentToken: unknown;
		namingBoundary = await loadSubject('ruleApi/targetNamingAnalysis.ts', {
			'node:worker_threads': { isMainThread: false }, '../analysis/morphology/analyzeWords': {},
			'../analysis/bsl/assignmentFacts': assignmentFacts, '../core/freezeSnapshot': versions,
			'../analysis/bsl/methodDeclarations': {
				collectMethodFacts: (...args: Parameters<typeof methodDeclarations.collectMethodFacts>) => {
					names++;
					return methodDeclarations.collectMethodFacts(...args);
				},
			},
		});
		layoutBoundary = await loadSubject('ruleApi/targetBslLayout.ts', {
			...layoutModules, '../analysis/sdbl/syntax/querySyntaxFacts': syntaxFacts,
			'../analysis/bsl/methodLayout': { ...methodLayout, commentPositions: (...args: Parameters<typeof methodLayout.commentPositions>) => {
				comments++;
				commentToken = args[0][0];
				return methodLayout.commentPositions(...args);
			}, methodLayout: (...args: Parameters<typeof methodLayout.methodLayout>) => {
				layouts++;
				return methodLayout.methodLayout(...args);
			} },
			'../analysis/bsl/statementLayout': { ...statements, buildStatementLayout: (...args: Parameters<typeof statements.buildStatementLayout>) => {
				builds++; return statements.buildStatementLayout(...args);
			} },
		});
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: 'v', prefetched: {} };
		const sections = ['bodySpacing', 'alignment', 'methods', 'comments', 'blocks', 'statements'] as const;
		const refs = sections.map(id => ({ id, definitionRevision: 1, settings: effective }));
		const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { check: async ctx => {
			const result = id === 'bodySpacing' ? await ctx.bsl.bodies({ filter: { hasSpacing: true } }) :
				id === 'methods' ? await ctx.bsl.bodies({ include: { layout: true } }) :
				id === 'comments' ? await ctx.bsl.tokens({ filter: { kinds: ['comment'] } }) :
					await ctx.bsl[id]();
			assert.equal(result.status, 'ready');
			assert.equal(result.sourceVersion, 'v');
			assert.equal(builds, Number(id === 'blocks' || id === 'statements'));
			assert.equal(comments, Number(id !== 'bodySpacing' && id !== 'alignment'));
			assert.equal(('records' in result ? result.records : result.tokens).length, id === 'blocks' ? 0 : 1);
			if ('tokens' in result) { assert.strictEqual(result.tokens[0], commentToken); }
			if (id === 'methods') {
				const [naming, both] = await Promise.all([ctx.bsl.bodies({include:{naming:true}}),
					ctx.bsl.bodies({include:{naming:true,layout:true}})]);
				assert.ok('records' in result && 'layout' in result.records[0]);
				assert.equal(naming.status, 'ready');
				assert.equal(both.status, 'ready');
				const row = both.records[0];
				assert.equal(row.bodyId, 0);
				assert.ok(row.layout && row.naming);
				assert.strictEqual(row.body, naming.records[0].body);
				assert.strictEqual(row.body, result.records[0].body);
				assert.strictEqual(row.layout, result.records[0].layout);
				assert.strictEqual(row.naming, naming.records[0].naming);
				assert.equal(naming.records[0].layout, undefined);
				assert.equal(result.records[0].naming, undefined);
			}
			return [];
		} }), token, () => token, async () => ({ kind: 'bsl', uri: e.target.uri, version: 'v',
			text: '// Description\nProcedure Run()\nO.A = 1;\nEndProcedure' }));
		assert.deepEqual(pairs.map(pair => [pair.status, pair.usedInputs]), refs.map(() => ['completed', ['target']]));
		assert.deepEqual([names, layouts], [1, 1]);
		assert.deepEqual([analyses, comments, builds, scopeBuilds, localBuilds, callBuilds, syntaxBuilds, queryAnalyses],
			[1, 1, 1, 0, 0, 0, 0, 0]);
	});

	test('#126: пустой и отброшенный методы, диапазон оператора и неоднозначная область', async () => {
		computeLayout = true;
		const text = ['#Region', 'Procedure Empty()', 'EndProcedure', 'Procedure Invalid()', 'A() B();', 'EndProcedure',
			'Procedure Run()', 'If Flag Then', 'A = F(', '1)', 'Else', 'B();', 'EndIf;', 'EndProcedure', '#EndRegion'].join('\n');
		await checkSnapshot(text, ['statements'], async ({ bsl }) => {
			const [steps, bodies, tokens, filtered] = await Promise.all([bsl.statements(), bsl.bodies({include:{layout:true,naming:true}}),
				bsl.tokens(), bsl.bodies({filter:{regions:['private']}})]);
			assert.equal(steps.status, 'ready');
			assert.equal(bodies.status, 'ready');
			assert.equal(tokens.status, 'ready');
			assert.deepEqual(bodies.namingStatus, { status:'skipped', reason:'ambiguous-structure' });
			assert.deepEqual(filtered, bodies.namingStatus);
			assert.ok(bodies.records[0].layout);
			assert.equal(bodies.records[0].naming, undefined);
			assert.deepEqual(steps.methods.map(m => [m.bodyId, m.valid]), [[0,true], [1,false], [2,true]]);
			assert.deepEqual(steps.records.map(row => [row.bodyId, rangeText(text, row.range)]), [[3,'A = F(\n1)'], [4,'B()']]);
			const [row] = steps.records;
			assert.strictEqual(row.body, bodies.records[3].body);
			assert.equal(row.methodKey, steps.methods[2].methodKey);
			assert.deepEqual(tokens.codeTokens.slice(row.from, row.end).map(t => t.text), ['A', '=', 'F', '(', '1', ')']);
			assert.deepEqual([row.ordinal, row.segment], [0, 0]);
		});
		assert.deepEqual([analyses, queryAnalyses, callBuilds, scopeBuilds], [1, 0, 0, 0]);
	});

	test('#126: порядок уничтожений, исходные индексы и общий синтаксис при отборе с оформлением', async () => {
		computeLayout = true;
		let builds = 0;
		layoutBoundary = await loadSubject('ruleApi/targetBslLayout.ts', {
			...layoutModules, '../analysis/bsl/statementLayout': { ...statements,
				buildStatementLayout: (...args: Parameters<typeof statements.buildStatementLayout>) => {
					builds++;
					return statements.buildStatementLayout(...args);
				} },
		});
		const text = ['Q = "SELECT 2";', 'Процедура П()', 'Ошибка = "SELECT (";',
			'Запрос.Текст = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ_Список;', '|УНИЧТОЖИТЬ ВТ_Список;',
			'|УНИЧТОЖИТЬ ВТ_Список";', 'КонецПроцедуры'].join('\n');
		let previous: unknown[] = [];
		for (const version of ['1', '2']) {
			let current: unknown[] = [];
			await checkSnapshot(text, ['first', 'next'], async ({ sdbl }, id) => {
				const all = await sdbl.packages();
				const destroy = await sdbl.packages({ filter: { instructionKinds: ['destroy'] } });
				const empty = await sdbl.packages({ filter: { instructionKinds: [] } });
				assert.equal(all.status, 'ready');
				assert.equal(destroy.status, 'ready');
				assert.equal(empty.status, 'ready');
				assert.equal(all.skippedPackages.length, 1);
				assert.equal(all.skippedPackages[0].range.start.line, 2);
				assert.deepEqual(empty.packages.map(p => [p.packageIndex, p.instructions.length]), [[0, 0], [1, 0]]);
				const rows = all.packages[1].instructions;
				assert.deepEqual(rows.map(i => [i.kind, i.instructionIndex]), [['select',0],['destroy',1],['destroy',2]]);
				assert.deepEqual(destroy.packages.map(p => p.instructions.length), [0,2]);
				for (const [i, operation] of destroy.packages[1].instructions.entries()) {
					assert.strictEqual(operation, rows[i + 1]);
					assert.equal(operation.kind, 'destroy');
					assert.deepEqual([operation.name.range.start.line, rangeText(text, operation.name.range)], [i + 4, 'ВТ_Список']);
				}
				assert.equal(builds, Number(version) - Number(id === 'first'));
				const query = () => sdbl.packages({ filter: { hasLayout:true }, include: { layout:true, summary:true } });
				const [layout, repeat, facts] = await Promise.all([query(), query(),
					sdbl.packages({ filter:{hasLayout:true}, include:{semantics:{facts:[]}} })]);
				assert.strictEqual(layout, repeat);
				assert.equal(layout.status, 'ready');
				assert.equal(facts.status, 'ready');
				assert.deepEqual(layout.packages.map(p => p.packageIndex), [1]);
				assert.equal(layout.packages[0].layout.statementAnchor.start.line, 3);
				assert.deepEqual(layout.packages[0].summary.tempTableNames.map(name => name.text), ['ВТ_Список']);
				assert.deepEqual(facts.packages.map(p => p.packageIndex), [1]);
				const [select] = rows;
				assert.equal(select.kind, 'select');
				assert.strictEqual(facts.packages[0].semantics.scopes[0].branch, select.first);
				assert.strictEqual(layout.packages[0].instructions[2], rows[2]);
				const refs = [layout, select, select.first.fields[0].expression, rows[2]];
				if (id === 'first') {
					previous.forEach((ref, i) => assert.notStrictEqual(ref, refs[i]));
					current = refs;
				} else { current.forEach((ref, i) => assert.strictEqual(ref, refs[i])); }
			}, version);
			previous = current;
		}
		assert.deepEqual([analyses, queryAnalyses, semanticAnalyses, builds], [2, 2, 2, 2]);
	});

	test('#126: адресная семантика пакета регистрирует чтения на попадании в кэш', async () => {
		const text = queryModule('ВЫБРАТЬ Н.Код ИЗ ' + items + ' КАК Н');
		const uri = e.target.uri;
		const data = { project:e.project, target:e.target, targetUri:uri, sourceVersion:'1', prefetched:{} };
		const refs = ['first','next'].map(id => ({ id, definitionRevision:1, settings:effective }));
		const reads: string[] = [];
		let first: unknown;
		const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { async check({ sdbl }) {
			const result = await sdbl.packages({ include: { semantics: { facts:['nameProblems'] } } });
			assert.equal(result.status, 'ready');
			assert.equal(result.metadataMode, 'query-tables');
			assert.equal(result.nameResolutionVersion, 1);
			const facts = result.packages[0].semantics;
			assert.deepEqual(facts.nameProblems, []);
			assert.ok(!('selects' in facts) && !('memberAccesses' in facts) && !('expressionBindings' in facts));
			if (id === 'first') { first = result; }
			else { assert.strictEqual(result, first); }
			return [];
		} }), token, () => token, scalarFixture(async (id, request) => {
			reads.push(id + ':' + request.kind);
			if (request.kind === 'readTarget') { return { kind:'bsl', uri, version:'1', text }; }
			assert.equal(request.kind, 'readQueryTable');
			assert.equal(request.full, undefined);
			return { schema: await readSchema(request.name) };
		}));
		const key = querySourceProjection.queryReadKey({ kind:'readQueryTable', name:items.split('.') });
		assert.deepEqual(pairs.map(p => [p.status, p.usedQueryReads]), refs.map(() => ['completed', [key]]), JSON.stringify(pairs));
		assert.deepEqual(reads, ['first:readTarget','first:readQueryTable']);
		assert.deepEqual([analyses, queryAnalyses, semanticAnalyses], [1, 1, 1]);
	});

	test('#124: два потребителя memberAccesses видят вход владельца, запрос в строке не разбирается', async () => {
		computeLayout = true;
		const uri = projects.fileUri(path.join(e.dir, 'Catalogs/Goods/Ext/ObjectModule.bsl'));
		const target = { ...e.target, uri };
		const data = { project: e.project, target, targetUri: uri, sourceVersion: 'v', prefetched: {} };
		const refs = ['a', 'b'].map(id => ({ id, definitionRevision: 1, settings: effective }));
		const reads: string[] = [];
		const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { check: async ctx => {
			const result = await ctx.bsl.memberAccesses();
			assert.equal(result.status, 'ready');
			assert.deepEqual([result.uri, result.sourceVersion, result.records, result.incomplete], [uri, 'v', [], []]);
			assert.ok(Object.isFrozen(result.incomplete));
			return [];
		} }), token, () => token, async (id, request) => {
			reads.push(id + ':' + request.kind);
			if (request.kind === 'readTarget') { return { kind: 'bsl', uri, version: 'v', text: 'Q.Text = "SELECT X FROM T";' }; }
			assert.equal(request.kind, 'readMetadataOwner');
			return { status: 'skipped', reason: 'Unavailable' };
		});
		const owner = metadataRequest.metadataRequestKey({ kind: 'readMetadataOwner' });
		assert.deepEqual(pairs.map(p => [p.status, p.usedInputs, p.usedMetadataReads]),
			refs.map(() => ['completed', ['target'], [owner]]), JSON.stringify(pairs));
		assert.deepEqual(reads, ['a:readTarget', 'a:readMetadataOwner']);
		assert.deepEqual([analyses, queryAnalyses, semanticAnalyses, scopeBuilds], [1, 0, 0, 0]);
	});

	test('#125: Calls, Flow и Member используют один обход на снимке, выборка токенов обход не начинает', async () => {
		computeLayout = true;
		const uri = projects.fileUri(path.join(e.dir, 'Catalogs/Goods/Ext/ObjectModule.bsl'));
		const target = { ...e.target, uri };
		const text = 'Procedure M()\nA = F(0);\nA[1] = 2;\nEndProcedure';
		const parsed = analyzeBsl({ uri, version: 'count', text }, token);
		assert.equal(parsed.status, 'ready');
		const visits = parsed.model.codeTokens.length;
		let scans = 0;
		const observed = {
			...token,
			get isCancellationRequested() {
				if (new Error().stack?.includes('at buildTokenStructure (')) { scans++; }
				return false;
			},
		};
		const run = async (version: string, rules: RuleDefinition[]) => {
			const data = { project: e.project, target, targetUri: uri, sourceVersion: version, prefetched: {} };
			const refs = rules.map(({ id }) => ({ id, definitionRevision: 1, settings: effective }));
			const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rules.find(r => r.id === id)!,
				observed, () => token, async (_id, request) => {
					if (request.kind === 'readTarget') { return { kind: 'bsl', uri, version, text }; }
					assert.equal(request.kind, 'readMetadataOwner');
					return { status: 'skipped', reason: 'Unavailable' };
				});
			assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.status]), rules.map(({ id }) => [id, 'completed']), JSON.stringify(pairs));
		};
		await run('syntax', [rule('tokens', { async check(ctx) {
			const result = await ctx.bsl.tokens();
			assert.equal(result.status, 'ready');
			assert.ok(result.tokens.length);
			return [];
		} })]);
		assert.equal(scans, 0);
		await run('facts', [
			rule('calls', { async check(ctx) {
				const result = await ctx.bsl.calls({ resolve: 'none' });
				assert.equal(result.status, 'ready');
				assert.ok(result.records.length);
				assert.equal(scans, visits);
				return [];
			} }),
			rule('flow', { async check(ctx) {
				const result = await ctx.bsl.flow({ section: 'mutations' });
				assert.equal(result.status, 'ready');
				assert.ok(result.records.length);
				assert.equal(scans, visits);
				return [];
			} }),
			rule('members', { async check(ctx) {
				assert.equal((await ctx.bsl.memberAccesses()).status, 'ready');
				assert.equal(memberBuilds, 1);
				assert.equal(scans, visits);
				return [];
			} }),
		]);
	});

	test('#126: обращения делят расчёт, хранят общую неполноту и изолируют дополнительные чтения', async () => {
		computeLayout = true;
		const uri = projects.fileUri(path.join(e.dir, 'Catalogs/Goods/Ext/ObjectModule.bsl'));
		const text = ['S = New Structure("Code", 1);', 'Value = S.Code;', 'Other = S.Name;', 'S.Code = 5;'].join('\n');
		const data = { project:e.project, target:{ ...e.target, uri }, targetUri:uri, sourceVersion:'1', prefetched:{} };
		const owner = metadataRequest.metadataRequestKey({ kind:'readMetadataOwner' });
		const extra = metadataRequest.metadataRequestKey({ kind:'readMetadataProperties', object:'Catalog.Goods' });
		for (const mode of ['all-first','narrow-first','during','after']) {
			memberBuilds = memberComputations = 0;
			const cancel = new vscode.CancellationTokenSource();
			const ids = mode === 'narrow-first' ? ['narrow','all'] : ['all','narrow'];
			const refs = ids.map(id => ({ id, definitionRevision:1, settings:effective }));
			let shared: unknown, incomplete: unknown;
			const reads: string[] = [];
			try {
				const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { async check(ctx) {
					const { memberAccesses } = ctx.bsl;
					if (id === 'all') { await ctx.metadata.properties('Catalog.Goods'); }
					const [full, filtered] = await Promise.all([
						memberAccesses(id === 'all' ? undefined : { filter: { access: ['read'] } }),
						memberAccesses({ filter: { access:['read'], names:['CODE','code'] } }),
					]);
					assert.equal(full.status, 'ready');
					assert.equal(filtered.status, 'ready');
					assert.deepEqual(full.records.map(r => r.name), id === 'all' ? ['Code','Name','Code'] : ['Code','Name']);
					assert.equal(filtered.records.length, 1);
					assert.strictEqual(full.records[0], filtered.records[0]);
					assert.strictEqual(full.incomplete, filtered.incomplete);
					assert.deepEqual(full.incomplete, [{ code:'partial', reason:'Неполный владелец' }]);
					if (shared) {
						assert.strictEqual(filtered.records[0], shared);
						assert.strictEqual(filtered.incomplete, incomplete);
					} else { shared = filtered.records[0]; incomplete = filtered.incomplete; }
					if (mode === 'after' && id === 'all') { cancel.cancel(); }
					return [];
				} }), token, id => id === 'all' ? cancel.token : token, async (id, request) => {
					reads.push(request.kind);
					if (request.kind === 'readTarget') { return { kind:'bsl', uri, version:'1', text }; }
					if (request.kind === 'readMetadataProperties') { return { status:'skipped', reason:'Unavailable' }; }
					assert.equal(request.kind, 'readMetadataOwner');
					if (mode === 'during' && id === 'all') { cancel.cancel(); throw new errors.SourceDataError('cancelled', 'Отмена'); }
					return { status:'ready', complete:false, incomplete:{key:'partial',reason:'Неполный владелец'},
						object:{sourceKey:e.target.sourceKey,targetKey:'Goods',name:'Goods',kind:'Catalog',uri,
							fullName:'Catalog.Goods',displayName:'Goods'} };
				});
				const cancelled = mode === 'after' || mode === 'during';
				assert.deepEqual(pairs.map(p => p.status), [cancelled ? 'cancelled' : 'completed','completed'],
					JSON.stringify({mode,pairs}));
				assert.deepEqual(pairs.find(p => p.ruleId === 'narrow')!.usedMetadataReads, [owner]);
				if (!cancelled) {
					assert.deepEqual(pairs.find(p => p.ruleId === 'all')!.usedMetadataReads?.slice().sort(), [owner, extra].sort());
				}
				assert.equal(reads.filter(r => r === 'readTarget').length, 1);
				assert.equal(reads.filter(r => r === 'readMetadataOwner').length, mode === 'during' ? 2 : 1);
				assert.deepEqual([memberBuilds, memberComputations], [1, mode === 'during' ? 2 : 1]);
			} finally { cancel.dispose(); }
		}
	});

	test('#124: один сбор вызовов для разных имён, изоляция после отмены и смены снимка', async () => {
		computeLayout = true;
		const uri = e.target.uri;
		for (const overlap of [true, false]) {
			for (const reverse of [true, false]) {
				const ids = reverse ? ['b', 'a'] : ['a', 'b'];
				const refs = ids.map(id => ({ id, definitionRevision: 1, settings: effective }));
				const cancel = new vscode.CancellationTokenSource();
				const version = String(syntaxBuilds + 1);
				const data = { project: e.project, target: e.target, targetUri: uri, sourceVersion: version, prefetched: {} };
				const text = 'B(); Shared(); A' + version + '(); Shared();';
				const reads: string[] = [];
				let previous: unknown, copy: unknown;
				try {
					const pairs = await targetRunner.runTarget(data, refs, ({ id }) => rule(id, { check: async ctx => {
						const name = id === 'a' ? 'A' + version : 'B';
						const calleeNames = [name, name.toLowerCase(), ...(overlap ? ['SHARED'] : [])];
						const reply = await ctx.bsl.callSites({ filter: { calleeNames } });
						assert.equal(reply.status, 'ready');
						assert.ok(Object.isFrozen(reply.records) && Object.isFrozen(reply.records[0]?.location.range));
						assert.deepEqual(reply.records.map(site => site.calleeName), !overlap ? [name] :
							id === 'a' ? ['Shared', name, 'Shared'] : [name, 'Shared', 'Shared']);
						assert.equal(syntaxBuilds, Number(version));
						if (id === ids[0]) {
							previous = reply;
							copy = structuredClone(reply);
							if (reverse) { cancel.cancel(); }
						}
						return [];
					} }), token, id => id === ids[0] ? cancel.token : token, async (id, req) => {
						reads.push(id + ':' + req.kind);
						return { kind: 'bsl', uri, version, text };
					});
					assert.deepEqual(previous, copy);
					assert.deepEqual(reads, [ids[0] + ':readTarget']);
					assert.deepEqual(pairs.map(p => [p.ruleId, p.status, p.usedInputs, p.usedRelatedUris,
						p.usedMetadataReads ?? [], !!p.usedCommonModuleFlags]), ids.map((id, i) =>
						reverse && i === 0 ? [id, 'cancelled', [], [], [], false] : [id, 'completed', ['target'], [], [], false]),
					JSON.stringify(pairs));
				} finally { cancel.dispose(); }
			}
		}
		assert.deepEqual([syntaxBuilds, analyses, callBuilds, scopeBuilds, queryAnalyses, localBuilds], [4, 4, 0, 0, 0, 0]);
	});

	test('#124: правила БСП делят места вызовов, только подходящий скрипт читает поставщика', async () => {
		computeLayout = true;
		const uri = e.target.uri;
		const supplier = projects.fileUri(path.join(e.dir, 'CommonModules', server + '.xml'));
		const scripts: RuleDefinition[] = ['bsp-predefined-values', 'bsp-reuse'].map(id =>
			require(fixturePath('../../../user-rules/' + id + '.js')));
		for (const text of ['Nothing();', 'Message("x");']) {
			const refs = scripts.map(({ id }) => ({ id, definitionRevision: 1, settings: effective }));
			const reads: string[] = [];
			const data = { project: e.project, target: e.target, targetUri: uri, sourceVersion: text, prefetched: {} };
			syntaxBuilds = 0;
			const pairs = await targetRunner.runTarget(data, refs, ref => scripts.find(r => r.id === ref.id)!,
				token, () => token, async (id, req) => {
					if (req.kind !== 'readTarget') { reads.push(id + ':' + req.kind); }
					switch (req.kind) {
						case 'readTarget': return { kind: 'bsl', uri, version: text, text };
						case 'readCommonModuleFlags': return { flags, uris: [] };
						case 'readMetadataProperties': return descriptor(server, flags, supplier, e.target.sourceKey);
						case 'resolveLocations': return req.uris.map(uri => [uri, identity.canonicalFileUri(uri)] as [string, string]);
						case 'readRelated': return { uri: req.uri, version: '1', text: messageExport };
						default: return assert.fail('Unexpected ' + req.kind);
					}
				});
			const needsProvider = text.startsWith('Message');
			assert.deepEqual(pairs.map(p => [p.status, p.usedInputs, !!p.usedCommonModuleFlags,
				p.usedMetadataReads?.length ?? 0, p.usedRelatedUris.length, p.issues.length]),
				[['completed', ['target'], false, 0, 0, 0], ['completed', ['target'], needsProvider,
					Number(needsProvider), Number(needsProvider), Number(needsProvider)]], JSON.stringify({ pairs, reads }));
			assert.equal(syntaxBuilds, 1);
			assert.deepEqual(reads.filter(read => !read.endsWith(':resolveLocations')), needsProvider ?
				['bsp-reuse:readCommonModuleFlags', 'bsp-reuse:readMetadataProperties', 'bsp-reuse:readRelated'] : []);
		}
	});

	test('#111 A6: форма расширения получает ownership без реквизитов, qualified-вызов сохраняет точный отбор', async () => {
		computeLayout = true;
		const targetUri = vscode.Uri.file(path.join(e.dir, 'Form.xml')).toString();
		const moduleUri = vscode.Uri.file(path.join(e.dir, 'Module.bsl')).toString();
		const text = ['&AtClient', 'Procedure Run()', 'For Each Row In Rows Do', '  Save();', '  Common.Save();', '  Unselected.Save();',
			'EndDo;', 'EndProcedure', '&AtServerNoContext', 'Procedure Save()', 'EndProcedure'].join('\n');
		const script: RuleDefinition = require(fixturePath('../../../user-rules/form-server-call-in-loop.js'));
		const refs = [{id:script.id, kind:'builtin' as const, definitionRevision:1, settings:effective}];
		const attrs = ['Common','Unselected','Unrelated'].map(name => ({ name, type:{types:['xs:string']} }));
		for (const [descriptorOwn, actualOwn, qualified] of [
			[false, true, false], [false, false, false], [true, true, false], [false,true,true],
		] as const) {
			const target = {...e.target, sourceKind:'form' as const, uri:targetUri,
				form:{own:descriptorOwn, descriptorUri:targetUri, moduleUri}};
			const data = {project:e.project, target, targetUri, sourceVersion:'v1', prefetched:{}};
			const model = createFormModel({attributes:attrs,items:[],commands:[],parameters:[],events:[]},actualOwn);
			let formReads = 0;
			const [pair] = await targetRunner.runTarget(data,refs,() => ({
				...script,
				check: async ctx => {
					const facts = await ctx.bsl.calls({
						resolve:'direct', filter:{
							callerSides:['client'], loopKinds:['for'], transfers:['client-to-server-no-context'],
							...(qualified ? { calleeKinds:['commonModule'], receiverNames:['Common'] } : { calleeKinds:['formMethod'] }),
						},
					});
					assert.equal(facts.status,'ready');
					return facts.records.map(f => ({message:'Server call',anchor:f.key,location:f.location}));
				},
			}),token,() => token,async (_id, request) => {
				switch (request.kind) {
					case 'resolveLocations': return request.uris.map(u => [u,u] as [string,string]);
					case 'readRelated':
						assert.equal(request.uri,moduleUri);
						return {uri:moduleUri,version:'v1',text};
					case 'readFormParts': {
						formReads++;
						assert.deepEqual(request.selection.select, qualified
							? [{section:'callArguments',filter:{names:['Common']}}] : [{section:'callArguments'}]);
						// Use the production Data-side normalization and projection rather than returning invented ownership.
						const selected = selection.normalizeFormSelection(request.selection,true);
						const response = formSelection.selectFormParts(model,selected,() => {});
						const part = response.parts[0];
						assert.equal(part.section,'callArguments');
						assert.ok(part.projection);
						assert.equal(part.projection.own,actualOwn);
						assert.deepEqual(part.projection.attributes.map(a => a.name),qualified ? ['Common'] : []);
						return response;
					}
					default: return assert.fail('Неожиданный запрос '+request.kind);
				}
			});
			assert.equal(pair.status,'completed',JSON.stringify(pair.error));
			assert.equal(pair.issues.length,actualOwn && !qualified ? 1 : 0);
			if (pair.issues.length) {
				assert.equal(pair.issues[0].location.uri,moduleUri);
				assert.equal(pair.issues[0].anchor,'call:3:2');
			}
			assert.equal(formReads,descriptorOwn && !qualified ? 0 : 1);
			assert.deepEqual(pair.usedRelatedUris,[moduleUri]);
			assert.deepEqual(pair.usedInputs,formReads ? ['target'] : []);
		}
	});

	test('#119 P3: два правила делят локальные факты и разбор запроса одной цели', async () => {
		computeLayout = true;
		let loops = 0;
		// Count only the search. Value proofs use their own syntax.foreach.
		const candidates = await loadSubject('analysis/bsl/patternCandidates.ts', {
			'./localValueFacts': { ...localValueFacts, localSyntax: (...args: Parameters<typeof localValueFacts.localSyntax>) => {
				const syntax = localValueFacts.localSyntax(...args);
				return { ...syntax, foreach: (body: Parameters<typeof syntax.foreach>[0]) => {
					loops++;
					return syntax.foreach(body);
				} };
			} },
		});
		const patterns = await loadSubject('analysis/bsl/localPatterns.ts', {
			'./patternCandidates': candidates, './localValueFacts': localValueFacts, './flowIndex': flowIndexApi,
		});
		flowBoundary = await loadSubject<typeof flowApi>('ruleApi/targetBslFlow.ts', {
			'../analysis/bsl/memberAccesses': memberAccesses, '../analysis/bsl/localPatterns': patterns, '../analysis/bsl/flowIndex': flowIndexApi,
			'../analysis/bsl/branchTails': {}, '../analysis/bsl/flowMutations': {},
			'../analysis/bsl/orderedGroups': orderedGroups, '../cache/cache': cache, '../core/freezeSnapshot': versions,
		});
		const uri = e.target.uri;
		for (const mode of ['forward', 'reverse', 'filtered', 'cancel']) {
			const name = 'Run_' + mode;
			const data = { project:e.project, target:e.target, targetUri:uri, sourceVersion:mode, prefetched:{} };
			const text = ['Procedure ' + name + '()', 'Q=New Query("SELECT A.N AS N FROM Catalog.X AS A");',
				'T=Q.Execute().Unload();', 'D=New Array;', 'For Each I In T Do', 'D.Add(I.N);', 'EndDo;',
				'A=New Structure("x,y",1,2);', 'A.x=1;', 'A.y=2;', 'EndProcedure'].join('\n');
			const ids = mode === 'reverse' ? ['operations','methods'] : ['methods','operations'];
			const refs = ids.map(id => ({kind:'builtin' as const,id,definitionRevision:1,settings:effective}));
			const cancel = new vscode.CancellationTokenSource();
			const reads: string[] = [], facts: unknown[] = [];
			loops = analyses = localBuilds = queryAnalyses = 0;
			try {
				const pairs = await targetRunner.runTarget(data, refs, ref => rule(ref.id, {check:async ctx => {
					const result = await ctx.bsl.flow(ref.id === 'methods'
						? {section:'localPatterns', filter:{kinds:['foreach','if'], methodNames:[mode === 'filtered' ? 'Other' : 'Add']}}
						: {section:'localPatterns', filter:{kinds:['assignmentRun','foreach'], operationKinds:['call','assign']}});
					assert.ok(result.status === 'ready' && result.section === 'localPatterns');
					facts.push([ref.id, result.records.map(r => [r.kind, r.methodName, r.range.start.line]), localBuilds, queryAnalyses]);
					if (ref.id === ids[1]) { assert.equal((await ctx.sdbl.packages({ include: { summary: true } })).status, 'ready'); }
					if (mode === 'cancel' && ref.id === 'methods') { cancel.cancel(); }
					return [];
				}}), token, id => id === 'methods' ? cancel.token : token, async (id, req) => {
					reads.push(id);
					assert.equal(req.kind, 'readTarget');
					return {kind:'bsl',uri,version:mode,text};
				});
				assert.deepEqual(pairs.map(p => [p.ruleId,p.status,p.issues,p.usedInputs,p.usedRelatedUris]),
					ids.map(id => mode === 'cancel' && id === 'methods'
						? [id,'cancelled',[],[],[]] : [id,'completed',[],['target'],[]]), JSON.stringify(pairs));
				const loop = ['foreach', name, 4];
				assert.deepEqual(facts, ids.map(id => id === 'operations'
					? [id,[loop,['assignmentRun',name,8]],1,1]
					: mode === 'filtered' ? [id,[],0,0] : [id,[loop],1,1]), mode);
				assert.deepEqual(reads, [ids[0]], mode);
				assert.deepEqual([analyses,loops,localBuilds,queryAnalyses], [1,1,1,1], mode);
			} finally { cancel.dispose(); }
		}
	});

	test('#122 W1: branchTails сохраняет причины отказа и делит разметку с controlFlow', async () => {
		let builds = 0;
		layoutBoundary = await loadSubject<typeof layoutApi>('ruleApi/targetBslLayout.ts', {
			'../analysis/bsl/statementLayout': { ...statements, buildStatementLayout: (...args: Parameters<typeof statements.buildStatementLayout>) => {
				builds++;
				return statements.buildStatementLayout(...args);
			} },
			...layoutModules, '../analysis/sdbl/syntax/querySyntaxFacts': syntaxFacts,
		});
		const uri = e.target.uri, reads: string[] = [];
		async function request(sourceKind: 'bsl'|'form', text?: string, ids = ['branchTails']) {
			const data = {project:e.project, target:{...e.target,sourceKind}, targetUri:uri, sourceVersion:'v', prefetched:{}};
			const refs = ids.map(id => ({kind:'builtin' as const,id,definitionRevision:1,settings:effective}));
			const results: BslFlowResult[] = [];
			scopeBuilds = 0;
			const pairs = await targetRunner.runTarget(data, refs, ref => rule(ref.id, {check:async ctx => {
				if (ref.id === 'variables') {
					const names = await ctx.bsl.variables({names:true,rhs:false});
					assert.ok(names.status === 'ready');
					assert.deepEqual(names.declarations.map(d => [d.name, d.kind]), [['P','parameter']]);
					return [];
				}
				results.push(await ctx.bsl.flow(ref.id === 'controlFlow'
					? {section:'controlFlow', filter:{kinds:['if']}} : {section:'branchTails'}));
				if (ref.id === 'branchTails' && results.at(-1)?.status === 'ready') {
					assert.strictEqual(await ctx.bsl.flow({section:'branchTails'}), results.at(-1));
				}
				return [];
			}}), token, () => token, async (_id, req) => {
				reads.push(req.kind);
				assert.equal(req.kind, 'readTarget');
				assert.ok(text);
				return {kind:'bsl',uri,version:'v',text};
			});
			assert.deepEqual(pairs.map(p => [p.ruleId,p.status,p.usedInputs]),
				refs.map(ref => [ref.id,'completed',text ? ['target'] : []]), JSON.stringify(pairs));
			return results;
		}
		const skipped = {status:'skipped',section:'branchTails'};
		assert.deepEqual(await request('bsl'), [{...skipped,reason:'worker-required'}]);
		computeLayout = true;
		assert.deepEqual(await request('form'), [{...skipped,reason:'not-applicable'}]);
		assert.deepEqual(reads, []);
		const start = 'Procedure M()\nIf X Then B(); C();';
		const [old, tails] = await request('bsl', start + ' Else B(); C(); EndIf;\nEndProcedure', ['controlFlow','branchTails']);
		assert.ok(old.status === 'ready' && old.section === 'controlFlow');
		assert.deepEqual(old.records.map(f => f.tail.kind), ['method-end']);
		assert.ok(tails.status === 'ready' && tails.section === 'branchTails');
		assert.deepEqual(tails.records.map(f => [f.operatorCount,f.branchRanges.length]), [[2,2]]);
		const fact = tails.records[0];
		for (const item of [tails,tails.records,fact,fact.branchRanges,fact.keywordRange,...fact.branchRanges]) {
			assert.ok(Object.isFrozen(item));
		}
		assert.deepEqual(reads, ['readTarget']);
		assert.deepEqual([analyses,builds,callBuilds,localBuilds,queryAnalyses], [1,1,0,0,0]);
		assert.deepEqual(await request('bsl', start), [{...skipped,reason:'incomplete'}]);
		const text = 'Function F(P)\nIf P Then B(); EndIf;\nReturn P;\nEndFunction';
		const [branch] = await request('bsl', text);
		assert.equal(branch.status, 'ready');
		assert.equal(scopeBuilds, 0);
		await request('bsl', text, ['variables']);
		assert.equal(scopeBuilds, 1);
		for (const ids of [['controlFlow'], ['controlFlow','variables'], ['variables','controlFlow']]) {
			const [flow] = await request('bsl', text, ids);
			assert.ok(flow.status === 'ready' && flow.section === 'controlFlow');
			assert.deepEqual(flow.records.map(r => r.tail.kind === 'sole-value-return' && r.tail.valueKind), ['parameter']);
			assert.equal(scopeBuilds, 1, ids.join(','));
		}
	});

	test('#126: после отмены правила позиции псевдонимов в другом методе остаются доступны', async () => {
		computeLayout = true;
		const text = ['Procedure First()', 'A=1;', 'EndProcedure', 'Procedure Second()', 'For Each Row In Table Do',
			'If Flag Then', 'Row.Value=1;', 'EndIf;', 'Row.After=2;', 'EndDo;', 'EndProcedure'].join('\n');
		const cancel = new vscode.CancellationTokenSource();
		const data = {project:e.project,target:e.target,targetUri:e.target.uri,sourceVersion:'1',prefetched:{}};
		const refs = ['First','Second'].map(id => ({ id, definitionRevision:1, settings:effective }));
		try {
			const pairs = await targetRunner.runTarget(data, refs, ({id}) => rule(id, { async check(ctx) {
				const result = await ctx.bsl.flow({section:'mutations',filter:{methodNames:[id]}});
				assert.equal(result.status, 'ready');
				if (id === 'First') {
					assert.equal(result.records.length, 1);
					cancel.cancel();
				} else {
					assert.deepEqual(result.records.map(f => [f.target.rootKind, f.target.memberName]), [['row','Value'],['row','After']]);
				}
				return [];
			} }), token, id => id === 'First' ? cancel.token : token, async () => ({ kind:'bsl',uri:data.targetUri,version:'1',text }));
			assert.deepEqual(pairs.map(pair => pair.status), ['cancelled','completed'], JSON.stringify(pairs));
			assert.deepEqual([analyses,callBuilds], [1,1]);
		} finally { cancel.dispose(); }
	});

	test('#113 F8: cancelled source read is retried by a sibling, successful reads and indexes are shared', async () => {
		computeLayout = true;
		const cancel = new vscode.CancellationTokenSource(), data = {project:e.project,target:e.target,targetUri:e.target.uri,sourceVersion:'v',prefetched:{}};
		const refs = ['first','next','last'].map(id => ({kind:'builtin' as const,id,definitionRevision:1,settings:effective}));
		const reads:string[]=[];
		try {
			const pairs = await targetRunner.runTarget(data,refs,ref=>rule(ref.id,{check:async ctx=>{
				const [result, tokens, blocks, queries] = await Promise.all([
					ctx.bsl.flow({ section: 'controlFlow', filter: { kinds: ['if'] } }),
					ctx.bsl.tokens(), ctx.bsl.blocks(), ctx.sdbl.packages({ include: { layout:true } }),
				]);
				assert.deepEqual([tokens.status, blocks.status, queries.status], ['ready', 'ready', 'ready']);
				assert.equal(result.status,'ready'); assert.equal(result.records.length,1); assert.ok(Object.isFrozen(result)); return [];
			}}),token,id=>id==='first'?cancel.token:token,async(id,req)=>{
				assert.equal(req.kind,'readTarget'); reads.push(id);
				if(id==='first'){await Promise.resolve();cancel.cancel();throw new errors.SourceDataError('cancelled','Отмена чтения');}
				return {kind:'bsl',uri:e.target.uri,version:'v',text:'Procedure M()\nIf True Then\nX=1;\nEndIf;\nEndProcedure'};
			});
			assert.deepEqual(reads,['first','next']); assert.equal(pairs[0].error?.code,'cancelled');
			assert.deepEqual(pairs.slice(1).map(p=>[p.error,p.usedInputs]),[[undefined,['target']],[undefined,['target']]]);
			assert.equal(analyses,1);
		} finally { cancel.dispose(); }
	});

	for (const [blocks, queries] of [[false, false], [true, false], [false, true], [true, true]]) {
		test(`#109 D2: ленивые секции, memo, зависимости; blocks=${blocks}, queries=${queries}`, async () => {
			// Isolate the Compute path here to count calls; D1 runs the unmodified guard in an actual worker.
			computeLayout = true;
			let builds = 0, blockProjections = 0, visits = 0;
			const facts = await loadSubject<typeof syntaxFacts>('analysis/sdbl/syntax/querySyntaxFacts.ts', {
				'../../../cache/cache': cache,
				'./querySyntaxNodes': { queryPackageNodes: (...args: Parameters<typeof syntaxNodes.queryPackageNodes>) => {
					visits++; return syntaxNodes.queryPackageNodes(...args);
				} },
			});
			const modules = { ...layoutModules, '../analysis/sdbl/syntax/querySyntaxFacts': facts };
			projections = await loadSubject('ruleApi/queryResults.ts', modules);
			layoutBoundary = await loadSubject<typeof layoutApi>('ruleApi/targetBslLayout.ts', {
				'../analysis/bsl/statementLayout': { ...statements, buildStatementLayout: (...args: Parameters<typeof statements.buildStatementLayout>) => {
					builds++;
					const index = statements.buildStatementLayout(...args);
					return { ...index, blocks: () => { blockProjections++; return index.blocks(); } };
				} },
				...modules,
			});
			const script: RuleDefinition = require(fixturePath('../../../user-rules/complex-block-comments.js'));
			const options = {checkTempTables: true, checkSubqueryAliases: true, checkBlocks: blocks, checkQueries: queries, minBlockStatements: 6, minQuerySources: 5, maxWrapperStatements: 3};
			const active = [script];
			const both = blocks && queries;
			if (both) {
				for (const id of ['query-intermediate-names', 'query-subquery-in-join-condition']) {
					active.push(require(fixturePath('../../../user-rules/' + id + '.js')));
				}
				active.push(rule('second-layout', { check: async ctx => {
					const request = () => ctx.sdbl.packages({ include: { layout: true, summary: true }, filter: { hasLayout: true } });
					const [block, repeated, query, again] = await Promise.all([ctx.bsl.blocks(), ctx.bsl.blocks(), request(), request()]);
					assert.strictEqual(block, repeated);
					assert.strictEqual(query, again);
					assert.equal(block.status, 'ready');
					assert.equal(query.status, 'ready');
					for (const [result, rows, count] of [[block, block.records, 1], [query, query.packages, 2]] as const) {
						assert.equal(rows.length, count);
						assert.ok(Object.isFrozen(result) && Object.isFrozen(rows) && Object.isFrozen(rows[0]));
					}
					return [];
				} }), rule('ordinary-query', {check: async ctx => {
					const result = await ctx.sdbl.packages({ include: { summary: true } });
					assert.equal(result.status, 'ready');
					assert.equal(result.packages.length, 2);
					return [];
				} }));
			}
			const requests: string[] = [];
			const parse = mock.method(treeSitter.Parser.prototype, 'parse');
			try {
				const text = 'Procedure Run()\nIf True Then\nQ = "SELECT 1 INTO Bad"; R = "SELECT A.X FROM T AS A JOIN U AS B ON A.X IN (SELECT X FROM V)";\nEndIf;\nEndProcedure';
				const data = {project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: 'v', prefetched: {}};
				const refs = active.map(({id}) => ({kind: 'builtin' as const, id, definitionRevision: 1, settings: {...effective, options}}));
				const pairs = await targetRunner.runTarget(data, refs, ref => active.find(r => r.id === ref.id)!, token, () => token, async (_id, req) => {
					requests.push(req.kind);
					assert.equal(req.kind, 'readTarget');
					return {kind:'bsl', uri:e.target.uri, version:'v', text};
				});
				assert.deepEqual(pairs.map(p => p.error), active.map(() => undefined));
				assert.deepEqual(pairs.map(p => [p.status, p.usedQueryReads ?? []]), active.map(() => ['completed', []]));
				if (both) { assert.deepEqual(pairs.slice(1, 3).map(p => p.issues.length), [1, 1]); }
				assert.deepEqual(pairs.map(p => p.usedInputs), active.map(() => blocks || queries ? ['target'] : []));
				assert.deepEqual([analyses, queryAnalyses, semanticAnalyses, builds, blockProjections, visits, parse.mock.callCount()],
					[Number(blocks || queries), Number(queries), 0, Number(blocks || queries), Number(blocks), queries ? 2 : 0, queries ? 2 : 0]);
				assert.deepEqual(requests, blocks || queries ? ['readTarget'] : []);
			} finally { parse.mock.restore(); }
		});
	}

	test('#109 A6: Host/main thread, unsupported source and invalid selections do not read files', async () => {
		const data = {project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: 'v', prefetched: {}};
		const noRead = async (): Promise<never> => assert.fail('layout guard must precede reads');
		const refs = (['module', 'builtin'] as const).map(kind => ({kind, id: kind, definitionRevision: 1, settings: effective}));
		const pairs = await targetRunner.runTarget(data, refs, ref => rule(ref.id, {check: async ctx => {
			const skipped = await ctx.bsl.blocks();
			assert.deepEqual(skipped, {status:'skipped', reason:'worker-required'});
			assert.ok(Object.isFrozen(skipped));
			for (const answer of await Promise.all([ctx.sdbl.packages({include:{layout:true}}),
				ctx.sdbl.packages({filter:{hasLayout:false}}), ctx.bsl.bodies({include:{layout:true}}),
				ctx.bsl.bodies({filter:{regions:[]}}), ctx.bsl.statements()])) {
				assert.deepEqual(answer, skipped);
			}
			return [];
		}}), token, () => token, noRead);
		assert.deepEqual(pairs.map(p => [p.error, p.usedInputs]), [[undefined, []], [undefined, []]]);
		const [unsupported] = await targetRunner.runTarget({...data, target:{...e.target, sourceKind:'form'}}, refs.slice(0,1),
			ref => rule(ref.id, {check: async ctx => { await ctx.sdbl.packages({ include: { layout: true } }); return []; }}), token, () => token, noRead);
		assert.equal(unsupported.error?.code, 'unsupportedSource');
		const invalidRequests: ((ctx: RuleContext) => Promise<unknown>)[] = [
			...[null, {section:'all'}, {section:'queries',extra:true}, {filter:{}}, {include:{}}, {filter:undefined}]
				.map(options => (ctx: RuleContext) => ctx.bsl.bodies(options as never)),
			ctx => ctx.bsl.callSites({ resolve:'syntax',filter:{calleeNames:['A']} } as never),
			ctx => ctx.bsl.callSites({ resolve:undefined,filter:{calleeNames:[]} } as never),
			ctx => ctx.bsl.memberAccesses({ section:'memberAccesses' } as never),
			ctx => ctx.bsl.memberAccesses({ select:[] } as never),
			ctx => ctx.bsl.tokens({ filter:{kinds:['bad']} } as never),
			ctx => ctx.sdbl.packages({ filter:{hasLayout:true},include:{semantics:{metadata:true,facts:[]}} } as never),
			ctx => ctx.sdbl.packages({ include:{layout:true,semantics:{}} } as never),
			ctx => Reflect.apply(ctx.sdbl.packages, undefined, [{}, {}]),
		];
		for (const request of invalidRequests) {
			const [invalid] = await targetRunner.runTarget(data, refs.slice(0,1), ref => rule(ref.id, {check: async ctx => {
				await assert.rejects(request(ctx), TypeError);
				return [];
			}}), token, () => token, noRead);
			// runTarget tracks and rejects failed async API calls even when an individual rule catches them.
			assert.equal(invalid.error?.code, 'ruleCheckFailed');
			assert.match(invalid.error.message, /Недопустимый отбор|набор фактов/iu);
			assert.deepEqual(invalid.usedInputs, []);
		}
		assert.deepEqual([analyses, queryAnalyses, semanticAnalyses], [0, 0, 0]);
	});

	for (const wholeTarget of [false, true]) {
		test(`#109 D2: отмена первого потребителя во время чтения, wholeTarget=${wholeTarget}`, async () => {
			computeLayout = true;
			const cancel = new vscode.CancellationTokenSource();
			let returned = 0, reads = 0;
			const data = {project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: 'v', prefetched: {}};
			const refs = ['first', 'next'].map(id => ({id, kind:'builtin' as const, definitionRevision:1, settings: effective}));
			try {
				const pairs = await targetRunner.runTarget(data, refs, ref => rule(ref.id, {check: async ctx => {
					const layout = await ctx.bsl.blocks();
					assert.equal(layout.status, 'ready'); returned++; return [];
				}}), wholeTarget ? cancel.token : token, id => id === 'first' ? cancel.token : token, async (_id, req) => {
					assert.equal(req.kind, 'readTarget'); reads++; cancel.cancel();
					return {kind:'bsl', uri:e.target.uri, version:'v', text:'Procedure P()\nEndProcedure'};
				});
				assert.deepEqual(pairs.map(p => p.error?.code), wholeTarget ? ['cancelled', 'cancelled'] : ['cancelled', undefined]);
				assert.equal(reads, 1);
				assert.equal(returned, wholeTarget ? 0 : 1);
				if (!wholeTarget) { assert.deepEqual(pairs[1].usedInputs, ['target']); }
			} finally { cancel.dispose(); }
		});
	}

	test('ID-038-05-0001: обращение к общему анализу отмечает вход у каждого правила', async () => {
		computeLayout = true;
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
		const rules = ['a', 'b', 'descriptor'].map(id => ({ id, definitionRevision: 1, settings: effective }));
		const pairs = await targetRunner.runTarget(data, rules, ({ id }) => rule(id, { check: async ctx => {
			if (id !== 'descriptor') { await ctx.bsl.tokens({ filter: { kinds: ['comment'] } }); }
			return [];
		} }), token, () => token, async () => ({ kind: 'bsl', uri: e.target.uri, version: '1', text: 'A = 1;' }));
		assert.equal(analyses, 1);
		assert.deepEqual(pairs.map(pair => [pair.status, pair.usedInputs]),
			[['completed', ['target']], ['completed', ['target']], ['completed', []]]);
		const [unsupported] = await targetRunner.runTarget({ ...data, target: { ...e.target, sourceKind: 'metadata' } },
			rules.slice(0, 1), ({ id }) => rule(id, { check: ctx => { void ctx.bsl.tokens({ filter: { kinds: ['comment'] } }); return []; } }),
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

	test('ID-042-07-0001: последний ошибочный URI исключает запрос уже собранных внешних адресов', async () => {
		const good = e.issue();
		const external = { ...good.location, uri: 'file:///external.bsl' };
		const bad = { ...good.location, uri: 'https://invalid' };
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
		const [pair] = await targetRunner.runTarget(data, [{ id: 'bad-uri', definitionRevision: 1, settings: effective }],
			({ id }) => rule(id, { check: () => [{ ...good, relatedLocations: [external, bad] }] }),
			token, () => token, async () => assert.fail('Источник не должен вызываться'));
		assert.equal(pair.error?.message, 'Правило вернуло некорректный файловый URI.');
	});

	test('#65 W1: ID полной и компактной выдачи совпадают с SHA-256 шести значений', function () {
		this.timeout(15_000);
		const special = 'Ключ"\\/\n😀\ud800';
		for (const size of [0, 1, 2, 10, 100, 10_000]) {
			const { location } = e.issue();
			const raw = Array.from({ length: size }, (_, i) => ({
				message: special, location, anchor: i % 5 === 0 ? undefined : special, relatedLocations: [location],
			})).reverse();
			const before = structuredClone(raw);
			for (const key of ['x', special.repeat(20), 'x']) {
				const target = { ...e.target, projectKey: key, sourceKey: 's' + key, targetKey: 't' + key };
				const definition = rule('rule-' + key);
				const normalize = (format?: 'compact') => normalization.normalizeIssues(raw, definition, target, effective,
					'version', uri => uri, new Set(), format);
				const full = normalize();
				const restored = structuredClone(normalize('compact'));
				assert.equal(full.length, size);
				const counts = new Map<string, number>();
				for (const issue of restored) {
					const anchor = issue.anchor ?? JSON.stringify([location.uri, location.range, special]);
					const occurrence = counts.get(anchor) ?? 0;
					counts.set(anchor, occurrence + 1);
					const bytes = JSON.stringify([key, 's' + key, 't' + key, definition.id, anchor, String(occurrence)]);
					assert.equal(issue.id, createHash('sha256').update(bytes).digest('hex').slice(0, 24));
					completeIssue(issue, target, effective, 'version');
				}
				assert.deepEqual(restored, full);
				assert.deepEqual(raw, before);
			}
		}
	});

	test('ID-042-07-0001: одинаковые замечания сохраняют порядок, копии, ключи и два чтения id после check', async () => {
		const { message, location } = e.issue('😀');
		const raw = Object.freeze([{ message, location, relatedLocations: [] }, { message, location }]);
		let reads = 0;
		const definition = rule('binding', { check: () => {
			Object.defineProperty(definition, 'id', { get: () => `id-${++reads}` });
			return raw;
		} });
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
		const [pair] = await targetRunner.runTarget(data, [{ id: 'binding', definitionRevision: 1, settings: effective }],
			() => definition, token, () => token, async () => assert.fail());
		assert.equal(pair.status, 'completed');
		assert.equal(reads, 4);
		const anchor = JSON.stringify([location.uri, location.range, message]);
		assert.deepEqual(pair.issues.map(issue => [issue.ruleId, issue.id, issue.relatedLocations]), [
			['id-2', identity.stableIssueId('id-1', e.target, anchor, 0), []],
			['id-4', identity.stableIssueId('id-3', e.target, anchor, 1), undefined],
		]);
		for (const issue of pair.issues) {
			assert.deepEqual(Object.keys(issue), ['message', 'anchor', 'fix', 'profileId', 'profileLabel', 'propertyFindings',
				'propertyDifferences', 'location', 'relatedLocations', 'id', 'ruleId', 'area', 'category', 'severity',
				'projectKey', 'sourceKey', 'targetKey', 'sourceKind', 'sourceVersion']);
			assert.notStrictEqual(issue.location.range.start, location.range.start);
		}
		assert.notStrictEqual(pair.issues[0].relatedLocations, raw[0].relatedLocations);
		assert.deepEqual(raw, [{ message, location, relatedLocations: [] }, { message, location }]);
	});

	test('Отмена одного правила позволяет соседнему получить общий анализ', async () => {
		computeLayout = true;
		const one = new vscode.CancellationTokenSource();
		try {
			const result = await run([rule('a', { check: async ctx => {
				one.cancel();
				await ctx.bsl.tokens({ filter: { kinds: ['comment'] } });
				return [];
			} }), rule('b', { check: async ctx => {
				assert.equal((await ctx.bsl.tokens({ filter: { kinds: ['comment'] } })).status, 'ready');
				return [];
			} })], id => id === 'a' ? one.token : token);
			assert.deepEqual(result.pairs.map(pair => pair.status), ['cancelled', 'completed']);
			assert.equal(analyses, 1);
		} finally { one.dispose(); }
	});

	test('Анализ запросов ленив и разделяется правилами в рамках одного запуска', async () => {
		computeLayout = true;
		const results: unknown[][] = [];
		const check: RuleDefinition['check'] = async ctx => {
			const requests = [
				() => ctx.sdbl.packages({ include: { summary: true } }),
				() => ctx.sdbl.packages({ filter: { hasLayout: true }, include: { layout: true, summary: true } }),
				() => ctx.bsl.blocks(),
			];
			const rows = await Promise.all(requests.map(async request => {
				const [first, second] = await Promise.all([request(), request()]);
				assert.equal(first.status, 'ready');
				assert.strictEqual(first, second);
				return first;
			}));
			results.push(rows);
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
		for (const [i, result] of results[0].entries()) {
			assert.strictEqual(result, results[1][i]);
			assert.strictEqual(results[2][i], results[3][i]);
			assert.notStrictEqual(result, results[2][i]);
		}
		assert.equal(semanticAnalyses, 0);
	});

	test('Семантический анализ ленив и разделяется правилами в рамках запуска', async () => {
		const results: unknown[] = [];
		const check: RuleDefinition['check'] = async ctx => {
			const [first, second] = await Promise.all([ctx.sdbl.packages({ include: { semantics: { facts: [] } } }), ctx.sdbl.packages({ include: { semantics: { facts: [] } } })]);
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
			await ctx.sdbl.packages({ include: { semantics: { facts: [] } } });
			return [];
		} });
		const result = await engine.checkTarget(e.project, { ...e.target, sourceKind: 'metadata' }, provider,
			[definition], { 'metadata-semantics': effective }, token, () => 0);
		assert.equal(result.pairs[0].error?.code, 'unsupportedSource');
		assert.equal(semanticAnalyses, 0);
	});

	test('API 3: вне BSL сведения о модуле недоступны и владелец не определён', async () => {
		const definitions = [
			rule('a', { sourceKinds: ['metadata'], requires: ['bsl.moduleInfo'], check: ctx => { ctx.bsl.moduleInfo(); return []; } }),
			rule('b', { sourceKinds: ['metadata'], requires: ['bsl.readCommonModuleFlags'], check: async ctx => {
				await ctx.bsl.readCommonModuleFlags();
				return [];
			} }),
			rule('c', { sourceKinds: ['metadata'], requires: ['metadata.owner'], check: async ctx => {
				assert.equal((await ctx.metadata.owner()).status, 'skipped');
				return [];
			} }),
		];
		const result = await engine.checkTarget(e.project, { ...e.target, sourceKind: 'metadata' }, provider,
			definitions, { a: effective, b: effective, c: effective }, token, () => 0);
		assert.deepEqual(result.pairs.map(pair => [pair.status, pair.error?.code]),
			[['unsupported', 'unsupportedSource'], ['unsupported', 'unsupportedSource'], ['completed', undefined]]);
		assert.deepEqual(relatedReads, []);
	});

	test('API 3: метаданные BSL разделяются без учёта регистра и учитываются у каждого потребителя', async () => {
		const related = identity.canonicalFileUri(projects.fileUri(await e.write('Catalogs/Goods.xml')));
		const requests: string[] = [];
		const readMetadataOwner: NonNullable<SourceProvider['readMetadataOwner']> = async () => {
			requests.push('owner');
			return { status: 'skipped', reason: 'Нет владельца' };
		};
		const readMetadataMembers: NonNullable<SourceProvider['readMetadataMembers']> = async (_project, _target, object, _section, fileVersion) => {
			assert.ok(typeof object === 'string');
			requests.push(object);
			await fileVersion(related);
			const type = await resolveValueType({ types: ['xs:string'] });
			return { status: 'ready', complete: true, members: [{ name: 'Код', aliases: ['Code'], kind: 'standardAttribute', origin: 'test', type }] };
		};
		const definitions = ['a', 'b'].map(id => rule(id, { requires: ['metadata.owner', 'metadata.members'], check: async ctx => {
			assert.equal((await ctx.metadata.owner()).status, 'skipped');
			const value = await ctx.metadata.members(id === 'a' ? 'Catalog.Goods' : 'CATALOG.goods');
			assert.equal(value.status, 'ready');
			assert.deepEqual(value.members.map(member => [member.name, member.aliases]), [['Код', ['Code']]]);
			return [];
		} }));
		const { pairs } = await engine.checkTarget(e.project, e.target,
			Object.assign(new BslSourceProvider(), { readMetadataOwner, readMetadataMembers }),
			definitions, { a: effective, b: effective }, token, () => 0);
		assert.deepEqual(requests, ['owner', 'Catalog.Goods']);
		for (const pair of pairs) {
			assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
			assert.deepEqual(pair.dependencies, [{ uri: related, version: await versions.persistedVersion(related), generation: 0 }]);
		}
	});

	test('API 3: отсутствие поставщика метаданных BSL отличается от ошибки его чтения', async () => {
		const definition = rule('owner', { requires: ['metadata.owner', 'metadata.members'], check: async ctx => {
			assert.equal((await ctx.metadata.owner()).status, 'skipped');
			assert.equal((await ctx.metadata.members('Catalog.Goods')).status, 'skipped');
			return [];
		} });
		assert.equal((await run([definition])).pairs[0].status, 'completed');
		const broken = Object.assign(new BslSourceProvider(), { async readMetadataOwner() { throw new Error('Нет доступа'); } });
		const { pairs } = await engine.checkTarget(e.project, e.target, broken, [definition], { owner: effective }, token, () => 0);
		assert.equal(pairs[0].error?.code, 'sourceReadFailed');
	});

	test('API 3: снятие скобок сохраняет исходный операнд и ссылку на привязку, отмена проверяется на каждом уровне', async () => {
		const text = queryModule('SELECT A.Code FROM Source AS A WHERE ((A.Code)) = &Code');
		const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
		let checks = 0;
		let cancelling = false;
		const cancellation = {
			onCancellationRequested: token.onCancellationRequested,
			get isCancellationRequested() { return cancelling && ++checks === 2; },
		};
		const [pair] = await targetRunner.runTarget(data, [{ id: 'groups', definitionRevision: 1, settings: effective }],
			() => rule('groups', { requires: ['sdbl.packages', 'sdbl.unwrapGroups'], check: async ctx => {
				const { unwrapGroups } = ctx.sdbl;
				assert.equal(unwrapGroups(undefined), undefined);
				assert.equal(unwrapGroups(null), null);
				const result = await ctx.sdbl.packages({ include: { semantics: { facts: [] } } });
				assert.equal(result.status, 'ready');
				const { where } = result.packages[0].semantics.scopes[0];
				assert.equal(where?.expression.kind, 'binary');
				const outer = where.expression.left;
				assert.equal(outer.kind, 'group');
				assert.equal(outer.expression.kind, 'group');
				const inner = outer.expression.expression;
				assert.strictEqual(unwrapGroups(outer), inner);
				assert.strictEqual(unwrapGroups(inner), inner);
				assert.strictEqual(unwrapGroups(where.expression), where.expression);
				assert.strictEqual(where.fields[0].field, inner);
				assert.ok(where.operands.some(operand => operand.expression === outer));
				cancelling = true;
				assert.throws(() => unwrapGroups(outer), { code: 'cancelled' });
				cancelling = false;
				return [];
			} }), token, () => cancellation, async () => ({ kind: 'bsl', uri: e.target.uri, version: '1', text }));
		assert.equal(pair.status, 'completed', pair.error?.message ?? 'Группы');
		assert.equal(checks, 2);
	});

	test('Отмена одного правила не отменяет общий семантический анализ', async () => {
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const result = await run([rule('cancel-semantic', { check: async ctx => {
				cancellation.cancel();
				await ctx.sdbl.packages({ include: { semantics: { facts: [] } } });
				return [];
			} }), rule('next-semantic', { check: async ctx => {
				await ctx.sdbl.packages({ include: { semantics: { facts: [] } } });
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
			const analysis = await ctx.sdbl.packages({ include: { summary: true } });
			assert.equal(analysis.status, 'ready');
			assert.deepEqual(analysis.skippedPackages, []);
			assert.deepEqual(analysis.packages.map(pkg => pkg.summary.tempTableNames.map(name => name.text)), [['ВТ'], ['ВТ2']]);
			return [];
		} })]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['completed']);
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const cancelled = await run([rule('cancel-query', { check: async ctx => {
				cancellation.cancel();
				await ctx.sdbl.packages({ include: { summary: true } });
				return [];
			} }), rule('next-query', { check: async ctx => {
				const analysis = await ctx.sdbl.packages({ include: { summary: true } });
				assert.equal(analysis.status, 'ready');
				assert.deepEqual(analysis.packages.map(pkg => pkg.summary.sourceCount), [1, 2]);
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
			const definition = rule('semantics', { requires: ['sdbl.packages'], check: semanticsConsumer });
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
				await context.sdbl.packages({ include: { summary: true } });
				assert.equal((await context.sdbl.packages({ include: { semantics: { facts: [] } } })).status, 'ready');
				return [];
			} });
			const first = await engine.checkTarget(e.project, e.target, queryProvider, [legacy], { old: effective }, token, () => 0);
			assert.equal(first.pairs[0].status, 'completed', first.pairs[0].error?.message ?? 'Host legacy result');
			assert.deepEqual(requests, []);
			const definitions = ['semantic-a', 'semantic-b'].map(id => rule(id, {
				requires: ['sdbl.packages', 'checkCancellation'], check: semanticsConsumer,
			}));
			const settings = (phase: string) => ({ ...effective, options: { metadata: true, metadataFirst, phase } });
			const result = await engine.checkTarget(e.project, e.target, queryProvider, definitions,
				{ 'semantic-a': settings('first'), 'semantic-b': settings('neighbor') }, token, () => 0);
			for (const pair of result.pairs) {
				assert.equal(pair.status, 'completed', pair.error?.message ?? 'Host result');
				assert.equal(pair.issues.length, 1);
				assert.deepEqual(pair.issues[0].location.range, semanticsConsumer.expectedRange);
				assert.match(pair.issues[0].message, /Неоднозначное поле «Склад».*«А».*«Б»/u);
			}
			assert.equal(semanticAnalyses, 4);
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
			const result = await ctx.sdbl.packages({ include: { semantics: { metadata: true } } });
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.packages[0].semantics.nameProblems.map(problem => problem.kind), [kind, kind]);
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
		computeLayout = true;
		failAnalysis = true;
		const check: RuleDefinition['check'] = async ctx => { await ctx.bsl.tokens({ filter: { kinds: ['comment'] } }); return []; };
		const result = await run([rule('a', { check }), rule('b', { check }), rule('c', { check: async ctx => {
			await ctx.read();
			return [];
		} })]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['error', 'error', 'completed']);
		assert.equal(analyses, 1);
	});

	test('#69: resolveLocations объединяет новые пути, сохраняя порядок и исходные URI', async () => {
		const target = new sources.TargetSources(e.project, e.target, provider, () => 0, sources.createConfigurationCache());
		const files = await Promise.all(['A.xml', 'B.xml'].map(name => e.write(name)));
		const [a, b] = files.map(projects.fileUri), alias = a.replace('A.xml', '%41.xml');
		const missing = projects.fileUri(path.join(e.dir, 'Missing.xml'));
		const request = { kind: 'resolveLocations', uris: [b, missing, a, alias, e.target.uri], optional: true } as const;
		const calls = sourceCalls();
		try {
			const result = await target.request(request, token, token, 'a');
			assert.deepEqual(result, [b, a, alias, e.target.uri].map(raw => [raw, identity.canonicalFileUri(raw)]));
			assert.deepEqual(files.map(calls.stat), [1, 1]);
			assert.equal(calls.stats(e.root).length, 3);
			await target.request(request, token, token, 'b');
			assert.equal(calls.stats(e.root).length, 3);
		} finally { calls.restore(); }
	});

	test('Локации и чтения стороннего файла используют общую версию и отдельные зависимости правил', async () => {
		const uri = identity.canonicalFileUri(projects.fileUri(await e.write('Related.bsl')));
		const location = { ...e.issue().location, uri };
		const located = rule('a', { check: () => [{ message: 'Связанный файл', location, relatedLocations: [location] }] });
		let snapshot: unknown;
		const read = rule('b', { check: async ctx => {
			const [first, second] = await Promise.all([ctx.readRelated(uri), ctx.readRelated(uri)]);
			assert.strictEqual(first, second);
			assert.strictEqual(first, await ctx.readRelated(uri));
			assert.ok(Object.isFrozen(first));
			snapshot = first;
			return [{ message: 'Связанный файл', location }];
		} });
		await run([located, { ...located, id: 'b' }]);
		assert.deepEqual(relatedReads, []);
		assert.deepEqual(ownershipChecks, [uri]);
		ownershipChecks.length = 0;
		const skipped = rule('c', { check: async ctx => {
			assert.strictEqual(await ctx.readRelated(uri), snapshot);
			return { status: 'skipped' };
		} });
		const result = await run([located, read, skipped, rule('d')]);
		assert.deepEqual(result.pairs.map(pair => pair.status), ['completed', 'completed', 'skipped', 'completed']);
		assert.deepEqual(ownershipChecks, [uri]);
		assert.deepEqual(relatedRequests, [uri]);
		assert.deepEqual(relatedReads, [uri]);
		const expected = [{ uri, version: await versions.persistedVersion(uri), generation: 0 }];
		assert.deepEqual(result.pairs.map(pair => pair.dependencies), [expected, expected, expected, []]);
	});

	test('Отказ readRelated сохраняется для следующего правила и виден исполнителю без await', async () => {
		const uri = identity.canonicalFileUri(projects.fileUri(await e.write('Related.bsl')));
		failRelatedRead = true;
		const { pairs } = await run([
			rule('a', { check: ctx => { void ctx.readRelated(uri).catch(() => {}); return []; } }),
			rule('b', { check: async ctx => { await ctx.readRelated(uri); return []; } }),
			rule('c'),
		]);
		assert.deepEqual(pairs.map(pair => [pair.status, pair.error?.code]),
			[['error', 'sourceReadFailed'], ['error', 'sourceReadFailed'], ['completed', undefined]]);
		assert.deepEqual(ownershipChecks, [uri]);
		assert.deepEqual(relatedRequests, [uri]);
		assert.deepEqual(relatedReads, [uri]);
	});
});
