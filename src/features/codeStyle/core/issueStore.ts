import type { FileVersionFact, FileEffect } from './store/fileFacts';
import { type Selector, type Selection } from './store/fileSelection';
import { StoreReader } from './store/storeReader';
import type { ReadScope, ReadView, StoreQuery } from './store/readView';
import { Signal } from './store/signal';
import type * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import { sameOrUnder } from '../../../shared/projectLayout';
import { filePath } from '../sources/project/sourcePaths';
import { canonicalFileUri, originalBslUris, targetKeyOfPathKey, keyOfPath } from './identity';
import { freezeSnapshot } from './sourceVersion';
import { bslBatchUriResolver, requiresBslVersion, validateBslBatch } from './store/bslBatch';
import { consistentMetadata } from './store/metadataVerification';
import { pairKey, type AffectedPair, type Basis, type CommitEntry, type CommitResult,
	type CommitTicket, type CoverageRoute, type RetryInput, type RuleRevisionReader } from './store/contracts';
import { confirmedInputs } from '../sources/freshness/inputs';
import { InputObservations } from './store/inputObservations';
import { Freshness, type Observe, readProjectSnapshot, registerProjectSnapshot } from './store/freshness';
import { PairReuse, type ReuseRoute, type ReuseTarget, type RuleEvidenceSetting, type ReuseInputChange } from './store/pairReuse';
import type { Totals } from './store/scanLedger';
import { Results, Changes, copyUnchecked } from './store/results';
import { gitBranch, type CheckScope } from './checkScope';
import type { InventoryChange, InventorySlice } from '../contracts/inputs';
import type { CodeStyleError, SourceKind, ProjectRef, TargetDescriptor, SourceRef } from '../contracts/targets';
import type { Issue, PropertyCoverage } from '../contracts/diagnostics';
import type { IssueFilter, PairStatus, ScanResult, StoreChange, PairState, IssueGrouping, IssueTreeBranch, IssueTreeFileKey } from './types';
import type { RuleDefinition } from '../contracts/rule';

export type { AffectedPair, CommitEntry, CommitResult, CommitTicket, CoverageRoute } from './store/contracts';

const gitSourceState = (scope: Omit<CheckScope, 'revision'>, key: string): unknown => {
	const source = scope.git?.sources.find(item => item.sourceKey === key);
	return [source, scope.git?.repositories.filter(repo => source?.repositoryKeys.includes(repo.repositoryKey)).map(gitBranch)];
};

function affectedPair({ projectKey, ruleId, target }: Pick<CommitTicket, 'projectKey' | 'ruleId' | 'target'>, targetUri: string): AffectedPair {
	const pair = { projectKey, ruleId, sourceKey: target.sourceKey, sourceKind: target.sourceKind, targetKey: target.targetKey, targetUri };
	if (target.sourceKind === 'bsl' && target.uri !== targetUri) { originalBslUris.set(pair, target.uri); }
	return pair;
}

/** Commit both owners before dispatching any public or presentation event. */
export class IssueStore implements vscode.Disposable {
	private readonly freshness: Freshness;
	private readonly results: Results;
	private readonly reader:StoreReader;
	private readonly reuse: PairReuse;
	private readonly emitter = new Signal<StoreChange>();
	private readonly dependencyChanged = new Signal<readonly AffectedPair[]>();
	private readonly problems = new Signal<readonly string[]>();
	private readonly editor = new Signal<readonly string[]>();
	private readonly readiness = new Signal<string>();
	private disposed = false;
	private notifications?: (() => void)[];

	readonly onDidChange = this.emitter.event;
	readonly onDidChangeBeforeCommit = this.dependencyChanged.event;
	readonly onDidChangeProblems = this.problems.event;
	readonly onDidChangeEditor = this.editor.event;
	readonly onDidChangeCoverage = this.readiness.event;
	readonly sourceScope;

	constructor(private readonly appliesToTarget?: (ruleId: string, target: TargetDescriptor) => boolean,
		definitionRevision?: (id: string) => number | undefined, private readonly registryRevision?: () => number) {
		const fresh = this.freshness = new Freshness(definitionRevision);
		const { sources } = fresh;
		this.sourceScope = { snapshot: sources.snapshot.bind(sources), watch: sources.watch.bind(sources) };
		this.results = new Results({
			changed:key=>this.observeControl(key),
			readProjectSnapshot,
			currentScan: scan => fresh.currentScan(scan,this.registryRevision,true),
			scopes: () => fresh.scopes(),
			snapshot: key => sources.snapshot(key),
			inventoryRevision: key => fresh.inventoryRevision(key),
			checkScope: key => fresh.checkScope(key),
			forUri: uri => fresh.forUri(uri),
			currentSkip: id => fresh.currentSkip(id),
			registryCurrent: scan => !this.registryRevision || scan.registryRevision === this.registryRevision(),
			ruleCurrent: (scan, id) => scan.ruleEpochs?.[id] === fresh.ruleGeneration(scan.projectKey, id) &&
				fresh.revisionCurrent(scan.projectKey, id, scan.ruleRevisions?.[id]),
		});
		this.reader=new StoreReader(this.results);
		this.reuse = new PairReuse(fresh, this.results, changes => {
			if (!changes.projects.size) { return; }
			for (const key of changes.projects) { this.coverage.touch(key); this.noteReadiness(key); }
			this.publish('settings', changes);
		});
	}

	planSettingsRoutes(key: string, runId: string, routes: readonly ReuseRoute[]) { return this.reuse.routes(key, runId, routes); }
	selectMissingBatch(key: string, runId: string, batch: readonly ReuseTarget[]) { return this.reuse.batch(key, runId, batch); }
	forgetReusedTarget(key: string, runId: string, targetKey: string) { this.reuse.forgetTarget(key, runId, targetKey); }
	releaseReuse(runId: string) { this.reuse.release(runId); }
	reusePlanCurrent(key:string,runId:string){return this.reuse.currentPlan(key,runId);}
	hasReuse(runId: string) { return this.reuse.has(runId); }
	collectReused(key: string, runId: string, applicable: Set<string>, rejected: Map<string, Set<string>>, totals: Totals) {
		return this.reuse.collect(key, runId, applicable, rejected, totals);
	}
	shouldKeepWatch(key:string){return this.executeRead({filter:{projectKey:key},projection:'watch'},()=>this.watchProof(key));}
	private watchProof(key: string) {
		if (this.coverage.hasFull(key)) { return true; }
		for (const all of [this.freshness.entries(), this.freshness.skips()]) {
			for (const [, b] of all) {
				if (b.ticket.projectKey === key && b.confirmed && !b.stale && this.freshness.evidenceFor(key, b.ticket.ruleId)?.reusable) { return true; }
			}
		}
		return false;
	}
	invalidateReuseInputs(key: string, reason: ReuseInputChange, roots?: readonly string[]) {
		const fresh = this.freshness, changes = new Changes();
		fresh.environment.change(key, reason, roots);
		for (const skip of [false, true]) {
			for (const [id, b] of skip ? fresh.skips() : fresh.entries()) {
				if (!b.stale && (!key || key === b.ticket.projectKey) && !fresh.environment.current(b.ticket)) {
					changes.include(b);
					this.markStale(id, b, changes, skip);
				}
			}
		}
		// Empty inventories have no pairs to revoke: their route still depends on the source environment.
		for (const project of key ? [key] : this.coverage.projectKeys()) {
			const before = this.coverage.revision(project);
			this.coverage.blockUnits(project, u => {
				if (reason === 'metadataEnvironment' && u.kind !== 'metadata' && u.kind !== 'form' || reason === 'encoding' && u.kind !== 'bsl') { return false; }
				const source = u.sourceKey.slice(u.sourceKey.lastIndexOf('|') + 1);
				return !roots || roots.some(root => sameOrUnder(source, root) || (reason === 'watch' && sameOrUnder(root, source)));
			});
			this.coverageChanged(project, before);
		}
		if (changes.projects.size) { this.publish('invalidate', changes); }
	}

