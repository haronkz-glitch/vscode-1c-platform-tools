import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { sourceCalls } from './sourceCalls';
import * as vscode from 'vscode';
import * as layout from '../../shared/projectLayout';
import { sourceDirectory } from '../../shared/objectPaths';
import { fileStatVersion } from '../../shared/fileVersion';
import * as identity from '../../features/codeStyle/core/identity';
import * as projectSource from '../../features/codeStyle/sources/project/projectSource';
import * as sourcePaths from '../../features/codeStyle/sources/project/sourcePaths';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import { deepestProject, detectWorkspaceProjects, type WorkspaceProjectsSnapshot } from '../../shared/workspaceProjects';
import { describeSources } from '../../features/codeStyle/sources/project/sourceSettings';
import { loadSubject } from './loadSubject';
import * as assert from 'node:assert';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import fs from 'node:fs/promises';
import { sourceRoots, sourceForFile, fileUri, filePath } from '../../features/codeStyle/sources/project/projectSource';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { environment, token, type Environment } from './helpers';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { task20Project } from './task20Fixtures';
suite('Code Style: проекты', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	test('#71: до чтения отклоняются чужой адрес, исключение и неверный владелец', async () => {
		const excluded = path.join(e.dir, 'Nested');
		const target = new TargetInputs({ ...e.project, excludedRoots: [excluded] }, e.target, () => 0);
		const calls = sourceCalls();
		try {
			for (const uri of ['untitled:test', fileUri(path.join(e.root, 'outside.xml')), fileUri(path.join(excluded, 'A.xml'))]) {
				assert.throws(() => target.file(target.resolve(uri)), /файловый URI|вне разрешённой области/);
			}
			assert.throws(() => target.resolve(e.target.uri, 'foreign'), { code: 'unsupportedSource' });
			assert.deepStrictEqual(calls.stats(e.root), []);
		} finally { calls.restore(); }
	});

	test('#71: недоступный корень и каталог вместо файла не дают подтверждённого пропуска', async () => {
		const inputs = new TargetInputs(e.project, e.target, () => 0);
		await fs.unlink(path.join(e.dir, 'Configuration.xml'));
		const root = inputs.file(inputs.resolve(fileUri(path.join(e.dir, 'Configuration.xml'))));
		await assert.rejects(root.version, { code: 'sourceReadFailed' });
		assert.strictEqual(root.value, undefined);
		const directory = inputs.file(inputs.resolve(fileUri(e.dir)));
		await assert.rejects(directory.version, { code: 'unsupportedSource' });
		assert.strictEqual(directory.value, undefined);
	});

	test('Настройки исключений применяются при подготовке нового набора источников', async () => {
		const file = await e.write('New/C.xml');
		const prepare = () => projectSource.prepareProjectSources(e.project).resolve(file);
		assert.equal(prepare().admit().key, e.target.sourceKey);
		const config = mock.method(vscode.workspace, 'getConfiguration', () => ({
			get: (key: string, fallback: unknown) => key === 'artifacts.exclude' ? ['New'] : fallback,
		} as vscode.WorkspaceConfiguration));
		try { assert.throws(() => prepare().admit(e.target.sourceKey), /разрешённой области/); }
		finally { config.mock.restore(); }
	});
	test('Отсутствующий обычный файл появляется в следующей выборке', async () => {
		const uri = fileUri(path.join(e.dir, 'New', 'A.xml'));
		const read = () => {
			const inputs = new TargetInputs(e.project, e.target, () => 0);
			return inputs.file(inputs.resolve(uri, e.target.sourceKey));
		};
		const missing = read();
		await assert.rejects(missing.version, { code: 'ENOENT' });
		assert.equal(missing.value, null);
		await e.write('New/A.xml');
		assert.equal(await read().version, await versions.persistedVersion(uri));
	});
	test('0018: незавершённый snapshot дополняется известными проектами и кандидатами', async () => {
		let requests = 0;
		const known = { root: e.root, configuration: e.project.layout.configuration };
		const subject = await loadSubject<typeof projectSource>('sources/project/projectSource.ts', {
			'../../core/sourcePlatform': { sourcePlatform: { ...sourcePlatform } }, './sourcePaths': sourcePaths, 'node:path': path, vscode,
			'../../../../shared/projectLayout': { ...layout, resolveProjectLayout: async () => e.project.layout },
			'../../../../shared/objectPaths': { sourceDirectory },
			'../../../../shared/fileVersion': { fileStatVersion },
			'../../../../shared/workspaceProjects': {
				projectsSnapshot: () => ({ complete: false, projects: [], candidates: [] }),
				listProjects: async () => { requests++; return []; }, listCandidates: async () => { requests++; return [known]; },
				projectRootKey: identity.projectKeyOf, deepestProject,
			}, '../../core/identity': identity,
		});
		const project = await subject.projectByExplicitRoot(e.root);
		assert.ok(project?.candidate);
		assert.strictEqual(requests, 2);
		assert.strictEqual(await subject.projectByExplicitRoot(e.root + '-unknown'), undefined);
		await assert.rejects(() => fs.stat(path.join(e.root, 'packagedef')));
	});
	test('0019: Граница вложенного проекта', async () => {
		const nested = path.join(e.dir, 'nested');
		await fs.mkdir(nested);
		const file = path.join(nested, 'Module.bsl');
		await fs.writeFile(file, '');
		const project = { ...e.project, excludedRoots: [nested] };
		assert.strictEqual(sourceForFile(project, file), undefined);
		assert.throws(() => projectSource.prepareProjectSources(project).resolve(file).admit());
		assert.ok(sourceForFile(project, path.join(e.dir, 'CommonModules/Test/Ext/Module.bsl')));
	});
	test('0020: Идентичность источников и формат EDT', () => {
		const configuration = e.project.layout.configuration!;
		const project = { ...e.project, layout: { ...e.project.layout,
				extensions: [{ ...configuration, dir: path.join(e.root, 'extension'), isExtension: true }],
				others: [{ ...configuration, dir: path.join(e.root, 'edt'), format: 'edt' as const }],
				processors: [{ dir: path.join(e.root, 'processor'), format: 'designer' as const, kind: 'processor' as const, name: 'Test', file: 'Test' }] } };
		const sources = sourceRoots(project);
		assert.strictEqual(sources.length, 4);
		assert.strictEqual(new Set(sources.map(s => s.key)).size, 4);
		assert.strictEqual(new Set(sources.map(s => targetKeyOf(s, 'bsl', path.join(s.root, 'Module.bsl')))).size, 4);
		assert.strictEqual(sources.find(s => s.format === 'edt')?.entry, path.join(e.root, 'edt', 'src', 'Configuration', 'Configuration.mdo'));
	});
	test('0021: Запрет выхода за границы проекта', async () => {
		assert.strictEqual(filePath('untitled:test'), undefined);
		const inputs = new TargetInputs(e.project, e.target, () => 0);
		assert.throws(() => inputs.resolve('https://example.com/test'));
		assert.throws(() => inputs.resolve(fileUri(e.dir + '-neighbor/Module.bsl')));
		const outside = path.join(e.root, 'outside');
		await fs.mkdir(outside);
		await fs.writeFile(path.join(outside, 'Module.bsl'), '');
		assert.throws(() => inputs.resolve(fileUri(path.resolve(e.dir, '../outside/Module.bsl'))),
			/Путь вне разрешённой области источника/);
	});
	test('0022: EDT проверяет BSL только внутри src', async () => {
		const configuration = { ...e.project.layout.configuration!, dir: e.dir, format: 'edt' as const };
		const project = { ...e.project, layout: { ...e.project.layout, configuration } };
		const moduleUri = fileUri(await e.write('src/CommonModules/Пример/Module.bsl'));
		const scriptUri = fileUri(await e.write('scripts/build.bsl'));
		const provider = new BslSourceProvider();
		const full = await provider.enumerate(project, {}, token);
		assert.deepStrictEqual(full.targets.map(target => target.uri), [moduleUri]);
		const partial = await provider.enumerate(project, { files: [scriptUri] }, token);
		assert.deepStrictEqual(partial.targets, []);
		assert.throws(() => new TargetInputs(project, e.target, () => 0).resolve(scriptUri));
	});
	test('ID-020-08-0014 ID-020-08-0016 ID-020-08-0017: дополнительные выгрузки принадлежат родителю до появления packagedef', async () => {
		const f = await task20Project();
		const folders = [f.parent, f.standalone].map(root => ({ root, name: path.basename(root) }));
		let snapshot!: WorkspaceProjectsSnapshot;
		const discover = async () => {
			layout.invalidateProjectLayout();
			snapshot = await detectWorkspaceProjects(folders);
		};
		const subject = await loadSubject<typeof projectSource>('sources/project/projectSource.ts', {
			'../../core/sourcePlatform': { sourcePlatform: { ...sourcePlatform } }, './sourcePaths': sourcePaths, 'node:path': path, vscode,
			'../../../../shared/projectLayout': layout, '../../../../shared/objectPaths': { sourceDirectory },
			'../../../../shared/fileVersion': { fileStatVersion }, '../../core/identity': identity,
			'../../../../shared/workspaceProjects': {
				projectsSnapshot: () => snapshot, projectRootKey: identity.projectKeyOf, deepestProject,
			},
		});
		try {
			await discover();
			assert.deepStrictEqual(new Set((await subject.projectsForWorkspace()).map(project => project.key)),
				new Set([f.parent, f.nested, f.standalone].map(identity.keyOfPath)));
			const parent = (await subject.projectByExplicitRoot(f.parent))!;
			assert.deepStrictEqual(parent.excludedRoots.map(identity.keyOfPath), [identity.keyOfPath(f.nested)]);
			const extras = describeSources(parent, []).sources.filter(source => source.kind === 'configuration' && !source.primary);
			assert.equal(extras.length, 4);
			assert.equal(new Set(extras.map(extra => extra.sourceKey)).size, 4);
			assert.ok(extras.every(extra => extra.enabled));
			assert.ok(extras.some((extra, index) => extras.slice(index + 1).some(other => extra.name === other.name && extra.root !== other.root)));
			const owners = async (root: string) => (await subject.projectsForWorkspace())
				.filter(project => subject.sourceForFile(project, f.module(root))).map(project => project.key);
			for (const root of f.extras) {
				const candidate = snapshot!.candidates.find(item => layout.sameOrUnder(item.configuration.dir, root))!;
				assert.ok(candidate, JSON.stringify({ root, entries: snapshot.candidates.map(item => item.configuration.dir) }));
				assert.ok(layout.sameOrUnder(subject.settingsProjectForSelection(candidate.root, snapshot)!.root, f.parent));
				assert.strictEqual(await subject.projectByExplicitRoot(candidate.root), undefined);
				assert.deepStrictEqual(await owners(root), [identity.keyOfPath(f.parent)]);
			}
			assert.equal(await subject.projectByExplicitRoot(path.join(f.parent, 'unknown')), undefined);
			const edt = f.extras[3];
			await fs.writeFile(f.packagedef(edt), f.manifest);
			await discover();
			assert.deepStrictEqual(await owners(edt), [identity.keyOfPath(edt)]);
			assert.ok((await subject.projectByExplicitRoot(f.parent))?.excludedRoots.map(identity.keyOfPath).includes(identity.keyOfPath(edt)));
			await fs.unlink(f.packagedef(edt));
			await discover();
			assert.deepStrictEqual(await owners(edt), [identity.keyOfPath(f.parent)]);
			await fs.rm(edt, { recursive: true });
			await discover();
			assert.equal(describeSources((await subject.projectByExplicitRoot(f.parent))!, []).sources
				.filter(source => source.kind === 'configuration' && !source.primary).length, 3);
		} finally {
			layout.invalidateProjectLayout();
			await f.cleanup();
		}
	});
});
