// Offline comparison: never starts a third scan.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = dir => JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));

function compare(one, four) {
	for (const [data, limit] of [[one, 1], [four, 4]]) {
		assert.equal(data.javaLanes, limit); assert.equal(data.mode, 'simple'); assert.equal(data.hot, false);
		assert(data.java.activePeak > 0 && data.java.activePeak <= data.java.physicalPeak && data.java.physicalPeak <= limit);
	}
	for (const key of ['revision','bench','bundleSha256','jarSha256','settingsSha256','rulesSha256','corpusSha256','environment','parameters','worktreeSha256']) {
		assert.deepEqual(one[key], four[key], 'Inputs differ: ' + key);
	}
	for (const key of ['pairs','issues']) {
		assert(one.result[key].canonicalSha256, 'Missing canonical digest: ' + key);
		assert.equal(one.result[key].canonicalSha256, four.result[key].canonicalSha256, key + ' changed');
		assert.equal(one.result[key].count, four.result[key].count);
	}
	for (const key of ['status','unchecked','errors','targets','checkMode']) assert.equal(one.result[key], four.result[key], key);
	assert.equal(one.result.errors, 0, 'Technical errors in the run');
	const row = data => ({ ms: data.elapsedMs, ...data.java });
	return { parity: true, one: row(one), four: row(four), savedMs: one.elapsedMs - four.elapsedMs,
		counts: { issues: one.result.issues.count, unchecked: one.result.unchecked, errors: one.result.errors },
		matchesHistoricalCounts: one.result.issues.count === 574522 && one.result.unchecked === 4489 && !one.result.errors };
}
if (require.main === module) {
	assert.equal(process.argv.length, 4, 'Usage: node compareLanes.cjs <one-lane-dir> <four-lane-dir>');
	console.log(JSON.stringify(compare(read(process.argv[2]), read(process.argv[3])), null, 2));
}
module.exports = { compare };
