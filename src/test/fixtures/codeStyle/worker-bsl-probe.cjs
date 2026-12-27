const assert = require('node:assert/strict');
const { isMainThread } = require('node:worker_threads');

let deferredRead;

module.exports = (id, action, prefetch) => ({
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['read', 'readRelated', 'analyzeBslLayout', 'analyzeQuerySyntax', 'analyzeQuerySemantics', 'checkCancellation'],
	documentation: 'Проверяет совместное использование снимка BSL и результатов анализа.', changes: 'Первый выпуск',
	id, title: id, description: 'Probe the local BSL snapshot and analysis.',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning', sourceKinds: ['bsl'],
	prefetch: prefetch && isMainThread ? ['target'] : undefined,
	async check(context) {
		if (action === 'query-semantics') { return require('./query-semantics-consumer.cjs')(context); }
		const state = globalThis.bslProbe;
		const { readsAtStart, expectedText } = context.settings.options;
		if (readsAtStart !== undefined) { assert.equal(Atomics.load(state.counters, 0), readsAtStart); }
		if (action === 'descriptor') { return []; }
		if (action === 'background') { void context.read(); return []; }
		if (action === 'deferred') {
			deferredRead = () => context.read();
			return [];
		}
		if (action === 'invoke-deferred') {
			const read = deferredRead;
			deferredRead = undefined;
			await assert.rejects(read(), { code: 'cancelled' });
			return [];
		}
		if (action === 'analysis') {
			const model = await context.analyzeBslLayout({ section: 'comments' });
			assert.equal(await context.analyzeBslLayout({ section: 'comments' }), model);
			state.model ??= model;
			assert.equal(model, state.model);
		}
		if (action === 'queries') {
			const result = await context.analyzeQuerySyntax();
			assert.strictEqual(await context.analyzeQuerySyntax(), result);
			state.queryModel ??= result;
			assert.strictEqual(result, state.queryModel);
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.skippedPackages, []);
			assert.deepEqual(result.packages.map(pkg => pkg.tempTableNames.map(name => name.text)), [['ВТ'], ['ВТ2']]);
			assert.ok(Object.isFrozen(result.packages));
			return [];
		}
		const snapshot = action === 'related' ? await context.readRelated(context.target.uri) : await context.read();
		assert(Object.isFrozen(snapshot));
		assert.equal(snapshot.text, expectedText);
		assert.equal(snapshot.uri, context.target.uri);
		assert.equal(snapshot.version, context.sourceVersion);
		state.snapshot ??= snapshot;
		assert.equal(snapshot, state.snapshot);
		return [];
	}
});
