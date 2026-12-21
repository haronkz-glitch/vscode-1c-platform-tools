import * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import { filePath } from '../sources/project/projectSource';
import { canonicalFileUri, compareText, originalBslUris, targetKeyOfPathKey, keyOfPath } from './identity';
import { freezeSnapshot } from './sourceVersion';
import { bslBatchUriResolver, requiresBslVersion, validateBslBatch } from './store/bslBatch';
import { consistentMetadata } from './store/metadataVerification';
import { pairKey, type AffectedPair, type Basis, type CommitEntry, type CommitResult,
	type CommitTicket, type CoverageRoute, type RetryInput, type RuleRevisionReader } from './store/contracts';
import { confirmedInputs } from '../sources/freshness/inputs';
import { InputObservations } from './store/inputObservations';
import { Freshness, type Observe, readProjectSnapshot, registerProjectSnapshot } from './store/freshness';
import { Results, Changes, copyUnchecked } from './store/results';
import { gitCoverage, isGitError } from './gitCoverage';
import { gitBranch, type CheckScope } from './checkScope';
import type { InventoryChange, InventorySlice } from '../contracts/inputs';
import type { CodeStyleError, SourceKind, ProjectRef, TargetDescriptor, SourceRef } from '../contracts/targets';
import type { Issue, PropertyCoverage } from '../contracts/diagnostics';
import type { IssueFilter, PairStatus, ScanResult, StoreChange, PairState, IssueGrouping, IssueTreeBranch, IssueTreeFileKey } from './types';
import type { RuleDefinition } from '../contracts/rule';

export type { AffectedPair, CommitEntry, CommitResult, CommitTicket, CoverageRoute } from './store/contracts';

