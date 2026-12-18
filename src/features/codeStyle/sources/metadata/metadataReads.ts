import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectConfiguration } from '../../../../shared/projectConfiguration';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { supportEnabled, type MdSparrowParams } from '../../../metadata/mdSparrowParams';
import { runMdSparrow } from '../../../metadata/mdSparrowRunner';
import { createPendingHostCache } from '../../cache/hostCache';
import { deleteIfCurrent, getOrCreate } from '../../cache/internal';
import type { ProjectRef } from '../../contracts/targets';
import { keyOfPath } from '../../core/identity';
import { checkCancellation } from '../../core/sourceError';
import { stale } from '../freshness/inputs';
import { sameOrUnderPathKey } from '../project/projectSource';

const MEMORY_LIMIT = 10_000;
type Token = vscode.CancellationToken;
export type MetadataReadEnvironment = { runtime: MdSparrowRuntime; stamp: number; support: boolean; current(): void };
type RuntimeEntry = { result: Promise<MdSparrowRuntime>; stamp: number; watches: vscode.Disposable[] };

function watchFiles(directory: string, glob: string, changed: (uri: vscode.Uri) => void): vscode.Disposable {
	const watch = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, glob));
	return vscode.Disposable.from(watch, watch.onDidChange(changed), watch.onDidCreate(changed), watch.onDidDelete(changed));
}

export function runtimeSettings(root: string): string {
	const cfg = projectConfiguration(root);
	return JSON.stringify([cfg.get('components.path.metadataJar', '').trim(), cfg.get('components.path.java', '').trim(),
		cfg.get('components.autoload.metadataJar', true), cfg.get('components.autoload.java', true)]);
}

export class MetadataReads implements vscode.Disposable {
	private readonly ready = new Map<string, { stamp: string; value: unknown }>();
	private readonly pending = createPendingHostCache<string, unknown>();
	private readonly runtimes = new Map<string, RuntimeEntry>();
	private readonly supportWatches = new Map<string, vscode.Disposable>();
	private readonly fileChanges = new Map<string, number>();
	private readonly sourceWatches = new Map<string, { generation: number; watching: boolean }>();
	private nextVersion = 0;
	private fileEpoch = 0;
	private disposed = false;
	private readonly settings = vscode.workspace.onDidChangeConfiguration(event => {
		if (!['components.path.metadataJar', 'components.path.java', 'components.autoload.metadataJar',
			'components.autoload.java', 'metadata.supportEnabled'].some(key => event.affectsConfiguration('1c-platform-tools.' + key))) { return; }
		this.clearRuntime();
	});

	constructor(private readonly context: vscode.ExtensionContext) {}

	async environment(project: ProjectRef, token: Token): Promise<MetadataReadEnvironment> {
		checkCancellation(token);
		if (this.disposed) { stale(); }
		const key = runtimeSettings(project.root);
		const entry = getOrCreate(this.runtimes, key, () => {
			const stamp = ++this.nextVersion;
			const watches: vscode.Disposable[] = [];
			const remove = () => {
				deleteIfCurrent(this.runtimes, key, created);
				for (const watch of watches.splice(0)) { watch.dispose(); }
			};
			const result = ensureMdSparrowRuntime(this.context, project.root).then(runtime => {
				if (this.runtimes.get(key) !== created) { stale(); }
				const paths = [runtime.jarPath, runtime.java];
				// The release pointer can change while the original JAR still exists.
				if (runtime.releaseTag) {
					paths.push(path.join(path.dirname(path.dirname(runtime.jarPath)), '.jar-info.json'));
				}
				for (const file of new Set(paths.filter(file => file && path.isAbsolute(file)))) {
					watches.push(watchFiles(path.dirname(file), '*', uri => {
						if (keyOfPath(file) === keyOfPath(uri.fsPath)) { remove(); }
					}));
				}
				return runtime;
			}).catch(error => {
				remove();
				throw error;
			});
			const created = { result, stamp, watches };
			return created;
		});
		const support = supportEnabled();
		const current = () => {
			if (this.disposed || this.runtimes.get(key) !== entry ||
				key !== runtimeSettings(project.root) || support !== supportEnabled()) { stale(); }
		};
		const runtime = await entry.result;
		checkCancellation(token);
		current();
		return { runtime, stamp: entry.stamp, support, current };
	}

	fileChanged(file: string, structural: boolean): void {
		if (this.disposed || !structural && /\.bsl$/i.test(file)) { return; }
		const version = ++this.nextVersion;
		if (this.fileChanges.size >= MEMORY_LIMIT) {
			this.fileEpoch = version;
			this.fileChanges.clear();
		}
		this.fileChanges.set(keyOfPath(file), version);
		if (structural) { this.fileChanges.set(keyOfPath(path.dirname(file)), version); }
	}

