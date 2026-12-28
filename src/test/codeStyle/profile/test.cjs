const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { options, bundle, summarize } = require('./run.cjs');
const { aggregate, batchStats, stats, timeline, merge } = require('./aggregate.cjs');
const { probes, transform } = require('./probes.cjs');
const { markdown } = require('./report.cjs');
const { dispatchAnalysis } = require('./dispatchAnalysis.cjs');
const { clockOffset, phaseDiagnostics } = require('./diagnostics.cjs');

const { Worker, BroadcastChannel, MessageChannel } = require('node:worker_threads');
const { once } = require('node:events');

async function checkHotWorkers(worker, dispatcher, dir) {
	const channel = new BroadcastChannel('profile-' + process.pid);
	const env = { ...process.env, PROFILE_DIR: dir, PROFILE_CONFIG: JSON.stringify({ meta: { hot: true } }) };
	const workers = Array.from({ length: 4 }, (_, index) => new Worker(worker, {
		workerData: { generation: 1, workerInstanceId: index + 1 }, env
	}));
	const dispatch = new Worker(dispatcher, { env });
	const dataWorker = new Worker(worker, { workerData: { role: 'data', dirty: [], generations: [] }, env });
	const { port1, port2 } = new MessageChannel();
	const data = new MessageChannel();
	const assignments = new Map();
	const identity = { generation: 1, workerInstanceId: 1 };
	const response = emitter => once(emitter, 'message', { signal: AbortSignal.timeout(5000) }).then(([msg]) => msg);
	try {
		await Promise.all(workers.map(w => once(w, 'message')));
		const dataReady = once(dataWorker, 'message');
		dataWorker.postMessage({ type: 'call', id: 1, command: { type: 'stop', mode: 'now' } });
		assert.deepEqual((await dataReady)[0], { type: 'reply', id: 1, value: undefined });
		dispatch.postMessage({ type: 'worker', identity, port: port2 }, [port2]);
		dispatch.postMessage({ type: 'data', port: data.port2 }, [data.port2]);
		dispatch.postMessage({ type: 'plan', id: 1, plan: {} });
		const drain = async () => {
			const pending = response(dispatch);
			dispatch.postMessage({ type: 'end', attempt: 1 });
			assert.equal((await pending).type, 'drain');
		};
		dispatch.postMessage({ type: 'open', id: 1, attempt: 1 });
		await drain();
		for (const command of ['start', 'stop']) {
			const pending = new Set([-2, -1, 1, 2, 3, 4]);
			channel.postMessage(command);
			while (pending.size) {
				const [{ data }] = await once(channel, 'message', { signal: AbortSignal.timeout(5000) });
				assert(pending.delete(data.id), data.error);
			}
			if (command === 'start') {
				const admit = async (operationId, kind, limit, release) => {
					const pending = response(dispatch);
					dispatch.postMessage({ type: 'request', kind, operationId, limit });
					if (release !== undefined) { dispatch.postMessage({ type: 'release', operationId: release }); }
					assert.deepEqual(await pending, { type: 'admit', operationId });
				};
				await admit(1, 'query', 1);
				await admit(2, 'query', 1, 1);
				dispatch.postMessage({ type: 'release', operationId: 2 });
				const dataBarrier = async () => {
					const barrier = response(data.port1);
					data.port1.postMessage({ ...identity, type: 'authorize', operationId: 0, taskId: 1 });
					const { type, operationId } = await barrier;
					assert.deepEqual([type, operationId], ['authorization', 0]);
				};
				const rule = { id: 'profile-probe', definitionRevision: 1, settings: { revision: 'r1' } };
				const task = (operationId, sourceKind) => ({
					runId: 'profile-test', project: { key: 'profile' }, target: { targetKey: String(operationId), sourceKind },
					rules: [rule]
				});
				const flags = () => new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
				const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
				const OPEN = 0, UPDATING = 1, ISSUED = 2;
				await admit(3, 'metadata', 2);
				const deferred = task(3, 'metadata');
				data.port1.postMessage({ type: 'payload', operationId: 3, task: deferred, indices: [1] });
				await dataBarrier();
				assert.equal(Atomics.load(gate, 0), OPEN);
				Atomics.store(gate, 0, UPDATING);
				dispatch.postMessage({ type: 'permit', operationId: 3, targetKey: deferred.target.targetKey,
					runId: deferred.runId, rules: [{ id: rule.id, definitionRevision: rule.definitionRevision, settingsRevision: rule.settings.revision }],
					gate: gate.buffer, flags: flags(), measure: false });
				// The same Host channel orders permit before admit(4), after the first dispatch has deferred 3.
				await admit(4, 'query', 2);
				const execute4 = response(port1);
				dispatch.postMessage({ type: 'ready', operationId: 4, task: task(4, 'bsl'), flags: flags(), measure: false });
				const finish = (msg, operationId) => {
					assert.equal(msg.type, 'execute');
					assert.deepEqual([msg.generation, msg.workerInstanceId], [identity.generation, identity.workerInstanceId]);
					assert.equal(msg.operationId, operationId);
					assert.equal(msg.task.target.targetKey, String(operationId));
					assert(Number.isInteger(msg.taskId));
					assignments.set(operationId, msg.taskId);
					port1.postMessage({ type: 'finishedAssignment', generation: msg.generation, workerInstanceId: msg.workerInstanceId,
						operationId: msg.operationId, taskId: msg.taskId });
					dispatch.postMessage({ type: 'release', operationId });
				};
				const issued4 = await execute4;
				assert.equal(Atomics.load(gate, 0), UPDATING);
				finish(issued4, 4);
				const execute3 = response(port1);
				Atomics.store(gate, 0, OPEN);
				dispatch.postMessage({ type: 'wake', operationId: 3 });
				const issued3 = await execute3;
				assert.equal(Atomics.load(gate, 0), ISSUED);
				finish(issued3, 3);
				await drain();
			}
		}
		for (let i = 1; i <= 4; i++) { assert(JSON.parse(fs.readFileSync(path.join(dir, 'thread-' + i + '.json'))).profile); }
		assert(JSON.parse(fs.readFileSync(path.join(dir, 'thread--2.json'))).profile);
		const trace = JSON.parse(fs.readFileSync(path.join(dir, 'thread--1.json'), 'utf8'));
		assert(trace.profile);
		assert.deepEqual(trace.dispatch.filter(([name]) => name === 'life.initial').map(([, , ...id]) => id), [[1, 1]]);
		assert(trace.dispatch.some(([name, , , , status]) => name === 'step.initialDispatcher' && status === 'idle'));
		const operations = trace.dispatch.filter(([name, , id]) => name.startsWith('op.') && [1, 2].includes(id))
			.map(([name, , id, detail]) => [name, id, detail]);
		assert.deepEqual(operations, [
			['op.incoming', 1, 'query'], ['op.admit', 1, 1], ['op.incoming', 2, 'query'], ['op.release', 1, undefined],
			['op.admit', 2, 1], ['op.unblocked', 2, 1], ['op.release', 2, undefined]
		]);
		assert.deepEqual(trace.dispatch.filter(([name]) => name === 'op.ready').map(([, , id]) => id), [3, 4]);
		const assigned = trace.dispatch.filter(([name]) => name === 'wire.assigned');
		assert.deepEqual(assigned.map(([, , , , , , , detail]) => detail), [4, 3]);
		assert.deepEqual(assigned.map(([, , , , taskId]) => taskId), [assignments.get(4), assignments.get(3)]);
	} finally {
		channel.close();
		port1.close();
		await Promise.all([...workers, dispatch, dataWorker].map(w => w.terminate()));
		data.port1.close();
	}
}

