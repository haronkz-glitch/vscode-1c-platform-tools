import type { ReadView } from './store/readView';
import { performance } from 'node:perf_hooks';
import type { CheckMode, PairState, ProjectSettings, RuleDescriptor } from './types';
import type { CodeStyleError, ProjectRef, TargetDescriptor } from '../contracts/targets';
import type { Issue } from '../contracts/diagnostics';

export interface IssueReadSnapshot {
	readonly revision: string;
	readonly project: ProjectRef;
	readonly checkMode: CheckMode;
	readonly settings: ProjectSettings;
	readonly issues: readonly Issue[];
	readonly unchecked?: readonly Pick<PairState, 'ruleId' | 'targetKey' | 'sourceKey' | 'unchecked'>[];
	readonly rules: readonly RuleDescriptor[];
	readonly sourceKeys: readonly string[];
	readonly targets: ReadonlyMap<string, TargetDescriptor>;
}

interface IssueReadFailure {
	readonly status: 'pending' | 'error';
	readonly checkMode?: CheckMode;
	readonly code: string;
	readonly message: string;
	readonly errors?: readonly CodeStyleError[];
}

export type IssueReadScope = Omit<IssueReadSnapshot, 'issues' | 'unchecked' | 'targets'> & {
	readonly empty: boolean;
	readonly enabledSources: ReadonlySet<string>;
	readonly allowsTarget?: (target: TargetDescriptor) => boolean;
};

export type IssueReadResult<T = IssueReadSnapshot> = IssueReadFailure | {
	readonly status: 'ready';
	readonly snapshot: T;
	readonly isCurrent?: () => boolean;
	readonly retry?: () => Promise<IssueReadResult<T>>;
};

export type IssueReadMarker = IssueReadFailure | {
	readonly status: 'ready';
	readonly snapshot: Pick<IssueReadSnapshot, 'revision' | 'checkMode'>;
	readonly isCurrent?: () => boolean;
};

export type IssueReadState = (IssueReadFailure & { readonly revision?: string }) | ReadyIssueState;

export interface ReadyIssueState {
	readonly status: 'ready';
	readonly checkMode: CheckMode;
	readonly revision: string;
	readonly snapshot: () => IssueReadSnapshot;
	project<T>(operation: 'mcp.page' | 'mcp.snapshot', read: (view: ReadView, scope: IssueReadScope) => T): T;
}

const POLL_INTERVAL_MS = 50;
export const ISSUE_READ_TIMEOUT_MS = 60_000;

/** Waits on read-only inspection; the existing project lifecycle owns all scheduling. */
export class ResultsReadiness {
	private readonly waiters = new Map<() => void, string | undefined>();
	private disposed = false;

	constructor(private readonly timeoutMs = ISSUE_READ_TIMEOUT_MS,
		private readonly now = () => performance.now()) {}

	read(inspect: () => IssueReadState, expectedRevision?: string, projectKey?: string): Promise<IssueReadResult> {
		return this.project(inspect, expectedRevision, projectKey, state => state.snapshot());
	}

	project<T>(inspect: () => IssueReadState, expectedRevision: string | undefined, projectKey: string | undefined,
		select: (state: ReadyIssueState) => T): Promise<IssueReadResult<T>> {
		const deadline = this.now() + this.timeoutMs;
		const read = async (retry: boolean): Promise<IssueReadResult<T>> => {
			while (!this.disposed) {
				const state = inspect();
				const { checkMode, revision } = state;
				if (expectedRevision !== undefined && revision !== undefined && revision !== expectedRevision) {
					return { status: 'error', checkMode, code: 'staleCursor',
						message: 'Результаты Code Style изменились. Начните выдачу без cursor.' };
				}
				const remaining = deadline - this.now();
				if (state.status === 'ready') {
					if (retry && remaining <= 0) {
						return { status: 'error', checkMode, code: 'resultsUnavailable',
							message: 'Не удалось зафиксировать актуальные результаты Code Style за отведённое время.' };
					}
					return { status: 'ready', snapshot: select(state), retry: () => read(true),
						isCurrent: () => {
							if (this.disposed) { return false; }
							const live = inspect();
							return live.status === 'ready' && live.revision === revision;
						} };
				}
				if (state.status === 'error' || remaining <= 0) {
					return { status: state.status, checkMode, code: state.code, message: state.message,
						...(state.errors && { errors: state.errors }) };
				}
				await this.wait(Math.min(POLL_INTERVAL_MS, remaining), projectKey);
			}
			return { status: 'error', code: 'serviceDisposed', message: 'Сервис Code Style завершил работу.' };
		};
		return read(false);
	}

	wait(ms: number, projectKey?: string): Promise<void> {
		return new Promise(resolve => {
			const wake = () => {
				clearTimeout(timer);
				this.waiters.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, ms);
			this.waiters.set(wake, projectKey);
		});
	}

	notify(projectKey?: string): void {
		for (const [wake, key] of this.waiters) {
			if (projectKey === undefined || projectKey === key) { wake(); }
		}
	}

	dispose(): void {
		this.disposed = true;
		this.notify();
	}
}
