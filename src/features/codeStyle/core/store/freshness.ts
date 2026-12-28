import { FileSelector, type Selector } from './fileSelection';
import { applyFileFacts, issueFileFacts, type FileVersionFact, type FileEffect } from './fileFacts';
import { gitCoverage, isGitError } from '../gitCoverage';
import type { ScanResult } from '../types';
import { compareText } from '../identity';
import { gitBranch } from '../checkScope';
import type * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import type { InventoryChange, InventorySlice, ListProjection } from '../../contracts/inputs';
import type { TargetDescriptor, ProjectRef } from '../../contracts/targets';
import { canonicalFileUri } from '../identity';
import { ChangedTargets, type CheckScope } from '../checkScope';
import { SourceScope } from '../sourceScope';
import { pairKey, type AffectedPair, type Basis, type BasisTicket, type CommitTicket, type CommitEntry, type CoverageRoute,
	type RetryInput, type RuleRevisionReader, type PairUris } from './contracts';
import { affectedBy, compareLists, localLists } from './inventoryInputs';
import { ReuseEnvironment, type RuleEvidenceSetting } from './reuseEnvironment';
import { InputIndex, link } from './inputIndex';

type InputTicket = Pick<CommitTicket, 'projectKey' | 'inventoryGeneration'> & { dependencies: readonly RetryInput[] };
export type Observe = (uri: string) => { target: number; file: number };

const configKey = (projectKey: string, ruleId: string): string => JSON.stringify([projectKey, ruleId]);
const routeKey = ({ projectKey, ruleId, target }: BasisTicket) =>
	JSON.stringify([projectKey, target.sourceKey, target.sourceKind, ruleId]);

// Only the facade's deep-frozen scan snapshot can be shared across tickets.
const protectedProjects = new WeakSet<ProjectRef>();

export function registerProjectSnapshot(project: ProjectRef): ProjectRef {
	protectedProjects.add(project);
	return project;
}

export function readProjectSnapshot(project: ProjectRef): ProjectRef {
	return protectedProjects.has(project) ? project : structuredClone(project);
}

// Reuse only within one validation group. Its resolver is not captured by the values.
type GroupParts = {projects: [ProjectRef,ProjectRef][]; targets:TargetDescriptor[];
	dependencies:BasisTicket['dependencies'][]; projections:(readonly ListProjection[])[]; uris:PairUris[]};
const groupParts = new WeakMap<(uri:string)=>string,GroupParts>();
const noDeps:BasisTicket['dependencies']=Object.freeze([]);
function partsFor(key:(uri:string)=>string):GroupParts{
	let parts=groupParts.get(key);if(!parts){parts={projects:[],targets:[],dependencies:[],projections:[],uris:[]};groupParts.set(key,parts);}return parts;
}
function ownEqual<T>(items:T[],input:T,previous?:T):T {
	if(previous && isDeepStrictEqual(previous,input)){return previous;}
	const hit=items.find(v=>isDeepStrictEqual(v,input));if(hit){return hit;}
	const owned=structuredClone(input);items.push(owned);return owned;
}
function snapshot(facts: BasisTicket, parts:GroupParts,previous?: BasisTicket): BasisTicket {
	const { project, target, dependencies } = facts;
	let owned=project;
	if(!protectedProjects.has(project)){
		const hit=parts.projects.find(([src])=>src===project);
		if(hit){owned=hit[1];}else{owned=readProjectSnapshot(project);parts.projects.push([project,owned]);}
	}
	return { ...facts, project:owned,target:ownEqual(parts.targets,target,previous?.target),
		dependencies:dependencies.length?ownEqual(parts.dependencies,dependencies,previous?.dependencies):noDeps };
}

function basis(ticket: CommitTicket, locations: ReadonlyMap<string, boolean>, keyFor: (uri: string) => string,
	confirmed: boolean, previous?: Basis): Basis {
	const { sequence, projectKey, project, ruleId, ruleDefinitionRevision, area, category, severity, target,
		settingsRevision, settingsGeneration, sourceVersion, sourceGeneration, sourceScopeGeneration,
		projectGeneration, inventoryGeneration, dependencies } = ticket;
	const facts = { environmentStamp: ticket.environmentStamp, metadataRead: ticket.metadataRead, projectKey, project, ruleId, ruleDefinitionRevision, area, category, severity, target,
		settingsRevision, settingsGeneration, sourceVersion, sourceGeneration, sourceScopeGeneration,
		projectGeneration, inventoryGeneration, dependencies };
	const parts=partsFor(keyFor);
	const equal = previous && previous.ticket.project===project && isDeepStrictEqual(previous.ticket, facts);
	const stored = equal ? previous.ticket : snapshot(facts,parts,previous?.ticket);
	let uris = previous && isDeepStrictEqual(previous.uris.locations,locations) && previous.ticket.target.uri===stored.target.uri && isDeepStrictEqual(previous.ticket.dependencies,stored.dependencies) ? previous.uris:undefined;
	if(!uris){const candidate=prepareUris(stored,locations,keyFor);uris=parts.uris.find(u=>isDeepStrictEqual(u,candidate));if(!uris){parts.uris.push(uris=candidate);}}
	const projections=ticket.projections && ownEqual(parts.projections,ticket.projections,previous?.projections);
	if (equal && previous.projections===projections &&
		previous.uris === uris && !previous.hidden && !previous.stale && previous.observed && previous.confirmed === confirmed) { return previous; }
	return { ticket: stored, projections, uris, lastSequence: sequence, stale: false, observed: true, confirmed, order: 0 };
}

