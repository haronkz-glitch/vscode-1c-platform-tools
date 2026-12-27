'use strict';

// Empty projection intentionally needs no Java binary. Inventory, assignment, the Compute check and
// acceptance by Store still use their actual worker threads and the same path as ordinary form rules.
module.exports = {
	apiVersion: 3, id: 'form-permit-probe', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev23',
	title: 'Контроль маршрута формы', description: 'Проверка доставки формы', documentation: 'Тест', changes: 'Тест',
	area: 'forms', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['form'], requires: ['analyzeForm'],
	async check(context) {
		const result = await context.analyzeForm({ select: [] });
		if (result.targetKey !== context.target.targetKey || result.parts.length) { throw new Error('Wrong form identity'); }
		return [{ anchor: 'route', message: 'form accepted', location: {
			uri: result.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }
		} }];
	},
};
