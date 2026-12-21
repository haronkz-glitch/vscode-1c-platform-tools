'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');

const stand = path.resolve(process.argv[2]);
const { aggregate } = require(path.join(stand, 'aggregate.cjs'));
const { analyze } = require(path.join(stand, 'comparison.cjs'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const canonical = object => JSON.parse(JSON.stringify(object));

for (const pair of ['initial', 'reverse']) {
	const folder = path.join(__dirname, pair);
	for (const [file, digest] of Object.entries(read(path.join(folder, 'sha256.json')))) {
		const bytes = fs.readFileSync(path.join(folder, file));
		const content = file.endsWith('.json') ? bytes.toString('utf8').replaceAll('\r\n', '\n') : bytes;
		assert.equal(createHash('sha256').update(content).digest('hex'), digest, file);
	}
	for (const run of ['w4', 'w8']) {
		const dir = path.join(folder, run);
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-task90-'));
		try {
			const trace = path.join(dir, 'trace');
			for (const file of fs.readdirSync(trace)) {
				fs.writeFileSync(path.join(temp, path.basename(file, '.gz')), gunzipSync(fs.readFileSync(path.join(trace, file))));
			}
			fs.mkdirSync(path.join(temp, 'out'));
			fs.writeFileSync(path.join(temp, 'out/worker.cjs'), '');
			const scan = read(path.join(temp, 'scan.json'));
			const profile = read(path.join(dir, 'profile.json'));
			for (const [name, data] of Object.entries(canonical(aggregate(temp, scan)))) {
				assert.deepEqual(data, profile[name], pair + '/' + run + '/' + name);
			}
			assert.deepEqual(canonical(analyze(temp, scan)), profile.comparison, pair + '/' + run + '/comparison');
			console.log(pair + '/' + run + ' OK');
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	}
}
