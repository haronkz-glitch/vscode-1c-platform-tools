const { merge } = require('./intervals.cjs');
const { stageCollector, addMessage, requestStages } = require('./delivery.cjs');
const { phaseDiagnostics } = require('./diagnostics.cjs');

const metadataRequestKinds = new Set(['readConfiguration', 'readCommonModuleFlags', 'listMetadata', 'readRoleRights',
	'readMetadataProperties', 'readMetadataRelations', 'readMetadataOwner', 'readMetadataMembers', 'resolveMetadataType',
	'readQueryTable', 'readQueryType']);

function payloadRoutes(events, operations) {
	const counts = new Map();
	for (const [name, , operationId] of events) {
		if (name !== 'op.dataPrepared' && name !== 'op.dataPayloadSeen') { continue; }
		const count = get(counts, operationId);
		const key = name === 'op.dataPrepared' ? 'sent' : 'received';
		count[key] = (count[key] ?? 0) + 1;
	}
	const totals = { sent: 0, received: 0, accepted: 0, assigned: 0, duplicateSends: 0, duplicateReceives: 0 };
	for (const [id, { sent = 0, received = 0 }] of counts) {
		const operation = operations.get(id);
		totals.sent += sent;
		totals.received += received;
		totals.duplicateSends += Math.max(0, sent - 1);
		totals.duplicateReceives += Math.max(0, received - 1);
		if ((operation?.dataPayload ?? null) !== null) {
			totals.accepted++;
			if ((operation.assigned ?? null) !== null) { totals.assigned++; }
		}
	}
	return totals;
}

function mark(table, event, time, detail) {
	if ((table[event] ?? null) !== null) { table.duplicate = true; }
	else {
		table[event] = time;
		if ((detail ?? null) !== null) { table[event + 'Detail'] = detail; }
	}
}

function get(map, key) {
	if (!map.has(key)) { map.set(key, {}); }
	return map.get(key);
}

function correlate(events) {
	const tasks = new Map(), operations = new Map(), steps = new Map(), requests = new Map(), life = [];
	for (const [name, t, a, b, c, d, type, detail, rule, kind, batchSize] of events) {
		const [scope, event] = name.split('.');
		if (scope === 'life') { life.push([event, t, a + '/' + b]); continue; }
		if (scope === 'op') {
			const op = get(operations, a);
			mark(op, event, t, b);
			if (event === 'incoming') { op.attempt = c; op.batch = d; }
			continue;
		}
		if (scope === 'step') {
			// An iterator step and a transmitted batch can have different sequence numbers.
			const record = get(steps, [a, event.startsWith('batch') ? 'batch' : 'step', b].join('/'));
			mark(record, event, t, c);
			record.attempt = a;
			continue;
		}
		const taskKey = [a, b, c].join('/');
		const task = get(tasks, taskKey);
		task.worker = a + '/' + b;
		task.taskId = c;
		if ((d ?? null) !== null) {
			const request = get(requests, taskKey + '/' + d);
			request.task = taskKey;
			const isMessage = ['send', 'sent', 'sendError', 'callback'].includes(event);
			if (isMessage) {
				const route = type === 'sourceResponse' ? 'response' : 'request';
				const envelope = request[route] ??= {};
				mark(envelope, event, t, detail);
				if (envelope.duplicate) { request.duplicate = true; }
				if ((rule ?? null) !== null) {
					request.kind = kind;
					request.label = rule + '/' + ((batchSize ?? null) !== null ? 'batch.' : 'scalar.') + kind;
					request.batch = (batchSize ?? null) !== null;
				}
			} else { mark(request, event, t, detail); }
			continue;
		}
		if (type === 'result') { mark(task.result ??= {}, event, t, detail); }
		else { mark(task, event, t, detail); }
	}
	for (const task of tasks.values()) {
		if ((task.assignedDetail ?? null) === null) { continue; }
		const op = get(operations, task.assignedDetail);
		if (op.task) { op.duplicate = true; }
		else { op.task = task; op.assigned = task.assigned; }
	}
	return { tasks, operations, steps, requests, life };
}