	importFacts(state: ReturnType<Freshness['exportFacts']>) { this.freshness.importFacts(state); }
	static pairId = pairKey;
	static projectSnapshot(project: ProjectRef): ProjectRef {
		return registerProjectSnapshot(freezeSnapshot(structuredClone(project)));
	}
	observeControl(key:string){this.reader.change(key);}
	executeRead<Q extends ReadScope,T>(q:Q,projection:(view:ReadView,q:Q)=>T):T{
		if(this.disposed){throw new Error('Хранилище Store закрыто.');}
		return this.reader.executeRead(q,projection);
	}
	read<const Q extends StoreQuery>(q:Q){if(this.disposed){throw new Error('Хранилище Store закрыто.');}return this.reader.read(q);}
	// Existing UI/service readers expose the cleared view after disposal; the new API rejects further reads.
	getIssueTreeSummary(grouping: IssueGrouping) { return this.reader.executeRead({},v=>v.treeSummary(grouping)); }
	getIssueTreeFiles(branch: IssueTreeBranch, withContext?: boolean) { return this.reader.executeRead({},v=>v.treeFiles(branch,withContext)); }
	getIssueTreeFile(key: IssueTreeFileKey, withContext?: boolean) { return this.reader.executeRead({filter:{projectKey:key.projectKey}},v=>v.treeFile(key,withContext)); }
	getIssueTreeIssues(key: IssueTreeFileKey) { return this.reader.executeRead({filter:{projectKey:key.projectKey}},v=>v.treeIssues(key)); }
	metadataSlice(filter: IssueFilter) {
		return this.reader.executeRead({filter},view=>{
			const pairStates=view.pairRows(filter).filter(row=>row.field('uri')===filter.uri).map(row=>row.full());
			const target=pairStates.length?view.getTarget(pairStates[0]):undefined;
			return {pairStates,target,issues:target?view.issueRows(filter).map(row=>row.full()):[]};
		});
	}
	getIssues(filter?: IssueFilter) {return this.reader.read({kind:'issues',filter}).rows;}
	getTarget(pair:Pick<PairState,'projectKey'|'ruleId'|'targetKey'>) {return this.reader.executeRead({filter:{projectKey:pair.projectKey}},v=>v.getTarget(pair));}
	getPairStates(filter?:IssueFilter){return this.reader.read({kind:'pairs',filter}).rows;}
	query(filter?:IssueFilter){return this.reader.read({kind:'result',filter}).value;}
	queryResultsOnly(filter?: IssueFilter) { return this.reader.read({kind:'result',filter,includeScans:false}).value; }

	setRevisionResolver(resolve: (projectKey: string, ruleId: string) => string | undefined,
		revisionsFor?: (projectKey: string) => RuleRevisionReader): void {
		this.freshness.setRevisionResolver(resolve, revisionsFor);
	}
	observeVersions(changed: (uri: string) => void) { this.freshness.inputs.changed = changed; }
	publishInputChanges(publish: Freshness['publish']) { this.freshness.publish = publish; }
	fileGeneration(uri: string) { return this.freshness.fileGeneration(uri); }
	projectGeneration(key: string) { return this.freshness.projectGeneration(key); }
	inventoryRevision(key: string) { return this.freshness.inventoryRevision(key); }
	bumpInventory(key: string) { this.freshness.bumpInventory(key);this.observeControl(key); }
	ruleGeneration(key: string, id: string) { return this.freshness.ruleGeneration(key, id); }
	checkScope(key: string) { return this.freshness.checkScope(key); }
	changedVersionUris(key: string, current: () => boolean) { return this.freshness.inputs.changedVersionUris(key,current,read=>this.executeRead({filter:{projectKey:key},projection:'inputVersions'},()=>read())); }
	retainInput(projectKey: string, uri: string) { return this.freshness.retainInput(projectKey, uri); }
	isDirtyFile(uri: string) { return this.freshness.isDirtyFile(uri); }
	setDirtyFile(uri: string, dirty: boolean) { return this.freshness.setDirtyFile(uri, dirty); }
	tracksUri(uri: string) { return this.freshness.tracksUri(uri); }
	trackedProjects(uri: string) { return this.freshness.trackedProjects(uri); }
	knownSourceVersion(uri: string) { return this.freshness.knownSourceVersion(uri); }
	watchMetadataTargets(targets: readonly TargetDescriptor[]) { return this.freshness.watchMetadataTargets(targets); }
	ticket(input: Parameters<Freshness['ticket']>[0]): CommitTicket { return this.freshness.ticket(input); }

	private get coverage() { return this.results.coverage; }

	private publish(reason: StoreChange['reason'], changes: Changes): void {
		if (this.disposed) { return; }
		for(const project of changes.projects){this.observeControl(project);}
		const event = { reason, issueBuckets: changes.orderedBuckets(), uris: [...changes.uris],
			projectKeys: [...changes.projects], ruleIds: [...changes.rules] };
		if (changes.problems.size) { this.notify(this.problems, [...changes.problems]); }
		if (changes.editor.size) { this.notify(this.editor, [...changes.editor]); }
		this.notify(this.emitter, event);
	}

	applyFileChange<T>(apply: () => T): T {
		if (this.notifications) { return apply(); }
		const pending: (() => void)[] = [];
		this.notifications = pending;
		try { return apply(); }
		finally {
			this.notifications = undefined;
			for (const notify of pending) { notify(); }
		}
	}

	private notify<T>(emitter: Signal<T>, event: T): void {
		if (this.disposed) { return; }
		if (this.notifications) { this.notifications.push(() => this.notify(emitter, event)); return; }
		try { emitter.fire(event); } catch { /* Subscriber failures cannot roll back commits. */ }
	}

