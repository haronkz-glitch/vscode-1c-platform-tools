import { filePath } from '../../sources/project/sourcePaths';
import { isDeepStrictEqual } from 'node:util';
import { sameOrUnder } from '../../../../shared/projectLayout';
import { canonicalFileUri, compareText, keyOfPath } from '../identity';
import { IssueIndex, type BucketChanges } from './issueIndex';
import { copyScan, summarizeScans } from './scanSummary';
import { gitCoverage, gitErrorKey, isGitError } from '../gitCoverage';
import type { SourceSnapshot } from '../sourceScope';
import type { CheckScope } from '../checkScope';
import { ResultCoverage } from './resultCoverage';
import { pairKey, type BasisTicket, type Basis, type CommitEntry } from './contracts';
import type { CodeStyleError, ProjectRef, TargetDescriptor } from '../../contracts/targets';
import type { Issue, PropertyCoverage } from '../../contracts/diagnostics';
import type {
	IssueFilter, IssueQueryResult, PairStatus, ScanResult, PairState, IssueGrouping, IssueTreeBranch,
	IssueTreeFileKey, IssueTreeFileContext, IssueTreeFileSummary,
} from '../types';

const matchesStatus = (status: IssueFilter['status'], stale: boolean): boolean =>
	status === undefined || status === 'all' || stale === (status === 'stale');

function matchesTicket(ticket: BasisTicket, filter: IssueFilter): boolean {
	return (!filter.projectKey || filter.projectKey === ticket.projectKey) &&
		(!filter.sourceKey || filter.sourceKey === ticket.target.sourceKey) &&
		(!filter.targetKey || filter.targetKey === ticket.target.targetKey) &&
		(!filter.ruleId || filter.ruleId === ticket.ruleId) &&
		(!filter.area || filter.area === ticket.area) &&
		(!filter.category || filter.category === ticket.category) &&
		(!filter.severity || filter.severity === ticket.severity);
}

export function copyUnchecked(value: PropertyCoverage['unchecked']): PropertyCoverage['unchecked'] {
	return value?.map(({ code, reason, propertyKeys }) => ({ code, reason, ...(propertyKeys && { propertyKeys: [...propertyKeys] }) }));
}

const filterUriKey = (filter: IssueFilter): string | undefined => filter.uri ? canonicalFileUri(filter.uri) : undefined;

const copyIssue = (issue: Issue): Issue => ({
	...issue,
	propertyFindings: issue.propertyFindings?.map(finding => ({ ...finding })),
	propertyDifferences: issue.propertyDifferences?.map(difference => ({ ...difference })),
	location: { uri: issue.location.uri, range: { start: { ...issue.location.range.start }, end: { ...issue.location.range.end } } },
	relatedLocations: issue.relatedLocations?.map((related) => ({
		uri: related.uri, range: { start: { ...related.range.start }, end: { ...related.range.end } },
	})),
	fix: issue.fix ? { ...issue.fix } : undefined,
});

const copyIssues = (issues: readonly Issue[]): Issue[] => issues.map(copyIssue);

interface StoredPair extends PropertyCoverage {
	readonly basis: Basis;
	readonly issues: readonly Issue[];
	readonly uncheckedIssues?: readonly Issue[];
	readonly status: PairStatus;
	readonly error?: CodeStyleError;
}

export class Changes {
	readonly buckets: BucketChanges = new Map();
	order?: BucketChanges;
	readonly uris = new Set<string>();
	readonly rules = new Set<string>();
	readonly projects = new Set<string>();
	readonly problems = new Set<string>();
	readonly editor = new Set<string>();

	orderedBuckets() {
		if (!this.order) { return [...this.buckets.values()]; }
		for (const key of this.order.keys()) {
			if (!this.buckets.has(key)) { this.order.delete(key); }
		}
		for (const [id, key] of this.buckets) { this.order.set(id, key); }
		return [...this.order.values()];
	}

