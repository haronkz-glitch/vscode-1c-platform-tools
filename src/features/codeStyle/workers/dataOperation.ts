import { isDeepStrictEqual } from 'node:util';
import type { CancellationToken, Disposable } from 'vscode';
import type { ProjectRef, TargetDescriptor } from '../contracts/targets';
import type { Dependency, ListProjection } from '../contracts/inputs';
import type { SourceRequest, SourceValue, WorkerPair } from '../core/requests/targetData';
import type { TargetInputs } from '../sources/freshness/inputs';
import { SourceDataError } from '../core/sourceError';
import { assignmentFlags } from './assignmentLifecycle';
import type { DataClient } from './dataClient';
import type { Assignment } from './workerProtocol';
import { allowed, usage, OPEN, REVOKED, UPDATING, type Operation, type Prepared, type Receipt, type Ref } from './dataProtocol';

export function collectDataInputs(pair: WorkerPair, receipt: Receipt | undefined, admitted: boolean,
	prefetched: readonly string[] | undefined, projections: ListProjection[], dependencies: Dependency[],
	confirm: (dep: Dependency) => void) {
	const proof = receipt?.proofs.find(item => item.usage.ruleId === pair.ruleId);
	if (proof) {
		if (!isDeepStrictEqual(proof.usage, usage(pair))) { throw new Error('Не совпадают использованные входы правила.'); }
		if (proof.error) { throw new SourceDataError(proof.error.code, proof.error.message); }
		for (const dep of proof.dependencies) {
			confirm(dep);
			dependencies.push(dep);
		}
		projections.push(...proof.projections);
	} else if (receipt || pair.usedMetadataReads?.length || pair.usedQueryReads?.length || pair.usedRoleUris?.length ||
		pair.usedCommonModuleFlags || admitted && pair.usedInputs.some(input => !prefetched?.includes(input))) {
		throw new SourceDataError('workerFailed', 'Не подтверждены входы правила.');
	}
}

export class DataOperation {
	hostReads?: (id: string) => ReturnType<import('../execution/targetSources').TargetSources['hostReads']>;
	plan?: Pick<import('./storeProtocol').Register, 'storeGeneration' | 'tickets' | 'local'>;
	readonly context: Operation;
	readonly flags: Int32Array<SharedArrayBuffer>;
	readonly gate?: Int32Array<SharedArrayBuffer>;
	private readonly subscriptions: Disposable[] = [];
	private readonly watched = new Map<string, readonly string[]>();
	private readonly staleRules = new Map<string, Set<string>>();
	private readonly ids = new Map<string, number>();
	private prepared?: Prepared;
	private receipt?: Receipt;
	private hostRead = false;
	private failed?: Error;
	private settle?: () => void;
	private readonly received = new Promise<void>(resolve => { this.settle = resolve; });
	private admitted = false;
	private stale = false;

	constructor(private readonly client: DataClient, readonly project: ProjectRef, target: TargetDescriptor,
		operationId: number, runId: string, private readonly facts: TargetInputs, rules: Operation['rules'],
		private readonly token: CancellationToken, private readonly ruleToken: (id: string) => CancellationToken) {
		this.flags = assignmentFlags(rules.length, true);
		rules.forEach((rule, i) => this.ids.set(rule.id, i + 1));
		this.context = { operationId, runId, target, projectKey: project.key, flags: this.flags.buffer, rules, indices: [...this.ids.values()] };
		client.register(this);
		if (target.sourceKind === 'metadata' || target.sourceKind === 'form') {
			this.gate = new Int32Array(new SharedArrayBuffer(4));
			const shared = [...this.ids.keys()];
			this.watched.set(facts.targetUri, shared);
			if (facts.configuration) { this.watched.set(facts.configuration, shared); }
		}
		for (const t of new Set([token, ...rules.map(rule => ruleToken(rule.id))])) {
			this.subscriptions.push(t.onCancellationRequested(() => this.refresh()));
		}
		if (token.isCancellationRequested || rules.some(rule => ruleToken(rule.id).isCancellationRequested)) { this.refresh(); }
	}

	inputFacts() {
		const { targetUri, configuration, ready, files } = this.facts;
		return { targetUri, configuration, ready,
			files: new Map([...files].map(([key, { generation, value }]) => [key, { generation, value }])) };
	}

	prefetchKeys() { return this.prepared?.prefetched ?? []; }
	permittedRules() { return this.prepared!.rules; }
	index(id: string) { return this.ids.get(id)!; }

	private refresh() {
		const cancelled = this.token.isCancellationRequested || this.context.rules.every(rule => this.ruleToken(rule.id).isCancellationRequested);
		const locked = this.gate && Atomics.compareExchange(this.gate, 0, OPEN, cancelled ? REVOKED : UPDATING) === OPEN;
		for (const [id, i] of this.ids) {
			if (this.ruleToken(id).isCancellationRequested) { Atomics.store(this.flags, i, 1); }
		}
		if (cancelled) {
			Atomics.store(this.flags, 0, 1);
			this.fail(new SourceDataError('cancelled', 'Операция отменена.'));
		}
		if (locked && !cancelled) { Atomics.store(this.gate!, 0, OPEN); }
		if (this.admitted || this.hostRead) { this.client.refresh(this.context.operationId, this.admitted); }
	}

