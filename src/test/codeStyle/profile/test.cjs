const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { options, bundle } = require('./run.cjs');
const { stats, timeline, merge } = require('./aggregate.cjs');
const { transform } = require('./probes.cjs');
const { markdown } = require('./report.cjs');

async function test() {
	const args = ['--config', 'local.json', '--out', 'out'];
	for (const modes of [[], ['--mode', 'wrong'], ['--mode', 'simple', '--mode', 'detailed']]) {
		assert.throws(() => options([...args, ...modes]));
	}
	assert.throws(() => transform('workers/workerTransport', ''));
	assert.throws(() => transform('workers/workerTransport', 'const { task, taskId } = msg;'.repeat(2)));
	const rows = [[2, 5], [1, 3], [7, 9], [3, 4]];
	assert.deepEqual(stats(rows, { overlap: [[4, 8]] }), { count: 4, sum: 8, p95: 3, max: 3, union: 6, overlap: 2 });
	const result = timeline(0, 10, 2, { live: [[1, 10], [2, 10]], busy: [[2, 6], [4, 8]], ready: [[1, 3]],
		requests: [...merge([[2, 5], [3, 6]]), [4, 7]], external: [[4, 9]], enumeration: [[1, 5]] });
	assert.deepEqual(result.times.map(t => t.ms), [4, 4, 2]);
	assert.deepEqual([result.freeReady, result.freeEmpty, result.allRequest], [2, 5, 2]);
	assert.deepEqual(result.times[2], { ms: 2, external: 2, enumeration: 1, allRequest: 2 });
	const report = markdown({ format: 1, mode: 'simple', elapsedMs: 1, result: { pairs: { identical: null }, issues: { identical: null } } });
	assert(report.includes('идентичность не доказана') && !/CPU|acceptIO|retryPairs/.test(report));
	const rowsDigest = { pairs: { sha256: 'a' }, issues: { sha256: 'b' } };
	const hot = markdown({ format: 1, mode: 'simple', hot: true, elapsedMs: 1, firstMs: null, warmup: rowsDigest, result: rowsDigest });
	assert(hot.includes('Горячий') && hot.includes('совпадение.') && hot.includes('issueBuckets'));
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-check-'));
	try {
		for (const mode of ['simple', 'detailed']) {
			assert.equal(options([...args, '--mode', mode]).mode, mode);
			const { worker, host } = await bundle(path.join(tmp, mode), mode);
			for (const file of [host, worker]) {
				const code = fs.readFileSync(file, 'utf8');
				for (const marker of ['trace.cjs', 'globalThis.profile75', file === host ? 'probe.observe' : '.msg("ask"']) {
					assert.equal(code.includes(marker), mode === 'detailed', marker);
				}
			}
		}
	} finally { fs.rmSync(tmp, { recursive: true }); }
}
test().then(() => console.log('Profile checks passed'));
