'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { Session } = require('node:inspector');
const { SourceMap } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { time } = require('./dispatchTrace.cjs');
const { observeHost } = require('./diagnostics.cjs');
const { PackedRows } = require('./packedRows.cjs');

function command(session, name, params = {}) {
	let result, completed = false;
	session.post('Profiler.' + name, params, (error, data) => {
		if (error) { throw error; }
		result = data;
		completed = true;
	});
	if (!completed) { throw Error('Profiler command was asynchronous: ' + name); }
	return result;
}

function startProfile(session, clock) {
	command(session, 'enable');
	command(session, 'setSamplingInterval', { interval: 5000 });
	clock.startBefore = time();
	command(session, 'start');
	clock.startAfter = time();
}

function clockBounds(clock, profile) {
	const lower = Math.max(clock.startBefore - profile.startTime / 1000, clock.stopBefore - profile.endTime / 1000);
	const upper = Math.min(clock.startAfter - profile.startTime / 1000, clock.stopAfter - profile.endTime / 1000);
	return lower <= upper ? { offsetMs: (lower + upper) / 2, uncertaintyMs: (upper - lower) / 2 } : null;
}

function locations(profile, dir = path.join(process.env.PROFILE_DIR, 'out')) {
	const maps = new Map();
	const lines = JSON.parse(fs.readFileSync(path.join(dir, 'source-lines.json'), 'utf8'));
	for (const { callFrame: frame } of profile.nodes) {
		const base = /(?:^|[\\/])(host|worker|dispatcher)\.cjs$/.exec(frame.url)?.[0].replace(/^[\\/]/, '');
		if (base) {
			if (!maps.has(base)) {
				maps.set(base, new SourceMap(JSON.parse(fs.readFileSync(path.join(dir, base + '.map'), 'utf8'))));
			}
			const point = maps.get(base).findEntry(frame.lineNumber, frame.columnNumber);
			const original = point.originalSource;
			const file = original?.startsWith('file:') ? fileURLToPath(original) : original && path.resolve(dir, original);
			const source = file && path.relative(path.resolve(__dirname, '../../../..'), file).replaceAll('\\', '/');
			const stable = source === 'host.cjs' || source?.startsWith('src/') || source?.startsWith('node_modules/');
			if (stable) {
				const key = source.startsWith('src/features/codeStyle/') ? source.slice(23, -3) :
					source === 'src/features/metadata/mdSparrowResident.ts' ? '../metadata/mdSparrowResident' : null;
				frame.source = source;
				frame.sourceLine = lines[key]?.[point.originalLine] ?? point.originalLine + 1;
				frame.sourceLineKind = lines[key] ? 'instrumented-to-source-anchor' : 'source';
			}
			frame.url = base;
		} else if (frame.url.startsWith('node:')) {
			// Node built-ins have reproducible names.
		} else {
			const diagnostic = /(?:^|[\\/])(trace|pairTrace|dispatchTrace|comparison|diagnostics|packedRows)\.cjs$/.exec(frame.url);
			frame.url = diagnostic ? 'profile/' + diagnostic[1] + '.cjs' : '';
			if (!diagnostic && frame.functionName && !/^\([^)]*\)$/.test(frame.functionName)) {
				frame.functionName = '<unmapped>';
			}
		}
	}
	return profile;
}

function requestKey(msg, request = msg.requestId) {
	return [msg.generation, msg.workerInstanceId, msg.taskId, request].join('/');
}

function recorder() {
	const rows = new PackedRows();
	const context = new AsyncLocalStorage();
	const promises = new WeakMap(), jobs = new WeakMap(), processes = new WeakMap();
	const batchItems = new WeakMap();
	let sequence = 0, assignment, observer, freed;
	const add = (name, ...values) => rows.push([name, time(), ...values]);
	const identity = (map, item) => {
		let id = map.get(item);
		if (!id) { id = ++sequence; map.set(item, id); }
		return id;
	};
	return {
		start() { observer = observeHost(); },
		async stop(born, clock, profile) {
			const timeline = await observer.stop();
			return {
				profile: locations(profile),
				data: { born, clock, v8Clock: clockBounds(clock, profile), timeline, rows }
			};
		},
		probes: {
			preflight() {
				const usage = process.threadCpuUsage();
				if (process.platform !== 'win32' || !Number.isFinite(usage.user + usage.system)) { throw Error('Thread CPU unavailable'); }
				const session = new Session(), bounds = {};
				session.connect();
				try {
					startProfile(session, bounds);
					bounds.stopBefore = time();
					const { profile } = command(session, 'stop');
					bounds.stopAfter = time();
					if (!clockBounds(bounds, profile)) { throw Error('Profiler clock anchors disagree'); }
					for (const file of ['host.cjs.map', 'worker.cjs.map', 'dispatcher.cjs.map', 'source-lines.json']) {
						JSON.parse(fs.readFileSync(path.join(process.env.PROFILE_DIR, 'out', file), 'utf8'));
					}
				} finally { session.disconnect(); }
			},
			beginAssignment(msg, operation) { assignment = requestKey(msg).slice(0, -1); add('assignment', assignment, operation); },
			afterFree(current, saturated, dispatch) {
				if (saturated) { freed = current; }
				try { return dispatch(); } finally { freed = undefined; }
			},
			nextAssignment(next) {
				if (freed && next.workerInstanceId === freed.workerInstanceId) {
					add('worker.unblocked', next.operationId, freed.operationId, requestKey(freed).slice(0, -1));
					freed = undefined;
				}
			},
			bindRequest(promise, msg, request) { if ((request ?? null) !== null) { promises.set(promise, [requestKey(msg, request)]); } },
			batchItem(batch, promise, position) {
				if (!batchItems.has(batch)) { batchItems.set(batch, []); }
				batchItems.get(batch).push([promise, position]);
			},
			bindBatch(batch, transport) {
				const wire = promises.get(transport);
				if (wire) { for (const [promise, position] of batchItems.get(batch) ?? []) {
					promises.set(promise, [wire[0], position]);
				} }
			},
			resume(promise, stage) {
				const wire = promises.get(promise);
				if (wire) { add('resume', wire[0], stage, wire[1]); }
			},
			ruleStep(stage, rule) { add('rule.' + stage, assignment, rule); },
			inRequest(msg, run) { return context.run({ request: requestKey(msg), operation: msg.operationId }, run); },
			dataStep(stage, value) {
				const scope = context.getStore();
				add('data.' + stage, scope?.request, scope?.operation, value);
			},
			javaCall(run) {
				const scope = context.getStore();
				const java = ++sequence;
				add('java.call', java, scope?.request, scope?.operation);
				return context.run({ ...scope, java }, run);
			},
			javaEnqueue(job, process, previous) {
				add('java.enqueue', identity(jobs, job), context.getStore()?.java, identity(processes, process), jobs.get(previous));
			},
			javaJob(stage, job, value) { add('java.' + stage, identity(jobs, job), job.attempts, value); },
			javaProcess(stage, process, value) {
				add('java.' + stage, identity(processes, process), context.getStore()?.java, value);
			}
		}
	};
}

module.exports = { recorder, startProfile, locations };
