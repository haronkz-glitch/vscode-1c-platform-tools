import { mergeDependency } from '../execution/mergeDependency';
import { InputGroup } from '../sources/freshness/inputGroups';
import { errorStatus, sourceError, SourceDataError } from '../core/sourceError';
import { isDeepStrictEqual } from 'node:util';
import { FlagToken } from '../core/flagToken';
import { canonicalFileUri, compareText } from '../core/identity';
import type { CommitEntry } from '../core/store/contracts';
import type { ProjectRef } from '../contracts/targets';
import type { ListProjection, Dependency } from '../contracts/inputs';
import { recordInputs } from '../sources/freshness/inputs';
import { collectDataInputs } from './dataOperation';
import { allowed, type Receipt } from './dataProtocol';
import { validCompactIssue, validBslRead, validResultPairs } from './workerProtocol';
import type { Register, Assigned, Packet, HostFact, FailedReceipt } from './storeProtocol';

export interface Pending {
	readonly runId: string;
	plan?: Register;
	assigned?: Assigned;
	packet?: Packet;
	receipt?: Receipt;
	failed?: FailedReceipt;
	reads: Map<number, HostFact>;
	timer?: NodeJS.Timeout;
	committing?: boolean;
	entries?: CommitEntry[];
}

function requireFact(ok: unknown): asserts ok {
	if (!ok) { throw new Error('Не подтверждены входы назначения Code Style.'); }
}