	private noteReadiness(key:string){this.observeControl(key);this.notify(this.readiness,key);}
	private coverageChanged(key: string, before: number): void {
		if (before !== this.coverage.revision(key)) { this.noteReadiness(key); }
	}

	applySourceScope(projectKey: string, disabled: ReadonlySet<string> | undefined, knownKeys?: readonly string[]) {
		const sources = this.freshness.sources;
		const delta = this.disposed ? { changed: false, enabled: [], disabled: [] } : sources.apply(projectKey, disabled, knownKeys);
		if (delta.changed) {
			this.freshness.publish?.({ type: 'remove', key: projectKey, project: false,
				sources: disabled && [...delta.disabled, ...delta.enabled] });
			const change = this.clearSources(projectKey, disabled ? delta.disabled : undefined);
			this.observeControl(projectKey);
			sources.notify(projectKey);
			if (change.rules.size) { this.publish('settings', change); }
			else { this.noteReadiness(projectKey); }
		}
		return delta;
	}

	resultRevision(key: string): number { return this.executeRead({filter:{projectKey:key},projection:'resultRevision'},()=>this.coverage.revision(key)); }
	confirmCoverageResolution(key: string, generation: number, sequence: number, error?: CodeStyleError): void {
		if (!this.disposed && this.projectGeneration(key) === generation) {
			const before = this.coverage.revision(key);
			this.coverage.confirmResolution(key, sequence, error);
			this.coverageChanged(key, before);
		}
	}
	coverageErrors(project: ProjectRef, enabledSources: readonly SourceRef[], selectedRules: readonly Pick<RuleDefinition, 'id' | 'sourceKinds'>[]): readonly CodeStyleError[] {
		return this.executeRead({filter:{projectKey:project.key},projection:'coverageErrors'},()=>this.readCoverageErrors(project,enabledSources,selectedRules));
	}
	private readCoverageErrors(project:ProjectRef,enabledSources:readonly SourceRef[],selectedRules:readonly Pick<RuleDefinition,'id'|'sourceKinds'>[]){
		const failedResolution = this.coverage.resolutionError(project.key);
		if (failedResolution) { return [{ ...failedResolution }]; }
		const changed = this.checkScope(project.key).changed;
		const snapshot = this.sourceScope.snapshot(project.key);
		const errors = new Map<string, CodeStyleError>();
		for (const source of enabledSources) {
			for (const rule of selectedRules) {
				for (const kind of rule.sourceKinds) {
					if (changed && !changed.hasSource(source.key, kind)) { continue; }
					for (const error of this.coverage.errors(project.key, source.key, kind, rule.id,
						proof => snapshot.current(source.key, proof.sourceGeneration) && proof.ruleEpoch === this.ruleGeneration(project.key, rule.id) &&
							this.freshness.definitionCurrent(rule.id, proof.ruleDefinitionRevision),
						changed && (uri => changed.allowsFile(source, kind, filePath(uri)!)))) {
						errors.set(JSON.stringify(error), { ...error });
					}
				}
			}
		}
		return [...errors.values()].sort((left, right) => Number(left.code === 'resultsUnavailable') - Number(right.code === 'resultsUnavailable'));
	}
	invalidateFileCoverage(projectKey: string, sourceKey: string, kind: SourceKind, uri: string,
		change: 'changed' | 'deleted' | 'dirty', error?: CodeStyleError, ruleIds: readonly string[] = []): void {
		if (this.disposed) { return; }
		ruleIds = [...new Set([...ruleIds, ...this.coverage.rulesFor(projectKey, sourceKey, kind)])];
		if (!ruleIds.length) { return; }
		uri = canonicalFileUri(uri);
		if (change === 'deleted') {
			this.coverage.forgetFiles(projectKey, sourceKey, kind, uri);
			this.noteReadiness(projectKey);
			return;
		}
		const scope = this.checkScope(projectKey);
		const file = filePath(uri)!;
		const source = scope.changed?.sourceForFile(file);
		if (scope.mode === 'changes' && (!source || !scope.changed!.allowsFile(source, kind, file))) { return; }
		const gap = error ?? this.fileGap(projectKey, sourceKey, kind, uri, change === 'dirty');
		for (const rule of ruleIds) { this.coverage.blockFile(projectKey, sourceKey, kind, rule, uri, gap); }
		this.noteReadiness(projectKey);
	}
	invalidateSourceCoverage(key: string, sourceKeys: readonly string[], kinds?: readonly SourceKind[], error?: CodeStyleError,
		rules?: readonly RuleDefinition[]): void {
		if (!this.disposed && sourceKeys.length) {
			const before = this.coverage.revision(key);
			this.coverage.blockSources(key, sourceKeys, kinds, error, rules);
			this.coverageChanged(key, before);
		}
	}
	private fileGap(projectKey: string, sourceKey: string, kind: SourceKind, uri: string, dirty = false): CodeStyleError {
		return { code: dirty ? 'dirtySource' : 'resultsUnavailable', projectKey, sourceKey, sourceKind: kind,
			path: filePath(uri)!,
			message: dirty ? 'Документ содержит несохранённые изменения.' : 'Нет актуальных результатов проверки файла. Выполните штатную проверку или сохраните изменения.' };
	}
	applyCoverageInventory(route: CoverageRoute, confirmed: boolean, targets: ReadonlySet<string>,
		error?: CodeStyleError, uri?: string): void {
		const { projectKey, sourceKey, kind, ruleId, sequence } = route;
		if (this.disposed || this.projectGeneration(projectKey) !== route.projectGeneration ||
			this.inventoryRevision(projectKey) !== route.inventoryGeneration ||
			this.ruleGeneration(projectKey, ruleId) !== route.ruleEpoch || !this.freshness.definitionCurrent(ruleId, route.ruleDefinitionRevision) ||
			!this.freshness.revisionCurrent(projectKey, ruleId, route.ruleRevision) ||
			!this.sourceScope.snapshot(projectKey).current(sourceKey, route.sourceGeneration)) { return; }
		if (uri) { uri = canonicalFileUri(uri); }
		const before = this.coverage.revision(projectKey);
		const file = uri && filePath(uri);
		if (file) {
			const targetKey = targetKeyOfPathKey({ key: sourceKey }, kind, keyOfPath(file));
			const id = pairKey(projectKey, ruleId, targetKey);
			if (this.freshness.sequence(id) > sequence || !this.coverage.applyInventory(route, false, targets, error, uri)) { return; }
			if (!error) {
				const changes = new Changes();
				if (this.freshness.hasSkip(id)) { this.coverage.touch(projectKey); this.freshness.forgetSkip(id); }
				this.remove(id, changes, sequence);
				if (changes.rules.size) {
					this.coverage.touch(projectKey);
					this.publish('remove', changes);
					return;
				}
			}
		} else if (this.coverage.applyInventory(route, confirmed, targets, error, uri) && confirmed && !error && !uri &&
			this.freshness.reconcileSkipped(route, targets)) {
			this.coverage.touch(projectKey);
		}
		this.coverageChanged(projectKey, before);
	}

