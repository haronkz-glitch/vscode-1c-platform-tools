import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { createBranchTracker } from '../../features/codeStyle/analysis/bsl/branchTracker';
import { createModuleInfo } from '../../features/codeStyle/analysis/bsl/moduleInfo';
import { projectKeyOf, sourceKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { DependencySnapshot, RuleContext, SourceRef } from '../../features/codeStyle/core/types';
import { filePath, fileUri } from '../../features/codeStyle/sources/projectSource';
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
	properties?: string;
}

export function bspContext(lines: readonly string[], fixture: ModuleFixture = {},
	options: RuleContext['settings']['options'] = {}): RuleContext {
	const { name, format = 'designer', extension = false, external, properties } = fixture;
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
	function readRelated(related: string): Promise<DependencySnapshot>;
	function readRelated(related: string, readOptions: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
	async function readRelated(related: string, readOptions?: { readonly optional: true }): Promise<DependencySnapshot | undefined> {
		const relative = format === 'designer' ? `CommonModules/${name}.xml` : `CommonModules/${name}/${name}.mdo`;
		assert.ok(name, related);
		assert.equal(filePath(related), filePath(fileUri(path.join(sourceRoot, relative))));
		assert.equal(readOptions?.optional, true);
		if (properties === undefined) { return undefined; }
		const text = format === 'designer' ? `<MetaDataObject><CommonModule><Properties>${properties}</Properties></CommonModule></MetaDataObject>`
			: `<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">${properties}</mdclass:CommonModule>`;
		return { uri: related, text, version: '1' };
	}
	const project: RuleContext['project'] = { key: projectKey, root, candidate: false, excludedRoots: [], layout: {
		...(extension || external ? {} : { configuration: layoutRoot }),
		extensions: extension ? [layoutRoot] : [], testExtensions: [], others: [],
		processors: externalRoot?.kind === 'processor' ? [externalRoot] : [],
		reports: externalRoot?.kind === 'report' ? [externalRoot] : [], testProcessors: [], externals: [], subProjects: [],
	} };
	const target: RuleContext['target'] = { uri, sourceRoot, sourceKey: source.key, sourceKind: 'bsl', targetKey: targetKeyOf(source, 'bsl', file),
		projectKey, format, sourceVersion: snapshot.version };
	const { moduleInfo, readCommonModuleFlags } = createModuleInfo(project, target);
	return {
		...unusedContextMethods,
		...ruleCancellation(token),
		project, target, moduleInfo, createBranchTracker,
		readCommonModuleFlags: () => readCommonModuleFlags(readRelated),
		sourceVersion: snapshot.version,
		settings: { ...effective, options },
		read: async () => snapshot,
		analyzeBsl: async () => analyzeBsl(snapshot, token),
		analyzeQueries: async () => assert.fail('Правило запросило анализ запросов'),
		analyzeQuerySemantics: async () => assert.fail('Правило запросило семантический анализ запросов'),
		readConfiguration: async () => assert.fail('Не требуется чтение конфигурации'),
		readRelated,
	};
}
