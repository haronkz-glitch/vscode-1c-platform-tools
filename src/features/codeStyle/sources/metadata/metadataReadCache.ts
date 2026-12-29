import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import type { MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import type { MdSparrowParams } from '../../../metadata/mdSparrowParams';
import type { runMdSparrow } from '../../../metadata/mdSparrowRunner';
import { createPendingHostCache } from '../../cache/hostCache';
import { getOrCreate } from '../../cache/internal';
import type { ProjectRef } from '../../contracts/targets';
import { keyOfPath } from '../../core/identity';
import { checkCancellation } from '../../core/sourceError';
import { stale } from '../freshness/inputs';
import { sameOrUnderPathKey } from '../project/sourcePaths';

const MEMORY_LIMIT = 10_000;
type Token = vscode.CancellationToken;
export type MetadataReadEnvironment = { runtime: MdSparrowRuntime; stamp: number; support: boolean; current(): void };
export type QueryTablesParams = Pick<MdSparrowParams, 'schemaVersion' | 'lang' | 'ignoreSupport'> &
	{ op: 'cf-md-query-tables'; objectXml: string };
export type QueryTablesBatchParams = Omit<QueryTablesParams, 'op' | 'objectXml'> &
	{ op: 'cf-md-query-tables-batch'; objectXmls: readonly string[] };

/** Keep the UTF-8 request alive until the physical command (including its resident retry) is terminal. */
export async function withReadParams<T>(payload: MdSparrowParams | QueryTablesBatchParams, invoke: (file: string) => Promise<T>): Promise<T> {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-read-'));
	const file = path.join(directory, 'params.json');
	try {
		await fs.writeFile(file, JSON.stringify(payload), 'utf8');
		return await invoke(file);
	} finally {
		await fs.unlink(file).catch(() => undefined);
		await fs.rmdir(directory).catch(() => undefined);
	}
}

export abstract class MetadataReadCache implements vscode.Disposable {
	abstract environment(project: ProjectRef, token: Token): Promise<MetadataReadEnvironment>;
	publishedEnvironment?(project: ProjectRef, token: Token): Promise<MetadataReadEnvironment> | undefined;
	protected abstract run: typeof runMdSparrow;
	protected abstract watchSupport(directory: string): vscode.Disposable;

	private readonly ready = new Map<string, { stamp: string; value: unknown }>();
	private readonly pending = createPendingHostCache<string, unknown>();
	private readonly supportWatches = new Map<string, { watch: vscode.Disposable; owners: Set<string> }>();
	private readonly fileChanges = new Map<string, number>();
	private readonly sourceWatches = new Map<string, { generation: number; watching: boolean }>();
	private nextVersion = 0;
	private fileEpoch = 0;
	private disposed = false;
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

	forgetProject(key: string) {
		this.sourceWatches.delete(key);
		for (const [directory, { owners, watch }] of this.supportWatches) {
			if (owners.delete(key) && !owners.size) {
				watch.dispose();
				this.supportWatches.delete(directory);
			}
		}
		for (const identity of this.ready.keys()) {
			const [first, second] = JSON.parse(identity);
			if (first === key || second === key) { this.ready.delete(identity); }
		}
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
				getOrCreate(this.supportWatches, keyOfPath(directory), () => ({
					watch: this.watchSupport(directory), owners: new Set<string>(),
				})).owners.add(projectKey);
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

	hasReady(identity: readonly unknown[]): boolean { return this.ready.has(JSON.stringify(identity)); }

	async cached<T>(identity: readonly unknown[], facts: readonly unknown[], generation: readonly unknown[], token: Token,
		current: () => void, read: (active: Token) => Promise<T>, reusable: (value: T) => boolean,
		remember?: (publish: () => void) => void): Promise<T> {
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
			if (!remember && reusable(result)) { this.remember(key, stamp, result); }
			return result;
		});
		current();
		if (remember && reusable(value as T)) {
			remember(() => {
				if (this.disposed) { stale(); }
				current();
				if (!this.ready.has(key)) { this.remember(key, stamp, value); }
			});
		}
		return value as T;
	}

	private remember(key: string, stamp: string, value: unknown): void {
		if (!this.ready.has(key) && this.ready.size === MEMORY_LIMIT) {
			this.ready.delete(this.ready.keys().next().value!);
		}
		this.ready.set(key, { stamp, value });
	}

	async read(environment: MetadataReadEnvironment, root: string, params: MdSparrowParams, token: Token) {
		checkCancellation(token);
		environment.current();
		const payload = environment.support ? params : { ...params, ignoreSupport: true };
		return withReadParams(payload, async file => {
			checkCancellation(token);
			environment.current();
			const result = await this.run(environment.runtime, ['read-json', '--params', file], {
				cwd: root, token, label: 'read-json ' + params.op,
			});
			checkCancellation(token);
			environment.current();
			return result;
		});
	}

	readQueryTables(environment: MetadataReadEnvironment, root: string, params: QueryTablesParams, token: Token) {
		return this.read(environment, root, params, token);
	}

	dispose(): void {
		this.disposed = true;
		for (const { watch } of this.supportWatches.values()) { watch.dispose(); }
		this.supportWatches.clear();
		this.ready.clear();
		this.fileChanges.clear();
		this.sourceWatches.clear();
	}
}