function prepareUris(ticket: BasisTicket, locations: ReadonlyMap<string, boolean>, keyFor: (uri: string) => string): PairUris {
	const keys = new Map<string, string>();
	const target = keyFor(ticket.target.uri);
	keys.set(ticket.target.uri, target);
	for (const dep of ticket.dependencies) { keys.set(dep.uri, keyFor(dep.uri)); }
	const presentation = new Set([target]);
	for (const [raw, primary] of locations) {
		const key = keyFor(raw);
		keys.set(raw, key);
		if (primary) { presentation.add(key); }
	}
	return { target, keys, indexed: new Set(keys.values()), presentation, locations };
}

const gitBranches = (scope: Omit<CheckScope, 'revision'>, enabled: (key: string) => boolean) => scope.git?.repositories
	.filter(repo => repo.sourceKeys.some(enabled)).map(gitBranch) ?? scope.branchKey;
/** Preserve lazy history columns when changing only a header. Overwrites retain their original JSON key position. */
function scanWith(scan:ScanResult,changes:Partial<ScanResult>):ScanResult {
	return Object.defineProperties({}, {
		...Object.getOwnPropertyDescriptors(scan), ...Object.getOwnPropertyDescriptors(changes),
	}) as ScanResult;
}
const empty = new Map<string, boolean>();

export class Freshness {
	readonly sources = new SourceScope();
	readonly inputs = new InputIndex();
	private readonly bases = new Map<string, Basis>();
	private readonly removedAt = new Map<string, number>();
	private readonly skipped = new Map<string, Basis>();
	private readonly completedRoutes = new Map<string, Set<string>>();
	readonly environment = new ReuseEnvironment();
	private readonly evidence = new Map<string, RuleEvidenceSetting>();
	private readonly routes = new Map<string, Set<string>>();
	private order = 0;
	private readonly generation = new Map<string, number>();
	private readonly preservedTargetGeneration = new Map<string, number>();
	private readonly projectEpoch = new Map<string, number>();
	private readonly checkScopes = new Map<string, CheckScope>();
	private readonly resolving = new Set<FileSelector>();
	private readonly metadataInventories = new Set<readonly TargetDescriptor[]>();
	private readonly active = new Map<string, Map<string, { count: number }>>();
	private readonly dirtyFiles = new Set<string>();
	private readonly deferred = new Map<string, Map<string, AffectedPair>>();
	private readonly dirtyKinds = new Map<string, Set<string>>();
	private readonly pendingSources = new Map<string, number>();
	private readonly inventoryEpoch = new Map<string, number>();
	private readonly settings = new Map<string, string | undefined>();
	private readonly settingsEpoch = new Map<string, number>();
	private disposed = false;
	private revisionResolver?: (projectKey: string, ruleId: string) => string | undefined;
	revisionsFor?: (projectKey: string) => RuleRevisionReader;


	publish?: (change: { type: 'remove'; key: string; sources?: readonly string[]; project: boolean } |
		{ type: 'generations'; files: readonly FileVersionFact[] } |
		{ type: 'revision'; key: string; revision: number }) => void;

	constructor(private readonly definitionRevision?: (id: string) => number | undefined) {}

	applyScope(key: string, next: Omit<CheckScope, 'revision'>) {
		const previous = this.checkScope(key);
		const enabled = this.sources.snapshot(key);
		const modeChanged = next.mode !== previous.mode ||
			next.error?.code !== previous.error?.code || next.error?.message !== previous.error?.message;
		const isEnabled = (key: string) => enabled.enabled(key);
		const branchChanged = !isDeepStrictEqual(gitBranches(previous, isEnabled), gitBranches(next, isEnabled));
		const changed = modeChanged || branchChanged ||
			(next.changed && previous.changed ? !next.changed.sameSelection(previous.changed, isEnabled) :
				next.changed !== previous.changed);
		this.setScope(key, { ...next, revision: previous.revision + Number(changed) });
		return { previous, changed, modeChanged, branchChanged, isEnabled };
	}

