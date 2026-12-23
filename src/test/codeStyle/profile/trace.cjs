const { isMainThread, workerData, BroadcastChannel } = require('node:worker_threads');
const { Session } = require('node:inspector');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const fs = require('node:fs');
const path = require('node:path');
const { recorder, traceVersion, time } = require('./dispatchTrace.cjs');
const { observeHost } = require('./diagnostics.cjs');
const dir = process.env.PROFILE_DIR;
const { hot, mode } = JSON.parse(process.env.PROFILE_CONFIG).meta;
const compare = mode === 'compare';
const pair = mode === 'pair';
const born = pair ? time() : undefined;
const packed = pair && require('./packedRows.cjs');
const pairProbe = pair && require('./pairTrace.cjs').recorder();
const threadCpu = (compare || pair) && require('./comparison.cjs').cpuSampler(process.threadCpuUsage, time);
const initiallyActive = !hot || process.env.PROFILE75_ACTIVE === '1';
const id = isMainThread ? 0 : workerData?.role === 'data' ? -2 : workerData?.role === 'store' ? -3 : workerData?.workerInstanceId ?? -1;
const channel = new BroadcastChannel('profile-' + process.pid);
const cpu = !compare && new Session();
const clock = {};
const delay = isMainThread && monitorEventLoopDelay({ resolution: 20 });
const events = [], spans = pair ? new packed.PackedRows() : [], groups = [], layers = [], counters = {};
const dispatch = pair ? new packed.PackedRows() : [];
const dispatchProbe = recorder(dispatch, initiallyActive);
let hostObserver;
let active = initiallyActive;
const owners = new WeakSet();
const restore = [];
function count(key, amount = 1) { counters[key] = (counters[key] ?? 0) + amount; }
function span(key, at) { spans.push([key, at, time()]); }
function post(method, params = {}) {
	return new Promise((resolve, reject) => cpu.post('Profiler.' + method, params, (error, data) => error ? reject(error) : resolve(data)));
}
async function sampling() {
	if (threadCpu) { threadCpu.start(); }
	if (compare) { return; }
	cpu.connect();
	if (pair) {
		pairProbe.start();
		require('./pairTrace.cjs').startProfile(cpu, clock);
		return;
	}
	await post('enable');
	await post('setSamplingInterval', { interval: 5000 });
	await post('start');
}
async function finish(started = true) {
	let profile;
	if (compare) { threadCpu.stop(); }
	if (pair) { threadCpu.stop(); }
	if (started && !compare) {
		clock.stopBefore = time();
		try { ({ profile } = await post('stop')); }
		finally { clock.stopAfter = time(); }
		cpu.disconnect();
	}
	const extra = pair ? await pairProbe.stop(born, clock, profile) : undefined;
	if (pair) { profile = extra.profile; }
	const file = path.join(dir, 'thread-' + id + '.json');
	const data = {
		events, spans, groups: pair ? [] : groups, layers: pair ? [] : layers, counters, profile, dispatch, traceVersion, threadCpu: threadCpu ? threadCpu.data : undefined,
		pair: extra?.data
	};
	if (pair) { packed.writeTrace(file, data); }
	else { fs.writeFileSync(file, JSON.stringify(data)); }
}
function reset() {
	active = true;
	events.length = spans.length = groups.length = layers.length = dispatch.length = 0;
	dispatchProbe.enable();
	const launches = id === -2 ? {
		'data.java.warmResidentLaunch': counters['data.java.residentLaunch'] ?? 0,
		'data.java.warmOneShotLaunch': counters['data.java.oneShotLaunch'] ?? 0,
		'data.control.warmInitialize': counters['data.control.initialize'] ?? 0,
	} : undefined;
	for (const key of Object.keys(counters)) { delete counters[key]; }
	Object.assign(counters, launches);
}
if (!isMainThread) {
	let started = initiallyActive ? sampling() : undefined;
	started?.catch(() => {});
	channel.onmessage = async ({ data }) => {
		// Workers also receive each other's acknowledgements.
		if (data !== 'start' && data !== 'stop') { return; }
		try {
			if (data === 'start') {
				reset();
				started = sampling();
				await started;
				channel.postMessage({ id });
				return;
			}
			await started;
			await finish((started ?? null) !== null);
			channel.postMessage({ id });
		} catch (e) { channel.postMessage({ id, error: String(e) }); }
		finally { if (data === 'stop') { channel.close(); } }
	};
	channel.unref();
}

function watchCommit(store, vscode) {
	const original = store.commitGroup.bind(store);
	let accepting = false;
	store.commitGroup = (...args) => {
		count('groups');
		accepting = true;
		try { return original(...args); } finally { accepting = false; }
	};
	const sub = store.onDidChangeBeforeCommit(pairs => count('retryPairs', pairs.length));
	const descriptor = vscode && Object.getOwnPropertyDescriptor(vscode.workspace, 'fs');
	const editor = vscode ? { ...vscode.workspace.fs } : {};
	if (descriptor) { Object.defineProperty(vscode.workspace, 'fs', { ...descriptor, get: () => editor }); }
	restore.push(() => {
		store.commitGroup = original;
		sub.dispose();
		if (descriptor) { Object.defineProperty(vscode.workspace, 'fs', descriptor); }
	});
	for (const api of [fs, fs.promises, editor]) {
		for (const key of Object.keys(api)) {
			if (!/^(stat|lstat|statfs|realpath|read|readv|readFile|open|opendir|exists|access|readdir|readDirectory|createReadStream|readlink|fstat|glob)(Sync)?$/.test(key)) { continue; }
			const fn = api[key];
			api[key] = new Proxy(fn, { apply(target, receiver, args) {
				if (accepting) { count('acceptIO'); }
				return Reflect.apply(target, receiver, args);
			} });
			restore.push(() => { api[key] = fn; });
		}
	}
}

