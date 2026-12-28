import type { RuleInput } from '../contracts/rule';
import type { ProjectRef } from '../contracts/targets';
import type { SourceRequest, WorkerPair } from '../core/requests/targetData';
import { FlagToken } from '../core/flagToken';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { checkCancellation, sourceError, SourceDataError } from '../core/sourceError';
import { TargetInputs } from '../sources/freshness/inputs';
import type { SourceProvider } from '../contracts/sourceProvider';
import { TargetSources, type ConfigurationCache } from '../execution/targetSources';
import { FormReadAhead } from '../execution/formModelInput';
import { usesRequiredFormModel } from '../rules/forms/requiredFormModel';
import { allowed, dataRequest, type Command, type Operation, type Payload, type Prepared, type Proof, type Ref, type Usage } from './dataProtocol';
import { validRequest } from './workerProtocol';
import type { WorkerRules } from './workerRules';

export function failure(reason: unknown, fallback?: string) {
	const { code, message } = sourceError(reason, fallback);
	return { code, message };
}

export class DataSession {
	private readonly sources: TargetSources;
	private readonly inputs: TargetInputs;
	private readonly token: FlagToken;
	private readonly tokens = new Map<string, FlagToken>();
	private readonly pending = new Set<Promise<unknown>>();
	private formPreparation?: { readers: Set<string>; requests: Map<Promise<unknown>, FlagToken> };
	private closed = false;

	constructor(readonly operation: Operation, private readonly project: ProjectRef, provider: Partial<SourceProvider>,
		configurations: ConfigurationCache, generation: (uri: string) => number, observe: (uri: string, expected?: string | null) => Promise<void>,
		private readonly formAhead = new FormReadAhead()) {
		const { target, rules, indices } = operation;
		const flags = new Int32Array(operation.flags);
		this.token = new FlagToken(flags);
		rules.forEach(({ id }, i) => this.tokens.set(id, new FlagToken(flags, indices[i])));
		this.inputs = new TargetInputs(project, target, generation, undefined, observe);
		this.sources = new TargetSources(project, target, provider, this.inputs, configurations);
	}

	refresh() {
		this.token.refresh();
		for (const token of this.tokens.values()) { token.refresh(); }
		const form = this.formPreparation;
		if (form && (this.token.isCancellationRequested ||
			![...form.readers].some(id => !this.tokens.get(id)!.isCancellationRequested) &&
			![...form.requests.values()].some(token => !token.isCancellationRequested))) {
			this.stopFormPreparation();
		}
	}

	retainFormReaders(ids: readonly string[]) {
		const form = this.formPreparation;
		if (!form) { return; }
		for (const id of form.readers) {
			if (!ids.includes(id)) { form.readers.delete(id); }
		}
		this.refresh();
	}

	private stopFormPreparation() {
		this.formPreparation = undefined;
		this.sources.abandonFormPreparation();
	}

	dispose() {
		this.closed = true;
		this.stopFormPreparation();
		this.token.cancel();
		for (const token of this.tokens.values()) { token.cancel(); }
		this.inputs.dispose();
		this.refresh();
		this.token.clear();
		for (const token of this.tokens.values()) { token.clear(); }
	}

