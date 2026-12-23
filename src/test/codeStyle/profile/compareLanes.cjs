// Offline comparison: never starts a third scan.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = dir => JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));

function compare(one, parallel) {
	// New runs use two lanes; four is accepted only to read the archived #95 pair.
	assert([2, 4].includes(parallel.javaLanes), 'Expected two lanes (or four in an archived report)');
	for (const [data, limit] of [[one, 1], [parallel, parallel.javaLanes]]) {
		assert(['completed', 'partial'].includes(data.result.status) && data.result.checkMode === 'all', 'Expected a complete full-project attempt');
		assert(data.result.targets > 0 && data.result.pairs.count > 0 && Number.isFinite(data.elapsedMs) && data.elapsedMs > 0, 'Empty or invalid scan');
		assert(/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(data.revision), 'Missing revision');
		for (const key of ['bench','bundleSha256','jarSha256','settingsSha256','rulesSha256','corpusSha256']) {
			assert(/^[0-9a-f]{64}$/.test(data[key]), 'Missing fingerprint: ' + key);
		}
		assert(data.environment && data.parameters && data.parameters.workers === 4 && data.parameters.window === 12 &&
			data.parameters.batch === 16 && data.parameters.cache === 10000, 'Unexpected bench inputs');
		assert.equal(data.javaLanes, limit); assert.equal(data.mode, 'simple'); assert.equal(data.hot, false);
		assert(data.java.activePeak > 0 && data.java.activePeak <= data.java.physicalPeak && data.java.physicalPeak <= limit);
	}
	for (const key of ['revision','bench','bundleSha256','jarSha256','settingsSha256','rulesSha256','corpusSha256','environment','parameters','worktreeSha256']) {
		assert.deepEqual(one[key], parallel[key], 'Inputs differ: ' + key);
	}
	for (const key of ['pairs','issues']) {
		assert(one.result[key].canonicalSha256, 'Missing canonical digest: ' + key);
		assert.equal(one.result[key].canonicalSha256, parallel.result[key].canonicalSha256, key + ' changed');
		assert.equal(one.result[key].count, parallel.result[key].count);
	}
	for (const key of ['status','unchecked','errors','targets','checkMode']) { assert.equal(one.result[key], parallel.result[key], key); }
	assert.equal(one.result.errors, 0, 'Technical errors in the run');
	const row = data => ({ ms: data.elapsedMs, ...data.java });
	return { parity: true, one: row(one), [parallel.javaLanes === 2 ? 'two' : 'four']: row(parallel), savedMs: one.elapsedMs - parallel.elapsedMs,
		counts: { issues: one.result.issues.count, unchecked: one.result.unchecked, errors: one.result.errors },
		matchesHistoricalCounts: one.result.issues.count === 574522 && one.result.unchecked === 4489 && !one.result.errors };
}
if (require.main === module) {
	assert.equal(process.argv.length, 4, 'Usage: node compareLanes.cjs <one-lane-dir> <parallel-lane-dir>');
	console.log(JSON.stringify(compare(read(process.argv[2]), read(process.argv[3])), null, 2));
}
module.exports = { compare };
