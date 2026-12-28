'use strict';
const assert = require('node:assert/strict');

module.exports = {
	apiVersion: 3, id: 'inventory-save-probe', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	title: 'Inventory save probe', description: 'Checks a saved BSL source with a local inventory dependency.',
	documentation: 'Designer extension save acceptance.', changes: 'Test fixture.',
	area: 'bsl', category: 'style', execution: 'worker', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['bsl'], requires: ['read', 'metadata.list'],
	async check(ctx) {
		const list = await ctx.metadata.list('Document');
		assert.deepEqual([list.status, list.complete, list.objects.map(o => [o.name, o.sourceKey])],
			['ready', true, [['Sale', ctx.target.sourceKey]]]);
		return (await ctx.read()).text.split('\n').flatMap((s, line) => s === '// BAD' ? [{
			message: 'BAD', location: { uri: ctx.target.uri, range: { start: { line, character: 3 }, end: { line, character: 6 } } },
		}] : []);
	},
};