	applyCheckScope(key: string, next: Omit<CheckScope, 'revision'>): boolean {
		if (this.disposed) { return false; }
		const { previous, changed, modeChanged, branchChanged } = this.freshness.applyScope(key, next);
		if (!changed) { return false; }
		const before = previous.changed, after = next.changed;
		const changedSources = new Map<string, boolean>();
		this.coverage.blockUnits(key, ({ sourceKey, kind }) => {
			if (modeChanged || !before || !after) { return true; }
			let gitChanged = changedSources.get(sourceKey);
			if (gitChanged === undefined) {
				gitChanged = previous.git && next.git ? !isDeepStrictEqual(gitSourceState(previous, sourceKey), gitSourceState(next, sourceKey)) : branchChanged;
				changedSources.set(sourceKey, gitChanged);
			}
			return gitChanged || !after.sameSourceKind(before, sourceKey, kind);
		});
		this.freshness.removeSkipped(({ ticket }) => ticket.projectKey === key &&
			(!!next.error || (next.mode !== 'all' && !next.changed?.allows(ticket.target))));
		this.freshness.bumpProject(key);
		this.bumpInventory(key);
		// Previous queued/running scans cannot finish in this generation, nor prove any new coverage.
		this.results.clearScans(key);
		const changes = new Changes();
		changes.projects.add(key);
		for (const [id, pair] of this.freshness.entries()) {
			if (pair.ticket.projectKey !== key || (!next.error && (next.mode === 'all' ||
				next.changed?.allows(pair.ticket.target)))) { continue; }
			this.remove(id, changes);
		}
		this.publish('settings', changes);
		return true;
	}

	private isTicketCurrent(ticket: CommitTicket, allowCancelled = false, keyFor = canonicalFileUri,
		read?: RuleRevisionReader, observe?: Observe, allowDirty = false): boolean {
		const { projectKey, target, ruleId } = ticket;
		return this.freshness.isTicketCurrent(ticket,
			this.coverage.pairSequence(projectKey, target.sourceKey, target.sourceKind, ruleId, keyFor(target.uri)),
			allowCancelled, keyFor, read, observe, allowDirty);
	}

	private prepare(entry: CommitEntry, keyFor: (uri: string) => string, revoke = false) {
		const { ticket, status } = entry;
		const { projectKey, target, ruleId } = ticket;
		const id = pairKey(projectKey, ruleId, target.targetKey);
		const result = this.results.prepare(id, entry);
		const inputs = this.freshness.prepare(id, entry, result.locations, keyFor, revoke);
		const uri = keyFor(target.uri);
		const gap = status === 'completed' || status === 'skipped' ? undefined :
			{ ...this.fileGap(projectKey, target.sourceKey, target.sourceKind, uri), ...entry.error };
		return { inputs, result, uri, gap, status, projectKey, sourceKey: target.sourceKey, kind: target.sourceKind, ruleId };
	}

	private applyEntry(plan: ReturnType<IssueStore['prepare']>, changes: Changes): void {
		const { inputs, result, uri, gap, status, projectKey, sourceKey, kind, ruleId } = plan;
		const changed = this.results.apply(inputs.id, result, inputs.next, changes);
		this.freshness.apply(inputs);
		this.observeControl(projectKey);
		if (status !== 'cancelled') {
			this.coverage.applyPair(projectKey, sourceKey, kind, ruleId, uri, inputs.sequence,
				changed || (status === 'skipped' && inputs.skipChanged), gap);
		} else if (inputs.previous?.confirmed && gap) {
			this.coverage.blockFile(projectKey, sourceKey, kind, ruleId, uri, gap, true);
		} else if (changed) { this.coverage.touch(projectKey); }
	}

	private applyOne(entry: CommitEntry, keyFor: (uri: string) => string): boolean {
		const plan = this.prepare(entry, keyFor);
		const before = this.coverage.revision(plan.projectKey);
		const changes = new Changes();
		this.applyEntry(plan, changes);
		if (changes.rules.size && (entry.status === 'completed' || plan.inputs.previous || plan.kind === 'metadata' || plan.kind === 'form')) {
			this.publish(entry.status === 'completed' ? 'commit' : 'invalidate', changes);
		} else { this.coverageChanged(plan.projectKey, before); }
		return true;
	}

	invalidateBslRetryInput(input: {
		projectKey: string; projectGeneration: number; inventoryGeneration: number; checkScopeRevision: number;
		sequence: number; target: TargetDescriptor; sourceScopeGeneration: number; issuedVersion: string; observedVersion: string | null;
	}): void {
		const { projectKey, target, sequence, issuedVersion, observedVersion } = input;
		if (this.disposed || target.projectKey !== projectKey || target.sourceKind !== 'bsl' || observedVersion === issuedVersion ||
			this.projectGeneration(projectKey) !== input.projectGeneration || this.inventoryRevision(projectKey) !== input.inventoryGeneration) { return; }
		const scope = this.checkScope(projectKey);
		const sources = this.sourceScope.snapshot(projectKey);
		if (scope.mode !== 'all' || scope.revision !== input.checkScopeRevision ||
			!sources.current(target.sourceKey, input.sourceScopeGeneration)) { return; }

		const uri = canonicalFileUri(target.uri);
		const versions = new Map([[uri, observedVersion]]);
		const before = this.coverage.revision(projectKey);
		const changes = new Changes();
		for (const skip of [false, true]) {
			for (const [id, basis] of this.freshness.outdated(projectKey, sequence, versions, skip)) {
				const { ticket, uris } = basis;
				const { sourceKey, sourceKind } = ticket.target;
				if (basis.stale || !sources.current(sourceKey, ticket.sourceScopeGeneration) || this.freshness.sequence(id) > sequence ||
					this.coverage.pairSequence(projectKey, sourceKey, sourceKind, ticket.ruleId, uris.target) > sequence) { continue; }
				if (!(uris.target === uri && ticket.sourceVersion === issuedVersion) &&
					!ticket.dependencies.some(dep => uris.keys.get(dep.uri) === uri && dep.version === issuedVersion)) { continue; }
				this.markStale(id, basis, changes, skip);
				basis.lastSequence = sequence;
			}
		}
		if (changes.rules.size) { this.publish('invalidate', changes); }
		else { this.coverageChanged(projectKey, before); }
	}