	revokeTarget() { this.revoke(this.facts.targetUri); }

	revoke(uri: string) {
		const ids = this.watched.get(uri);
		if (!this.gate || !ids?.length) { return; }
		const locked = Atomics.compareExchange(this.gate, 0, OPEN, UPDATING) === OPEN;
		for (const id of ids) {
			let inputs = this.staleRules.get(id);
			if (!inputs) { this.staleRules.set(id, inputs = new Set()); }
			inputs.add(uri);
			if (locked) { Atomics.store(this.flags, this.index(id), 1); }
		}
		this.stale = (this.prepared?.rules ?? this.context.rules).every(rule => this.staleRules.has(rule.id));
		if (locked) {
			Atomics.store(this.gate, 0, this.stale ? REVOKED : OPEN);
			if (this.admitted) { this.client.refresh(this.context.operationId, true); }
		}
	}

	staleInputs(id: string) {
		const uris = this.staleRules.get(id);
		return uris && [...uris].map(uri => ({ uri, generation: this.facts.generation(uri)! }));
	}

	assertCurrent() {
		if (this.failed) { throw this.failed; }
		if (this.stale) { throw new SourceDataError('staleSource', 'Цель изменилась при подготовке.'); }
	}

	async prepare(refs: Ref[], hosts: string[]) {
		this.admitted = true;
		const result = await this.client.call<Prepared>({ type: 'prepare', operation: this.context, refs,
			hostIndices: hosts.map(id => this.index(id)) }, this.token);
		this.assertCurrent();
		const expected = new Map(refs.map(ref => [ref.id, allowed(ref)]));
		if (result.operationId !== this.context.operationId || result.targetKey !== this.context.target.targetKey ||
			result.rules.some(item => !isDeepStrictEqual(expected.get(item.id), item) || !expected.delete(item.id)) ||
			result.excluded.some(item => !expected.delete(item.id)) || expected.size) {
			throw new Error('Некорректный итог подготовки метаданных.');
		}
		if (!result.host && result.rules.length) {
			if (result.sourceVersion !== this.context.target.metadata?.targetVersion ||
				!result.files.some(file => file.uri === this.facts.targetUri && file.version === result.sourceVersion)) {
				throw new Error('Не подтверждена версия цели.');
			}
			this.prepared = result;
			const ids = new Set(result.rules.map(rule => rule.id));
			for (const file of result.files) {
				if (!file.ruleIds.length || file.ruleIds.some(id => !ids.has(id))) { throw new Error('Неизвестный потребитель входа.'); }
				this.watched.set(file.uri, file.ruleIds);
				if (this.facts.capture(file.uri) !== file.generation || !this.client.current(file)) {
					this.revoke(file.uri);
					continue;
				}
				this.facts.known(file.uri, file.version);
			}
		}
		return result;
	}

	async request(ruleId: string, request: SourceRequest) {
		if (!this.hostRead) { this.client.project(this.project); }
		this.hostRead = true;
		return this.client.call<SourceValue>({ type: 'hostRead', operation: this.context, ruleId, request }, this.token);
	}

	async finishHost(pairs: readonly WorkerPair[]) {
		if (this.hostRead) {
			this.receive(await this.client.call<Receipt>({ type: 'hostFinish', operationId: this.context.operationId, pairs: pairs.map(usage) }));
		}
	}

	fail(error: Error) { this.failed = error; this.settle?.(); }

	receive(receipt: Receipt) {
		if (this.receipt || !receipt || receipt.operationId !== this.context.operationId ||
			receipt.runId !== this.context.runId || receipt.targetKey !== this.context.target.targetKey) {
			this.fail(new Error('Некорректная квитанция данных.'));
			return;
		}
		this.receipt = receipt;
		this.settle?.();
	}

	async join(assignment: Assignment) {
		await this.received;
		this.assertCurrent();
		if (!isDeepStrictEqual(this.receipt?.assignment, assignment)) { throw new Error('Не подтверждено назначение Data.'); }
	}

	localPair(pair: WorkerPair, projections: ListProjection[], dependencies: Dependency[]) {
		this.assertCurrent();
		collectDataInputs(pair, this.receipt, this.admitted, this.prepared?.prefetched, projections, dependencies,
			dep => this.facts.confirm(dep));
		return { ...pair, usedCommonModuleFlags: undefined, usedMetadataReads: undefined, usedQueryReads: undefined,
			usedRoleUris: undefined, usedInputs: this.admitted || (this.context.target.sourceKind === 'metadata' || this.context.target.sourceKind === 'form') ? [] : pair.usedInputs };
	}

	retry(id: string) { return this.receipt?.proofs.find(item => item.usage.ruleId === id)?.retryInputs ?? []; }

	dispose() {
		for (const sub of this.subscriptions) { sub.dispose(); }
		this.client.close(this.context.operationId, this.admitted || this.hostRead);
	}
}
