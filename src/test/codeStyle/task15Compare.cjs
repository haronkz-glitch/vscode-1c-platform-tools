const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const roots = process.argv.slice(2);
assert.ok(roots.length, 'Usage: node task15Compare.cjs <first report root> [second report root]');
const metric = (runs, read) => {
	const values = runs.map(read).filter(Number.isFinite).sort((a, b) => a - b);
	if (!values.length) { return null; }
	const middle = values.length >> 1;
	const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
	return [median, values[0], values.at(-1)];
};
const projection = sample => ({
	inventories: sample.inventories,
	results: sample.results,
	byArea: sample.byArea,
	filesByArea: sample.filesByArea,
	issueHash: sample.issueHash,
	stateHash: sample.stateHash,
});
let baseline;
for (const root of roots) {
	const reports = fs.readdirSync(root, { withFileTypes: true })
		.filter(dir => dir.isDirectory() && fs.existsSync(path.join(root, dir.name, 'report.json')))
		.map(dir => JSON.parse(fs.readFileSync(path.join(root, dir.name, 'report.json'), 'utf8')))
		.filter(report => report.mode === 'timing')
		.sort((a, b) => a.variant.localeCompare(b.variant));
	assert.ok(reports.length, 'No timing reports under ' + root);
	for (const { variant, fingerprint, settingsFingerprint, runs } of reports) {
		assert.equal(runs.length, 4, variant);
		for (const sample of runs) {
			const signature = { fingerprint, settingsFingerprint, ...projection(sample) };
			baseline ??= signature;
			assert.deepEqual(signature, baseline, 'Result or inventory differs in ' + variant);
		}
		const repeats = runs.slice(1);
		const first = Object.fromEntries(['bslPacket', 'bslIssue', 'metadataPacket', 'metadataIssue']
			.map(name => [name, metric(repeats, sample => sample.first[name])]));
		console.log(JSON.stringify({
			series: root, variant, warmupMs: runs[0].ms, overallMs: metric(repeats, sample => sample.ms), first,
			issueHash: runs[0].issueHash, stateHash: runs[0].stateHash,
		}));
	}
}
