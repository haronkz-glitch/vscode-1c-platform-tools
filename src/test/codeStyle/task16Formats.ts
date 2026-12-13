import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type * as vscode from 'vscode';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { keyOfPath } from '../../features/codeStyle/core/identity';
import type { ProjectRef, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { GitStatusProvider } from '../../features/codeStyle/git/gitStatus';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { treeRoutes, treeScope } from '../../features/codeStyle/sources/metadata/metadataTreeScope';
import { prepareProjectSources } from '../../features/codeStyle/sources/project/projectSource';
import { loadProjectMetadataTree, projectMetadataTreeParams } from '../../features/metadata/metadataTreeService';
import { externalEntry, type ExternalRoot } from '../../shared/projectLayout';
import { token } from './helpers';

const exec = promisify(execFile);

async function checkChangedMetadata(project: ProjectRef, provider: MetadataSourceProvider, object: TargetDescriptor,
	configuration: TargetDescriptor, report: TargetDescriptor): Promise<void> {
	const git = (...args: string[]) => exec('git', ['-C', project.root, ...args], { windowsHide: true });
	const readGit = new GitStatusProvider();
	const objectFile = object.metadata!.objectFile;
	assert.ok(object.name);
	const moduleDirectory = object.format === 'designer'
		? path.join(path.dirname(objectFile), object.name, 'Ext') : path.dirname(objectFile);
	const auxiliary = path.join(moduleDirectory, 'Auxiliary.xml');
	const module = path.join(moduleDirectory, 'Module.bsl');
	await fs.mkdir(moduleDirectory, { recursive: true });
	await fs.writeFile(auxiliary, '<Auxiliary/>');
	await fs.writeFile(module, '');
	await git('init', '-q');
	await git('add', '.');
	await git('-c', 'user.name=Code Style Test', '-c', 'user.email=code-style@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Baseline');
	try {
		const repository = { root: project.root, key: keyOfPath(project.root) };
		const select = async (expected: TargetDescriptor[], sourceKeys?: string[], complete = true) => {
			const result = await readGit.status(repository);
			assert.equal(result.state, 'available');
			const changed = new ChangedTargets(project, result.snapshot.paths.values());
			const selected = (sourceKeys ?? [object.sourceKey, report.sourceKey]).filter(key => changed.hasSource(key, 'metadata'));
			const inventory = await provider.enumerate(project, {
				sourceKeys: selected, allowsTarget: target => changed.allows(target),
			}, token);
			assert.equal(inventory.complete, complete, JSON.stringify(inventory.errors));
			if (!complete) { assert.ok(inventory.errors.some(error => error.code === 'metadataTargetFailed')); }
			assert.deepEqual(inventory.targets.map(target => target.targetKey).sort(), expected.map(target => target.targetKey).sort());
			return inventory.targets;
		};
		await fs.appendFile(module, '\n');
		await select([]);
		await fs.appendFile(objectFile, '\n');
		const [selected] = await select([object]);
		assert.equal((await provider.read(project, selected, token)).dto?.internalName, object.name);
		await git('restore', '--', path.relative(project.root, objectFile));
		await fs.unlink(auxiliary);
		await select([object]);
		const configurationFile = configuration.metadata!.objectFile;
		await fs.appendFile(configurationFile, '\n');
		await fs.appendFile(report.metadata!.objectFile, '\n');
		await select([object, configuration, report]);
		await select([object, configuration], [object.sourceKey]);
		await fs.unlink(objectFile);
		await select([configuration, report], undefined, false);
		const entryText = await fs.readFile(configurationFile, 'utf8');
		const reference = object.format === 'designer' ? `<CommonModule>${object.name}</CommonModule>` :
			`<commonModules>CommonModule.${object.name}</commonModules>`;
		assert.ok(entryText.includes(reference));
		await fs.writeFile(configurationFile, entryText.replace(reference, ''));
		await select([configuration, report]);
		await git('restore', '--', '.');
		await select([]);
	} finally { readGit.dispose(); }
}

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
	const primaryObject = all.targets.find(t => t.sourceKey === main.key && t.objectType === 'CommonModule')!;
	const primaryEntry = all.targets.find(t => t.sourceKey === main.key && t.isSourceRoot)!;
	const report = all.targets.find(t => t.objectType === 'ExternalReport')!;
	await checkChangedMetadata(project, provider, primaryObject, primaryEntry, report);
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