	currentScan(scan: ScanResult, registryRevision?: () => number, deferRows=false): ScanResult {
		const scope = this.checkScope(scan.projectKey);
		if (scan.checkScopeRevision !== undefined && scan.checkScopeRevision !== scope.revision) {
			return scanWith(scan,{status: 'stale', complete: false, inventoryCurrent: false, inventorySources: [],
				inventoryTargetCount: undefined, actualTargets: [], pairs: [], issues: 0, errors: []});
		}
		if (scan.status === 'queued' || scan.status === 'running') { return scan; }
		const snapshot = this.sources.snapshot(scan.projectKey);
		const failures = scope.git?.errors;
		const gitErrors = failures?.length
			? gitCoverage(scope, sourceKey => snapshot.enabled(sourceKey), scan.requested, undefined, failures).errors : [];
		if (scan.errors.some(isGitError) || (gitErrors.length && scan.status !== 'cancelled' && scan.status !== 'stale')) {
			const errors = [...scan.errors.filter(error => !isGitError(error)), ...gitErrors];
			scan=scanWith(scan,{errors,complete:scan.complete && !gitErrors.length});
		}
		const registryChanged = registryRevision && scan.registryRevision !== registryRevision();
		const selectionChanged = scan.sourceScopeRevision !== undefined && scan.sourceScopeRevision !== snapshot.revision;
		if (!registryChanged && !selectionChanged) { return scan; }
		const currentSource = (key?: string) => !key || !selectionChanged || snapshot.current(key, scan.sourceGenerations?.[key] ?? 0);
		const inventorySources = scan.inventorySources?.filter(key => currentSource(key));
		if (!registryChanged && inventorySources?.length === scan.inventorySources?.length &&
			(scan.requested.sourceKeys || scan.requested.mode === 'partial')) { return scan; }
		const current = (id: string) => !registryChanged || this.definitionCurrent(id, scan.ruleDefinitionRevisions?.[id]);
		let visible:ScanResult['pairs']|undefined;
		const pairs=()=>visible??=scan.pairs.filter(pair => current(pair.ruleId) && currentSource(pair.sourceKey));
		if(!deferRows){pairs();}
		const errors = scan.errors.filter(error => currentSource(error.sourceKey) &&
			(error.ruleId ? current(error.ruleId) : !error.sourceKind || !scan.selectedRules ||
				scan.selectedRules.some(rule => current(rule.id) && rule.sourceKinds.includes(error.sourceKind!))));
		return scanWith(scan,{inventorySources,inventoryCurrent:false,
			get actualTargets(){return [...new Set(pairs().map(pair=>pair.targetKey))].sort(compareText);},
			get pairs(){return pairs();},get issues(){return pairs().reduce((total,pair)=>total+pair.issues,0);},
			errors, complete: false, status: scan.status === 'cancelled' || (scan.status === 'error' && errors.length) ? scan.status : 'stale' });
	}
	exportFacts() {
		const { generation, preservedTargetGeneration, projectEpoch, inventoryEpoch, settings, settingsEpoch,
			dirtyKinds, pendingSources, dirtyFiles } = this;
		return { environmentFacts: this.environment.exportFacts(), evidence: this.evidence, generation, preservedTargetGeneration, projectEpoch, inventoryEpoch, settings, settingsEpoch,
			dirtyKinds, pendingSources, dirtyFiles, sources: this.sources.exportFacts(),
			scopes: [...this.checkScopes].map(([key, { changed, ...scope }]) => ({ key, scope, changed: changed?.exportFacts() })) };
	}

	importFacts({ sources, scopes, environmentFacts, ...state }: ReturnType<Freshness['exportFacts']>) {
		Object.assign(this, state);
		this.environment.importFacts(environmentFacts);
		this.sources.importFacts(sources);
		for (const { key, scope, changed } of scopes) {
			this.checkScopes.set(key, { ...scope, changed: changed && ChangedTargets.fromFacts(changed) });
		}
	}

	setRevisionResolver(resolve: (projectKey: string, ruleId: string) => string | undefined,
		revisionsFor?: (projectKey: string) => RuleRevisionReader): void {
		this.revisionResolver = resolve;
		this.revisionsFor = revisionsFor;
	}
	revisionCurrent(projectKey: string, ruleId: string, revision?: string): boolean {
		return revision === undefined || !this.revisionResolver || this.currentRevision(projectKey, ruleId) === revision;
	}
	currentRevision(projectKey: string, ruleId: string, read?: RuleRevisionReader): string | undefined {
		try { return read ? read(ruleId) : this.revisionResolver?.(projectKey, ruleId); }
		catch { return undefined; }
	}
	fileGeneration(uri: string): number { return this.fileGenerationForKey(canonicalFileUri(uri)); }
	fileGenerationForKey(key: string): number { return this.generation.get(key) ?? 0; }
	targetGenerationForKey(key: string): number {
		return this.preservedTargetGeneration.get(key) ?? this.fileGenerationForKey(key);
	}
	projectGeneration(key: string): number { return this.projectEpoch.get(key) ?? 0; }
	checkScope(key: string): CheckScope { return this.checkScopes.get(key) ?? { mode: 'all', revision: 0 }; }
	watchMetadataTargets(targets: readonly TargetDescriptor[]): vscode.Disposable {
		this.metadataInventories.add(targets);
		for (const selector of this.resolving) { for (const target of targets) { selector.target(target); } }
		return { dispose: () => this.metadataInventories.delete(targets) };
	}

