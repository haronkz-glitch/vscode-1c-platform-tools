import { parentPort, type MessagePort } from 'node:worker_threads';
import { KindQueues, canAdmit } from '../core/kindQueues';
import type { ExecuteTarget } from '../core/requests/targetData';
import type { DispatchedAssignment, DispatchMessage, DispatchReply, Entry, FinishedAssignment, ScanPlan } from './dispatcherProtocol';
import type { HostMessage, WorkerIdentity } from './workerProtocol';

import { allowed, OPEN, UPDATING, ISSUED, type Operation as DataOperation, type ProjectScope, type Payload } from './dataProtocol';

const host = parentPort!;
const reply = (message: DispatchReply) => host.postMessage(message);

interface Attempt {
	id: number;
	plan: ScanPlan;
	entries: Map<string, Entry>;
	waiting: Map<string, number>;
	active: number;
	ended: boolean;
	revision: number;
	revokedRules: Set<string>;
}
interface Operation {
	operationId: number;
	limit: number;
	payload?: Payload;
	permit?: Extract<DispatchMessage, { type: 'permit' }>;
	closed?: boolean;
	bsl?: { scan: Attempt; entry: Entry; superseded?: boolean };
}
interface Slot {
	identity: WorkerIdentity;
	port: MessagePort;
	disconnected?: boolean;
	current?: DispatchedAssignment;
}
type Ready = { task: ExecuteTarget; operationId: number; flags: SharedArrayBuffer; measure: boolean; gate?: SharedArrayBuffer; indices?: number[]; scope?: AssignmentScope };
type AssignmentScope = { facts: ProjectScope; sent?: boolean };
const scopes = new Map<string, AssignmentScope>();
const plans = new Map<number, ScanPlan>();
const attempts = new Map<number, Attempt>();
const waiting = new KindQueues<number, Operation>();
const active = new Map<number, Operation>();
const prepared = new KindQueues<number, Ready>();
const slots = new Map<number, Slot>();
// A worker can finish several assignments before the host has processed their results.
const issued = new Map<number, DispatchedAssignment & { context: DataOperation; project: ExecuteTarget['project']; scope?: AssignmentScope }>();
let nextBsl = 0, nextTask = 0;

function enqueue(scan: Attempt, entry: Entry) {
	const operationId = --nextBsl;
	scan.waiting.set(entry.target.targetKey, operationId);
	waiting.add('bsl', operationId, { operationId, limit: scan.plan.limit, bsl: { scan, entry } });
}
function drained(scan: Attempt) {
	if (scan.ended && !scan.waiting.size && !scan.active) {
		reply({ type: 'drain', attempt: scan.id, revision: scan.revision });
	}
}
function admit() {
	for (;;) {
		const op = waiting.take(op => canAdmit(op.limit, active));
		if (!op) { return; }
		const { operationId, bsl } = op;
		active.set(operationId, op);
		if (!bsl) { reply({ type: 'admit', operationId }); continue; }
		const { scan, entry } = bsl;
		const { targetKey } = entry.target;
		scan.waiting.delete(targetKey);
		scan.active++;
		reply({ type: 'activate', attempt: scan.id, operationId, targetKey, sequence: entry.sequence });
	}
}
function join(op: Operation) {
	const { payload, permit, operationId } = op;
	if (!payload || !permit || op.closed) { return; }
	op.closed = true;
	op.payload = undefined;
	op.permit = undefined;
	const { task, indices } = payload;
	if (task.target.targetKey !== permit.targetKey || task.runId !== permit.runId ||
		JSON.stringify(task.rules.map(allowed)) !== JSON.stringify(permit.rules)) {
		reply({ type: 'reject', operationId, error: 'Подготовлено другое задание.' });
		return;
	}
	prepared.add('metadata', operationId, { ...permit, task, indices });
	dispatch();
}

function connect(port: MessagePort) {
	port.on('message', (msg: Payload | DispatchedAssignment & { type: 'authorize' }) => {
		const { operationId } = msg;
		if (msg.type === 'authorize') {
			const item = issued.get(operationId);
			const context = item && item.taskId === msg.taskId && item.workerInstanceId === msg.workerInstanceId &&
				item.generation === msg.generation && item.context.target.sourceKind === 'bsl' ? item.context : undefined;
			const scope = context && item?.scope;
			const initial = scope && !scope.sent ? { ...scope.facts, project: item!.project } : undefined;
			port.postMessage({ type: 'authorization', operationId, context, initial });
			if (scope) { scope.sent = true; }
			return;
		}
		const op = active.get(operationId);
		if (op && !op.closed && !op.bsl && !op.payload && msg.type === 'payload') {
			op.payload = msg;
			join(op);
		}
	});
	port.on('messageerror', error => { throw error; });
	port.on('close', () => { throw new Error('Канал данных закрыт.'); });
}

