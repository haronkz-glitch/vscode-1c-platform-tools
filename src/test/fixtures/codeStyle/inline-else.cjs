'use strict';

module.exports = {
	apiVersion: 3, id: 'test-inline-else', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.bodies', 'checkCancellation'], sourceKinds: ['bsl'],
	title: 'Однострочное Иначе', description: 'Проверка начала ветви Иначе.',
	documentation: 'Оператор должен начинаться на следующей строке после Иначе.', changes: 'Первый выпуск',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning',
	options: { onlyElse: { type: 'boolean', default: false } },
	async check(ctx) {
		const result = await ctx.bsl.bodies(ctx.settings.options.onlyElse ? { filter: { kinds: ['else'] } } : {});
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		const issues = [];
		for (const { body } of result.records) {
			ctx.checkCancellation();
			if (body.kind === 'else' && body.inlineStart) {
				issues.push({ message: 'Однострочное Иначе', location: { uri: result.uri, range: body.headerStart.range } });
			}
		}
		return issues;
	},
};