	inventoryRevision(key: string): number { return this.inventoryEpoch.get(key) ?? 0; }
	ruleGeneration(projectKey: string, ruleId: string): number {
		return this.settingsEpoch.get(configKey(projectKey, ruleId)) ?? 0;
	}
	bumpInventory(key: string): void {
		if (!this.disposed) {
			const revision = this.inventoryRevision(key) + 1;
			this.inventoryEpoch.set(key, revision);
			this.publish?.({ type: 'revision', key, revision });
		}
	}
	ticket(input: Omit<CommitTicket, 'sourceGeneration' | 'sourceScopeGeneration' | 'projectGeneration' | 'settingsGeneration' | 'dependencies'>
		& Partial<Pick<CommitTicket, 'sourceScopeGeneration' | 'projectGeneration' | 'settingsGeneration' | 'dependencies'>>): CommitTicket {
		return {
			...input, environmentStamp: this.environment.stamp, sourceGeneration: this.targetGenerationForKey(canonicalFileUri(input.target.uri)),
			inventoryGeneration: input.inventoryGeneration ?? this.inventoryRevision(input.projectKey),
			sourceScopeGeneration: input.sourceScopeGeneration ?? this.sources.snapshot(input.projectKey).generation(input.target.sourceKey),
			projectGeneration: input.projectGeneration ?? this.projectGeneration(input.projectKey),
			settingsGeneration: input.settingsGeneration ?? this.ruleGeneration(input.projectKey, input.ruleId),
			dependencies: input.dependencies ?? [],
		};
	}

	retainInput(projectKey: string, uri: string): () => void {
		if (this.disposed) { return () => {}; }
		let projects = this.active.get(uri);
		if (!projects) { this.active.set(uri, projects = new Map()); }
		let reader = projects.get(projectKey);
		if (!reader) { projects.set(projectKey, reader = { count: 0 }); }
		reader.count++;
		for (const selector of this.resolving) { selector.input(uri, projectKey); }
		let released = false;
		return () => {
			if (released || this.active.get(uri)?.get(projectKey) !== reader) { return; }
			released = true;
			if (--reader.count === 0) { projects.delete(projectKey); }
			if (!projects.size) { this.active.delete(uri); }
		};
	}

	isTicketCurrent(ticket: CommitTicket, coverageSequence: number, allowCancelled = false, keyFor = canonicalFileUri,
		read?: RuleRevisionReader, observe?: Observe, allowDirty = false): boolean {
		const scope = this.checkScopes.get(ticket.projectKey);
		const targetUri = keyFor(ticket.target.uri);
		if (ticket.projectKey !== ticket.project.key || ticket.target.projectKey !== ticket.projectKey ||
			this.disposed || !this.environment.current(ticket) || (!allowCancelled && ticket.cancellation.isCancellationRequested) ||
			(scope && (scope.error || (scope.mode !== 'all' && !scope.changed?.allows(ticket.target)))) ||
			!this.sources.snapshot(ticket.projectKey).current(ticket.target.sourceKey, ticket.sourceScopeGeneration) ||
			!this.definitionCurrent(ticket.ruleId, ticket.ruleDefinitionRevision) ||
			this.settings.get(configKey(ticket.projectKey, ticket.ruleId)) !== ticket.settingsRevision ||
			this.ruleGeneration(ticket.projectKey, ticket.ruleId) !== ticket.settingsGeneration ||
			(this.revisionResolver !== undefined &&
				this.currentRevision(ticket.projectKey, ticket.ruleId, read) !== ticket.settingsRevision) ||
			this.projectGeneration(ticket.projectKey) !== ticket.projectGeneration ||
			(observe?.(targetUri).target ?? this.targetGenerationForKey(targetUri)) !== ticket.sourceGeneration ||
			this.dependenciesChanged(ticket, keyFor, observe, allowDirty) ||
			// A pending fingerprint blocks acceptance but does not yet prove an input change.
			(this.pendingSources.size && ticket.dependencies.some(dep => dep.inventory && this.pendingSources.has(keyFor(dep.uri))))) {
			return false;
		}
		const id = pairKey(ticket.projectKey, ticket.ruleId, ticket.target.targetKey);
		return Math.max(this.sequence(id), coverageSequence) <= ticket.sequence;
	}
	definitionCurrent(id: string, revision: number | undefined): boolean {
		return !this.definitionRevision || (revision !== undefined && this.definitionRevision(id) === revision);
	}
	setDirtyKind(uri: string, change: InventoryChange, dirty: boolean): readonly AffectedPair[] {
		const key = JSON.stringify([change.root, change.kind]);
		link(this.dirtyKinds, key, uri, dirty);
		if (this.dirtyKinds.has(key)) { return []; }
		return this.releaseDirty(key);
	}

	isDirtyFile(uri: string): boolean { return this.dirtyFiles.has(uri); }

	setDirtyFile(uri: string, dirty: boolean): readonly AffectedPair[] {
		if (dirty) { this.dirtyFiles.add(uri); return []; }
		this.dirtyFiles.delete(uri);
		return this.releaseDirty(uri);
	}

	private releaseDirty(key: string): readonly AffectedPair[] {
		const waiting = this.deferred.get(key);
		if (!waiting) { return []; }
		this.deferred.delete(key);
		const ready: AffectedPair[] = [];
		for (const [id, pair] of waiting) {
			if (![...this.deferred.values()].some(others => others.has(id))) { ready.push(pair); }
		}
		return ready;
	}

