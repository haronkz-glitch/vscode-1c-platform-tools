import type { IssueStore } from '../issueStore';
import { pairKey, type CommitResult } from './contracts';
import { canonicalFileUri, compareText } from '../identity';
import { fileUri } from '../../sources/project/sourcePaths';
import type { CodeStyleError, SourceKind, TargetDescriptor } from '../../contracts/targets';
import type { PairResult, ScanResult } from '../types';

export function scanOutcome(pairs: readonly PairResult[], errors: readonly CodeStyleError[], facts: {
	cancelled: boolean; enumerateComplete: boolean; inventoryCurrent: boolean; missing: number;
	gitStatus?: 'partial' | 'error'; unsupported: boolean; inventoryCount: number; checkedTargets: number;
}): Pick<ScanResult, 'status' | 'complete'> {
	const { cancelled, enumerateComplete, inventoryCurrent, missing, gitStatus, unsupported, inventoryCount, checkedTargets } = facts;
	const pairSuccessful = pairs.every((pair) => (pair.status === 'completed' || pair.status === 'skipped') && !pair.unchecked?.length);
	const allSkipped = pairs.every((pair) => pair.status === 'skipped');
	const finished = !cancelled && enumerateComplete && inventoryCurrent && missing === 0 &&
		errors.length === 0 && pairSuccessful;
	const staleOnly = !cancelled &&
		(!inventoryCurrent || pairs.some((pair) => pair.status === 'stale')) &&
		pairs.every((pair) => pair.status === 'stale' || pair.status === 'skipped') &&
		errors.every((error) => ['staleInventory', 'staleSource', 'dirtySource', 'staleSettings'].includes(error.code));
	let status: ScanResult['status'];
	if (cancelled) { status = 'cancelled'; }
	else if (staleOnly) { status = 'stale'; }
	else if (gitStatus) { status = gitStatus; }
	else if (unsupported && inventoryCount === 0) { status = 'unsupported'; }
	else if (!pairs.length && errors.length && errors.every(error => error.sourceKind === 'form' && error.code === 'unsupportedSource')) {
		status = 'unsupported';
	}
	else if (missing > 0 && checkedTargets === 0) { status = 'unsupported'; }
	else if (finished && allSkipped) { status = 'noApplicableRules'; }
	else if (pairs.some((pair) => pair.status === 'unsupported') &&
		pairs.every((pair) => pair.status === 'unsupported' || pair.status === 'skipped')) {
		status = 'unsupported';
	}
	else if (finished) { status = 'completed'; }
	else if (pairs.length && pairs.every((pair) => pair.status === 'cancelled' || pair.status === 'skipped')) {
		status = 'cancelled';
	}
	else if (checkedTargets > 0) { status = 'partial'; }
	else if (pairs.some((pair) => pair.status === 'stale')) { status = 'stale'; }
	else { status = 'error'; }
	return { status, complete: finished };
}

export interface Totals {
	pairs: PairResult[];
	errors: CodeStyleError[];
	checkedTargets: Set<string>;
	issues: number;
}

export function collect(store: Pick<IssueStore, 'currentBslResult'>, target: LedgerTarget, results: readonly CommitResult[],
	applicable: Set<string>, rejected: Map<string, Set<string>>, totals: Totals, sequence: number, batched: boolean) {
	const { pairs, errors, checkedTargets } = totals;
	const key = target.projectKey;
	for (const result of results) {
		const id = pairKey(key, result.ruleId, target.targetKey);
		const { applied, ...pair } = batched ? store.currentBslResult(id, sequence, result) : result;
		pairs.push({ ...pair, sourceKey: target.sourceKey });
		if (target.sourceKind === 'bsl' || pair.status !== 'skipped') { applicable.add(id); }
		if (applied && pair.status === 'completed') {
			checkedTargets.add(target.targetKey);
			totals.issues += pair.issues;
		}
		if (!applied && pair.status !== 'cancelled') {
			const files = rejected.get(pair.ruleId) ?? new Set<string>();
			files.add(canonicalFileUri(target.uri));
			rejected.set(pair.ruleId, files);
		}
		if (pair.error) { errors.push({ ...pair.error, sourceKey: target.sourceKey, sourceKind: target.sourceKind }); }
	}
}

export interface CoverageInput {
	key: string; kind: SourceKind; projectEpoch: number; inventoryEpoch: number; observedAt: number; sequence: number;
	ruleEpochs: Record<string, number>; ruleRevisions: Record<string, string>; ruleDefinitionRevisions: Readonly<Record<string, number>>;
	selected: NonNullable<ScanResult['selectedRules']>; cancelled: Set<string>; generations: Record<string, number>;
	sourceKeys: readonly string[]; targets: readonly Pick<TargetDescriptor, 'sourceKey' | 'uri'>[];
	coverageSelectors?: Map<string, Map<string, Set<string> | undefined>>;
	failures: readonly CodeStyleError[]; paths: Map<string, string | undefined>;
	full: boolean; inventoryComplete: boolean; reconciled: boolean;
}