	include(input: Basis): void {
		this.rules.add(input.ticket.ruleId);
		this.projects.add(input.ticket.projectKey);
		for (const uri of input.uris.presentation) { this.uris.add(uri); }
	}
}

const inactive = (pair: StoredPair) => pair.basis.stale || !!pair.basis.hidden;
const visible = (pair?: StoredPair) => pair?.status === 'completed' && !inactive(pair);
const empty: readonly Issue[] = [];

function locationsOf(issues: readonly Issue[], retained?: readonly Issue[]) {
	const locations = new Map<string, boolean>();
	for (const list of [issues, retained ?? empty]) {
		for (const issue of list) {
			if (locations.get(issue.location.uri) === false) { locations.delete(issue.location.uri); }
			locations.set(issue.location.uri, true);
			for (const { uri } of issue.relatedLocations ?? []) {
				if (!locations.has(uri)) { locations.set(uri, false); }
			}
		}
	}
	return locations;
}

function retain(previous: StoredPair, issues: readonly Issue[], unchecked: NonNullable<PropertyCoverage['unchecked']>) {
	const confirmed = new Set(issues.map(issue => issue.id));
	const all = unchecked.some(reason => reason.propertyKeys === undefined);
	const keys = new Set(unchecked.flatMap(reason => reason.propertyKeys ?? []));
	const kept = [...previous.issues, ...(previous.uncheckedIssues ?? [])].filter(issue => !confirmed.has(issue.id) &&
		(all || (issue.anchor !== undefined && keys.has(issue.anchor)) ||
			issue.propertyFindings?.some(finding => keys.has(finding.propertyKey)) ||
			issue.propertyDifferences?.some(finding => keys.has(finding.propertyKey))));
	if (!kept.length) { return undefined; }
	return previous.uncheckedIssues?.length === kept.length && kept.every((item, i) => previous.uncheckedIssues![i] === item)
		? previous.uncheckedIssues : kept;
}

const optional = ['propertyFindings', 'propertyDifferences', 'relatedLocations', 'fix'] as const;

// Compare the shape actually returned by copyIssues, including the order of position keys.
function sameShape(stored: unknown, incoming: unknown, issue = false): boolean {
	if (Object.is(stored, incoming)) { return true; }
	if (!stored || !incoming || typeof stored !== 'object' || typeof incoming !== 'object' ||
		Array.isArray(stored) !== Array.isArray(incoming)) { return false; }
	const left = Object.keys(stored), right = Object.keys(incoming);
	if (issue) {
		for (const key of optional) { if (!Object.hasOwn(incoming, key)) { right.push(key); } }
	}
	if (left.length !== right.length) { return false; }
	return left.every((key, i) => {
		if (key !== right[i]) { return false; }
		if (issue && key === 'location') { return sameLocation((stored as Issue).location, (incoming as Issue).location); }
		if (issue && key === 'relatedLocations') {
			const old = (stored as Issue).relatedLocations, next = (incoming as Issue).relatedLocations;
			return old === next || (!!old && old.length === next?.length && old.every((location, j) => sameLocation(location, next[j])));
		}
		return sameShape((stored as Record<string, unknown>)[key], (incoming as Record<string, unknown>)[key]);
	});
}

function sameLocation(a: Issue['location'], b: Issue['location']): boolean {
	return a.uri === b.uri && sameShape(a.range.start, b.range.start) && sameShape(a.range.end, b.range.end);
}

function sameMeaning(stored: Issue, incoming: Issue): boolean {
	const { propertyFindings, propertyDifferences, relatedLocations, fix } = incoming;
	return isDeepStrictEqual(stored, { ...incoming, propertyFindings, propertyDifferences, relatedLocations, fix });
}