function stateTimeline(operations, tasks, life, steps, { start, end, window }, requests = new Map()) {
	const changes = [];
	function interval(name, a, b) {
		if ((a ?? null) === null || (b ?? null) === null || b <= a || a >= end || b <= start) { return; }
		changes.push([Math.max(start, a), name, 1], [Math.min(end, b), name, -1]);
	}
	const slots = new Map();
	const total = { occupied: 0, active: 0, reserved: 0, usable: 0, ready: 0, incoming: 0, discovering: 0, data: 0 };
	const dataOpenMs = {}, reads = new Map();
	for (const request of requests.values()) {
		if (request.duplicate || request.request?.callbackDetail !== 'data' || !(request.settle >= request.request.send)) { continue; }
		const slot = get(reads, tasks.get(request.task).worker);
		(slot.ranges ??= []).push([request.request.send, request.settle]);
	}
	for (const { ranges } of reads.values()) {
		for (const [a, b] of merge(ranges)) { interval('data', a, b); }
	}
	const initialWorkers = life.filter(([event]) => event === 'initial').length;
	for (const [event, t, key] of life.sort((a, b) => a[1] - b[1])) {
		if (event === 'registered' || event === 'initial') { slots.set(key, t); }
		else if (slots.has(key)) {
			interval('usable', slots.get(key), t);
			slots.delete(key);
		}
	}
	for (const at of slots.values()) { interval('usable', at, end); }
	for (const op of operations.values()) {
		interval('incoming', op.incoming, op.admit ?? op.incomingCancelled ?? end);
		interval('occupied', op.admit, op.release ?? end);
		interval('ready', op.ready, op.assigned ?? op.readyCancelled ?? end);
	}
	for (const t of tasks.values()) {
		interval('reserved', t.assigned, t.free ?? end);
		interval('active', t.execute, t.executionEnd ?? t.executionExit ?? t.free ?? end);
	}
	for (const step of steps.values()) { interval('discovering', step.nextReturn, step.discovered ?? step.inventoryDone ?? step.nextError ?? end); }
	const states = new Map();
	let cursor = start, discoveryWithSpace = 0, discoveryNoBacklogWithSpace = 0;
	let peakWindow = 0, peakWorkers = total.usable;
	for (const [at, name, delta] of [...changes, [end, 'occupied', 0]].sort((a, b) => a[0] - b[0])) {
		if (at > end) { break; }
		if (at > cursor) {
			const free = Math.max(0, total.usable - total.reserved);
			const key = [total.active, free, total.occupied, total.occupied >= window, total.ready > 0, total.incoming > 0].join('/');
			states.set(key, (states.get(key) ?? 0) + at - cursor);
			const dataKey = [total.data, total.ready > 0].join('/');
			dataOpenMs[dataKey] = (dataOpenMs[dataKey] ?? 0) + at - cursor;
			peakWindow = Math.max(peakWindow, total.occupied);
			peakWorkers = Math.max(peakWorkers, total.usable);
			if (total.discovering && total.occupied < window) {
				discoveryWithSpace += at - cursor;
				if (!total.incoming && !total.ready) { discoveryNoBacklogWithSpace += at - cursor; }
			}
		}
		total[name] += delta;
		cursor = at;
	}
	return { states: Object.fromEntries(states), dataOpenMs, discoveryWithSpace, discoveryNoBacklogWithSpace, initialWorkers, peakWindow, peakWorkers };
}

