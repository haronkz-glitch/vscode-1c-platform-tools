import type { Issue } from '../../contracts/diagnostics';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES } from '../../contracts/diagnostics';
import type { Dependency, ListProjection } from '../../contracts/inputs';
import type { TargetDescriptor } from '../../contracts/targets';
import type {
	IssueFilter,
	IssueQueryResult,
	PairState,
	ScanResult,
	IssueTreeBranch,
	IssueTreeFileKey,
	IssueTreeFileSummary,
	IssueGrouping,
	IssueTreeSummary,
} from '../types';
import { issueFields } from './issueRows';

export interface ReadStamp {
	readonly generation: string;
	readonly projectKey?: string;
	readonly version: number;
}
export interface Continuation {
	readonly stamp: ReadStamp;
	readonly order: string;
	readonly position: number;
}
export interface ReadScope {
	readonly projection?: string;
	readonly filter?: IssueFilter;
	readonly at?: ReadStamp;
}
type Row = { issues: Issue; pairs: PairState; scans: ScanResult };
type Select<K extends keyof Row> = ReadScope & {
	readonly kind: K;
	readonly fields?: readonly (keyof Row[K])[];
	readonly page?: { readonly limit: number; readonly after?: Continuation };
};
type Relations = { readonly target?: true; readonly dependencies?: true };
export type StoreQuery =
	| (Select<'issues'> & { readonly ids?: readonly string[] })
	| (Select<'pairs'> & { readonly include?: Relations })
	| Select<'scans'>
	| (ReadScope & { readonly kind: 'result'; readonly includeScans?: boolean });
export interface PairInputs {
	readonly dependencies: readonly Dependency[];
	readonly projections?: readonly ListProjection[];
	readonly confirmed: boolean;
}
type Selected<Q, K extends keyof Row> = Q extends { fields: readonly (infer F)[] }
	? Pick<Row[K], Extract<F, keyof Row[K]>>
	: Row[K];
type Joined<Q> = (Q extends { include: { target: true } } ? { target: TargetDescriptor } : unknown) &
	(Q extends { include: { dependencies: true } } ? PairInputs : unknown);
export type StoreAnswer<Q extends StoreQuery> = Q extends { kind: 'result' }
	? {
			stamp: ReadStamp;
			value: Q extends { includeScans: false } ? Pick<IssueQueryResult, 'issues' | 'pairStates'> : IssueQueryResult;
		}
	: Q extends { kind: infer K extends keyof Row }
		? { stamp: ReadStamp; rows: readonly (Selected<Q, K> & Joined<Q>)[]; total: number; next?: Continuation }
		: never;

export interface FieldRow<R> {
	field<K extends keyof R>(key: K): R[K];
	pick<K extends keyof R>(keys: readonly K[]): Pick<R, K>;
	full(): R;
}
export interface PairRow extends FieldRow<PairState> {
	target(): TargetDescriptor;
	inputs(): PairInputs;
	uncheckedCount(): number;
	uncheckedAt(index: number): NonNullable<PairState['unchecked']>[number] | undefined;
}
export const pairFields = [
	'projectKey',
	'ruleId',
	'targetKey',
	'sourceKey',
	'area',
	'category',
	'severity',
	'status',
	'stale',
	'uri',
	'sourceVersion',
	'checkedPropertyKeys',
	'unverifiedPropertyKeys',
	'unchecked',
	'error',
] as const satisfies readonly (keyof PairState)[];
const scanFields = [
	'runId',
	'projectKey',
	'requested',
	'checkMode',
	'checkScopeRevision',
	'inventoryTargetCount',
	'selectedRules',
	'ruleRevisions',
	'registryRevision',
	'ruleDefinitionRevisions',
	'ruleEpochs',
	'sourceCompleteness',
	'allTargetKinds',
	'inventoryCurrent',
	'inventoryEpoch',
	'inventorySources',
	'sourceScopeRevision',
	'sourceGenerations',
	'actualTargets',
	'pairs',
	'inventoryRevision',
	'complete',
	'status',
	'issues',
	'errors',
] as const satisfies readonly (keyof ScanResult)[];
type Complete<T extends never> = T;
export type ReadFieldCoverage = Complete<
	Exclude<keyof PairState, (typeof pairFields)[number]> | Exclude<keyof ScanResult, (typeof scanFields)[number]>
