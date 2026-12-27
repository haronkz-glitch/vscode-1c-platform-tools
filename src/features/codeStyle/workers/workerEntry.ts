import { createProviderMethodCache } from '../analysis/bsl/providerMethodCache';
import { serveStore } from './storeWorker';
import { runTarget } from '../execution/targetRunner';
import { sourceError } from '../core/sourceError';
import type { CompactIssue, Resource, RuleRef, WorkerBslReadReceipt, WorkerPair } from '../core/requests/targetData';
import type { TargetSnapshot } from '../contracts/targets';
import { createWorkerBslInput } from './workerBslInput';
import type { Execute } from './workerProtocol';
import { WorkerRules } from './workerRules';
import { serveWorker } from './workerTransport';

import { workerData } from 'node:worker_threads';
import { serveData } from './dataWorker';

if (workerData?.role === 'store') { serveStore(); }
else if (workerData?.role === 'data') { serveData(); }
else { serveCompute(); }

function serveCompute() {
	const rules = new WorkerRules();
	const providerMethods = createProviderMethodCache();
	const load = (ref: RuleRef) => rules.load(ref);

	const execute: Execute = async (task, token, ruleToken, source, timing) => {
		if (!task.bslInput) { return { pairs: await runTarget(task, task.rules, load, token, ruleToken, source, 'compact', providerMethods) }; }
		const session = createWorkerBslInput(task, task.bslInput, token, source, timing);
		let pairs: WorkerPair<CompactIssue>[];
		let bslRead: WorkerBslReadReceipt;
		try {
			let prefetched: Resource<TargetSnapshot> | undefined;
			if (task.bslInput.prefetchTarget && !token.isCancellationRequested) {
				const hinted = task.rules.find(ref => ref.prefetchBslTarget && !ruleToken(ref.id).isCancellationRequested);
				if (hinted) {
					try { prefetched = { ok: true, value: await session.readTarget(hinted.id) }; }
					catch (error) {
						const { code, message } = sourceError(error);
						prefetched = { ok: false, code, message };
					}
				}
			}
			const data = !token.isCancellationRequested && prefetched
				? { ...task, prefetched: { ...task.prefetched, target: prefetched } } : task;
			pairs = await runTarget(data, task.rules, load, token, ruleToken,
				(ruleId, request) => request.kind === 'readTarget' ? session.readTarget(ruleId) : source(ruleId, request), 'compact', providerMethods);
		} finally {
			bslRead = await session.finish();
		}
		return { pairs, bslRead };
	};

	serveWorker(execute, (id, revision) => rules.invalidate(id, revision));
}
