import { canonicalFileUri } from '../identity';
import { gitErrorKey, isGitError } from '../gitCoverage';
import type { CodeStyleError, SourceKind } from '../../contracts/targets';
import type { IssueFilter, IssueQueryResult, PairState, RuleSummary, ScanResult } from '../types';

type States = IssueQueryResult['pairStates'];
type SelectionState=Pick<PairState,'projectKey'|'targetKey'|'ruleId'|'sourceKey'|'uri'>;
interface ScanContext {
	inventory(projectKey: string): number;
	registryCurrent(scan: ScanResult): boolean;
	ruleCurrent(scan: ScanResult, ruleId: string): boolean;
	sourceKind(pair: SelectionState): SourceKind | undefined;
	currentSkip(projectKey: string, ruleId: string, targetKey: string): boolean;
	gitErrorMatches?(error: CodeStyleError, scan: ScanResult): boolean;
	coversGitSource?(scan: ScanResult, sourceKey: string): boolean;
}
interface Selection {
	filter: IssueFilter;
	targetKeys: ReadonlySet<string>;
	uri?: string;
	byTarget: boolean;
	byRule: boolean;
	hasDirectTarget: boolean;
	directKinds: ReadonlyMap<string, SourceKind | undefined>;
	targetSources: ReadonlyMap<string, ReadonlySet<string>>;
}

