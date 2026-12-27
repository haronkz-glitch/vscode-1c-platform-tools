'use strict';

module.exports = {
	apiVersion: 3, id: 'test-partial-attribute', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.memberAccesses', 'checkCancellation'], sourceKinds: ['bsl'],
	title: 'Частичное покрытие', description: 'Поле есть не у всех вариантов получателя.',
	documentation: 'Требует доказанного наличия и отсутствия одного и того же поля.', changes: 'Первый выпуск',
	area: 'bsl', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
	async check(ctx) {
		const data = await ctx.bsl.memberAccesses({ filter: { access: ['read'] } });
		if (data.status === 'skipped') { return { status: 'skipped' }; }
		const issues = [];
		for (const { alternatives, range } of data.records) {
			ctx.checkCancellation();
			if (alternatives.some(a => a.state === 'present') && alternatives.some(a => a.state === 'absent')) {
				issues.push({ message: 'Поле доступно не во всех вариантах', location: { uri: data.uri, range } });
			}
		}
		return issues;
	},
};