	private *dirtyInputs(ticket: InputTicket, keyFor: (uri: string) => string, allowDirty = false) {
		if (!this.dirtyKinds.size && !this.dirtyFiles.size) { return; }
		for (const dep of ticket.dependencies) {
			const uri = keyFor(dep.uri);
			if (!allowDirty && this.dirtyFiles.has(uri)) { yield uri; }
			for (const usage of dep.usages ?? []) {
				if (usage.reason !== 'content') { continue; }
				const key = JSON.stringify([uri, usage.kind]);
				if (this.dirtyKinds.has(key)) { yield key; }
			}
		}
	}

	deferDirty(ticket: InputTicket, pair: AffectedPair, keyFor: (uri: string) => string): boolean {
		let deferred = false;
		for (const key of this.dirtyInputs(ticket, keyFor)) {
			let waiting = this.deferred.get(key);
			if (!waiting) { this.deferred.set(key, waiting = new Map()); }
			waiting.set(pairKey(pair.projectKey, pair.ruleId, pair.targetKey), pair);
			deferred = true;
		}
		return deferred;
	}

	beginSourceRead(root: string): () => void {
		this.pendingSources.set(root, (this.pendingSources.get(root) ?? 0) + 1);
		return () => {
			const count = this.pendingSources.get(root) ?? 0;
			if (count > 1) { this.pendingSources.set(root, count - 1); }
			else { this.pendingSources.delete(root); }
		};
	}

	dependenciesChanged(ticket: InputTicket, keyFor: (uri: string) => string, observe?: Observe, allowDirty = false): boolean {
		return ticket.dependencies.some(dep => (observe?.(keyFor(dep.uri)).file ?? this.fileGenerationForKey(keyFor(dep.uri))) !== dep.generation ||
			(dep.inventory && ticket.inventoryGeneration !== this.inventoryRevision(ticket.projectKey))) ||
			!this.dirtyInputs(ticket, keyFor, allowDirty).next().done;
	}

	prepare(id: string, entry: CommitEntry, locations: ReadonlyMap<string, boolean>, keyFor: (uri: string) => string,
		revoke: boolean) {
		const { ticket, status } = entry;
		const previous = this.bases.get(id), previousSkip = this.skipped.get(id);
		const skipVersion = status === 'skipped' && (ticket.sourceVersion || ticket.target.sourceVersion || ticket.target.metadata?.targetVersion);
		let skip = previousSkip;
		if (skipVersion) {
			skip = basis({ ...ticket, sourceVersion: skipVersion }, empty, keyFor, true, previousSkip);
		} else if (status === 'skipped' || status === 'completed') { skip = undefined; }
		else if (skip && status !== 'cancelled' && !skip.stale) { skip = { ...skip, stale: true, confirmed: false }; }

		let next = previous;
		if (status === 'completed' || (!previous && status !== 'skipped')) {
			next = basis(ticket, locations, keyFor, status === 'completed', previous);
		} else if (previous) {
			const observed = status !== 'skipped' || !skip;
			const stale = revoke || status === 'skipped' || previous.stale;
			if (previous.confirmed || previous.observed !== observed || previous.stale !== stale) {
				next = { ...previous, stale, observed, confirmed: false };
			}
		}
		return { id, previous, previousSkip, next, skip, sequence: ticket.sequence,
			project: status === 'completed' && protectedProjects.has(ticket.project) ? ticket.project : undefined,
			skipChanged: previousSkip?.stale === true || previousSkip?.ticket.sourceVersion !== (skipVersion || undefined) ||
				(previousSkip !== undefined && !isDeepStrictEqual(previousSkip.ticket.dependencies, ticket.dependencies)) };
	}

	apply({ id, previous, previousSkip, next, skip, sequence }: ReturnType<Freshness['prepare']>): void {
		if (previousSkip !== skip) {
			this.inputs.update(id, true, previousSkip, skip);
			if (previousSkip && (!skip || routeKey(previousSkip.ticket) !== routeKey(skip.ticket))) {
				link(this.routes, routeKey(previousSkip.ticket), id, false);
			}
			if (skip) {
				if (!previousSkip || routeKey(previousSkip.ticket) !== routeKey(skip.ticket)) { link(this.routes, routeKey(skip.ticket), id, true); }
				this.skipped.set(id, skip);
			} else { this.skipped.delete(id); }
		}
		if (skip) { skip.lastSequence = sequence; skip.order = ++this.order; }
		if (next) {
			// Equal results still belong to the newly accepted scan's immutable project snapshot.
			// Snapshot was assigned during preparation; never mutate another holder’s ticket.
			if (next !== previous) {
				this.inputs.update(id, false, previous, next);
				this.bases.set(id, next);
				if (!previous || routeKey(previous.ticket) !== routeKey(next.ticket)) {
					if (previous) { link(this.completedRoutes, routeKey(previous.ticket), id, false); }
					link(this.completedRoutes, routeKey(next.ticket), id, true);
				}
			}
			if (!previous || next.confirmed) { next.order = ++this.order; }
			next.lastSequence = sequence;
			this.removedAt.delete(id);
		} else { this.removedAt.set(id, sequence); }
	}

