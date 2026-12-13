import * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import { sameOrUnder } from '../../../shared/projectLayout';
import { ensureOwnedUri, filePath } from '../sources/project/projectSource';
import { canonicalFileUri, compareText, targetKeyOfPathKey, keyOfPath } from './identity';
import { assertSavedCanonical, persistedVersion } from './sourceVersion';
import type { Dependency } from '../execution/targetSources';
import { bslBatchUriResolver, finalBslVersions, requiresBslVersion, validateBslBatch, type CommitEntry, type CommitResult } from './bslBatch';
import { IssueIndex, type BucketChanges } from './issueIndex';
import { copyScan, summarizeScans } from './scanSummary';
import { gitCoverage, gitErrorKey, isGitError } from './gitCoverage';
import { SourceScope } from './sourceScope';
import { ChangedTargets, gitBranch, type CheckScope } from './checkScope';
import { ResultCoverage, type CoverageRoute } from './resultCoverage';
import type { CodeStyleError, SourceKind, ProjectRef, TargetDescriptor, SourceRef } from '../contracts/targets';
import type { Issue, RuleArea, RuleCategory, Severity, PropertyCoverage } from '../contracts/diagnostics';
import type {
	IssueFilter, IssueQueryResult, PairStatus, ScanResult, StoreChange, PairState, IssueGrouping, IssueTreeBranch,
	IssueTreeFileKey, IssueTreeFileContext, IssueTreeFileSummary,
} from './types';
import type { RuleDefinition } from '../contracts/rule';

export interface CommitTicket {
	readonly runId: string;
	readonly sequence: number;
	readonly projectKey: string;
	readonly project: ProjectRef;
	readonly ruleId: string;
	readonly ruleDefinitionRevision: number;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly target: TargetDescriptor;
	readonly settingsRevision: string;
	readonly settingsGeneration: number;
	readonly sourceVersion: string;
	readonly sourceGeneration: number;
	readonly sourceScopeGeneration: number;
	readonly projectGeneration: number;
	readonly inventoryGeneration?: number;
	readonly dependencies: readonly Dependency[];
	readonly cancellation: vscode.CancellationToken;
}
export interface AffectedPair {
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly ruleId: string;
	readonly targetKey: string;
	readonly targetUri: string;
	readonly sourceKind: SourceKind;
}
type RuleRevisionReader = (ruleId: string) => string | undefined;
interface StoredPair extends PropertyCoverage {
	readonly ticket: CommitTicket;
	readonly issues: readonly Issue[];
	readonly uncheckedIssues?: readonly Issue[];
	readonly uris: PairUris;
	status: PairStatus;
	lastSequence: number;
	stale: boolean;
	error?: CodeStyleError;
}
interface PairUris {
	readonly target: string;
	readonly keys: ReadonlyMap<string, string>;
	readonly indexed: ReadonlySet<string>;
	readonly presentation: ReadonlySet<string>;
}
interface SkippedInput {
	readonly ticket: Pick<CommitTicket, 'projectKey' | 'ruleId' | 'target' | 'sequence' | 'sourceVersion' | 'dependencies'>;
	readonly uris: PairUris;
	stale: boolean;
}
const pairKey = (projectKey: string, ruleId: string, targetKey: string): string =>
	JSON.stringify([projectKey, ruleId, targetKey]);
const configKey = (projectKey: string, ruleId: string): string => JSON.stringify([projectKey, ruleId]);
const gitBranches = (scope: Omit<CheckScope, 'revision'>, enabled: (key: string) => boolean) => scope.git?.repositories
	.filter(repo => repo.sourceKeys.some(enabled)).map(gitBranch) ?? scope.branchKey;
const gitSourceState = (scope: Omit<CheckScope, 'revision'>, key: string): unknown => {
	const source = scope.git?.sources.find(item => item.sourceKey === key);
	return [source, scope.git?.repositories.filter(repo => source?.repositoryKeys.includes(repo.repositoryKey)).map(gitBranch)];
};
const matchesStatus = (status: IssueFilter['status'], stale: boolean): boolean =>
	status === undefined || status === 'all' || stale === (status === 'stale');

function matchesTicket(ticket: CommitTicket, filter: IssueFilter): boolean {
	return (!filter.projectKey || filter.projectKey === ticket.projectKey) &&
		(!filter.sourceKey || filter.sourceKey === ticket.target.sourceKey) &&
		(!filter.targetKey || filter.targetKey === ticket.target.targetKey) &&
		(!filter.ruleId || filter.ruleId === ticket.ruleId) &&
		(!filter.area || filter.area === ticket.area) &&
		(!filter.category || filter.category === ticket.category) &&
		(!filter.severity || filter.severity === ticket.severity);
}

function pairChanged(entry: CommitEntry, previous: StoredPair | undefined, previousSkip: SkippedInput | undefined,
	skipVersion: string | false | undefined): boolean {
	const { status, ticket } = entry;
	if (status === 'skipped') {
		return previousSkip?.stale === true || (previous !== undefined && !previous.stale) ||
			previousSkip?.ticket.sourceVersion !== (skipVersion || undefined) ||
			(previousSkip !== undefined && !isDeepStrictEqual(previousSkip.ticket.dependencies, ticket.dependencies));
	}
	return !previous || previous.stale || previous.status !== status || previous.ticket.sourceVersion !== ticket.sourceVersion ||
		previous.ticket.settingsRevision !== ticket.settingsRevision ||
		!isDeepStrictEqual(previous.ticket.dependencies, ticket.dependencies) || !isDeepStrictEqual(previous.issues, entry.issues) ||
		!isDeepStrictEqual(previous.checkedPropertyKeys, entry.checkedPropertyKeys) ||
		!isDeepStrictEqual(previous.unverifiedPropertyKeys, entry.unverifiedPropertyKeys) || !isDeepStrictEqual(previous.unchecked, entry.unchecked);
}

function copyUnchecked(value: PropertyCoverage['unchecked']): PropertyCoverage['unchecked'] {
	return value?.map(({ code, reason, propertyKeys }) => ({ code, reason, ...(propertyKeys && { propertyKeys: [...propertyKeys] }) }));
}

function preparePairUris(ticket: CommitTicket, issues: readonly Issue[], keyFor: (uri: string) => string): PairUris {
	const rawUris = new Set([ticket.target.uri, ...ticket.dependencies.map(dep => dep.uri)]);
	const presentation = new Set([ticket.target.uri]);
	for (const issue of issues) {
		rawUris.add(issue.location.uri);
		presentation.add(issue.location.uri);
		for (const related of issue.relatedLocations ?? []) { rawUris.add(related.uri); }
	}
	const keys = new Map<string, string>();
	const indexed = new Set<string>();
	for (const raw of rawUris) {
		const key = keyFor(raw);
		keys.set(raw, key);
		indexed.add(key);
	}
	return { target: keys.get(ticket.target.uri)!, keys, indexed, presentation };
}

function presentationUris(pair: StoredPair, previous?: StoredPair): string[] {
	const rawUris = previous ? new Set([...previous.uris.presentation, ...pair.uris.presentation]) : pair.uris.presentation;
	return Array.from(rawUris, raw => previous?.uris.keys.get(raw) ?? pair.uris.keys.get(raw)!);
}

const ticketVersionForUri = ({ ticket, uris }: SkippedInput, uri: string): string | null | undefined =>
	uris.target === uri ? ticket.sourceVersion || undefined :
		ticket.dependencies.find(dep => uris.keys.get(dep.uri) === uri)?.version;

const filterUriKey = (filter: IssueFilter): string | undefined => filter.uri ? canonicalFileUri(filter.uri) : undefined;