	async prepare(command: Extract<Command, { type: 'prepare' }>, loader: WorkerRules, deliver: (payload: Payload) => void): Promise<Prepared> {
		const { operationId, target, runId } = this.operation;
		const result: Prepared = { operationId, targetKey: target.targetKey, rules: [], excluded: [],
			sourceVersion: '', files: [], prefetched: [] };
		const descriptor = freezeSnapshot(target);
		const selected = new Map<Ref, readonly RuleInput[]>();
		let formReaders: Set<string> | undefined;
		for (const ref of command.refs) {
			try {
				checkCancellation(this.tokens.get(ref.id)!);
				const rule = loader.load(ref);
				if (!rule.sourceKinds.includes(target.sourceKind) || !ref.settings.enabled || rule.supportsTarget?.(descriptor) === false) {
					result.excluded.push({ id: ref.id });
				} else {
					selected.set(ref, rule.prefetch ?? []);
					if (target.sourceKind === 'form' && ref.kind === 'builtin' && usesRequiredFormModel(rule)) {
						(formReaders ??= new Set()).add(ref.id);
					}
				}
			} catch (error) { result.excluded.push({ id: ref.id, error: failure(error, 'supportsTargetFailed') }); }
		}
		const active = () => {
			checkCancellation(this.token);
			for (const ref of selected.keys()) {
				if (this.tokens.get(ref.id)!.isCancellationRequested) {
					selected.delete(ref);
					formReaders?.delete(ref.id);
					result.excluded.push({ id: ref.id, error: { code: 'cancelled', message: 'Операция отменена.' } });
				}
			}
			result.rules = [...selected.keys()].map(allowed);
		};
		active();
		for (const item of result.excluded) { this.tokens.delete(item.id); }
		if (!selected.size) { return result; }
		result.sourceVersion = await this.sources.initialVersion();
		const prefetched = await this.sources.prefetch(new Set([...selected.values()].flat()), this.token, this.token);
		active();
		if (this.closed || !selected.size) { return result; }
		await this.inputs.checked(this.inputs.files.keys());
		for (const [uri, { value, generation }] of this.inputs.files) {
			if (value === undefined) { continue; }
			// TargetInputs and TargetSources bind the descriptor and its configuration to every pair.
			const common = uri === this.inputs.targetUri || uri === this.inputs.configuration;
			const ruleIds = [...selected].filter(([, inputs]) => common || inputs.length).map(([rule]) => rule.id);
			result.files.push({ uri, generation, version: value, ruleIds });
		}
		if (prefetched.target) { result.prefetched.push('target'); }
		if (prefetched.configuration) { result.prefetched.push('configuration'); }
		const rules = [...selected.keys()];
		const indices = rules.map(ref => this.operation.indices[this.operation.rules.findIndex(item => item.id === ref.id)]);
		deliver({ type: 'payload', operationId, indices, task: { project: this.project, target: descriptor,
			targetUri: this.sources.targetUri, sourceVersion: result.sourceVersion, runId, rules, prefetched } });
		if (formReaders?.size && !this.closed && !this.token.isCancellationRequested) {
			for (const id of formReaders) {
				if (this.tokens.get(id)!.isCancellationRequested) { formReaders.delete(id); }
			}
			if (formReaders.size && this.sources.prepareForm(this.formAhead)) {
				this.formPreparation = { readers: formReaders, requests: new Map() };
			}
		}
		return result;
	}

	async request(id: string, request: SourceRequest) {
		const token = this.tokens.get(id);
		if (this.closed || !token || !validRequest(request) || !dataRequest(this.operation.target.sourceKind, request)) {
			throw new SourceDataError('workerFailed', 'Недопустимый запрос метаданных.');
		}
		// The target snapshot is shared even when its first consumer is cancelled.
		const shared = request.kind === 'readTarget';
		if (shared) { checkCancellation(token); }
		const read = this.sources.request(request, shared ? this.token : token, this.token, id);
		this.pending.add(read);
		if (request.kind === 'readFormParts') { this.formPreparation?.requests.set(read, token); }
		try {
			const result = await read;
			if (shared) { checkCancellation(token); }
			return result;
		} finally {
			this.pending.delete(read);
			if (this.formPreparation?.requests.delete(read)) { this.refresh(); }
		}
	}

	async finish(pairs: Usage[]) {
		await Promise.allSettled(this.pending);
		this.stopFormPreparation();
		const { operationId, target, runId } = this.operation;
		const proofs: Proof[] = [];
		for (const usage of pairs) {
			const ref = this.operation.rules.find(item => item.id === usage.ruleId);
			if (!ref || ref.definitionRevision !== usage.definitionRevision || ref.settingsRevision !== usage.settingsRevision) {
				throw new SourceDataError('workerFailed', 'Не подтверждена версия правила.');
			}
			const pair: WorkerPair = { ...usage, issues: [], sourceVersion: '', usedRelatedUris: [],
				usedInputs: (target.sourceKind === 'metadata' || target.sourceKind === 'form') ? usage.usedInputs : [] };
			const proof: Proof = { usage, dependencies: [], projections: [], retryInputs: [] };
			try {
				if (usage.status === 'completed' || usage.status === 'skipped') {
					proof.dependencies = await this.sources.dependencies(pair, proof.projections, true);
				} else { proof.retryInputs = this.sources.retryInputs(pair); }
			} catch (error) { proof.error = failure(error, 'workerFailed'); }
			proofs.push(proof);
		}
		return { operationId, targetKey: target.targetKey, runId, proofs };
	}
}
