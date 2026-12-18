import { TargetInputs } from '../sources/freshness/inputs';
import type { RetryInput } from '../core/store/contracts';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { WorkerPool } from '../workers/workerPool';
import { createWeakCache } from '../cache/cache';
import { compareText } from '../core/stableIdentity';
import { freezeSnapshot } from '../core/sourceVersion';
import { SourceDataError, sourceError } from '../core/sourceError';
import { errorStatus, runTarget } from './targetRunner';
import { createConfigurationCache, TargetSources } from './targetSources';
import type { Dependency, ListProjection } from '../contracts/inputs';
import type { ExecuteTarget, RequestSource, RuleBinding, RuleRef, TargetData, WorkerPair } from '../core/requests/targetData';
import type { CodeStyleError, ProjectRef, TargetDescriptor } from '../contracts/targets';
import type { EffectiveRuleSettings, RuleDefinition } from '../contracts/rule';
import type { Issue, PropertyCoverage } from '../contracts/diagnostics';
import type { PairStatus } from '../core/types';
import type { SourceProvider } from '../contracts/sourceProvider';
export { createConfigurationCache, type ConfigurationCache } from './targetSources';

const log = logger.scope('code-style');
export interface EnginePair extends PropertyCoverage {
	readonly ruleId: string;
	readonly target: TargetDescriptor;
	readonly status: PairStatus;
	readonly issues: readonly Issue[];
	readonly sourceVersion: string;
	readonly dependencies: readonly Dependency[];
	readonly retryInputs?: readonly RetryInput[];
	readonly projections?: readonly ListProjection[];
	readonly error?: CodeStyleError;
}
export interface EngineTargetResult {
	readonly pairs: readonly EnginePair[];
	readonly sourceVersion: string;
}
export interface WorkerExecution {
	readonly runId: string;
	readonly bindings: ReadonlyMap<string, RuleBinding>;
	readonly pool: WorkerPool;
	readonly operationId?: number;
	readonly describedBsl?: boolean;
	dispatch<T>(token: vscode.CancellationToken, execute: () => Promise<T>): Promise<T>;
	onHostExecution?(): void;
}

function linkCancellation(token: vscode.CancellationToken, selected: ReadonlyMap<string, RuleDefinition>,
	cancellationForRule: (ruleId: string) => vscode.CancellationToken) {
	const target = new vscode.CancellationTokenSource();
	const refresh = () => {
		if (token.isCancellationRequested || [...selected.keys()].every(id => cancellationForRule(id).isCancellationRequested)) {
			target.cancel();
		}
	};
	const subscriptions = [...new Set([token, ...[...selected.keys()].map(cancellationForRule)])]
		.map(t => t.onCancellationRequested(refresh));
	refresh();
	const targetToken = target.token;
	return {
		token: targetToken,
		// Worker flag tokens already include target cancellation. Host rules expose the same contract.
		hostToken(id: string, single: boolean): vscode.CancellationToken {
			const ruleToken = cancellationForRule(id);
			if (single || targetToken.isCancellationRequested) { return targetToken; }
			if (ruleToken.isCancellationRequested) { return ruleToken; }
			const linked = new vscode.CancellationTokenSource();
			subscriptions.push(linked, targetToken.onCancellationRequested(() => linked.cancel()),
				ruleToken.onCancellationRequested(() => linked.cancel()));
			return linked.token;
		},
		dispose() {
			for (const sub of subscriptions) { sub.dispose(); }
			target.dispose();
		},
	};
}

/** Checks descriptors and prepares source data before asking for a computation slot. */
export class CodeStyleEngine {
	private readonly ruleProjects = createWeakCache((project: ProjectRef) => freezeSnapshot(structuredClone(project)));