	scanPairsCurrent(key: string, sequence: number, pairs: Pick<ScanResult['pairs'][number], 'targetKey' | 'ruleId' | 'status'>[], runId?: string) {
		return this.executeRead({filter:{projectKey:key},projection:'scanPairsCurrent'},()=>{
		if (runId && !this.reuse.routesCurrent(key, runId)) { return false; }
		return pairs.every(({ targetKey, ruleId, status }) => {
			if (status !== 'completed' && status !== 'skipped') { return true; }
			const basis = this.freshness.get(pairKey(key, ruleId, targetKey), status === 'skipped');
			return (basis?.lastSequence === sequence && basis.confirmed && !basis.stale && !basis.hidden) ||
				this.reuse.pairCurrent(runId, pairKey(key, ruleId, targetKey));
		});});
	}

	/** A later BSL observation may have revoked an already accepted reader in this scan. */
	currentBslResult(id: string, sequence: number, result: CommitResult): CommitResult {
		if (!result.applied || (result.status !== 'completed' && result.status !== 'skipped')) { return result; }
		const basis = this.freshness.get(id, result.status === 'skipped');
		if (!basis?.stale || basis.lastSequence !== sequence) { return result; }
		return { ruleId: result.ruleId, targetKey: result.targetKey, status: 'stale', applied: false, issues: 0 };
	}

	private descriptor(ticket: CommitTicket, keyFor: (uri: string) => string): CommitTicket {
		if (ticket.sourceVersion) { return ticket; }
		const { metadata, sourceVersion } = ticket.target;
		if (!metadata) { return sourceVersion ? { ...ticket, sourceVersion } : ticket; }
		const inputs = confirmedInputs(ticket, keyFor);
		const uri = inputs?.configuration;
		const file = uri && inputs.files.get(uri);
		if (!uri || !file || !file.value || ticket.dependencies.length) { return ticket; }
		return { ...ticket, sourceVersion: metadata.targetVersion ?? '',
			dependencies: [{ uri, version: file.value, generation: file.generation }] };
	}

	private assessInputs(batch: readonly CommitEntry[], keyFor: (uri: string) => string) {
		const read = this.freshness.revisionsFor?.(batch[0].ticket.projectKey);
		const entries = batch.map(entry => entry.status === 'skipped' && !entry.ticket.sourceVersion
			? { ...entry, ticket: this.descriptor(entry.ticket, keyFor) } : entry);
		const observations = new InputObservations(this.freshness, keyFor);
		const versions = new Map<string, string | null>();
		const retry: { ticket: CommitTicket; dependencies: readonly RetryInput[] }[] = [];
		const current = entries.map((entry, index) => {
			if (entry.status === 'cancelled') { return false; }
			const { ticket, status, retryInputs } = entry;
			const success = status === 'completed' || status === 'skipped';
			if (success && (requiresBslVersion(entry) || ticket.target.metadata || ticket.dependencies.length)) {
				const inputs = confirmedInputs(ticket, keyFor);
				if (!inputs || !consistentMetadata(ticket, inputs, keyFor) || ticket.dependencies.some(dep => {
					const file = inputs.files.get(keyFor(dep.uri));
					return file?.value === undefined || file.value !== dep.version || file.generation !== dep.generation;
				})) { return false; }
			}
			const allowDirty = !!ticket.target.metadata && !batch[index].ticket.sourceVersion && status === 'skipped';
			const valid = this.isTicketCurrent(ticket, false, keyFor, read, observations.observe, allowDirty);
			const failedRead = entry.error?.code === 'staleSource' || entry.error?.code === 'dirtySource';
			const dependencies = success && !valid ? ticket.dependencies : failedRead ? retryInputs : undefined;
			// A related file may have been edited before its first reader registered interest.
			if (valid && entry.error?.code === 'dirtySource') {
				for (const { uri } of retryInputs ?? []) {
					if (!observations.saved(uri)) { this.freshness.setDirtyFile(keyFor(uri), true); }
				}
			}
			if (dependencies?.length && this.freshness.dependenciesChanged({ ...ticket, dependencies }, keyFor, observations.observe, allowDirty)) {
				retry.push({ ticket, dependencies });
				return false;
			}
			if (!valid) { return false; }
			if (success && ticket.sourceVersion) {
				if (!allowDirty && (!observations.saved(ticket.target.uri) ||
					ticket.dependencies.some(dep => !observations.saved(dep.uri)))) { return false; }
				observations.add(ticket);
			}
			return true;
		});
		for (const [index, entry] of entries.entries()) {
			if (current[index] && requiresBslVersion(entry)) { current[index] = observations.confirm(entry.ticket, versions); }
		}
		return { entries, current, versions, retry };
	}

	async commitTarget(entries: readonly CommitEntry[],beforeApply?:()=>void): Promise<CommitResult[]> {
		if (!entries.length) { return []; }
		const keyFor = bslBatchUriResolver();
		validateBslBatch(entries, keyFor);
		return this.commitGroup(entries, keyFor, true,beforeApply);
	}

	async commitMetadata(entries: readonly CommitEntry[],beforeApply?:()=>void): Promise<CommitResult[]> {
		const results: CommitResult[] = [];
		while (results.length < entries.length) {
			const start = results.length;
			const first = entries[start].ticket;
			const rules = new Set<string>();
			let end = start;
			while (end < entries.length) {
				const { ticket } = entries[end];
				if (ticket.projectKey !== first.projectKey || ticket.runId !== first.runId || ticket.sequence !== first.sequence ||
					ticket.target.targetKey !== first.target.targetKey || rules.has(ticket.ruleId)) { break; }
				rules.add(ticket.ruleId);
				end++;
			}
			results.push(...this.commitGroup(entries.slice(start, end), bslBatchUriResolver(), false,beforeApply));
		}
		return results;
	}

	private outdated({ projectKey, sequence }: CommitTicket, versions: ReadonlyMap<string, string | null>, skip: boolean) {
		const selected = this.freshness.outdated(projectKey, sequence, versions, skip);
		if (!selected.size) { return selected; }
		const sources = this.sourceScope.snapshot(projectKey);
		const scope = this.checkScope(projectKey);
		for (const [id, { ticket, uris }] of selected) {
			const { target, ruleId } = ticket;
			if (!sources.current(target.sourceKey, ticket.sourceScopeGeneration) || this.freshness.sequence(id) > sequence ||
				scope.error || scope.mode !== 'all' && !scope.changed?.allows(target) ||
				this.coverage.pairSequence(projectKey, target.sourceKey, target.sourceKind, ruleId, uris.target) > sequence) {
				selected.delete(id);
			}
		}
		return selected;
	}

