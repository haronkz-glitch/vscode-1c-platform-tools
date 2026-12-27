const assert = require('node:assert/strict');
const { isMainThread } = require('node:worker_threads');

let deferredRead;

module.exports = (id, action, prefetch) => ({
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['read', 'readRelated', 'bsl.tokens', 'sdbl.packages', 'checkCancellation'],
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
			const comments = () => context.bsl.tokens({ filter: { kinds: ['comment'] } });
			const model = await comments();
			assert.equal(model.status, 'ready');
			assert.equal(await comments(), model);
			state.model ??= model;
			assert.equal(model, state.model);
		}
		if (action === 'queries') {
			const syntax = () => context.sdbl.packages({ include: { summary: true } });
			const result = await syntax();
			assert.strictEqual(await syntax(), result);
			state.queryModel ??= result;
			assert.strictEqual(result, state.queryModel);
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.skippedPackages, []);
			assert.deepEqual(result.packages.map(pkg => pkg.summary.tempTableNames.map(name => name.text)), [['ВТ'], ['ВТ2']]);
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

module.exports.assertContext = (ctx, requires) => {
	assert.ok(Object.isFrozen(ctx));
	assert.equal(ctx.metadata.supportsRoleRightsObjectKinds, true);
	const paths = Object.keys(ctx).filter(key => typeof ctx[key] === 'function');
	for (const group of ['bsl', 'sdbl', 'metadata']) {
		assert.ok(Object.isFrozen(ctx[group]), group);
		for (const [key, value] of Object.entries(ctx[group])) {
			const path = group + '.' + key;
			if (path === 'metadata.supportsRoleRightsObjectKinds') { continue; }
			assert.equal(typeof value, 'function', path);
			paths.push(path);
		}
	}
	assert.deepEqual(paths.sort(), [...requires].sort());
	const { checkCancellation, bsl: { moduleInfo }, sdbl: { unwrapGroups }, metadata: { resolveMembers } } = ctx;
	checkCancellation();
	assert.equal(typeof moduleInfo().kind, 'string');
	assert.equal(unwrapGroups(null), null);
	assert.deepEqual(resolveMembers([]), []);
};
