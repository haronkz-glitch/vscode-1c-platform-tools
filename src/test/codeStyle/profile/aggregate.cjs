const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const { sum, merge, overlap, stats } = require('./intervals.cjs');
const { dispatchAnalysis } = require('./dispatchAnalysis.cjs');

// Both request and assignment counts are per instance, not per outstanding Promise.
function timeline(start, end, size, intervals) {
	const changes = [];
	for (const [kind, rows] of Object.entries(intervals)) {
		for (const [a, b] of rows) { changes.push([a, kind, 1], [b, kind, -1]); }
	}
	changes.push([end, 'end', 0]);
	const active = { busy: 0, live: 0, ready: 0, requests: 0, external: 0, enumeration: 0 };
	const times = Array.from({ length: size + 1 }, () => ({ ms: 0, external: 0, enumeration: 0, allRequest: 0 }));
	let cursor = start, freeReady = 0, freeEmpty = 0, allRequest = 0;
	for (const [t, kind, delta] of changes.sort((a, b) => a[0] - b[0])) {
		assert(t >= start && t <= end, kind);
		const dt = t - cursor;
		if (dt) {
			const current = times[active.busy];
			current.ms += dt;
			if (active.external) { current.external += dt; }
			if (active.enumeration) { current.enumeration += dt; }
			if (active.requests === size) { current.allRequest += dt; allRequest += dt; }
			if (active.live > active.busy) {
				if (active.ready) { freeReady += dt; }
				else { freeEmpty += dt; }
			}
		}
		if (delta) { active[kind] += delta; }
		cursor = t;
	}
	assert(Math.abs(times.reduce((s, v) => s + v.ms, 0) - (end - start)) < .001);
	return { times, freeReady, freeEmpty, allRequest };
}

function cpuSummary(profile, bundle) {
	const nodes = new Map(profile.nodes.map(n => [n.id, n.callFrame]));
	const functions = new Map();
	let probes = 0, own = 0;
	for (const id of profile.samples) {
		const { url, functionName, lineNumber } = nodes.get(id);
		if (/[\\/](trace|dispatchTrace|diagnostics)\.cjs$/.test(url)) { probes++; continue; }
		if (!url.endsWith(bundle.name) || !bundle.modules[lineNumber]) { continue; }
		const label = bundle.modules[lineNumber] + ':' + (functionName || '<anonymous>') + '@' + (lineNumber + 1);
		functions.set(label, (functions.get(label) ?? 0) + 1);
		own++;
	}
	assert(profile.samples.length, 'No CPU samples');
	return { samples: profile.samples.length, probes, own,
		top: Object.fromEntries([...functions].sort((a, b) => b[1] - a[1]).slice(0, 25)) };
}
function modules(dir, name) {
	let current;
	const modules = fs.readFileSync(path.join(dir, 'out', name), 'utf8').split('\n').map(line => {
		if (line.startsWith('// ')) { current = line.match(/^\/\/ src\/features\/codeStyle\/(.+)\.ts\s*$/)?.[1]; }
		return current;
	});
	return { name, modules };
}

function batchStats(requests, counters) {
	const result = {};
	for (const kind of ['readQueryTable', 'readMetadataMembers']) {
		const logical = counters['logical.' + kind] ?? 0;
		result[kind] = { logical, hits: logical, items: 0, sent: 0, replies: 0, one: 0, two: 0, many: 0,
			max: 0, errors: 0, cancelled: 0, openMs: 0 };
	}
	for (const r of requests) {
		if (!r.batch) { continue; }
		const [kind, size] = r.batch;
		const row = result[kind];
		row.sent++;
		row.items += size;
		row.hits -= size;
		row[size === 1 ? 'one' : size === 2 ? 'two' : 'many']++;
		row.max = Math.max(row.max, size);
		if ((r.reply ?? null) !== null) { row.replies++; }
		if ((r.answer ?? null) !== null) { row.openMs += r.answer - r.ask; }
		if (Array.isArray(r.failures)) {
			for (const cancelled of r.failures) { row[cancelled ? 'cancelled' : 'errors']++; }
		} else {
			row[r.failures === false ? 'errors' : 'cancelled'] += size;
		}
	}
	return result;
}