	private commitGroup(batch: readonly CommitEntry[], keyFor: (uri: string) => string, bsl: boolean,beforeApply?:()=>void): CommitResult[] {
		const first = batch[0].ticket;
		const { entries, current, versions, retry } = this.assessInputs(batch, keyFor);
		const outdated = this.outdated(first, versions, false);
		const outdatedSkips = this.outdated(first, versions, true);
		const plans = new Map<string, ReturnType<IssueStore['prepare']>>();
		const results = entries.map((entry, index) => {
			const { ticket, error } = entry;
			let status = entry.status;
			const applied = current[index];
			if (applied) {
				const id = pairKey(ticket.projectKey, ticket.ruleId, ticket.target.targetKey);
				plans.set(id, this.prepare(entry, keyFor, outdated.has(id)));
			} else {
				status = ticket.cancellation.isCancellationRequested || status === 'cancelled' ? 'cancelled' : 'stale';
			}
			return { ruleId: ticket.ruleId, targetKey: ticket.target.targetKey, applied, status,
				issues: applied && status === 'completed' ? (entry.packedIssues?.rows.length??entry.issues.length) : 0, error: applied || status === 'cancelled' ? error : undefined,
				...(applied && status === 'completed' && entry.unchecked && { unchecked: copyUnchecked(entry.unchecked) }) };
		});
		beforeApply?.();
		const before = this.coverage.revision(first.projectKey);
		const changes = new Changes();
		const invalidated = bsl ? changes : new Changes();
		for (const [id, basis] of outdatedSkips) {
			if (!plans.has(id)) {
				this.markStale(id, basis, invalidated, true);
				basis.lastSequence = first.sequence;
			}
		}
		for (const [id, basis] of outdated) {
			// Preserve revocation order even when this same batch immediately replaces the pair.
			if (bsl) { this.results.reserve(id, basis, changes); }
			if (plans.has(id)) { continue; }
			this.markStale(id, basis, invalidated);
			basis.lastSequence = first.sequence;
		}
		for (const plan of plans.values()) {
			this.applyEntry(plan, plan.status === 'completed' ? changes : invalidated);
		}
		if (!bsl && invalidated.rules.size) { this.publish('invalidate', invalidated); }
		if (changes.rules.size) { this.publish('commit', changes); }
		else if (!invalidated.rules.size) { this.coverageChanged(first.projectKey, before); }
		const affected = retry.flatMap(({ ticket, dependencies }) => this.retryPair(ticket, dependencies, keyFor));
		if (affected.length) { this.notify(this.dependencyChanged, affected); }
		return results;
	}

	private retryPair(ticket: CommitTicket, dependencies: readonly RetryInput[], keyFor: (uri: string) => string): AffectedPair[] {
		if (!this.isTicketCurrent({ ...ticket, dependencies: [] }, false, keyFor)) { return []; }
		const pair = affectedPair(ticket, keyFor(ticket.target.uri));
		return this.freshness.deferDirty({ ...ticket, dependencies }, pair, keyFor) ? [] : [pair];
	}

	private async accept(entry: CommitEntry): Promise<boolean> {
		return this.commitGroup([entry], bslBatchUriResolver(), false)[0].applied;
	}

	commit(ticket: CommitTicket, issues: readonly Issue[], checkedPropertyKeys?: readonly string[],
		unverifiedPropertyKeys?: readonly string[], unchecked?: PropertyCoverage['unchecked']): Promise<boolean> {
		return this.accept({ ticket, issues, checkedPropertyKeys, unverifiedPropertyKeys, unchecked, status: 'completed' });
	}

	fail(ticket: CommitTicket, status: PairStatus, error?: CodeStyleError): boolean {
		if (status === 'completed' || status === 'skipped') { return false; }
		const keyFor = bslBatchUriResolver();
		if (!this.isTicketCurrent(ticket, status === 'cancelled', keyFor)) { return false; }
		return this.applyOne({ ticket, status, error, issues: [] }, keyFor);
	}

	deactivatePair(ticket: CommitTicket): Promise<boolean> {
		return this.accept({ ticket, status: 'skipped', issues: [] });
	}

	private markStale(id: string, basis: Basis, changes: Changes, skip = false): void {
		if (basis.stale) { return; }
		const { projectKey, ruleId, target } = basis.ticket;
		const uri = basis.uris.target;
		const gap = this.fileGap(projectKey, target.sourceKey, target.sourceKind, uri);
		if (!skip) { this.results.hide(id, changes); }
		this.freshness.stale(id, basis, skip);
		this.coverage.blockFile(projectKey, target.sourceKey, target.sourceKind, ruleId, uri, gap, true);
	}

	private remove(id: string, changes: Changes, sequence?: number): void {
		if (this.results.has(id)) { this.results.remove(id, changes); }
		this.freshness.remove(id, sequence);
	}

	setRuleRevisions(projectKey: string, revisions: Readonly<Record<string, string | undefined>>, refreshBadges = true,
		evidence?: Readonly<Record<string, RuleEvidenceSetting>>): readonly string[] {
		if (this.disposed) { return []; }
		const { rules, accepted, apply } = this.freshness.prepareSettings(projectKey, revisions);
		const toggles = new Set<string>();
		for (const [id] of accepted) {
			const next = evidence?.[id], old = this.freshness.setEvidence(projectKey, id, next);
			if (old && next && old.reusable && next.reusable && old.semanticRevision === next.semanticRevision && old.enabled !== next.enabled) {
				toggles.add(id);
			}
		}
		if (!rules.size) { apply(); return []; }
		const changes = new Changes();
		const changed = [...rules];
		const selected: [string, Basis][] = [];
		for (const [id, pair] of this.freshness.settingsEntries(projectKey, rules, refreshBadges && !!this.appliesToTarget)) {
			if (pair.ticket.projectKey !== projectKey || pair.stale) { continue; }
			if (rules.has(pair.ticket.ruleId)) {
				selected.push([id, pair]);
			} else if (refreshBadges && pair.ticket.target.sourceKind === 'metadata' && !changes.uris.has(pair.uris.target) &&
				changed.some(id => this.appliesToTarget?.(id, pair.ticket.target))) {
				changes.uris.add(pair.uris.target);
			}
		}
		apply();
		for (const [id, pair] of selected) {
			const ruleId = pair.ticket.ruleId;
			if (!toggles.has(ruleId)) { this.markStale(id, pair, changes); }
			else if (!evidence![ruleId].enabled) { this.results.visibility(id, pair, true, changes); }
		}
		for (const [id, b] of this.freshness.settingsEntries(projectKey, rules, false, true)) {
			if (!toggles.has(b.ticket.ruleId)) { this.freshness.forgetSkip(id); }
			else if (!evidence![b.ticket.ruleId].enabled) { b.hidden = true; }
		}
		this.coverage.removeUnits(projectKey, unit => rules.has(unit.ruleId) && !toggles.has(unit.ruleId));
		if (toggles.size) { this.coverage.touch(projectKey); }
		if (changes.uris.size) {
			changes.projects.add(projectKey);
			changes.rules.clear();
			for (const id of rules) { changes.rules.add(id); }
			this.publish('settings', changes);
		} else { this.noteReadiness(projectKey); }
		return changed;
	}

