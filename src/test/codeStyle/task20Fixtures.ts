import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import * as identity from '../../features/codeStyle/core/identity';
import * as commands from '../../features/codeStyle/git/gitCommands';
import { GitStatusProvider } from '../../features/codeStyle/git/gitStatus';
import * as sources from '../../features/codeStyle/sources/project/projectSource';
import { loadSubject } from './loadSubject';

export async function loadGitDiscovery(directory: string, overrides: Record<string, unknown> = {}) {
	// TEMP может находиться в репозитории разработчика. Для теста корень файловой системы — каталог фикстуры.
	const subject = await loadSubject<typeof import('../../features/codeStyle/git/gitRepositories')>('git/gitRepositories.ts', {
		'node:path': { ...path, dirname: (file: string) => sources.sameFile(file, directory) ? file : path.dirname(file) },
		'node:fs/promises': fs, '../core/identity': identity, '../sources/project/projectSource': sources,
		'./gitCommands': commands, ...overrides,
	});
	return subject.discoverGitRepositories;
}

export async function fixtureGitProvider(directory: string): Promise<GitStatusProvider> {
	const discover = await loadGitDiscovery(directory);
	return Object.assign(new GitStatusProvider(), { discover });
}

const exec = promisify(execFile);
export async function git(root: string, ...args: string[]): Promise<string> {
	const { stdout } = await exec('git', ['-C', root, ...args], { windowsHide: true });
	return stdout.trimEnd();
}
export async function initGit(root: string): Promise<void> {
	await git(root, 'init', '-b', 'main');
	await git(root, 'config', 'user.name', 'Code Style');
	await git(root, 'config', 'user.email', 'code-style@example.invalid');
	await git(root, 'config', 'commit.gpgsign', 'false');
}

export async function task20Project() {
	const directory = await createTestWorkspace({ template: 'empty-project' });
	const parent = path.join(directory, 'Весовая с пробелом');
	const standalone = path.join(directory, 'Самостоятельная конфигурация');
	const nested = path.join(parent, 'Подпроект');
	const primary = path.join(parent, 'src', 'cf');
	const extensions = ['Одно', 'Два', 'Три'].map(name => path.join(parent, 'src', 'cfe', name));
	const extras = ['vendor-a/БСП', 'vendor-b/БСП', 'vendor-c/БСП', 'vendor-edt/БСП'].map(name => path.join(parent, name));
	const designer = fixturePath('projectLayout', 'designer', 'src');
	const edt = fixturePath('projectLayout', 'edt-workspace', 'ssl31');
	const marker = (root: string) => root === extras[3] ? path.join(root, 'src', 'Configuration', 'Configuration.mdo') :
		path.join(root, 'Configuration.xml');
	const module = (root: string) => root === extras[3] ? path.join(root, 'src', 'CommonModules', 'ОбщийТест', 'Module.bsl') :
		path.join(root, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
	try {
		for (const root of [primary, ...extensions, ...extras, standalone, path.join(nested, 'src', 'cf')]) {
			await fs.mkdir(path.dirname(marker(root)), { recursive: true });
			await fs.mkdir(path.dirname(module(root)), { recursive: true });
			if (root === extras[3]) {
				await fs.cp(edt, root, { recursive: true });
			} else {
				await fs.copyFile(extensions.includes(root) ? path.join(designer, 'cfe', 'МоёРасширение', 'Configuration.xml') :
					path.join(designer, 'cf', 'Configuration.xml'), marker(root));
				await fs.copyFile(fixturePath('codeStyle', 'standalone', 'CommonModules', 'Пример', 'Ext', 'Module.bsl'), module(root));
			}
		}
		const packagedef = (root: string) => path.join(root, 'packagedef');
		const manifest = await fs.readFile(fixturePath('workspace-templates', 'minimal-1c-project', 'packagedef'));
		await Promise.all([parent, nested].map(root => fs.writeFile(packagedef(root), manifest)));
		return { directory, parent, standalone, nested, primary, extensions, extras, packagedef, manifest, marker, module,
			cleanup: () => cleanupTestWorkspace(directory) };
	} catch (error) {
		await cleanupTestWorkspace(directory);
		throw error;
	}
}