function ownIssues(previous: readonly Issue[] | undefined, incoming: readonly Issue[]) {
	let changed: Issue[] | undefined;
	let logical = previous?.length !== incoming.length;
	for (let i = 0; i < incoming.length; i++) {
		const old = previous?.[i], issue = incoming[i];
		if (old && sameShape(old, issue, true)) { changed?.push(old); continue; }
		changed ??= previous?.slice(0, i) ?? [];
		changed.push(copyIssue(issue));
		logical ||= !old || !sameMeaning(old, issue);
	}
	return { issues: changed ?? (logical ? previous?.slice(0, incoming.length) ?? empty : previous!), logical };
}

function byLocation(pair?: StoredPair) {
	const result = new Map<string, Issue[]>();
	if (pair && visible(pair)) {
		for (const issue of pair.issues) {
			const uri = pair.basis.uris.keys.get(issue.location.uri)!;
			const issues = result.get(uri);
			if (issues) { issues.push(issue); }
			else { result.set(uri, [issue]); }
		}
	}
	return result;
}

function sameHint(a: Issue, b: Issue) {
	// A new ID can reorder equal positions, including contributions from other targets.
	return a === b || (a.id === b.id && a.message === b.message && a.severity === b.severity && a.ruleId === b.ruleId &&
		isDeepStrictEqual(a.location, b.location));
}

function sameDiagnostic(a: Issue, b: Issue) {
	return a === b || (sameHint(a, b) && isDeepStrictEqual(a.relatedLocations ?? empty, b.relatedLocations ?? empty));
}

function updateAddresses(changes: Changes, previous?: StoredPair, next?: StoredPair) {
	const before = byLocation(previous), after = byLocation(next);
	for (const uri of new Set([...before.keys(), ...after.keys()])) {
		const left = before.get(uri) ?? empty, right = after.get(uri) ?? empty;
		if (left.length !== right.length || left.some((a, i) => !sameDiagnostic(a, right[i]))) { changes.problems.add(uri); }
		const oldHints = left.filter(issue => issue.sourceKind === 'bsl');
		const hints = right.filter(issue => issue.sourceKind === 'bsl');
		if (oldHints.length !== hints.length || oldHints.some((a, i) => !sameHint(a, hints[i]))) { changes.editor.add(uri); }
	}
}

interface ReadContext {
	readProjectSnapshot(project: ProjectRef): ProjectRef;
	currentScan(scan: ScanResult): ScanResult;
	scopes(): Iterable<[string, CheckScope]>;
	snapshot(key: string): SourceSnapshot;
	inventoryRevision(key: string): number;
	checkScope(key: string): CheckScope;
	forUri(uri: string): Iterable<[string, Basis]>;
	currentSkip(id: string): boolean;
	ruleCurrent(scan: ScanResult, id: string): boolean;
	registryCurrent(scan: ScanResult): boolean;
}

export class Results {
	private readonly issueIndex = new IssueIndex();
	private readonly pairs = new Map<string, StoredPair>();
	private readonly primary = new Map<string, Set<string>>();
	private readonly scans = new Map<string, ScanResult>();
	readonly coverage = new ResultCoverage();

	constructor(private readonly context: ReadContext) {}

	has(id: string) { return this.pairs.has(id); }

	prepare(id: string, entry: CommitEntry) {
		const previous = this.pairs.get(id);
		const { status, checkedPropertyKeys, unverifiedPropertyKeys, unchecked } = entry;
		const error = entry.error && { ...entry.error };
		if (previous && status !== 'completed') {
			const logical = previous.status !== status || !isDeepStrictEqual(previous.error, error);
			return { previous, data: logical ? { ...previous, status, error } : previous, locations: previous.basis.uris.locations, logical };
		}
		const { issues, logical } = ownIssues(previous?.issues, entry.issues);
		const uncheckedIssues = previous && unchecked?.length ? retain(previous, issues, unchecked) : undefined;
		const locations = previous && previous.issues === issues && previous.uncheckedIssues === uncheckedIssues ?
			previous.basis.uris.locations : locationsOf(issues, uncheckedIssues);
		const sameCoverage = previous && isDeepStrictEqual(previous.checkedPropertyKeys, checkedPropertyKeys) &&
			isDeepStrictEqual(previous.unverifiedPropertyKeys, unverifiedPropertyKeys) && isDeepStrictEqual(previous.unchecked, unchecked);
		const data = previous && previous.status === status && previous.issues === issues && previous.uncheckedIssues === uncheckedIssues &&
			sameCoverage && isDeepStrictEqual(previous.error, error) ? previous : {
				issues, uncheckedIssues, checkedPropertyKeys: checkedPropertyKeys && [...checkedPropertyKeys],
				unverifiedPropertyKeys: unverifiedPropertyKeys && [...unverifiedPropertyKeys],
				unchecked: copyUnchecked(unchecked), status, error,
			};
		return { previous, data, locations, logical: logical || !sameCoverage || previous?.status !== status ||
			!isDeepStrictEqual(previous?.error, error) };
	}

