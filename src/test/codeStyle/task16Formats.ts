import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { keyOfPath } from '../../features/codeStyle/core/identity';
import type { ProjectRef } from '../../features/codeStyle/core/types';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadataSource';
import { treeRoutes, treeScope } from '../../features/codeStyle/sources/metadataTreeScope';
import { prepareProjectSources } from '../../features/codeStyle/sources/projectSource';
import { loadProjectMetadataTree, projectMetadataTreeParams } from '../../features/metadata/metadataTreeService';
import { externalEntry, type ExternalRoot } from '../../shared/projectLayout';
import { token } from './helpers';

export async function checkScopedMetadata(original: ProjectRef, context: vscode.ExtensionContext): Promise<void> {
	const format = original.layout.configuration!.format;
	const external = async (kind: 'processor' | 'report', name: string): Promise<ExternalRoot> => {
		const dir = path.join(original.root, name);
		const source = { kind, format, dir, name, file: name };
		const type = kind === 'processor' ? 'ExternalDataProcessor' : 'ExternalReport';
		const file = externalEntry(source);
		await fs.mkdir(path.dirname(file), { recursive: true });
		const uuid = 'a1223131-042c-47df-b467-878074e1fec5';
		await fs.writeFile(file, format === 'designer'
			? `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><${type} uuid="${uuid}"><Properties><Name>${name}</Name></Properties></${type}></MetaDataObject>`
			: `<mdclass:${type} xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${uuid}"><name>${name}</name></mdclass:${type}>`);
		return source;
	};
	const project = { ...original, layout: { ...original.layout,
		processors: [await external('processor', 'Import')], reports: [await external('report', 'Balances')] } };
	const provider = new MetadataSourceProvider(context);
	const paths = prepareProjectSources(project);
	const extension = paths.roots.find(s => s.kind === 'extension')!;
	const main = paths.roots.find(s => s.kind === 'configuration')!;
	const all = await provider.enumerate(project, {}, token);
	assert.ok(all.complete, JSON.stringify(all.errors));
	assert.equal(new Set(all.targets.map(t => t.sourceKey)).size, 4);
	const expectSubset = async (sourceKeys: string[], current: ProjectRef = project) => {
		const inventory = await provider.enumerate(current, { sourceKeys }, token);
		assert.ok(inventory.complete, JSON.stringify(inventory.errors));
		assert.deepEqual(inventory.targets, all.targets.filter(t => sourceKeys.includes(t.sourceKey)));
		return inventory.targets;
	};
	await expectSubset([main.key]);
	for (const source of paths.roots.filter(s => s.kind === 'processor' || s.kind === 'report')) {
		const [target] = await expectSubset([source.key]);
		assert.equal((await provider.read(project, target, token)).dto?.internalName, target.name);
	}
	const processor = paths.roots.find(s => s.kind === 'processor')!;
	await expectSubset([extension.key, processor.key]);
	const [route] = treeRoutes([extension], main);
	const scope = await treeScope(project, route, paths, await paths.trustedRoots());
	const params = await projectMetadataTreeParams(project.root, { scope, storage: context.storageUri!.fsPath });
	assert.deepEqual(params.cfeDirs, format === 'designer' ? [path.relative(project.root, extension.root)] : []);
	assert.deepEqual(params.epfDirs, []);
	assert.deepEqual(params.erfDirs, []);
	assert.equal(params.projectRoot, project.root);
	if (format === 'designer') { assert.deepEqual(await fs.readdir(params.cfDir!), []); }
	else { assert.equal(path.resolve(project.root, params.cfDir!), path.dirname(extension.root)); }
	for (const dir of [params.epfDir!, params.erfDir!]) { assert.deepEqual(await fs.readdir(dir), []); }
	const versions = new Map<string, string>();
	const dto = await loadProjectMetadataTree(context, project.root, token, versions, scope);
	assert.deepEqual(dto.sources.map(s => [s.kind, keyOfPath(path.resolve(project.root, s.configurationXmlRelativePath))]),
		[['extension', keyOfPath(extension.entry)]]);
	assert.deepEqual([...versions.keys()].sort(), all.targets.filter(t => t.sourceKey === extension.key)
		.map(t => keyOfPath(t.metadata!.objectFile)).sort());
	await expectSubset([extension.key]);
	assert.deepEqual((await provider.enumerate(project, {}, token)).targets, all.targets);
	await fs.writeFile(main.entry, '<invalid');
	await expectSubset([extension.key]);
	if (format === 'designer') {
		const child = path.join(project.root, 'SeparateEDT');
		const entry = path.join(child, 'src', 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(entry), { recursive: true });
		await fs.writeFile(entry, '<invalid');
		await expectSubset([extension.key, processor.key], { ...project, excludedRoots: [child] });
	}
}
