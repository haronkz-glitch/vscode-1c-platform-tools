import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectConfiguration } from '../../../../shared/projectConfiguration';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { supportEnabled } from '../../../metadata/mdSparrowParams';
import { runMdSparrow } from '../../../metadata/mdSparrowRunner';
import { MetadataReadCache, type MetadataReadEnvironment } from './metadataReadCache';
export type { MetadataReadEnvironment } from './metadataReadCache';
import { deleteIfCurrent, getOrCreate } from '../../cache/internal';
import type { ProjectRef } from '../../contracts/targets';
import { keyOfPath } from '../../core/identity';
import { checkCancellation } from '../../core/sourceError';
import { stale } from '../freshness/inputs';
type Token = vscode.CancellationToken;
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

export class MetadataEnvironment implements vscode.Disposable {
	private readonly keys = new Map<string, string>();
	private readonly runtimes = new Map<string, RuntimeEntry>();
	private nextVersion = 0;
	private disposed = false;
	private readonly settings = vscode.workspace.onDidChangeConfiguration(event => {
		if (!['components.path.metadataJar', 'components.path.java', 'components.autoload.metadataJar',
			'components.autoload.java', 'metadata.supportEnabled'].some(key => event.affectsConfiguration('1c-platform-tools.' + key))) { return; }
		this.clearRuntime();
		this.changed?.();
	});

	constructor(private readonly context: vscode.ExtensionContext, private readonly changed?: () => void) {}

	async environment(project: ProjectRef, token: Token): Promise<MetadataReadEnvironment> {
		checkCancellation(token);
		if (this.disposed) { stale(); }
		const key = runtimeSettings(project.root);
		this.keys.set(project.key, key);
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
						if (keyOfPath(file) === keyOfPath(uri.fsPath)) { remove(); this.changed?.(); }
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

	forget(projectKey: string) {
		const key = this.keys.get(projectKey);
		this.keys.delete(projectKey);
		if (!key || [...this.keys.values()].includes(key)) { return; }
		for (const watch of this.runtimes.get(key)?.watches.splice(0) ?? []) { watch.dispose(); }
		this.runtimes.delete(key);
	}

	clearRuntime(): void {
		this.keys.clear();
		for (const entry of this.runtimes.values()) {
			for (const watch of entry.watches.splice(0)) { watch.dispose(); }
		}
		this.runtimes.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.settings.dispose();
		this.clearRuntime();
	}
}

export class MetadataReads extends MetadataReadCache {
	private readonly host: MetadataEnvironment;
	protected readonly run = runMdSparrow;

	constructor(context: vscode.ExtensionContext, environmentChanged?: () => void) {
		super();
		this.host = new MetadataEnvironment(context, environmentChanged);
	}

	environment(project: ProjectRef, token: Token) { return this.host.environment(project, token); }

	protected watchSupport(directory: string) {
		return watchSupport(directory, file => this.fileChanged(file, false));
	}

	override dispose() {
		this.host.dispose();
		super.dispose();
	}
}

export function watchSupport(directory: string, changed: (file: string) => void) {
	return watchFiles(directory, '{Ext/ParentConfigurations.bin,Configuration/Configuration.distr}', uri => changed(uri.fsPath));
}