function dispatch() {
	const deferred: Ready[] = [];
	try {
		for (const slot of slots.values()) {
			if (slot.disconnected || slot.current) { continue; }
			for (;;) {
				const work = prepared.take(() => true);
				if (!work) { return; }
				const { task, operationId, flags, measure } = work;
				if (work.gate) {
					const previous = Atomics.compareExchange(new Int32Array(work.gate), 0, OPEN, ISSUED);
					if (previous === UPDATING) { deferred.push(work); continue; }
					if (previous !== OPEN) { reply({ type: 'reject', operationId }); continue; }
				}
				const state = new Int32Array(flags);
				const indices: number[] = [];
				const revoked = active.get(operationId)?.bsl?.scan.revokedRules;
				const rules = task.rules.filter((rule, i) => {
					const index = work.indices?.[i] ?? i + 1;
					if (Atomics.load(state, index) || revoked?.has(rule.id)) { return false; }
					indices.push(index);
					return true;
				});
				if (!rules.length || Atomics.load(state, 0)) {
					reply({ type: 'reject', operationId });
					continue;
				}
				const bslInput = task.bslInput && { ...task.bslInput, prefetchTarget: rules.some(rule => rule.prefetchBslTarget) };
				const assignment = { ...slot.identity, operationId, taskId: ++nextTask };
				slot.current = assignment;
				try {
					slot.port.postMessage({ ...assignment, type: 'execute', flags, indices, measure,
						task: { ...task, rules, bslInput } } satisfies HostMessage);
					issued.set(operationId, { ...assignment, project: task.project, scope: work.scope, context: { operationId, runId: task.runId, projectKey: task.project.key,
						target: task.target, rules: rules.map(allowed), indices, flags } });
					break;
				} catch (error) {
					slot.current = undefined;
					reply({ type: 'reject', operationId, error: String(error) });
				}
			}
		}
	} finally {
		for (const item of deferred) { prepared.add('metadata', item.operationId, item); }
	}
}
function cancel(operationId: number) {
	if (prepared.remove(operationId)) { reply({ type: 'reject', operationId }); }
}