	async checkTarget(
		project: ProjectRef, target: TargetDescriptor, provider: SourceProvider,
		rules: readonly RuleDefinition[], settings: Readonly<Record<string, EffectiveRuleSettings>>,
		token: vscode.CancellationToken, context: TargetInputs | ((uri: string) => number),
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token,
		configurations = createConfigurationCache(), runtime?: WorkerExecution
	): Promise<EngineTargetResult> {
		const pairs: EnginePair[] = [];
		const selected = new Map<string, RuleDefinition>();
		const descriptor = freezeSnapshot({ ...target, metadata: target.metadata && { ...target.metadata } });
		let sourceVersion = '';
		const failure = (ruleId: string, error: SourceDataError, version = sourceVersion): EnginePair => ({
			ruleId, target, status: errorStatus(error.code), issues: [], sourceVersion: version, dependencies: [],
			error: { code: error.code, message: error.message, projectKey: project.key, targetKey: target.targetKey, ruleId },
		});
		const cancelled = () => new SourceDataError('cancelled', 'Операция отменена.');
		const candidates = rules.filter(rule => rule.sourceKinds.includes(target.sourceKind) && settings[rule.id]?.enabled)
			.sort((a, b) => compareText(a.id, b.id));
		const facts = typeof context === 'function' ? new TargetInputs(project, target, context) : context;
		try { facts.initialFacts(); }
		catch (error) {
			for (const { id } of candidates) {
				pairs.push(failure(id, token.isCancellationRequested || cancellationForRule(id).isCancellationRequested
					? cancelled() : sourceError(error)));
			}
			return { pairs, sourceVersion };
		}
		for (const rule of candidates) {
			const id = rule.id;
			try {
				if (token.isCancellationRequested || cancellationForRule(id).isCancellationRequested) { throw cancelled(); }
				if (runtime?.bindings.get(id)?.kind === 'module' && !isWorkspaceTrusted()) {
					throw new SourceDataError('workspaceTrustRequired', WORKSPACE_TRUST_REQUIRED);
				}
				if (rule.supportsTarget?.(descriptor) === false) {
					pairs.push({ ruleId: id, target, status: 'skipped', issues: [], sourceVersion: '', dependencies: [] });
				} else {
					selected.set(id, rule);
				}
			} catch (error) { pairs.push(failure(id, sourceError(error, 'supportsTargetFailed'), '')); }
		}
		const keepActive = (id: string): boolean => {
			if (!cancellationForRule(id).isCancellationRequested) { return true; }
			pairs.push(failure(id, cancelled()));
			selected.delete(id);
			return false;
		};
		for (const id of selected.keys()) { keepActive(id); }
		if (!selected.size) { return { pairs, sourceVersion: '' }; }

		const cancellation = linkCancellation(token, selected, cancellationForRule);
		const targetToken = cancellation.token;
		try {
			if (targetToken.isCancellationRequested) { throw cancelled(); }
			const sources = new TargetSources(project, target, provider, facts, configurations);
			sourceVersion = await sources.initialVersion();
			const refs = [...selected.keys()].map(id => {
				const binding = runtime?.bindings.get(id) ?? { kind: 'host' as const, id, definitionRevision: 0 };
				return { ...binding, settings: settings[id] };
			});
			const plan = runtime && target.sourceKind === 'bsl' && refs.every(ref => ref.kind !== 'host')
				? provider.prepareWorkerBslRead?.(project, target) : undefined;
			const inputs = new Set([...selected.values()].flatMap(rule => rule.prefetch ?? []));
			if (plan) { inputs.delete('target'); }
			const prefetched = plan && !inputs.size ? {} : await sources.prefetch(inputs, targetToken, token);
			if (targetToken.isCancellationRequested) { throw cancelled(); }
			const data = (): TargetData => ({ project: this.ruleProjects.getOrCompute(project), target: descriptor,
				targetUri: sources.targetUri, sourceVersion, prefetched });
			const source: RequestSource = (id, request) => sources.request(request, targetToken, token, id);
			const ready = refs.filter(ref => keepActive(ref.id));
			let executed: readonly WorkerPair[];
			if (runtime && ready.every((ref): ref is RuleRef & { settings: EffectiveRuleSettings } => ref.kind !== 'host')) {
				const result = await runtime.dispatch(targetToken, () => {
					if (targetToken.isCancellationRequested) { throw cancelled(); }
					const active = ready.filter(ref => keepActive(ref.id));
					if (!active.length) { throw cancelled(); }
					const accepted = runtime.describedBsl && facts.sources.descriptors.get(target);
					if (runtime.operationId !== undefined && plan && accepted && accepted.file === plan.fsPath && candidates.every(rule =>
						!rule.supportsTarget && !rule.prefetch?.includes('configuration') && runtime.bindings.get(rule.id)?.kind !== 'host')) {
						sources.markWorkerBslInput();
						return runtime.pool.submit({ project, runId: runtime.runId, target, sourceVersion, rules: active,
							targetUri: sources.targetUri, bslInput: plan }, targetToken, cancellationForRule, source, runtime.operationId);
					}
					const workerRules: ExecuteTarget['rules'] = plan ? active.map(ref =>
						selected.get(ref.id)?.prefetch?.includes('target') ? { ...ref, prefetchBslTarget: true } : ref) : active;
					const bslInput = plan && sources.issueWorkerBslInput(plan,
						workerRules.some(ref => ref.prefetchBslTarget));
					return runtime.pool.execute({ ...data(), runId: runtime.runId, rules: workerRules, bslInput }, targetToken, cancellationForRule, source, runtime.operationId);
				});
				sources.acceptWorkerBslRead(result.bslRead);
				executed = result.pairs;
				if (runtime.pool.dispatcher && executed.length !== selected.size) {
					const executedIds = new Set(executed.map(pair => pair.ruleId));
					for (const id of selected.keys()) { if (!executedIds.has(id)) { keepActive(id); } }
				}
			} else {
				runtime?.onHostExecution?.();
				executed = await runTarget(data(), ready, ref => selected.get(ref.id)!, targetToken,
					id => cancellation.hostToken(id, ready.length === 1), source);
			}
			for (const pair of executed) {
				try {
					if (targetToken.isCancellationRequested || cancellationForRule(pair.ruleId).isCancellationRequested) { throw cancelled(); }
					const projections: ListProjection[] = [];
					const dependencies = pair.status === 'completed' || pair.status === 'skipped'
						? await sources.dependencies(pair, projections) : [];
					if (targetToken.isCancellationRequested || cancellationForRule(pair.ruleId).isCancellationRequested) { throw cancelled(); }
					if (pair.error) { log.error(pair.ruleId + ': ' + (pair.errorStack ?? pair.error.message)); }
					pairs.push({ ruleId: pair.ruleId, target, status: pair.status, issues: pair.issues, sourceVersion, dependencies, ...(projections.length && { projections }),
						checkedPropertyKeys: pair.checkedPropertyKeys, unverifiedPropertyKeys: pair.unverifiedPropertyKeys,
						unchecked: pair.unchecked, error: pair.error,
						retryInputs: pair.error?.code === 'staleSource' || pair.error?.code === 'dirtySource'
							? sources.retryInputs(pair) : undefined });
				} catch (error) { pairs.push(failure(pair.ruleId, sourceError(error))); }
			}
		} catch (error) {
			const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'workerFailed';
			const resolved = sourceError(error, code);
			log.error(resolved.stack ?? resolved.message);
			for (const id of selected.keys()) {
				const pair = failure(id, targetToken.isCancellationRequested || cancellationForRule(id).isCancellationRequested ? cancelled() : resolved);
				const uri = facts.configuration;
				const generation = uri && facts.generation(uri);
				pairs.push(pair.status === 'stale' && uri && uri !== facts.targetUri && typeof generation === 'number'
					? { ...pair, retryInputs: [{ uri, generation }] } : pair);
			}
		} finally {
			cancellation.dispose();
		}
		return { pairs, sourceVersion };
	}
}