export function applyCoverage(store: Pick<IssueStore, 'applyCoverageInventory' | 'sourceScope'>,
	input: CoverageInput, rejected: Map<string, Set<string>>) {
	const { key, kind, projectEpoch, inventoryEpoch, observedAt, sequence, ruleEpochs, ruleRevisions, ruleDefinitionRevisions,
		selected, cancelled, generations, sourceKeys, targets, coverageSelectors, failures, paths, full, inventoryComplete, reconciled } = input;
	const bySource = new Map<string, Pick<TargetDescriptor, 'sourceKey' | 'uri'>[]>();
	for (const target of targets) {
		const group = bySource.get(target.sourceKey) ?? [];
		group.push(target);
		bySource.set(target.sourceKey, group);
	}
	for (const sourceKey of sourceKeys) {
		if (!store.sourceScope.snapshot(key).current(sourceKey, generations[sourceKey])) { continue; }
		const sourceTargets = bySource.get(sourceKey) ?? [];
		const files = new Set(sourceTargets.map(target => canonicalFileUri(target.uri)));
		const selectors = coverageSelectors?.get(sourceKey);
		for (const rule of selected) {
			if (!rule.sourceKinds.includes(kind) || cancelled.has(rule.id)) { continue; }
			const coverage = { projectKey: key, projectGeneration: projectEpoch, inventoryGeneration: inventoryEpoch,
				sourceGeneration: generations[sourceKey], sourceKey, kind, ruleId: rule.id,
				ruleEpoch: ruleEpochs[rule.id], ruleDefinitionRevision: ruleDefinitionRevisions[rule.id],
				ruleRevision: ruleRevisions[rule.id], sequence, observedAt };
			const applicable = failures.filter(error => (!error.sourceKey || error.sourceKey === sourceKey) && (!error.ruleId || error.ruleId === rule.id));
			for (const uri of rejected.get(rule.id) ?? []) {
				if (files.has(uri)) { store.applyCoverageInventory(coverage, false, files,
					{ code: 'staleSource', projectKey: key, sourceKey, sourceKind: kind, message: 'Версия цели изменилась во время проверки.' }, uri); }
			}
			if (full) {
				let unlocated: CodeStyleError | undefined;
				for (const failure of applicable) {
					const file = failure.targetKey ? paths.get(failure.targetKey) : failure.path;
					const error = { ...failure, sourceKey, sourceKind: kind };
					if (file) { store.applyCoverageInventory(coverage, false, files, error, fileUri(file)); }
					else { unlocated ??= error; }
				}
				store.applyCoverageInventory(coverage, inventoryComplete && reconciled, files, unlocated);
				continue;
			}
			for (const [uri, ruleIds] of selectors ?? []) {
				if (ruleIds && !ruleIds.has(rule.id)) { continue; }
				const failure = applicable.find(error => {
					const file = error.targetKey ? paths.get(error.targetKey) : error.path;
					return !file || canonicalFileUri(fileUri(file)) === uri;
				});
				if (failure || ((kind === 'metadata' || kind === 'form') && inventoryComplete && !files.has(uri))) {
					store.applyCoverageInventory(coverage, false, files, failure &&
						{ ...failure, sourceKey, sourceKind: kind }, uri);
				}
			}
		}
	}
}

type LedgerTarget = Pick<TargetDescriptor, 'projectKey' | 'sourceKey' | 'sourceKind' | 'targetKey' | 'uri'>;
export type ScanLedger = Map<string, { target: LedgerTarget; results: CommitResult[]; sequence: number }>;
export interface ScanFence {
	scan: Omit<ScanResult, 'issues' | 'actualTargets' | 'status' | 'complete'>;
	outcome: Omit<Parameters<typeof scanOutcome>[2], 'checkedTargets'>;
	included: Set<string>;
	retain: Map<string, string | undefined>;
	coverage: CoverageInput[];
	reconcile: Omit<Parameters<IssueStore['reconcileFull']>[0], 'applicablePairs'>[];
}

export function finishScan(store: IssueStore, ledger: ScanLedger, fence: ScanFence) {
	const { scan, outcome, included, retain, coverage, reconcile } = fence;
	const totals: Totals = { errors: [...scan.errors], pairs: [...scan.pairs], checkedTargets: new Set(), issues: 0 };
	const applicable = new Set<string>(), rejected = new Map<string, Set<string>>();
	for (const [targetKey, { target, results, sequence }] of ledger) {
		if (retain.has(targetKey)) {
			for (const { error } of results) {
				if (error) { totals.errors.push({ ...error, sourceKey: retain.get(targetKey), sourceKind: target.sourceKind }); }
			}
		} else if (included.has(targetKey)) {
			collect(store, target, results, applicable, rejected, totals, sequence, target.sourceKind === 'bsl');
		}
	}
	const heldCurrent = store.collectReused(scan.projectKey, scan.runId, applicable, rejected, totals);
	let inventoryCurrent = outcome.inventoryCurrent && heldCurrent;
	for (const input of heldCurrent ? reconcile : []) {
		if (!store.reconcileFull({ ...input, applicablePairs: applicable })) { inventoryCurrent = false; }
	}
	for (const input of coverage) { applyCoverage(store, heldCurrent ? input : { ...input, reconciled: false }, rejected); }
	const { pairs, errors, checkedTargets, issues } = totals;
	pairs.sort((a, b) => compareText(a.targetKey, b.targetKey) || compareText(a.ruleId, b.ruleId));
	const status = scanOutcome(pairs, errors, { ...outcome, inventoryCurrent, checkedTargets: checkedTargets.size });
	return store.currentScan({ ...scan, ...status, inventoryCurrent, actualTargets: [...new Set(pairs.map(pair => pair.targetKey))],
		pairs, errors, issues });
}