	selectFiles(query: Selector) { return this.freshness.selectFiles(query).found; }
	prepareSelection(query: Selector) {
		const watch = this.freshness.watchFileSelection(query);
		return { resolve: () => watch.found, result: () => watch.found, dispose: watch.dispose };
	}
	/** Worker replica: apply absolute facts, never allocate generations by consulting its own index. */
	applyVersions(files: readonly FileVersionFact[]) { this.freshness.applyVersions(files); }
	private localVersions(effects: Map<string, FileEffect>, owners?: Selection) {
		for (const uri of owners?.uris ?? []) {
			if (!effects.has(uri) || effects.get(uri) === 'dependencies') { effects.set(uri, 'owner'); }
		}
		return this.freshness.issueVersions(effects);
	}
	invalidateOwners(files: readonly FileVersionFact[]) {
		const result: AffectedPair[] = [];
		const changes = new Changes();
		for (const { uri, effect } of files) {
			if (effect !== 'owner') { continue; }
			for (const skip of [false, true]) {
				for (const [id, pair] of this.freshness.forUri(uri, skip)) {
					if (pair.stale || pair.uris.target !== uri &&
						!pair.ticket.dependencies.some(dep => pair.uris.keys.get(dep.uri) === uri)) { continue; }
					this.markStale(id, pair, changes, skip);
					changes.projects.add(pair.ticket.projectKey);
					result.push(affectedPair(pair.ticket, pair.uris.target));
				}
			}
		}
		if (changes.projects.size) { this.publish('invalidate', changes); }
		return result;
	}
	beginSourceRead(root: string) { return this.freshness.beginSourceRead(root); }

	setDirtyKind(uri: string, change: InventoryChange, dirty: boolean) {
		return this.freshness.setDirtyKind(uri, change, dirty);
	}

	needsInventory(change: InventoryChange): boolean {
		return !change.contentOnly && !change.current && this.freshness.inputs.hasInventory(change);
	}

	rootConfirmation(root: string, projectKey: string) {
		const readers = this.freshness.listReaders(root, projectKey);
		if (!readers.size) { return; }
		const kinds = new Set<string>();
		for (const { lists } of readers.values()) {
			for (const list of lists) { kinds.add(list.kind); }
		}
		const confirm = (slice: InventorySlice, owners?: Selection, supplied?: readonly FileVersionFact[]) => {
			const files = supplied ?? this.localVersions(new Map([[root, 'file']]), owners);
			const assigned = files.find(f => f.uri === root)!;
			return [...this.invalidateIndexed([root], 'file', undefined, this.freshness.confirmLists(root, readers, slice, assigned.fileGeneration)),
				...this.invalidateOwners(files)];
		};
		confirm.kinds = [...kinds];
		return confirm;
	}

	invalidateDescriptor(uri: string, change: InventoryChange, mode: 'file' | 'remove' | 'dependencies' = 'file', owners?: Selection) {
		return this.mutateFile(uri, mode, owners, change);
	}
	invalidateUri(uri: string, dependenciesOnly = false, owners?: Selection): readonly AffectedPair[] {
		return this.mutateFile(uri, dependenciesOnly ? 'dependencies' : 'file', owners);
	}
	invalidateInventory(rootUri: string): readonly AffectedPair[] {
		return this.invalidateIndexed([canonicalFileUri(rootUri)], 'inventory');
	}
	removeUri(uri: string, owners?: Selection): readonly AffectedPair[] { return this.mutateFile(uri, 'remove', owners); }
	mutateFile(raw: string, mode: 'file' | 'remove' | 'dependencies', owners?: Selection, change?: InventoryChange, supplied?: readonly FileVersionFact[]) {
		const uri = canonicalFileUri(raw);
		const files = supplied ?? this.localVersions(new Map([[uri, mode]]), owners);
		const physical = files.find(file => file.uri === uri)!;
		return [...this.invalidateIndexed([uri], physical.effect === 'owner' ? 'file' : physical.effect, change),
			...this.invalidateOwners(files.filter(file => file.uri !== uri))];
	}
	removeFiles(files: readonly FileVersionFact[]) {
		return this.invalidateIndexed(files.map(file => file.uri), 'remove');
	}
	removeDirectory(directoryUri: string, selection?: Selection): readonly AffectedPair[] | undefined {
		const found = selection ?? this.selectFiles({ kind: 'directory', file: filePath(canonicalFileUri(directoryUri))! });
		const files = this.localVersions(new Map([...found.uris].map(uri => [uri, 'remove'])));
		const affected = this.removeFiles(files);
		return found.indexed || affected.length ? affected : undefined;
	}

	private invalidateIndexed(files: string[], mode: 'file' | 'remove' | 'dependencies' | 'inventory',
		change?: InventoryChange, replacements?: ReadonlyMap<Basis, Basis>): readonly AffectedPair[] {
		if (this.disposed) { return []; }
		const deleted = mode === 'remove' ? new Set(files) : undefined;
		const affected = new Map<string, AffectedPair>();
		const changes = new Changes(), removed = new Changes();
		for (const uri of files) {
			if (deleted) {
				for (const pair of this.freshness.setDirtyFile(uri, false)) {
					if (!deleted.has(pair.targetUri)) { affected.set(pairKey(pair.projectKey, pair.ruleId, pair.targetKey), pair); }
				}
			}
			for (const skip of [false, true]) {
				const selected = this.freshness.affected(uri, skip, mode);
				if (change) { selected.push(...this.freshness.inventoryAffected(change, skip)); }
				for (const [id, pair] of selected) {
					const replacement = replacements?.get(pair);
					if (replacement) {
						this.freshness.replace(id, skip, pair, replacement);
						if (!skip) { this.results.replaceBasis(id, replacement);this.observeControl(replacement.ticket.projectKey); }
						continue;
					}
					if (replacements?.size) { this.freshness.supersede(id, pair, skip, uri); }
					if (!skip && pair.stale && this.freshness.currentSkip(id) && !deleted?.has(pair.uris.target)) { continue; }
					const { projectKey, target } = pair.ticket;
					if (deleted?.has(pair.uris.target)) {
						if (uri !== pair.uris.target) { continue; }
						this.coverage.forgetFiles(projectKey, target.sourceKey, target.sourceKind, uri);
						if (skip) { this.freshness.forgetSkip(id); }
						else { this.remove(id, removed); }
						removed.projects.add(projectKey);
					} else {
						affected.set(id, affectedPair(pair.ticket, pair.uris.target));
						this.markStale(id, pair, changes, skip);
						if (skip) { changes.projects.add(projectKey); }
					}
				}
			}
		}
		if (mode !== 'inventory' || affected.size) { this.publish('invalidate', changes); }
		if (deleted) { this.publish('remove', removed); }
		return [...affected.values()];
	}

