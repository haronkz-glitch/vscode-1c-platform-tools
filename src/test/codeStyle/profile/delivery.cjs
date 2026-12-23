const { merge, overlap, stats } = require('./intervals.cjs');

function stageCollector(windows = {}) {
	const stages = new Map();
	function add(name, a, b, reason = 'missingBoundary') {
		if (!stages.has(name)) { stages.set(name, { rows: [], incomplete: {} }); }
		const { rows, incomplete } = stages.get(name);
		if ((a ?? null) === null || (b ?? null) === null || b < a) {
			const key = (a ?? null) !== null && (b ?? null) !== null ? 'invertedBoundary' : reason;
			incomplete[key] = (incomplete[key] ?? 0) + 1;
		} else { rows.push([a, b]); }
	}
	function summarize() {
		return Object.fromEntries([...stages].sort(([a], [b]) => a.localeCompare(b)).map(([name, { rows, incomplete }]) => {
			const { count, sum, p95, max, union } = stats(rows);
			const durations = rows.map(([a, b]) => b - a).sort((a, b) => a - b);
			const p = q => durations[Math.ceil(count * q) - 1] ?? null;
			const tails = merge(rows.filter(([a, b]) => b - a >= p95));
			return [name, {
				matched: count, unmatched: Object.values(incomplete).reduce((a, b) => a + b, 0), incomplete,
				sum: count ? sum : null, union: count ? union : null,
				p50: p(.5), p95: p95 ?? null, p99: p(.99), max: max ?? null,
				tailOverlap: Object.fromEntries(Object.entries(windows).map(([key, intervals]) =>
					[key, intervals && count ? overlap(tails, intervals) : null]))
			}];
		}));
	}
	return { add, summarize };
}

function messageStages({ send, sent, sendError, callback }) {
	const complete = (sent ?? null) !== null && (callback ?? null) !== null;
	return {
		post: [send, sent ?? sendError],
		delivery: complete ? [sent, Math.max(sent, callback)] : [sent, callback],
		callbackBeforeReturn: complete ? [Math.min(Math.max(send ?? callback, callback), sent), sent] : [callback, sent],
		sendToCallback: [send, callback]
	};
}

function addMessage(add, name, message, reason) {
	for (const [key, [a, b]] of Object.entries(messageStages(message))) { add(name + '.' + key, a, b, reason); }
}

function requestStages(add, request) {
	const { request: incoming = {}, response = {}, label } = request;
	const outcome = request.duplicate ? 'ambiguous' : (request.abandoned ?? null) !== null ? 'cancelled' :
		(incoming.sendError ?? null) !== null || (response.sendError ?? null) !== null ? 'error' :
		request.settleDetail ?? request.suppressedDetail ?? response.sendDetail ?? 'unknown';
	const reason = request.duplicate ? 'ambiguousIdentity' : outcome === 'cancelled' ? 'cancelled' :
		(incoming.sendError ?? null) !== null || (response.sendError ?? null) !== null ? 'postMessageThrew' :
		(request.suppressed ?? null) !== null ? 'responseSuppressed' : 'missingBoundary';
	if (request.metadata) {
		const [a, b] = messageStages(incoming).delivery;
		add('source.metadata.request.delivery', request.duplicate ? null : a, request.duplicate ? null : b, reason);
	}
	for (const prefix of ['source', ...(label ? ['source.' + label] : [])]) {
		const capture = (name, a, b) => add(name, request.duplicate ? null : a, request.duplicate ? null : b, reason);
		addMessage(capture, prefix + '.request', incoming, reason);
		addMessage(capture, prefix + '.response', response, reason);
		for (const [key, a, b] of [
			['callbackToHandler', incoming.callback, request.handle],
			['handlerToCall', request.handle, request.sourceCall],
			['sourceCall', request.sourceCall, request.sourceReturn ?? request.sourceThrow],
			['awaitOutcome', request.sourceReturn ?? request.sourceThrow, request.sourceOutcome],
			['outcomeToSend', request.sourceOutcome, response.send],
			['callbackToSettle', response.callback, request.settle]
		]) { capture(prefix + '.' + key, a, b); }
	}
	return outcome;
}

module.exports = { stageCollector, messageStages, addMessage, requestStages };