	stale(id: string, input: Basis, skip = false): void {
		if (input.stale) { return; }
		this.inputs.update(id, skip, input, { ...input, stale: true, confirmed: false });
		input.stale = true;
		input.confirmed = false;
	}

	// The watcher has already reconciled this root. Other inputs may still need their first event.
	supersede(id: string, input: Basis, skip: boolean, uri: string): void {
		if (input.superseded?.has(uri)) { return; }
		const superseded = new Set(input.superseded).add(uri);
		this.inputs.update(id, skip, input, { ...input, superseded });
		input.superseded = superseded;
	}

	remove(id: string, sequence?: number): void {
		const input = this.bases.get(id);
		if (input) {
			this.inputs.update(id, false, input);
			this.bases.delete(id);
			link(this.completedRoutes, routeKey(input.ticket), id, false);
		}
		if (sequence !== undefined) { this.removedAt.set(id, sequence); }
	}

	forgetSkip(id: string): void {
		const previous = this.skipped.get(id);
		if (!previous) { return; }
		this.inputs.update(id, true, previous);
		link(this.routes, routeKey(previous.ticket), id, false);
		this.skipped.delete(id);
		const input = this.bases.get(id);
		if (input && !input.observed) {
			this.inputs.update(id, false, input, { ...input, observed: true });
			input.observed = true;
		}
	}

	removeSkipped(test: (skip: Basis) => boolean): void {
		for (const [id, input] of this.skipped) {
			if (test(input)) { this.forgetSkip(id); }
		}
	}

	reconcileSkipped({ projectKey, sourceKey, kind, ruleId, sequence }: CoverageRoute, targets: ReadonlySet<string>): boolean {
		let removed = false;
		for (const id of this.routes.get(JSON.stringify([projectKey, sourceKey, kind, ruleId])) ?? []) {
			const input = this.skipped.get(id)!;
			if (input.lastSequence <= sequence && !targets.has(input.uris.target)) {
				this.forgetSkip(id);
				removed = true;
			}
		}
		return removed;
	}

	get(id: string, skip = false) { return (skip ? this.skipped : this.bases).get(id); }
	routePairs(key: string, source: string, kind: string, rule: string): Iterable<string> {
		const route = JSON.stringify([key, source, kind, rule]);
		return new Set([...(this.completedRoutes.get(route) ?? []), ...(this.routes.get(route) ?? [])]);
	}
	/** Visit the rule routes being toggled; unrelated BSL results are never walked on a checkbox click. */
	*settingsEntries(key: string, rules: ReadonlySet<string>, otherMetadata = false, skip = false): IterableIterator<[string, Basis]> {
		const routes = skip ? this.routes : this.completedRoutes;
		const table = skip ? this.skipped : this.bases;
		for (const [route, ids] of routes) {
			const [project, , kind, rule] = JSON.parse(route) as string[];
			if (project !== key || !rules.has(rule) && !(otherMetadata && kind === 'metadata')) { continue; }
			for (const id of ids) { yield [id, table.get(id)!]; }
		}
	}
	setEvidence(key: string, id: string, next?: RuleEvidenceSetting) {
		const name = configKey(key, id), old = this.evidence.get(name);
		if (next) { this.evidence.set(name, next); }
		return old;
	}
	evidenceFor(key: string, id: string) { return this.evidence.get(configKey(key, id)); }
	mayReuse(b: Basis): boolean {
		const t = b.ticket, enabled = this.evidenceFor(t.projectKey, t.ruleId);
		const scope = this.checkScope(t.projectKey);
		return !!enabled?.enabled && enabled.reusable && b.confirmed && !b.stale && b.observed && !!t.sourceVersion &&
			this.environment.current(t) && this.definitionCurrent(t.ruleId, t.ruleDefinitionRevision) &&
			t.projectGeneration === this.projectGeneration(t.projectKey) &&
			this.sources.snapshot(t.projectKey).current(t.target.sourceKey, t.sourceScopeGeneration) &&
			!scope.error && (scope.mode === 'all' || !!scope.changed?.allows(t.target)) &&
			!this.isDirtyFile(b.uris.target) && this.targetGenerationForKey(b.uris.target) === t.sourceGeneration &&
			!this.dependenciesChanged(t, canonicalFileUri) &&
			!t.dependencies.some(dep => dep.inventory && this.pendingSources.has(canonicalFileUri(dep.uri)));
	}
	hasSkip(id: string) { return this.skipped.has(id); }
	currentSkip(id: string) { const b = this.skipped.get(id); return !!b && !b.stale && !b.hidden; }
	entries() { return this.bases.entries(); }
	skips() { return this.skipped.entries(); }
	scopes() { return this.checkScopes.entries(); }
	setScope(key: string, scope: CheckScope) { this.checkScopes.set(key, scope); }
	bumpProject(key: string): void { this.projectEpoch.set(key, this.projectGeneration(key) + 1); }
	sequence(id: string): number {
		return Math.max(this.bases.get(id)?.lastSequence ?? 0, this.skipped.get(id)?.lastSequence ?? 0, this.removedAt.get(id) ?? 0);
	}

