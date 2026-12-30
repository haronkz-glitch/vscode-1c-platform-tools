import { PairReader, pairTarget } from './pairRows';
import { ScanHistory } from './scanHistory';
import { ownIssues, type IssueRow } from './issueRows';
import { filePath } from '../../sources/project/sourcePaths';
import { isDeepStrictEqual } from 'node:util';
import { sameOrUnder } from '../../../../shared/projectLayout';
import { canonicalFileUri, compareText, keyOfPath } from '../identity';
import { IssueIndex, type BucketChanges } from './issueIndex';
import { selectScans, summarizeScans } from './scanSummary';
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

const copyIssues = (rows: readonly IssueRow[]) => rows.map(row => row.full());

interface StoredPair extends PropertyCoverage {
	readonly basis: Basis;
	readonly issues: readonly IssueRow[];
	readonly uncheckedIssues?: readonly IssueRow[];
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
const empty: readonly IssueRow[] = [];

const noLocations:ReadonlyMap<string,boolean>=new Map();
function locationsOf(issues: readonly IssueRow[], retained?: readonly IssueRow[]) {
	if(!issues.length && !retained?.length){return noLocations;}
	const locations = new Map<string, boolean>();
	for (const list of [issues, retained ?? empty]) {
		for (const issue of list) {
			if (locations.get(issue.point[0]) === false) { locations.delete(issue.point[0]); }
			locations.set(issue.point[0], true);
			for (const uri of issue.relatedUris) {
				if (!locations.has(uri)) { locations.set(uri, false); }
			}
		}
	}
	return locations;
}

function retain(previous: StoredPair, issues: readonly IssueRow[], unchecked: NonNullable<PropertyCoverage['unchecked']>) {
	const confirmed = new Set(issues.map(issue => issue.id));
	const all = unchecked.some(reason => reason.propertyKeys === undefined);
	const keys = new Set(unchecked.flatMap(reason => reason.propertyKeys ?? []));
	const kept = [...previous.issues, ...(previous.uncheckedIssues ?? [])].filter(issue => !confirmed.has(issue.id) &&
		(all || (issue.value('anchor') !== undefined && keys.has(issue.value('anchor')!)) ||
			issue.value('propertyFindings')?.some(finding => keys.has(finding.propertyKey)) ||
			issue.value('propertyDifferences')?.some(finding => keys.has(finding.propertyKey))));
	if (!kept.length) { return undefined; }
	return previous.uncheckedIssues?.length === kept.length && kept.every((item, i) => previous.uncheckedIssues![i] === item)
		? previous.uncheckedIssues : kept;
}

function byLocation(pair?: StoredPair) {
	const result = new Map<string, IssueRow[]>();
	if (pair && visible(pair)) {
		for (const issue of pair.issues) {
			const uri = pair.basis.uris.keys.get(issue.point[0])!;
			const issues = result.get(uri);
			if (issues) { issues.push(issue); }
			else { result.set(uri, [issue]); }
		}
	}
	return result;
}

function sameHint(a: IssueRow, b: IssueRow) {
	// A new ID can reorder equal positions, including contributions from other targets.
	return a === b || (a.id === b.id && a.message === b.message && a.header.severity === b.header.severity && a.header.ruleId === b.header.ruleId &&
		a.point[0]===b.point[0] && a.point[1]===b.point[1] && a.point[2]===b.point[2] && a.point[3]===b.point[3] && a.point[4]===b.point[4]);
}

function sameDiagnostic(a: IssueRow, b: IssueRow) {
	return a === b || (sameHint(a, b) && isDeepStrictEqual(a.value('relatedLocations') ?? empty, b.value('relatedLocations') ?? empty));
}

function updateAddresses(changes: Changes, previous?: StoredPair, next?: StoredPair) {
	const before = byLocation(previous), after = byLocation(next);
	for (const uri of new Set([...before.keys(), ...after.keys()])) {
		const left = before.get(uri) ?? empty, right = after.get(uri) ?? empty;
		if (left.length !== right.length || left.some((a, i) => !sameDiagnostic(a, right[i]))) { changes.problems.add(uri); }
		const oldHints = left.filter(issue => issue.header.sourceKind === 'bsl');
		const hints = right.filter(issue => issue.header.sourceKind === 'bsl');
		if (oldHints.length !== hints.length || oldHints.some((a, i) => !sameHint(a, hints[i]))) { changes.editor.add(uri); }
	}
}

interface ReadContext {
	changed(key:string):void;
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
	private readonly targets = new Map<string,Set<string>>();
	private readonly scans = new ScanHistory();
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
		const { issues, logical } = ownIssues(previous?.issues, entry.issues,entry.packedIssues);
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
		if(!previous){const key=basis.ticket.target.targetKey;let ids=this.targets.get(key);if(!ids){this.targets.set(key,ids=new Set());}ids.add(id);}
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
			const oldKeys = new Set(before ? previous!.issues.map(issue => oldUris!.keys.get(issue.point[0])!) : []);
			const keys = new Set(after ? next!.issues.map(issue => newUris!.keys.get(issue.point[0])!) : []);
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
		const key=this.pairs.get(id)!.basis.ticket.target.targetKey;
		this.hide(id, changes);
		this.pairs.delete(id);
		const ids=this.targets.get(key)!;ids.delete(id);if(!ids.size){this.targets.delete(key);}
	}

