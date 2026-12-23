const assert = require('node:assert/strict');

const sum = rows => rows.reduce((total, [a, b]) => total + b - a, 0);
function merge(rows) {
	const merged = [];
	for (const [a, b] of rows.sort((x, y) => x[0] - y[0])) {
		assert(Number.isFinite(a) && b >= a, 'Invalid interval');
		const last = merged.at(-1);
		if (last && a <= last[1]) { last[1] = Math.max(last[1], b); }
		else { merged.push([a, b]); }
	}
	return merged;
}
function overlap(left, right) {
	let ms = 0, i = 0, j = 0;
	while (i < left.length && j < right.length) {
		const [a, b] = left[i], [c, d] = right[j];
		ms += Math.max(0, Math.min(b, d) - Math.max(a, c));
		if (b <= d) { i++; } else { j++; }
	}
	return ms;
}
function stats(rows, groups = {}) {
	const durations = rows.map(([a, b]) => b - a).sort((a, b) => a - b);
	const union = merge(rows);
	return {
		count: rows.length, sum: sum(rows), p95: durations[Math.ceil(rows.length * .95) - 1], max: durations.at(-1),
		union: sum(union), ...Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, overlap(union, v)]))
	};
}

module.exports = { sum, merge, overlap, stats };