function operationStages(add, op) {
	const task = op.task;
	const reason = op.duplicate || task?.duplicate ? 'ambiguousIdentity' : op.workerOutcomeDetail === 'cancelled' ||
		op.acceptEndDetail === 'cancelled' || op.prepareAbortDetail === 'cancelled' || (op.readyCancelled ?? null) !== null ||
		(op.incomingCancelled ?? null) !== null ? 'cancelled' : op.prepareAbortDetail ?? 'missingBoundary';
	const lifetime = [
		['admitToPreparation', op.admit, op.prepareStart],
		['preparation', op.prepareStart, op.preparedOnHost],
		['preparedToReady', op.preparedOnHost, op.ready],
		['readyToAssignment', op.ready, op.assigned],
		['assignmentToExecution', op.assigned, task?.execute],
		['execution', task?.execute, task?.executionEnd ?? task?.executionExit],
		['executionToAccept', task?.executionEnd, op.acceptStart],
		['accept', op.acceptStart, op.acceptEnd],
		['acceptToRelease', op.acceptEnd, op.release]
	];
	const stages = [
		...lifetime, ['admission', op.incoming, op.admit],
		['reservation', op.admit, op.release],
		['computeEndToWorkerFree', task?.executionEnd, task?.free]
	];
	const validIdentity = reason !== 'ambiguousIdentity';
	for (const [name, a, b] of stages) { add('operation.' + name, validIdentity ? a : null, validIdentity ? b : null, reason); }
	if (validIdentity && (op.admit ?? null) !== null && (op.release ?? null) !== null && op.admit <= op.release) {
		const covered = merge(lifetime.flatMap(([, a, b]) =>
			(a ?? null) !== null && (b ?? null) !== null && a >= op.admit && b <= op.release && b >= a ? [[a, b]] : []));
		let cursor = op.admit;
		for (const [a, b] of covered) {
			if (a > cursor) { add('operation.reservationUnmeasured', cursor, a); }
			cursor = b;
		}
		if (op.release > cursor) { add('operation.reservationUnmeasured', cursor, op.release); }
	} else if (!validIdentity || (op.admit ?? null) !== null || (op.release ?? null) !== null) {
		add('operation.reservationUnmeasured', null, null, validIdentity && (op.admit ?? null) !== null && (op.release ?? null) !== null ? 'invertedBoundary' : reason);
	}
}

function lateChains(operations, steps, requests, start, end) {
	const latest = new Map();
	for (const request of requests.values()) {
		if (request.duplicate || (request.request?.send ?? null) === null || (request.settle ?? null) === null) { continue; }
		if (request.settle > (latest.get(request.task)?.settle ?? -Infinity)) { latest.set(request.task, request); }
	}
	return [...operations].filter(([, op]) => !op.duplicate && !op.task?.duplicate && !op.task?.result?.duplicate &&
		(op.admit ?? null) !== null && (op.release ?? null) !== null && (op.task?.result?.callback ?? null) !== null && (op.acceptEnd ?? null) !== null)
		.sort(([, a], [, b]) => b.release - a.release).slice(0, 5)
		.map(([id, op]) => {
			const task = op.task;
			const key = task.worker + '/' + task.taskId;
			const request = latest.get(key);
			const batch = steps.get([op.attempt, 'batch', op.batch].join('/'));
			const discovered = batch && steps.get([op.attempt, 'step', batch.batchSendDetail].join('/'))?.discovered;
			const barrier = steps.get([op.attempt, 'step', null].join('/'));
			const finishDependency = (barrier?.producerDrained ?? null) !== null && op.release <= barrier.drainAccepted ? 'bslDrain' : 'unproven';
			const points = [
				...((op.attempt ?? null) !== null ? [
					['discovered', discovered], ['batchSend', batch?.batchSend], ['batchCallback', batch?.batchCallback]
				] : []), ['incoming', op.incoming],
				['admit', op.admit], ['prepareStart', op.prepareStart], ['preparedOnHost', op.preparedOnHost], ['ready', op.ready],
				['assigned', op.assigned], ['execute', task.execute],
				...(request ? [['requestSent', request.request.send], ['requestSettled', request.settle]] : []),
				['resultCallback', task.result.callback], ...(task.result.callbackDetail === 'store' ?
					[['acceptStart', op.acceptStart], ['restored', task.result.restored]] : [['restored', task.result.restored], ['acceptStart', op.acceptStart]]),
				['acceptEnd', op.acceptEnd], ['release', op.release],
				...(finishDependency === 'bslDrain' ? [['drainAccepted', barrier.drainAccepted], ['producerDrained', barrier.producerDrained]] : [])
			];
			const segments = [], missing = [];
			let lastEnd = start;
			for (let i = 1; i < points.length; i++) {
				const [from, a] = points[i - 1], [to, b] = points[i];
				if ((a ?? null) === null || (b ?? null) === null) { missing.push({ from, to, reason: 'missingBoundary' }); }
				else if (b < a || a < lastEnd) { missing.push({ from, to, reason: 'outOfOrder' }); }
				else {
					segments.push({ from, to, ms: b - a });
					lastEnd = b;
				}
			}
			const finalRelease = [...operations].find(([, next]) => next.unblockedDetail === id);
			const routesSettled = steps.get('/step/')?.routesSettled;
			return { operation: id, points: Object.fromEntries(points.map(([k, t]) => [k, (t ?? null) === null ? null : t - start])),
				segments, missing, sharedFinish: { routesSettled: (routesSettled ?? null) === null ? null : routesSettled - start, scanReturned: end - start },
				provenUnblock: finalRelease?.[0] ?? null, requestOnTask: request?.label ?? null,
				finishDependency };
		});
}