	apply(id: string, plan: ReturnType<Results['prepare']>, basis: Basis | undefined, changes: Changes): boolean {
		const { previous, data, logical } = plan;
		if (!basis) { return false; }
		if (previous === data && previous.basis === basis) {
			if (visible(previous)) { this.issueIndex.move(id); }
			return false;
		}
		const next = { ...data, basis };
		const before = previous?.basis.ticket, after = basis.ticket;
		const context = !before || !isDeepStrictEqual(before.project, after.project) ||
			before.target.name !== after.target.name || before.target.objectType !== after.target.objectType ||
			before.target.objectBelonging !== after.target.objectBelonging || before.target.sourceRoot !== after.target.sourceRoot ||
			before.target.format !== after.target.format || before.target.uri !== after.target.uri || before.target.sourceKey !== after.target.sourceKey;
		const changed = logical || context || previous?.basis.stale !== basis.stale || before?.sourceVersion !== after.sourceVersion ||
			before?.settingsRevision !== after.settingsRevision || !isDeepStrictEqual(before?.dependencies, after.dependencies);
		this.update(id, changes, previous, next, context);
		this.pairs.set(id, next);
		if (changed || previous?.issues !== next.issues || previous?.uncheckedIssues !== next.uncheckedIssues) {
			if (previous) { changes.include(previous.basis); }
			changes.include(basis);
		}
		return changed;
	}

	private update(id: string, changes: Changes, previous?: StoredPair, next?: StoredPair, context = false): void {
		const before = visible(previous), after = visible(next);
		if (before !== after || (after && previous?.issues !== next?.issues)) {
			updateAddresses(changes, previous, next);
			const oldUris = before ? previous!.basis.uris : undefined, newUris = after ? next!.basis.uris : undefined;
			const oldKeys = new Set(before ? previous!.issues.map(issue => oldUris!.keys.get(issue.location.uri)!) : []);
			const keys = new Set(after ? next!.issues.map(issue => newUris!.keys.get(issue.location.uri)!) : []);
			for (const uri of oldKeys) {
				if (keys.has(uri)) { continue; }
				const ids = this.primary.get(uri)!;
				ids.delete(id);
				if (!ids.size) { this.primary.delete(uri); }
			}
			for (const uri of keys) {
				if (oldKeys.has(uri)) { continue; }
				let ids = this.primary.get(uri);
				if (!ids) { this.primary.set(uri, ids = new Set()); }
				ids.add(id);
			}
			if (after) { this.issueIndex.add(id, next!.issues, changes.buckets, newUris!.keys); }
			else { this.issueIndex.remove(id, changes.buckets); }
		} else if (after) { this.issueIndex.move(id); }
		if (after && context) { this.issueIndex.include(id, changes.buckets); }
	}

	replaceBasis(id: string, basis: Basis): void {
		const pair = this.pairs.get(id);
		if (pair) { this.pairs.set(id, { ...pair, basis }); }
	}

	reserve(id: string, basis: Basis, changes: Changes): void {
		changes.include(basis);
		this.issueIndex.include(id, changes.order ??= new Map());
	}

