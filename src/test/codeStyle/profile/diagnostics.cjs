const { performance, PerformanceObserver } = require('node:perf_hooks');
const { time } = require('./dispatchTrace.cjs');
const resolutionMs = 40;

function clockOffset(before, relative, after) {
	return { offsetMs: (before + after) / 2 - relative, uncertaintyMs: (after - before) / 2 };
}

function observeHost() {
	const before = time();
	const relative = performance.now();
	const clock = clockOffset(before, relative, time());
	const timerWindows = [], events = [];
	let observer, timer;
	const append = entries => {
		for (const entry of entries) { events.push([entry.startTime, entry.duration, entry.detail?.kind ?? null]); }
	};
	if (PerformanceObserver.supportedEntryTypes?.includes('gc')) {
		try {
			observer = new PerformanceObserver(list => append(list.getEntries()));
			observer.observe({ entryTypes: ['gc'] });
		} catch {
			observer?.disconnect();
			observer = undefined;
		}
	}
	let due = time() + resolutionMs;
	const tick = () => {
		const at = time();
		timerWindows.push([due, at]);
		due += resolutionMs * (1 + Math.max(0, Math.floor((at - due) / resolutionMs)));
		timer = setTimeout(tick, Math.max(1, due - time()));
		timer.unref();
	};
	timer = setTimeout(tick, resolutionMs);
	timer.unref();
	return {
		async stop() {
			clearTimeout(timer);
			let complete = false;
			if (observer) {
				// Flush GC entries only after the measured scan has returned.
				try {
					await new Promise(resolve => setImmediate(resolve));
					append(observer.takeRecords());
					complete = true;
				} finally { observer.disconnect(); }
			}
			return { clock, resolutionMs, timerWindows, pendingDue: due, gc: complete ? events : null };
		},
		dispose() { clearTimeout(timer); observer?.disconnect(); }
	};
}

function phaseDiagnostics(raw, start, end) {
	if (!raw) { return { timer: null, gc: null }; }
	const clip = ([a, b]) => [Math.max(start, a), Math.min(end, b)];
	const samples = raw.timerWindows.filter(([due, at]) => due < end && (due >= start || at > start));
	const windows = samples.map(([due, at]) => clip([due, Math.max(due, at)]));
	const missed = samples.reduce((n, [due, at]) => {
		const first = Math.max(1, Math.ceil((start - due) / raw.resolutionMs));
		const last = at < end ? Math.floor((at - due) / raw.resolutionMs) : Math.ceil((end - due) / raw.resolutionMs) - 1;
		return n + Math.max(0, last - first + 1);
	}, 0);
	const byKind = {};
	let started = 0;
	const gc = raw.gc?.flatMap(([relative, duration, kind]) => {
		const begin = raw.clock.offsetMs + relative, finish = begin + duration;
		if (begin >= end || finish <= start) { return []; }
		if (begin >= start) { started++; }
		const key = kind ?? 'unknown';
		byKind[key] = (byKind[key] ?? 0) + 1;
		return [clip([begin, finish])];
	});
	return {
		timer: { resolutionMs: raw.resolutionMs, windows, missed,
			unobservedTailMs: raw.pendingDue < end ? end - Math.max(raw.pendingDue, start) : 0,
		},
		gc: gc ? { windows: gc, byKind, started, uncertaintyMs: raw.clock.uncertaintyMs } : null
	};
}

module.exports = { observeHost, clockOffset, phaseDiagnostics };