function checkDiagnostics() {
	const clock = clockOffset(1000, 25, 1002);
	assert.deepEqual(clock, { offsetMs: 976, uncertaintyMs: 1 });
	const raw = { clock, resolutionMs: 40, timerWindows: [[980, 1005], [1040, 1095]], pendingDue: 1120,
		gc: [[20, 4, 1], [22, 5, 1], [30, 3, 1], [170, 10, 2], [174, 5, 0]] };
	const { gc, timer } = phaseDiagnostics(raw, 1000, 1150);
	assert.deepEqual(gc, { windows: [[1000, 1003], [1006, 1009], [1146, 1150]],
		byKind: { 1: 2, 2: 1 }, started: 2, uncertaintyMs: 1 });
	assert.deepEqual(timer, { resolutionMs: 40, windows: [[1000, 1005], [1040, 1095]], missed: 1, unobservedTailMs: 30 });
	assert.equal(phaseDiagnostics({ ...raw, gc: null }, 1000, 1150).gc, null);
	assert.deepEqual(phaseDiagnostics({ ...raw, gc: [] }, 1000, 1150).gc.windows, []);
}

function checkDispatch() {
	const rows = [
		['life.initial', 99, 7, 1], ['step.initialDispatcher', 99, null, null, 'idle'],
		['step.nextCall', 100, 2, 1], ['step.nextReturn', 101, 2, 1], ['step.discovered', 103, 2, 1, 1],
		['step.batchSend', 103, 2, 1, 1, 1], ['step.batchCallback', 104, 2, 1, 1],
		['op.incoming', 104, -1, 'bsl', 2, 1], ['op.admit', 105, -1, 1], ['op.prepareStart', 106, -1], ['op.preparedOnHost', 107, -1],
		['op.ready', 108, -1], ['op.assigned', 110, -1], ['wire.assigned', 110, 7, 1, 3, null, null, -1],
		['wire.assignmentPost', 110, 7, 1, 3], ['wire.assignmentSent', 111, 7, 1, 3], ['wire.execute', 112, 7, 1, 3, null, null, 'bsl'],
		['step.inventoryDone', 130, 2, 2], ['step.producerEnd', 131, 2],
		['wire.executionEnd', 135, 7, 1, 3], ['wire.send', 136, 7, 1, 3, null, 'result'],
		['wire.sent', 137, 7, 1, 3, null, 'result'], ['wire.callback', 140, 7, 1, 3, null, 'result'],
		['wire.restored', 141, 7, 1, 3, null, 'result'], ['wire.free', 142, 7, 1, 3],
		['op.acceptStart', 143, -1], ['op.acceptEnd', 145, -1, 'commit'], ['op.release', 147, -1],
		['step.drainAccepted', 148, 2], ['step.producerDrained', 149, 2], ['step.routesSettled', 150, null]
	];
	const request = (name, at, id, detail, rule, kind, size) => ['wire.' + name, at, 7, 1, 3, id, 'sourceRequest', detail, rule, kind, size];
	const response = (name, at, id, detail) => ['wire.' + name, at, 7, 1, 3, id, 'sourceResponse', detail];
	rows.push(
		request('send', 114, 1, null, 'fixture', 'readMetadataMembers', 5), request('sent', 117, 1),
		request('callback', 116, 1, 'host'), request('handle', 117, 1), request('sourceCall', 118, 1),
		request('sourceReturn', 119, 1), request('sourceOutcome', 122, 1, 'ok'), response('send', 123, 1, 'ok'),
		response('sent', 124, 1), response('callback', 125, 1, 'host'), response('settle', 126, 1, 'ok'),
		request('send', 115, 2, null, 'fixture', 'readMetadataOwner'), request('sent', 118, 2), request('abandoned', 129, 2),
		request('send', 120, 3, null, 'fixture', 'readRoleRights'), request('sendError', 124, 3),
		request('callback', 126, 4), request('callback', 127, 5), request('callback', 128, 5)
	);
	const phase = { start: 100, end: 151, workers: 1, window: 1, hot: true };
	const result = dispatchAnalysis(rows, phase, {
		clock: { offsetMs: 100, uncertaintyMs: 0 }, resolutionMs: 40, timerWindows: [[138, 142]], pendingDue: 178,
		gc: [[39, 2, 1]]
	});
	const { stages, window, marks } = result;
	assert.deepEqual(result.requestOutcomes, { scalar: { cancelled: 1, error: 1 }, batch: { ok: 1 }, unknown: { unknown: 1, ambiguous: 1 } });
	assert.equal(stages['source.fixture/batch.readMetadataMembers.request.post'].matched, 1);
	assert.equal(stages['source.fixture/batch.readMetadataMembers.request.delivery'].sum, 0);
	assert.deepEqual([stages['source.metadata.request.delivery'].matched, stages['source.metadata.request.delivery'].unmatched,
		stages['source.metadata.request.delivery'].p95, result.route.metadataViaHost, result.route.metadataFromBsl], [1, 2, 0, 1, 3]);
	const direct = dispatchAnalysis(rows.map(row => row[0] === 'wire.callback' && row[7] === 'host' ?
		[...row.slice(0, 7), 'data'] : row).concat([
			['op.dataPrepared', 108, -1], ['op.dataPayloadSeen', 109, -1], ['op.dataPayload', 109, -1],
			['op.dataPrepared', 145, -1], ['op.dataPayloadSeen', 146, -1],
			['op.dataPrepared', 147, -2], ['op.dataPayloadSeen', 148, -2],
		]), phase);
	assert.deepEqual(direct.stages['source.metadata.request.delivery'].p95, stages['source.metadata.request.delivery'].p95);
	assert.equal(direct.route.metadataViaHost, 0);
	assert.equal(direct.route.metadataViaData, 1);
	assert.equal(direct.route.metadataDirectAssignments, 1);
	assert.deepEqual(direct.route.metadataPayloads,
		{ sent: 3, received: 3, accepted: 1, assigned: 1, duplicateSends: 1, duplicateReceives: 1 });
	assert.equal(direct.route.sourceRoundTrips, 1);
	const store = dispatchAnalysis([
		['wire.assigned', 110, 7, 1, 3, null, null, -1], ['op.ready', 120, -2],
		request('send', 114, 1, 'data'), request('callback', 116, 1, 'data'), response('settle', 126, 1),
		request('send', 118, 2, 'data'), request('callback', 119, 2, 'data'), response('settle', 127, 2),
		['wire.send', 136, 7, 1, 3, null, 'result', 'store'], ['wire.sent', 137, 7, 1, 3, null, 'result', 'store'],
		['wire.callback', 140, 7, 1, 3, null, 'result', 'store']
	], phase);
	assert.equal(store.route.resultData, 'Worker→Store');
	assert.deepEqual(store.window.dataOpenMs, { '0/false': 14, '1/false': 6, '1/true': 7, '0/true': 24 });
	assert.equal(stages['source.fixture/batch.readMetadataMembers.request.callbackBeforeReturn'].sum, 1);
	assert.deepEqual(stages['source.request.delivery'].incomplete,
		{ cancelled: 1, postMessageThrew: 1, missingBoundary: 1, ambiguousIdentity: 1 });
	const post = stages['source.request.post'];
	assert.deepEqual([post.matched, post.sum, post.union, post.p50, post.p95, post.p99, post.max], [3, 10, 8, 3, 4, 4, 4]);
	assert.deepEqual(stages['result.delivery'].tailOverlap, { timer: 2, gc: 1 });
	assert.equal(window.initialWorkers, 1);
	assert.equal(window.peakWorkers, 1);
	assert.equal(result.route.initialDispatcher, 'idle');
	assert.equal(result.route.sourceRoundTrips, 1);
	assert.equal(result.route.results, 1);
	assert.equal(window.states['0/1/1/true/true/false'], 2);
	assert.equal(window.states['0/1/1/true/false/false'], 8);
	assert.equal(Object.values(window.states).reduce((total, ms) => total + ms, 0), 51);
	assert.equal(window.discoveryWithSpace, 2);
	assert.deepEqual([marks.inventoryDone, marks.resultCallback, marks.workerFree, marks.acceptEnd, marks.release, marks.scanReturned],
		[30, 40, 42, 45, 47, 51]);
	assert.deepEqual([stages['operation.accept'].sum, stages['operation.acceptToRelease'].sum], [2, 2]);
	assert.deepEqual([stages['operation.admitToPreparation'].sum, stages['operation.preparation'].sum], [1, 1]);
	assert.equal(result.chains[0].finishDependency, 'bslDrain');
	assert.equal(result.chains[0].provenUnblock, null);
	assert.equal(result.chains[0].segments.reduce((total, stage) => total + stage.ms, 0), 46);
	const partial = rows.filter(([name]) => name !== 'op.ready').map(row => row[0] === 'op.acceptStart' ? [row[0], 138, ...row.slice(2)] : row);
	const [chain] = dispatchAnalysis(partial, phase).chains;
	assert(chain.missing.some(({ to, reason }) => to === 'ready' && reason === 'missingBoundary'));
	assert(chain.missing.some(({ to, reason }) => to === 'acceptStart' && reason === 'outOfOrder'));
	assert(chain.missing.some(({ to, reason }) => to === 'acceptEnd' && reason === 'outOfOrder'));
	assert.deepEqual(chain.sharedFinish, { routesSettled: 50, scanReturned: 51 });
	return result;
}

