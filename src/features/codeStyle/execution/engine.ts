import { DataOperation } from '../workers/dataOperation';
import { dataRequest, type Prepared, type Ref } from '../workers/dataProtocol';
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
		const client = runtime?.operationId !== undefined ? runtime.pool.data : undefined;
		const direct = client && target.sourceKind === 'metadata';
		for (const rule of candidates) {
			const id = rule.id;
			try {
				if (token.isCancellationRequested || cancellationForRule(id).isCancellationRequested) { throw cancelled(); }
				if (runtime?.bindings.get(id)?.kind === 'module' && !isWorkspaceTrusted()) {
					throw new SourceDataError('workspaceTrustRequired', WORKSPACE_TRUST_REQUIRED);
				}
				const binding = runtime?.bindings.get(id);
				if (!(direct && binding && binding.kind !== 'host') && rule.supportsTarget?.(descriptor) === false) {
					pairs.push({ ruleId: id, target, status: 'skipped', issues: [], sourceVersion: '', dependencies: [] });
				} else {
					selected.set(id, rule);
				}
			} catch (error) { pairs.push(failure(id, sourceError(error, 'supportsTargetFailed'), '')); }
		}
		let operation: DataOperation | undefined;
		const stalePair = (id: string) => {
			const retryInputs = operation?.staleInputs(id);
			if (!retryInputs) { return false; }
			pairs.push({ ...failure(id, new SourceDataError('staleSource', 'Вход изменился после подготовки.')), retryInputs });
			selected.delete(id);
			return true;
		};
		const keepActive = (id: string): boolean => {
			if (stalePair(id)) { return false; }
			if (!cancellationForRule(id).isCancellationRequested) { return true; }
			pairs.push(failure(id, cancelled()));
			selected.delete(id);
			return false;
		};
		for (const id of selected.keys()) { keepActive(id); }
		if (!selected.size) { return { pairs, sourceVersion: '' }; }

		const cancellation = linkCancellation(token, selected, cancellationForRule);
		const targetToken = cancellation.token;
		let prepared: Prepared | undefined;
		try {
			if (targetToken.isCancellationRequested) { throw cancelled(); }
			const sources = new TargetSources(project, target, provider, facts, configurations);
			let refs = [...selected.keys()].map(id => {
				const binding = runtime?.bindings.get(id) ?? { kind: 'host' as const, id, definitionRevision: 0 };
				return { ...binding, settings: settings[id] };
			});
			if (client && runtime) {
				operation = new DataOperation(client, project, target, runtime.operationId!, runtime.runId, facts,
					refs.map(({ id, definitionRevision, settings }) => ({ id, definitionRevision, settingsRevision: settings.revision })),
					targetToken, cancellationForRule);
			}
			if (operation && direct) {
				prepared = await operation.prepare(refs.filter((ref): ref is Ref => ref.kind !== 'host'),
					refs.filter(ref => ref.kind === 'host').map(ref => ref.id));
				for (const { id, error } of prepared.excluded) {
					pairs.push(error ? failure(id, new SourceDataError(error.code, error.message)) :
						{ ruleId: id, target, status: 'skipped', issues: [], sourceVersion: '', dependencies: [] });
					selected.delete(id);
				}
				refs = refs.filter(ref => selected.has(ref.id) && keepActive(ref.id));
				if (!refs.length) { return { pairs: pairs.sort((a, b) => compareText(a.ruleId, b.ruleId)), sourceVersion }; }
			}
			sourceVersion = prepared && !prepared.host ? prepared.sourceVersion : await sources.initialVersion();
			const plan = runtime && target.sourceKind === 'bsl' && refs.every(ref => ref.kind !== 'host')
				? provider.prepareWorkerBslRead?.(project, target) : undefined;
			const inputs = new Set([...selected.values()].flatMap(rule => rule.prefetch ?? []));
			if (plan) { inputs.delete('target'); }
			const prefetched = prepared && !prepared.host || plan && !inputs.size ? {} :
				await sources.prefetch(inputs, targetToken, token, prepared?.host ? request => operation!.request(refs[0].id, request) : undefined);
			if (targetToken.isCancellationRequested) { throw cancelled(); }
			const data = (): TargetData => ({ project: this.ruleProjects.getOrCompute(project), target: descriptor,
				targetUri: sources.targetUri, sourceVersion, prefetched });
			const source: RequestSource = (id, request) => operation && dataRequest(target.sourceKind, request)
				? operation.request(id, request) : sources.request(request, targetToken, token, id);
			const ready = refs.filter(ref => keepActive(ref.id));
			let executed: readonly WorkerPair[];
			if (runtime && !prepared?.host && ready.every((ref): ref is RuleRef & { settings: EffectiveRuleSettings } => ref.kind !== 'host')) {
				const result = await runtime.dispatch(targetToken, () => {
					if (targetToken.isCancellationRequested) { throw cancelled(); }
					const active = ready.filter(ref => keepActive(ref.id));
					if (!active.length) { throw cancelled(); }
					if (prepared) {
						return runtime.pool.submit({ project, runId: runtime.runId, target, sourceVersion, rules: active,
							targetUri: sources.targetUri }, targetToken, cancellationForRule, source, runtime.operationId, undefined, operation);
					}
					const accepted = runtime.describedBsl && facts.sources.descriptors.get(target);
					if (runtime.operationId !== undefined && plan && accepted && accepted.file === plan.fsPath && candidates.every(rule =>
						!rule.supportsTarget && !rule.prefetch?.includes('configuration') && runtime.bindings.get(rule.id)?.kind !== 'host')) {
						sources.markWorkerBslInput();
						return runtime.pool.submit({ project, runId: runtime.runId, target, sourceVersion, rules: active,
							targetUri: sources.targetUri, bslInput: plan }, targetToken, cancellationForRule, source, runtime.operationId, undefined, operation);
					}
					const workerRules: ExecuteTarget['rules'] = plan ? active.map(ref =>
						selected.get(ref.id)?.prefetch?.includes('target') ? { ...ref, prefetchBslTarget: true } : ref) : active;
					const bslInput = plan && sources.issueWorkerBslInput(plan,
						workerRules.some(ref => ref.prefetchBslTarget));
					return runtime.pool.execute({ ...data(), runId: runtime.runId, rules: workerRules, bslInput }, targetToken, cancellationForRule, source, runtime.operationId, operation);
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
				await operation?.finishHost(executed);
			}
			for (const pair of executed) {
				if (stalePair(pair.ruleId)) { continue; }
				try {
					if (targetToken.isCancellationRequested || cancellationForRule(pair.ruleId).isCancellationRequested) { throw cancelled(); }
					const projections: ListProjection[] = [];
					const dependencies: Dependency[] = [];
					const local = operation?.localPair(pair, projections, dependencies) ?? pair;
					if (pair.status === 'completed' || pair.status === 'skipped') {
						for (const item of await sources.dependencies(local, projections, !!operation)) {
							const index = operation ? dependencies.findIndex(dep => dep.uri === item.uri) : -1;
							if (index < 0) { dependencies.push(item); continue; }
							const previous = dependencies[index];
							const usages = new Map([...previous.usages ?? [], ...item.usages ?? []].map(use => [JSON.stringify(use), use]));
							if (!previous.usages?.length || !item.usages?.length) {
								const unknown = { reason: 'all' } as const;
								usages.set(JSON.stringify(unknown), unknown);
							}
							dependencies[index] = { ...previous, ...item, usages: [...usages.values()] };
						}
						if (operation) { dependencies.sort((a, b) => compareText(a.uri, b.uri)); }
					}
					if (targetToken.isCancellationRequested || cancellationForRule(pair.ruleId).isCancellationRequested) { throw cancelled(); }
					if (pair.error) { log.error(pair.ruleId + ': ' + (pair.errorStack ?? pair.error.message)); }
					pairs.push({ ruleId: pair.ruleId, target, status: pair.status, issues: pair.issues, sourceVersion, dependencies, ...(projections.length && { projections }),
						checkedPropertyKeys: pair.checkedPropertyKeys, unverifiedPropertyKeys: pair.unverifiedPropertyKeys,
						unchecked: pair.unchecked, error: pair.error,
						retryInputs: pair.error?.code === 'staleSource' || pair.error?.code === 'dirtySource'
							? [...sources.retryInputs(local), ...operation?.retry(pair.ruleId) ?? []] : undefined });
				} catch (error) { pairs.push(failure(pair.ruleId, sourceError(error))); }
			}
		} catch (error) {
			const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'workerFailed';
			let resolved = sourceError(error, code);
			try { operation?.assertCurrent(); } catch (reason) { resolved = sourceError(reason, 'workerFailed'); }
			log.error(resolved.stack ?? resolved.message);
			for (const id of selected.keys()) {
				if (stalePair(id)) { continue; }
				const pair = failure(id, targetToken.isCancellationRequested || cancellationForRule(id).isCancellationRequested ? cancelled() : resolved);
				const uri = facts.configuration;
				const generation = uri && facts.generation(uri);
				pairs.push(pair.status === 'stale' && uri && uri !== facts.targetUri && typeof generation === 'number'
					? { ...pair, retryInputs: [{ uri, generation }] } : pair);
			}
		} finally {
			operation?.dispose();
			cancellation.dispose();
			if (direct) { pairs.sort((a, b) => compareText(a.ruleId, b.ruleId)); }
		}
		return { pairs, sourceVersion };
	}
}
