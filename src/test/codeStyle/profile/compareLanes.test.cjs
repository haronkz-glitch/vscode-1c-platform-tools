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

test('accept comparable completed/partial full scans', () => {
	for (const [name, lanes, status, unchecked] of [
		['partial', 2, 'partial', 1],
		['archived partial', 4, 'partial', 1],
		['completed', 2, 'completed', 0],
	]) {
		const one = run(1), parallel = run(lanes);
		for (const result of [one, parallel]) {
			result.result.status = status;
			result.result.unchecked = unchecked;
		}
		if (status === 'completed') { one.elapsedMs = 60; parallel.elapsedMs = 45; }
		const result = compare(one, parallel);
		assert.equal(result.parity, true, name);
		assert.equal(result.one.physicalPeak, 1, name);
		assert.equal(result[lanes === 2 ? 'two' : 'four'].physicalPeak, lanes, name);
		assert.equal(result.counts.unchecked, unchecked, name);
		if (status === 'completed') { assert.equal(result.savedMs, 15, name); }
	}
});

test('reject invalid input on its own merits', () => {
	for (const [name, change, reason] of [
		['cancelled', r => { r.result.status = 'cancelled'; }, /full-project attempt/],
		['empty', r => { r.result.targets = 0; }, /Empty or invalid scan/],
		['workers', r => { r.parameters.workers = 8; }, /Unexpected bench inputs/],
		['technical errors', r => { r.result.errors = 1; }, /Technical errors/],
		['missing jar', r => { delete r.jarSha256; }, /Missing fingerprint: jarSha256/],
		['missing settings', r => { delete r.settingsSha256; }, /Missing fingerprint: settingsSha256/],
	]) {
		const one = run(1), two = run(2);
		change(one); change(two);
		assert.throws(() => compare(one, two), reason, name);
	}
});

test('reject valid but different inputs or results', () => {
	for (const [name, change, reason] of [
		['settings', r => { r.settingsSha256 = 'c'.repeat(64); }, /Inputs differ: settingsSha256/],
		['pairs digest', r => { r.result.pairs.canonicalSha256 = 'c'.repeat(64); }, /pairs changed/],
		['issues digest', r => { r.result.issues.canonicalSha256 = 'c'.repeat(64); }, /issues changed/],
		['unchecked', r => { r.result.unchecked = 2; }, /unchecked/],
	]) {
		const one = run(1), two = run(2);
		change(two);
		assert.throws(() => compare(one, two), reason, name);
	}
});
