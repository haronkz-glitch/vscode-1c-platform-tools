'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { merge, overlap, stats, sum } = require('./intervals.cjs');

function canonicalDigest(rows) {
	return canonicalDigestBatches([rows]);
}

function canonicalDigestBatches(batches) {
	const sorted = [];
	for (const rows of batches) {
		for (const row of rows) {
			sorted.push(JSON.stringify(row, (_, value) => {
				if (!value || typeof value !== 'object' || Array.isArray(value)) { return value; }
				return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
			}));
		}
	}
	sorted.sort();
	const hash = createHash('sha256');
	for (const row of sorted) { hash.update(row).update('\n'); }
	return hash.digest('hex');
}

function corpusDigest(roots) {
	const hash = createHash('sha256');
	function visit(root, relative = '') {
		for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true }).sort((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
			const name = path.join(relative, entry.name);
			if (entry.isDirectory()) { visit(root, name); }
			else {
				if (!entry.isFile()) { throw Error('Unexpected entry in corpus'); }
				hash.update(JSON.stringify(name)).update(createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest());
			}
		}
	}
	for (const [index, root] of roots.entries()) { hash.update(String(index)); visit(root); }
	return hash.digest('hex');
}

function cpuSampler(read, time) {
	const data = { samples: [], status: 'available' };
	let timer;
	function sample() {
		try {
			const { user, system } = read();
			const previous = data.samples.at(-1);
			if (!Number.isFinite(user) || !Number.isFinite(system) || user < (previous?.[1] ?? 0) ||
				system < (previous?.[2] ?? 0)) { throw Error('Invalid counter'); }
			data.samples.push([time(), user, system]);
		} catch {
			data.status = 'unavailable';
			clearInterval(timer);
		}
	}
	return {
		data,
		start() {
			sample();
			if (data.status === 'available') { timer = setInterval(sample, 350).unref(); }
		},
		stop() {
			clearInterval(timer);
			if (data.status === 'available') { sample(); }
		}
	};
}

function cpuSummary(data, start, end) {
	const samples = data?.samples ?? [];
	const first = samples[0], last = samples.at(-1);
	const gaps = samples.slice(1).map(([at], index) => at - samples[index][0]);
	const covered = first?.[0] <= start && last?.[0] >= end;
	return {
		status: data?.status === 'available' && covered ? 'covered' : data?.status === 'available' ? 'incomplete' : 'unavailable',
		samples: samples.length, startOffsetMs: first ? first[0] - start : null,
		endOffsetMs: last ? last[0] - end : null, maxGapMs: gaps.length ? Math.max(...gaps) : null,
		gapsOver500Ms: gaps.filter(ms => ms > 500).length,
		...(data?.status === 'available' && samples.length > 1 && {
			userMs: (last[1] - first[1]) / 1000, systemMs: (last[2] - first[2]) / 1000
		})
	};
}

function timingSummary(rows) {
	const durations = rows.map(([a, b]) => b - a).sort((a, b) => a - b);
	return { ...stats(rows), p50: durations[Math.ceil(rows.length * .5) - 1], p99: durations[Math.ceil(rows.length * .99) - 1] };
}

function analyze(dir, data) {
	const start = Number(data.start) / 1e6, end = Number(data.end) / 1e6;
	const cpu = {}, rules = new Map(), analyses = new Map(), heavy = [];
	const initial = new Set(), observed = new Set(), direct = { sent: 0, received: 0, settled: 0 };
	const threads = fs.readdirSync(dir).map(file => /^thread-(-?\d+)\.json$/.exec(file))
		.filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
	for (const id of threads) {
		const raw = JSON.parse(fs.readFileSync(path.join(dir, 'thread-' + id + '.json'), 'utf8'));
		cpu[id] = cpuSummary(raw.threadCpu, start, end);
		const sent = new Map(), open = [];
		for (const [name, at, generation, worker, task, request, type, route] of raw.dispatch) {
			const key = [generation, worker, task, request].join('/');
			if (id === -1 && (name === 'life.initial' || name === 'life.registered')) {
				observed.add(worker);
				if (name === 'life.initial') { initial.add(worker); }
			}
			if (name === 'wire.send' && type === 'sourceRequest') {
				sent.set(key, [at, route]);
				if (route === 'data') { direct.sent++; }
			}
			if (name === 'wire.callback' && type === 'sourceRequest' && route === 'data') { direct.received++; }
			if (name === 'wire.settle' && sent.has(key)) {
				const [from, destination] = sent.get(key);
				sent.delete(key);
				open.push([from, at]);
				if (destination === 'data') { direct.settled++; }
			}
		}
		for (const [from] of sent.values()) { open.push([from, Math.max(from, end)]); }
		const requests = merge(open), shared = merge(raw.spans.filter(([name]) => name.startsWith('analysis.'))
			.map(([, a, b]) => [a, b]));
		const sharedRequests = intersect(requests, shared);
		for (const [name, a, b, kind, targetClass] of raw.spans) {
			if (name.startsWith('analysis.')) {
				if (!analyses.has(name)) { analyses.set(name, []); }
				analyses.get(name).push([a, b]);
			}
			if (!name.startsWith('rule.')) { continue; }
			const label = [name, kind, targetClass].filter(Boolean).join('/');
			if (!rules.has(label)) { rules.set(label, { rows: [], requestMs: 0, sharedMs: 0, sharedWithRequestMs: 0 }); }
			const entry = rules.get(label), row = [[a, b]];
			entry.rows.push([a, b]);
			const requested = within(row, requests), common = within(row, shared);
			entry.requestMs += requested;
			entry.sharedMs += common;
			entry.sharedWithRequestMs += within(row, sharedRequests);
			heavy.push({ label, thread: id, startMs: a - start, endMs: b - start, durationMs: b - a, requested, common });
		}
	}
	if (initial.size !== data.parameters.workers || !direct.sent || !direct.received || !direct.settled) {
		throw Error('Missing dispatch registrations or direct Data requests');
	}
	return {
		cpu, direct, registered: initial.size, replacements: observed.size - initial.size,
		missingThreads: [-2, -1, 0, ...observed].filter(id => !threads.includes(id)),
		consumerContinuation: 'not observed',
		analyses: Object.fromEntries([...analyses].map(([label, rows]) => [label, timingSummary(rows)])),
		rules: Object.fromEntries([...rules].map(([label, { rows, ...times }]) => [label, {
			...timingSummary(rows), ...times, outsideRequestMs: sum(rows) - times.requestMs,
			outsideSharedAndRequestMs: sum(rows) - times.sharedMs - times.requestMs + times.sharedWithRequestMs
		}])),
		heavy: heavy.sort((a, b) => b.durationMs - a.durationMs).slice(0, 12)
	};
}

function within(row, intervals) {
	const [[start, end]] = row;
	let lo = 0, hi = intervals.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (intervals[mid][1] <= start) { lo = mid + 1; } else { hi = mid; }
	}
	let last = lo;
	while (last < intervals.length && intervals[last][0] < end) { last++; }
	return overlap(row, intervals.slice(lo, last));
}

function intersect(left, right) {
	const rows = [];
	let i = 0, j = 0;
	while (i < left.length && j < right.length) {
		const [a, b] = left[i], [c, d] = right[j];
		if (Math.max(a, c) < Math.min(b, d)) { rows.push([Math.max(a, c), Math.min(b, d)]); }
		if (b <= d) { i++; } else { j++; }
	}
	return rows;
}

module.exports = { analyze, canonicalDigest, canonicalDigestBatches, corpusDigest, cpuSampler, cpuSummary, intersect };
