import type { CancellationToken } from 'vscode';
import type { ProjectRef, TargetDescriptor } from '../contracts/targets';
import type { SourceInventory, SourceInventoryBatches } from '../contracts/sourceProvider';
import type { CommitResult } from './store/contracts';
import type { DispatchClient } from '../workers/dispatchClient';
import type { Entry, Revocation, Update } from '../workers/dispatcherProtocol';
import { sourceInputs } from '../sources/freshness/inputs';

export interface IssuedBslTarget {
	readonly target: TargetDescriptor;
	readonly generation: number;
	readonly version: string;
	revoked?: 'dirtySource' | 'staleSource';
	discovered?: string;
	attempt?: object;
	sequence?: number;
	results?: readonly CommitResult[];
}

export type AcceptUpdate = (update: Update, fallback: (ids: string[]) => void) => readonly string[];

interface Producer {
	dispatcher: DispatchClient;
	project: ProjectRef;
	planId: number;
	saves: Map<string, () => void>;
	iterator: SourceInventoryBatches;
	token: CancellationToken;
	run: CancellationToken;
	runId: string;
	revokedSources(): string[];
	issued: Map<string, IssuedBslTarget>;
	updates: Map<AcceptUpdate, (change: Revocation) => void>;
	register(target: TargetDescriptor): IssuedBslTarget | undefined;
	check(target: TargetDescriptor, operationId: number): Promise<readonly CommitResult[] | undefined>;
	eligible(target: TargetDescriptor): string[];
	markStarted(): void;
	failed(): boolean;
	fail(error: unknown, target?: TargetDescriptor): void;
}

/** Host owns the inventory and original descriptor identities. Only activation creates a target context. */
export async function produceBsl(options: Producer): Promise<SourceInventory | undefined> {
	const { project, iterator, token, issued, updates, saves } = options;
	const inputs = sourceInputs(project);
	const attempt = {};
	let inventory: SourceInventory | undefined;
	let aborted = false;
	const abort = () => {
		if (aborted) { return; }
		aborted = true;
		scan.send({ type: 'abort' });
	};
	const accept: AcceptUpdate = (update, fallback) => {
		const { targetKey, projectKey, sourceKey, generation, version, sequence } = update;
		const old = issued.get(targetKey);
		if (aborted || options.run.isCancellationRequested || scan.failure || projectKey !== project.key ||
			old?.attempt !== attempt || old.generation !== generation || old.target.sourceKey !== sourceKey ||
			sequence <= (old.sequence ?? 0)) { return []; }
		const path = inputs.descriptors.get(old.target);
		const ids = options.eligible(old.target);
		if (!path || !ids.length) { return []; }
		const target = { ...old.target, sourceVersion: version };
		inputs.descriptors.set(target, path);
		inputs.updated.add(target);
		const entry: IssuedBslTarget = { target, version, generation, sequence, attempt, discovered: old.discovered };
		issued.set(targetKey, entry);
		saves.set(targetKey, () => {
			const missed = ids.filter(id => !entry.results?.some(result => result.ruleId === id && result.applied &&
				(result.status === 'completed' || result.status === 'skipped')));
			if (missed.length) { fallback(missed); }
		});
		scan.send({ type: 'update', update });
		return ids;
	};
	const scan = options.dispatcher.open(options.planId, async ({ targetKey, operationId, sequence }) => {
		const entry = issued.get(targetKey);
		if (!entry || entry.revoked || aborted || (entry.sequence ?? 0) !== sequence) { return; }
		try { entry.results = await options.check(entry.target, operationId); }
		catch (error) { options.fail(error, entry.target); abort(); }
	}, () => updates.delete(accept));
	const revoke = (change: Revocation) => {
		if (change.kind === 'target') {
			const entry = issued.get(change.targetKey);
			if (entry?.attempt !== attempt) { return; }
			entry.revoked = change.reason;
		} else if (change.kind === 'rules' && change.runId !== options.runId) { return; }
		scan.send({ type: 'revoke', change });
	};
	if (!scan.failure) { updates.set(accept, revoke); }
	let interrupted = false;
	const subscription = token.onCancellationRequested(() => {
		if (options.run.isCancellationRequested) { abort(); return; }
		interrupted = !inventory;
		revoke({ kind: 'sources', sourceKeys: options.revokedSources() });
	});
	const cancellation = options.run.onCancellationRequested(abort);
	try {
		while (!token.isCancellationRequested && !aborted && !scan.failure) {
			options.markStarted();
			if (token.isCancellationRequested) { break; }
			const step = await iterator.next();
			if (step.done) { inventory = step.value; break; }
			if (aborted || scan.failure) { break; }
			const entries: Entry[] = [];
			for (const target of step.value) {
				const entry = options.register(target);
				if (options.failed()) { abort(); break; }
				if (!entry || entry.attempt === attempt) { continue; }
				entry.attempt = attempt;
				entry.discovered = target.sourceVersion;
				entries.push({ target, generation: entry.generation, sequence: entry.sequence ?? 0, retained: !!entry.results });
			}
			if (!aborted && entries.length) { scan.send({ type: 'batch', entries }); }
		}
	} catch (error) { options.fail(error); }
	if (!inventory || interrupted || options.run.isCancellationRequested) {
		if (!interrupted || options.failed() || options.run.isCancellationRequested) { abort(); }
		else { scan.send({ type: 'end' }); }
		inventory = undefined;
		try { await iterator.return({ targets: [], errors: [], revision: '', complete: false }); }
		catch (error) { options.fail(error); }
	} else if (!aborted) { scan.send({ type: 'end' }); }
	await scan.drained;
	subscription.dispose();
	cancellation.dispose();
	updates.delete(accept);
	if (scan.failure) { options.fail(scan.failure); }
	return inventory;
}