	visibility(id: string, basis: Basis, hidden: boolean, changes: Changes): void {
		if (!!basis.hidden === hidden) { return; }
		const p = this.pairs.get(id);
		const before = p && p.basis === basis ? { ...p, basis: { ...basis } } : undefined;
		basis.hidden = hidden;
		if (before) { changes.include(basis); this.update(id, changes, before, p); }
	}
	reused(id: string, basis: Basis) {
		const p = this.pairs.get(id);
		if (p?.basis !== basis || p.status !== 'completed') { return; }
		return { issues: p.issues.length, unchecked: p.unchecked };
	}

	hide(id: string, changes: Changes): void {
		const previous = this.pairs.get(id)!;
		changes.include(previous.basis);
		this.update(id, changes, previous);
	}

	remove(id: string, changes: Changes): void {
		this.hide(id, changes);
		this.pairs.delete(id);
	}

	clearScans(key: string, stale = false): void {
		for (const [id, scan] of this.scans) {
			if (scan.projectKey !== key) { continue; }
			if (stale) { this.scans.set(id, { ...scan, inventoryCurrent: false, complete: false, status: 'stale' }); }
			else { this.scans.delete(id); }
		}
	}

	recordScan(scan: ScanResult): boolean {
		this.scans.set(scan.runId, copyScan(scan));
		if (this.scans.size > 100) {
			for (const [id, item] of this.scans) {
				if (item.status !== 'queued' && item.status !== 'running') { this.scans.delete(id); break; }
			}
		}
		return true;
	}
	private *pairsForUriKey(uri?: string, current = false): Iterable<StoredPair> {
		if (!uri) { yield* this.pairs.values(); return; }
		const ids = current ? this.primary.get(uri) ?? [] : Array.from(this.context.forUri(uri), ([id]) => id);
		for (const id of ids) {
			const pair = this.pairs.get(id);
			if (pair) { yield pair; }
		}
	}
	getIssueTreeSummary(grouping: IssueGrouping) { return this.issueIndex.summary(grouping); }
	getIssueTreeFiles(branch: IssueTreeBranch, withContext = false): IssueTreeFileSummary[] {
		const files = this.issueIndex.files(branch);
		return withContext ? files.map(file => this.withFileContext(file)) : files;
	}
	getIssueTreeFile(key: IssueTreeFileKey, withContext = false): IssueTreeFileSummary | undefined {
		const file = this.issueIndex.file(key);
		return file && withContext ? this.withFileContext(file) : file;
	}
	private withFileContext(file: IssueTreeFileSummary): IssueTreeFileSummary {
		let project: ProjectRef | undefined;
		let target: IssueTreeFileContext['target'];
		let locationUri: string | undefined;
		for (const { projectKey, ruleId, targetKey, locationUri: primaryUri } of this.issueIndex.filePairs(file)) {
			const pair = this.pairs.get(pairKey(projectKey, ruleId, targetKey));
			if (!pair) { return file; }
			const snapshot = pair.basis.ticket.project;
			if (project && project !== snapshot &&
				(!isDeepStrictEqual(project.layout, snapshot.layout) || !isDeepStrictEqual(project.excludedRoots, snapshot.excludedRoots))) { return file; }
			project ??= snapshot;
			if (primaryUri !== file.uri) { locationUri ??= primaryUri; }
			if (pair.basis.uris.target !== file.uri) { continue; }
			const { uri, sourceKey, sourceRoot, format, objectType, name } = pair.basis.ticket.target;
			if (target && (target.sourceKey !== sourceKey || target.format !== format ||
				(target.sourceRoot !== sourceRoot && keyOfPath(target.sourceRoot) !== keyOfPath(sourceRoot)) ||
				(target.objectType !== undefined && objectType !== undefined && target.objectType !== objectType) ||
				(target.name !== undefined && name !== undefined && target.name !== name))) { return file; }
			target = { uri, sourceKey, sourceRoot, format, objectType: objectType ?? target?.objectType, name: name ?? target?.name };
		}
		return project ? { ...file, context: {
			project: this.context.readProjectSnapshot(project), ...(locationUri && { uri: locationUri }), ...(target && { target }),
		} } : file;
	}
	getIssueTreeIssues(key: IssueTreeFileKey): Issue[] { return copyIssues(this.issueIndex.issues(key)); }
	getIssues(filter: IssueFilter = {}): readonly Issue[] {
		return this.issuesForFilter(filter, filterUriKey(filter));
	}
	private issuesForFilter(filter: IssueFilter, uri: string | undefined): readonly Issue[] {
		const found: Issue[] = [];
		for (const pair of this.pairsForUriKey(uri, filter.status === 'current')) {
			if (filter.status === 'current' && pair.status !== 'completed') { continue; }
			if (filter.status !== 'all' && filter.status !== 'stale' && inactive(pair)) { continue; }
			if (!matchesTicket(pair.basis.ticket, filter)) { continue; }
			const current = filter.status !== 'stale' || inactive(pair) ? pair.issues : [];
			const retained = filter.status === 'all' || filter.status === 'stale' ? pair.uncheckedIssues : undefined;
			for (const issue of retained?.length ? [...current, ...retained] : current) {
				if ((uri && pair.basis.uris.keys.get(issue.location.uri) !== uri) ||
					(filter.area && issue.area !== filter.area) ||
					(filter.category && issue.category !== filter.category) ||
					(filter.severity && issue.severity !== filter.severity)) { continue; }
				found.push(issue);
			}
		}
		found.sort((a, b) => compareText(a.projectKey, b.projectKey) ||
			compareText(a.location.uri, b.location.uri) ||
			a.location.range.start.line - b.location.range.start.line ||
			a.location.range.start.character - b.location.range.start.character ||
			compareText(a.ruleId, b.ruleId) || compareText(a.id, b.id));
		return copyIssues(found);
	}
	getTarget(pair: Pick<PairState, 'projectKey' | 'ruleId' | 'targetKey'>): TargetDescriptor | undefined {
		const target = this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.basis.ticket.target;
		return target && { ...target, metadata: target.metadata && { ...target.metadata } };
	}
	getPairStates(filter: IssueFilter = {}): readonly PairState[] {
		return this.pairStatesForFilter(filter, filterUriKey(filter));
	}
	private pairStatesForFilter(filter: IssueFilter, uri: string | undefined): readonly PairState[] {
		return [...this.pairsForUriKey(uri)].filter((pair) =>
			matchesTicket(pair.basis.ticket, filter) && matchesStatus(filter.status, inactive(pair))
		).map((pair) => ({
			projectKey: pair.basis.ticket.projectKey, ruleId: pair.basis.ticket.ruleId,
			targetKey: pair.basis.ticket.target.targetKey, sourceKey: pair.basis.ticket.target.sourceKey,
			area: pair.basis.ticket.area, category: pair.basis.ticket.category, severity: pair.basis.ticket.severity,
			status: pair.status, stale: inactive(pair),
			uri: pair.basis.uris.target,
			sourceVersion: pair.basis.ticket.sourceVersion,
			checkedPropertyKeys: pair.status === 'completed' && !inactive(pair) && pair.checkedPropertyKeys ? [...pair.checkedPropertyKeys] : undefined,
			unverifiedPropertyKeys: pair.status === 'completed' && !inactive(pair) && pair.unverifiedPropertyKeys ? [...pair.unverifiedPropertyKeys] : undefined,
			...(pair.status === 'completed' && !inactive(pair) && pair.unchecked && { unchecked: copyUnchecked(pair.unchecked) }),
			error: pair.error ? { ...pair.error } : undefined,
		})).sort((a, b) => compareText(a.projectKey, b.projectKey) ||
			compareText(a.targetKey, b.targetKey) || compareText(a.ruleId, b.ruleId));
	}
	query(filter: IssueFilter = {}): IssueQueryResult {
		const uri = filterUriKey(filter);
		const scopedStates = this.pairStatesForFilter({ ...filter, status: 'all' }, uri);
		const scans = Array.from(this.scans.values(), scan => this.context.currentScan(scan));
		const failures = new Map<string, CodeStyleError>();
		const gitErrors = new Map<string, { errors: CodeStyleError[]; keys: Set<string> }>();
		for (const [key, scope] of this.context.scopes()) {
			if (scope.error) { failures.set(key, scope.error); }
			if (filter.projectKey && key !== filter.projectKey) { continue; }
			const current = scope.git?.errors;
			if (!current?.length) { continue; }
			const snapshot = this.context.snapshot(key);
			const { errors } = gitCoverage(scope, sourceKey => snapshot.enabled(sourceKey), undefined, filter, current);
			if (errors.length) { gitErrors.set(key, { errors, keys: new Set(errors.map(gitErrorKey)) }); }
		}
		const selector = filter.sourceKey ?? filter.targetKey;
		let uriOwner: string | undefined;
		if (uri && failures.size) {
			const file = filePath(uri)!;
			const projects = new Set([...Array.from(this.context.scopes(), ([key]) => key), ...scopedStates.map(pair => pair.projectKey),
				...scans.map(scan => scan.projectKey)]);
			for (const key of projects) {
				if ((!uriOwner || key.length > uriOwner.length) && sameOrUnder(file, key)) { uriOwner = key; }
			}
		}
		const includesScope = (key: string) => (!filter.projectKey || filter.projectKey === key) &&
			(!selector || selector.startsWith(key + '|')) && (!uri || uriOwner === key);
		const history = failures.size ? scans.filter(scan => !failures.has(scan.projectKey) || includesScope(scan.projectKey)) : scans;
		const summary = summarizeScans(history, scopedStates, filter, uri, {
			inventory: (key) => this.context.inventoryRevision(key),
			sourceKind: pair => this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.basis.ticket.target.sourceKind,
			currentSkip: (projectKey, ruleId, targetKey) => this.context.currentSkip(pairKey(projectKey, ruleId, targetKey)),
			registryCurrent: scan => this.context.registryCurrent(scan),
			gitErrorMatches: (error, scan) => gitErrors.get(scan.projectKey)?.keys.has(gitErrorKey(error)) ?? false,
			coversGitSource: (scan, sourceKey) => scan.checkMode === 'changes' &&
				this.context.snapshot(scan.projectKey).enabled(sourceKey) &&
				(this.context.checkScope(scan.projectKey).git?.sources.some(source => source.sourceKey === sourceKey) ?? false),
			ruleCurrent: (scan, id) => this.context.ruleCurrent(scan, id),
		});
		const errors = summary.errors.map(error => ({ ...error }));
		const seenGit = new Set(errors.filter(isGitError).map(gitErrorKey));
		for (const current of gitErrors.values()) {
			for (const error of current.errors) {
				const errorKey = gitErrorKey(error);
				if (!seenGit.has(errorKey)) { seenGit.add(errorKey); errors.push({ ...error }); }
			}
		}
		for (const [key, error] of failures) {
			if (!includesScope(key)) { continue; }
			if (!errors.some(e => e.projectKey === key && e.code === error.code && e.message === error.message)) {
				errors.push({ ...error });
			}
		}
		const pairStates = filter.status ? scopedStates.filter(state => matchesStatus(filter.status, state.stale)) : scopedStates;
		return { ...summary, errors, complete: summary.complete && !errors.length &&
			![...this.context.scopes()].some(([key, scope]) => scope.gitPending &&
				(!filter.projectKey || filter.projectKey === key) && (!selector || selector.startsWith(key + '|')) &&
				(!uri || sameOrUnder(filePath(uri)!, key))),
			issues: this.issuesForFilter(filter, uri), pairStates };
	}


	dispose(): void {
		this.issueIndex.clear();
		this.pairs.clear();
		this.primary.clear();
		this.coverage.clear();
		this.scans.clear();
	}
}
