import { IssueRow } from '../../features/codeStyle/core/store/issueRows';
import { PairReader } from '../../features/codeStyle/core/store/pairRows';
import { Results } from '../../features/codeStyle/core/store/results';
import { StoreReader } from '../../features/codeStyle/core/store/storeReader';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';

export const pageCost = {
	page: 0, coverage: 1, revision: 2, other: 3, fullIssue: 4, fullPair: 5,
	issueOrder: 6, pairOrder: 7, messages: 8, controlIssue: 9, controlPair: 10, pairRows: 11,
} as const;

export function pageCounters() {
	return new Int32Array(new SharedArrayBuffer(Object.keys(pageCost).length * Int32Array.BYTES_PER_ELEMENT));
}

export function pageCosts(counters: Int32Array) {
	return Object.fromEntries(Object.entries(pageCost).filter(([key]) => !key.startsWith('control'))
		.map(([key, pos]) => [key, Atomics.load(counters, pos)]));
}

/** Test-only probes shared by the workspace service and its real Store thread. */
export function observePageCosts(counters: Int32Array, isPage: () => boolean) {
	const fullIssue = IssueRow.prototype.full, fullPair = PairReader.prototype.full, field = IssueRow.prototype.field;
	const read = StoreReader.prototype.executeRead, issues = Results.prototype.issueRows, pairs = Results.prototype.pairRows;
	const tick = (key: keyof typeof pageCost) => Atomics.add(counters, pageCost[key], 1);
	IssueRow.prototype.full = function () {
		tick(isPage() ? 'fullIssue' : 'controlIssue');
		return fullIssue.call(this);
	};
	PairReader.prototype.full = function () {
		tick(isPage() ? 'fullPair' : 'controlPair');
		return fullPair.call(this);
	};
	IssueRow.prototype.field = function <K extends keyof Issue>(this: IssueRow, key: K): Issue[K] {
		if (isPage() && key === 'message') { tick('messages'); }
		return field.call(this, key) as Issue[K];
	};
	StoreReader.prototype.executeRead = function (q, project) {
		if (isPage()) {
			tick(q.projection === 'mcp.page' ? 'page' : q.projection === 'coverageErrors' ? 'coverage' :
				q.projection === 'resultRevision' ? 'revision' : 'other');
		}
		return Reflect.apply(read, this, [q, project]);
	};
	Results.prototype.issueRows = function (...args) {
		if (isPage()) { tick('issueOrder'); }
		return issues.apply(this, args);
	};
	Results.prototype.pairRows = function (...args) {
		const rows = pairs.apply(this, args);
		if (isPage()) {
			tick('pairOrder');
			Atomics.add(counters, pageCost.pairRows, rows.length);
		}
		return rows;
	};
	return () => {
		IssueRow.prototype.full = fullIssue;
		PairReader.prototype.full = fullPair;
		IssueRow.prototype.field = field;
		StoreReader.prototype.executeRead = read;
		Results.prototype.issueRows = issues;
		Results.prototype.pairRows = pairs;
	};
}
