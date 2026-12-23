const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compare } = require('./compareLanes.cjs');

function run(javaLanes) {
	const hash = 'a'.repeat(64);
	return { revision: 'b'.repeat(40), bench: hash, bundleSha256: hash, jarSha256: hash, settingsSha256: hash, rulesSha256: hash,
		corpusSha256: hash, parameters: { workers: 4, window: 12, batch: 16, cache: 10000 }, environment: { platform: 'win32' },
		javaLanes, hot: false, mode: 'simple', java: { activePeak: javaLanes, physicalPeak: javaLanes }, elapsedMs: 50,
		result: { status: 'partial', errors: 0, targets: 10, checkMode: 'all', unchecked: 1,
			issues: { canonicalSha256: hash, count: 2 }, pairs: { canonicalSha256: hash, count: 10 } } };
}
test('accept comparable completed/partial full scans and reject cancelled scans, missing hashes or settings', () => {
	assert.equal(compare(run(1), run(2)).two.physicalPeak, 2);
	assert.equal(compare(run(1), run(4)).four.physicalPeak, 4); // Archived #95 report.
	for (const change of [r => { r.result.status = 'cancelled'; }, r => { delete r.jarSha256; }, r => { r.result.targets = 0; },
		r => { r.parameters.workers = 8; }, r => { r.result.errors = 1; }]) {
		const one = run(1), two = run(2); change(one); change(two); assert.throws(() => compare(one, two));
	}
});
