'use strict';

module.exports = {
	apiVersion: 3, id: 'test-client-mask', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.tokens', 'bsl.callSites', 'bsl.createBranchTracker', 'checkCancellation'], sourceKinds: ['bsl'],
	title: 'Контекст конструктора', description: 'Проверка маски клиента.',
	documentation: 'Выбирает конструкторы в заданном контексте клиента.', changes: 'Первый выпуск',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning',
	options: { thin: { type: 'boolean', default: false } },
	async check(ctx) {
		const tokens = await ctx.bsl.tokens();
		const calls = await ctx.bsl.callSites({ filter: { calleeNames: ['МойКласс'] } });
		if (tokens.status === 'skipped' || calls.status === 'skipped') { return { status: 'skipped' }; }
		const track = ctx.bsl.createBranchTracker(3, flag => {
			if (flag === 'вебклиент') { return [1, 2]; }
			if (flag === 'тонкийклиент') { return [2, 1]; }
		});
		let mask = 3, next = 0;
		const issues = [];
		for (const token of tokens.codeTokens) {
			ctx.checkCancellation();
			if (token.kind === 'preprocessor') { mask = track(token); }
			if (calls.records[next]?.index !== token.codeIndex) { continue; }
			const site = calls.records[next++];
			if (site.kind === 'constructor' && mask === (ctx.settings.options.thin ? 2 : 1)) {
				issues.push({ message: 'Конструктор в выбранном клиенте', location: site.location });
			}
		}
		return issues;
	},
};
