const assert = require('node:assert/strict');
const { isMainThread } = require('node:worker_threads');

let deferredRead;

module.exports = (id, action, prefetch) => ({
	apiVersion: 1,
	rule: {
		id, title: id, description: 'Probe the local BSL snapshot and analysis.',
		area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning', sourceKinds: ['bsl'],
		prefetch: prefetch && isMainThread ? ['target'] : undefined,
		async check(context) {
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
				const model = await context.analyzeBsl();
				assert.equal(await context.analyzeBsl(), model);
				state.model ??= model;
				assert.equal(model, state.model);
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
	},
});