export function prepareAcceptance(pending: Pending, project: ProjectRef): CommitEntry[] {
	const { assigned, packet, receipt, reads } = pending;
	const { task: wire, tickets, flags, inputs, prefetched, local, operationId } = pending.plan!;
	const task = { ...wire, project };
	const { target, runId } = task;
	const files = new Map(inputs.files);
	const pairs = [...local];
	const metadataReaders = new Map<string, boolean>();
	if (task.rules.length) {
		requireFact(assigned && packet && Number.isSafeInteger(packet.hostReads) && packet.hostReads === reads.size);
		const { generation, workerInstanceId, taskId } = assigned;
		const same = (item: Pick<Assigned, 'taskId' | 'generation' | 'workerInstanceId'>) =>
			item.taskId === taskId && item.generation === generation && item.workerInstanceId === workerInstanceId;
		requireFact(same(packet) && assigned.projectKey === project.key && assigned.runId === runId &&
			packet.runId === runId && assigned.targetKey === target.targetKey && validBslRead(task, packet));
		const ids = new Map(task.rules.map(rule => [rule.id, rule]));
		for (const ref of assigned.rules) {
			const rule = ids.get(ref.id);
			requireFact(rule && isDeepStrictEqual(allowed(rule), ref));
		}
		for (const id of ids.keys()) {
			if (assigned.rules.some(rule => rule.id === id)) { continue; }
			const ticket = tickets.find(ticket => ticket.ruleId === id);
			requireFact(ticket && Atomics.load(new Int32Array(flags), ticket.index));
			ids.delete(id);
		}
		requireFact(ids.size && ids.size === assigned.rules.length && validResultPairs(task, packet, ids));
		if (pending.failed) { requireFact(same(pending.failed)); }
		else if (packet.dataReads) {
			requireFact(receipt?.assignment && same(receipt.assignment) && receipt.runId === runId &&
				receipt.operationId === operationId && receipt.targetKey === target.targetKey);
		}
		let decoded = false;
		for (const read of reads.values()) {
			requireFact(same(read) && read.runId === runId && Number.isSafeInteger(read.requestId) && read.requestId > 0 && ids.has(read.ruleId));
			if (read.kind === 'decodeBslTarget') {
				requireFact(!decoded && packet.bslRead?.state === (read.ok ? 'read' : 'failed'));
				decoded = true;
			}
			for (const [uri, file] of read.inputs?.files ?? []) { files.set(uri, file); }
		}
		const preparedOnData = target.sourceKind === 'metadata' || target.sourceKind === 'form';
		for (const pair of packet.pairs) {
			requireFact(pair.issues.every(row => row.ruleId === pair.ruleId && validCompactIssue(row)));
		}
		for (const pair of packet.pairs) {
			const projections: ListProjection[] = [], dependencies: Dependency[] = [];
			const { ruleId, status, sourceVersion, issues, checkedPropertyKeys, unchecked, unverifiedPropertyKeys, error } = pair;
			metadataReaders.set(ruleId, preparedOnData || !!(pair.usedCommonModuleFlags ||
				pair.usedMetadataReads?.length || pair.usedQueryReads?.length || pair.usedRoleUris?.length || packet.dataRules?.includes(ruleId)));
			try {
				if (pending.failed && (packet.dataRules?.includes(ruleId) || pair.usedCommonModuleFlags ||
					pair.usedMetadataReads?.length || pair.usedQueryReads?.length || pair.usedRoleUris?.length ||
					preparedOnData && pair.usedInputs.some(input => !prefetched.includes(input)))) {
					throw new SourceDataError(pending.failed.error.code, pending.failed.error.message);
				}
				collectDataInputs(pair, receipt, preparedOnData, prefetched, projections, dependencies, dep => {
					const file = files.get(dep.uri);
					if (file && (file.generation !== dep.generation || file.value !== dep.version)) {
						throw new SourceDataError('staleSource', 'Зависимость изменилась во время проверки.');
					}
					files.set(dep.uri, { generation: dep.generation, value: dep.version });
				});
				if (status === 'completed' || status === 'skipped') {
					if (target.sourceKind === 'bsl' && pair.usedInputs.includes('target')) {
						requireFact(packet.bslRead?.state === 'read' || prefetched.includes('target') ||
							[...reads.values()].some(read => read.kind === 'readTarget' && read.ok));
					}
					const used = new InputGroup();
					for (const uri of pair.usedRelatedUris) {
						requireFact([...reads.values()].some(read => read.related?.requested.some(request => request.uri === uri)));
						used.add(uri, { reason: 'direct' });
					}
					for (const read of reads.values()) {
						if (read.ruleId !== ruleId) { continue; }
						for (const uri of read.related?.missing ?? []) { used.add(uri); }
					}
					if (inputs.configuration && inputs.configuration !== inputs.targetUri) { used.add(inputs.configuration, { reason: 'direct' }); }
					for (const uri of used.uris) {
						const file = files.get(canonicalFileUri(uri));
						requireFact(file?.value !== undefined);
						mergeDependency(dependencies, { uri, generation: file.generation, version: file.value, ...used.facts(uri, true) });
					}
					dependencies.sort((a, b) => compareText(a.uri, b.uri));
				}
				const retryInputs = error?.code === 'staleSource' || error?.code === 'dirtySource'
					? [...receipt?.proofs.find(proof => proof.usage.ruleId === ruleId)?.retryInputs ?? []] : undefined;
				if (retryInputs) {
					for (const read of reads.values()) {
						if (read.ruleId !== ruleId) { continue; }
						for (const { uri, generation } of read.related?.requested ?? []) {
							if (generation !== undefined && !retryInputs.some(input => input.uri === uri)) { retryInputs.push({ uri, generation }); }
						}
					}
				}
				const { area, category, severity } = ids.get(ruleId)!.settings;
				pairs.push({ ruleId, status, issues: [], packedIssues: { rows: issues,
					common: { area, category, severity, projectKey: project.key, sourceKey: target.sourceKey,
						targetKey: target.targetKey, sourceKind: target.sourceKind, sourceVersion } },
					sourceVersion, dependencies, projections: projections.length ? projections : undefined,
					checkedPropertyKeys, unchecked, unverifiedPropertyKeys, error, retryInputs });
			} catch (reason) {
				const { code, message } = sourceError(reason);
				pairs.push({ ruleId, status: errorStatus(code), issues: [], sourceVersion, dependencies: [],
					error: { code, message, ruleId, projectKey: project.key, targetKey: target.targetKey } });
			}
		}
	}
	const entries: CommitEntry[] = tickets.map(({ index, ...ticket }) => {
		requireFact(ticket.projectKey === project.key && ticket.runId === runId);
		const pair = pairs.find(item => item.ruleId === ticket.ruleId);
		const cancellation = new FlagToken(new Int32Array(flags), index);
		requireFact(pair || cancellation.isCancellationRequested);
		const inputProof = recordInputs({ project, runId, sequence: ticket.sequence }, target, { ...inputs, files });
		const sourceVersion = pair?.sourceVersion || (pair?.status === 'skipped' && target.sourceKind === 'bsl' ? target.sourceVersion : '') || '';
		return { ...pair, status: pair?.status ?? 'cancelled', issues: pair?.issues ?? [],
			ticket: { ...ticket, target, project, inputProof, cancellation, sourceVersion, metadataRead: metadataReaders.get(ticket.ruleId),
				dependencies: pair?.dependencies ?? [], projections: pair?.projections } };
	});
	return entries;
}