function matchesRule(filter: IssueFilter, rule: RuleSummary): boolean {
	return (!filter.ruleId || rule.id === filter.ruleId) &&
		(!filter.area || rule.area === filter.area) &&
		(!filter.category || rule.category === filter.category) &&
		(!filter.severity || rule.severity === filter.severity);
}
function sameUri(file: string, normalized: string): boolean {
	try { return canonicalFileUri(file) === normalized; } catch { return false; }
}
function includesDirectTarget(scan: ScanResult, selection: Selection): boolean {
	const { targetKeys, uri } = selection;
	const { targetKeys: requested, files, pairs } = scan.requested;
	if (requested?.some((key) => targetKeys.has(key))) { return true; }
	if (!files?.length) { return false; }
	if (uri) { return files.some((file) => sameUri(file, uri)); }
	// In a mixed request the matching pair may come from an explicit rule-target selector.
	return !pairs?.length && scan.actualTargets.some((target) => targetKeys.has(target));
}
function intersects(scan: ScanResult, selection: Selection, revisions: ScanContext): boolean {
	const { filter, targetKeys } = selection, scope = scan.requested;
	if (filter.projectKey && scan.projectKey !== filter.projectKey) { return false; }
	if (filter.sourceKey && ((scope.sourceKeys && !scope.sourceKeys.includes(filter.sourceKey)) ||
		(scan.inventorySources && !scan.inventorySources.includes(filter.sourceKey) &&
			!(scope.mode === 'full' && revisions.coversGitSource?.(scan, filter.sourceKey))))) { return false; }
	if (scope.mode === 'partial' && scope.pairs?.length && !scope.files?.length && !scope.targetKeys?.length &&
		!scope.pairs.some((pair) => (!filter.ruleId || pair.ruleId === filter.ruleId) &&
			(!selection.byTarget || targetKeys.has(pair.targetKey)))) { return false; }
	if (filter.ruleId && scope.ruleIds && !scope.ruleIds.includes(filter.ruleId) &&
		!scope.pairs?.some((pair) => pair.ruleId === filter.ruleId)) { return false; }
	if (selection.byRule && scan.selectedRules && !scan.selectedRules.some((rule) => matchesRule(filter, rule)) &&
		!scan.errors.some((error) => filter.ruleId && error.ruleId === filter.ruleId)) { return false; }
	if (!selection.byTarget || includesDirectTarget(scan, selection)) { return true; }
	if (scope.mode === 'full' && (!selection.hasDirectTarget || selection.directKinds.has(scan.projectKey))) { return true; }
	return Boolean(scope.pairs?.some((pair) => targetKeys.has(pair.targetKey))) ||
		scan.actualTargets.some((target) => targetKeys.has(target));
}
/** A scan can overlap a query for state display without covering every rule and target it asks about. */
function covers(scan: ScanResult, selection: Selection): boolean {
	const { filter, targetKeys } = selection, scope = scan.requested;
	if (scan.checkMode === 'changes' && selection.byTarget &&
		((selection.uri && !selection.hasDirectTarget) || !scan.actualTargets.some(key => targetKeys.has(key)))) { return false; }
	if (scope.sourceKeys && !filter.sourceKey) {
		const sources = selection.targetSources.get(scan.projectKey);
		const covered = scan.inventorySources ?? scope.sourceKeys;
		if (!sources?.size || [...sources].some(source => !covered.includes(source))) { return false; }
	}
	if (selection.byTarget && scan.inventorySources && !scan.inventorySources.length) { return false; }
	if (scope.sourceKinds && !(selection.byTarget && scan.allTargetKinds)) {
		const rule = scan.selectedRules?.find((item) => item.id === filter.ruleId);
		if (!rule || !rule.sourceKinds.every((kind) => scope.sourceKinds!.includes(kind))) { return false; }
	}
	const directRules = !scope.ruleIds || Boolean(filter.ruleId && scope.ruleIds.includes(filter.ruleId));
	if (scope.mode === 'full') { return directRules; }
	if (!selection.byTarget) { return false; }
	if (directRules && includesDirectTarget(scan, selection)) { return true; }
	return Boolean(filter.ruleId && scope.pairs?.some((pair) => pair.ruleId === filter.ruleId && targetKeys.has(pair.targetKey)));
}
function matchesError(error: CodeStyleError, scan: ScanResult, selection: Selection, revisions: ScanContext): boolean {
	if (isGitError(error)) { return revisions.gitErrorMatches?.(error, scan) ?? true; }
	const { filter } = selection;
	if (filter.sourceKey && error.sourceKey && error.sourceKey !== filter.sourceKey) { return false; }
	if (selection.byTarget && error.targetKey && selection.targetKeys.size &&
		!selection.targetKeys.has(error.targetKey)) { return false; }
	const directKind = selection.directKinds.get(scan.projectKey);
	if (directKind && error.sourceKind && error.sourceKind !== directKind) { return false; }
	if (filter.ruleId && error.ruleId) { return filter.ruleId === error.ruleId; }
	if (!selection.byRule || !scan.selectedRules || (!error.ruleId && !error.sourceKind)) { return true; }
	return scan.selectedRules.some((rule) => matchesRule(filter, rule) &&
		(!error.ruleId || error.ruleId === rule.id) && (!error.sourceKind || rule.sourceKinds.includes(error.sourceKind)));
}
function completeFor(scan: ScanResult, selection: Selection, states: States, revisions: ScanContext): boolean {
	if (scan.status === 'cancelled' || scan.status === 'stale' || !revisions.registryCurrent(scan)) { return false; }
	if (scan.requested.mode === 'full' && scan.inventoryEpoch !== undefined &&
		revisions.inventory(scan.projectKey) !== scan.inventoryEpoch) { return false; }
	if (scan.errors.some(error => isGitError(error) && matchesError(error, scan, selection, revisions))) { return false; }
	const rules = scan.selectedRules?.filter((rule) => matchesRule(selection.filter, rule)) ?? [];
	let ids = Object.keys(scan.ruleEpochs ?? {});
	if (selection.byRule && rules.length) { ids = rules.map((rule) => rule.id); }
	else if (selection.filter.ruleId) { ids = [selection.filter.ruleId]; }
	if (ids.some((id) => !revisions.ruleCurrent(scan, id))) { return false; }
	if (selection.byTarget && (scan.requested.mode === 'full' || scan.inventorySources !== undefined) &&
		!states.some((state) => state.projectKey === scan.projectKey) &&
		!scan.actualTargets.some((target) => selection.targetKeys.has(target))) { return false; }
	if (scan.complete) { return true; }
	const narrowedGitScope = scan.errors.some(isGitError) &&
		(selection.byTarget || Boolean(selection.filter.sourceKey)) &&
		!scan.errors.some(error => matchesError(error, scan, selection, revisions));
	if (narrowedGitScope && scan.inventoryTargetCount === 0 && scan.status === 'partial') { return true; }
	// Incomplete neighboring rule/kind scopes do not invalidate successful selected rules.
	if (!rules.length || !scan.inventoryCurrent) { return false; }
	const directKind = selection.directKinds.get(scan.projectKey);
	const incompleteFacts = scan.status === 'partial' && !scan.errors.length && scan.pairs.some(pair => pair.unchecked?.length) &&
		scan.pairs.every(pair => pair.status === 'completed' || pair.status === 'skipped');
	if (directKind) {
		if (!scan.sourceCompleteness?.[directKind]) { return false; }
	} else if ((!selection.byRule && !narrowedGitScope && !incompleteFacts) ||
		!rules.every((rule) => rule.sourceKinds.every((kind) => scan.sourceCompleteness?.[kind]))) {
		return false;
	}
	const ruleIds = new Set(rules.map(rule => rule.id));
	const relevant = scan.pairs.filter((pair) => ruleIds.has(pair.ruleId) &&
		(!selection.filter.sourceKey || pair.sourceKey === selection.filter.sourceKey) &&
		(!selection.byTarget || selection.targetKeys.has(pair.targetKey)));
	const pairKey = (pair: { ruleId: string; targetKey: string }) => JSON.stringify([pair.ruleId, pair.targetKey]);
	const confirmed = incompleteFacts ? new Set(states.filter(state => state.projectKey === scan.projectKey &&
		state.status === 'completed' && !state.stale && !state.unchecked?.length).map(pairKey)) : undefined;
	return (!directKind || relevant.length > 0) && relevant.every((pair) =>
		(pair.status === 'completed' || pair.status === 'skipped') && (!pair.unchecked?.length || incompleteFacts &&
			(confirmed?.has(pairKey(pair)) || revisions.currentSkip(scan.projectKey, pair.ruleId, pair.targetKey))));
}
const order = (scan: ScanResult) => Number(scan.runId.split('-').at(-1)) || 0;
const live = (scan: ScanResult) => scan.status === 'queued' || scan.status === 'running';

