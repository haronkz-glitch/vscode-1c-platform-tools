import { mkdir } from 'node:fs/promises';
import { LocalCancellation } from '../../cache/hostCache';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import * as os from 'node:os';
import type { CancellationToken } from 'vscode';
import { RESIDENT_TIMING, type ResidentCancellation, type ResidentPoolOptions, type ResidentStopMode } from '../../../metadata/mdSparrowResident';
import { MdSparrowOutdatedError, isMdSparrowUnknownCommandError } from '../../../metadata/mdSparrowErrors';
import type { runMdSparrow, MdSparrowRunResult } from '../../../metadata/mdSparrowRunner';
import { MetadataReadCache, type MetadataReadEnvironment, type QueryTablesParams } from './metadataReadCache';
import { readTreeDisk, validTree, type TreeReader } from './treeDisk';
import { ReadLanes } from './readLanes';
import { stale } from '../freshness/inputs';
import { checkCancellation } from '../../core/sourceError';

export type RuntimeDescription = Omit<MetadataReadEnvironment, 'current'> & { storage: string };

const options = ['file', 'sun.jnu', 'stdout', 'stderr', 'sun.stdout', 'sun.stderr'].map(name => '-D' + name + '.encoding=UTF-8').concat('-Xmx1g');

const runOnce = (runtime: Parameters<ResidentPoolOptions['runOnce']>[0], { args, cwd, token }: Parameters<ResidentPoolOptions['runOnce']>[1],
	observe: (child: ChildProcess) => void): Promise<MdSparrowRunResult> => new Promise((resolve, reject) => {
	if (token) { checkCancellation(token); }
	const child = spawn(runtime.java, [...options, '-jar', runtime.jarPath, ...args], { cwd, windowsHide: true });
	observe(child);
	let stdout = '', stderr = '';
	child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
	child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
	const sub = token?.onCancellationRequested(() => child.kill());
	// A failed kill can emit error while the process is still using the JAR.
	let failure: Error | undefined;
	child.on('error', error => { failure = error; });
	child.on('close', code => {
		sub?.dispose();
		if (failure) { reject(failure); return; }
		if (code !== 0 && stderr.includes('UnsupportedClassVersionError')) {
			stderr = `Дереву метаданных нужна Java ${runtime.javaVersion} или новее. Укажите её в components.path.java или очистите эту настройку и включите components.autoload.java.`;
		}
		resolve({ exitCode: code ?? -1, stdout, stderr });
	});
});

export class DataReads extends MetadataReadCache {
	private readonly environments = new Map<string, RuntimeDescription>();
	private readonly pendingRuns = new Map<Promise<MdSparrowRunResult>, LocalCancellation>();
	private readonly tempRoot = path.join(os.tmpdir(), 'code-style-residents');
	private directory?: Promise<unknown>;
	private stopping = false;
	private interrupted?: Promise<void>;
	private readonly pool = new ReadLanes({
		launch: (runtime, jar) => ({ command: runtime.java, args: [...options, '-jar', jar, 'serve'] }),
		runOnce,
		retryable: args => args[0] === 'read-json',
		tempRoot: this.tempRoot,
		log: { error: console.error, warn: console.warn, info() {}, debug() {}, trace() {} },
	}, runtime => runtime.releaseTag ? undefined : (this.directory ??= mkdir(this.tempRoot, { recursive: true }).catch(error => {
		this.directory = undefined;
		throw error;
	})));

	constructor(private readonly control: (kind: 'repair' | 'watch' | 'unwatch' | 'initialize', key: string) => Promise<void>) { super(); }

	set(key: string, value: RuntimeDescription) { this.environments.set(key, value); }

	override forgetProject(key: string) {
		super.forgetProject(key);
		this.environments.delete(key);
	}

	interrupt() {
		if (!this.stopping || this.interrupted) { return; }
		this.pool.closeAdmission('now');
		for (const source of this.pendingRuns.values()) { source.cancel(); }
		this.interrupted = this.pool.stopAll('now');
		void this.interrupted.catch(() => {});
	}

