import type { ChildProcess } from 'node:child_process';
import type { MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { MdSparrowResidentPool, type ResidentPoolOptions, type ResidentRequest, type ResidentStopMode } from '../../../metadata/mdSparrowResident';
import type { MdSparrowRunResult } from '../../../metadata/mdSparrowRunner';
import { QueryTablesBatches, sameQueryTables, type QueryTablesRead } from './queryTablesBatch';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { stale } from '../freshness/inputs';

type Result = MdSparrowRunResult;
type Exit = { child: ChildProcess; closed: Promise<void>; ready: boolean; closing?: boolean };
type PhysicalJob = { runtime: MdSparrowRuntime; key: string; request: ResidentRequest };
type Work = { kind: 'opaque'; request: ResidentRequest } | { kind: 'schema'; read: QueryTablesRead };
type Job = Work & { runtime: MdSparrowRuntime; key: string; resolve(value: Result): void; reject(error: unknown): void; cancel?: { dispose(): void } };
type SchemaJob = Extract<Job, { kind: 'schema' }>;
type Transport = Omit<ResidentPoolOptions, 'runOnce'> & {
	runOnce(runtime: MdSparrowRuntime, request: ResidentRequest, observe: (child: ChildProcess) => void): Promise<Result>;
};
class WaitForOldChild extends Error {
	constructor(readonly exit: Exit) { super('Code Style: previous child has not closed'); }
}

// The author owns the protocol, retry budget, JAR copies and idle timer.
// A lane only gates physical launches that can overlap after detach/replacement.
class Lane {
	readonly pool: MdSparrowResidentPool;
	busy = false;
	released = 0;
	key?: string;
	private exit?: Exit;
	private active?: ResidentRequest;
	private retiring = 0;
	private blockedLaunch?: WaitForOldChild;

	constructor(options: Transport, private readonly stopping: () => boolean, private readonly changed: () => void) {
		this.pool = new MdSparrowResidentPool({
			...options,
			log: {
				...options.log,
				// The resident reports readiness and pending exit through its scoped logger.
				info: (message, ...args) => {
					const exit = this.exit;
					if (exit && !exit.ready && message.startsWith('резидент md-sparrow') &&
						message.includes(' запущен за ') && message.includes(` мс, pid ${exit.child.pid}: `)) {
						exit.ready = true;
						if (!this.busy) { queueMicrotask(this.changed); }
					}
					if (exit && message === 'резидент md-sparrow простаивает, останавливаем') { exit.closing = true; }
					options.log.info(message, ...args);
				},
				warn: (message, ...args) => {
					if (this.exit && message === `резидент md-sparrow завершается после сбоя, pid ${this.exit.child.pid}`) { this.exit.closing = true; }
					options.log.warn(message, ...args);
				},
				error: (message, ...args) => {
					if (this.blockedLaunch && message === 'не удалось запустить процесс: ' + this.blockedLaunch.message) { return; }
					options.log.error(message, ...args);
				},
			},
			launch: (runtime, jar) => {
				this.checkStart();
				if (this.exit) { throw this.blockedLaunch = new WaitForOldChild(this.exit); }
				return { ...options.launch(runtime, jar), onSpawn: child => this.observe(child) };
			},
			runOnce: async (runtime, request) => {
				this.checkStart();
				if (this.exit) {
					// Missing identity can leave a still-healthy resident in the author's pool.
					// For an abandoned one, stopAll is empty; its physical close still matters.
					await this.beforeStart(this.retire());
				}
				this.checkStart();
				return options.runOnce(runtime, request, child => this.observe(child));
			},
		});
	}

	private observe(child: ChildProcess) {
		const closed = new Promise<void>(resolve => child.once('close', () => {
			if (this.exit?.child === child) { this.exit = undefined; }
			queueMicrotask(this.changed);
			resolve();
		}));
		this.exit = { child, closed, ready: false };
	}

	get empty() { return !this.exit && !this.retiring; }
	get warm() { return !!this.exit?.ready && this.running; }
	get running() {
		const child = this.exit?.child;
		return !this.retiring && !this.exit?.closing && !!child && !child.killed &&
			(child.exitCode ?? null) === null && (child.signalCode ?? null) === null && !!child.stdin?.writable;
	}

	private checkStart() {
		if (this.stopping()) { throw new Error('Транспорт остановлен.'); }
		if (this.active?.token) { checkCancellation(this.active.token); }
	}

	// The consumer may stop waiting, but observing the physical child survives cancellation.
	private async beforeStart(ready: Promise<void>) {
		const token = this.active?.token;
		if (!token) { return ready; }
		checkCancellation(token);
		let sub: { dispose(): void } | undefined;
		try {
			await Promise.race([ready, new Promise<never>((_, reject) => {
				sub = token.onCancellationRequested(() => reject(new SourceDataError('cancelled', 'Операция отменена.')));
			})]);
		} finally { sub?.dispose(); }
	}

	async retire(mode: ResidentStopMode = 'drain') {
		this.retiring++;
		try { await this.pool.stopAll(mode); await this.exit?.closed; }
		finally { this.retiring--; queueMicrotask(this.changed); }
	}

	async run(job: PhysicalJob, prepare: (runtime: MdSparrowRuntime) => Promise<unknown> | undefined) {
		this.active = job.request;
		try {
			if (this.key !== undefined && this.key !== job.key) { await this.beforeStart(this.retire()); }
			this.key = job.key;
			const preparing = prepare(job.runtime);
			if (preparing) { await preparing; }
			for (;;) {
				if (job.request.token) { checkCancellation(job.request.token); }
				// Drain may finish work on a warm resident; every physical start is still guarded.
				if (this.stopping() && !this.warm) { throw new Error('Транспорт остановлен.'); }
				try { return await this.pool.run(job.runtime, job.request); }
				catch (error) {
					if (!(error instanceof WaitForOldChild) || error !== this.blockedLaunch) { throw error; }
					this.blockedLaunch = undefined;
					await this.beforeStart(error.exit.closed);
				}
			}
		} finally { this.active = undefined; this.blockedLaunch = undefined; }
	}
}

const MAX_READ_LANES = 2;
const MAX_QUERY_TABLES = 16;

export class ReadLanes {
	private readonly lanes: Lane[] = [];
	private readonly waiting: Job[] = [];
	private readonly batches = new QueryTablesBatches();
	private readonly active = new Set<Promise<void>>();
	private sequence = 0;
	private stopMode?: ResidentStopMode;

	constructor(private readonly options: Transport, private readonly prepare: (runtime: MdSparrowRuntime) => Promise<unknown> | undefined,
		private readonly limit = MAX_READ_LANES) {
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LANES) { throw new RangeError('Invalid Data read limit'); }
	}

	run(runtime: MdSparrowRuntime, request: ResidentRequest): Promise<Result> {
		return this.enqueue({ kind: 'opaque', request }, runtime, request.token);
	}

	runQueryTables(read: QueryTablesRead): Promise<Result> {
		return this.enqueue({ kind: 'schema', read }, read.environment.runtime, read.token);
	}

	private enqueue(work: Work, runtime: MdSparrowRuntime, token: ResidentRequest['token']): Promise<Result> {
		if (this.stopMode) { stale(); }
		if (token) { checkCancellation(token); }
		const key = JSON.stringify([runtime.java, runtime.jarPath, !!runtime.autoJava, runtime.releaseTag !== undefined]);
		return new Promise((resolve, reject) => {
			const job: Job = { ...work, runtime, key, resolve, reject };
			this.waiting.push(job);
			job.cancel = token?.onCancellationRequested(() => {
				const i = this.waiting.indexOf(job);
				if (i < 0) { return; }
				this.waiting.splice(i, 1);
				job.cancel?.dispose();
				reject(new SourceDataError('cancelled', 'Операция отменена.'));
				this.pump();
			});
			this.pump();
		});
	}

	// Invalid entries leave the FIFO without cancelling or consuming a neighbour's slot.
	private current(job: SchemaJob) {
		try { checkCancellation(job.read.token); job.read.environment.current(); return true; }
		catch (error) { job.reject(error); return false; }
	}

	private takeSchemaPrefix(first: SchemaJob) {
		const group = [first];
		if (!this.batches.supported(first.read)) { return group; }
		while (group.length < MAX_QUERY_TABLES && this.waiting.length) {
			const next = this.waiting[0];
			if (next.kind !== 'schema' || next.key !== first.key || !sameQueryTables(first.read, next.read)) { break; }
			this.waiting.shift();
			next.cancel?.dispose();
			if (this.current(next)) { group.push(next); }
		}
		return group;
	}

	private pump() {
		while (this.stopMode !== 'now' && this.waiting.length) {
			const job = this.waiting[0];
			if (job.kind === 'schema' && !this.current(job)) {
				this.waiting.shift();
				job.cancel?.dispose();
				continue;
			}
			const free = this.lanes.filter(lane => !lane.busy);
			const compatible = free.filter(lane => lane.key === job.key && lane.warm);
			let lane: Lane | undefined = compatible.sort((a, b) => b.released - a.released)[0];
			if (!this.stopMode) {
				lane ??= free.find(item => item.empty);
				if (!lane && this.lanes.length < this.limit) {
					lane = new Lane(this.options, () => !!this.stopMode, () => this.pump());
					this.lanes.push(lane);
				}
				// Don't bind the FIFO head to a dying child. Another warm lane may finish first.
				lane ??= free.find(item => item.warm && item.key !== job.key);
			}
			if (!lane) {
				if (this.stopMode && !this.lanes.some(item => item.busy || (item.key === job.key && item.running))) {
					this.waiting.shift();
					job.cancel?.dispose();
					job.reject(new SourceDataError('staleSource', 'Транспорт остановлен.'));
					continue;
				}
				return;
			}
			lane.busy = true;
			this.waiting.shift();
			job.cancel?.dispose();
			const execution = this.execute(lane, job);
			this.active.add(execution);
			void execution.finally(() => this.active.delete(execution));
		}
	}

	private async execute(lane: Lane, job: Job) {
		const invoke = (request: ResidentRequest) => lane.run({ runtime: job.runtime, key: job.key, request }, this.prepare);
		const group = job.kind === 'schema' ? this.takeSchemaPrefix(job) : [];
		let singleton: Result | undefined;
		try {
			if (job.kind === 'opaque') {
				singleton = await invoke(job.request);
			} else {
				await this.batches.execute(group.map(item => ({
					...item.read,
					resolve: (value: Result) => {
						if (group.length === 1) { singleton = value; }
						else { item.resolve(value); } // A slow legacy fallback neighbour must not hold a finished item.
					},
					reject: item.reject,
				})), invoke);
			}
			if (lane.warm) { lane.released = ++this.sequence; }
		} catch (error) {
			if (job.kind === 'opaque') { job.reject(error); }
			else { for (const item of group) { item.reject(error); } }
		} finally {
			// Release before returning success: a sequential consumer must see the warm lane.
			lane.busy = false;
			this.pump();
			if (singleton) { job.resolve(singleton); }
		}
	}

	closeAdmission(mode: ResidentStopMode) {
		if (this.stopMode !== 'now') { this.stopMode = mode; }
		if (mode === 'now') { this.rejectWaiting(); }
		else { this.pump(); }
	}

	private rejectWaiting() {
		for (const job of this.waiting.splice(0)) {
			job.cancel?.dispose();
			job.reject(new SourceDataError('staleSource', 'Транспорт остановлен.'));
		}
	}

	async stopAll(mode: ResidentStopMode) {
		// Start retiring first: an in-flight command may need the child's close to finish.
		const retiring = this.lanes.map(lane => lane.retire(mode));
		const terminals = await Promise.allSettled([...retiring, ...this.active]);
		for (const terminal of terminals) { if (terminal.status === 'rejected') { throw terminal.reason; } }
	}

	reopen() { this.lanes.length = 0; this.stopMode = undefined; }
}