function checkReleases() {
	const rows = [
		['op.admit', 101, 1, 12], ['op.prepareStart', 103, 1], ['op.preparedOnHost', 104, 1], ['op.release', 110, 1],
		['op.admit', 120, 2, 12], ['op.prepareStart', 121, 2], ['op.preparedOnHost', 122, 2], ['op.release', 130, 2],
		['op.incoming', 138, 3, 'query'], ['op.incomingCancelled', 139, 3],
		['op.admit', 140, 4, 12], ['op.release', 152, 4], ['op.admit', 141, 5, 12], ['op.release', 153, 6]
	];
	const result = dispatchAnalysis(rows, { start: 100, end: 151, workers: 4, window: 12, hot: true }, {
		clock: { offsetMs: 100, uncertaintyMs: 0 }, resolutionMs: 40, timerWindows: [[124, 128]], pendingDue: 164, gc: [[25, 1, 1]]
	});
	const gap = result.stages['operation.reservationUnmeasured'];
	assert.deepEqual([gap.matched, gap.unmatched, gap.sum, gap.union, gap.tailOverlap], [2, 2, 14, 14, { timer: 4, gc: 1 }]);
	assert.equal(result.stages['operation.admission'].incomplete.cancelled, 1);
	assert.deepEqual(result.releases, { afterReturn: 1, unobserved: 1 });
	assert.deepEqual([result.marks.release, result.marks.scanReturned, result.marks.releaseObserved], [30, 51, 52]);
	assert.equal(result.window.peakWorkers, 0);
}