	private ordered(ids: Iterable<string>, skip = false): [string, Basis][] {
		const map = skip ? this.skipped : this.bases;
		return Array.from(ids, (id): [string, Basis] => [id, map.get(id)!]).sort((a, b) => a[1].order - b[1].order);
	}

	forUri(uri: string, skip = false) {
		return this.ordered((skip ? this.inputs.skippedByUri : this.inputs.byUri).get(uri) ?? [], skip);
	}

	affected(uri: string, skip: boolean, mode: FileEffect | 'inventory') {
		return this.forUri(uri, skip).filter(([, { ticket, uris }]) => {
			if (mode === 'inventory') { return ticket.dependencies.some(dep => dep.inventory && uris.keys.get(dep.uri) === uri); }
			if (mode === 'owner') {
				return uris.target === uri || ticket.dependencies.some(dep => uris.keys.get(dep.uri) === uri);
			}
			if (mode === 'dependencies') {
				return uris.target !== uri && ticket.dependencies.some(dep => uris.keys.get(dep.uri) === uri);
			}
			return true;
		});
	}

	inventoryAffected(change: InventoryChange, skip: boolean) {
		if (change.uncertain) {
			return this.affected(change.root, skip, 'inventory').filter(([, basis]) => basis.ticket.projectKey === change.projectKey);
		}
		const affected = affectedBy(change);
		return this.ordered(this.inputs.observed(change, skip), skip).filter(([, basis]) => affected(basis));
	}

	listReaders(root: string, projectKey: string) {
		const readers = new Map<Basis, { sequence: number; lists: readonly ListProjection[] }>();
		for (const skip of [false, true]) {
			for (const [, input] of this.forUri(root, skip)) {
				if (input.ticket.projectKey !== projectKey) { continue; }
				const lists = localLists(input, root);
				if (lists) { readers.set(input, { sequence: input.lastSequence, lists }); }
			}
		}
		return readers;
	}

	confirmLists(root: string, readers: ReturnType<Freshness['listReaders']>, slice: InventorySlice, generation: number) {
		const compare = compareLists(slice);
		const replacements = new Map<Basis, Basis>();
		for (const [before, { sequence, lists }] of readers) {
			if (before.lastSequence !== sequence || before.stale || !lists.every(compare)) { continue; }
			const dependencies = before.ticket.dependencies.map(dep => before.uris.keys.get(dep.uri) !== root ? dep :
				{ ...dep, version: slice.version, generation });
			const projections = before.projections?.map(list => lists.includes(list) ? compare(list)! : list);
			const ticket = { ...before.ticket, inventoryGeneration: this.inventoryRevision(before.ticket.projectKey), dependencies };
			replacements.set(before, { ...before, ticket, projections });
		}
		return replacements;
	}

	replace(id: string, skip: boolean, before: Basis, after: Basis): void {
		this.inputs.update(id, skip, before, after);
		(skip ? this.skipped : this.bases).set(id, after);
	}

	conflicts(projectKey: string, uri: string, version: string | null, sequence: number): boolean {
		for (const skip of [false, true]) {
			for (const id of this.inputs.mismatches(projectKey, uri, version, skip)) {
				if (this.get(id, skip)!.lastSequence >= sequence) { return true; }
			}
		}
		return false;
	}

	outdated(key: string, sequence: number, versions: ReadonlyMap<string, string | null | undefined>, skip = false) {
		const selected = new Map<string, Basis>();
		for (const [uri, version] of versions) {
			for (const [id, input] of this.ordered(this.inputs.mismatches(key, uri, version, skip), skip)) {
				if (input.lastSequence <= sequence) { selected.set(id, input); }
			}
		}
		return selected;
	}

