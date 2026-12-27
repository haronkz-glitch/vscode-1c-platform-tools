'use strict';
const assert = require('node:assert/strict');

module.exports = {
	id: 'test-issue53-incoming', version: '1.0.0', apiVersion: 3, minPlatformToolsVersion: '0.9.40-rev23',
	title: 'Входящие связи', description: 'Контрольный потребитель', documentation: 'Тест', changes: 'Тест',
	area: 'rights', category: 'security', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['metadata'], requires: ['metadata.relations'],
	async check({ metadata, settings }) {
		for (const name of ['Extra', 'R0']) {
			const links = await metadata.relations('AccumulationRegister.' + name, 'documentPostingRegisters', 'incoming');
			assert.ok(links.complete);
			const expected = name === 'R0' ? ['D0'] : [];
			if (settings.options.linked) { expected.push('Other'); }
			assert.deepEqual(links.objects.map(object => object.name).sort(), expected);
		}
		return [];
	},
};