function checkComparison(dir) {
	const { analyze, canonicalDigest, canonicalDigestBatches, cpuSampler, cpuSummary } = require('./comparison.cjs');
	assert.equal(canonicalDigest([{ a: 1, b: 2 }, 3]), canonicalDigest([3, { b: 2, a: 1 }]));
	assert.equal(canonicalDigestBatches([[3], [{ b: 2, a: 1 }, 3]]), canonicalDigest([{ a: 1, b: 2 }, 3, 3]));
	assert.notEqual(canonicalDigest([3]), canonicalDigest([3, 3]));
	assert.notEqual(canonicalDigest([{ a: [1, 2] }]), canonicalDigest([{ a: [2, 1] }]));
	const unavailable = cpuSampler(() => { throw Error('unavailable'); }, () => 1);
	unavailable.start();
	unavailable.stop();
	assert.equal(cpuSummary(unavailable.data, 1, 3).status, 'unavailable');
	assert.equal(cpuSummary({ status: 'available', samples: [[2, 0, 0], [4, 1, 0]] }, 1, 3).status, 'incomplete');

	const traces = [
		{ dispatch: [['wire.callback', 3, 1, 1, 1, 1, 'sourceRequest', 'data']], spans: [] },
		{ dispatch: [['life.initial', 0, 1, 1]], spans: [] },
		{ dispatch: [], spans: [] },
		{ dispatch: [
			['wire.send', 2, 1, 1, 1, 1, 'sourceRequest', 'data'],
			['wire.send', 3, 1, 1, 1, 2, 'sourceRequest', 'data'],
			['wire.settle', 5, 1, 1, 1, 1], ['wire.settle', 6, 1, 1, 1, 2]
		], spans: [['analysis.bsl', 4, 7], ['analysis.queries', 6, 8], ['rule.example', 1, 9, 'bsl']] }
	];
	fs.mkdirSync(dir);
	for (const [i, trace] of traces.entries()) { fs.writeFileSync(path.join(dir, 'thread-' + (i - 2) + '.json'), JSON.stringify(trace)); }
	const result = analyze(dir, { start: '1000000', end: '10000000', parameters: { workers: 1 } });
	const rule = result.rules['rule.example/bsl'];
	assert.deepEqual([rule.sum, rule.requestMs, rule.sharedMs, rule.sharedWithRequestMs, rule.outsideSharedAndRequestMs],
		[8, 4, 4, 2, 2]);
}