>;
const fieldLists = { issues: issueFields, pairs: pairFields, scans: scanFields };
const check = (ok: unknown) => {
	if (!ok) {
		throw new Error('Недопустимый запрос Store.');
	}
};
function object(x: unknown, keys: readonly string[]) {
	check(
		x !== null && typeof x === 'object' && !Array.isArray(x) && Object.keys(x as object).every((k) => keys.includes(k))
	);
}
function stamp(s: ReadStamp) {
	object(s, ['generation', 'projectKey', 'version']);
	check(
		typeof s.generation === 'string' &&
			(s.projectKey === undefined || typeof s.projectKey === 'string') &&
			Number.isSafeInteger(s.version) &&
			s.version >= 0
	);
}
export function validate(q: StoreQuery): void {
	check(q && typeof q.kind === 'string' && (q.kind === 'result' || Object.hasOwn(fieldLists, q.kind)));
	const extra =
		q.kind === 'result'
			? ['includeScans']
			: ['fields', 'page', ...(q.kind === 'issues' ? ['ids'] : q.kind === 'pairs' ? ['include'] : [])];
	object(q, ['kind', 'at', 'filter', ...extra]);
	if (q.at !== undefined) {
		stamp(q.at);
	}
	if (q.filter !== undefined) {
		object(q.filter, [
			'projectKey',
			'sourceKey',
			'targetKey',
			'uri',
			'ruleId',
			'area',
			'category',
			'severity',
			'status',
		]);
		const f = q.filter;
		check(
			Object.values(f).every((v) => v === undefined || typeof v === 'string') &&
				(f.area === undefined || RULE_AREAS.includes(f.area)) &&
				(f.category === undefined || RULE_CATEGORIES.includes(f.category)) &&
				(f.severity === undefined || SEVERITIES.includes(f.severity)) &&
				(f.status === undefined || ['current', 'all', 'stale'].includes(f.status))
		);
	}
	if (q.kind === 'result') {
		check(q.includeScans === undefined || typeof q.includeScans === 'boolean');
		return;
	}
	if (q.fields !== undefined) {
		check(
			Array.isArray(q.fields) &&
				q.fields.length &&
				q.fields.every((k) => (fieldLists[q.kind] as readonly string[]).includes(k))
		);
	}
	if (q.kind === 'issues' && q.ids !== undefined) {
		check(Array.isArray(q.ids) && q.ids.every((k) => typeof k === 'string'));
	}
	if (q.kind === 'pairs' && q.include !== undefined) {
		object(q.include, ['target', 'dependencies']);
		check(Object.values(q.include).every((v) => v === true));
	}
	if (q.page !== undefined) {
		object(q.page, ['limit', 'after']);
		check(Number.isSafeInteger(q.page.limit) && q.page.limit > 0);
		const after = q.page.after;
		if (after !== undefined) {
			object(after, ['stamp', 'order', 'position']);
			stamp(after.stamp);
			check(typeof after.order === 'string' && Number.isSafeInteger(after.position) && after.position > 0);
		}
	}
}
export const normalizedOrder = (q: Exclude<StoreQuery, { kind: 'result' }>) =>
	JSON.stringify([
		q.kind,
		Object.entries(q.filter ?? {})
			.filter(([, v]) => v !== undefined)
			.sort(),
		q.fields ?? null,
		q.kind === 'issues' && q.ids ? [...new Set(q.ids)].sort() : null,
		q.kind === 'pairs' ? [!!q.include?.target, !!q.include?.dependencies] : null,
	]);
export interface ReadView {
	readonly stamp: ReadStamp;
	treeSummary(g: IssueGrouping): IssueTreeSummary;
	treeFiles(b: IssueTreeBranch, ctx?: boolean): IssueTreeFileSummary[];
	treeFile(k: IssueTreeFileKey, ctx?: boolean): IssueTreeFileSummary | undefined;
	treeIssues(k: IssueTreeFileKey): Issue[];
	result(
		f: IssueFilter | undefined,
		includeScans?: boolean
	): IssueQueryResult | Pick<IssueQueryResult, 'issues' | 'pairStates'>;
	issueRows(filter?: IssueFilter): readonly FieldRow<Issue>[];
	pairRows(filter?: IssueFilter, uncheckedOnly?: boolean): readonly PairRow[];
	scanRows(filter?: IssueFilter): readonly FieldRow<ScanResult>[];
	getTarget(pair: Pick<PairState, 'projectKey' | 'ruleId' | 'targetKey'>): TargetDescriptor | undefined;
	memo<T>(key: string, build: () => { value: T; weight: number }): T;
}