function aggregate(dir, data) {
	const start = Number(data.start) / 1e6, end = Number(data.end) / 1e6;
	const size = data.parameters.workers;
	const ops = new Map(), cpu = {}, counters = { acceptIO: 0, inventoryRetry: 0, retryPairs: 0,
		'rights.shared': 0, 'query.shared': 0, 'query.sharedTypes': 0, 'rights.cached': 0, 'query.cached': 0,
		'query.reread': 0, 'query.rereadTypes': 0, 'query.bypass': 0 };
	const tasks = new Map(), requests = new Map(), workers = new Map();
	const memberGroups = new Map(), compositions = new Map();
	const open = Array.from({ length: size }, () => []);
	const marks = {};
	const dispatch = [], currentTrace = new Set(), unavailableThreads = [];
	const bundle = modules(dir, 'worker.cjs');
	function add(name, a, b) {
		if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { return; }
		if (!ops.has(name)) { ops.set(name, []); }
		ops.get(name).push([a, b]);
	}
	function frequency(map, key) {
		const value = JSON.stringify(key);
		map.set(value, (map.get(value) ?? 0) + 1);
	}
	let prepared = 0, returned = 0;
	const threads = new Set(Array.from({ length: size + 2 }, (_, i) => i - 1));
	for (const file of fs.readdirSync(dir)) {
		const match = /^thread-(-2|[1-9]\d*)\.json$/.exec(file);
		if (match) { threads.add(Number(match[1])); }
	}
	for (const i of threads) {
		const file = path.join(dir, 'thread-' + i + '.json');
		const name = i === -2 ? 'Data' : i === -1 ? 'Dispatcher' : i ? 'Worker' + i : 'Host';
		if (!fs.existsSync(file)) { unavailableThreads.push(name); continue; }
		const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
		if (raw.profile?.samples?.length) { cpu[name] = cpuSummary(raw.profile, i === -1 ? modules(dir, 'dispatcher.cjs') : i ? bundle : modules(dir, 'host.cjs')); }
		if (raw.traceVersion === 1) {
			currentTrace.add(i);
			for (const row of raw.dispatch) { dispatch.push(row); }
		}
		for (const [k, v] of Object.entries(raw.counters)) { counters[k] = (counters[k] ?? 0) + v; }
		for (const [version, section, n, m] of raw.groups) {
			frequency(memberGroups, [version, section?.toLowerCase()]);
			prepared += n;
			returned += m;
		}
		for (const layers of raw.layers) { frequency(compositions, layers); }
		for (const [name, a, b] of raw.spans) { add(name, a, b); }
		for (const [name, t, worker, task, request, rule, kind] of raw.events) {
			if (name === 'batch' || name === 'inventory') { marks[name] ??= t - start; continue; }
			const map = (request ?? null) !== null ? requests : (task ?? null) !== null ? tasks : workers;
			const key = [worker, task, request].join('/');
			if (!map.has(key)) { map.set(key, { worker }); }
			const record = map.get(key);
			assert(!Object.hasOwn(record, name), 'Duplicate event: ' + name);
			record[name] = t;
			if (name === 'assign' && rule === 'bsl') { marks.assignment ??= t - start; }
			if (name === 'ask') {
				if (Array.isArray(kind)) { record.batch = kind; }
				record.label = rule + '/' + (record.batch ? 'readKnownBatch.' + kind[0] : kind);
			}
			if (name === 'reply') { record.failures = rule; }
			if (name === 'receive') { record.route = rule; }
		}
		// The next assignment can start before Host finishes processing the previous result.
		if (i === -1 && raw.traceVersion === 1) {
			for (const [event, at, , worker, task] of raw.dispatch) {
				if (event !== 'wire.free') { continue; }
				const assignment = tasks.get([worker, task, null].join('/'));
				if (assignment) { assignment.free = at; }
			}
		}
	}
	for (const w of workers.values()) { add('worker.start', w.spawn, w.ready); }
	for (const t of tasks.values()) {
		add('worker.assigned', t.assign, t.free ?? t.done);
		add('worker.dispatch', t.assign, t.send);
		add('worker.delivery', t.send, t.begin);
		add('worker.execute', t.begin, t.return);
		add('worker.result', t.return, t.result);
		add('worker.restore', t.result, t.done);
		if ((t.result ?? null) !== null) { marks.lastResult = Math.max(marks.lastResult ?? 0, t.result - start); }
	}
	for (const r of requests.values()) {
		if ((r.ask ?? null) === null || (r.answer ?? null) === null) { continue; }
		if (!open[r.worker - 1]) { open[r.worker - 1] = []; }
		open[r.worker - 1].push([r.ask, r.answer]);
		for (const [stage, a, b] of [[r.route === 'data' ? 'toData' : 'toHost', r.ask, r.receive], [r.route ?? 'host', r.receive, r.reply],
			['toWorker', r.reply, r.answer], ['open', r.ask, r.answer]]) {
			add('request.' + stage, a, b);
			add('byRule.' + r.label + '/' + stage, a, b);
		}
	}
	marks.tail = (marks.lastResult ?? null) === null ? null : data.elapsedMs - marks.lastResult;
	if (!data.hot && workers.size && [...workers.values()].every(w => (w.spawn ?? null) !== null && (w.ready ?? null) !== null)) {
		marks.poolStart = Math.min(...[...workers.values()].map(w => w.spawn)) - start;
		marks.poolReady = Math.max(...[...workers.values()].map(w => w.ready)) - start;
	}
	const collect = prefix => merge([...ops].filter(([k]) => k.startsWith(prefix)).flatMap(([, rows]) => rows));
	const external = collect('external.'), enumeration = collect('enumerate.');
	const intervals = {
		busy: ops.get('worker.assigned') ?? [], live: data.hot ? Array(size).fill([start, end]) : [...workers.values()].filter(w => (w.ready ?? null) !== null).map(w => [w.ready, end]),
		ready: ops.get('queue.ready') ?? [], requests: open.flatMap(merge), external, enumeration
	};
	const occupancy = timeline(start, end, size, intervals);
	const operations = Object.fromEntries([...ops].sort(([a], [b]) => a.localeCompare(b))
		.map(([name, rows]) => [name, stats(rows, { external, enumeration })]));
	for (const area of ['rights', 'query']) {
		for (const route of ['cached', 'loader']) {
			const key = area + '.' + route;
			counters[key] = operations[key]?.count ?? 0;
		}
	}
	const repeats = map => {
		const histogram = {};
		for (const n of map.values()) { histogram[n] = (histogram[n] ?? 0) + 1; }
		return { distinct: map.size, histogram };
	};
	const dispatchProfile = currentTrace.has(0) && currentTrace.has(-1) ?
		dispatchAnalysis(dispatch, { start, end, hot: data.hot, workers: size, window: data.parameters.window },
			data.diagnostics?.hostTimeline) : null;
	if (dispatchProfile) {
		dispatchProfile.unavailableThreads = unavailableThreads;
		dispatchProfile.route.verified = dispatchProfile.route.dispatcherAssignments > 0 && !dispatchProfile.route.directAssignments &&
			!dispatchProfile.route.intermediateResponses && dispatchProfile.route.sourceRoundTrips > 0 &&
			dispatchProfile.route.results > 0 && !unavailableThreads.length &&
			dispatchProfile.route.bslBatches > 0 && dispatchProfile.route.admissionLimits.length === 1 &&
			dispatchProfile.route.admissionLimits[0] === data.parameters.window && dispatchProfile.window.peakWorkers === size &&
			(!data.hot || (dispatchProfile.window.initialWorkers === size && dispatchProfile.route.initialDispatcher === 'idle'));
	}
	return { operations, batches: batchStats(requests.values(), counters), counters, marks, occupancy, cpu, dispatchProfile, members: { ...repeats(memberGroups), prepared, returned },
		compositions: repeats(compositions), externalMs: sum(external), enumerationMs: sum(enumeration),
		concurrentMs: overlap(external, enumeration) };
}
module.exports = { aggregate, batchStats, timeline, stats, sum, merge, overlap };
