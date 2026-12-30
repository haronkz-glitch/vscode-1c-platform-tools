import { RowHandle, PairHandle, ScanFields } from './readHandles';
import type { Issue } from '../../contracts/diagnostics';
import type { FieldRow, PairRow } from './readView';
import { randomUUID } from 'node:crypto';
import type { IssueFilter, ScanResult } from '../types';
import type { Results } from './results';
import {
	normalizedOrder,
	validate,
	type ReadScope,
	type ReadStamp,
	type ReadView,
	type StoreAnswer,
	type StoreQuery,
} from './readView';

interface Cached {
	scope: string;
	stamp: number;
	value: unknown;
	bytes: number;
}
const MAX_BYTES = 96 * 1024 * 1024,
	MAX_ORDERS = 128;
const fail = (): never => {
	throw new Error('Метка чтения Store устарела.');
};
const same = (a: ReadStamp, b: ReadStamp) =>
	a.generation === b.generation && a.projectKey === b.projectKey && a.version === b.version;

/** Single synchronous admission point for local, worker and independent projections. */
export class StoreReader {
	private readonly generation = randomUUID();
	private readonly clocks = new Map<string, number>();
	private version = 0;
	private global = 0;
	private readonly orders = new Map<string, Cached>();
	private bytes = 0;
	private active?: ReadStamp;
	constructor(private readonly data: Results) {}
	change(scope: string) {
		const version = ++this.version;
		if (scope) {
			this.clocks.set(scope, version);
		} else {
			this.global = version;
		}
		for (const [id, e] of this.orders) {
			if (!scope || !e.scope || e.scope === scope) {
				this.orders.delete(id);
				this.bytes -= e.bytes;
			}
		}
	}
	clear() {
		this.change('');
		this.clocks.clear();
	}
	private stamp(key?: string): ReadStamp {
		return {
			generation: this.generation,
			...(key && { projectKey: key }),
			version: key ? Math.max(this.global, this.clocks.get(key) ?? 0) : this.version,
		};
	}
	private memo<T>(s: ReadStamp, k: string, build: () => { value: T; weight: number }): T {
		const id = JSON.stringify([s.projectKey ?? '', k]);
		const hit = this.orders.get(id);
		if (hit && hit.stamp === s.version) {
			this.orders.delete(id);
			this.orders.set(id, hit);
			return hit.value as T;
		}
		const { value, weight } = build(),
			bytes = 128 + 2 * id.length + Math.max(0, weight);
		if (!Number.isFinite(bytes) || bytes > MAX_BYTES) {
			return value;
		}
		if (hit) {
			this.orders.delete(id);
			this.bytes -= hit.bytes;
		}
		while (this.orders.size && (this.bytes + bytes > MAX_BYTES || this.orders.size >= MAX_ORDERS)) {
			const first = this.orders.entries().next().value!;
			this.orders.delete(first[0]);
			this.bytes -= first[1].bytes;
		}
		this.orders.set(id, { scope: s.projectKey ?? '', stamp: s.version, value, bytes });
		this.bytes += bytes;
		return value;
	}
	executeRead<Q extends ReadScope, T>(q: Q, projection: (view: ReadView, q: Q) => T): T {
		const scope = q.at ? q.at.projectKey : q.filter?.projectKey;
		if (q.at?.projectKey && q.at.projectKey !== q.filter?.projectKey) {
			fail();
		}
		const stamp = this.stamp(scope);
		if (q.at && !same(q.at, stamp)) {
			fail();
		}
		let live = true;
		const guard = () => {
			if (!live) {
				throw new Error('Представление Store закрыто.');
			}
		};
		const filter = (f: IssueFilter = {}): IssueFilter => {
			guard();
			if (scope && f.projectKey && f.projectKey !== scope) {
				fail();
			}
			return scope ? { ...f, projectKey: scope } : f;
		};
		const usable = () => {
			if (!this.active || !same(stamp, this.active)) {
				throw new Error('Представление Store закрыто.');
			}
		};
		const windowOnly = () => {
			guard();
			if (scope) {
				throw new Error('Для всех проектов нужна общая метка Store.');
			}
		};
		const view: ReadView = {
			stamp: { ...stamp },
			issueRows: (f) => this.data.issueRows(filter(f)).map((r) => new RowHandle(r, usable)),
			pairRows: (f, uncheckedOnly) => this.data.pairRows(filter(f), undefined, uncheckedOnly).map((r) => new PairHandle(r, usable)),
			scanRows: (f) => this.data.scansForFilter(filter(f)).map((r) => new RowHandle(new ScanFields(r), usable)),
			getTarget: (p) => {
				filter(p);
				return this.data.getTarget(p);
			},
			memo: (k, build) => {
				guard();
				return this.memo(stamp, k, build);
			},
			treeSummary: (g) => {
				windowOnly();
				return this.data.getIssueTreeSummary(g);
			},
			treeFiles: (b, ctx) => {
				windowOnly();
				return this.data.getIssueTreeFiles(b, ctx);
			},
			treeFile: (k, ctx) => {
				filter(k);
				return this.data.getIssueTreeFile(k, ctx);
			},
			treeIssues: (k) => {
				filter(k);
				return this.data.getIssueTreeIssues(k);
			},
			result: (f, includeScans) => {
				const scoped = filter(f);
				return includeScans === false
					? { issues: this.data.getIssues(scoped), pairStates: this.data.getPairStates(scoped) }
					: this.data.query(scoped);
			},
		};
		const parent = this.active;
		this.active = stamp;
		try {
			const value = projection(view, q);
			if (!same(stamp, this.stamp(scope))) {
				fail();
			}
			return value;
		} finally {
			live = false;
			this.active = parent;
		}
	}
	read<Q extends StoreQuery>(q: Q): StoreAnswer<Q> {
		validate(q);
		const after = q.kind !== 'result' ? q.page?.after : undefined;
		if (after && q.at && !same(q.at, after.stamp)) {
			fail();
		}
		return this.executeRead({ filter: q.filter, at: q.at ?? after?.stamp, projection: q.kind }, (view) => {
			if (q.kind === 'result') {
				return { stamp: view.stamp, value: view.result(q.filter, q.includeScans) };
			}
			const order = normalizedOrder(q);
			if (after && after.order !== order) {
				throw new Error('Продолжение не соответствует запросу Store.');
			}
			const build = () => {
				if (q.kind === 'issues') {
					const ids = q.ids && new Set(q.ids);
					const all = view.issueRows(q.filter);
					const rows = ids ? all.filter((row) => ids.has(row.field('id'))) : all;
					return { value: rows, weight: rows.length * 48 };
				}
				if (q.kind === 'pairs') {
					const rows = view.pairRows(q.filter);
					return { value: rows, weight: rows.length * 96 };
				}
				// A history view memoizes expanded pairs. Keep only run IDs across pages.
				const rows = view.scanRows(q.filter);
				return { value: q.page ? rows.map((row) => row.field('runId')) : rows, weight: rows.length * 8 };
			};
			type Candidates = ReturnType<typeof build>['value'];
			const list = q.page ? view.memo<Candidates>('selection:' + order, build) : build().value;
			const start = after?.position ?? 0,
				total = list.length;
			if (after && start >= total) {
				throw new Error('Недопустимая позиция продолжения Store.');
			}
			const end = Math.min(total, start + (q.page?.limit ?? total));
			const rows = [];
			for (let i = start; i < end; i++) {
				if (q.kind === 'issues') {
					const row = list[i] as FieldRow<Issue>;
					rows.push(q.fields ? row.pick(q.fields) : row.full());
				} else if (q.kind === 'pairs') {
					const row = list[i] as PairRow;
					rows.push({
						...(q.fields ? row.pick(q.fields) : row.full()),
						...(q.include?.target && { target: row.target() }),
						...(q.include?.dependencies && row.inputs()),
					});
				} else {
					const item = list[i] as string | FieldRow<ScanResult>;
					const row = typeof item === 'string' ? new ScanFields(this.data.scanById(item)) : item;
					rows.push(q.fields ? row.pick(q.fields) : row.full());
				}
			}
			return {
				stamp: view.stamp,
				rows,
				total,
				...(end < total && { next: { stamp: view.stamp, order, position: end } }),
			};
		}) as StoreAnswer<Q>;
	}
}