function dispatchAnalysis(events, phase, rawHost) {
	const { start, end } = phase;
	const raw = phaseDiagnostics(rawHost, start, end);
	const collector = stageCollector({
		timer: raw.timer ? merge(raw.timer.windows) : null, gc: raw.gc ? merge(raw.gc.windows) : null
	});
	const { add } = collector;
	const { tasks, operations, steps, requests, life } = correlate(events.filter(([name, at]) =>
		at <= end && (at >= start || name === 'life.initial' || name === 'step.initialDispatcher')));
	const requestOutcomes = { scalar: {}, batch: {}, unknown: {} }, resultOutcomes = {}, outcomes = {};
	for (const request of requests.values()) {
		request.metadata = metadataRequestKinds.has(request.kind) ||
			request.kind === 'readTarget' && tasks.get(request.task).executeDetail === 'metadata';
		const outcome = requestStages(add, request);
		const counts = requestOutcomes[(request.batch ?? null) === null ? 'unknown' : request.batch ? 'batch' : 'scalar'];
		counts[outcome] = (counts[outcome] ?? 0) + 1;
	}
	for (const task of tasks.values()) {
		if (!task.result && (task.assigned ?? null) === null) { continue; }
		const r = task.result ?? {};
		const opOutcome = operations.get(task.assignedDetail)?.workerOutcomeDetail;
		const outcome = r.duplicate || task.duplicate ? 'ambiguous' : (r.sendError ?? null) !== null ? 'postMessageThrew' :
			opOutcome ?? task.executionExitDetail ?? ((r.restored ?? null) !== null ? 'ok' : 'unobserved');
		resultOutcomes[outcome] = (resultOutcomes[outcome] ?? 0) + 1;
		const reason = r.duplicate ? 'ambiguousIdentity' : (r.sendError ?? null) !== null ? 'postMessageThrew' :
			outcome === 'unobserved' || outcome === 'ok' ? 'missingBoundary' : outcome;
		const capture = (name, a, b) => add(name, r.duplicate ? null : a, r.duplicate ? null : b, reason);
		addMessage(capture, 'result', r, reason);
		capture('result.restore', r.callback, r.restored);
		addMessage(add, 'dispatcher.assignment', { send: task.assignmentPost, sent: task.assignmentSent,
			sendError: task.assignmentError, callback: task.execute }, reason);
	}
	for (const op of operations.values()) {
		operationStages(add, op);
		const outcome = op.acceptEndDetail ?? op.workerOutcomeDetail ?? op.prepareAbortDetail ??
			((op.incomingCancelled ?? null) !== null || (op.readyCancelled ?? null) !== null ? 'cancelled' : 'unobserved');
		outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
	}
	for (const step of steps.values()) {
		if ((step.nextCall ?? null) !== null) {
			add('discovery.nextCall', step.nextCall, step.nextReturn ?? step.nextError);
			add('discovery.nextWait', step.nextReturn, step.discovered ?? step.inventoryDone ?? step.nextError,
				(step.nextError ?? null) !== null ? 'error' : 'missingBoundary');
		}
		if ((step.batchSend ?? null) !== null || (step.batchCallback ?? null) !== null) { add('discovery.batchDelivery', step.batchSend, step.batchCallback); }
	}
	const last = (key, records) => {
		let at;
		for (const record of records) { if ((record?.[key] ?? null) !== null) { at = Math.max(at ?? start, record[key]); } }
		return (at ?? null) === null ? null : at - start;
	};
	const marks = {
		inventoryDone: last('inventoryDone', steps.values()), producerEnd: last('producerEnd', steps.values()),
		resultSent: last('send', [...tasks.values()].map(t => t.result)), resultCallback: last('callback', [...tasks.values()].map(t => t.result)),
		acceptEnd: last('acceptEnd', operations.values()), release: last('release', operations.values()),
		workerFree: last('free', tasks.values()), drainAccepted: last('drainAccepted', steps.values()),
		producerDrained: last('producerDrained', steps.values()), routesSettled: last('routesSettled', steps.values()), scanReturned: end - start
	};
	const lateReleases = new Set();
	marks.releaseObserved = marks.release;
	for (const [name, at, id] of events) {
		if (name !== 'op.release' || at <= end) { continue; }
		const op = operations.get(id);
		if ((op?.admit ?? null) !== null && (op.release ?? null) === null) {
			lateReleases.add(id);
			marks.releaseObserved = Math.max(marks.releaseObserved ?? 0, at - start);
		}
	}
	if (raw.timer) { for (const [a, b] of raw.timer.windows) { add('host.timerDelay', a, b); } }
	if (raw.gc) { for (const [a, b] of raw.gc.windows) { add('host.gc', a, b); } }
	const physical = x => (x?.send ?? null) !== null && (x?.sent ?? null) !== null && (x?.callback ?? null) !== null && !x.duplicate;
	const sourceRequests = [...requests.values()].filter(r => !r.duplicate && physical(r.request)).length;
	const sourceResponse = r => !r.duplicate && physical(r.response) && ['host', 'data'].includes(r.response.callbackDetail);
	const sourceResponses = [...requests.values()].filter(sourceResponse).length;
	const sourceRoundTrips = [...requests.values()].filter(r => !r.duplicate && physical(r.request) &&
		sourceResponse(r)).length;
	const results = [...tasks.values()].filter(t => physical(t.result));
	const metadataPayloads = payloadRoutes(events, operations);
	const route = {
		metadataViaHost: [...requests.values()].filter(r => r.metadata && r.request?.callbackDetail === 'host').length,
		metadataViaData: [...requests.values()].filter(r => r.metadata && r.request?.callbackDetail === 'data').length,
		metadataFromBsl: [...requests.values()].filter(r => r.metadata && tasks.get(r.task).executeDetail === 'bsl').length,
		metadataPreparedOnHost: [...operations.values()].filter(op => op.preparedOnHostDetail === 'metadata').length,
		metadataDirectAssignments: metadataPayloads.sent || metadataPayloads.received ? metadataPayloads.assigned : null,
		metadataPayloads,
		dispatcherAssignments: [...tasks.values()].filter(t => (t.assigned ?? null) !== null && (t.execute ?? null) !== null).length,
		directAssignments: events.filter(([name]) => name === 'op.directAssignment').length,
		bslBatches: [...steps.values()].filter(step => (step.batchCallback ?? null) !== null).length,
		admissionLimits: [...new Set([...operations.values()].filter(op => (op.admit ?? null) !== null).map(op => op.admitDetail))],
		sourceRequests, sourceResponses, sourceRoundTrips, results: results.length,
		requestData: sourceRoundTrips ? [...new Set([...requests.values()].filter(sourceResponse)
			.map(r => r.response.callbackDetail === 'data' ? 'Worker↔Data' : 'Worker↔Host'))].join(', ') : null,
		resultData: results.length ? [...new Set(results.map(t => t.result.callbackDetail === 'store' ? 'Worker→Store' : 'Worker→Host'))].join(', ') : null,
		initialDispatcher: steps.get('/step/')?.initialDispatcherDetail ?? null,
		intermediateResponses: [...requests.values()].filter(r => r.response?.callbackDetail === 'dispatcher').length
	};
	return {
		version: 1, route, stages: collector.summarize(), marks, requestOutcomes, resultOutcomes, outcomes,
		releases: {
			afterReturn: lateReleases.size,
			unobserved: [...operations].filter(([id, op]) => (op.admit ?? null) !== null && (op.release ?? null) === null && !lateReleases.has(id)).length
		},
		window: stateTimeline(operations, tasks, life, steps, phase, requests),
		timer: raw.timer && { resolutionMs: raw.timer.resolutionMs, missed: raw.timer.missed, samples: raw.timer.windows.length,
			unobservedTailMs: raw.timer.unobservedTailMs },
		gc: raw.gc && { events: raw.gc.windows.length, started: raw.gc.started, byKind: raw.gc.byKind, uncertaintyMs: raw.gc.uncertaintyMs },
		chains: lateChains(operations, steps, requests, start, end)
	};
}

module.exports = { correlate, stateTimeline, dispatchAnalysis };