host.on('message', (msg: DispatchMessage) => {
	switch (msg.type) {
		case 'scope':
			if (msg.scope) { scopes.set(msg.key, { facts: msg.scope }); }
			else { scopes.delete(msg.key); }
			return;
		case 'data': connect(msg.port); return;
		case 'wake': dispatch(); return;
		case 'permit': {
			const op = active.get(msg.operationId);
			if (op && !op.closed && !op.bsl && !op.permit) {
				op.permit = msg;
				join(op);
			}
			return;
		}
		case 'plan': plans.set(msg.id, msg.plan); return;
		case 'forget': plans.delete(msg.id); return;
		case 'open':
			attempts.set(msg.attempt, { id: msg.attempt, plan: plans.get(msg.id)!, entries: new Map(), waiting: new Map(),
				active: 0, ended: false, revision: 0, revokedRules: new Set() });
			return;
		case 'batch': {
			const scan = attempts.get(msg.attempt)!;
			for (const entry of msg.entries) {
				scan.entries.set(entry.target.targetKey, entry);
				if (!entry.retained) { enqueue(scan, entry); }
			}
			break;
		}
		case 'update': {
			const scan = attempts.get(msg.attempt)!;
			const { targetKey, sequence, version, sourceKey, generation } = msg.update;
			const entry = scan.entries.get(targetKey);
			if (!entry || sequence <= entry.sequence || entry.generation !== generation || entry.target.sourceKey !== sourceKey) { return; }
			scan.revision = Math.max(scan.revision, sequence);
			entry.sequence = sequence;
			entry.target = { ...entry.target, sourceVersion: version };
			if (!scan.waiting.has(targetKey)) {
				for (const op of active.values()) {
					if (op.bsl?.entry === entry) {
						op.bsl.superseded = true;
						cancel(op.operationId);
					}
				}
				enqueue(scan, entry);
			}
			break;
		}
		case 'revoke': {
			const scan = attempts.get(msg.attempt)!;
			const { change } = msg;
			if (change.kind === 'rules') {
				for (const id of change.ids) { scan.revokedRules.add(id); }
				return;
			}
			const keys = change.kind === 'target' ? [change.targetKey] : scan.waiting.keys();
			for (const key of keys) {
				if (change.kind === 'sources' && !change.sourceKeys.includes(scan.entries.get(key)!.target.sourceKey)) { continue; }
				const id = scan.waiting.get(key);
				if (id !== undefined) { waiting.remove(id); scan.waiting.delete(key); }
			}
			for (const op of active.values()) {
				if (op.bsl?.scan !== scan) { continue; }
				const { target } = op.bsl.entry;
				if (change.kind === 'target' ? target.targetKey === change.targetKey : change.sourceKeys.includes(target.sourceKey)) {
					op.bsl.superseded = true;
					cancel(op.operationId);
				}
			}
			drained(scan);
			break;
		}
		case 'abort':
		case 'end': {
			const scan = attempts.get(msg.attempt)!;
			if (msg.type === 'abort') {
				for (const id of scan.waiting.values()) { waiting.remove(id); }
				scan.waiting.clear();
			}
			scan.ended = true;
			drained(scan);
			break;
		}
		case 'close': attempts.delete(msg.attempt); return;
		case 'request': waiting.add(msg.kind, msg.operationId, msg); break;
		case 'release': {
			issued.delete(msg.operationId);
			prepared.remove(msg.operationId);
			const op = active.get(msg.operationId);
			if (!op) { waiting.remove(msg.operationId); }
			active.delete(msg.operationId);
			if (op?.bsl) {
				const { scan } = op.bsl;
				scan.active--;
				drained(scan);
			}
			break;
		}
		case 'ready':
		case 'bind': {
			const bsl = active.get(msg.operationId)?.bsl;
			if (bsl?.superseded) { reply({ type: 'reject', operationId: msg.operationId }); return; }
			let task: ExecuteTarget;
			if (msg.type === 'ready') { task = msg.task; }
			else {
				const input = bsl?.entry.input;
				if (!bsl || !input) { reply({ type: 'reject', operationId: msg.operationId, error: 'Missing BSL description.' }); return; }
				const { runId, project, rules } = bsl.scan.plan;
				const { target } = bsl.entry;
				const selected = rules.filter(rule => msg.ids.includes(rule.id));
				if (msg.indices) {
					const indices = msg.indices;
					msg.indices = selected.map(rule => indices[msg.ids.indexOf(rule.id)]);
				}
				task = { runId, project, target, sourceVersion: target.sourceVersion!, targetUri: input.targetUri ?? target.uri,
					prefetched: {}, rules: selected,
					bslInput: { kind: 'bsl-file', fsPath: input.fsPath, prefetchTarget: false } };
			}
			prepared.add(task.target.sourceKind, msg.operationId, { ...msg, task, scope: scopes.get(task.project.key) });
			dispatch();
			return;
		}
		case 'cancel': cancel(msg.operationId); return;
		case 'worker': {
			const { workerInstanceId } = msg.identity;
			const slot: Slot = msg;
			slots.set(workerInstanceId, slot);
			msg.port.on('message', (finished: FinishedAssignment) => {
				const current = slot.current;
				if (slot.disconnected || slots.get(workerInstanceId) !== slot || !current ||
					finished?.type !== 'finishedAssignment' || finished.generation !== current.generation ||
					finished.workerInstanceId !== current.workerInstanceId || finished.operationId !== current.operationId ||
					finished.taskId !== current.taskId) { return; }
				slot.current = undefined;
				dispatch();
			});
			msg.port.once('close', () => {
				if (slots.get(workerInstanceId) !== slot) { return; }
				// Keep the reservation until the pool confirms the instance has stopped.
				slot.disconnected = true;
				reply({ type: 'channelClosed', workerInstanceId });
			});
			dispatch();
			return;
		}
		case 'exit': {
			const slot = slots.get(msg.workerInstanceId);
			slots.delete(msg.workerInstanceId);
			slot?.port.close();
			for (const [operationId, assignment] of issued) {
				if (assignment.workerInstanceId !== msg.workerInstanceId) { continue; }
				issued.delete(operationId);
				reply({ type: 'reject', operationId, error: 'Worker завершился.' });
			}
			return;
		}
	}
	admit();
});
host.on('messageerror', error => { throw error; });