	issueVersions(effects: ReadonlyMap<string, FileEffect>) {
		const files = issueFileFacts({ generation: this.generation, preservedTargetGeneration: this.preservedTargetGeneration }, effects);
		this.publish?.({ type: 'generations', files });
		return files;
	}
	applyVersions(files: readonly FileVersionFact[]) {
		applyFileFacts({ generation: this.generation, preservedTargetGeneration: this.preservedTargetGeneration }, files);
	}
	selectFiles(query: Selector) {
		const selector = new FileSelector(query);
		for (const inventory of this.metadataInventories) { for (const target of inventory) { selector.target(target); } }
		for (const [uri, projects] of this.active) { for (const project of projects.keys()) { selector.input(uri, project); } }
		if (query.kind === 'directory') {
			for (const uri of this.dirtyFiles) { if (selector.matches(uri)) { selector.add(uri); } }
		}
		// Test each indexed path once, even when thousands of BSL pairs read the same descriptor.
		for (const [index, items] of [[this.inputs.byUri, this.bases], [this.inputs.skippedByUri, this.skipped]] as const) {
			for (const [uri, ids] of index) {
				if (query.kind === 'metadata' && !/\.(xml|mdo)$/i.test(uri)) { continue; }
				const input = selector.matches(uri);
				if (!input && query.kind === 'directory') { continue; }
				for (const id of ids) {
					const { uris, ticket } = items.get(id)!;
					if (query.kind === 'directory' || uris.target === uri && selector.matches(uri, ticket.target) ||
						input && ticket.dependencies.some(dep => uris.keys.get(dep.uri) === uri)) {
						selector.add(uri, ticket.projectKey, true);
					}
				}
			}
		}
		if (query.kind === 'directory') { return selector; } // Directory selection already recorded every reader above.
		// A proven owner may also be read by a different live scope; locations alone do not count.
		for (const uri of selector.found.uris) {
			for (const project of this.active.get(uri)?.keys() ?? []) { selector.add(uri, project); }
			for (const skip of [false, true]) {
				for (const [, { ticket, uris }] of this.forUri(uri, skip)) {
					if (uris.target === uri || ticket.dependencies.some(dep => uris.keys.get(dep.uri) === uri)) {
						selector.add(uri, ticket.projectKey);
					}
				}
			}
		}
		return selector;
	}
	watchFileSelection(query: Selector) {
		const selector = this.selectFiles(query);
		this.resolving.add(selector);
		return { found: selector.found, dispose: () => this.resolving.delete(selector) };
	}

	tracksUri(uri: string): boolean {
		const key = canonicalFileUri(uri);
		return this.active.has(key) || this.deferred.has(key) || this.inputs.byUri.has(key) || this.inputs.skippedByUri.has(key);
	}

	trackedProjects(uri: string): readonly string[] {
		const key = canonicalFileUri(uri);
		const projects = new Set(this.active.get(key)?.keys());
		for (const pair of this.deferred.get(key)?.values() ?? []) { projects.add(pair.projectKey); }
		for (const [, input] of [...this.forUri(key), ...this.forUri(key, true)]) { projects.add(input.ticket.projectKey); }
		return [...projects];
	}

	knownSourceVersion(uri: string) { return this.inputs.knownSourceVersion(canonicalFileUri(uri)); }

	prepareSettings(projectKey: string, revisions: Readonly<Record<string, string | undefined>>) {
		const accepted = Object.entries(revisions).filter(([id, value]) => !this.revisionResolver ||
			this.currentRevision(projectKey, id) === value);
		const rules = new Set<string>();
		for (const [id, value] of accepted) {
			const key = configKey(projectKey, id);
			if (this.settings.has(key) && this.settings.get(key) !== value) { rules.add(id); }
		}
		return { rules, accepted, apply: () => {
			for (const [id, value] of accepted) {
				const key = configKey(projectKey, id);
				this.settings.set(key, value);
				if (rules.has(id)) { this.settingsEpoch.set(key, this.ruleGeneration(projectKey, id) + 1); }
			}
		} };
	}

	removeProject(key: string): void {
		this.bumpProject(key);
		for (const id of this.evidence.keys()) { if (JSON.parse(id)[0] === key) { this.evidence.delete(id); } }
		this.environment.forget(key);
		this.publish?.({ type: 'remove', key, project: true });
		for (const [uri, projects] of this.active) {
			projects.delete(key);
			if (!projects.size) { this.active.delete(uri); }
		}
		for (const [group, waiting] of this.deferred) {
			for (const [id, pair] of waiting) { if (pair.projectKey === key) { waiting.delete(id); } }
			if (!waiting.size) { this.deferred.delete(group); }
		}
		this.inventoryEpoch.delete(key);
		this.checkScopes.delete(key);
		this.sources.removeProject(key);
		for (const item of new Set([...this.settings.keys(), ...this.settingsEpoch.keys()])) {
			if (JSON.parse(item)[0] === key) { this.settings.delete(item); this.settingsEpoch.delete(item); }
		}
		for (const id of this.removedAt.keys()) {
			if (JSON.parse(id)[0] === key) { this.removedAt.delete(id); }
		}
	}

	removeRule(ruleId: string, removed: boolean): void {
		for (const key of this.removedAt.keys()) {
			if (JSON.parse(key)[1] === ruleId) { this.removedAt.delete(key); }
		}
		for (const key of this.settings.keys()) {
			if (JSON.parse(key)[1] !== ruleId) { continue; }
			this.settingsEpoch.set(key, (this.settingsEpoch.get(key) ?? 0) + 1);
			if (removed) { this.settings.delete(key); this.evidence.delete(key); }
		}
	}

	dispose(): void {
		this.disposed = true;
		this.inputs.clear();
		this.evidence.clear(); this.completedRoutes.clear(); this.bases.clear(); this.skipped.clear(); this.routes.clear();
		this.generation.clear(); this.preservedTargetGeneration.clear(); this.projectEpoch.clear();
		this.active.clear(); this.dirtyFiles.clear();
		this.pendingSources.clear(); this.dirtyKinds.clear(); this.deferred.clear();
		this.inventoryEpoch.clear(); this.settings.clear(); this.settingsEpoch.clear(); this.removedAt.clear();
		this.checkScopes.clear(); this.metadataInventories.clear();
		this.sources.dispose();
	}
}