const copyIssues = (issues: readonly Issue[]): Issue[] =>
	issues.map((issue) => ({
		...issue,
		propertyFindings: issue.propertyFindings?.map(finding => ({ ...finding })),
		propertyDifferences: issue.propertyDifferences?.map(difference => ({ ...difference })),
		location: { uri: issue.location.uri, range: { start: { ...issue.location.range.start }, end: { ...issue.location.range.end } } },
		relatedLocations: issue.relatedLocations?.map((related) => ({
			uri: related.uri, range: { start: { ...related.range.start }, end: { ...related.range.end } },
		})),
		fix: issue.fix ? { ...issue.fix } : undefined,
	}));

/** The only arbiter of snapshot versions, settings revisions, and pair ordering. */
export class IssueStore implements vscode.Disposable {
	readonly sourceScope = new SourceScope();
	private readonly issueIndex = new IssueIndex();
	private readonly pairs = new Map<string, StoredPair>();
	private readonly removedAt = new Map<string, number>();
	private readonly byUri = new Map<string, Set<string>>();
	private readonly skipped = new Map<string, SkippedInput>();
	private readonly skippedByUri = new Map<string, Set<string>>();
	private readonly generation = new Map<string, number>();
	private readonly preservedTargetGeneration = new Map<string, number>();
	private readonly projectEpoch = new Map<string, number>();
	private readonly checkScopes = new Map<string, CheckScope>();
	private readonly metadataInventories = new Set<readonly TargetDescriptor[]>();
	private readonly inventoryEpoch = new Map<string, number>();
	private readonly settings = new Map<string, string | undefined>();
	private readonly settingsEpoch = new Map<string, number>();
	private readonly emitter = new vscode.EventEmitter<StoreChange>();
	private readonly dependencyChanged = new vscode.EventEmitter<readonly AffectedPair[]>();
	private readonly scans = new Map<string, ScanResult>();
	private readonly coverage = new ResultCoverage();
	private disposed = false;
	private revisionResolver?: (projectKey: string, ruleId: string) => string | undefined;
	private revisionsFor?: (projectKey: string) => RuleRevisionReader;

	constructor(private readonly appliesToTarget?: (ruleId: string, target: TargetDescriptor) => boolean,
		private readonly definitionRevision?: (id: string) => number | undefined,
		private readonly registryRevision?: () => number) {}