export function copyScanPair(pair: ScanResult['pairs'][number]): ScanResult['pairs'][number] {
		const { error, ...fields } = pair;
		// Keep JSON semantics for optional or nested fields if PairResult grows.
		if (error === undefined && pair.sourceKey !== undefined && Object.values(fields).every(value =>
			typeof value === 'string' || (Number.isFinite(value) && !Object.is(value, -0)))) { return fields; }
		return JSON.parse(JSON.stringify(pair)) as typeof pair;

}
export function copyScan(scan: ScanResult): ScanResult {
	const header = JSON.parse(JSON.stringify({ ...scan, actualTargets: [], pairs: [] })) as ScanResult;
	return { ...header, actualTargets: scan.actualTargets.slice(), pairs: scan.pairs.map(copyScanPair) };
}

export function selectScans(history:Iterable<ScanResult>,states:readonly SelectionState[],filter:IssueFilter,uri:string|undefined,revisions:ScanContext){
	const byTarget = Boolean(filter.targetKey || uri);
	const directKinds = new Map<string, SourceKind | undefined>();
	const targetSources = new Map<string, Set<string>>();
	const directProjects = new Set<string>();
	if (byTarget) {
		for (const state of states) {
			const kind = revisions.sourceKind(state);
			const project = state.projectKey;
			const sources = targetSources.get(project) ?? new Set<string>();
			sources.add(state.sourceKey);
			targetSources.set(project, sources);
			if (kind && (!uri || uri === state.uri)) { directProjects.add(project); }
			directKinds.set(project, directKinds.has(project) && directKinds.get(project) !== kind ? undefined : kind);
		}
		// Narrow to one kind only when the project has a direct target and every associated pair agrees.
		for (const project of directKinds.keys()) {
			if (!directProjects.has(project)) { directKinds.set(project, undefined); }
		}
	}
	const selection: Selection = { filter, uri, byTarget, directKinds, targetSources, hasDirectTarget: directProjects.size > 0,
		targetKeys: new Set(filter.targetKey ? [filter.targetKey] : states.map((pair) => pair.targetKey)),
		byRule: Boolean(filter.ruleId || filter.area || filter.category || filter.severity) };
	const recent = [...history].filter((scan) => intersects(scan, selection, revisions)).sort((a, b) => order(b) - order(a));
	const latest = new Map<string, ScanResult>(), covering = new Map<string, ScanResult>();
	for (const scan of recent) {
		if (!latest.has(scan.projectKey)) { latest.set(scan.projectKey, scan); }
		if (!covering.has(scan.projectKey) && covers(scan, selection)) { covering.set(scan.projectKey, scan); }
	}
	const scans = recent.filter((scan) => live(scan) || scan === latest.get(scan.projectKey) || scan === covering.get(scan.projectKey));
	return {selection,scans,latest,covering};
}
export function summarizeScans(history: Iterable<ScanResult>, states: States, filter: IssueFilter, uri: string | undefined, revisions: ScanContext, copy = true):
	Pick<IssueQueryResult, 'scans' | 'errors' | 'complete'> {
	const {selection,scans,latest,covering}=selectScans(history,states,filter,uri,revisions);
	const seenGit = new Set<string>();
	const errors = [...states.flatMap((state) => state.error ? [state.error] : []),
		...scans.flatMap((scan) => scan.errors.filter((error) => matchesError(error, scan, selection, revisions)))]
		.filter(error => {
			if (!isGitError(error)) { return true; }
			const key = gitErrorKey(error);
			if (seenGit.has(key)) { return false; }
			seenGit.add(key);
			return true;
		});
	const projects = new Set([...latest.keys(), ...states.map((state) => state.projectKey)]);
	const complete = projects.size > 0 && !errors.length && !scans.some(live) &&
		!states.some((state) => state.status !== 'skipped' && (state.stale || state.status !== 'completed' || state.unchecked?.length)) &&
		[...projects].every((key) => {
			const scan = covering.get(key);
			return scan !== undefined && completeFor(scan, selection, states, revisions);
		});
	return { scans: copy?scans.map(copyScan):scans, errors, complete };
}