const gitBranches = (scope: Omit<CheckScope, 'revision'>, enabled: (key: string) => boolean) => scope.git?.repositories
	.filter(repo => repo.sourceKeys.some(enabled)).map(gitBranch) ?? scope.branchKey;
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
	private readonly emitter = new vscode.EventEmitter<StoreChange>();
	private readonly dependencyChanged = new vscode.EventEmitter<readonly AffectedPair[]>();
	private readonly problems = new vscode.EventEmitter<readonly string[]>();
	private readonly editor = new vscode.EventEmitter<readonly string[]>();
	private readonly readiness = new vscode.EventEmitter<string>();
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
			readProjectSnapshot,
			currentScan: scan => this.currentScan(scan),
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
	}

	static pairId = pairKey;
	static projectSnapshot(project: ProjectRef): ProjectRef {
		return registerProjectSnapshot(freezeSnapshot(structuredClone(project)));
	}
	getIssueTreeSummary(grouping: IssueGrouping) { return this.results.getIssueTreeSummary(grouping); }
	getIssueTreeFiles(branch: IssueTreeBranch, withContext?: boolean) { return this.results.getIssueTreeFiles(branch, withContext); }
	getIssueTreeFile(key: IssueTreeFileKey, withContext?: boolean) { return this.results.getIssueTreeFile(key, withContext); }
	getIssueTreeIssues(key: IssueTreeFileKey) { return this.results.getIssueTreeIssues(key); }
	getIssues(filter?: IssueFilter) { return this.results.getIssues(filter); }
	getTarget(pair: Pick<PairState, 'projectKey' | 'ruleId' | 'targetKey'>) { return this.results.getTarget(pair); }
	getPairStates(filter?: IssueFilter) { return this.results.getPairStates(filter); }
	query(filter?: IssueFilter) { return this.results.query(filter); }

	setRevisionResolver(resolve: (projectKey: string, ruleId: string) => string | undefined,
		revisionsFor?: (projectKey: string) => RuleRevisionReader): void {
		this.freshness.setRevisionResolver(resolve, revisionsFor);
	}
	publishInputChanges(publish: Freshness['publish']) { this.freshness.publish = publish; }
	fileGeneration(uri: string) { return this.freshness.fileGeneration(uri); }
	projectGeneration(key: string) { return this.freshness.projectGeneration(key); }
	inventoryRevision(key: string) { return this.freshness.inventoryRevision(key); }
	bumpInventory(key: string) { this.freshness.bumpInventory(key); }
	ruleGeneration(key: string, id: string) { return this.freshness.ruleGeneration(key, id); }
	checkScope(key: string) { return this.freshness.checkScope(key); }
	changedVersionUris(key: string, current: () => boolean) { return this.freshness.inputs.changedVersionUris(key, current); }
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

	private notify<T>(emitter: vscode.EventEmitter<T>, event: T): void {
		if (this.disposed) { return; }
		if (this.notifications) { this.notifications.push(() => this.notify(emitter, event)); return; }
		try { emitter.fire(event); } catch { /* Subscriber failures cannot roll back commits. */ }
	}

	private coverageChanged(key: string, before: number): void {
		if (before !== this.resultRevision(key)) { this.notify(this.readiness, key); }
	}

	applySourceScope(projectKey: string, disabled: ReadonlySet<string> | undefined, knownKeys?: readonly string[]) {
		const sources = this.freshness.sources;
		const delta = this.disposed ? { changed: false, enabled: [], disabled: [] } : sources.apply(projectKey, disabled, knownKeys);
		if (delta.changed) {
			this.freshness.publish?.({ type: 'remove', key: projectKey, project: false,
				sources: disabled && [...delta.disabled, ...delta.enabled] });
			const change = this.clearSources(projectKey, disabled ? delta.disabled : undefined);
			sources.notify(projectKey);
			if (change.rules.size) { this.publish('settings', change); }
			else { this.notify(this.readiness, projectKey); }
		}
		return delta;
	}

	resultRevision(key: string): number { return this.coverage.revision(key); }
	confirmCoverageResolution(key: string, generation: number, sequence: number, error?: CodeStyleError): void {
		if (!this.disposed && this.projectGeneration(key) === generation) {
			const before = this.resultRevision(key);
			this.coverage.confirmResolution(key, sequence, error);
			this.coverageChanged(key, before);
		}
	}
	coverageErrors(project: ProjectRef, enabledSources: readonly SourceRef[], selectedRules: readonly RuleDefinition[]): readonly CodeStyleError[] {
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
						changed && (uri => changed.allowsFile(source, kind, vscode.Uri.parse(uri).fsPath)))) {
						errors.set(JSON.stringify(error), { ...error });
					}
				}
			}
		}
		return [...errors.values()].sort((left, right) => Number(left.code === 'resultsUnavailable') - Number(right.code === 'resultsUnavailable'));
	}
	invalidateFileCoverage(projectKey: string, sourceKey: string, kind: SourceKind, uri: string,
		change: 'changed' | 'deleted' | 'dirty', error?: CodeStyleError, ruleIds: readonly string[] = []): void {
		if (this.disposed || !ruleIds.length) { return; }
		uri = canonicalFileUri(uri);
		if (change === 'deleted') {
			this.coverage.forgetFiles(projectKey, sourceKey, kind, uri);
			this.notify(this.readiness, projectKey);
			return;
		}
		const scope = this.checkScope(projectKey);
		const file = vscode.Uri.parse(uri).fsPath;
		const source = scope.changed?.sourceForFile(file);
		if (scope.mode === 'changes' && (!source || !scope.changed!.allowsFile(source, kind, file))) { return; }
		const gap = error ?? this.fileGap(projectKey, sourceKey, kind, uri, change === 'dirty');
		for (const rule of ruleIds) { this.coverage.blockFile(projectKey, sourceKey, kind, rule, uri, gap); }
		this.notify(this.readiness, projectKey);
	}
	invalidateSourceCoverage(key: string, sourceKeys: readonly string[], kinds?: readonly SourceKind[], error?: CodeStyleError,
		rules?: readonly RuleDefinition[]): void {
		if (!this.disposed && sourceKeys.length) {
			const before = this.resultRevision(key);
			this.coverage.blockSources(key, sourceKeys, kinds, error, rules);
			this.coverageChanged(key, before);
		}
	}
	private fileGap(projectKey: string, sourceKey: string, kind: SourceKind, uri: string, dirty = false): CodeStyleError {
		return { code: dirty ? 'dirtySource' : 'resultsUnavailable', projectKey, sourceKey, sourceKind: kind,
			path: vscode.Uri.parse(uri).fsPath,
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
		const before = this.resultRevision(projectKey);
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
		const previous = this.checkScope(key);
		const enabled = this.sourceScope.snapshot(key);
		const modeChanged = next.mode !== previous.mode ||
			next.error?.code !== previous.error?.code || next.error?.message !== previous.error?.message;
		const isEnabled = (key: string) => enabled.enabled(key);
		const branchChanged = !isDeepStrictEqual(gitBranches(previous, isEnabled), gitBranches(next, isEnabled));
		const changed = modeChanged || branchChanged ||
			(next.changed && previous.changed ? !next.changed.sameSelection(previous.changed, isEnabled) :
				next.changed !== previous.changed);
		this.freshness.setScope(key, { ...next, revision: previous.revision + Number(changed) });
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
		if (status !== 'cancelled') {
			this.coverage.applyPair(projectKey, sourceKey, kind, ruleId, uri, inputs.sequence,
				changed || (status === 'skipped' && inputs.skipChanged), gap);
		} else if (inputs.previous?.confirmed && gap) {
			this.coverage.blockFile(projectKey, sourceKey, kind, ruleId, uri, gap, true);
		} else if (changed) { this.coverage.touch(projectKey); }
	}

	private applyOne(entry: CommitEntry, keyFor: (uri: string) => string): boolean {
		const plan = this.prepare(entry, keyFor);
		const before = this.resultRevision(plan.projectKey);
		const changes = new Changes();
		this.applyEntry(plan, changes);
		if (changes.rules.size && (entry.status === 'completed' || plan.inputs.previous || plan.kind === 'metadata')) {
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
		const before = this.resultRevision(projectKey);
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

	async commitTarget(entries: readonly CommitEntry[]): Promise<CommitResult[]> {
		if (!entries.length) { return []; }
		const keyFor = bslBatchUriResolver();
		validateBslBatch(entries, keyFor);
		return this.commitGroup(entries, keyFor, true);
	}

	async commitMetadata(entries: readonly CommitEntry[]): Promise<CommitResult[]> {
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
			results.push(...this.commitGroup(entries.slice(start, end), bslBatchUriResolver(), false));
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

	private commitGroup(batch: readonly CommitEntry[], keyFor: (uri: string) => string, bsl: boolean): CommitResult[] {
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
				issues: applied && status === 'completed' ? entry.issues.length : 0, error: applied || status === 'cancelled' ? error : undefined,
				...(applied && status === 'completed' && entry.unchecked && { unchecked: copyUnchecked(entry.unchecked) }) };
		});
		const before = this.resultRevision(first.projectKey);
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

	setRuleRevisions(projectKey: string, revisions: Readonly<Record<string, string | undefined>>, refreshBadges = true): readonly string[] {
		if (this.disposed) { return []; }
		const { rules, apply } = this.freshness.prepareSettings(projectKey, revisions);
		if (!rules.size) { apply(); return []; }
		const changes = new Changes();
		const changed = [...rules];
		const selected: [string, Basis][] = [];
		for (const [id, pair] of this.freshness.entries()) {
			if (pair.ticket.projectKey !== projectKey || pair.stale) { continue; }
			if (rules.has(pair.ticket.ruleId)) {
				selected.push([id, pair]);
				changes.include(pair);
			} else if (refreshBadges && pair.ticket.target.sourceKind === 'metadata' && !changes.uris.has(pair.uris.target) &&
				changed.some(id => this.appliesToTarget?.(id, pair.ticket.target))) {
				changes.uris.add(pair.uris.target);
			}
		}
		apply();
		for (const [id, pair] of selected) { this.markStale(id, pair, changes); }
		this.coverage.removeUnits(projectKey, unit => rules.has(unit.ruleId));
		this.freshness.removeSkipped(({ ticket }) => ticket.projectKey === projectKey && rules.has(ticket.ruleId));
		if (changes.uris.size) {
			changes.projects.add(projectKey);
			changes.rules.clear();
			for (const id of rules) { changes.rules.add(id); }
			this.publish('settings', changes);
		} else { this.notify(this.readiness, projectKey); }
		return changed;
	}

	invalidateMetadataFile(project: ProjectRef, file: string): void {
		if (this.disposed) { return; }
		const targets = this.freshness.metadataFiles(project, file);
		const changes = new Changes();
		const before = this.resultRevision(project.key);
		for (const uri of targets) {
			this.freshness.bumpFile(uri);
			for (const skip of [false, true]) {
				for (const [id, pair] of this.freshness.forUri(uri, skip)) {
					if (pair.ticket.projectKey === project.key && pair.uris.target === uri && pair.ticket.target.sourceKind === 'metadata') {
						this.markStale(id, pair, changes, skip);
					}
				}
			}
		}
		if (changes.uris.size) { this.publish('invalidate', changes); }
		else { this.coverageChanged(project.key, before); }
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
		const confirm = (slice: InventorySlice) => this.invalidateIndexed([root], 'file', undefined,
			this.freshness.confirmLists(root, readers, slice));
		confirm.kinds = [...kinds];
		return confirm;
	}

	invalidateDescriptor(uri: string, change: InventoryChange, mode: 'file' | 'remove' | 'dependencies' = 'file') {
		return this.invalidateIndexed([canonicalFileUri(uri)], mode, change);
	}

	invalidateUri(uri: string, dependenciesOnly = false): readonly AffectedPair[] {
		return this.invalidateIndexed([canonicalFileUri(uri)], dependenciesOnly ? 'dependencies' : 'file');
	}

	invalidateInventory(rootUri: string): readonly AffectedPair[] {
		return this.invalidateIndexed([canonicalFileUri(rootUri)], 'inventory');
	}

	removeUri(uri: string): readonly AffectedPair[] {
		return this.invalidateIndexed([canonicalFileUri(uri)], 'remove');
	}

	removeDirectory(directoryUri: string): readonly AffectedPair[] | undefined {
		const matches = this.freshness.directory(vscode.Uri.parse(canonicalFileUri(directoryUri)).fsPath);
		if (!matches.length) { return; }
		const indexed = matches.some(uri => this.freshness.inputs.byUri.has(uri) || this.freshness.inputs.skippedByUri.has(uri));
		const affected = this.invalidateIndexed(matches, 'remove');
		return indexed || affected.length ? affected : undefined;
	}

	private invalidateIndexed(files: string[], mode: 'file' | 'remove' | 'dependencies' | 'inventory',
		change?: InventoryChange, replacements?: ReadonlyMap<Basis, Basis>): readonly AffectedPair[] {
		if (this.disposed) { return []; }
		const deleted = mode === 'remove' ? new Set(files) : undefined;
		const affected = new Map<string, AffectedPair>();
		const changes = new Changes(), removed = new Changes();
		for (const uri of files) {
			if (mode !== 'inventory') { this.freshness.bumpFile(uri, mode === 'dependencies'); }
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
						if (!skip) { this.results.replaceBasis(id, replacement); }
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
		inventoryChanged = true, sourceKeys?: readonly string[]): void {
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
		this.freshness.sources.notify(projectKey);
		if (changes.rules.size) { this.publish('settings', changes); }
		else { this.notify(this.readiness, projectKey); }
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
	currentScan(scan: ScanResult): ScanResult {
		const scope = this.checkScope(scan.projectKey);
		if (scan.checkScopeRevision !== undefined && scan.checkScopeRevision !== scope.revision) {
			return { ...scan, status: 'stale', complete: false, inventoryCurrent: false, inventorySources: [],
				inventoryTargetCount: undefined, actualTargets: [], pairs: [], issues: 0, errors: [] };
		}
		if (scan.status === 'queued' || scan.status === 'running') { return scan; }
		const snapshot = this.sourceScope.snapshot(scan.projectKey);
		const failures = scope.git?.errors;
		const gitErrors = failures?.length
			? gitCoverage(scope, sourceKey => snapshot.enabled(sourceKey), scan.requested, undefined, failures).errors : [];
		if (scan.errors.some(isGitError) || (gitErrors.length && scan.status !== 'cancelled' && scan.status !== 'stale')) {
			const errors = [...scan.errors.filter(error => !isGitError(error)), ...gitErrors];
			scan = { ...scan, errors, complete: scan.complete && !gitErrors.length };
		}
		const registryChanged = this.registryRevision && scan.registryRevision !== this.registryRevision();
		const selectionChanged = scan.sourceScopeRevision !== undefined && scan.sourceScopeRevision !== snapshot.revision;
		if (!registryChanged && !selectionChanged) { return scan; }
		const currentSource = (key?: string) => !key || !selectionChanged || snapshot.current(key, scan.sourceGenerations?.[key] ?? 0);
		const inventorySources = scan.inventorySources?.filter(key => currentSource(key));
		if (!registryChanged && inventorySources?.length === scan.inventorySources?.length &&
			(scan.requested.sourceKeys || scan.requested.mode === 'partial')) { return scan; }
		const current = (id: string) => !registryChanged || this.freshness.definitionCurrent(id, scan.ruleDefinitionRevisions?.[id]);
		const pairs = scan.pairs.filter(pair => current(pair.ruleId) && currentSource(pair.sourceKey));
		const errors = scan.errors.filter(error => currentSource(error.sourceKey) &&
			(error.ruleId ? current(error.ruleId) : !error.sourceKind || !scan.selectedRules ||
				scan.selectedRules.some(rule => current(rule.id) && rule.sourceKinds.includes(error.sourceKind!))));
		return { ...scan, inventorySources, inventoryCurrent: false, actualTargets: [...new Set(pairs.map(pair => pair.targetKey))].sort(compareText),
			pairs, issues: pairs.reduce((total, pair) => total + pair.issues, 0),
			errors, complete: false, status: scan.status === 'cancelled' || (scan.status === 'error' && errors.length) ? scan.status : 'stale' };
	}
	recordScan(scan: ScanResult, projectGeneration = this.projectGeneration(scan.projectKey)): boolean {
		if (this.disposed || this.projectGeneration(scan.projectKey) !== projectGeneration ||
			(scan.checkScopeRevision !== undefined && this.checkScope(scan.projectKey).revision !== scan.checkScopeRevision)) { return false; }
		return this.results.recordScan(scan);
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.results.dispose();
		this.freshness.dispose();
		this.emitter.dispose();
		this.dependencyChanged.dispose();
		this.problems.dispose();
		this.editor.dispose();
		this.readiness.dispose();
	}
}