let timer, heap = 0, rss = 0;
const workers = new Set(pair ? [-2, -1] : [-1]);
const collectionErrors = [];
let acknowledge;
function signal(command) {
	const pending = new Set(workers);
	return new Promise((resolve, reject) => {
		if (!pending.size) { return resolve(); }
		const timeout = setTimeout(() => {
			const message = 'Missing Worker acknowledgement: ' + [...pending];
			acknowledge = undefined;
			if (pair) { collectionErrors.push(message); resolve(); }
			else { reject(Error(message)); }
		}, 60000);
		acknowledge = id => {
			pending.delete(id);
			if (!pending.size) { clearTimeout(timeout); acknowledge = undefined; resolve(); }
		};
		channel.onmessage = ({ data }) => {
			if (data.error && pair) { collectionErrors.push('Worker profile failure: ' + data.id); }
			else if (data.error) { clearTimeout(timeout); reject(Error(data.error)); return; }
			acknowledge?.(data.id);
		};
		channel.postMessage(command);
	});
}
function sample() {
	const { heapUsed, rss: bytes } = process.memoryUsage();
	heap = Math.max(heap, heapUsed);
	rss = Math.max(rss, bytes);
}
globalThis.profile75 = {
	...dispatchProbe,
	observeStore(store) { if (!compare && !pair) { watchCommit(store); } },
	...(pair && pairProbe.probes),
	time, span, count,
	analysis(label, compute) {
		const at = time();
		try { return compute(); } finally { span('analysis.' + label, at); }
	},
	async analysisAsync(label, compute) {
		const at = time();
		try { return await compute(); } finally { span('analysis.' + label, at); }
	},
	rule(label, at, target) { spans.push(['rule.' + label, at, time(), target.sourceKind, target.kind ?? null]); },
	rightsSent({ ruleId, request }, value) {
		if (!active) { return; }
		if (ruleId === 'right-related-role-consistency') {
			count(value.sameAsCurrent ? 'related.sameAsCurrent' : 'related.full');
			if (request.reuseCurrentRoleComposition) { count('related.reuseRequested'); }
		} else if (ruleId === 'right-subordinate-register-update') {
			if (request.selection?.objectKinds) { count('subordinate.objectKinds'); }
			count('subordinate.objects', value.snapshot.objects?.length ?? 0);
		}
	},
	peak(name, value) { counters[name] = Math.max(counters[name] ?? 0, value); },
	mark(name) { if (!pair) { events.push([name, time()]); } },
	msg(name, msg, rule, kind, request = msg.requestId) {
		if (name === 'ready') { workers.add(msg.workerInstanceId); }
		if (pair) { return; }
		events.push([name, time(), msg.workerInstanceId, msg.taskId, request, rule, kind]);
	},
	workerExit(identity) {
		workers.delete(identity.workerInstanceId);
		acknowledge?.(identity.workerInstanceId);
	},
	async wait(name, at, promise) {
		try { return await promise; } finally { span(name, at); }
	},
	group(version, section, prepared, returned) { if (!pair) { groups.push([version, section, prepared, returned]); } },
	layers(item, group, used) {
		if (pair) { return; }
		layers.push(group ? group.layers.filter((v, i) => !i || used.has(v.item.object.targetKey))
			.map(v => [v.item.object.targetKey, v.version]) : [[item.object.targetKey]]);
	},
	owner(map) {
		if (!map) { return count('rights.extensionIndex'); }
		count(owners.has(map) ? 'rights.reuse' : 'rights.first');
		owners.add(map);
	},
	observe(timing) {
		count('observed');
		if (timing.bslRoute) { count('bsl.' + timing.bslRoute); }
	},
	async start(service, vscode, count) {
		if (compare) {
			if (workers.size !== count + 1 || !service.data?.worker) { throw Error('Unexpected compute or Data registration'); }
		}
		if (service.data?.worker) { workers.add(-2); }
		if (service.store?.worker) { workers.add(-3); }
		if (hot) {
			reset();
			await signal('start');
			process.env.PROFILE75_ACTIVE = '1';
		}
		if (!compare && !pair && typeof service.store?.commitGroup === 'function') { watchCommit(service.store, vscode); }
		await sampling();
		delay.enable();
		sample();
		timer = setInterval(sample, 250);
		if (!pair) { hostObserver = observeHost(); }
	},
	async stop() {
		clearInterval(timer);
		delay.disable();
		sample();
		const [hostTimeline] = await Promise.all([hostObserver?.stop(), signal('stop'), finish()]);
		return { heap, rss, loopP95Ms: delay.percentile(95) / 1e6, loopMaxMs: delay.max / 1e6, hostTimeline,
			...(pair && { collectionErrors }) };
	},
	dispose() {
		clearInterval(timer);
		delay.disable();
		hostObserver?.dispose();
		delete process.env.PROFILE75_ACTIVE;
		channel.close();
		for (const undo of restore.reverse()) { undo(); }
	}
};
