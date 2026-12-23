const assert = require('node:assert/strict');
const { recorder, time } = require('./dispatchTrace.cjs');
const { observeHost } = require('./diagnostics.cjs');

const repetitions = 7;
const operations = 20_000;
const ruleId = 'fixture';
const known = { kind: 'readMetadataMembers' };
const batch = { kind: 'readKnownBatch', items: [known, known] };
const initial = { generation: 1, workerInstanceId: 1 };

async function pass(enabled) {
	const rows = [];
	const probe = enabled ? recorder(rows) : undefined;
	const observer = enabled ? observeHost() : undefined;
	let checksum = 0;
	const scan = { ...initial };
	probe?.scan(1, scan);
	const attempt = probe?.attempt(scan);
	const start = time();
	try {
		probe?.life('registered', initial);
		for (let n = 1; n <= operations; n++) {
			const id = -n;
			const assignment = { ...initial, operationId: id, taskId: n };
			const execute = { ...assignment, type: 'execute' };
			const request = { ...assignment, type: 'sourceRequest', requestId: 1, ruleId, request: n % 2 ? batch : known };
			const response = { ...assignment, type: 'sourceResponse', requestId: 1 };
			const result = { ...assignment, type: 'result' };
			const committed = [result];
			probe?.step('nextCall', attempt, n);
			probe?.step('nextReturn', attempt, n);
			probe?.step('discovered', attempt, n, 1);
			probe?.batch(attempt, n, 1);
			probe?.step('batchCallback', attempt, n, 1);
			probe?.op('incoming', id, 'bsl', attempt, n);
			probe?.op('admit', id, 12);
			probe?.op('prepareStart', id, 'bsl', 'fixture');
			probe?.op('preparedOnHost', id);
			probe?.op('ready', id);
			probe?.wire('assigned', assignment, id);
			probe?.wire('assignmentPost', assignment);
			probe?.wire('assignmentSent', assignment);
			probe?.wire('execute', execute);
			probe?.wire('send', request);
			probe?.wire('sent', request);
			probe?.wire('callback', request);
			probe?.wire('handle', request);
			probe?.wire('sourceCall', request);
			checksum += request.request.items?.length ?? 1;
			probe?.wire('sourceReturn', request);
			probe?.wire('sourceOutcome', request, 'ok');
			probe?.wire('send', response, 'ok');
			probe?.wire('sent', response);
			probe?.wire('callback', response, 'host');
			probe?.wire('settle', response, 'ok');
			probe?.wire('executionEnd', assignment);
			probe?.wire('send', result);
			probe?.wire('sent', result);
			probe?.wire('executionExit', assignment);
			probe?.wire('callback', result);
			probe?.wire('restored', result);
			probe?.op('workerOutcome', id, 'ok');
			probe?.wire('free', assignment);
			probe?.op('acceptStart', id);
			probe?.commitResult(committed, 'commit');
			probe?.op('acceptEnd', id, probe.commitOutcome(committed));
			probe?.op('release', id);
			if (n < operations) { probe?.op('unblocked', id - 1, id); }
			if (n % 512 === 0) { await new Promise(resolve => setImmediate(resolve)); }
		}
		probe?.step('inventoryDone', attempt, operations + 1);
		probe?.step('producerEnd', attempt);
		probe?.step('drainSent', attempt, null, 0);
		probe?.step('drainCallback', attempt, null, 0);
		probe?.step('drainAccepted', attempt, null, 0);
		probe?.step('producerDrained', attempt);
		probe?.step('routesSettled', null);
		probe?.life('exit', initial);
		const elapsedMs = time() - start;
		assert.equal(checksum, operations * 1.5);
		return { elapsedMs, events: rows.length };
	} finally { observer?.dispose(); }
}

async function measure() {
	const baseline = [], instrumented = [];
	await pass(false);
	await pass(true);
	for (let n = 0; n < repetitions; n++) {
		for (const enabled of n % 2 ? [true, false] : [false, true]) {
			(enabled ? instrumented : baseline).push(await pass(enabled));
		}
	}
	const median = rows => rows.map(row => row.elapsedMs).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
	const baselineMs = median(baseline), instrumentedMs = median(instrumented);
	return {
		node: process.version, platform: process.platform, repetitions, operations, events: instrumented[0].events,
		baseline, instrumented, baselineMs, instrumentedMs, deltaMs: instrumentedMs - baselineMs,
		nsPerEvent: (instrumentedMs - baselineMs) * 1e6 / instrumented[0].events
	};
}

if (require.main === module) { measure().then(data => console.log(JSON.stringify(data, null, 2))).catch(error => {
	console.error(error);
	process.exitCode = 1;
}); }

module.exports = { measure };