	invalidateProject(key: string, inventoryChanged = true): void {
		this.invalidateLayout(key, () => false, inventoryChanged);
	}

	invalidateLayout(key: string, owns: (target: TargetDescriptor, dependencyUris: readonly string[]) => boolean,
		inventoryChanged = true, sourceKeys?: readonly string[], _layout?: import('./store/layoutOwnership').LayoutFacts): void {
		if (this.disposed) { return; }
		const lost = ({ ticket }: Basis) => ticket.projectKey === key && !owns(ticket.target, ticket.dependencies.map(dep => dep.uri));
		const skips = [...this.freshness.skips()].filter(([, input]) => lost(input));
		const selected = [...this.freshness.entries()].filter(([, pair]) => !pair.stale && lost(pair));
		this.freshness.bumpProject(key);
		this.freshness.publish?.({ type: 'remove', key, project: false, sources: sourceKeys });
		this.coverage.blockUnits(key, unit => !sourceKeys || sourceKeys.includes(unit.sourceKey));
		for (const [id] of skips) { this.freshness.forgetSkip(id); }
		if (inventoryChanged) { this.bumpInventory(key); }
		this.results.clearScans(key, true);
		const changes = new Changes();
		changes.projects.add(key);
		for (const [id, pair] of selected) { this.markStale(id, pair, changes); }
		this.publish('invalidate', changes);
	}

	removeProject(key: string): void {
		if (this.disposed) { return; }
		const invalidated = new Changes(), removed = new Changes();
		invalidated.projects.add(key);
		removed.projects.add(key);
		this.freshness.removeSkipped(({ ticket }) => ticket.projectKey === key);
		for (const [id, pair] of this.freshness.entries()) {
			if (pair.ticket.projectKey !== key) { continue; }
			this.markStale(id, pair, invalidated);
			this.remove(id, removed);
		}
		this.coverage.removeProject(key);
		this.results.clearScans(key);
		this.freshness.removeProject(key);
		this.observeControl(key);
		this.freshness.sources.notify(key);
		this.publish('invalidate', invalidated);
		this.publish('remove', removed);
	}

	private clearSources(projectKey: string, sourceKeys?: readonly string[]): Changes {
		const selected = sourceKeys && new Set(sourceKeys);
		const changes = new Changes();
		if (this.disposed || selected?.size === 0) { return changes; }
		this.coverage.removeUnits(projectKey, unit => !selected || selected.has(unit.sourceKey));
		this.freshness.removeSkipped(({ ticket }) => ticket.projectKey === projectKey && (!selected || selected.has(ticket.target.sourceKey)));
		for (const [id, pair] of this.freshness.entries()) {
			if (pair.ticket.projectKey !== projectKey || (selected && !selected.has(pair.ticket.target.sourceKey))) { continue; }
			this.remove(id, changes);
		}
		return changes;
	}

	removeSources(projectKey: string, sourceKeys?: readonly string[]): void {
		if (this.disposed || sourceKeys?.length === 0) { return; }
		this.freshness.sources.invalidate(projectKey, sourceKeys);
		this.freshness.publish?.({ type: 'remove', key: projectKey, project: false, sources: sourceKeys });
		const changes = this.clearSources(projectKey, sourceKeys);
		this.observeControl(projectKey);
		this.freshness.sources.notify(projectKey);
		if (changes.rules.size) { this.publish('settings', changes); }
		else { this.noteReadiness(projectKey); }
	}

	removeRule(ruleId: string, removed: boolean): void {
		if (this.disposed) { return; }
		this.coverage.removeRule(ruleId);
		this.freshness.removeSkipped(({ ticket }) => ticket.ruleId === ruleId);
		const changes = new Changes();
		for (const [id, pair] of this.freshness.entries()) {
			if (pair.ticket.ruleId === ruleId) { this.remove(id, changes); }
		}
		this.freshness.removeRule(ruleId, removed);
		if (changes.projects.size) { this.publish('remove', changes); }
	}

	/** Prune only an unchanged, complete inventory of selected rules/source kinds. */
	reconcileFull(input: {
		projectKey: string;
		inventoryGeneration: number;
		projectGeneration: number;
		sequence: number;
		ruleIds: readonly string[];
		ruleEpochs?: Readonly<Record<string, number>>;
		ruleDefinitionRevisions?: Readonly<Record<string, number>>;
		kinds: readonly SourceKind[];
		sourceKeys?: readonly string[];
		applicablePairs: ReadonlySet<string>;
	}): boolean {
		if (this.disposed || this.inventoryRevision(input.projectKey) !== input.inventoryGeneration ||
			this.projectGeneration(input.projectKey) !== input.projectGeneration) { return false; }
		const sources = input.sourceKeys && new Set(input.sourceKeys);
		if (sources?.size === 0) { return true; }
		const changes = new Changes();
		const selected: string[] = [];
		for (const [key, pair] of this.freshness.entries()) {
			if (pair.ticket.projectKey !== input.projectKey ||
				!input.ruleIds.includes(pair.ticket.ruleId) ||
				!this.freshness.definitionCurrent(pair.ticket.ruleId, input.ruleDefinitionRevisions?.[pair.ticket.ruleId]) ||
				(input.ruleEpochs && input.ruleEpochs[pair.ticket.ruleId] !==
					this.ruleGeneration(input.projectKey, pair.ticket.ruleId)) ||
				!input.kinds.includes(pair.ticket.target.sourceKind) ||
				(sources && !sources.has(pair.ticket.target.sourceKey)) ||
				input.applicablePairs.has(key) || pair.lastSequence > input.sequence ||
				this.coverage.pairSequence(input.projectKey, pair.ticket.target.sourceKey, pair.ticket.target.sourceKind,
					pair.ticket.ruleId, pair.uris.target) > input.sequence) { continue; }
			selected.push(key);
		}
		for (const id of selected) { this.remove(id, changes, input.sequence); }
		if (changes.rules.size) {
			this.coverage.touch(input.projectKey);
			this.publish('remove', changes);
		}
		return true;
	}
	currentScan(scan: ScanResult): ScanResult { return this.freshness.currentScan(scan, this.registryRevision); }
	recordScan(scan: ScanResult, projectGeneration = this.projectGeneration(scan.projectKey)): boolean {
		if (this.disposed || this.projectGeneration(scan.projectKey) !== projectGeneration ||
			(scan.checkScopeRevision !== undefined && this.checkScope(scan.projectKey).revision !== scan.checkScopeRevision)) { return false; }
		return this.results.recordScan(scan);
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.reuse.dispose();
		this.reader.clear();
		this.results.dispose();
		this.freshness.dispose();
		this.emitter.dispose();
		this.dependencyChanged.dispose();
		this.problems.dispose();
		this.editor.dispose();
		this.readiness.dispose();
	}
}
