import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callSyntax } from '../../features/codeStyle/analysis/bsl/callSyntax';
import { normalizeBslCallsSelection } from '../../features/codeStyle/ruleApi/bslCallsSelection';
import { projectCallSyntax } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { BslCallSyntaxSelection } from '../../features/codeStyle/contracts/bslCalls';
import { createModuleInfo } from '../../features/codeStyle/analysis/bsl/moduleInfo';
import { projectKeyOf, sourceKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { SourceRef } from '../../features/codeStyle/contracts/targets';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { sourceDirectory } from '../../shared/objectPaths';
import { externalDirectory, externalEntry, sourceEntry, type SourceFormat } from '../../shared/projectLayout';
import { unusedContextMethods, effective, token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

export interface ModuleFixture {
	name?: string;
	format?: SourceFormat;
	extension?: boolean;
	external?: 'processor' | 'report';
	relative?: string;
	flags?: Awaited<ReturnType<RuleContext['readCommonModuleFlags']>>;
}

export function observeSyntax(ctx: RuleContext, after: () => void): RuleContext['analyzeBslCalls'] {
	return (async (selection: BslCallSyntaxSelection) => {
		const result = await ctx.analyzeBslCalls(selection);
		after();
		return result;
	}) as RuleContext['analyzeBslCalls'];
}

export function bspContext(...args: Parameters<typeof bspFixture>) {
	return bspFixture(...args).context;
}

export function bspFixture(lines: readonly string[], fixture: ModuleFixture = {},
	options: RuleContext['settings']['options'] = {}) {
	const { name, format = 'designer', extension = false, external, flags } = fixture;
	const root = path.resolve('Проект проверки');
	const dir = path.join(root, 'Источник');
	const layoutRoot = { dir, format, name: 'Тестовые данные', isExtension: extension };
	const externalRoot = external && { dir, format, kind: external, name: 'ВнешнийОбъект', file: 'ВнешнийОбъект' };
	const sourceRoot = externalRoot ? externalDirectory(externalRoot) : sourceDirectory(layoutRoot);
	const projectKey = projectKeyOf(root);
	const sourceDescriptor = {
		projectKey, root: sourceRoot, kind: external ?? (extension ? 'extension' : 'configuration'), format,
		entry: externalRoot ? externalEntry(externalRoot) : sourceEntry(layoutRoot),
	} as const;
	const source: SourceRef = { ...sourceDescriptor, key: sourceKeyOf({ key: projectKey }, sourceDescriptor) };
	const ext = format === 'designer' ? 'Ext/Module.bsl' : 'Module.bsl';
	const module = fixture.relative ?? (name ? `CommonModules/${name}/${ext}` : 'Module.bsl');
	const file = path.join(sourceRoot, module);
	const uri = fileUri(file);
	const snapshot = { kind: 'bsl', uri, version: '1', text: lines.join('\n') } as const;
	const project: RuleContext['project'] = { key: projectKey, root, candidate: false, excludedRoots: [], layout: {
		...(extension || external ? {} : { configuration: layoutRoot }),
		extensions: extension ? [layoutRoot] : [], testExtensions: [], others: [],
		processors: externalRoot?.kind === 'processor' ? [externalRoot] : [],
		reports: externalRoot?.kind === 'report' ? [externalRoot] : [], testProcessors: [], externals: [], subProjects: [],
	} };
	const target: RuleContext['target'] = { uri, sourceRoot, sourceKey: source.key, sourceKind: 'bsl', targetKey: targetKeyOf(source, 'bsl', file),
		projectKey, format, sourceVersion: snapshot.version };
	const { moduleInfo } = createModuleInfo(project, target);
	let analysis: ReturnType<typeof analyzeBsl> | undefined;
	const getAnalysis = () => analysis ??= analyzeBsl(snapshot, token);
	const context: RuleContext = {
		...unusedContextMethods,
		...ruleCancellation(token),
		project, target, moduleInfo,
		readCommonModuleFlags: async () => name ? flags : undefined,
		sourceVersion: snapshot.version,
		settings: { ...effective, options },
		read: async () => snapshot,
		analyzeBslCalls: (async (selection: BslCallSyntaxSelection) => {
			const normalized = normalizeBslCallsSelection(selection);
			assert.equal(normalized.resolve, 'syntax');
			const bsl = getAnalysis();
			if (bsl.status !== 'ready') { return bsl; }
			return projectCallSyntax(normalized, callSyntax(bsl.model, moduleInfo(), context.checkCancellation), context.checkCancellation);
		}) as RuleContext['analyzeBslCalls'],
		readConfiguration: async () => assert.fail('Не требуется чтение конфигурации'),
	};
	return { context, getAnalysis };
}