	clearScans(key: string, stale = false): void {
		this.scans.clear(key,stale);this.context.changed(key);
	}
	recordScan(scan:ScanResult):boolean{for(const key of this.scans.record(scan)){this.context.changed(key);}return true;}
	private *pairsForUriKey(uri:string|undefined,current=false,filter:IssueFilter={}): Iterable<StoredPair> {
		if (!uri) {
			if(filter.targetKey){
				if(filter.projectKey && filter.ruleId){
					const p=this.pairs.get(pairKey(filter.projectKey,filter.ruleId,filter.targetKey));if(p){yield p;}
				}else{for(const id of this.targets.get(filter.targetKey)??[]){yield this.pairs.get(id)!;}}
			}else{yield* this.pairs.values();}
			return;
		}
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
		return copyIssues(this.issueRows(filter));
	}
	issueRows(filter: IssueFilter = {}, uri = filterUriKey(filter)): readonly IssueRow[] {
		const found: IssueRow[] = [];
		for (const pair of this.pairsForUriKey(uri, filter.status === 'current',filter)) {
			if (filter.status === 'current' && pair.status !== 'completed') { continue; }
			if (filter.status !== 'all' && filter.status !== 'stale' && inactive(pair)) { continue; }
			if (!matchesTicket(pair.basis.ticket, filter)) { continue; }
			const current = filter.status !== 'stale' || inactive(pair) ? pair.issues : [];
			const retained = filter.status === 'all' || filter.status === 'stale' ? pair.uncheckedIssues : undefined;
			for (const issue of retained?.length ? [...current, ...retained] : current) {
				if ((uri && pair.basis.uris.keys.get(issue.point[0]) !== uri) ||
					(filter.area && issue.header.area !== filter.area) ||
					(filter.category && issue.header.category !== filter.category) ||
					(filter.severity && issue.header.severity !== filter.severity)) { continue; }
				found.push(issue);
			}
		}
		found.sort((a, b) => compareText(a.header.projectKey, b.header.projectKey) ||
			compareText(a.point[0], b.point[0]) || a.point[1] - b.point[1] || a.point[2] - b.point[2] ||
			compareText(a.header.ruleId, b.header.ruleId) || compareText(a.id, b.id));
		return found;
	}
	getTarget(pair: Pick<PairState, 'projectKey' | 'ruleId' | 'targetKey'>): TargetDescriptor | undefined {
		const target = this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.basis.ticket.target;
		return target && pairTarget(target);
	}
	getPairStates(filter: IssueFilter = {}): readonly PairState[] {
		return this.pairStatesForFilter(filter, filterUriKey(filter));
	}
	pairRows(filter: IssueFilter = {}, uri=filterUriKey(filter), uncheckedOnly = false): readonly PairReader[] {
		const selected: StoredPair[] = [];
		for (const pair of this.pairsForUriKey(uri, false, filter)) {
			if (uncheckedOnly && (!pair.unchecked?.length || !visible(pair))) { continue; }
			if (matchesTicket(pair.basis.ticket, filter) && matchesStatus(filter.status, inactive(pair))) { selected.push(pair); }
		}
		return selected.sort((a,b)=>compareText(a.basis.ticket.projectKey,b.basis.ticket.projectKey)||
			compareText(a.basis.ticket.target.targetKey,b.basis.ticket.target.targetKey)||compareText(a.basis.ticket.ruleId,b.basis.ticket.ruleId))
			.map(pair=>new PairReader(pair));
	}
	private pairStatesForFilter(filter:IssueFilter,uri:string|undefined){return this.pairRows(filter,uri).map(row=>row.full());}
	scansForFilter(filter: IssueFilter = {}) { return this.collectionSummary(filter, false).scans; }
	scanById(runId: string) { return this.context.currentScan(this.scans.get(runId)); }
	query(filter:IssueFilter={}){return this.collectionSummary(filter,true);}
	private collectionSummary(filter:IssueFilter,full:boolean):IssueQueryResult {
		const uri = filterUriKey(filter);
		const all={...filter,status:'all'} as const;
		const scopedStates=full?this.pairStatesForFilter(all,uri):[];
		const selection=full?scopedStates:!filter.targetKey&&!uri?[]:this.pairRows(all,uri).map(row=>row.pick(['projectKey','targetKey','ruleId','sourceKey','uri']));
		const scans = [...this.scans.values()].filter(s=>!filter.projectKey||filter.projectKey===s.projectKey).map(s=>this.context.currentScan(s));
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
			const projects = new Set([...Array.from(this.context.scopes(), ([key]) => key), ...selection.map(pair => pair.projectKey),
				...scans.map(scan => scan.projectKey)]);
			for (const key of projects) {
				if ((!uriOwner || key.length > uriOwner.length) && sameOrUnder(file, key)) { uriOwner = key; }
			}
		}
		const includesScope = (key: string) => (!filter.projectKey || filter.projectKey === key) &&
			(!selector || selector.startsWith(key + '|')) && (!uri || uriOwner === key);
		const history = failures.size ? scans.filter(scan => !failures.has(scan.projectKey) || includesScope(scan.projectKey)) : scans;
		const context:Parameters<typeof selectScans>[4] = {
			inventory: (key) => this.context.inventoryRevision(key),
			sourceKind: pair => this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.basis.ticket.target.sourceKind,
			currentSkip: (projectKey, ruleId, targetKey) => this.context.currentSkip(pairKey(projectKey, ruleId, targetKey)),
			registryCurrent: scan => this.context.registryCurrent(scan),
			gitErrorMatches: (error, scan) => gitErrors.get(scan.projectKey)?.keys.has(gitErrorKey(error)) ?? false,
			coversGitSource: (scan, sourceKey) => scan.checkMode === 'changes' &&
				this.context.snapshot(scan.projectKey).enabled(sourceKey) &&
				(this.context.checkScope(scan.projectKey).git?.sources.some(source => source.sourceKey === sourceKey) ?? false),
			ruleCurrent: (scan, id) => this.context.ruleCurrent(scan, id),
		};
		if(!full){return {issues:[],pairStates:[],errors:[],complete:false,scans:selectScans(history,selection,filter,uri,context).scans};}
		const summary=summarizeScans(history,scopedStates,filter,uri,context);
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
			issues: full?copyIssues(this.issueRows(filter, uri)):[], pairStates };
	}


	dispose(): void {
		this.issueIndex.clear();
		this.pairs.clear();this.targets.clear();
		this.primary.clear();
		this.coverage.clear();
		this.scans.dispose();
	}
}