	async stop(mode: ResidentStopMode) {
		this.environments.clear();
		this.stopping = true;
		this.pool.closeAdmission(mode);
		if (mode === 'now') { this.interrupt(); }
		const timer = mode === 'drain' ? setTimeout(() => this.interrupt(), RESIDENT_TIMING.drainMs) : undefined;
		try { await Promise.allSettled(this.pendingRuns.keys()); }
		finally { clearTimeout(timer); }
		await this.interrupted;
		// A concurrent jarIdentity may have registered a resident after the first stop.
		await this.pool.stopAll(mode);
		this.pool.reopen();
		this.interrupted = undefined;
		this.stopping = false;
	}

	protected readonly run: typeof runMdSparrow = async (runtime, args, options) => {
		if (args[0] !== 'read-json' || args[1] !== '--params' || args.length !== 3) { throw new Error('Ожидалось чтение метаданных.'); }
		return this.tracked(options?.token, token => this.pool.run(runtime, { args, ...options, token }));
	};

	override async readQueryTables(environment: MetadataReadEnvironment, root: string, params: QueryTablesParams, token: CancellationToken) {
		checkCancellation(token);
		environment.current();
		const result = await this.tracked(token, active => this.pool.runQueryTables({ environment, root, params, token: active }));
		checkCancellation(token);
		environment.current();
		return result;
	}

	private async tracked(token: ResidentCancellation | undefined, run: (active: CancellationToken) => Promise<MdSparrowRunResult>) {
		const source = new LocalCancellation();
		const subscription = token?.onCancellationRequested(() => source.cancel());
		const launch = async () => {
			if (this.stopping || token?.isCancellationRequested) { stale(); }
			return run(source.token);
		};
		const pending = launch();
		this.pendingRuns.set(pending, source);
		try { return await pending; }
		finally { this.pendingRuns.delete(pending); subscription?.dispose(); source.dispose(); }
	}

	private readonly watches = new Map<string, Promise<void>>();
	protected watchSupport(directory: string) {
		const watch = this.control('watch', directory);
		this.watches.set(directory, watch);
		void watch.then(() => {
			if (this.watches.get(directory) === watch) { this.watches.delete(directory); }
		}, () => {});
		return { dispose: () => {
			this.watches.delete(directory);
			void this.control('unwatch', directory).catch(() => {});
		} };
	}

	override publishedEnvironment(project: { key: string }, token: CancellationToken) {
		return this.environments.has(project.key) ? this.environment(project, token) : undefined;
	}

	async environment(project: { key: string }, token: CancellationToken) {
		checkCancellation(token);
		if (!this.environments.has(project.key)) { await this.control('initialize', project.key); }
		if (this.watches.size) { await Promise.all(this.watches.values()); }
		checkCancellation(token);
		const env = this.environments.get(project.key) ?? stale();
		return { ...env, current: () => { if (this.environments.get(project.key) !== env) { stale(); } } };
	}

	readonly tree: TreeReader = async (project, scope, token, current) => {
		let env = await this.environment(project, token);
		return readTreeDisk({
			...env, runtime: async () => env.runtime,
			check: () => { checkCancellation(token); env.current(); },
			read: async (_, params) => {
				let res = await this.read(env, project.root, params, token);
				if (res.exitCode !== 0 && /NoClassDefFoundError|ClassNotFoundException/i.test(res.stderr + '\n' + res.stdout)) {
					checkCancellation(token);
					await this.control('repair', project.key);
					env = await this.environment(project, token);
					res = await this.read(env, project.root, params, token);
				}
				if (res.exitCode !== 0) {
					if (isMdSparrowUnknownCommandError(res.stderr, res.stdout)) { throw new MdSparrowOutdatedError(); }
					throw new Error(res.stderr.trim() || res.stdout.trim() || 'код ' + res.exitCode);
				}
				let tree: unknown;
				try { tree = JSON.parse(res.stdout); }
				catch { throw new Error('Ожидался JSON, получено: ' + res.stdout.trim().slice(0, 200)); }
				if (!validTree(tree)) { throw new Error('Не удалось разобрать ответ md-sparrow.'); }
				return { tree, runtime: env.runtime };
			},
		}, project, scope, token, current);
	};
}