async function test() {
	const args = ['--config', 'local.json', '--out', 'out'];
	for (const modes of [[], ['--mode', 'wrong'], ['--mode', 'simple', '--mode', 'detailed']]) {
		assert.throws(() => options([...args, ...modes]));
	}
	assert.equal(options([...args, '--mode', 'compare']).workers, 4);
	assert.equal(options([...args, '--mode', 'compare', '--workers', '8']).workers, 8);
	assert.throws(() => options([...args, '--mode', 'compare', '--workers', '6']));
	assert.throws(() => options([...args, '--mode', 'detailed', '--workers', '8']));
	assert.throws(() => transform('workers/workerTransport', ''), /workers\/workerTransport: missing or ambiguous: const \{ task, taskId \} = msg;/);
	assert.throws(() => transform('workers/workerTransport', 'const { task, taskId } = msg;'.repeat(2)),
		/workers\/workerTransport: missing or ambiguous: const \{ task, taskId \} = msg;/);
	assert.throws(() => probes().verify(), /workers\/dispatcher|core\/bslProducer/);
	checkDiagnostics();
	const dispatchProfile = checkDispatch();
	checkReleases();
	const batches = batchStats([
		{ batch: ['readQueryTable', 1], ask: 1, reply: 2, answer: 3, failures: [] },
		{ batch: ['readQueryTable', 2], ask: 2, reply: 5, answer: 6, failures: [false] },
		{ batch: ['readMetadataMembers', 5], failures: true }, { ask: 1, reply: 2 },
	], { 'logical.readQueryTable': 5, 'logical.readMetadataMembers': 5 });
	assert.deepEqual(batches.readQueryTable, { logical: 5, hits: 2, items: 3, sent: 2, replies: 2, one: 1, two: 1,
		many: 0, max: 2, errors: 1, cancelled: 0, openMs: 6 });
	assert.deepEqual(batches.readMetadataMembers, { logical: 5, hits: 0, items: 5, sent: 1, replies: 0, one: 0, two: 0,
		many: 1, max: 5, errors: 0, cancelled: 5, openMs: 0 });
	const rows = [[2, 5], [1, 3], [7, 9], [3, 4]];
	assert.deepEqual(stats(rows, { overlap: [[4, 8]] }), { count: 4, sum: 8, p95: 3, max: 3, union: 6, overlap: 2 });
	const result = timeline(0, 10, 2, { live: [[1, 10], [2, 10]], busy: [[2, 6], [4, 8]], ready: [[1, 3]],
		requests: [...merge([[2, 5], [3, 6]]), [4, 7]], external: [[4, 9]], enumeration: [[1, 5]] });
	assert.deepEqual(result.times.map(t => t.ms), [4, 4, 2]);
	assert.deepEqual([result.freeReady, result.freeEmpty, result.allRequest], [2, 5, 2]);
	assert.deepEqual(result.times[2], { ms: 2, external: 2, enumeration: 1, allRequest: 2 });
	const report = markdown({ format: 1, mode: 'simple', elapsedMs: 1, result: { pairs: { identical: null }, issues: { identical: null } } });
	assert(report.includes('идентичность не доказана') && !/CPU|acceptIO|retryPairs/.test(report));
	const rowsDigest = { pairs: { sha256: 'a' }, issues: { sha256: 'b' } };
	const hot = markdown({ format: 1, mode: 'simple', hot: true, elapsedMs: 1, firstMs: null, warmup: rowsDigest, result: rowsDigest });
	assert(hot.includes('Горячий') && hot.includes('совпадение.') && hot.includes('issueBuckets'));
	const detailedData = { format: 1, mode: 'detailed', elapsedMs: 10, result: rowsDigest, occupancy: result,
		counters: { 'rights.bypass': 0, 'query.bypass': 98 }, operations: {}, marks: {}, diagnostics: {}, cpu: {},
		members: { histogram: {} }, compositions: { histogram: {} } };
	const legacy = markdown(detailedData);
	assert(!legacy.includes('rights.bypass') && legacy.includes('| query.bypass | 98 |'));
	assert.match(legacy, /Нет данных о новых границах/);
	const detailed = markdown({ ...detailedData, format: 2, elapsedMs: 51, dispatchProfile });
	for (const marker of ['callbackBeforeReturn', 'awaitOutcome', 'callbackToSettle', 'postMessageThrew',
		'| acceptEnd | 45.000 |', '| release | 47.000 |', '| scanReturned | 51.000 |']) { assert(detailed.includes(marker), marker); }
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-check-'));
	try {
		const errors = [{ code: 'sourceEnumerateFailed', message: 'test', projectKey: 'project',
			sourceKey: 'source', targetKey: 'target', ruleId: 'rule', uri: 'file:///test.xml' }];
		const unchecked = [{ ruleId: 'rule', targetKey: 'target', unchecked: [{ key: 'unknown', reason: 'test' }] }];
		fs.writeFileSync(path.join(tmp, 'scan.json'), JSON.stringify({ format: 1, mode: 'simple', elapsedMs: 1,
			result: { ...rowsDigest, errors: errors.length, errorDetails: errors }, uncheckedDetails: unchecked }));
		summarize(tmp);
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'exceptions.json'), 'utf8')), { errors, unchecked });
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'profile.json'), 'utf8')).result.errorDetails, errors);
		for (const mode of ['simple', 'detailed']) {
			assert.equal(options([...args, '--mode', mode]).mode, mode);
			const { worker, host, dispatcher } = await bundle(path.join(tmp, mode), mode);
			if (mode === 'detailed') { await checkHotWorkers(worker, dispatcher, tmp); }
			for (const [file, marker] of [[host, 'probe.observe'], [worker, '.msg("ask"'], [dispatcher, '.op("admit"']]) {
				const code = fs.readFileSync(file, 'utf8');
				for (const probe of ['trace.cjs', 'globalThis.profile75', marker]) {
					assert.equal(code.includes(probe), mode === 'detailed', probe);
				}
			}
			assert.match(fs.readFileSync(host, 'utf8'), /maxConcurrency > 12/);
		}
		checkComparison(path.join(tmp, 'compare-fixture'));
		await bundle(path.join(tmp, 'compare'), 'compare');
		const pair = path.join(tmp, 'pair');
		await bundle(pair, 'pair');
		const sourceLines = JSON.parse(fs.readFileSync(path.join(pair, 'out', 'source-lines.json'), 'utf8'));
		for (const key of ['workers/dispatcher', 'sources/metadata/dataReads', 'sources/metadata/queries/queryMetadataSource']) {
			assert(Array.isArray(sourceLines[key]) && sourceLines[key].length > 0, key);
		}
		const dir = path.join(tmp, 'detailed');
		fs.writeFileSync(path.join(dir, 'thread--1.json'), JSON.stringify({
			traceVersion: 1, spans: [], groups: [], layers: [], counters: {},
			events: [['assign', 1, 1, 1], ['assign', 4, 1, 2], ['done', 5, 1, 1], ['done', 8, 1, 2]],
			dispatch: [['wire.free', 3, 7, 1, 1], ['wire.free', 7, 7, 1, 2]]
		}));
		const { occupancy } = aggregate(dir, { start: '0', end: '10000000', hot: true, parameters: { workers: 1 } });
		assert.deepEqual(occupancy.times.map(t => t.ms), [5, 5]);
	} finally { fs.rmSync(tmp, { recursive: true }); }
}
test().then(() => console.log('Profile checks passed'));
