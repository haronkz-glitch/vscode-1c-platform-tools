const { isMainThread, workerData, BroadcastChannel } = require('node:worker_threads');
const { Session } = require('node:inspector');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.PROFILE_DIR;
const hot = JSON.parse(process.env.PROFILE_CONFIG).meta.hot;
const id = isMainThread ? 0 : workerData?.workerInstanceId ?? -1;
const channel = new BroadcastChannel('profile-' + process.pid);
const cpu = new Session();
const delay = isMainThread && monitorEventLoopDelay({ resolution: 20 });
const events = [], spans = [], groups = [], layers = [], counters = {};
const owners = new WeakSet();
const restore = [];
const time = () => Number(process.hrtime.bigint()) / 1e6;
function count(key, amount = 1) { counters[key] = (counters[key] ?? 0) + amount; }
function span(key, at) { spans.push([key, at, time()]); }
function post(method, params = {}) {
	return new Promise((resolve, reject) => cpu.post('Profiler.' + method, params, (error, data) => error ? reject(error) : resolve(data)));
}
async function sampling() {
	cpu.connect();
	await post('enable');
	await post('setSamplingInterval', { interval: 5000 });
	await post('start');
}
async function finish() {
	const { profile } = await post('stop');
	cpu.disconnect();
	fs.writeFileSync(path.join(dir, 'thread-' + id + '.json'), JSON.stringify({ events, spans, groups, layers, counters, profile }));
}
function reset() {
	events.length = spans.length = groups.length = layers.length = 0;
	for (const key of Object.keys(counters)) delete counters[key];
}
if (!isMainThread) {
	let started = hot ? undefined : sampling();
	channel.onmessage = async ({ data }) => {
		// Workers also receive each other's acknowledgements.
		if (data !== 'start' && data !== 'stop') return;
		try {
			if (data === 'start') {
				reset();
				started = sampling();
				await started;
				channel.postMessage({ id });
				return;
			}
			await started;
			await finish();
			channel.postMessage({ id });
		} catch (e) { channel.postMessage({ error: String(e) }); }
		finally { if (data === 'stop') channel.close(); }
	};
	channel.unref();
}

function watchCommit(service, vscode) {
	const store = service.store;
	const original = store.commitGroup.bind(store);
	let accepting = false;
	store.commitGroup = (...args) => {
		count('groups');
		accepting = true;
		try { return original(...args); } finally { accepting = false; }
	};
	const sub = store.onDidChangeBeforeCommit(pairs => count('retryPairs', pairs.length));
	const descriptor = Object.getOwnPropertyDescriptor(vscode.workspace, 'fs');
	const editor = { ...vscode.workspace.fs };
	Object.defineProperty(vscode.workspace, 'fs', { ...descriptor, get: () => editor });
	restore.push(() => {
		store.commitGroup = original;
		sub.dispose();
		Object.defineProperty(vscode.workspace, 'fs', descriptor);
	});
	for (const api of [fs, fs.promises, editor]) {
		for (const key of Object.keys(api)) {
			if (!/^(stat|lstat|statfs|realpath|read|readv|readFile|open|opendir|exists|access|readdir|readDirectory|createReadStream|readlink|fstat|glob)(Sync)?$/.test(key)) continue;
			const fn = api[key];
			api[key] = new Proxy(fn, { apply(target, receiver, args) {
				if (accepting) count('acceptIO');
				return Reflect.apply(target, receiver, args);
			} });
			restore.push(() => { api[key] = fn; });
		}
	}
}

let timer, heap = 0, rss = 0;
const workers = new Set([-1]);
function signal(command) {
	const pending = new Set(workers);
	return new Promise((resolve, reject) => {
		if (!pending.size) return resolve();
		const timeout = setTimeout(() => reject(Error('Missing Worker acknowledgement: ' + [...pending])), 60000);
		channel.onmessage = ({ data }) => {
			if (data.error) { clearTimeout(timeout); reject(Error(data.error)); return; }
			pending.delete(data.id);
			if (!pending.size) { clearTimeout(timeout); resolve(); }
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
	time, span, count,
	peak(name, value) { counters[name] = Math.max(counters[name] ?? 0, value); },
	mark(name) { events.push([name, time()]); },
	msg(name, msg, rule, kind, request = msg.requestId) {
		if (name === 'ready') workers.add(msg.workerInstanceId);
		events.push([name, time(), msg.workerInstanceId, msg.taskId, request, rule, kind]);
	},
	async wait(name, at, promise) {
		try { return await promise; } finally { span(name, at); }
	},
	group(version, section, prepared, returned) { groups.push([version, section, prepared, returned]); },
	layers(item, group, used) {
		layers.push(group ? group.layers.filter((v, i) => !i || used.has(v.item.object.targetKey))
			.map(v => [v.item.object.targetKey, v.version]) : [[item.object.targetKey]]);
	},
	owner(map) {
		if (!map) return count('rights.extensionIndex');
		count(owners.has(map) ? 'rights.reuse' : 'rights.first');
		owners.add(map);
	},
	observe(timing) {
		count('observed');
		if (timing.bslRoute) count('bsl.' + timing.bslRoute);
	},
	async start(service, vscode) {
		if (hot) {
			reset();
			await signal('start');
		}
		watchCommit(service, vscode);
		await sampling();
		delay.enable();
		sample();
		timer = setInterval(sample, 250);
	},
	async stop() {
		clearInterval(timer);
		delay.disable();
		sample();
		await Promise.all([signal('stop'), finish()]);
		return { heap, rss, loopP95Ms: delay.percentile(95) / 1e6, loopMaxMs: delay.max / 1e6 };
	},
	dispose() {
		clearInterval(timer);
		delay.disable();
		channel.close();
		for (const undo of restore.reverse()) undo();
	}
};