	sourceWatchChanged(projectKey: string, watching: boolean): void {
		const previous = this.sourceWatches.get(projectKey);
		if ((previous?.watching ?? true) === watching) { return; }
		this.sourceWatches.set(projectKey, { generation: (previous?.generation ?? 0) + 1, watching });
	}

	propertyFiles(projectKey: string, file: string, configurationFile: string, sourceRoot: string) {
		if (this.disposed) { stale(); }
		const coverage = this.sourceWatches.get(projectKey);
		const source = keyOfPath(sourceRoot);
		let directory = path.dirname(file);
		const files = [file, directory, configurationFile];
		for (let level = 0; level < 5; level++) {
			const designer = path.join(directory, 'Ext', 'ParentConfigurations.bin');
			const edt = path.join(directory, 'Configuration', 'Configuration.distr');
			files.push(designer, edt);
			if (!sameOrUnderPathKey(keyOfPath(directory), source)) {
				// The Code Style source watchers do not reach ancestors of the source.
				getOrCreate(this.supportWatches, keyOfPath(directory), () =>
					watchFiles(directory, '{Ext/ParentConfigurations.bin,Configuration/Configuration.distr}', uri =>
						this.fileChanged(uri.fsPath, false)));
			}
			const parent = path.dirname(directory);
			if (parent === directory) { break; }
			directory = parent;
		}
		const observed = this.files(files);
		return {
			stamp: [coverage?.generation ?? 0, observed.stamp],
			reusable: coverage?.watching ?? true,
			current: () => {
				if (this.sourceWatches.get(projectKey) !== coverage) { stale(); }
				observed.current();
			},
		};
	}

	files(files: readonly string[]) {
		const keys = files.map(keyOfPath);
		const versions = keys.map(key => this.fileChanges.get(key));
		const epoch = this.fileEpoch;
		return {
			stamp: [epoch, ...versions],
			current: () => {
				if (this.fileEpoch !== epoch || keys.some((key, index) => this.fileChanges.get(key) !== versions[index])) { stale(); }
			},
		};
	}

	inputCheckpoint(): (files: Iterable<string>) => boolean {
		const version = this.nextVersion;
		return files => {
			if (this.disposed || this.fileEpoch > version) { return false; }
			for (const file of files) {
				if ((this.fileChanges.get(keyOfPath(file)) ?? 0) > version) { return false; }
			}
			return true;
		};
	}

	async cached<T>(identity: readonly unknown[], facts: readonly unknown[], generation: readonly unknown[], token: Token,
		current: () => void, read: (active: Token) => Promise<T>, reusable: (value: T) => boolean): Promise<T> {
		checkCancellation(token);
		current();
		const key = JSON.stringify(identity);
		const stamp = JSON.stringify(facts);
		const ready = this.ready.get(key);
		if (ready?.stamp === stamp) { return ready.value as T; }
		if (ready) { this.ready.delete(key); }
		const sharing = JSON.stringify([stamp, generation]);
		const value = await this.pending.getOrCompute(key, sharing, token, async (active, isCurrent) => {
			checkCancellation(active);
			current();
			if (!isCurrent()) { stale(); }
			const result = await read(active);
			checkCancellation(active);
			current();
			if (!isCurrent()) { stale(); }
			if (reusable(result)) {
				if (!this.ready.has(key) && this.ready.size === MEMORY_LIMIT) {
					this.ready.delete(this.ready.keys().next().value!);
				}
				this.ready.set(key, { stamp, value: result });
			}
			return result;
		});
		current();
		return value as T;
	}

	async read(environment: MetadataReadEnvironment, root: string, params: MdSparrowParams, token: Token) {
		checkCancellation(token);
		environment.current();
		const payload = environment.support ? params : { ...params, ignoreSupport: true };
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-read-'));
		const file = path.join(directory, 'params.json');
		try {
			await fs.writeFile(file, JSON.stringify(payload), 'utf8');
			checkCancellation(token);
			environment.current();
			const result = await runMdSparrow(environment.runtime, ['read-json', '--params', file], {
				cwd: root, token, label: 'read-json ' + params.op,
			});
			checkCancellation(token);
			environment.current();
			return result;
		} finally {
			await fs.unlink(file).catch(() => undefined);
			await fs.rmdir(directory).catch(() => undefined);
		}
	}

	private clearRuntime(): void {
		for (const entry of this.runtimes.values()) {
			for (const watch of entry.watches.splice(0)) { watch.dispose(); }
		}
		this.runtimes.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.settings.dispose();
		this.clearRuntime();
		for (const watch of this.supportWatches.values()) { watch.dispose(); }
		this.supportWatches.clear();
		this.ready.clear();
		this.fileChanges.clear();
		this.sourceWatches.clear();
	}
}
