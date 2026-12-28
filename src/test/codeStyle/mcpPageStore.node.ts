import * as assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getEventListeners } from 'node:events';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { getEnvironmentData, parentPort, workerData } from 'node:worker_threads';
import { serveStore } from '../../features/codeStyle/workers/storeWorker';
import { observePageCosts } from './mcpPageCounters';

// Real Store ports/implementation. Only the count belongs to the test; no product test RPC.
if (workerData.role === 'store') {
	const phase = new AsyncLocalStorage<boolean>();
	const buffer = getEnvironmentData('code-style-page-counts');
	assert.ok(buffer instanceof SharedArrayBuffer);
	const counters = new Int32Array(buffer);
	observePageCosts(counters, () => phase.getStore() === true);
	const host = parentPort!;
	const before = new Set(getEventListeners(host, 'message'));
	serveStore();
	const added = getEventListeners(host, 'message').filter(fn => !before.has(fn));
	assert.equal(added.length, 1, 'Expected the Store request handler');
	const receive = added[0] as (value: { type: string; page?: unknown }) => void;
	host.off('message', receive);
	host.on('message', msg => phase.run(msg.type === 'inspect' && !!msg.page, () => receive(msg)));
} else {
	createRequire(__filename)(path.join(__dirname, '../../codeStyle/worker.js'));
}