	readonly onDidChange = this.emitter.event;
	readonly onDidChangeBeforeCommit = this.dependencyChanged.event;
	setRevisionResolver(resolve: (projectKey: string, ruleId: string) => string | undefined,
		revisionsFor?: (projectKey: string) => RuleRevisionReader): void {
		this.revisionResolver = resolve;
		this.revisionsFor = revisionsFor;
	}
	private currentRevision(projectKey: string, ruleId: string, read?: RuleRevisionReader): string | undefined {
		try { return read ? read(ruleId) : this.revisionResolver?.(projectKey, ruleId); }
		catch { return undefined; }
	}
	fileGeneration(uri: string): number { return this.fileGenerationForKey(canonicalFileUri(uri)); }
	private fileGenerationForKey(key: string): number { return this.generation.get(key) ?? 0; }
	private targetGenerationForKey(key: string): number {
		return this.preservedTargetGeneration.get(key) ?? this.fileGenerationForKey(key);
	}
	projectGeneration(key: string): number { return this.projectEpoch.get(key) ?? 0; }
	resultRevision(key: string): number { return this.coverage.revision(key); }
	confirmCoverageResolution(key: string, generation: number, sequence: number, error?: CodeStyleError): void {
		if (!this.disposed && this.projectGeneration(key) === generation) { this.coverage.confirmResolution(key, sequence, error); }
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
							this.definitionCurrent(rule.id, proof.ruleDefinitionRevision),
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
		if (change === 'deleted') { this.coverage.forgetFiles(projectKey, sourceKey, kind, uri); return; }
		const scope = this.checkScope(projectKey);
		const file = vscode.Uri.parse(uri).fsPath;
		const source = scope.changed?.sourceForFile(file);
		if (scope.mode === 'changes' && (!source || !scope.changed!.allowsFile(source, kind, file))) { return; }
		const gap = error ?? this.fileGap(projectKey, sourceKey, kind, uri, change === 'dirty');
		for (const rule of ruleIds) { this.coverage.blockFile(projectKey, sourceKey, kind, rule, uri, gap); }
	}
	invalidateSourceCoverage(key: string, sourceKeys: readonly string[], kinds?: readonly SourceKind[], error?: CodeStyleError,
		rules?: readonly RuleDefinition[]): void {
		if (!this.disposed && sourceKeys.length) {
			this.coverage.blockSources(key, sourceKeys, kinds, error, rules);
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
			this.ruleGeneration(projectKey, ruleId) !== route.ruleEpoch || !this.definitionCurrent(ruleId, route.ruleDefinitionRevision) ||
			(this.revisionResolver !== undefined && this.currentRevision(projectKey, ruleId) !== route.ruleRevision) ||
			!this.sourceScope.snapshot(projectKey).current(sourceKey, route.sourceGeneration)) { return; }
		if (uri) { uri = canonicalFileUri(uri); }
		const file = uri && filePath(uri);
		if (file) {
			const targetKey = targetKeyOfPathKey({ key: sourceKey }, kind, keyOfPath(file));
			const id = pairKey(projectKey, ruleId, targetKey);
			const pair = this.pairs.get(id);
			if ((pair?.lastSequence ?? 0) > sequence || (this.removedAt.get(id) ?? 0) > sequence ||
				!this.coverage.applyInventory(route, false, targets, error, uri) || error) { return; }
			// A complete partial metadata inventory can confirm that this exact target left the source.
			this.removedAt.set(id, sequence);
			if (this.skipped.has(id)) { this.coverage.touch(projectKey); this.forgetSkip(id); }
			if (pair) {
				const buckets: BucketChanges = new Map();
				this.replacePair(id, buckets, pair);
				this.coverage.touch(projectKey);
				this.fire('remove', buckets, presentationUris(pair), [projectKey], [ruleId]);
			}
			return;
		}
		if (!this.coverage.applyInventory(route, confirmed, targets, error, uri)) { return; }
		if (confirmed && !error && !uri) {
			const removed = this.removeSkipped(({ ticket, uris }) => ticket.projectKey === projectKey && ticket.ruleId === ruleId &&
				ticket.target.sourceKey === sourceKey && ticket.target.sourceKind === kind && ticket.sequence <= sequence && !targets.has(uris.target));
			if (removed) { this.coverage.touch(projectKey); }
		}
	}
	checkScope(key: string): CheckScope { return this.checkScopes.get(key) ?? { mode: 'all', revision: 0 }; }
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
		this.checkScopes.set(key, { ...next, revision: previous.revision + Number(changed) });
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
		this.removeSkipped(({ ticket }) => ticket.projectKey === key &&
			(!!next.error || (next.mode !== 'all' && !next.changed?.allows(ticket.target))));
		this.projectEpoch.set(key, this.projectGeneration(key) + 1);
		this.bumpInventory(key);
		// Previous queued/running scans cannot finish in this generation, nor prove any new coverage.
		for (const [id, scan] of this.scans) {
			if (scan.projectKey === key) { this.scans.delete(id); }
		}
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [id, pair] of this.pairs) {
			if (pair.ticket.projectKey !== key || (!next.error && (next.mode === 'all' ||
				next.changed?.allows(pair.ticket.target)))) { continue; }
			for (const uri of presentationUris(pair)) { uris.add(uri); }
			rules.add(pair.ticket.ruleId);
			this.replacePair(id, buckets, pair);
		}
		this.fire('settings', buckets, uris, [key], rules);
		return true;
	}

	/** A same-branch HEAD update can leave both paths and working files untouched. Stat shared inputs once. */
	async changedVersionUris(key: string, current: () => boolean): Promise<string[]> {
		const expected = new Map<string, Set<string | null>>();
		const remember = (uri: string, version: string | null) => {
			if (version === '') { return; }
			const versions = expected.get(uri) ?? new Set<string | null>();
			versions.add(version);
			expected.set(uri, versions);
		};
		for (const pair of this.pairs.values()) {
			if (pair.ticket.projectKey !== key || pair.stale) { continue; }
			remember(pair.uris.target, pair.ticket.sourceVersion);
			for (const dep of pair.ticket.dependencies) { remember(pair.uris.keys.get(dep.uri)!, dep.version); }
		}
		for (const skipped of this.skipped.values()) {
			if (skipped.ticket.projectKey !== key || skipped.stale) { continue; }
			remember(skipped.uris.target, skipped.ticket.sourceVersion);
			for (const dep of skipped.ticket.dependencies) { remember(skipped.uris.keys.get(dep.uri)!, dep.version); }
		}
		const changed: string[] = [];
		for (const [uri, versions] of expected) {
			if (!current()) { return []; }
			try { if (versions.size === 1 && versions.has(await persistedVersion(uri, true, true))) { continue; } }
			catch { /* Unreadable inputs are treated as changed. */ }
			changed.push(uri);
		}
		return changed;
	}

	watchMetadataTargets(targets: readonly TargetDescriptor[]): vscode.Disposable {
		this.metadataInventories.add(targets);
		return { dispose: () => this.metadataInventories.delete(targets) };
	}

	invalidateMetadataFile(project: ProjectRef, file: string): void {
		if (this.disposed) { return; }
		const changed = new ChangedTargets(project, [{ path: file, exists: true }]);
		const buckets: BucketChanges = new Map();
		const targets = new Set<string>(), uris = new Set<string>(), rules = new Set<string>();
		for (const inventory of this.metadataInventories) {
			for (const target of inventory) {
				if (target.projectKey === project.key && changed.allows(target)) { targets.add(canonicalFileUri(target.uri)); }
			}
		}
		for (const [id, pair] of this.pairs) {
			const target = pair.ticket.target;
			if (target.projectKey !== project.key || target.sourceKind !== 'metadata' || !changed.allows(target)) { continue; }
			targets.add(pair.uris.target);
			if (pair.stale) { continue; }
			this.markStale(id, pair, buckets);
			rules.add(pair.ticket.ruleId);
			for (const uri of presentationUris(pair)) { uris.add(uri); }
		}
		for (const uri of targets) {
			this.preservedTargetGeneration.delete(uri);
			this.generation.set(uri, this.fileGenerationForKey(uri) + 1);
		}
		if (uris.size) { this.fire('invalidate', buckets, uris, [project.key], rules); }
	}
	inventoryRevision(key: string): number { return this.inventoryEpoch.get(key) ?? 0; }
	ruleGeneration(projectKey: string, ruleId: string): number {
		return this.settingsEpoch.get(configKey(projectKey, ruleId)) ?? 0;
	}
	bumpInventory(key: string): void {
		if (!this.disposed) { this.inventoryEpoch.set(key, this.inventoryRevision(key) + 1); }
	}
	tracksUri(uri: string): boolean {
		const key = canonicalFileUri(uri);
		return this.byUri.has(key) || this.skippedByUri.has(key);
	}
	trackedProjects(uri: string): readonly string[] {
		const key = canonicalFileUri(uri);
		return [...new Set([...this.pairsForUriKey(key), ...this.skipsForUri(key)].map(pair => pair.ticket.projectKey))];
	}
	knownSourceVersion(uri: string): string | undefined {
		uri = canonicalFileUri(uri);
		let version: string | undefined, hasCurrent = false;
		for (const id of this.byUri.get(uri) ?? []) {
			const pair = this.pairs.get(id)!;
			if (pair.status === 'skipped' && this.skipped.has(id)) { continue; }
			const expected = ticketVersionForUri(pair, uri);
			if (expected === null) { return undefined; }
			if (!expected) { continue; }
			// A partial scan may have seen a save before the watcher schedules the other pairs.
			if (version && expected !== version) { return undefined; }
			version = expected;
			if (pair.status === 'completed' && !pair.stale) { hasCurrent = true; }
		}
		for (const skipped of this.skipsForUri(uri)) {
			const expected = ticketVersionForUri(skipped, uri);
			if (expected === null) { return undefined; }
			if (!expected) { continue; }
			if (version && expected !== version) { return undefined; }
			version = expected;
			if (!skipped.stale) { hasCurrent = true; }
		}
		return hasCurrent ? version : undefined;
	}

	ticket(input: Omit<CommitTicket, 'sourceGeneration' | 'sourceScopeGeneration' | 'projectGeneration' | 'settingsGeneration' | 'dependencies'>
		& Partial<Pick<CommitTicket, 'sourceScopeGeneration' | 'projectGeneration' | 'settingsGeneration' | 'dependencies'>>): CommitTicket {
		return {
			...input, sourceGeneration: this.targetGenerationForKey(canonicalFileUri(input.target.uri)),
			inventoryGeneration: input.inventoryGeneration ?? this.inventoryRevision(input.projectKey),
			sourceScopeGeneration: input.sourceScopeGeneration ?? this.sourceScope.snapshot(input.projectKey).generation(input.target.sourceKey),
			projectGeneration: input.projectGeneration ?? this.projectGeneration(input.projectKey),
			settingsGeneration: input.settingsGeneration ?? this.ruleGeneration(input.projectKey, input.ruleId),
			dependencies: input.dependencies ?? [],
		};
	}

	setRuleRevisions(projectKey: string, revisions: Readonly<Record<string, string | undefined>>, refreshBadges = true): readonly string[] {
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [ruleId, revision] of Object.entries(revisions)) {
			const key = configKey(projectKey, ruleId);
			const previous = this.settings.get(key);
			// Older runs must not roll back the live configuration revision.
			if (this.revisionResolver && this.currentRevision(projectKey, ruleId) !== revision) { continue; }
			const changed = this.settings.has(key) && previous !== revision;
			this.settings.set(key, revision);
			if (!changed) { continue; }
			this.settingsEpoch.set(key, this.ruleGeneration(projectKey, ruleId) + 1);
			rules.add(ruleId);
		}
		if (rules.size) {
			const changedIds = [...rules];
			for (const [id, pair] of this.pairs) {
				if (pair.ticket.projectKey !== projectKey || pair.stale) { continue; }
				if (rules.has(pair.ticket.ruleId)) {
					this.markStale(id, pair, buckets);
					for (const uri of presentationUris(pair)) { uris.add(uri); }
				} else if (refreshBadges && pair.ticket.target.sourceKind === 'metadata' && !uris.has(pair.uris.target) &&
					changedIds.some(id => this.appliesToTarget?.(id, pair.ticket.target))) {
					// Enabling a rule with no stored pair can invalidate a sibling's green badge.
					uris.add(pair.uris.target);
				}
			}
			this.coverage.removeUnits(projectKey, unit => rules.has(unit.ruleId));
			this.removeSkipped(({ ticket }) => ticket.projectKey === projectKey && rules.has(ticket.ruleId));
			if (uris.size) { this.fire('settings', buckets, uris, [projectKey], rules); }
		}
		return [...rules];
	}

	private isTicketCurrent(ticket: CommitTicket, allowCancelled = false, keyFor = canonicalFileUri, read?: RuleRevisionReader): boolean {
		const scope = this.checkScopes.get(ticket.projectKey);
		const targetUri = keyFor(ticket.target.uri);
		if (this.disposed || (!allowCancelled && ticket.cancellation.isCancellationRequested) ||
			(scope && (scope.error || (scope.mode !== 'all' && !scope.changed?.allows(ticket.target)))) ||
			!this.sourceScope.snapshot(ticket.projectKey).current(ticket.target.sourceKey, ticket.sourceScopeGeneration) ||
			!this.definitionCurrent(ticket.ruleId, ticket.ruleDefinitionRevision) ||
			this.settings.get(configKey(ticket.projectKey, ticket.ruleId)) !== ticket.settingsRevision ||
			this.ruleGeneration(ticket.projectKey, ticket.ruleId) !== ticket.settingsGeneration ||
			(this.revisionResolver !== undefined &&
				this.currentRevision(ticket.projectKey, ticket.ruleId, read) !== ticket.settingsRevision) ||
			this.projectGeneration(ticket.projectKey) !== ticket.projectGeneration ||
			this.targetGenerationForKey(targetUri) !== ticket.sourceGeneration ||
			this.dependenciesChanged(ticket, keyFor)) {
			return false;
		}
		const id = pairKey(ticket.projectKey, ticket.ruleId, ticket.target.targetKey);
		return Math.max(this.pairs.get(id)?.lastSequence ?? 0, this.removedAt.get(id) ?? 0,
			this.coverage.pairSequence(ticket.projectKey, ticket.target.sourceKey, ticket.target.sourceKind, ticket.ruleId, targetUri)) <= ticket.sequence;
	}
	private definitionCurrent(id: string, revision: number | undefined): boolean {
		return !this.definitionRevision || (revision !== undefined && this.definitionRevision(id) === revision);
	}
	private dependenciesChanged(ticket: CommitTicket, keyFor: (uri: string) => string): boolean {
		return ticket.dependencies.some(dep => this.fileGenerationForKey(keyFor(dep.uri)) !== dep.generation ||
			(dep.inventory && ticket.inventoryGeneration !== this.inventoryRevision(ticket.projectKey)));
	}
	/** A metadata dependency can change before its first consumer has entered the reverse index. */
	private retryChangedInput(ticket: CommitTicket, keyFor: (uri: string) => string, appeared = false): false {
		const { projectKey, ruleId, target } = ticket;
		if (target.sourceKind === 'metadata' && (appeared || this.dependenciesChanged(ticket, keyFor)) &&
			this.isTicketCurrent({ ...ticket, dependencies: [] }, false, keyFor)) {
			this.dependencyChanged.fire([{ projectKey, ruleId, sourceKey: target.sourceKey, sourceKind: target.sourceKind,
				targetKey: target.targetKey, targetUri: keyFor(target.uri) }]);
		}
		return false;
	}
	/** Verify files and symlink boundaries inside Store rather than trusting the planner. */
	private async verifyCurrentVersions(ticket: CommitTicket, keyFor: (uri: string) => string, allowDirty = false): Promise<boolean | 'appeared'> {
		if (!ticket.sourceVersion) { return false; }
		const metadata = ticket.target.metadata;
		if (metadata?.targetVersion && metadata.targetVersion !== ticket.sourceVersion) { return false; }
		const verify = async (uri: string, version: string, sourceKey?: string): Promise<boolean> => {
			try {
				await ensureOwnedUri(ticket.project, uri, sourceKey);
				return (await persistedVersion(uri, allowDirty)) === version;
			} catch { return false; }
		};
		if (ticket.project.key !== ticket.projectKey || ticket.target.projectKey !== ticket.projectKey ||
			!(await verify(ticket.target.uri, ticket.sourceVersion, ticket.target.sourceKey))) { return false; }
		if (metadata?.configurationVersion) {
			const uri = keyFor(vscode.Uri.file(metadata.configurationFile).toString());
			const revision = keyFor(ticket.target.uri) === uri ? ticket.sourceVersion :
				ticket.dependencies.find((dep) => keyFor(dep.uri) === uri)?.version;
			if (revision !== metadata.configurationVersion) { return false; }
		}
		for (const dependency of ticket.dependencies) {
			if (dependency.version === null) {
				try {
					assertSavedCanonical(keyFor(dependency.uri));
					await ensureOwnedUri(ticket.project, dependency.uri);
					return 'appeared';
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { return false; }
				}
			} else if (!(await verify(dependency.uri, dependency.version))) { return false; }
		}
		return true;
	}
	private replacePair(key: string, buckets: BucketChanges, previous: StoredPair | undefined, next?: StoredPair): void {
		if (previous) {
			this.issueIndex.remove(key, buckets);
			for (const uri of previous.uris.indexed) {
				const entries = this.byUri.get(uri);
				entries?.delete(key);
				if (entries?.size === 0) { this.byUri.delete(uri); }
			}
		}
		if (next) {
			if (next.status === 'completed' && !next.stale) { this.issueIndex.add(key, next.issues, buckets, next.uris.keys); }
			for (const uri of next.uris.indexed) {
				const entries = this.byUri.get(uri) ?? new Set<string>();
				entries.add(key);
				this.byUri.set(uri, entries);
			}
			this.pairs.set(key, next);
		} else {
			this.pairs.delete(key);
		}
	}
	private markStale(key: string, pair: StoredPair, buckets: BucketChanges): void {
		this.issueIndex.remove(key, buckets);
		pair.stale = true;
		const { projectKey, ruleId, target } = pair.ticket;
		this.coverage.blockFile(projectKey, target.sourceKey, target.sourceKind, ruleId, pair.uris.target,
			this.fileGap(projectKey, target.sourceKey, target.sourceKind, pair.uris.target), true);
	}
	private forgetSkip(id: string): void {
		const previous = this.skipped.get(id);
		if (!previous) { return; }
		for (const uri of previous.uris.indexed) {
			const ids = this.skippedByUri.get(uri)!;
			ids.delete(id);
			if (!ids.size) { this.skippedByUri.delete(uri); }
		}
		this.skipped.delete(id);
	}
	private removeSkipped(test: (skip: SkippedInput) => boolean): boolean {
		let removed = false;
		for (const [key, value] of this.skipped) {
			if (!test(value)) { continue; }
			this.forgetSkip(key);
			removed = true;
		}
		return removed;
	}
	private *skipsForUri(uri: string): Iterable<SkippedInput> {
		for (const id of this.skippedByUri.get(uri) ?? []) { yield this.skipped.get(id)!; }
	}
	private fire(reason: StoreChange['reason'], buckets: BucketChanges, uris: Iterable<string>,
		projects: Iterable<string>, rules: Iterable<string>): void {
		if (this.disposed) { return; }
		try {
			this.emitter.fire({ reason, issueBuckets: [...buckets.values()], uris: [...new Set(uris)],
				projectKeys: [...new Set(projects)], ruleIds: [...new Set(rules)] });
		} catch { /* Subscriber failures cannot roll back commits. */ }
	}
	/** Apply a BSL module synchronously after its last filesystem await. */
	async commitTarget(entries: readonly CommitEntry[]): Promise<CommitResult[]> {
		if (!entries.length) { return []; }
		const keyFor = bslBatchUriResolver();
		const uri = validateBslBatch(entries, keyFor);
		const first = entries[0].ticket;
		const filterCurrent = (batch: readonly CommitEntry[]) => {
			const read = this.revisionsFor?.(first.projectKey);
			return batch.filter(entry => entry.status !== 'cancelled' &&
				(entry.status !== 'completed' || entry.ticket.sourceVersion) && this.isTicketCurrent(entry.ticket, false, keyFor, read));
		};
		const candidates = filterCurrent(entries);
		const versions = await finalBslVersions(uri, candidates.filter(requiresBslVersion), keyFor);
		const current = new Set(filterCurrent(candidates));
		const buckets: BucketChanges = new Map();
		const changedUris = new Set<string>(), changedRules = new Set<string>();
		// A document may have acquired unsaved edits while another stat was pending.
		for (const file of new Set([uri, ...versions.keys()])) {
			try { assertSavedCanonical(file); } catch { versions.set(file, undefined); }
		}
		if (current.size) {
			for (const [file, version] of versions) {
				for (const id of this.byUri.get(file) ?? []) {
					const pair = this.pairs.get(id)!;
					if (pair.stale || pair.ticket.projectKey !== first.projectKey || pair.lastSequence > first.sequence) { continue; }
					const expected = ticketVersionForUri(pair, file);
					if (expected === undefined || expected === version) { continue; }
					this.markStale(id, pair, buckets);
					pair.lastSequence = first.sequence;
					changedRules.add(pair.ticket.ruleId);
					for (const location of presentationUris(pair)) { changedUris.add(location); }
				}
			}
		}
		const checkedMain = candidates.find(requiresBslVersion)?.ticket.sourceVersion;
		const retry: AffectedPair[] = [];
		const results = entries.map(entry => {
			const { ticket, error } = entry;
			let status = entry.status;
			const source = ticket.sourceVersion || checkedMain;
			const staleVersion = versions.has(uri) && (!versions.get(uri) || (source && versions.get(uri) !== source));
			const applied = current.has(entry) && !staleVersion && (!requiresBslVersion(entry) ||
				ticket.dependencies.every(dep => versions.get(keyFor(dep.uri)) === dep.version));
			if (applied) {
				const locations = this.applyEntry(entry, buckets, keyFor);
				for (const location of locations) { changedUris.add(location); }
				if (locations.length) { changedRules.add(ticket.ruleId); }
			} else {
				status = ticket.cancellation.isCancellationRequested || status === 'cancelled' ? 'cancelled' : 'stale';
				// A create event may have run before the first result could be indexed.
				const appeared = ticket.dependencies.some(dep => dep.version === null &&
					(versions.get(keyFor(dep.uri)) || this.fileGenerationForKey(keyFor(dep.uri)) !== dep.generation));
				if ((appeared || ticket.dependencies.some(dep => dep.inventory) && this.dependenciesChanged(ticket, keyFor)) &&
					this.isTicketCurrent({ ...ticket, dependencies: [] }, false, keyFor)) {
					const { projectKey, ruleId, target } = ticket;
					retry.push({ projectKey, ruleId, sourceKey: target.sourceKey, sourceKind: target.sourceKind,
						targetKey: target.targetKey, targetUri: uri });
				}
			}
			return { ruleId: ticket.ruleId, targetKey: ticket.target.targetKey, applied, status,
				issues: applied && status === 'completed' ? entry.issues.length : 0, error: applied || status === 'cancelled' ? error : undefined,
				...(applied && status === 'completed' && entry.unchecked && { unchecked: copyUnchecked(entry.unchecked) }) };
		});
		if (changedRules.size) {
			this.fire('commit', buckets, changedUris, [first.projectKey], changedRules);
		}
		if (retry.length) { this.dependencyChanged.fire(retry); }
		return results;
	}
	/** Update one pair and its indexes without notifying observers. */
	private applyEntry(entry: CommitEntry, buckets: BucketChanges, keyFor = canonicalFileUri): string[] {
		const { ticket, status, checkedPropertyKeys, unverifiedPropertyKeys, unchecked } = entry;
		const key = pairKey(ticket.projectKey, ticket.ruleId, ticket.target.targetKey);
		const previous = this.pairs.get(key);
		const previousSkip = this.skipped.get(key);
		if (status === 'completed' || status === 'skipped') { this.forgetSkip(key); }
		else if (previousSkip && status !== 'cancelled') { previousSkip.stale = true; }
		const skipVersion = status === 'skipped' && (ticket.sourceVersion || ticket.target.sourceVersion || ticket.target.metadata?.targetVersion);
		if (skipVersion) {
			const uris = preparePairUris(ticket, [], keyFor);
			const { projectKey, ruleId, target, sequence, dependencies } = ticket;
			this.skipped.set(key, { ticket: { projectKey, ruleId, target, sequence, dependencies, sourceVersion: skipVersion }, uris, stale: false });
			for (const uri of uris.indexed) {
				const ids = this.skippedByUri.get(uri) ?? new Set<string>();
				ids.add(key);
				this.skippedByUri.set(uri, ids);
			}
		}
		if (status !== 'cancelled') {
			const changed = pairChanged(entry, previous, previousSkip, skipVersion);
			this.coverage.applyPair(ticket.projectKey, ticket.target.sourceKey, ticket.target.sourceKind, ticket.ruleId,
				keyFor(ticket.target.uri), ticket.sequence, changed,
				status === 'completed' || status === 'skipped' ? undefined : { ...this.fileGap(ticket.projectKey,
					ticket.target.sourceKey, ticket.target.sourceKind, keyFor(ticket.target.uri)), ...entry.error });
		} else if (previous?.status === 'completed' && !previous.stale) {
			const { projectKey, target, ruleId } = ticket;
			this.coverage.blockFile(projectKey, target.sourceKey, target.sourceKind, ruleId, previous.uris.target,
				this.fileGap(projectKey, target.sourceKey, target.sourceKind, previous.uris.target), true);
		}
		if (status === 'skipped' && !previous) {
			this.removedAt.set(key, ticket.sequence);
			return [];
		}
		if (status !== 'completed' && previous) {
			this.issueIndex.remove(key, buckets);
			previous.status = status;
			previous.error = entry.error;
			previous.lastSequence = ticket.sequence;
			if (status === 'skipped') { previous.stale = true; }
			return presentationUris(previous);
		}
		const target = { ...ticket.target, metadata: ticket.target.metadata && { ...ticket.target.metadata } };
		const storedTicket = { ...ticket, target, dependencies: ticket.dependencies.map(dep => ({ ...dep })) };
		const issues = copyIssues(entry.issues);
		let uncheckedIssues: readonly Issue[] | undefined;
		if (previous && unchecked?.length) {
			const confirmed = new Set(issues.map(issue => issue.id));
			const all = unchecked.some(reason => reason.propertyKeys === undefined);
			const keys = new Set(unchecked.flatMap(reason => reason.propertyKeys ?? []));
			uncheckedIssues = [...previous.issues, ...(previous.uncheckedIssues ?? [])].filter(issue => !confirmed.has(issue.id) &&
				(all || (issue.anchor !== undefined && keys.has(issue.anchor)) ||
					issue.propertyFindings?.some(finding => keys.has(finding.propertyKey)) ||
					issue.propertyDifferences?.some(finding => keys.has(finding.propertyKey))));
		}
		const next: StoredPair = { ticket: storedTicket, issues, uris: preparePairUris(storedTicket, [...issues, ...(uncheckedIssues ?? [])], keyFor),
			...(uncheckedIssues?.length && { uncheckedIssues }),
			checkedPropertyKeys: checkedPropertyKeys && [...checkedPropertyKeys],
			unverifiedPropertyKeys: unverifiedPropertyKeys && [...unverifiedPropertyKeys], status, error: entry.error,
			...(unchecked && { unchecked: copyUnchecked(unchecked) }),
			lastSequence: ticket.sequence, stale: false };
		this.replacePair(key, buckets, previous, next);
		this.removedAt.delete(key);
		return presentationUris(next, previous);
	}
	async commit(ticket: CommitTicket, issues: readonly Issue[], checkedPropertyKeys?: readonly string[],
		unverifiedPropertyKeys?: readonly string[], unchecked?: PropertyCoverage['unchecked']): Promise<boolean> {
		const keyFor = bslBatchUriResolver();
		if (!this.isTicketCurrent(ticket, false, keyFor)) { return this.retryChangedInput(ticket, keyFor); }
		const verified = await this.verifyCurrentVersions(ticket, keyFor);
		if (verified !== true || !this.isTicketCurrent(ticket, false, keyFor)) {
			return this.retryChangedInput(ticket, keyFor, verified === 'appeared');
		}
		const buckets: BucketChanges = new Map();
		const uris = this.applyEntry({ ticket, issues, checkedPropertyKeys, unverifiedPropertyKeys, unchecked, status: 'completed' }, buckets, keyFor);
		this.fire('commit', buckets, uris, [ticket.projectKey], [ticket.ruleId]);
		return true;
	}
	fail(ticket: CommitTicket, status: PairStatus, error?: CodeStyleError): boolean {
		if (!this.isTicketCurrent(ticket, status === 'cancelled')) { return false; }
		const key = pairKey(ticket.projectKey, ticket.ruleId, ticket.target.targetKey);
		const previous = this.pairs.has(key);
		const buckets: BucketChanges = new Map();
		const uris = this.applyEntry({ ticket, status, error, issues: [] }, buckets);
		if (previous) { this.fire('invalidate', buckets, uris, [ticket.projectKey], [ticket.ruleId]); }
		return true;
	}
	/** A previously applicable rule can become inapplicable without a successful check. */
	async deactivatePair(ticket: CommitTicket): Promise<boolean> {
		const keyFor = bslBatchUriResolver();
		if (!this.isTicketCurrent(ticket, false, keyFor)) { return this.retryChangedInput(ticket, keyFor); }
		let versionTicket = ticket;
		const descriptorOnly = !ticket.sourceVersion;
		const metadata = ticket.target.metadata;
		if (descriptorOnly && metadata?.targetVersion && metadata.configurationVersion) {
			const uri = vscode.Uri.file(metadata.configurationFile).toString();
			versionTicket = { ...ticket, sourceVersion: metadata.targetVersion,
				dependencies: [{ uri, version: metadata.configurationVersion, generation: this.fileGenerationForKey(keyFor(uri)) }] };
		}
		if (versionTicket.sourceVersion) {
			const verified = await this.verifyCurrentVersions(versionTicket, keyFor, descriptorOnly);
			if (verified !== true || !this.isTicketCurrent(versionTicket, false, keyFor)) {
				return this.retryChangedInput(versionTicket, keyFor, verified === 'appeared');
			}
		}
		const buckets: BucketChanges = new Map();
		const uris = this.applyEntry({ ticket: versionTicket, status: 'skipped', issues: [] }, buckets, keyFor);
		if (uris.length) { this.fire('invalidate', buckets, uris, [ticket.projectKey], [ticket.ruleId]); }
		return true;
	}
	/** Return affected target/rule pairs so the coordinator can reschedule dependencies. */
	invalidateUri(uri: string, dependenciesOnly = false): readonly AffectedPair[] {
		if (this.disposed) { return []; }
		return this.invalidateUriKey(canonicalFileUri(uri), dependenciesOnly);
	}
	private invalidateUriKey(uri: string, dependenciesOnly = false, removingTarget = false): readonly AffectedPair[] {
		// A delayed watcher from an old source generation cannot invalidate a newly enabled target.
		if (dependenciesOnly) { this.preservedTargetGeneration.set(uri, this.targetGenerationForKey(uri)); }
		else { this.preservedTargetGeneration.delete(uri); }
		this.generation.set(uri, this.fileGenerationForKey(uri) + 1);
		return this.invalidateIndexed(uri, removingTarget ? 'remove' : dependenciesOnly ? 'dependencies' : 'file');
	}
	/** A descriptor changed while the source entry file itself stayed intact. */
	invalidateInventory(rootUri: string): readonly AffectedPair[] {
		return this.invalidateIndexed(canonicalFileUri(rootUri), 'inventory');
	}
	private invalidateIndexed(uri: string, mode: 'file' | 'remove' | 'dependencies' | 'inventory'): readonly AffectedPair[] {
		const removingTarget = mode === 'remove', dependenciesOnly = mode === 'dependencies', inventoryOnly = mode === 'inventory';
		const usesInventory = ({ ticket, uris }: SkippedInput) =>
			ticket.dependencies.some(dep => dep.inventory && uris.keys.get(dep.uri) === uri);
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), projects = new Set<string>(), rules = new Set<string>();
		const affected = new Map<string, AffectedPair>();
		for (const key of this.byUri.get(uri) ?? []) {
			const pair = this.pairs.get(key);
			if (!pair || (inventoryOnly && !usesInventory(pair)) ||
				(dependenciesOnly && (pair.uris.target === uri || ticketVersionForUri(pair, uri) === undefined))) { continue; }
			affected.set(key, {
				projectKey: pair.ticket.projectKey, sourceKey: pair.ticket.target.sourceKey, ruleId: pair.ticket.ruleId,
				targetKey: pair.ticket.target.targetKey, targetUri: pair.uris.target,
				sourceKind: pair.ticket.target.sourceKind,
			});
			if (pair.stale || (removingTarget && pair.uris.target === uri)) { continue; }
			this.markStale(key, pair, buckets);
			projects.add(pair.ticket.projectKey);
			rules.add(pair.ticket.ruleId);
			for (const targetUri of presentationUris(pair)) { uris.add(targetUri); }
		}
		for (const skipped of [...this.skipsForUri(uri)]) {
			const { ticket, uris } = skipped;
			if ((inventoryOnly && !usesInventory(skipped)) || (dependenciesOnly && uris.target === uri)) { continue; }
			const { projectKey, target, ruleId } = ticket;
			const { sourceKey, sourceKind, targetKey } = target;
			const id = pairKey(projectKey, ruleId, targetKey);
			affected.set(id, { projectKey, sourceKey, sourceKind, ruleId, targetKey, targetUri: uris.target });
			if (removingTarget && uris.target === uri) {
				this.forgetSkip(id);
				this.coverage.forgetFiles(projectKey, sourceKey, sourceKind, uri);
			} else {
				skipped.stale = true;
				this.coverage.blockFile(projectKey, sourceKey, sourceKind, ruleId, uris.target,
					this.fileGap(projectKey, sourceKey, sourceKind, uris.target), true);
			}
		}
		if (!inventoryOnly || affected.size) { this.fire('invalidate', buckets, uris, projects, rules); }
		return [...affected.values()];
	}
	removeUri(uri: string): readonly AffectedPair[] {
		return this.removeUriKey(canonicalFileUri(uri));
	}
	private removeUriKey(uri: string): readonly AffectedPair[] {
		if (this.disposed) { return []; }
		const affected = this.invalidateUriKey(uri, false, true);
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), projects = new Set<string>(), rules = new Set<string>();
		for (const key of [...(this.byUri.get(uri) ?? [])]) {
			const pair = this.pairs.get(key);
			if (!pair || pair.uris.target !== uri) { continue; }
			for (const targetUri of presentationUris(pair)) { uris.add(targetUri); }
			projects.add(pair.ticket.projectKey);
			rules.add(pair.ticket.ruleId);
			this.coverage.forgetFiles(pair.ticket.projectKey, pair.ticket.target.sourceKey, pair.ticket.target.sourceKind, uri);
			this.replacePair(key, buckets, pair);
		}
		this.fire('remove', buckets, uris, projects, rules);
		return affected.filter((pair) => pair.targetUri !== uri);
	}
	/** Confirmed directory removal: remove descendant targets and invalidate dependent pairs. */
	removeDirectory(directoryUri: string): readonly AffectedPair[] | undefined {
		const directory = vscode.Uri.parse(canonicalFileUri(directoryUri)).fsPath;
		// Snapshot matches before removeUriKey notifies subscribers that may change both indexes.
		const matches: string[] = [];
		for (const uri of this.byUri.keys()) {
			if (sameOrUnder(vscode.Uri.parse(uri).fsPath, directory)) { matches.push(uri); }
		}
		for (const uri of this.skippedByUri.keys()) {
			if (!this.byUri.has(uri) && sameOrUnder(vscode.Uri.parse(uri).fsPath, directory)) { matches.push(uri); }
		}
		if (!matches.length) { return undefined; }
		const affected = new Map<string, AffectedPair>();
		for (const uri of matches) {
			for (const pair of this.removeUriKey(uri)) {
				affected.set(pairKey(pair.projectKey, pair.ruleId, pair.targetKey), pair);
			}
		}
		return [...affected.values()];
	}

	invalidateProject(key: string, inventoryChanged = true): void {
		this.invalidateLayout(key, () => false, inventoryChanged);
	}
	invalidateLayout(key: string, owns: (target: TargetDescriptor, dependencyUris: readonly string[]) => boolean,
		inventoryChanged = true, sourceKeys?: readonly string[]): void {
		if (this.disposed) { return; }
		this.projectEpoch.set(key, this.projectGeneration(key) + 1);
		this.coverage.blockUnits(key, unit => !sourceKeys || sourceKeys.includes(unit.sourceKey));
		this.removeSkipped(({ ticket }) => ticket.projectKey === key && !owns(ticket.target, ticket.dependencies.map(dependency => dependency.uri)));
		if (inventoryChanged) { this.bumpInventory(key); }
		for (const [id, scan] of this.scans) {
			if (scan.projectKey === key) {
				this.scans.set(id, { ...scan, inventoryCurrent: false, complete: false, status: 'stale' });
			}
		}
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [id, pair] of this.pairs) {
			if (pair.ticket.projectKey !== key || pair.stale ||
				owns(pair.ticket.target, pair.ticket.dependencies.map((dependency) => dependency.uri))) { continue; }
			this.markStale(id, pair, buckets);
			rules.add(pair.ticket.ruleId);
			for (const uri of presentationUris(pair)) { uris.add(uri); }
		}
		this.fire('invalidate', buckets, uris, [key], rules);
	}
	removeProject(key: string): void {
		if (this.disposed) { return; }
		this.invalidateProject(key);
		this.coverage.removeProject(key);
		this.checkScopes.delete(key);
		this.sourceScope.removeProject(key);
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [id, pair] of this.pairs) {
			if (pair.ticket.projectKey !== key) { continue; }
			for (const uri of presentationUris(pair)) { uris.add(uri); }
			rules.add(pair.ticket.ruleId);
			this.replacePair(id, buckets, pair);
		}
		for (const item of this.settings.keys()) {
			if (JSON.parse(item)[0] === key) { this.settings.delete(item); this.settingsEpoch.delete(item); }
		}
		for (const [id, scan] of this.scans) {
			if (scan.projectKey === key) { this.scans.delete(id); }
		}
		for (const id of this.removedAt.keys()) {
			if (JSON.parse(id)[0] === key) { this.removedAt.delete(id); }
		}
		this.fire('remove', buckets, uris, [key], rules);
	}
	removeSources(projectKey: string, sourceKeys?: readonly string[]): void {
		const selected = sourceKeys && new Set(sourceKeys);
		if (this.disposed || selected?.size === 0) { return; }
		this.coverage.removeUnits(projectKey, unit => !selected || selected.has(unit.sourceKey));
		this.removeSkipped(({ ticket }) => ticket.projectKey === projectKey && (!selected || selected.has(ticket.target.sourceKey)));
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [id, pair] of this.pairs) {
			if (pair.ticket.projectKey !== projectKey || (selected && !selected.has(pair.ticket.target.sourceKey))) { continue; }
			for (const uri of presentationUris(pair)) { uris.add(uri); }
			rules.add(pair.ticket.ruleId);
			this.replacePair(id, buckets, pair);
		}
		if (rules.size) { this.fire('settings', buckets, uris, [projectKey], rules); }
	}
	removeRule(ruleId: string, removed: boolean): void {
		this.coverage.removeRule(ruleId);
		this.removeSkipped(({ ticket }) => ticket.ruleId === ruleId);
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), projects = new Set<string>();
		for (const [id, pair] of this.pairs) {
			if (pair.ticket.ruleId !== ruleId) { continue; }
			projects.add(pair.ticket.projectKey);
			for (const uri of presentationUris(pair)) { uris.add(uri); }
			this.replacePair(id, buckets, pair);
		}
		for (const key of this.removedAt.keys()) {
			if (JSON.parse(key)[1] === ruleId) { this.removedAt.delete(key); }
		}
		if (removed) {
			for (const key of this.settings.keys()) {
				if (JSON.parse(key)[1] === ruleId) { this.settings.delete(key); this.settingsEpoch.delete(key); }
			}
		}
		if (projects.size) { this.fire('remove', buckets, uris, projects, [ruleId]); }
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
		const buckets: BucketChanges = new Map();
		const uris = new Set<string>(), rules = new Set<string>();
		for (const [key, pair] of this.pairs) {
			if (pair.ticket.projectKey !== input.projectKey ||
				!input.ruleIds.includes(pair.ticket.ruleId) ||
				!this.definitionCurrent(pair.ticket.ruleId, input.ruleDefinitionRevisions?.[pair.ticket.ruleId]) ||
				(input.ruleEpochs && input.ruleEpochs[pair.ticket.ruleId] !==
					this.ruleGeneration(input.projectKey, pair.ticket.ruleId)) ||
				!input.kinds.includes(pair.ticket.target.sourceKind) ||
				(sources && !sources.has(pair.ticket.target.sourceKey)) ||
				input.applicablePairs.has(key) || pair.lastSequence > input.sequence) { continue; }
			this.replacePair(key, buckets, pair);
			this.removedAt.set(key, input.sequence);
			rules.add(pair.ticket.ruleId);
			for (const uri of presentationUris(pair)) { uris.add(uri); }
		}
		if (rules.size) {
			this.coverage.touch(input.projectKey);
			this.fire('remove', buckets, uris, [input.projectKey], rules);
		}
		return true;
	}
	static pairId(projectKey: string, ruleId: string, targetKey: string): string {
		return pairKey(projectKey, ruleId, targetKey);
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
		const current = (id: string) => !registryChanged || this.definitionCurrent(id, scan.ruleDefinitionRevisions?.[id]);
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
		this.scans.set(scan.runId, copyScan(scan));
		if (this.scans.size > 100) {
			for (const [id, item] of this.scans) {
				if (item.status !== 'queued' && item.status !== 'running') { this.scans.delete(id); break; }
			}
		}
		return true;
	}
	private *pairsForUriKey(uri?: string): Iterable<StoredPair> {
		if (!uri) { yield* this.pairs.values(); return; }
		for (const id of this.byUri.get(uri) ?? []) {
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
			const snapshot = pair.ticket.project;
			if (project && project !== snapshot &&
				(!isDeepStrictEqual(project.layout, snapshot.layout) || !isDeepStrictEqual(project.excludedRoots, snapshot.excludedRoots))) { return file; }
			project ??= snapshot;
			if (primaryUri !== file.uri) { locationUri ??= primaryUri; }
			if (pair.uris.target !== file.uri) { continue; }
			const { uri, sourceKey, sourceRoot, format, objectType, name } = pair.ticket.target;
			if (target && (target.sourceKey !== sourceKey || target.format !== format ||
				(target.sourceRoot !== sourceRoot && keyOfPath(target.sourceRoot) !== keyOfPath(sourceRoot)) ||
				(target.objectType !== undefined && objectType !== undefined && target.objectType !== objectType) ||
				(target.name !== undefined && name !== undefined && target.name !== name))) { return file; }
			target = { uri, sourceKey, sourceRoot, format, objectType: objectType ?? target?.objectType, name: name ?? target?.name };
		}
		return project ? { ...file, context: { project, ...(locationUri && { uri: locationUri }), ...(target && { target }) } } : file;
	}
	getIssueTreeIssues(key: IssueTreeFileKey): Issue[] { return copyIssues(this.issueIndex.issues(key)); }
	getIssues(filter: IssueFilter = {}): readonly Issue[] {
		return this.issuesForFilter(filter, filterUriKey(filter));
	}
	private issuesForFilter(filter: IssueFilter, uri: string | undefined): readonly Issue[] {
		const found: Issue[] = [];
		for (const pair of this.pairsForUriKey(uri)) {
			if (filter.status === 'current' && pair.status !== 'completed') { continue; }
			if (filter.status !== 'all' && filter.status !== 'stale' && pair.stale) { continue; }
			if (!matchesTicket(pair.ticket, filter)) { continue; }
			const current = filter.status !== 'stale' || pair.stale ? pair.issues : [];
			const retained = filter.status === 'all' || filter.status === 'stale' ? pair.uncheckedIssues : undefined;
			for (const issue of retained?.length ? [...current, ...retained] : current) {
				if ((uri && pair.uris.keys.get(issue.location.uri) !== uri) ||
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
		const target = this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.ticket.target;
		return target && { ...target, metadata: target.metadata && { ...target.metadata } };
	}
	getPairStates(filter: IssueFilter = {}): readonly PairState[] {
		return this.pairStatesForFilter(filter, filterUriKey(filter));
	}
	private pairStatesForFilter(filter: IssueFilter, uri: string | undefined): readonly PairState[] {
		return [...this.pairsForUriKey(uri)].filter((pair) =>
			matchesTicket(pair.ticket, filter) && matchesStatus(filter.status, pair.stale)
		).map((pair) => ({
			projectKey: pair.ticket.projectKey, ruleId: pair.ticket.ruleId,
			targetKey: pair.ticket.target.targetKey, sourceKey: pair.ticket.target.sourceKey,
			area: pair.ticket.area, category: pair.ticket.category, severity: pair.ticket.severity,
			status: pair.status, stale: pair.stale,
			uri: pair.uris.target,
			sourceVersion: pair.ticket.sourceVersion,
			checkedPropertyKeys: pair.status === 'completed' && !pair.stale && pair.checkedPropertyKeys ? [...pair.checkedPropertyKeys] : undefined,
			unverifiedPropertyKeys: pair.status === 'completed' && !pair.stale && pair.unverifiedPropertyKeys ? [...pair.unverifiedPropertyKeys] : undefined,
			...(pair.status === 'completed' && !pair.stale && pair.unchecked && { unchecked: copyUnchecked(pair.unchecked) }),
			error: pair.error ? { ...pair.error } : undefined,
		})).sort((a, b) => compareText(a.projectKey, b.projectKey) ||
			compareText(a.targetKey, b.targetKey) || compareText(a.ruleId, b.ruleId));
	}
	query(filter: IssueFilter = {}): IssueQueryResult {
		const uri = filterUriKey(filter);
		const scopedStates = this.pairStatesForFilter({ ...filter, status: 'all' }, uri);
		const scans = Array.from(this.scans.values(), scan => this.currentScan(scan));
		const failures = new Map<string, CodeStyleError>();
		const gitErrors = new Map<string, { errors: CodeStyleError[]; keys: Set<string> }>();
		for (const [key, scope] of this.checkScopes) {
			if (scope.error) { failures.set(key, scope.error); }
			if (filter.projectKey && key !== filter.projectKey) { continue; }
			const current = scope.git?.errors;
			if (!current?.length) { continue; }
			const snapshot = this.sourceScope.snapshot(key);
			const { errors } = gitCoverage(scope, sourceKey => snapshot.enabled(sourceKey), undefined, filter, current);
			if (errors.length) { gitErrors.set(key, { errors, keys: new Set(errors.map(gitErrorKey)) }); }
		}
		const selector = filter.sourceKey ?? filter.targetKey;
		let uriOwner: string | undefined;
		if (uri && failures.size) {
			const file = vscode.Uri.parse(uri).fsPath;
			const projects = new Set([...this.checkScopes.keys(), ...scopedStates.map(pair => pair.projectKey),
				...scans.map(scan => scan.projectKey)]);
			for (const key of projects) {
				if ((!uriOwner || key.length > uriOwner.length) && sameOrUnder(file, key)) { uriOwner = key; }
			}
		}
		const includesScope = (key: string) => (!filter.projectKey || filter.projectKey === key) &&
			(!selector || selector.startsWith(key + '|')) && (!uri || uriOwner === key);
		const history = failures.size ? scans.filter(scan => !failures.has(scan.projectKey) || includesScope(scan.projectKey)) : scans;
		const summary = summarizeScans(history, scopedStates, filter, uri, {
			inventory: (key) => this.inventoryRevision(key),
			sourceKind: pair => this.pairs.get(pairKey(pair.projectKey, pair.ruleId, pair.targetKey))?.ticket.target.sourceKind,
			currentSkip: (projectKey, ruleId, targetKey) => this.skipped.get(pairKey(projectKey, ruleId, targetKey))?.stale === false,
			registryCurrent: scan => !this.registryRevision || scan.registryRevision === this.registryRevision(),
			gitErrorMatches: (error, scan) => gitErrors.get(scan.projectKey)?.keys.has(gitErrorKey(error)) ?? false,
			coversGitSource: (scan, sourceKey) => scan.checkMode === 'changes' &&
				this.sourceScope.snapshot(scan.projectKey).enabled(sourceKey) &&
				(this.checkScope(scan.projectKey).git?.sources.some(source => source.sourceKey === sourceKey) ?? false),
			ruleCurrent: (scan, id) => {
				if (scan.ruleEpochs?.[id] !== this.ruleGeneration(scan.projectKey, id)) { return false; }
				const revision = scan.ruleRevisions?.[id];
				return revision === undefined || !this.revisionResolver || this.currentRevision(scan.projectKey, id) === revision;
			},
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
			![...this.checkScopes].some(([key, scope]) => scope.gitPending &&
				(!filter.projectKey || filter.projectKey === key) && (!selector || selector.startsWith(key + '|')) &&
				(!uri || sameOrUnder(vscode.Uri.parse(uri).fsPath, key))),
			issues: this.issuesForFilter(filter, uri), pairStates };
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.sourceScope.dispose();
		this.issueIndex.clear(); this.pairs.clear(); this.byUri.clear(); this.generation.clear(); this.preservedTargetGeneration.clear(); this.projectEpoch.clear();
		this.inventoryEpoch.clear(); this.settings.clear(); this.settingsEpoch.clear(); this.removedAt.clear();
		this.checkScopes.clear();
		this.metadataInventories.clear();
		this.coverage.clear();
		this.skipped.clear(); this.skippedByUri.clear();
		this.scans.clear(); this.emitter.dispose(); this.dependencyChanged.dispose();
	}
}
