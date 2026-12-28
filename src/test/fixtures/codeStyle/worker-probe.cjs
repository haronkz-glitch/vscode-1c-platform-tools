const { threadId } = require('node:worker_threads');

module.exports = {
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['read'],
	documentation: 'Возвращает метрики выполнения на потоке Worker.', changes: 'Первый выпуск',
	id: 'worker-probe', title: 'Worker probe', description: 'Worker pool regression fixture.',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning', sourceKinds: ['bsl', 'metadata'],
	async check(context) {
		const snapshot = await context.read();
		const start = performance.now();
		const lock = snapshot.dto?.barrier && new Int32Array(snapshot.dto.barrier);
		if (lock) {
			Atomics.add(lock, 0, 1);
			if (Atomics.wait(lock, 1, 0, 10000) === 'timed-out') { throw new Error('Barrier timed out'); }
		}
		let total = 0;
		for (let i = 0; i < 100000; i++) { total += Math.sqrt(i); }
		const startPosition = { line: 0, character: 0 };
		return [{ message: JSON.stringify({ threadId, start, end: performance.now(), total }),
			location: { uri: context.target.uri, range: { start: startPosition, end: startPosition } } }];
	},
};
