const time = () => Number(process.hrtime.bigint()) / 1e6;
const traceVersion = 1;

function recorder(rows, enabled = true) {
	const scans = new WeakMap();
	const batches = new Map();
	const commits = new WeakMap();
	let snapshot;
	const wireNames = Object.create(null), opNames = Object.create(null);
	const stepNames = Object.create(null), lifeNames = Object.create(null);
	return {
		enable() { enabled = true; snapshot?.(); },
		onPhaseStart(fn) { snapshot = fn; },
		commitResult(result, outcome) { if (enabled) { commits.set(result, outcome); } },
		commitOutcome(result) { return commits.get(result); },
		wire(name, msg, detail, request = msg.requestId) {
			if (!enabled) { return; }
			const label = wireNames[name] ??= 'wire.' + name;
			const at = time();
			const { generation, workerInstanceId, taskId, type } = msg;
			if (name === 'send' && type === 'sourceRequest') {
				const { kind, items } = msg.request;
				const batch = kind === 'readKnownBatch';
				rows.push([label, at, generation, workerInstanceId, taskId, request, type, detail, msg.ruleId,
					batch ? items[0]?.kind : kind, batch ? items.length : null]);
			} else if ((detail ?? null) !== null) { rows.push([label, at, generation, workerInstanceId, taskId, request, type, detail]); }
			else if ((type ?? null) !== null) { rows.push([label, at, generation, workerInstanceId, taskId, request, type]); }
			else if ((request ?? null) !== null) { rows.push([label, at, generation, workerInstanceId, taskId, request]); }
			else { rows.push([label, at, generation, workerInstanceId, taskId]); }
		},
		op(name, operation, detail, attempt, batch) {
			if (!enabled || ((operation ?? null) === null && name !== 'directAssignment')) { return; }
			const label = opNames[name] ??= 'op.' + name;
			if ((attempt ?? null) !== null) { rows.push([label, time(), operation, detail, attempt, batch]); }
			else if ((detail ?? null) !== null) { rows.push([label, time(), operation, detail]); }
			else { rows.push([label, time(), operation]); }
		},
		step(name, attempt, step, detail) {
			if (enabled) { rows.push([stepNames[name] ??= 'step.' + name, time(), attempt, step, detail]); }
		},
		batch(attempt, step, size) {
			if (!enabled) { return; }
			const index = (batches.get(attempt) ?? 0) + 1;
			batches.set(attempt, index);
			rows.push(['step.batchSend', time(), attempt, index, step, size]);
		},
		scan(attempt, handle) { scans.set(handle, attempt); return handle; },
		attempt(handle) { return scans.get(handle); },
		life(name, identity) {
			if (enabled) { rows.push([lifeNames[name] ??= 'life.' + name, time(), identity.generation, identity.workerInstanceId]); }
		}
	};
}

module.exports = { recorder, traceVersion, time };
