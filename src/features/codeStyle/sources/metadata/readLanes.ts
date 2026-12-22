import type { ChildProcess } from 'node:child_process';
import type { MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { MdSparrowResidentPool, type ResidentPoolOptions, type ResidentRequest, type ResidentStopMode } from '../../../metadata/mdSparrowResident';
import type { MdSparrowRunResult } from '../../../metadata/mdSparrowRunner';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { stale } from '../freshness/inputs';

type Result = MdSparrowRunResult;
type Exit = { child: ChildProcess; closed: Promise<void> };
type Job = { runtime: MdSparrowRuntime; key: string; request: ResidentRequest; resolve(value: Result): void; reject(error: unknown): void; cancel?: { dispose(): void } };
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
	private blockedLaunch?: WaitForOldChild;

	constructor(options: Transport, private readonly stopping: () => boolean) {
		this.pool = new MdSparrowResidentPool({
			...options,
			log: { ...options.log, error: (message, ...args) => {
				if (this.blockedLaunch && message === 'не удалось запустить процесс: ' + this.blockedLaunch.message) { return; }
				options.log.error(message, ...args);
			} },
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
			resolve();
		}));
		this.exit = { child, closed };
	}

	get live() { return this.exit !== undefined; }
	get warm() {
		const child = this.exit?.child;
		return !!child && !child.killed && child.exitCode == null && child.signalCode == null && !!child.stdin?.writable;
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
		await this.pool.stopAll(mode);
		await this.exit?.closed;
	}

	async run(job: Job, prepare: (runtime: MdSparrowRuntime) => Promise<unknown> | undefined) {
		this.active = job.request;
		try {
			if (this.key !== undefined && this.key !== job.key) { await this.beforeStart(this.retire()); }
			this.key = job.key;
			const preparing = prepare(job.runtime);
			if (preparing) { await preparing; }
			for (;;) {
				this.checkStart();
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

const MAX_READ_LANES = 4;

export class ReadLanes {
	private readonly lanes: Lane[] = [];
	private readonly waiting: Job[] = [];
	private sequence = 0;
	private stopping = false;

	constructor(private readonly options: Transport, private readonly prepare: (runtime: MdSparrowRuntime) => Promise<unknown> | undefined,
		private readonly limit = MAX_READ_LANES) {
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LANES) { throw new RangeError('Invalid Data read limit'); }
	}

	run(runtime: MdSparrowRuntime, request: ResidentRequest): Promise<Result> {
		if (this.stopping) { stale(); }
		if (request.token) { checkCancellation(request.token); }
		const key = JSON.stringify([runtime.java, runtime.jarPath, !!runtime.autoJava, runtime.releaseTag !== undefined]);
		return new Promise((resolve, reject) => {
			const job: Job = { runtime, key, request, resolve, reject };
			this.waiting.push(job);
			job.cancel = request.token?.onCancellationRequested(() => {
				const i = this.waiting.indexOf(job);
				if (i < 0) { return; }
				this.waiting.splice(i, 1);
				job.cancel?.dispose();
				reject(new SourceDataError('cancelled', 'Операция отменена.'));
			});
			this.pump();
		});
	}

	private pump() {
		while (!this.stopping && this.waiting.length) {
			const job = this.waiting[0];
			const free = this.lanes.filter(lane => !lane.busy);
			const compatible = free.filter(lane => lane.key === job.key && lane.warm);
			let lane = compatible.sort((a, b) => b.released - a.released)[0] ?? free.find(item => !item.live);
			if (!lane && this.lanes.length < this.limit) {
				lane = new Lane(this.options, () => this.stopping);
				this.lanes.push(lane);
			}
			lane ??= free[0];
			if (!lane) { return; }
			lane.busy = true;
			this.waiting.shift();
			job.cancel?.dispose();
			const assigned = lane;
			void lane.run(job, this.prepare).then(value => {
				if (value.exitCode === 0) { assigned.released = ++this.sequence; }
				job.resolve(value);
			}, job.reject).finally(() => { assigned.busy = false; this.pump(); });
		}
	}

	closeAdmission() {
		this.stopping = true;
		for (const job of this.waiting.splice(0)) {
			job.cancel?.dispose();
			job.reject(new SourceDataError('staleSource', 'Транспорт остановлен.'));
		}
	}

	stopAll(mode: ResidentStopMode) { return Promise.all(this.lanes.map(lane => lane.retire(mode))).then(() => {}); }

	reopen() { this.lanes.length = 0; this.stopping = false; }
}
