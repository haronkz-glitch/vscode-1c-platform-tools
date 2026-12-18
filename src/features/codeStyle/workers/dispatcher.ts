import { parentPort, type MessagePort } from 'node:worker_threads';
import { KindQueues, canAdmit } from '../core/kindQueues';
import type { ExecuteTarget } from '../core/requests/targetData';
import type { DispatchedAssignment, DispatchMessage, DispatchReply, Entry, FinishedAssignment, ScanPlan } from './dispatcherProtocol';
import type { HostMessage, WorkerIdentity } from './workerProtocol';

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
	bsl?: { scan: Attempt; entry: Entry; superseded?: boolean };
}
interface Slot {
	identity: WorkerIdentity;
	port: MessagePort;
	disconnected?: boolean;
	current?: DispatchedAssignment;
}
type Ready = { task: ExecuteTarget; operationId: number; flags: SharedArrayBuffer; measure: boolean };
const plans = new Map<number, ScanPlan>();
const attempts = new Map<number, Attempt>();
const waiting = new KindQueues<number, Operation>();
const active = new Map<number, Operation>();
const prepared = new KindQueues<number, Ready>();
const slots = new Map<number, Slot>();
// A worker can finish several assignments before the host has processed their results.
const issued = new Map<number, DispatchedAssignment>();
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
function dispatch() {
	for (const slot of slots.values()) {
		if (slot.disconnected || slot.current) { continue; }
		for (;;) {
			const work = prepared.take(() => true);
			if (!work) { return; }
			const { task, operationId, flags, measure } = work;
			const state = new Int32Array(flags);
			const indices: number[] = [];
			const revoked = active.get(operationId)?.bsl?.scan.revokedRules;
			const rules = task.rules.filter((rule, i) => {
				if (Atomics.load(state, i + 1) || revoked?.has(rule.id)) { return false; }
				indices.push(i + 1);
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
				issued.set(operationId, assignment);
				break;
			} catch (error) {
				slot.current = undefined;
				reply({ type: 'reject', operationId, error: String(error) });
			}
		}
	}
}
function cancel(operationId: number) {
	if (prepared.remove(operationId)) { reply({ type: 'reject', operationId }); }
}

host.on('message', (msg: DispatchMessage) => {
	switch (msg.type) {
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
				task = { runId, project, target, sourceVersion: target.sourceVersion!, targetUri: input.targetUri ?? target.uri,
					prefetched: {}, rules: rules.filter(rule => msg.ids.includes(rule.id)),
					bslInput: { kind: 'bsl-file', fsPath: input.fsPath, prefetchTarget: false } };
			}
			prepared.add(task.target.sourceKind, msg.operationId, { ...msg, task });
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
