import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as identity from '../../features/codeStyle/core/identity';
import * as caches from '../../features/codeStyle/cache/cache';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
import type { SourceInventory } from '../../features/codeStyle/contracts/sourceProvider';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { BslMetadata } from '../../features/codeStyle/sources/bsl/bslMetadata';
import * as fileVersion from '../../shared/fileVersion';
import * as objectPaths from '../../shared/objectPaths';
import * as projectLayout from '../../shared/projectLayout';
import * as workspaceProjects from '../../shared/workspaceProjects';
import { token } from './helpers';
import { loadSubject } from './loadSubject';

const directories = ['Catalogs', 'CommonModules', 'DataProcessors', 'Documents'];
const objectsPerDirectory = 32;
const modulesPerObject = 8;

async function createFixture(root: string, roots: readonly string[]): Promise<void> {
	try { await fs.mkdir(root); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') { return; }
		throw error;
	}
	for (const source of roots) {
		await fs.mkdir(source, { recursive: true });
		await fs.writeFile(path.join(source, 'Configuration.xml'), '<configuration/>');
		for (const directory of directories) {
			for (let object = 0; object < objectsPerDirectory; object++) {
				const modules = path.join(source, directory, `Object-${object}`, 'Ext');
				await fs.mkdir(modules, { recursive: true });
				await Promise.all(Array.from({ length: modulesPerObject }, (_, i) =>
					fs.writeFile(path.join(modules, `Module-${i}.bsl`), 'Процедура Тест()\nКонецПроцедуры\n')));
			}
		}
	}
}

function fingerprint(result: SourceInventory): string {
	assert.equal(result.complete, true, JSON.stringify(result.errors.slice(0, 4)));
	assert.deepEqual(result.errors, []);
	return createHash('sha256').update(JSON.stringify(result)).digest('hex');
}

async function countEnumerableOperations(project: ProjectRef, roots: readonly string[]) {
	const rootPaths = new Set([...roots, project.root].map(identity.keyOfPath));
	const fsCounts = {
		readdir: { roots: 0, directories: 0, files: 0 },
		stat: { roots: 0, directories: 0, files: 0 },
	};
	function count<F extends Function>(operation: keyof typeof fsCounts, method: F): F {
		return new Proxy(method, { apply(target, receiver, args: [string, ...unknown[]]) {
			const file = args[0];
			const kind = rootPaths.has(identity.keyOfPath(file)) ? 'roots' : file.endsWith('.bsl') ? 'files' : 'directories';
			fsCounts[operation][kind]++;
			return Reflect.apply(target, receiver, args);
		} });
	}
	const common = { 'node:fs/promises': {
		...fs, readdir: count('readdir', fs.readdir), stat: count('stat', fs.stat),
	}, 'node:path': path, vscode, '../../core/identity': identity };
	const session = new Session();
	session.connect();
	try {
		await session.post('Profiler.enable');
		await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
		const projectFile = 'sources/project/sourcePaths.ts';
		const platform = { sourcePlatform: { ...sourcePlatform } };
		const sourcePaths = await loadSubject(projectFile, { ...common, '../../../../shared/objectPaths': objectPaths,
			'../../../../shared/projectLayout': projectLayout, '../../core/sourcePlatform': platform,
		});
		const projectSource = await loadSubject('sources/project/projectSource.ts', {
			...common, './sourcePaths': sourcePaths, '../../core/sourcePlatform': platform,
			'../../../../shared/projectLayout': projectLayout, '../../../../shared/workspaceProjects': workspaceProjects,
		});
		const inputs = await loadSubject('sources/freshness/inputs.ts', {
			...common, '../../cache/cache': caches, '../project/sourcePaths': sourcePaths,
			'../../../../shared/fileVersion': fileVersion, '../../core/sourceVersion': sourceVersion,
		});
		const { BslSourceProvider: Provider } = await loadSubject<{ BslSourceProvider: typeof BslSourceProvider }>('sources/bsl/bslSource.ts', {
			'./bslMetadata': { BslMetadata },
			...common, '../../core/sourceVersion': sourceVersion, '../project/projectSource': projectSource,
			'../freshness/inputs': inputs,
		});
		const result = await new Provider().enumerate(project, {}, token);
		const coverage = await session.post('Profiler.takePreciseCoverage');
		await session.post('Profiler.stopPreciseCoverage');
		const script = coverage.result.find(item => item.url === projectFile);
		assert.ok(script, 'Нет счётчиков выполнения sourcePaths.ts');
		const calls = (name: string) => script.functions.filter(fn => fn.functionName === name)
			.reduce((total, fn) => total + fn.ranges[0].count, 0);
		const sourceRootBuilds = calls('collectSourceRoots') || calls('sourceRoots');
		const prepared = calls('prepareProjectSources');
		const logicalOwnerLookups = calls('sourceForPathKey') || calls('sourceForFile');
		// Each relevant sort is unconditional in its function for this fixture, which has no excluded roots.
		const sorts = { sourceRoots: sourceRootBuilds, logicalOwners: prepared ? 0 : calls('sourceForFile') };
		assert.ok(sourceRootBuilds > 0);
		assert.ok(logicalOwnerLookups > 0);
		assert.ok(fsCounts.readdir.roots > 0 && result.targets.length > 0);
		assert.equal(fsCounts.stat.files, result.targets.length);
		if (prepared) { assert.equal(sourceRootBuilds, 1); }
		return { digest: fingerprint(result), fsCounts, sourceRootBuilds, logicalOwnerLookups, sorts };
	} finally { session.disconnect(); }
}

export async function runTask14Benchmark(): Promise<void> {
	const fixture = process.env.TASK14_BENCH_FIXTURE;
	const scratch = fixture ? path.resolve(fixture) : await fs.mkdtemp(path.join(os.tmpdir(), '1cpt-task14-'));
	const root = path.join(scratch, 'task14-synthetic');
	const configuration = path.join(root, 'Configuration');
	const extensions = ['First', 'Second', 'Third'].map(name => path.join(configuration, 'Extensions', name));
	const roots = [configuration, ...extensions];
	const files = roots.length * directories.length * objectsPerDirectory * modulesPerObject;
	const project: ProjectRef = { root, key: identity.projectKeyOf(root), excludedRoots: [], candidate: false, layout: {
		configuration: { dir: configuration, format: 'designer', name: 'Benchmark', isExtension: false },
		extensions: extensions.map(dir => ({ dir, format: 'designer', name: path.basename(dir), isExtension: true })),
		others: [], testExtensions: [], processors: [], reports: [], testProcessors: [], externals: [], subProjects: [],
	} };
	try {
		await createFixture(root, roots);
		const provider = new BslSourceProvider();
		let digest: string | undefined;
		for (let run = 0; run < 4; run++) {
			const start = performance.now();
			const result = await provider.enumerate(project, {}, token);
			const enumerateMs = performance.now() - start;
			assert.equal(result.targets.length, files);
			assert.equal(new Set(result.targets.map(target => target.sourceKey)).size, roots.length);
			const current = fingerprint(result);
			digest ??= current;
			assert.equal(current, digest);
			console.log('Task14 sample ' + JSON.stringify({ run, roots: roots.length, files, enumerateMs, digest,
				revision: result.revision, vscode: vscode.version, node: process.version }));
		}
		const counts = await countEnumerableOperations(project, roots);
		assert.equal(counts.digest, digest);
		console.log('Task14 counts ' + JSON.stringify(counts));
	} finally {
		if (!fixture) { await fs.rm(scratch, { recursive: true, force: true }); }
	}
}
